(function () {
  var T = window.TKB;
  var EX = window.TKB_EX;
  var STORAGE_KEY = "taikongbi-sim-v1";
  var MARKET_CACHE_KEY = "taikongbi-sim-market-v1";
  var REF_CENTS = 1000000;

  var state = null;
  var market = null;
  var marketError = "";
  var marketFromCache = false;
  var draft = { symbol: null, side: "call", tenor: 15, notional: "10000" };
  var sheetHandler = null;
  var busy = false;
  var toastTimer = null;
  var session = null;
  var adminData = null;
  var boardData = null;
  var boardMeta = null;
  var boardFilter = "all";
  var supplyTotals = null;
  var tkMarket = null;
  var tkMarketAt = 0;
  var exDraft = { side: "buy", amount: "" };
  var exBusy = false;
  var exConfirm = null;
  // T-13: one request_id per order attempt; reused on retry so the server returns the first order instead of a duplicate.
  var orderConfirm = null;
  var authStep = null;
  var sessionPending = false;
  var otpSentAt = 0;
  var otpTick = null;
  var authSending = false;
  var OTP_COOLDOWN_MS = 60000;
  var OTP_SENT_KEY = "taikongbi-otp-sent-at";

  function apiOn() {
    return !!(window.TKB_API && TKB_API.enabled());
  }

  function isLive() {
    return !!(session && session.token && session.me);
  }

  function canOrder() {
    return !sessionPending && !busy;
  }

  function marketOpenFor(u, marketId) {
    var id = (u && u.market) || marketId;
    if (!id || !T.marketSession) return true;
    var s = T.marketSession(id, new Date());
    return !!(s && s.open);
  }

  function closePriceDate(u) {
    var raw = (u && (u.as_of || u.price_time)) || "";
    if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(5, 7) + "-" + raw.slice(8, 10);
    if (u && u.price_time) {
      var d = new Date(u.price_time);
      if (!Number.isNaN(d.getTime())) {
        var bj = new Date(d.getTime() + 8 * 3600000);
        var pad = function (n) { return String(n).padStart(2, "0"); };
        return pad(bj.getUTCMonth() + 1) + "-" + pad(bj.getUTCDate());
      }
    }
    return "";
  }

  function closePriceLabel(u) {
    var md = closePriceDate(u);
    return md ? "收盘价 " + md : "收盘价";
  }

  function otpCooldownLeft() {
    var start = otpSentAt;
    try {
      var stored = Number(sessionStorage.getItem(OTP_SENT_KEY) || 0);
      if (stored > start) start = stored;
    } catch (err) { /* ignore */ }
    if (!start) return 0;
    var left = OTP_COOLDOWN_MS - (Date.now() - start);
    return left > 0 ? left : 0;
  }

  function markOtpSent() {
    otpSentAt = Date.now();
    try { sessionStorage.setItem(OTP_SENT_KEY, String(otpSentAt)); } catch (err) { /* ignore */ }
  }

  function stopOtpTick() {
    if (otpTick) { clearInterval(otpTick); otpTick = null; }
  }

  function syncAuthSendButton() {
    var btn = document.getElementById("sheet-confirm");
    if (!btn || !authStep || authStep.stage !== "email") return;
    var left = otpCooldownLeft();
    if (authSending) {
      btn.disabled = true;
      btn.textContent = "正在发送…";
      return;
    }
    if (left > 0) {
      btn.disabled = true;
      btn.textContent = "请 " + Math.ceil(left / 1000) + " 秒后再发送";
      if (!otpTick) otpTick = setInterval(syncAuthSendButton, 250);
    } else {
      stopOtpTick();
      btn.disabled = false;
      btn.textContent = "发送登录邮件";
    }
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function formatCoins(cents) {
    var n = Number(cents) / 100;
    return n.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function formatPct(fraction) {
    return (fraction * 100).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%";
  }

  function formatSigma(fraction) {
    return (fraction * 100).toLocaleString("zh-CN", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + "%";
  }

  function formatNav(value) {
    return value.toLocaleString("zh-CN", { minimumFractionDigits: 8, maximumFractionDigits: 8 });
  }

  var COIN_ICON = '<img class="tkb" src="coin-mini.svg?v=3" alt="太空币" width="16" height="16">';

  /** Amount in 太空币 with the coin icon. cents are integer 1/100 coins. */
  function coins(cents, signed) {
    var text = signed ? signedCoins(cents) : formatCoins(cents);
    return '<span class="amt">' + esc(text) + COIN_ICON + "</span>";
  }

  /** Share price shown 1:1 as 太空币, no ¥ / HK$ / $. */
  function price(value) {
    if (!(value > 0)) return "—";
    return '<span class="amt">' + esc(T.formatPriceCoins(value)) + COIN_ICON + "</span>";
  }

  function formatShares(n) {
    if (!Number.isFinite(n)) return "—";
    return n.toLocaleString("zh-CN", { maximumFractionDigits: n >= 100 ? 0 : 2 });
  }

  function formatUpdated(iso) {
    if (!iso) return "未知";
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    var bj = new Date(d.getTime() + 8 * 3600000);
    var p = function (n) { return String(n).padStart(2, "0"); };
    return bj.getUTCFullYear() + "-" + p(bj.getUTCMonth() + 1) + "-" + p(bj.getUTCDate())
      + " " + p(bj.getUTCHours()) + ":" + p(bj.getUTCMinutes()) + " 北京时间";
  }

  function formatWhen(iso) {
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    var p = function (n) { return String(n).padStart(2, "0"); };
    return p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
  }

  function todayLocal() {
    var dt = new Date();
    var z = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000);
    return z.toISOString().slice(0, 10);
  }

  function sideLabel(side) {
    return side === "call" ? "看涨" : "看跌";
  }

  function signedCoins(cents) {
    var sign = cents > 0 ? "+" : cents < 0 ? "−" : "";
    return sign + formatCoins(Math.abs(cents));
  }

  function pnlClass(cents) {
    if (cents > 0) return "pnl-pos";
    if (cents < 0) return "pnl-neg";
    return "flat";
  }

  function toast(message) {
    var el = document.getElementById("toast");
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.hidden = true; }, 3400);
  }

  function freshState(note) {
    var s = T.createState();
    // Like a new signup: 10,000 simulated USDT and no TK; buy TK on the wallet page.
    s.system_cents += s.client_cents;
    s.client_cents = 0;
    s.usdt_micros = EX.P.GRANT_MICROS;
    s.exchanges = [];
    s.events.unshift({
      seq: s.event_seq++,
      ts: new Date().toISOString(),
      kind: "reset",
      amount_cents: 0,
      supply_cents: s.supply_cents,
      note: note || "模拟开始 · 钱包 10,000 模拟 USDT（不可提现）· 先在钱包兑换成太空币再下期权",
    });
    return s;
  }

  function validState(s) {
    return !!(
      s &&
      Number.isInteger(s.supply_cents) &&
      Number.isInteger(s.client_cents) &&
      Number.isInteger(s.system_cents) &&
      Number.isInteger(s.escrow_cents) &&
      Array.isArray(s.positions) &&
      Array.isArray(s.events) &&
      T.identityHolds(s)
    );
  }

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return freshState();
      var parsed = JSON.parse(raw);
      if (T.upgradeDemoState) T.upgradeDemoState(parsed);
      if (!Number.isInteger(parsed.usdt_micros)) parsed.usdt_micros = 0; // older trial wallets keep their TK
      if (!Array.isArray(parsed.exchanges)) parsed.exchanges = [];
      if (!validState(parsed)) return freshState("存档无法校验，已回到起点");
      return parsed;
    } catch (err) {
      return freshState();
    }
  }

  function save() {
    if (isLive()) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      toast("这台浏览器没能保存试用记录，刷新后可能会丢");
    }
  }

  function applySession(token, bundle) {
    session = { token: token, me: bundle };
    adminData = null;
    var account = bundle.account || {};
    var me = bundle.me || {};
    state = {
      client_cents: Number(me.client_cents || account.balance_cents || 0),
      escrow_cents: Number(me.escrow_cents || account.escrow_cents || 0),
      minted_cents: Number(me.minted_cents || 0),
      burned_cents: Number(me.burned_cents || 0),
      supply_cents: bundle.totals ? Number(bundle.totals.circulating_cents || 0) : 0,
      system_cents: bundle.totals ? Number(bundle.totals.treasury_cents || 0) : 0,
      issued_cents: bundle.totals ? Number(bundle.totals.issued_cents || 0) : 0,
      usdt_micros: Number(me.usdt_micros != null ? me.usdt_micros : (account.usdt_micros || 0)),
      exchanges: bundle.exchanges || [],
      usdt_events: bundle.usdt_events || [],
      positions: bundle.positions || [],
      events: bundle.events || [],
      next_id: 1,
      event_seq: 1,
    };
  }

  function clearSession() {
    session = null;
    adminData = null;
    if (window.TKB_API) TKB_API.clearToken();
    state = loadState();
  }

  // ---------- TK market (币价) ----------
  function marketSnap() {
    if (tkMarket) return tkMarket;
    return { reserve_micros: 0, outstanding_cents: 0, pressure_usdt: 0, as_of: new Date().toISOString(), history: [], change: 0, issue_spread: EX.P.ISSUE_SPREAD };
  }

  function tkSpot() {
    return EX.spotFromMarket(marketSnap(), Date.now());
  }

  function mergeMarket(m) {
    if (!m || !(Number(m.base_price) > 0)) return;
    var keep = tkMarket || {};
    tkMarket = Object.assign({}, keep, m);
    if (!m.history && keep.history) tkMarket.history = keep.history;
    tkMarketAt = Date.now();
  }

  function loadTkMarket() {
    if (!apiOn() || !TKB_API.tkMarket) return Promise.resolve();
    return TKB_API.tkMarket(24).then(function (res) {
      if (res && res.status === 200 && res.json && res.json.ok) {
        tkMarket = res.json;
        tkMarketAt = Date.now();
      }
    }).catch(function () { /* keep last */ });
  }

  function fmtU(micros, signed) {
    var n = Number(micros) || 0;
    var t = EX.formatUsdt(Math.abs(n));
    if (signed) return (n > 0 ? "+" : n < 0 ? "−" : "") + t;
    return (n < 0 ? "−" : "") + t;
  }

  function fmtPx(p) { return EX.formatPrice(p); }

  function tkToUsdtMicros(cents, price) {
    return Math.round(Number(cents || 0) * (price || 0.01) * 10000);
  }

  function changeChip(ch) {
    var c = Number(ch) || 0;
    var cls = c > 0.00005 ? "up" : c < -0.00005 ? "down" : "flat";
    return '<span class="chg ' + cls + '">' + (c > 0 ? "+" : "") + (c * 100).toFixed(2) + "%</span>";
  }

  function sparkline(hist, w, h) {
    var pts = (hist || []).filter(function (r) { return r && r[1] > 0; });
    if (pts.length < 2) return '<div class="spark-empty muted">走势图：兑换开始后会出现</div>';
    var xs = pts.map(function (r) { return Number(r[0]); });
    var ys = [];
    pts.forEach(function (r) { ys.push(Number(r[1])); ys.push(Number(r[2])); });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    if (y1 - y0 < y1 * 0.002) { var mid = (y1 + y0) / 2; y0 = mid * 0.999; y1 = mid * 1.001; }
    function X(v) { return x1 > x0 ? ((v - x0) / (x1 - x0)) * (w - 4) + 2 : w / 2; }
    function Y(v) { return h - 3 - ((v - y0) / (y1 - y0)) * (h - 6); }
    var mk = pts.map(function (r, i) { return (i ? "L" : "M") + X(r[0]).toFixed(1) + " " + Y(r[1]).toFixed(1); }).join(" ");
    var bs = pts.map(function (r, i) { return (i ? "L" : "M") + X(r[0]).toFixed(1) + " " + Y(r[2]).toFixed(1); }).join(" ");
    var dl = pts[pts.length - 1][1] - pts[0][1];
    var up = dl > pts[0][1] * 0.0002 ? "up" : (dl < -pts[0][1] * 0.0002 ? "down" : "flat");
    return '<svg class="spark" viewBox="0 0 ' + w + " " + h + '" width="100%" height="' + h + '" preserveAspectRatio="none" aria-label="24 小时币价走势">'
      + '<path d="' + bs + '" class="spark-base"/><path d="' + mk + '" class="spark-mkt ' + up + '"/></svg>'
      + '<div class="spark-legend muted"><span><i class="lg-mkt ' + up + '"></i>市场价</span><span><i class="lg-base"></i>基础价</span><span>近 24 小时</span></div>';
  }

  function renderTkMarketCard(withStats) {
    var m = marketSnap();
    var sp = tkSpot();
    var html = '<section class="panel tk-card">'
      + '<div class="tk-head"><div><div class="k">太空币币价（USDT / 枚）</div>'
      + '<div class="tk-price">' + fmtPx(sp.price) + " " + changeChip(m.change) + "</div>"
      + '<div class="muted tk-sub">基础价 ' + fmtPx(sp.base) + " · 买卖溢价 " + (sp.premium >= 0 ? "+" : "") + (sp.premium * 100).toFixed(2) + "%"
      + (sp.issue_spread > 0 ? " · 买入价 " + fmtPx(sp.buy_price) : "") + "</div></div></div>"
      + sparkline((m.history || []).length ? (m.history || []).concat([[Date.now(), sp.price, sp.base]]) : [], 320, 64);
    if (withStats) {
      var out = Number(m.outstanding_cents || 0);
      html += '<div class="stat-grid">'
        + stat("储备 USDT", fmtU(m.reserve_micros))
        + stat("在外流通", coins(out))
        + stat("基础价", fmtPx(sp.base))
        + stat("市场价", fmtPx(sp.price))
        + stat("系统库存", coins(m.treasury_cents || 0))
        + stat("24h 兑换", ((m.volume && m.volume.trades) || 0) + " 笔")
        + (sp.issue_spread > 0 ? stat("发行价", fmtPx(sp.issue_price)) + stat("当前买入价", fmtPx(sp.buy_price)) : "")
        + (m.risk && m.risk.enabled ? stat("赔付缓冲", fmtU(Math.round(Number(m.risk.buffer_usdt || 0) * 1e6)) + " U")
          + stat("单只股票总敞口上限", coins(m.risk.symbol_open_cents)) : "")
        + "</div>"
        + '<p class="muted">基础价 = 储备 ÷ 在外流通（真人和机器人手里的太空币，含持仓托管；系统库存不算）。市场价 = 基础价 ×（1 + 溢价），溢价由最近的净买入决定，买多了涨、卖多了跌，最多 ±20%，2 小时减半回到 0。'
        + (sp.issue_spread > 0 ? "买入时新币按发行价 = 基础价 ×（1 + " + (sp.issue_spread * 100).toFixed(sp.issue_spread * 100 % 1 ? 1 : 0) + "%），市场溢价为正时再乘上去，为负时不打折；差价和兑换费进储备，所以买得越多基础价越高。卖出按市场价减 0.2% 兑换费。" : "")
        + (m.risk && m.risk.enabled ? "风控：单笔名义本金最多 " + coins(m.risk.single_order_cents) + "，每人未到期合计最多 " + coins(m.risk.user_open_cents) + "，每只股票全平台最多 " + coins(m.risk.symbol_open_cents) + "，随赔付缓冲自动放大。" : "")
        + (m.usdt_ok === false || m.supply_ok === false ? " ⚠️ 账本校验未通过。" : " 两条账本恒等式都成立。") + "</p>";
    }
    html += "</section>";
    return html;
  }

  function exAvailable() {
    return exDraft.side === "buy" ? Number(state.usdt_micros || 0) : Number(state.client_cents || 0);
  }

  function exAmountUnits() {
    var t = String(exDraft.amount || "").replace(/[,，\s]/g, "");
    var n = Number(t);
    if (!(n > 0)) return 0;
    return exDraft.side === "buy" ? Math.floor(n * 1000000) : Math.floor(n * 100);
  }

  function exPreview() {
    var amt = exAmountUnits();
    if (!amt) return { error: "", quote: null };
    if (!tkMarket) return { error: "币价还在加载，稍等一两秒", quote: null };
    var q = EX.quoteFromMarket(marketSnap(), exDraft.side, amt, Date.now());
    if (!q.ok) return { error: q.error, quote: null };
    var err = "";
    if (exDraft.side === "buy" && amt < EX.P.MIN_BUY_MICROS) err = "至少兑换 1 USDT";
    else if (exDraft.side === "sell" && amt < EX.P.MIN_SELL_CENTS) err = "至少卖出 100 枚";
    else if (amt > exAvailable()) err = exDraft.side === "buy" ? "USDT 余额不足" : "可用太空币不足（持仓托管的不算）";
    return { error: err, quote: q };
  }

  var exTol = (function () {
    try { var v = Number(localStorage.getItem("tkb-ex-tol")); if (v === 0.005 || v === 0.01 || v === 0.02) return v; } catch (e) { /* private mode */ }
    return 0.005;
  })();

  /** Minimum received for the current quote: buy = TK cents, sell = USDT micros. */
  function exMinOut(q) {
    return Math.floor((q.side === "buy" ? q.tk_cents : q.usdt_micros) * (1 - exTol));
  }

  function pctTxt(x, signed) {
    var v = Number(x) * 100;
    if (Math.abs(v) < 0.005) return signed ? "0.00%" : "0%";
    return (signed ? (v >= 0 ? "+" : "−") : "") + Math.abs(v).toFixed(2) + "%";
  }

  function exRow(label, val, cls, hint) {
    return '<div class="row ex-r"><span>' + label + (hint ? '<small class="ex-h">' + hint + "</small>" : "") + '</span><b class="' + (cls || "") + '">' + val + "</b></div>";
  }

  function renderExchangeBill() {
    var pv = exPreview();
    var q = pv.quote;
    if (!q) return '<p class="muted">' + esc(pv.error || (exDraft.side === "buy" ? "输入要花多少 USDT，下面会算出能换多少太空币。" : "输入要卖多少太空币，下面会算出能拿回多少 USDT。")) + "</p>";
    var buy = q.side === "buy";
    var impact = Number(q.slippage) || 0;
    var impCls = Math.abs(impact) > 0.03 ? "err" : (Math.abs(impact) > 0.01 ? "warn" : "");
    var gross = Number(q.gross_micros), fee = Number(q.fee_micros);
    var html = '<div class="ex-recv"><small>' + (buy ? "预计收到" : "预计拿回") + '</small><b>'
      + (buy ? coins(q.tk_cents) : fmtU(q.usdt_micros) + " USDT") + "</b></div>";
    // rate (all-in: fees included)
    var tkCoins = q.tk_cents / 100;
    if (tkCoins > 0) {
      var allin = (buy ? gross : Number(q.usdt_micros)) / 1000000 / tkCoins;
      html += exRow("汇率（含所有费用）", "1 枚 ≈ " + fmtPx(allin) + " USDT");
      html += exRow("", "1 USDT ≈ " + (1 / allin).toLocaleString("zh-CN", { maximumFractionDigits: 2 }) + " 枚", "ex-sub");
    }
    html += exRow("最少收到", (buy ? coins(exMinOut(q)) : fmtU(exMinOut(q)) + " USDT"), "ex-min",
      "成交时若到手低于它，系统不成交，钱币不动");
    html += '<div class="ex-tol"><span>价格保护（容差）</span>'
      + [[0.005, "0.5%"], [0.01, "1%"], [0.02, "2%"]].map(function (t) {
        return '<button type="button" class="' + (exTol === t[0] ? "on" : "") + '" data-action="ex-tol" data-value="' + t[0] + '">' + t[1] + "</button>";
      }).join("") + "</div>";
    html += exRow("价格影响", (impact > 0.00005 ? "+" : "") + pctTxt(impact, true), impCls,
      buy ? "这一笔自己把买入价推高了多少（已算进报价）" : "这一笔自己把卖出价压低了多少（已算进报价）");
    html += exRow("市场溢价", pctTxt(EX.premium(q.pressure_before), true) + " → " + pctTxt(EX.premium(q.pressure_after), true), "", "买多了往上、卖多了往下，最多 ±20%");
    html += exRow("基础价", fmtPx(q.base_price) + " → " + fmtPx(q.base_after));
    html += exRow("成交均价（不含兑换费）", fmtPx(q.avg_price));
    // where the money goes
    if (buy) {
      var baseVal = Math.floor(q.tk_cents * q.base_price * 10000);
      var spread = Number(q.spread_micros) || 0;
      var prem = Math.max(gross - fee - spread - baseVal, 0);
      html += '<div class="ex-split"><div class="ex-split-t">你付的 ' + fmtU(gross) + " USDT 去哪了</div>"
        + exRow("币本身按基础价值", fmtU(baseVal))
        + (q.issue_spread > 0 ? exRow("发行价差 " + pctTxt(q.issue_spread) + "（进储备）", fmtU(spread)) : "")
        + exRow("市场溢价 + 价格影响（进储备）", fmtU(prem))
        + exRow("兑换费 0.2%（进储备）", fmtU(fee)) + "</div>";
      html += '<p class="muted ex-note">路由：直接和流动池成交，没有别的路径，也没有网络费。新币发行价 = 基础价 +' + pctTxt(q.issue_spread) + "。"
        + (q.floored ? "现在市场价低于基础价，但新币不打折，最低按发行价。" : "") + "</p>";
    } else {
      var baseVal2 = Math.floor(q.tk_cents * q.base_price * 10000);
      html += '<div class="ex-split"><div class="ex-split-t">卖出 ' + coins(q.tk_cents) + " 的结算</div>"
        + exRow("币按基础价值", fmtU(baseVal2))
        + exRow("市场溢价 + 价格影响", fmtU(gross - baseVal2, true))
        + exRow("兑换费 0.2%（留在储备）", "−" + fmtU(fee))
        + exRow("到手", fmtU(q.usdt_micros) + " USDT", "ex-min") + "</div>";
      html += '<p class="muted ex-note">路由：直接和流动池成交，没有别的路径，也没有网络费。卖出按市场价（基础价 ×（1+溢价）），再扣 0.2% 兑换费。</p>';
    }
    if (pv.error) html += '<p class="err">' + esc(pv.error) + "</p>";
    else if (Math.abs(impact) > 0.03) html += '<p class="err">价格影响超过 3%，这一笔很大。建议分几次换。</p>';
    else if (Math.abs(impact) > 0.01) html += '<p class="warn">价格影响超过 1%，可以分几次换。</p>';
    return html;
  }

  function premiumSpark(hist, w, h) {
    var pts = (hist || []).filter(function (r) { return r && r[1] > 0 && r[2] > 0; });
    if (pts.length < 2) return '<div class="spark-empty muted">溢价走势：兑换开始后会出现</div>';
    var xs = pts.map(function (r) { return Number(r[0]); });
    var ps = pts.map(function (r) { return Number(r[1]) / Number(r[2]) - 1; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var lim = Math.max(0.01, Math.max.apply(null, ps.map(Math.abs)) * 1.15);
    function X(v) { return x1 > x0 ? ((v - x0) / (x1 - x0)) * (w - 4) + 2 : w / 2; }
    function Y(v) { return h / 2 - (v / lim) * (h / 2 - 3); }
    var d = pts.map(function (r, i) { return (i ? "L" : "M") + X(r[0]).toFixed(1) + " " + Y(ps[i]).toFixed(1); }).join(" ");
    var last = ps[ps.length - 1];
    return '<svg class="spark" viewBox="0 0 ' + w + " " + h + '" width="100%" height="' + h + '" preserveAspectRatio="none" aria-label="24 小时溢价走势">'
      + '<path d="M2 ' + (h / 2) + " L" + (w - 2) + " " + (h / 2) + '" class="spark-base"/><path d="' + d + '" class="spark-mkt ' + (last > 0.0002 ? "up" : last < -0.0002 ? "down" : "flat") + '"/></svg>'
      + '<div class="spark-legend muted"><span>虚线 = 0（市价 = 基础价）</span><span>刻度 ±' + (lim * 100).toFixed(1) + "%</span><span>近 24 小时</span></div>";
  }

  /** Live numbers for the pool page worked example and depth table (all from the same quote math as the exchange). */
  function poolExample(m) {
    var now = Date.now();
    var asOf = m.as_of ? Date.parse(m.as_of) : now;
    var x = EX.decay(Number(m.pressure_usdt || 0), asOf, now);
    var res = Number(m.reserve_micros || 0), out = Number(m.outstanding_cents || 0), sp = EX.issueSpreadOf(m);
    var buy = EX.quote("buy", 100 * 1000000, res, out, x, sp);
    var back = buy.ok ? EX.quote("sell", buy.tk_cents, buy.reserve_after, buy.outstanding_after, buy.pressure_after, sp) : null;
    var base = EX.basePrice(res, out);
    var depth = [100, 1000, 10000, 100000].map(function (u) {
      var b = EX.quote("buy", u * 1000000, res, out, x, sp);
      var sCents = Math.floor(u / base * 100);
      var sl = EX.quote("sell", sCents, res, out, x, sp);
      return { usdt: u, buyImpact: b.ok ? b.slippage : 0, buyTk: b.ok ? b.tk_cents : 0, sellImpact: sl.ok ? sl.slippage : 0, sellOut: sl.ok ? sl.usdt_micros : 0, sellTk: sCents };
    });
    return { buy: buy, back: back, depth: depth };
  }

  function renderPool() {
    if (!tkMarket) return '<div class="pagebar"><h1>流动池</h1></div><section class="panel"><p class="muted">正在读取流动池数据…</p></section>';
    var m = marketSnap();
    var sp = tkSpot();
    var hasData = Number(m.outstanding_cents || 0) > 0 || Number(m.reserve_micros || 0) > 0;
    var vol = m.volume || {};
    var vTotal = Number(vol.buy_usdt_micros || 0) + Number(vol.sell_usdt_micros || 0);
    var sellNow = sp.price * (1 - 0.002);
    var html = '<div class="pagebar"><h1>流动池</h1></div>'
      + '<section class="panel tk-card">'
      + '<div class="k">太空币币价（USDT / 枚）</div>'
      + '<div class="tk-price">' + fmtPx(sp.price) + " " + changeChip(m.change) + "</div>"
      + sparkline((m.history || []).length ? (m.history || []).concat([[Date.now(), sp.price, sp.base]]) : [], 320, 64)
      + '<div class="stat-grid">'
      + stat("储备 USDT", fmtU(m.reserve_micros))
      + stat("在外流通太空币", coins(m.outstanding_cents || 0))
      + stat("基础价", fmtPx(sp.base))
      + stat("当前市场溢价", pctTxt(sp.premium, true))
      + stat("现在买入价", fmtPx(sp.buy_price))
      + stat("现在卖出价（扣费后）", fmtPx(sellNow))
      + stat("24h 兑换", ((vol.trades) || 0) + " 笔")
      + stat("24h 兑换额", fmtU(vTotal) + " USDT")
      + stat("24h 买入 / 卖出", fmtU(vol.buy_usdt_micros || 0, false).replace(/\.\d+$/, "") + " / " + fmtU(vol.sell_usdt_micros || 0, false).replace(/\.\d+$/, ""))
      + stat("系统库存", coins(m.treasury_cents || 0))
      + "</div></section>";
    html += '<h2 class="section">溢价走势</h2><section class="panel">' + premiumSpark(m.history, 320, 56)
      + '<p class="muted">溢价 = 市场价 ÷ 基础价 − 1。最近买得多就往上，卖得多就往下，最多 ±20%，2 小时回落一半。</p></section>';
    html += '<h2 class="section">怎么定价（一看就懂）</h2><section class="panel guide pool-rules">'
      + "<h3>1. 基础价：池子里有多少钱</h3><p>基础价 = 储备 USDT ÷ 在外流通的太空币。储备越多、流通越少，每枚越值钱。系统库存里的币不算流通。</p>"
      + "<h3>2. 市场溢价：最近谁在买</h3><p>最近净买入多，溢价为正，币价在基础价上面；净卖出多，溢价为负。最多 ±20%，压力每 2 小时自动减半。你这一笔自己也会推动溢价，所以单笔越大，成交均价越不划算（这就是“价格影响”）。</p>"
      + "<h3>3. 买入价 = 基础价 × 1.01 × (1 + 正溢价)</h3><p>新币发行时比基础价高 " + (sp.issue_spread * 100).toFixed(sp.issue_spread * 100 % 1 ? 1 : 0) + "%（发行价差）。市场溢价为负时新币不打折。发行价差和兑换费都进储备，所以买得越多，基础价越高，老持有者受益。</p>"
      + "<h3>4. 卖出价 = 基础价 × (1 + 溢价)，再扣 0.2% 兑换费</h3><p>卖出没有发行价差。钱从储备里付给你，兑换费留在储备。</p>"
      + "<h3>5. 保护你</h3><p>兑换前页面会给出“最少收到”。成交那一刻如果到手低于它，系统不成交，你的钱和币都不动。也可以把容差调成 0.5% / 1% / 2%。</p>"
      + "<h3>和币安 / PancakeSwap 的区别</h3><p>它们用 x × y = k 的自动做市曲线，大额靠曲线滑点。这里的价格由储备和净买卖压力决定，只有一个对手方（流动池），没有路由、没有 gas。你看到的“价格影响”已经包含在报价里，不会再额外收。</p></section>";
    if (hasData) {
      var ex = poolExample(m);
      if (ex.buy && ex.buy.ok && ex.buy.tk_cents > 0 && ex.back && ex.back.ok) {
        var paid = Number(ex.buy.gross_micros), got = Number(ex.back.usdt_micros), lost = paid - got;
        html += '<h2 class="section">算一笔（按现在的实时数据）</h2><section class="panel pool-example">'
          + "<p>用 <b>100 USDT</b> 买入，能换到 <b>" + coins(ex.buy.tk_cents) + "</b>（含 0.2% 兑换费 " + fmtU(ex.buy.fee_micros) + " USDT、发行价差 " + fmtU(ex.buy.spread_micros) + " USDT）。</p>"
          + "<p>马上把这些币全部卖回，只能拿回 <b>" + fmtU(got) + " USDT</b>，比付出的少 <b>" + fmtU(lost) + " USDT</b>（" + pctTxt(lost / paid) + "）。</p>"
          + '<p class="muted">少的这一点不是被谁拿走：发行价差 + 来回两次 0.2% 兑换费 + 市场溢价与价格影响（现在溢价为负时，卖出价低于基础价），全部留在储备池里，是你为“立刻成交”付的价格。之后只要有人净买入，基础价会因此抬高。</p></section>';
      }
      html += '<h2 class="section">单笔多大会推动多少价格</h2><section class="panel pool-depth">'
        + '<div class="pd-row pd-head"><span>金额</span><span>买入价格影响</span><span>卖出价格影响</span></div>'
        + ex.depth.map(function (d) {
          return '<div class="pd-row"><span>' + d.usdt.toLocaleString("zh-CN") + ' U</span><span>' + pctTxt(d.buyImpact, true) + "</span><span>" + pctTxt(d.sellImpact, true) + "</span></div>";
        }).join("")
        + '<p class="muted">卖出按“同等价值”的币数估算。24h 成交量不等于深度；这里看的是“这一笔会让价格走多远”。</p></section>';
    }
    html += '<section class="card"><button type="button" class="primary" data-action="goto-exchange">去兑换</button></section>';
    return html;
  }

  function renderExchange() {
    var buy = exDraft.side === "buy";
    var sp = tkSpot();
    var html = '<h2 class="section" id="exchange">兑换</h2><section class="card exchange">'
      + '<div class="ex-bal"><span><small>模拟 USDT</small><b>' + fmtU(state.usdt_micros || 0) + "</b></span>"
      + "<span><small>可用太空币</small><b>" + coins(state.client_cents) + "</b></span></div>"
      + '<p class="muted ex-worth">太空币' + ((state.escrow_cents || 0) > 0 ? "（可用 + 托管 " + formatCoins(state.escrow_cents) + "）" : "") + '折合约 ' + fmtU(tkToUsdtMicros(state.client_cents + (state.escrow_cents || 0), sp.base)) + " USDT（按基础价 " + fmtPx(sp.base) + "）</p>"
      + '<div class="seg2" role="tablist">'
      + '<button type="button" class="' + (buy ? "on" : "") + '" data-action="ex-side" data-value="buy">USDT → 太空币</button>'
      + '<button type="button" class="' + (!buy ? "on" : "") + '" data-action="ex-side" data-value="sell">太空币 → USDT</button></div>'
      + '<label class="ex-input"><span>' + (buy ? "花多少 USDT" : "卖多少太空币") + "</span>"
      + '<input id="ex-amount" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" placeholder="' + (buy ? "例如 1000" : "例如 100000") + '" value="' + esc(exDraft.amount) + '"></label>'
      + '<div class="quick ex-quick">'
      + [["0.25", "1/4"], ["0.5", "一半"], ["1", "全部"]].map(function (x) {
        return '<button type="button" data-action="ex-frac" data-value="' + x[0] + '">' + x[1] + "</button>";
      }).join("")
      + "</div>"
      + '<div class="bill ex-bill" id="ex-bill">' + renderExchangeBill() + "</div>"
      + '<button type="button" class="primary ex-go" id="ex-go" data-action="ex-submit">' + (buy ? "确认买入太空币" : "确认卖出换 USDT") + "</button>"
      + '<button type="button" class="ghost ex-pool-link" data-action="goto-pool">流动池规则与实时数据 ›</button>'
      + '<p class="muted">USDT 是模拟币，不可提现，也不能换成真钱。只有太空币能在市场上买期权。'
      + (isLive() ? "兑换记在统一账本，服务器按成交那一刻的币价算；到手低于“最少收到”就不成交，请你重新确认。" : "试用兑换只算在这台手机上，不入总账、不影响真实币价。")
      + "</p></section>";
    return html;
  }

  function refreshExchangeBill() {
    var bill = document.getElementById("ex-bill");
    if (bill) bill.innerHTML = renderExchangeBill();
    var go = document.getElementById("ex-go");
    if (go) {
      var pv = exPreview();
      go.disabled = exBusy || !pv.quote || !!pv.error;
    }
  }

  function newRequestId() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "r" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  async function submitExchange() {
    if (exBusy) return;
    var pv = exPreview();
    if (!pv.quote || pv.error) { toast(pv.error || "请输入兑换数量"); return; }
    var q = pv.quote;
    var amt = exAmountUnits();
    exBusy = true;
    var btn = document.getElementById("ex-go");
    if (btn) { btn.disabled = true; btn.textContent = "正在兑换…"; }
    try {
      if (isLive()) {
        if (!exConfirm || exConfirm.side !== exDraft.side || exConfirm.amount !== amt) exConfirm = { side: exDraft.side, amount: amt, id: newRequestId() };
        var body = { side: exDraft.side, expected_price: q.avg_price, min_out: exMinOut(q), request_id: exConfirm.id };
        if (exDraft.side === "buy") body.usdt_micros = amt; else body.tk_cents = amt;
        var res = await TKB_API.exchange(body);
        if (res.status === 409 && res.json && res.json.code === "PRICE_CHANGED") {
          if (res.json.market) mergeMarket(res.json.market);
          exConfirm = null;
          var nq = res.json.quote || {};
          toast("币价刚变了：按新报价" + (nq.side === "buy" ? "只能换到 " + formatCoins(nq.tk_cents) + " 枚" : "只能拿回 " + fmtU(nq.usdt_micros) + " USDT") + "，低于最少收到，没有成交。请看一眼再确认");
          return;
        }
        if (res.status !== 200 || !res.json || !res.json.ok) {
          toast((res.json && res.json.error) || "兑换失败");
          return;
        }
        exConfirm = null;
        if (res.json.market) mergeMarket(res.json.market);
        var ex = res.json.exchange || {};
        await refreshLive();
        loadTkMarket().then(function () { if (route.view === "wallet" || route.view === "dash") render(); else renderHeader(); });
        exDraft.amount = "";
        toast(ex.side === "buy"
          ? "已用 " + fmtU(ex.usdt_micros) + " USDT 换到 " + formatCoins(ex.tk_cents) + " 枚太空币"
          : "已卖出 " + formatCoins(ex.tk_cents) + " 枚，拿回 " + fmtU(ex.usdt_micros) + " USDT");
      } else {
        var r = EX.applyTrial(state, q, new Date().toISOString());
        if (!r.ok) { toast(r.error); return; }
        T.identityHolds(state);
        save();
        exDraft.amount = "";
        toast(q.side === "buy"
          ? "试用：用 " + fmtU(q.gross_micros) + " USDT 换到 " + formatCoins(q.tk_cents) + " 枚（不入总账）"
          : "试用：卖出 " + formatCoins(q.tk_cents) + " 枚，拿回 " + fmtU(q.usdt_micros) + " USDT（不入总账）");
      }
      render();
    } catch (err) {
      toast(err.message || "兑换失败");
    } finally {
      exBusy = false;
      refreshExchangeBill();
      var b2 = document.getElementById("ex-go");
      if (b2) b2.textContent = exDraft.side === "buy" ? "确认买入太空币" : "确认卖出换 USDT";
    }
  }

  function renderExchangeHistory() {
    var rows = (state.exchanges || []).slice(0, 10);
    if (!rows.length) return "";
    var html = '<h2 class="section">兑换记录</h2><section class="card">';
    rows.forEach(function (x) {
      var buy = x.side === "buy";
      html += '<div class="event"><div class="when">' + esc(formatWhen(x.created_at)) + "</div>"
        + '<div class="amt ' + (buy ? "pnl-pos" : "flat") + '">' + (buy ? "+" : "−") + esc(formatCoins(x.tk_cents)) + "</div>"
        + '<div class="note">' + (buy ? "买入太空币 · 付 " : "卖出太空币 · 拿回 ") + esc(fmtU(x.usdt_micros)) + " USDT · 均价 " + esc(fmtPx(Number(x.avg_price))) + "</div></div>";
    });
    return html + "</section>";
  }

  function refreshLive() {
    if (!apiOn() || !TKB_API.getToken()) return Promise.resolve(false);
    return TKB_API.me().then(function (res) {
      if (res.status === 200 && res.json && res.json.profile) {
        applySession(TKB_API.getToken(), res.json);
        return true;
      }
      if (res.status === 401) {
        clearSession();
      }
      return false;
    }).catch(function () { return false; });
  }

  function loadBoard() {
    if (!apiOn() || !window.TKB_API || !TKB_API.leaderboard) return Promise.resolve();
    var boardP = TKB_API.leaderboard().then(function (res) {
      if (res.status === 200 && res.json) {
        var list = res.json.leaderboard;
        boardData = Array.isArray(list) ? list : [];
        boardMeta = res.json.board_meta || null;
        if (res.json.totals) supplyTotals = res.json.totals;
      }
    }).catch(function () { /* keep last board */ });
    var totP = (TKB_API.supplyOverview ? TKB_API.supplyOverview() : Promise.resolve({ status: 0 })).then(function (res) {
      if (res && res.status === 200 && res.json) {
        supplyTotals = res.json.totals || res.json;
      }
    }).catch(function () { /* keep last totals */ });
    return Promise.all([boardP, totP]);
  }

  function myBoardId() {
    if (!isLive() || !session || !session.me || !session.me.profile) return null;
    return session.me.profile.id || null;
  }

  function boardRowsForTab(tab) {
    var list = boardData || [];
    if (tab === "human") return list.filter(function (r) { return !r.is_bot; });
    if (tab === "bot") return list.filter(function (r) { return !!r.is_bot; });
    return list.slice();
  }

  function boardRank(row, tab) {
    if (!row) return null;
    if (tab === "human" || tab === "bot") return Number(row.group_place || 0) || null;
    return Number(row.place || row.rank || 0) || null;
  }

  function findMyBoardRow() {
    var id = myBoardId();
    if (!id || !boardData) return null;
    var found = null;
    boardData.forEach(function (r) {
      if (String(r.id) === String(id)) found = r;
    });
    return found;
  }


  function boardStamp(meta) {
    if (!meta) return "按持仓当前价值排名";
    var sec = Number(meta.quote_age_seconds);
    var mode = meta.mark_mode === "live" ? "按实时市值" : "按收盘价";
    if (!Number.isFinite(sec) || !meta.quote_as_of) {
      return "按持仓当前价值排名（暂用最近收盘价）";
    }
    var mins = Math.max(0, Math.round(sec / 60));
    if (mins <= 0) return mode + "，刚刚更新";
    if (mins < 60) return mode + "，" + mins + " 分钟前更新";
    return mode + "，" + Math.floor(mins / 60) + " 小时前更新";
  }

  /** Leaderboard amounts in USDT; falls back to TK x 0.01 for an older server. */
  function boardU(r, key, signed) {
    var map = { equity: ["equity_usdt_micros", "equity_cents"], pnl: ["pnl_usdt_micros", "pnl_cents"], realized: ["realized_pnl_usdt_micros", "realized_pnl_cents"], floating: ["floating_pnl_usdt_micros", "floating_pnl_cents"] };
    var k = map[key];
    var v = r[k[0]] != null ? Number(r[k[0]]) : Number(r[k[1]] || 0) * 100;
    return fmtU(v, signed);
  }

  function renderBoard(opts) {
    if (!apiOn()) return "";
    var options = opts || {};
    var limit = options.limit || 0;
    var tab = boardFilter === "human" || boardFilter === "bot" ? boardFilter : "all";
    var html = '<h2 class="section">比赛排行榜</h2><section class="card">';
    html += '<div class="seg2 board-tabs" role="tablist" aria-label="排行榜分类">';
    [["all", "全部"], ["human", "真人"], ["bot", "机器人"]].forEach(function (item) {
      html += '<button type="button" role="tab" class="' + (tab === item[0] ? "on" : "") + '" data-action="board-filter" data-value="' + item[0] + '" aria-selected="' + (tab === item[0] ? "true" : "false") + '">' + item[1] + "</button>";
    });
    html += "</div>";
    if (supplyTotals && supplyTotals.issued_cents) {
      html += '<p class="muted board-rank-note">初始发行 ' + formatCoins(supplyTotals.issued_cents) + " 枚 · 累计增发 " + formatCoins(supplyTotals.minted_cents || 0) + " 枚 · 累计销毁 " + formatCoins(supplyTotals.burned_cents || 0) + " 枚 · 在外流通 " + formatCoins(supplyTotals.client_equity_cents || 0) + " 枚 · 系统库存 " + formatCoins(supplyTotals.treasury_cents) + " 枚 · 储备 " + fmtU(supplyTotals.reserve_micros || 0) + " USDT。</p>";
    }
    html += '<p class="muted board-rank-note board-stamp">' + esc(boardStamp(boardMeta)) + "。</p>";
    html += '<p class="muted board-rank-note">统一用 USDT 计：权益 =（可用太空币 + 持仓当前价值）× 基础价 + 模拟 USDT。盈亏 = 权益 − 10,000 USDT（老账户开户的 100 万枚按 0.01 也是 10,000 USDT）。币价涨跌也会算进盈亏。刚买期权时当前价值通常低于权利金，会先看到浮亏。</p>';
    if (tab === "all") {
      html += '<p class="muted board-rank-note">真人和机器人排在同一张总榜上。下面的名次是总榜名次。</p>';
    } else if (tab === "human") {
      html += '<p class="muted board-rank-note">只看真人选手。下面的名次是真人里的名次。</p>';
    } else {
      html += '<p class="muted board-rank-note">只看机器人选手。下面的名次是机器人里的名次。机器人会标明「机器人」。</p>';
    }
    if (boardData == null) {
      html += '<p class="empty">排行榜加载中…</p></section>';
      return html;
    }
    if (!boardData.length) {
      html += '<p class="empty">还没有上榜的账户。登录后会进入统一账本的比赛。</p></section>';
      return html;
    }
    var mine = findMyBoardRow();
    if (isLive() && mine) {
      var totalRank = boardRank(mine, "all");
      var groupRank = boardRank(mine, mine.is_bot ? "bot" : "human");
      var groupWord = mine.is_bot ? "机器人" : "真人";
      html += '<div class="board-me">';
      html += '<div class="k">你的名次</div>';
      html += '<div class="board-me-rank">总榜第 ' + esc(totalRank) + " 名</div>";
      if (groupRank) html += "<p>" + groupWord + "里第 " + esc(groupRank) + " 名 · 权益 " + boardU(mine, "equity") + " U</p>";
      html += '<p class="muted">盈亏 ' + boardU(mine, "pnl", true) + " U"
        + " · 已兑现 " + boardU(mine, "realized", true) + " U"
        + " · 浮动 " + boardU(mine, "floating", true) + " U</p>";
      html += "</div>";
    } else if (isLive() && !mine) {
      html += '<div class="board-me"><p>你已登录，但还没出现在这张榜上。</p></div>';
    }
    var filtered = boardRowsForTab(tab);
    var humans = boardRowsForTab("human").length;
    var bots = boardRowsForTab("bot").length;
    html += '<p class="muted board-count">一共 ' + boardData.length + " 名 · 真人 " + humans + " · 机器人 " + bots;
    if (tab !== "all") html += " · 正在看 " + filtered.length + " 名";
    html += "</p>";
    if (!filtered.length) {
      html += '<p class="empty">这一类里暂时还没有选手。</p></section>';
      return html;
    }
    var myId = mine && mine.id;
    var rows = filtered.filter(function (r) { return !(myId && String(r.id) === String(myId)); });
    if (limit) rows = rows.slice(0, limit);
    var rankHead = "名次";
    html += '<table class="admin-table"><thead><tr><th>' + rankHead + '</th><th>账户</th><th class="num">权益 U</th><th class="num">盈亏 U</th><th class="num">持仓</th></tr></thead><tbody>';
    function renderRow(r, forceMe) {
      var name = esc(r.display_name || "匿名");
      if (r.is_bot) name += ' <span class="mode-badge">🤖 机器人</span>';
      if (forceMe) name = "你 · " + name;
      var pnl = r.pnl_usdt_micros != null ? Number(r.pnl_usdt_micros) : Number(r.pnl_cents || 0);
      var cls = pnl > 0 ? "up" : (pnl < 0 ? "down" : "");
      var sign = pnl > 0 ? "+" : "";
      var trClass = forceMe || (myId && String(r.id) === String(myId)) ? ' class="is-me"' : "";
      return "<tr" + trClass + "><td>" + esc(boardRank(r, tab) || r.place || "—") + "</td><td>" + name + "</td><td class=\"num\">"
        + boardU(r, "equity") + "</td><td class=\"num " + cls + "\">"
        + boardU(r, "pnl", true) + "</td><td class=\"num\">" + esc(r.open_positions) + "</td></tr>";
    }
    if (mine && (tab === "all" || (tab === "bot" && mine.is_bot) || (tab === "human" && !mine.is_bot))) {
      html += renderRow(mine, true);
    }
    rows.forEach(function (r) { html += renderRow(r, false); });
    html += "</tbody></table>";
    if (options.linkToDash) {
      html += '<p class="board-more"><button type="button" class="ghost" data-action="goto" data-value="dash">查看全部排行榜</button></p>';
    } else if (limit && filtered.length > rows.length + (mine ? 1 : 0)) {
      html += '<p class="muted hint">上面先列出一部分，完整榜请在这一页向下看，或点「查看全部排行榜」。</p>';
    }
    html += "</section>";
    return html;
  }

  function underlyingBySymbol(symbol) {
    if (!market || !market.underlyings) return null;
    for (var i = 0; i < market.underlyings.length; i++) {
      if (market.underlyings[i].symbol === symbol) return market.underlyings[i];
    }
    return null;
  }

  // ---------- universe helpers ----------
  var U = window.TKB_UNIVERSE;
  var MARKET_PAGE = 20;
  var SEARCH_LIMIT = 50;
  var marketShown = {};
  var marketQuery = {};

  function tradableList(marketId) {
    if (!market || !market.underlyings) return [];
    return U ? U.tradable(market.underlyings, marketId) : market.underlyings.filter(function (u) { return !marketId || u.market === marketId; });
  }

  function hotList(marketId, n) {
    if (!market || !market.underlyings) return [];
    return U ? U.hot(market.underlyings, marketId, n || 40) : tradableList(marketId);
  }

  function searchList(query, marketId) {
    if (!market || !market.underlyings) return [];
    if (U) return U.search(market.underlyings, query, marketId, T.matchesQuery);
    return T.filterUnderlyings(market.underlyings, query, marketId || "ALL");
  }

  function countText(n) {
    return Number(n || 0).toLocaleString("en-US");
  }

  function parseNotional(text) {
    var cleaned = String(text == null ? "" : text).replace(/,/g, "").trim();
    if (!cleaned) return null;
    var n = Number(cleaned);
    if (!Number.isFinite(n) || n <= 0) return null;
    return Math.round(n * 100);
  }

  function changeInfo(price, prev) {
    if (!(prev > 0) || !(price > 0)) return null;
    var pct = (price - prev) / prev;
    var cls = pct > 0 ? "up" : pct < 0 ? "down" : "flat";
    var word = pct > 0 ? "涨" : pct < 0 ? "跌" : "平";
    var sign = pct > 0 ? "+" : "";
    return { cls: cls, text: word + " " + sign + (pct * 100).toFixed(2) + "%" };
  }

  // ---------- routing ----------
  // #/ home · #/m/CN market · #/o/SYMBOL/side/tenor order · #/positions #/wallet #/dash #/guide
  var route = { view: "home", market: null };
  var MARKETS = [
    { id: "CN", title: "A股", sub: "沪深个股" },
    { id: "HK", title: "港股", sub: "香港个股" },
    { id: "US", title: "美股", sub: "含中概股" },
  ];
  var homeQuery = "";
  var moversDir = "up";
  var bannerTimer = null;

  function marketMeta(id) {
    for (var i = 0; i < MARKETS.length; i++) if (MARKETS[i].id === id) return MARKETS[i];
    return null;
  }

  function parseHash() {
    var h = (location.hash || "").replace(/^#\/?/, "");
    var parts = h.split("/").map(function (x) { return decodeURIComponent(x); });
    if (parts[0] === "m" && marketMeta(parts[1])) return { view: "market", market: parts[1] };
    if (parts[0] === "o" && parts[1]) {
      return {
        view: "order",
        symbol: parts[1],
        side: parts[2] === "put" ? "put" : parts[2] === "call" ? "call" : null,
        tenor: parts[3] === "30" ? 30 : parts[3] === "15" ? 15 : null,
      };
    }
    if (["positions", "wallet", "dash", "guide", "admin", "pool"].indexOf(parts[0]) !== -1) return { view: parts[0] };
    return { view: "home" };
  }

  function go(hash) {
    var target = "#/" + hash;
    if (location.hash === target) {
      applyRoute();
    } else {
      location.hash = target;
    }
  }

  function applyRoute() {
    var r = parseHash();
    route = r;
    if (r.view === "order") {
      draft.symbol = r.symbol;
      if (r.side) draft.side = r.side;
      if (r.tenor) draft.tenor = r.tenor;
    }
    render();
    window.scrollTo(0, 0);
    if ((r.view === "wallet" || r.view === "pool") && (!tkMarket || Date.now() - tkMarketAt > 8000)) {
      loadTkMarket().then(function () {
        if (route.view !== r.view) return;
        var ae = document.activeElement;
        if (ae && ae.id === "ex-amount") refreshExchangeBill(); else render();
      });
    }
  }

  function orderHash(symbol, side, tenor) {
    return "o/" + encodeURIComponent(symbol) + "/" + (side || draft.side) + "/" + (tenor || draft.tenor);
  }

  function formatBjClock(iso, withSec) {
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    var bj = new Date(d.getTime() + 8 * 3600000);
    var p = function (n) { return String(n).padStart(2, "0"); };
    var out = p(bj.getUTCMonth() + 1) + "-" + p(bj.getUTCDate()) + " " + p(bj.getUTCHours()) + ":" + p(bj.getUTCMinutes());
    if (withSec) out += ":" + p(bj.getUTCSeconds());
    return out;
  }

  function shortOrderNo(p) {
    var id = String((p && p.id) || "");
    if (!id) return "—";
    if (/^\d+$/.test(id)) return "#" + id;
    var compact = id.replace(/-/g, "");
    return "#" + compact.slice(-6).toUpperCase();
  }

  function positionOpenedLabel(p) {
    if (p && p.opened_at) {
      var clock = formatBjClock(p.opened_at);
      if (clock) return clock;
    }
    return (p && p.opened_on) || "";
  }

  function waitForPaint() {
    return new Promise(function (resolve) {
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(function () {
          requestAnimationFrame(function () { setTimeout(resolve, 80); });
        });
      } else {
        setTimeout(resolve, 80);
      }
    });
  }

  // A quote older than this is not "实时" even while the market is open (US overnight, feed gaps).
  var QUOTE_STALE_MS = 20 * 60000;
  function quoteStale(u) {
    if (!u || !u.price_time) return false;
    var t = Date.parse(u.price_time);
    return Number.isFinite(t) && Date.now() - t > QUOTE_STALE_MS;
  }

  var SESSION_NAME = { overnight: "夜盘", pre: "盘前", post: "盘后" };

  function sessionName(u) {
    return u && u.price_session && SESSION_NAME[u.price_session] ? SESSION_NAME[u.price_session] : "";
  }

  function liveBadge(u, marketId) {
    if (u && u.live && sessionName(u) && marketOpenFor(u, marketId)) return '<span class="live-badge night">' + sessionName(u) + "</span>";
    if (u && u.live && marketOpenFor(u, marketId) && quoteStale(u)) return '<span class="live-badge closed">最新价</span>';
    if (!marketOpenFor(u, marketId)) {
      return '<span class="live-badge closed">' + esc(closePriceLabel(u || (marketId && market && market.underlyings ? market.underlyings.filter(function (x) { return x.market === marketId; })[0] : null))) + "</span>";
    }
    var delayed = (u && u.live_delayed) || marketId === "HK";
    if (u && u.live) {
      return delayed
        ? '<span class="live-badge delayed">延时</span>'
        : '<span class="live-badge">实时</span>';
    }
    return "";
  }

  function priceStamp(u) {
    if (!marketOpenFor(u)) {
      return '<span class="live-badge closed">' + esc(closePriceLabel(u)) + "</span>";
    }
    var badge = liveBadge(u);
    if (u.price_kind === "live" && u.price_time && sessionName(u)) {
      return badge + " " + sessionName(u) + "价 " + formatBjClock(u.price_time, true) + " 北京时间";
    }
    if (u.price_kind === "live" && u.price_time && quoteStale(u)) {
      return badge + " 报价时间 " + formatBjClock(u.price_time) + " 北京时间";
    }
    if (u.price_kind === "live" && u.price_time) {
      var label = u.live_delayed ? "延时价" : "实时价";
      return badge + " " + label + " " + formatBjClock(u.price_time, true) + " 北京时间";
    }
    if (u.price_time) return "快照 " + formatBjClock(u.price_time) + " 北京时间";
    return "收盘价 " + esc(u.as_of || "");
  }

  function marketStamp(list, id) {
    var upd = market.market_updated_at && market.market_updated_at[id] ? market.market_updated_at[id] : market.updated_at;
    var sample = list && list[0];
    if (!marketOpenFor(sample, id)) {
      return '<span class="live-badge closed">' + esc(closePriceLabel(sample)) + "</span>"
        + (upd ? " · 数据更新 " + formatBjClock(upd) + " 北京时间" : "");
    }
    var live = list.filter(function (u) { return u.price_kind === "live" && u.price_time; });
    if (live.length) {
      var latest = live.map(function (u) { return u.price_time; }).sort().pop();
      var nightRow = live.filter(function (u) { return sessionName(u); })[0];
      if (nightRow && !quoteStale({ price_time: latest })) return '<span class="live-badge night">' + sessionName(nightRow) + "价</span> " + formatBjClock(latest, true) + " 北京时间";
      if (quoteStale({ price_time: latest })) return '<span class="live-badge closed">最新价</span> ' + formatBjClock(latest) + " 北京时间";
      var delayed = live.some(function (u) { return u.live_delayed; }) || id === "HK";
      var badge = delayed ? '<span class="live-badge delayed">延时</span>' : '<span class="live-badge">实时</span>';
      return badge + " " + formatBjClock(latest, true) + " 北京时间";
    }
    return "收盘价 " + esc(sample ? sample.as_of : "") + " · 数据更新 " + formatBjClock(upd) + " 北京时间";
  }

  function changeBadge(u) {
    var chg = changeInfo(u.price, u.prev_close);
    if (!chg) return '<span class="change flat">—</span>';
    return '<span class="change ' + chg.cls + '">' + esc(chg.text) + "</span>";
  }

  function sessionChip(id) {
    var s = T.marketSession(id, new Date());
    if (!s) return "";
    return '<span class="status ' + (s.open ? "status-open" : "status-closed") + '"><i></i>' + esc(s.label) + "</span>"
      + (s.nextOpenLabel ? '<small class="next-open">' + esc(s.nextOpenLabel) + "</small>" : "");
  }

  function feedNotice(marketId) {
    if (!market) return "";
    var openId = marketId;
    if (!openId) {
      var found = MARKETS.find(function (m) { var s = T.marketSession(m.id, new Date()); return s && s.open; });
      openId = found && found.id;
    }
    if (!openId) return "";
    var sess = T.marketSession(openId, new Date());
    if (!sess || !sess.open) return "";
    var liveOk = market.underlyings && market.underlyings.some(function (u) { return u.market === openId && u.live && !liveCtl.fails; });
    if (liveOk) return "";
    var failed = liveCtl.fails >= 3;
    var stamp = market.market_updated_at && market.market_updated_at[openId] ? market.market_updated_at[openId] : market.updated_at;
    var ageMin = stamp ? (Date.now() - new Date(stamp).getTime()) / 60000 : Infinity;
    var staleLimit = openId === "US" ? 40 : 360;
    if (!failed && !(ageMin > staleLimit)) return "";
    var when = stamp ? formatBjClock(stamp, true) : "未知时间";
    var why = failed ? "实时行情暂时连不上" : "实时行情未更新";
    return '<p class="feed-note" role="status">' + why + "，正在用 " + esc(when) + " 的快照。</p>";
  }

  // ---------- home ----------
  function bannerSlides() {
    var updated = market ? formatUpdated(market.updated_at) : "加载中";
    var notice = market && market.notice ? market.notice : "股价 1:1 记为太空币，不换汇 · 行情更新 " + updated;
    return [
      { cls: "s1", title: "太空币期权模拟盘", text: "虚拟币，不涉及真钱。" + (market ? countText(tradableList().length) + " 只" : "") + " A股 / 港股 / 美股股票和指数基金的平值期权，搜名称、代码或拼音首字母都能找到。" },
      { cls: "s2", title: "一句话玩法", text: "选股票 → 选看涨/看跌和 15/30 天 → 输入名义本金 → 支付。最多亏掉支付的钱。" },
      { cls: "s3", title: "公告", text: notice },
    ];
  }

  function renderBanner() {
    var slides = bannerSlides();
    var html = '<section class="carousel" aria-label="介绍"><div class="slides" id="slides">';
    slides.forEach(function (s, i) {
      html += '<div class="slide ' + s.cls + '" data-i="' + i + '"><div class="slide-t">' + esc(s.title) + '</div><div class="slide-x">' + esc(s.text) + "</div></div>";
    });
    html += '</div><div class="dots" id="dots">';
    slides.forEach(function (s, i) {
      html += '<button type="button" class="dot' + (i === 0 ? " on" : "") + '" data-action="slide" data-value="' + i + '" aria-label="第 ' + (i + 1) + ' 张"></button>';
    });
    html += "</div></section>";
    return html;
  }

  function startBanner() {
    clearInterval(bannerTimer);
    var el = document.getElementById("slides");
    if (!el) return;
    el.addEventListener("scroll", function () {
      var i = Math.round(el.scrollLeft / Math.max(el.clientWidth, 1));
      document.querySelectorAll("#dots .dot").forEach(function (d, k) { d.classList.toggle("on", k === i); });
    }, { passive: true });
    bannerTimer = setInterval(function () {
      var box = document.getElementById("slides");
      if (!box || document.hidden) return;
      var n = box.children.length;
      var i = Math.round(box.scrollLeft / Math.max(box.clientWidth, 1));
      scrollBoxTo(box, ((i + 1) % n) * box.clientWidth);
    }, 4500);
  }

  function renderSearchBox() {
    return '<div class="search-wrap home-search"><input id="home-search" class="stock-search" type="search" enterkeyhint="search"'
      + ' autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"'
      + ' placeholder="搜全部 ' + (market ? countText(tradableList().length) + " 只" : "股票") + '：茅台 / gzmt / 700 / PDD" value="' + esc(homeQuery) + '" aria-label="搜索股票">'
      + (homeQuery ? '<button type="button" class="search-clear" data-action="clear-search" aria-label="清空">×</button>' : "")
      + "</div>";
  }

  function stockRow(u, extra) {
    return '<button type="button" class="stock-row" data-action="open-order" data-value="' + esc(u.symbol) + '" data-symbol="' + esc(u.symbol) + '">'
      + '<span class="sr-name"><b>' + esc(u.name) + '</b><small>' + esc(u.symbol) + " · " + esc((marketMeta(u.market) || {}).title || "") + (u.group === "ADR" ? " 中概股" : "") + "</small></span>"
      + '<span class="sr-px"><span class="price">' + price(u.price) + "</span>" + changeBadge(u) + "</span>"
      + (extra || "")
      + "</button>";
  }

  function renderSearchResults() {
    var items = searchList(homeQuery, "ALL");
    if (!items.length) {
      return '<section class="card empty">没有找到「' + esc(homeQuery) + "」。试试名称里的一个字、代码里的几位数字、拼音首字母（如 gzmt）或英文代码。</section>";
    }
    var shown = items.slice(0, SEARCH_LIMIT);
    var html = '<div class="list-head">找到 ' + countText(items.length) + " 只"
      + (items.length > shown.length ? "，先显示成交最活跃的 " + shown.length + " 只，输入更多字可缩小范围" : "")
      + " · 点一下直接下单</div><div class=\"rows\">";
    shown.forEach(function (u) { html += stockRow(u); });
    return html + "</div>";
  }

  function openPnl() {
    var total = 0;
    var count = 0;
    var priced = 0;
    var today = todayLocal();
    state.positions.forEach(function (p) {
      if (p.status !== "open") return;
      count += 1;
      var u = underlyingBySymbol(p.symbol);
      if (!u || !(u.price > 0)) return;
      var sigma = u.sigma > 0 ? u.sigma : p.sigma;
      total += T.markCents(p, u.price, sigma, today) - p.premium_cents;
      priced += 1;
    });
    return { count: count, pnl: total, priced: priced };
  }

  function renderWalletSummary() {
    var o = openPnl();
    return '<button type="button" class="summary" data-action="goto" data-value="positions">'
      + '<span><small>可用余额</small><b>' + coins(state.client_cents) + "</b></span>"
      + '<span><small>持仓 ' + o.count + " 笔 · 浮动盈亏</small><b class=\"" + pnlClass(o.pnl) + '">'
      + (o.count ? coins(o.pnl, true) : "—") + "</b></span>"
      + '<span class="chev">›</span></button>';
  }

  function renderMovers(list, n, title) {
    var up = T.topMovers(list, n, "up");
    var down = T.topMovers(list, n, "down");
    var rows = moversDir === "up" ? up : down;
    var html = '<section class="movers"><div class="movers-head"><h2>' + esc(title) + "</h2>"
      + '<div class="seg2"><button type="button" class="' + (moversDir === "up" ? "on up" : "") + '" data-action="movers" data-value="up">涨幅榜</button>'
      + '<button type="button" class="' + (moversDir === "down" ? "on down" : "") + '" data-action="movers" data-value="down">跌幅榜</button></div></div>';
    if (!rows.length) {
      html += '<p class="muted">暂时没有' + (moversDir === "up" ? "上涨" : "下跌") + "的股票。</p>";
    } else {
      html += '<div class="rows">';
      rows.forEach(function (u, i) { html += stockRow(u, '<span class="rank">' + (i + 1) + "</span>"); });
      html += "</div>";
    }
    var notes = [];
    var seen = {};
    (list || []).forEach(function (u) {
      if (!u || !u.market || seen[u.market]) return;
      seen[u.market] = true;
      var title = (marketMeta(u.market) && marketMeta(u.market).title) || u.market;
      if (marketOpenFor(u, u.market)) notes.push(title + "盘中按最新价对比昨日收盘");
      else notes.push(title + " " + closePriceLabel(u) + "，对比前一交易日收盘");
    });
    html += '<p class="muted hint">' + esc(notes.length ? notes.join("；") + "。点一下直接下单。" : "点一下直接下单。") + "</p></section>";
    return html;
  }

  function renderHome() {
    var html = renderBanner();
    html += renderSearchBox();
    if (!market) {
      return html + '<section class="panel"><p>' + esc(marketError || "正在加载行情…") + "</p>"
        + '<button type="button" class="ghost" data-action="reload-market">重试</button></section>';
    }
    html += '<div id="home-results"' + (homeQuery ? "" : " hidden") + ">" + (homeQuery ? renderSearchResults() : "") + "</div>";
    html += '<div id="home-body"' + (homeQuery ? " hidden" : "") + ">";
    html += '<div class="entries">';
    MARKETS.forEach(function (m) {
      var n = tradableList(m.id).length;
      html += '<button type="button" class="entry" data-action="goto-market" data-value="' + m.id + '">'
        + '<span class="entry-t">' + m.title + "</span>"
        + '<span class="entry-s">' + m.sub + "</span>"
        + '<span class="entry-s">' + countText(n) + " 只</span>"
        + sessionChip(m.id) + "</button>";
    });
    html += "</div>";
    html += feedNotice() + renderWalletSummary();
    html += renderMovers(hotList(null, 40), 5, "今日热门");
    html += renderBoard({ limit: 10, linkToDash: true });
    html += '<p class="oneliner">权利金 ≈ 名义 × 0.4 × 波动率 × √(天数/365) × 1.08，手续费 0.2%，到期按收盘价结算。'
      + '<button type="button" class="link" data-action="goto" data-value="guide">玩法说明 ›</button></p>';
    if (marketError) html += '<p class="err">' + esc(marketError) + "</p>";
    html += "</div>";
    return html;
  }

  function refreshHomeSearch() {
    var res = document.getElementById("home-results");
    var body = document.getElementById("home-body");
    if (!res || !body || !market) return;
    res.hidden = !homeQuery;
    body.hidden = !!homeQuery;
    res.innerHTML = homeQuery ? renderSearchResults() : "";
    var wrap = document.querySelector(".home-search");
    var clear = wrap && wrap.querySelector(".search-clear");
    if (wrap && homeQuery && !clear) {
      wrap.insertAdjacentHTML("beforeend", '<button type="button" class="search-clear" data-action="clear-search" aria-label="清空">×</button>');
    } else if (clear && !homeQuery) {
      clear.remove();
    }
  }

  // ---------- market page ----------
  function optionGrid(u) {
    if (!(u.sigma > 0)) return '<p class="muted">暂无波动率，不能报价。</p>';
    var html = '<div class="optgrid">';
    [15, 30].forEach(function (days) {
      ["call", "put"].forEach(function (side) {
        var rate = T.premiumRate(u.sigma, days);
        html += '<button type="button" class="opt ' + side + '" data-action="pick-option" data-value="'
          + esc(u.symbol) + "|" + side + "|" + days + '">'
          + '<span class="opt-k">' + days + "天" + sideLabel(side) + "</span>"
          + '<span class="opt-pct">' + formatPct(rate) + "</span>"
          + '<span class="opt-sub">每1万 ' + esc(formatCoins(Math.round(rate * REF_CENTS))) + "</span>"
          + "</button>";
      });
    });
    return html + "</div>";
  }

  function stockCard(u) {
    return '<article class="card stock-card" data-symbol="' + esc(u.symbol) + '">'
      + '<div class="card-head"><div><div class="name">' + esc(u.name) + '</div><div class="symbol">' + esc(u.symbol)
      + (u.group === "ADR" ? " · 中概股" : "") + "</div></div>"
      + '<div class="px"><div class="price">' + price(u.price) + "</div>" + changeBadge(u) + "</div></div>"
      + optionGrid(u)
      + '<p class="muted hint">权利金占名义本金的比例 · 手续费另收 0.2% · 波动率 ' + formatSigma(u.sigma) + " " + esc(u.sigma_label || "")
      + (u.stale ? " · 沿用上次数据" : "") + ' · <span class="live-stamp">' + priceStamp(u) + "</span></p>"
      + "</article>";
  }

  function marketListItems(m) {
    var q = marketQuery[m.id] || "";
    return q ? searchList(q, m.id) : tradableList(m.id).sort(U ? U.byRank : function () { return 0; });
  }

  function renderMarketListBody(m) {
    var items = marketListItems(m);
    var q = marketQuery[m.id] || "";
    var shown = Math.max(MARKET_PAGE, marketShown[m.id] || MARKET_PAGE);
    var html = "";
    if (!items.length) {
      return '<section class="card empty">' + esc(m.title) + "里没有找到「" + esc(q) + "」。</section>";
    }
    items.slice(0, shown).forEach(function (u) { html += stockCard(u); });
    if (items.length > shown) {
      html += '<button type="button" class="ghost more-stocks" data-action="more-stocks" data-value="' + m.id + '">再显示 '
        + Math.min(MARKET_PAGE, items.length - shown) + " 只（已显示 " + countText(shown) + " / " + countText(items.length) + "）</button>";
    }
    return html;
  }

  function renderMarketList(m) {
    var all = tradableList(m.id);
    var q = marketQuery[m.id] || "";
    var html = '<h2 class="group-title">全部' + m.title + ' <span class="group-n">' + countText(all.length) + " 只</span>"
      + '<small class="group-sub">按近20日成交额排序</small></h2>';
    html += '<div class="search-wrap market-search"><input id="market-search" class="stock-search" type="search" enterkeyhint="search"'
      + ' autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" data-market="' + m.id + '"'
      + ' placeholder="在' + esc(m.title) + '里搜：名称 / 代码 / 拼音首字母" value="' + esc(q) + '" aria-label="搜索' + esc(m.title) + '"></div>';
    html += '<div id="market-list">' + renderMarketListBody(m) + "</div>";
    return html;
  }

  function refreshMarketList(marketId) {
    var box = document.getElementById("market-list");
    var m = marketMeta(marketId);
    if (!box || !m) return;
    box.innerHTML = renderMarketListBody(m);
    scheduleLive(150);
  }

  function renderMarketPage() {
    var m = marketMeta(route.market);
    if (!market) return '<section class="panel"><p>' + esc(marketError || "正在加载行情…") + "</p></section>";
    var list = tradableList(m.id);
    var s = T.marketSession(m.id, new Date());
    var html = '<div class="pagebar"><button type="button" class="back" data-action="goto" data-value="">‹ 首页</button><h1>' + m.title + " · " + m.sub + "</h1></div>";
    html += '<section class="hours"><div><small>交易时间（北京时间）</small><b>' + esc(s.hours) + "</b></div>"
      + '<div class="hours-status"><span class="status ' + (s.open ? "status-open" : "status-closed") + '"><i></i>' + esc(m.title + s.label) + "</span>"
      + (s.nextOpenLabel ? '<small class="next-open">' + esc(s.nextOpenLabel) + "</small>" : "") + "</div></section>";
    html += '<div class="stamp"><span id="market-stamp">' + marketStamp(list, m.id) + '</span><button type="button" class="link" data-action="reload-market">刷新</button></div>';
    html += feedNotice(m.id);
    html += '<p class="muted hint">节假日已计入上方状态。模拟盘休市时也能下单（按最近收盘价）' + (m.id === "US" ? "；但美股在交易时段（含夜盘）如果这只股票暂时没有新报价，会先暂停下单" : "") + '。行权价 = 下单时的最新价'
      + (m.id === "HK" ? "（港股免费行情大约晚 15 分钟）" : "（页面打开时约每 4 秒更新）") + "。</p>";
    html += renderMovers(hotList(m.id, 40), 3, m.title + "涨跌榜");
    html += renderMarketList(m);
    html += '<p class="muted hint">点任意一格（如「15天看涨」）直接进入下单。</p>';
    return html;
  }

  // ---------- order ----------
  var US_FRESH_MS = 45 * 60000;
  /** US stocks need a trade within 45 minutes while the market counts as open (regular hours or the 23/5 night session). */
  function usQuoteFresh(u) {
    if (!u || u.price_kind !== "live" || !u.price_time) return false;
    var t = new Date(u.price_time).getTime();
    return Number.isFinite(t) && Date.now() - t <= US_FRESH_MS;
  }

  function orderPreview() {
    var u = underlyingBySymbol(draft.symbol);
    var cents = parseNotional(draft.notional);
    if (!u) return { error: "找不到这只股票" };
    if (u.active === false) return { error: "这只股票已不在可交易名单里，暂不能新开仓（已有持仓照常到期结算）", underlying: u };
    if (!(u.price > 0) || !(u.sigma > 0)) return { error: "这只股票暂时没有价格或波动率", underlying: u };
    if (u.market === "US" && marketOpenFor(u) && !usQuoteFresh(u)) {
      return { error: "美股夜盘暂无这只股票的新报价，暂不能下单。" + (u.price_time && u.price_kind === "live" ? "最近成交在 " + formatBjClock(u.price_time) + " 北京时间。" : "稍后再试。"), underlying: u };
    }
    if (cents == null) return { error: "请输入名义本金（太空币）", underlying: u };
    if (cents < T.MIN_NOTIONAL_CENTS) return { error: "名义本金至少 100 太空币", underlying: u };
    var q = T.quoteCents(u.sigma, Number(draft.tenor), cents);
    var error = "";
    if (q.totalCents > state.client_cents) {
      error = "余额不足：需要 " + formatCoins(q.totalCents) + "，可用 " + formatCoins(state.client_cents);
    }
    return {
      error: error,
      quote: q,
      underlying: u,
      notionalCents: cents,
      expiry: T.addDays(todayLocal(), Number(draft.tenor)),
      be: T.breakEven(draft.side, u.price, cents, q.totalCents),
    };
  }

  function renderOrder() {
    if (!market) return '<section class="panel"><p>' + esc(marketError || "行情还没加载，暂时不能下单。") + "</p></section>";
    var u = underlyingBySymbol(draft.symbol);
    var back = u ? "m/" + u.market : "";
    var html = '<div class="pagebar"><button type="button" class="back" data-action="back" data-value="' + esc(back) + '">‹ 返回</button><h1>下单</h1></div>';
    if (!u) return html + '<section class="card empty">找不到这只股票。<div class="card-actions"><button type="button" class="primary" data-action="goto" data-value="">回首页</button></div></section>';
    html += '<section class="card order-stock" data-symbol="' + esc(u.symbol) + '"><div class="card-head"><div><div class="name">' + esc(u.name) + '</div><div class="symbol">'
      + esc(u.symbol) + " · " + esc(marketMeta(u.market).title) + "</div></div>"
      + '<div class="px"><div class="price">' + price(u.price) + "</div>" + changeBadge(u) + "</div></div>"
      + '<p class="muted hint">行权价 = 最新价 <span class="strike-px">' + esc(T.formatPriceCoins(u.price)) + '</span>（平值）· <span class="live-stamp">' + priceStamp(u) + "</span> · 波动率 " + formatSigma(u.sigma) + " " + esc(u.sigma_label || "") + "</p>"
      + '<div class="intra" id="intra" data-market="' + esc(u.market) + '"></div></section>';
    html += '<div class="step">① 选期权</div><div class="optgrid order-grid">';
    [15, 30].forEach(function (days) {
      ["call", "put"].forEach(function (side) {
        var on = draft.side === side && Number(draft.tenor) === days;
        var rate = T.premiumRate(u.sigma, days);
        html += '<button type="button" class="opt ' + side + (on ? " on" : "") + '" aria-pressed="' + on + '" data-action="set-option" data-value="' + side + "|" + days + '">'
          + '<span class="opt-k">' + days + "天" + sideLabel(side) + "</span>"
          + '<span class="opt-pct">' + formatPct(rate) + "</span>"
          + '<span class="opt-sub">' + (side === "call" ? "看它涨" : "看它跌") + "</span></button>";
      });
    });
    html += "</div>";
    html += '<div class="step">② 名义本金（太空币）</div>'
      + '<input id="notional" type="text" inputmode="decimal" enterkeyhint="done" autocomplete="off" value="' + esc(draft.notional) + '" aria-label="名义本金">'
      + '<div class="quick">'
      + [["10000", "1万"], ["50000", "5万"], ["100000", "10万"]].map(function (q) {
        var on = String(parseNotional(draft.notional)) === String(Number(q[0]) * 100);
        return '<button type="button" class="' + (on ? "on" : "") + '" data-action="notional" data-value="' + q[0] + '">' + q[1] + "</button>";
      }).join("")
      + "</div>"
      + '<p class="muted hint notional-hint">名义本金 = 你押注的那部分股票的市值。涨跌多少，就按这个金额的比例算盈亏。</p>';
    html += '<div class="step">③ 费用明细</div><section class="bill" id="bill"></section>';
    html += '<div class="order-dock" id="order-dock"><button type="button" class="primary submit" id="submit-order" data-action="submit-order">支付</button>'
      + '<div id="dock-risk"></div>'
      + '<p class="dock-note" id="dock-note"></p></div>';
    return html;
  }

  // Risk limits known on the client (from tk_market.risk). The server re-checks every order,
  // including the per-symbol platform total, which only it can see.
  // T-15: trial mode (not logged in, local ledger) has no risk limits at all.
  var orderRiskErr = null;
  function myOpenNotionalCents() {
    return (state.positions || []).filter(function (x) { return x.status === "open"; })
      .reduce(function (a, x) { return a + Number(x.notional_cents || 0); }, 0);
  }
  function riskUsageText(open, cap) {
    return "已用 " + formatCoins(open) + " / 上限 " + formatCoins(cap) + "，还可开 " + formatCoins(Math.max(cap - open, 0)) + " 枚";
  }
  function localRiskCheck(p) {
    if (!isLive()) return null;
    var r = tkMarket && tkMarket.risk;
    if (!r || !r.enabled || !p || !p.underlying) return null;
    var n = Number(p.notionalCents || 0);
    if (r.single_order_cents > 0 && n > r.single_order_cents) {
      return { code: "SINGLE_ORDER", msg: "单笔上限 " + formatCoins(r.single_order_cents) + " 枚，请调小金额", close: false };
    }
    if (r.user_open_cents > 0) {
      var open = myOpenNotionalCents();
      if (open + n > r.user_open_cents) {
        return { code: "USER_OPEN", msg: riskUsageText(open, r.user_open_cents), close: true };
      }
    }
    if (orderRiskErr && orderRiskErr.key === p.underlying.symbol + ":" + n) return orderRiskErr;
    return null;
  }

  // Rewrite the server's RISK_LIMIT rejection into the same clear wording.
  function serverRiskError(json, p) {
    var r = (tkMarket && tkMarket.risk) || {};
    var limit = String((json && json.limit) || "");
    var raw = (json && json.error) || "下单失败";
    if (!limit) {
      if (/单笔/.test(raw)) limit = "SINGLE_ORDER";
      else if (/你的未到期/.test(raw)) limit = "USER_OPEN";
      else if (/总敞口已满/.test(raw)) limit = "SYMBOL_FULL";
      else if (/总敞口只剩/.test(raw)) limit = "SYMBOL_ROOM";
    }
    var sym = (p && p.underlying && p.underlying.name) || "该股票";
    if (limit === "SINGLE_ORDER" && r.single_order_cents > 0) {
      return { code: limit, msg: "单笔上限 " + formatCoins(r.single_order_cents) + " 枚，请调小金额", close: false };
    }
    if (limit === "USER_OPEN" && r.user_open_cents > 0) {
      return { code: limit, msg: riskUsageText(myOpenNotionalCents(), r.user_open_cents), close: true };
    }
    if (limit === "SYMBOL_FULL") {
      return { code: limit, msg: sym + " 平台敞口已满，请换一只或稍后再试", close: false };
    }
    if (limit === "SYMBOL_ROOM") {
      var room = Number((json && json.room_cents) || 0);
      return { code: limit, msg: sym + " 平台敞口只剩 " + formatCoins(room) + " 枚，请调小金额或换一只", close: false };
    }
    return { code: limit, msg: raw, close: false };
  }

  // The button lives in the fixed pay bar so it is never hidden behind it.
  function syncRiskCloseButton(rk) {
    var box = document.getElementById("dock-risk");
    var dock = document.getElementById("order-dock");
    var show = !!(rk && rk.close);
    if (box) box.innerHTML = show ? '<button type="button" class="ghost risk-close" data-action="goto" data-value="positions">去平仓</button>' : "";
    if (dock) dock.classList.toggle("has-risk-close", show);
  }

  function fillBill() {
    var bill = document.getElementById("bill");
    var button = document.getElementById("submit-order");
    var note = document.getElementById("dock-note");
    if (!bill || !button) return;
    var p = orderPreview();
    var rk = null;
    if (!p.quote) {
      syncRiskCloseButton(null);
      bill.innerHTML = '<p class="err">' + esc(p.error) + "</p>";
      button.disabled = true;
      button.textContent = sessionPending ? "正在登录…" : "支付";
      note.innerHTML = "";
      return;
    }
    // T-15: a risk-limit reason is shown even when the balance is also short
    if (!p.error || p.error.indexOf("余额不足") === 0) {
      rk = localRiskCheck(p);
      if (rk) p.error = rk.msg;
    }
    syncRiskCloseButton(rk);
    var q = p.quote;
    var u = p.underlying;
    var call = draft.side === "call";
    var bePct = formatPct(p.be.pct);
    var overBalance = !!p.error && p.error.indexOf("余额不足") === 0;
    if (p.error && (rk || (overBalance && q.totalCents > 5 * (state.client_cents || 0) && q.totalCents > 1e9))) {
      // way over the limit or the balance: show just the reason, not absurd premium figures
      bill.innerHTML = '<div class="bill-title">' + esc(u.name) + " · " + draft.tenor + "天" + sideLabel(draft.side) + "</div>"
        + '<div class="row"><span>名义本金</span><b id="bill-notional">' + coins(p.notionalCents) + "</b></div>"
        + '<p class="err">' + esc(p.error) + "</p>"
        // T-15: the repeated "金额超出可用额度" line only for a balance shortage
        + (overBalance && !rk ? '<p class="muted hint">金额超出可用额度，费用明细先不显示，调小后再看。</p>' : "")
        + (overBalance ? '<p class="ex-hint">太空币不够？你有 ' + esc(fmtU(state.usdt_micros || 0)) + ' 模拟 USDT，可以先换成太空币。<button type="button" class="ghost" data-action="goto-exchange">去兑换</button></p>' : "");
      button.disabled = true;
      button.textContent = sessionPending ? "正在登录…" : "支付";
      note.innerHTML = "";
      return;
    }
    bill.innerHTML = ""
      + '<div class="bill-title">' + esc(u.name) + " · " + draft.tenor + "天" + sideLabel(draft.side) + " · 到期 " + esc(p.expiry) + "</div>"
      + '<div class="row"><span>名义本金</span><b id="bill-notional">' + coins(p.notionalCents) + "</b></div>"
      + '<div class="row"><span>权利金（' + formatPct(q.rate) + '）</span><b id="bill-premium">' + coins(q.premiumCents) + "</b></div>"
      + '<div class="row"><span>手续费 0.2%</span><b id="bill-fee">' + coins(q.feeCents) + "</b></div>"
      + '<div class="row total"><span>合计支付</span><b id="bill-total">' + coins(q.totalCents) + "</b></div>"
      + '<div class="row loss"><span>最大亏损</span><b id="bill-maxloss">' + coins(q.totalCents) + "</b></div>"
      + '<p class="payoff" id="bill-payoff">' + (call
        ? "到期涨超过 <b>" + bePct + "</b>（股价高于 " + esc(T.formatPriceCoins(p.be.price)) + "）才开始赚；之后每多涨 1%，多赚 " + coins(Math.round(p.notionalCents / 100)) + "。"
        : "到期跌超过 <b>" + bePct + "</b>（股价低于 " + esc(T.formatPriceCoins(p.be.price)) + "）才开始赚；之后每多跌 1%，多赚 " + coins(Math.round(p.notionalCents / 100)) + "。")
      + (call ? "没涨或下跌" : "没跌或上涨") + "，最多亏掉合计支付。</p>"
      + (p.error ? '<p class="err">' + esc(p.error) + "</p>" : "")
      + (p.error && p.error.indexOf("余额不足") === 0
        ? '<p class="ex-hint">太空币不够？你有 ' + esc(fmtU(state.usdt_micros || 0)) + ' 模拟 USDT，可以先换成太空币。<button type="button" class="ghost" data-action="goto-exchange">去兑换</button></p>'
        : "");
    if (sessionPending) {
      button.disabled = true;
      button.textContent = "正在登录…";
    } else if (busy) {
      button.disabled = true;
    } else {
      button.disabled = !!p.error;
      button.innerHTML = "支付 " + coins(q.totalCents) + " 买入";
    }
    note.innerHTML = "权利金 " + coins(q.premiumCents) + " + 手续费 " + coins(q.feeCents) + " · 最多亏这么多";
  }

  // Orders: the premium rate does not depend on the price (always at the money), so a move
  // under 0.5% between the page and the server just fills at the newest price.
  function pricesMoved(a, b) {
    if (!(a > 0) || !(b > 0)) return a !== b;
    return Math.abs(a - b) / Math.max(a, b) > 0.005;
  }

  function pricesDiffer(a, b) {
    if (!(a > 0) || !(b > 0)) return a !== b;
    return Math.abs(a - b) / Math.max(a, b) > 1e-6 && Math.abs(a - b) >= 5e-5;
  }

  async function livePlace(p) {
    var btn = document.getElementById("submit-order");
    if (btn) { btn.disabled = true; btn.textContent = "正在下单…"; }
    var okey = [p.underlying.symbol, draft.side, Number(draft.tenor), p.notionalCents].join("|");
    if (!orderConfirm || orderConfirm.key !== okey) orderConfirm = { key: okey, id: newRequestId() };
    var res;
    try {
      res = await TKB_API.place({
        symbol: p.underlying.symbol,
        side: draft.side,
        tenor: Number(draft.tenor),
        notional_cents: p.notionalCents,
        expected_price: p.underlying.price,
        request_id: orderConfirm.id,
      });
    } catch (netErr) {
      // Network failed: the server may still have placed it. Keep the same request_id for the retry.
      toast("网络不通，请再点一次支付；如果刚才已经下单成功，不会重复下单");
      return;
    }
    res = res || {};
    res.json = res.json || {};
    if (res.status === 409 && res.json.code === "PRICE_CHANGED") {
      var fresh = underlyingBySymbol(draft.symbol);
      if (fresh && res.json.price > 0) {
        fresh.price = res.json.price;
      }
      patchVisibleQuotes();
      toast("价格已更新为 " + T.formatPriceCoins(res.json.price) + "，请看一眼费用再支付");
      return;
    }
    if (res.status !== 200 || !res.json.ok) {
      var msg = (res.json && res.json.error) || "下单失败";
      if (res.json && res.json.code === "RISK_LIMIT") {
        var srk = serverRiskError(res.json, p);
        msg = srk.msg;
        orderRiskErr = { key: p.underlying.symbol + ":" + p.notionalCents, code: srk.code, msg: srk.msg, close: srk.close };
        loadTkMarket();
      }
      toast(msg);
      return;
    }
    orderRiskErr = null;
    orderConfirm = null;
    await refreshLive();
    await loadBoard();
    adminData = null;
    var placed = (res.json.result && res.json.result.position) || res.json.position || res.json.preview || {};
    var paid = (res.json.quote && (res.json.quote.totalCents || res.json.quote.total_cents)) || 0;
    toast("已买入 " + p.underlying.name + " " + draft.tenor + "天" + sideLabel(draft.side) + "，行权价 " + T.formatPriceCoins(placed.strike) + "，支付 " + formatCoins(paid) + " 太空币");
    go("positions");
  }

  async function placeOrder() {
    if (!canOrder()) {
      if (sessionPending) toast("正在登录，请稍候再下单");
      return;
    }
    busy = true;
    var btn = document.getElementById("submit-order");
    if (btn) btn.disabled = true;
    try {
      var cur = underlyingBySymbol(draft.symbol);
      var shown = cur && cur.price;
      if (cur && window.TKB_LIVE) {
        if (btn) btn.textContent = "正在取最新价…";
        try {
          var ticks = await TKB_LIVE.fetchQuotes([cur]);
          applyTicks(ticks);
        } catch (ignore) { /* keep the last tick or the snapshot */ }
        var fresh = underlyingBySymbol(draft.symbol);
        if (fresh && shown && pricesMoved(fresh.price, shown)) {
          patchVisibleQuotes();
          toast("价格已更新为 " + T.formatPriceCoins(fresh.price) + "，请看一眼费用再支付");
          return;
        }
      }
      var p = orderPreview();
      var prk = null;
      if (p.quote && !p.error) { prk = localRiskCheck(p); if (prk) p.error = prk.msg; }
      if (!p.quote || p.error) {
        toast(p.error || "现在不能下单");
        if (prk) fillBill();
        return;
      }
      if (isLive()) {
        await livePlace(p);
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = "正在下单…"; }
      await waitForPaint();
      var result = T.openPosition(state, {
        symbol: p.underlying.symbol,
        name: p.underlying.name,
        side: draft.side,
        tenor: Number(draft.tenor),
        notional_cents: p.notionalCents,
        strike: p.underlying.price,
        sigma: p.underlying.sigma,
        sigma_source: p.underlying.sigma_source,
      }, new Date().toISOString(), todayLocal());
      if (!result.ok) {
        toast(result.error);
        return;
      }
      save();
      toast("已买入 " + p.underlying.name + " " + draft.tenor + "天" + sideLabel(draft.side) + "，行权价 " + T.formatPriceCoins(p.underlying.price) + "，支付 " + formatCoins(result.quote.totalCents) + " 太空币");
      go("positions");
    } catch (err) {
      toast(err.message || "下单失败");
    } finally {
      busy = false;
      fillBill();
    }
  }

  // ---------- guide ----------
  function renderGuide() {
    return '<div class="pagebar"><h1>玩法说明</h1></div>'
      + '<section class="panel guide">'
      + "<h3>买的是什么</h3><p>平值欧式期权：行权价 = 下单时的最新价。只做 15 天和 30 天，到期按收盘价现金结算；到期前也可以在持仓里提前平仓（按当前价值卖回给系统）。系统是唯一对手方，不对冲。</p>"
      + "<h3>价格怎么算</h3><p class=\"formula\">权利金比例 = 0.4 × 波动率 × √(天数/365) × 1.08</p>"
      + "<p>波动率是年化波动率，按每只股票近 60 个交易日的每日涨跌自动算，每个交易日收盘后更新（最低 15%，最高 150%）。1.08 是 8% 保证金。看涨和看跌价格相同。</p>"
      + "<h3>能买哪些股票</h3><p>A股：近20个交易日平均每天成交 1 亿元以上，不含 ST、上市不满半年和停牌的股票；港股、美股：近20日平均每天成交 1 亿港元 / 1 亿美元以上，各取成交最活跃的 300 只；另加沪深300、恒生指数、纳斯达克100、标普500 等指数基金。名单每个交易日收盘后自动更新；掉出名单的股票不能再新开仓，已有持仓照常到期结算。</p>"
      + "<p>例：波动率 = 24%、15 天 → 权利金 2.10%。名义 10,000 → 权利金 210.18，手续费 20.00，合计支付 230.18。</p>"
      + "<h3>手续费</h3><p>名义本金的 0.2%，下单时立即销毁，不退。</p>"
      + "<h3>提前平仓</h3><p>到期前随时可以在持仓里点「立即平仓」，按当前价值卖回给系统：当前价值用期权公式算（利率按 0，不含 8% 加价），再扣名义本金 0.2% 的手续费（销毁），剩下的马上回到余额。拿回的比权利金多，多出来的由系统增发；比权利金少，差额销毁。登录账户只能在这只股票开盘时平仓，价格由服务器现取；休市时按钮会显示「休市中，开盘后可平仓」。</p>"
      + "<h3>到期赚多少</h3><p>看涨赔付 = 名义 × max(结算价 / 行权价 − 1, 0)；看跌赔付 = 名义 × max(1 − 结算价 / 行权价, 0)。最大亏损就是合计支付（权利金 + 手续费）。</p>"
      + "<h3>USDT 和太空币</h3><p>新开户（真人和机器人）送 10,000 模拟 USDT，放在钱包里。USDT 是假的，不能提现、不能换成真钱，也不能直接买期权；在「钱包 → 兑换」里换成太空币（TK）后才能下单，也可以随时把太空币卖回 USDT。开始时 1 枚 = 0.01 USDT，10,000 USDT ≈ 100 万枚。老账户保留原来的 100 万枚和持仓，不另外补 USDT，想体验可以卖一部分太空币。</p>"
      + "<h3>币价怎么动</h3><p class=\"formula\">基础价 = USDT 储备 ÷ 在外流通的太空币</p>"
      + "<p>在外流通 = 真人和机器人手里的太空币（含持仓托管的权利金），系统库存里没卖出去的不算。上线时储备按 0.01 USDT/枚 给已有的太空币足额准备，所以基础价从正好 0.01 开始。按基础价买卖本身不改变基础价：买的时候 USDT 进储备、太空币从库存出来，分子分母同比例变；库存卖完后按成交价增发，同样不稀释。客户期权赚了增发 → 基础价跌；亏了和手续费销毁 → 基础价涨。</p>"
      + "<p class=\"formula\">市场价 = 基础价 ×（1 + 溢价），溢价 = 20% × tanh(最近净买入 USDT ÷ 100,000)</p>"
      + "<p>最近净买入 = 买入 USDT − 卖出 USDT，每 2 小时减半，所以没人交易时溢价慢慢回到 0。溢价最多 ±20%。一笔单按它自己把溢价推上去（或压下去）的平均值成交，单子越大滑点越大：没人交易时一次买 1 万 USDT，均价大约比基础价贵 1%（另收 0.2% 兑换费）。溢价部分和 0.2% 兑换费都留在储备里，会抬高基础价，相当于分给所有持币人。机器人也会按各自性格偶尔小额兑换（每笔不超过 300 USDT，每 5 分钟合计不超过 4,000 USDT）。</p>"
      + "<h3>发行价</h3><p class=\"formula\">买入价 = 基础价 ×（1 + 1% 发行溢价）×（1 + 市场溢价，负的按 0）</p>"
      + "<p>新币（以及从系统库存卖出的币）按发行价卖：比基础价高 1%（后台可调）。先加发行溢价，再乘市场溢价和滑点；市场热的时候买得更贵，市场冷的时候新币也不打折，最低就是发行价。多付的差价和 0.2% 兑换费都进储备，买得越多基础价越高。卖出不收发行溢价：按市场价（可能低于基础价）减 0.2% 兑换费。</p>"
      + "<h3>风控额度</h3><p>平台按赔付缓冲（起步 40,000 USDT，加上平台累计期权盈亏）设上限：单笔名义本金最多缓冲的 2%，每人未到期名义本金合计最多 5%，每只股票全平台（真人加机器人）未到期名义本金合计最多 15%。缓冲变大，额度按比例自动变大；额度按当前基础价折成太空币。超过时下单会提示原因，例如「该股票平台总敞口已满，请换一只或稍后再试」。</p>"
      + "<h3>发行、库存和手续费</h3><p>太空币初始发行 10 亿枚，存在系统库存里，兑换时从库存卖出、卖回时收回库存。客户赚了，系统增发赔付；亏了，销毁亏损的权利金。期权手续费下单时立即销毁，不退。</p>"
      + "<h3>太空币计价</h3><p>股价 1:1 记为太空币，不换汇：茅台 1000 元 = 1000 太空币，腾讯 700 港元 = 700 太空币，英伟达 500 美元 = 500 太空币。</p>"
      + "<h3>交易时间（北京时间）</h3><p>A股 9:30–11:30、13:00–15:00；港股 9:30–12:00、13:00–16:00；美股 21:30–次日04:00（夏令时）/ 22:30–次日05:00（冬令时）。周末休市。已按上交所、港交所、纽交所公布的 2026–2027 年休市和半日市安排显示（A股 2027 年官方日历尚未发布）。</p>"
      + "<h3>行情</h3><p>页面打开时，浏览器直接向腾讯行情约每 4 秒取一次最新价（只更新价格和涨跌幅；波动率仍用快照）。港股免费行情大约晚 15 分钟。取不到时退回快照。"
      + " 快照更新 " + esc(market ? formatUpdated(market.updated_at) : "—") + (marketFromCache ? " · 本机缓存" : "")
      + '。</p><button type="button" class="ghost" data-action="reload-market">刷新快照</button>'
      + (isLive()
        ? "<h3>账户</h3><p>登录后，余额和持仓记在统一账本。到期由系统自动结算。本机试用不会写进总账。</p>"
        : "<h3>测试</h3><p>试用模式下，持仓卡片底部「更多」里的「模拟快进」可以不等到期，假设股价涨跌 0 / ±5% / ±10% 立刻结算，看增发和销毁怎么走。登录后的真实仓位不会出现这个按钮。</p>")
      + '<p class="muted">模拟游戏，虚拟币，不涉及真钱。'
      + (isLive() ? "你现在用的是登录账户。" : "试用存档只保存在这台手机的浏览器里。")
      + "</p>"
      + "</section>";
  }

  // ---------- positions (持仓) ----------
  var posTab = "open"; // open | ended
  var MAX_TICK_AGE_MS = 20 * 60000;

  function findPosition(id) {
    var out = null;
    state.positions.forEach(function (p) { if (String(p.id) === String(id)) out = p; });
    return out;
  }

  function pctText(x, digits) {
    if (!Number.isFinite(x)) return "—";
    var sign = x > 0 ? "+" : x < 0 ? "−" : "";
    return sign + Math.abs(x).toFixed(digits == null ? 1 : digits) + "%";
  }

  function mmdd(iso) {
    return iso ? String(iso).slice(5, 10) : "";
  }

  var MARKET_TZ = { CN: "Asia/Shanghai", HK: "Asia/Hong_Kong", US: "America/New_York" };

  /** Exchange-local MM-DD of a tick time, falling back to the snapshot close date. */
  function closeDateLabel(u) {
    if (u && u.price_time) {
      try {
        var parts = new Intl.DateTimeFormat("en-CA", { timeZone: MARKET_TZ[u.market] || "Asia/Shanghai", month: "2-digit", day: "2-digit" }).format(new Date(u.price_time));
        if (/\d\d-\d\d/.test(parts)) return parts;
      } catch (e) { /* fall through */ }
    }
    return mmdd(u && u.as_of);
  }

  function marketOpenNow(marketId) {
    var s = T.marketSession(marketId, new Date());
    return !!(s && s.open);
  }

  /** Everything the card and the close sheet need, from the latest quote on screen. */
  function positionView(p) {
    var u = underlyingBySymbol(p.symbol);
    var spot = u && u.price > 0 ? u.price : null;
    var sigma = u && u.sigma > 0 ? u.sigma : p.sigma;
    var today = todayLocal();
    var daysLeft = T.daysBetween(today, p.expiry_date);
    var opened = p.opened_on || String(p.opened_at || "").slice(0, 10) || today;
    var totalDays = Math.max(T.daysBetween(opened, p.expiry_date), 1);
    var elapsed = Math.min(Math.max((totalDays - Math.max(daysLeft, 0)) / totalDays, 0), 1);
    var v = { u: u, spot: spot, sigma: sigma, today: today, daysLeft: daysLeft, elapsed: elapsed, open: u ? marketOpenNow(u.market || p.market) : marketOpenNow(p.market) };
    if (spot && sigma > 0) {
      v.mark = T.markCents(p, spot, sigma, today);
      v.pnl = v.mark - p.premium_cents;
      v.pnlPct = p.premium_cents > 0 ? v.pnl / p.premium_cents * 100 : 0;
      v.dist = (spot / p.strike - 1) * 100;
      v.itm = p.side === "call" ? spot > p.strike : spot < p.strike;
      v.close = T.closeQuote ? T.closeQuote(p, spot, sigma, today) : null;
    }
    var tickMs = u && u.price_time ? Date.parse(u.price_time) : NaN;
    v.fresh = !!(u && u.live && Number.isFinite(tickMs) && Date.now() - tickMs < MAX_TICK_AGE_MS);
    v.priceLabel = v.open ? (u && u.live ? (u.live_delayed ? "现价 · 延迟" : "现价") : "现价") : "收盘价 " + closeDateLabel(u);
    return v;
  }

  /** Horizontal price track: shaded = the side that pays at expiry, dashed = strike, dot = price. */
  function renderTrack(p, v) {
    if (!v.spot) return '<div class="track none"><span class="muted">还没取到现价</span></div>';
    var half = Math.max(6, Math.abs(v.dist) * 1.35);
    var pos = 50 + (v.dist / half) * 50;
    pos = Math.min(Math.max(pos, 4), 96);
    var cls = v.itm ? "itm" : v.dist === 0 ? "atm" : "otm";
    var word = v.dist > 0 ? "高" : v.dist < 0 ? "低" : "等于";
    var distText = v.dist === 0 ? "现价等于行权价" : "现价比行权价" + word + " " + pctText(v.dist, 1);
    var hint = v.itm ? "在赚钱一侧" : v.dist === 0 ? "正好在行权价" : (p.side === "call" ? "要涨过行权价才有赔付" : "要跌破行权价才有赔付");
    return '<div class="track ' + p.side + " " + cls + '">'
      + '<div class="track-bar" aria-hidden="true">'
      + '<span class="pay-zone"></span><span class="strike-line"></span>'
      + '<span class="dot" style="left:' + pos.toFixed(1) + '%"></span>'
      + "</div>"
      + '<div class="track-text"><b class="dist">' + esc(distText) + '</b><span class="hint">' + esc(hint) + "</span></div>"
      + "</div>";
  }

  function closeButton(p, v) {
    if (v.daysLeft < 0) return '<p class="close-note">已到期，等收盘价自动结算</p>';
    if (!v.spot || v.close == null || !v.close.ok) return '<button type="button" class="close-btn" disabled>取不到现价，暂不能平仓</button>';
    if (isLive() && !v.open) {
      return '<button type="button" class="close-btn" disabled>休市中，开盘后可平仓</button>';
    }
    if (isLive() && !v.fresh) {
      return '<button type="button" class="close-btn" disabled>等最新行情…</button>';
    }
    return '<button type="button" class="close-btn" data-action="close-ask" data-value="' + esc(p.id) + '">立即平仓 · 可拿回 ' + coins(v.close.receive_cents) + "</button>";
  }

  function posHeadHtml(p, big, pct, cls) {
    return '<div class="pos-head">'
      + '<div class="pos-id"><div class="pos-name">' + esc(p.name)
      + ' <span class="side-tag ' + p.side + '">' + sideLabel(p.side) + "</span>"
      + ' <span class="tenor-tag">' + p.tenor + "天</span></div>"
      + '<div class="meta">' + esc(p.symbol) + " · " + esc(positionOpenedLabel(p)) + " 开仓 · " + esc(shortOrderNo(p)) + "</div></div>"
      + '<div class="pos-big ' + cls + '"><div class="v">' + big + '</div><div class="pct">' + pct + "</div></div>"
      + "</div>";
  }

  function openCardBody(p) {
    var v = positionView(p);
    var hasMark = v.mark != null;
    var html = posHeadHtml(p, hasMark ? esc(signedCoins(v.pnl)) : "—", hasMark ? esc(pctText(v.pnlPct, 1)) : "浮动盈亏", hasMark ? pnlClass(v.pnl) : "flat");
    html += renderTrack(p, v);
    html += '<div class="kv2">'
      + "<div><span class=\"k\">名义</span><b>" + coins(p.notional_cents) + "</b></div>"
      + "<div><span class=\"k\">权利金</span><b>" + coins(p.premium_cents) + "</b></div>"
      + "<div><span class=\"k\">行权价</span><b>" + price(p.strike) + "</b></div>"
      + "<div><span class=\"k\">" + esc(v.priceLabel) + "</span><b>" + (v.spot ? price(v.spot) : "—") + "</b></div>"
      + '<div class="span2"><span class="k">到期 ' + esc(mmdd(p.expiry_date)) + "</span><b>" + (v.daysLeft >= 0 ? "剩 " + v.daysLeft + " 天" : "已到期") + "</b>"
      + '<span class="time-bar" aria-hidden="true"><i style="width:' + (v.elapsed * 100).toFixed(0) + '%"></i></span></div>'
      + "<div><span class=\"k\">当前价值</span><b>" + (hasMark ? coins(v.mark) : "—") + "</b></div>"
      + "</div>";
    html += '<div class="close-row">' + closeButton(p, v) + "</div>";
    return { html: html, v: v };
  }

  function renderOpenPosition(p) {
    var body = openCardBody(p);
    var html = '<article class="card pos-card pos-open" data-symbol="' + esc(p.symbol) + '" data-pos="' + esc(p.id) + '">';
    html += '<div class="pos-live">' + body.html + "</div>";
    if (!isLive()) {
      html += '<details class="pos-more"><summary>更多</summary>'
        + '<button type="button" class="ghost small" data-action="test-settle" data-value="' + esc(p.id) + '"' + (body.v.spot ? "" : " disabled") + ">模拟快进：假设涨跌，立刻按到期结算（测试）</button>"
        + "</details>";
    }
    html += "</article>";
    return html;
  }

  function endedLabel(p) {
    if (p.status === "refunded") return "已退回";
    if (p.close_type === "early") return "提前平仓";
    if (p.test_settle || p.close_type === "test") return "测试结算";
    return "到期结算";
  }

  function renderSettled(p) {
    var label = endedLabel(p);
    var html = '<article class="card pos-card pos-ended">';
    if (p.status === "refunded") {
      html += posHeadHtml(p, esc(signedCoins(0)), '<span class="end-tag">已退回</span>', "flat");
      html += '<div class="kv2"><div><span class="k">退回权利金</span><b>' + coins(p.premium_cents) + "</b></div></div>"
        + '<p class="muted hint">' + esc(p.refund_reason || "标的已下架") + "。手续费下单时已销毁，不退。</p></article>";
      return html;
    }
    var pnl = Number(p.pnl_cents || 0);
    var pct = p.premium_cents > 0 ? pnl / p.premium_cents * 100 : 0;
    html += posHeadHtml(p, esc(signedCoins(pnl)), esc(pctText(pct, 1)) + ' <span class="end-tag ' + (p.close_type === "early" ? "early" : "") + '">' + label + "</span>", pnlClass(pnl));
    var early = p.close_type === "early";
    var got = early ? Number(p.close_value_cents || 0) - Number(p.close_fee_cents || 0) : Number(p.payoff_cents || 0);
    html += '<div class="kv2">'
      + "<div><span class=\"k\">权利金</span><b>" + coins(p.premium_cents) + "</b></div>"
      + "<div><span class=\"k\">拿回</span><b>" + coins(got) + "</b></div>"
      + "<div><span class=\"k\">行权价</span><b>" + price(p.strike) + "</b></div>"
      + "<div><span class=\"k\">" + (early ? "平仓价" : "结算价") + "</span><b>" + price(Number(p.settle_price)) + "</b></div>";
    if (early) {
      html += "<div><span class=\"k\">平仓时价值</span><b>" + coins(p.close_value_cents) + "</b></div>"
        + "<div><span class=\"k\">平仓手续费</span><b>" + coins(p.close_fee_cents) + "</b></div>";
    }
    html += "</div>";
    var when = esc(p.settle_date || "");
    if (early) when += " · 剩 " + Math.max(T.daysBetween(p.settle_date || todayLocal(), p.expiry_date), 0) + " 天时平掉";
    else if (p.test_settle) when += " · 测试结算" + (p.sim_move_pct ? "（假设" + (p.sim_move_pct > 0 ? "涨 " : "跌 ") + Math.abs(p.sim_move_pct) + "%）" : "（按最新收盘价）");
    else when += " · 到期日或之后的第一笔收盘";
    html += '<p class="muted hint">' + when + "</p></article>";
    return html;
  }

  function positionsSummary(open) {
    var value = 0;
    var premium = 0;
    var pnl = 0;
    var priced = 0;
    open.forEach(function (p) {
      var v = positionView(p);
      premium += p.premium_cents;
      if (v.mark != null) { value += v.mark; pnl += v.pnl; priced += 1; }
    });
    var pct = premium > 0 ? pnl / premium * 100 : 0;
    return '<div class="pos-summary">'
      + '<div><span class="k">持仓</span><b>' + open.length + " 笔</b></div>"
      + '<div><span class="k">总价值</span><b>' + (priced ? coins(value) : "—") + "</b></div>"
      + '<div><span class="k">总浮动盈亏</span><b class="' + pnlClass(pnl) + '">' + (priced ? esc(signedCoins(pnl)) + ' <small>' + esc(pctText(pct, 1)) + "</small>" : "—") + "</b></div>"
      + "</div>";
  }

  function renderPositions() {
    var open = state.positions.filter(function (p) { return p.status === "open"; });
    var ended = state.positions.filter(function (p) { return p.status === "settled" || p.status === "refunded"; });
    ended.sort(function (a, b) { return String(b.settled_at || b.refunded_at || "").localeCompare(String(a.settled_at || a.refunded_at || "")); });
    ended = ended.slice(0, 30);
    var html = '<div class="pos-tabs" role="tablist">'
      + '<button type="button" role="tab" class="' + (posTab === "open" ? "on" : "") + '" data-action="pos-tab" data-value="open" aria-selected="' + (posTab === "open") + '">持仓中 ' + open.length + "</button>"
      + '<button type="button" role="tab" class="' + (posTab === "ended" ? "on" : "") + '" data-action="pos-tab" data-value="ended" aria-selected="' + (posTab === "ended") + '">已结束 ' + ended.length + "</button>"
      + "</div>";
    if (posTab === "ended") {
      if (!ended.length) html += '<section class="card empty">还没有结束的仓位。到期结算或提前平仓后会出现在这里。</section>';
      ended.forEach(function (p) { html += renderSettled(p); });
      return html;
    }
    if (!open.length) {
      return html + '<section class="card empty">还没有持仓。去首页挑一只股票，买 15 天或 30 天的看涨 / 看跌。'
        + '<div class="card-actions"><button type="button" class="primary" data-action="goto" data-value="">去首页挑股票</button></div></section>';
    }
    html += '<div id="pos-summary">' + positionsSummary(open) + "</div>";
    html += '<details class="pos-help"><summary>说明</summary>'
      + "<p>红色 = 赚，绿色 = 亏。浮动盈亏 = 当前价值 − 权利金（下单手续费不算在内）。</p>"
      + "<p>价格条：虚线是行权价，圆点是现价，浅色一侧是到期能拿赔付的方向。</p>"
      + "<p>当前价值按期权公式估算，不含下单时的 8% 加价，所以刚买时会比权利金低一点。</p>"
      + "<p>立即平仓：按当前价值卖回给系统，扣 0.2% 名义手续费（销毁），剩下的马上回到余额。"
      + (isLive() ? "只能在这只股票开盘时平仓，按服务器取到的最新价算。" : "试用版休市时按最近收盘价算。") + "</p>"
      + "<p>不平仓就等到期，按到期日收盘价自动结算。</p>"
      + "</details>";
    open.forEach(function (p) { html += renderOpenPosition(p); });
    return html;
  }

  function patchPositionCards() {
    var open = state.positions.filter(function (p) { return p.status === "open"; });
    document.querySelectorAll(".pos-open[data-pos]").forEach(function (el) {
      var p = findPosition(el.getAttribute("data-pos"));
      if (!p || p.status !== "open") return;
      var box = el.querySelector(".pos-live");
      if (box) box.innerHTML = openCardBody(p).html;
    });
    var sum = document.getElementById("pos-summary");
    if (sum) sum.innerHTML = positionsSummary(open);
    if (closeCtl.id != null && !busy && !document.getElementById("sheet").hidden) refreshCloseSheet();
  }

  // ---------- 立即平仓 ----------
  var closeCtl = { id: null, receive: null };

  function closeSheetBody(p, v) {
    var q = v.close;
    var html = '<div class="close-sum">'
      + '<div class="k">可拿回</div><div class="close-get">' + coins(q.receive_cents) + "</div>"
      + '<div class="close-pnl ' + pnlClass(q.pnl_cents) + '">这笔' + (q.pnl_cents >= 0 ? "赚 " : "亏 ") + esc(formatCoins(Math.abs(q.pnl_cents))) + " · " + esc(pctText(q.pnl_pct, 1)) + "</div>"
      + '<div class="muted close-pnl-note">相对已付权利金，已扣平仓手续费，不含当初的开仓手续费。</div>'
      + "</div>"
      + '<div class="kv2 close-kv">'
      + "<div><span class=\"k\">当前价值</span><b>" + coins(q.value_cents) + "</b></div>"
      + "<div><span class=\"k\">手续费 0.2%</span><b>−" + esc(formatCoins(q.fee_cents)) + COIN_ICON + "</b></div>"
      + "<div><span class=\"k\">当初权利金</span><b>" + coins(p.premium_cents) + "</b></div>"
      + "<div><span class=\"k\">" + esc(v.priceLabel) + "</span><b>" + price(v.spot) + "</b></div>"
      + "</div>"
      + '<p class="muted hint">' + esc(p.name) + " " + sideLabel(p.side) + " · 剩 " + Math.max(v.daysLeft, 0) + " 天。"
      + (isLive() ? "确认时按服务器取到的最新价成交，价格变动较大会请你再确认一次。" : "试用版，按页面上的最新价成交，不写入总账。")
      + (q.pnl_cents >= 0 ? "高出权利金的部分由系统增发。" : "低于权利金的部分会被销毁。") + "</p>";
    return html;
  }

  function refreshCloseSheet() {
    var p = findPosition(closeCtl.id);
    if (!p || p.status !== "open") return;
    var v = positionView(p);
    if (!v.close || !v.close.ok) return;
    closeCtl.receive = v.close.receive_cents;
    document.getElementById("sheet-body").innerHTML = closeSheetBody(p, v);
    var btn = document.getElementById("sheet-confirm");
    if (btn && !busy) btn.textContent = "确认平仓";
  }

  function askClose(id) {
    var p = findPosition(id);
    if (!p || p.status !== "open") { toast("这笔持仓已经结束"); return; }
    var v = positionView(p);
    if (!v.close || !v.close.ok) { toast((v.close && v.close.error) || "取不到现价，暂不能平仓"); return; }
    if (isLive() && !v.open) { toast("休市中，开盘后可平仓"); return; }
    closeCtl.id = p.id;
    closeCtl.receive = v.close.receive_cents;
    openSheet("立即平仓", closeSheetBody(p, v), "确认平仓", function () { confirmClose(p.id); });
  }

  function afterClosed(receive, pnl) {
    closeCtl.id = null;
    closeSheet();
    render();
    toast("已平仓，拿回 " + formatCoins(receive) + " 太空币（" + (pnl >= 0 ? "赚 " : "亏 ") + formatCoins(Math.abs(pnl)) + "）· 已移到「已结束」");
  }

  function confirmClose(id) {
    if (busy) return;
    var p = findPosition(id);
    if (!p || p.status !== "open") { closeSheet(); return; }
    var v = positionView(p);
    if (!v.close || !v.close.ok) { toast("取不到现价，暂不能平仓"); return; }
    var btn = document.getElementById("sheet-confirm");
    if (!isLive()) {
      var r = T.closePosition(state, p.id, v.spot, v.sigma, v.today, new Date().toISOString(), v.priceLabel);
      if (!r.ok) { toast(r.error); return; }
      save();
      afterClosed(r.receive_cents, r.pnl_cents);
      return;
    }
    busy = true;
    if (btn) { btn.disabled = true; btn.textContent = "平仓中…"; }
    TKB_API.closePosition({ position_id: p.id, expected_receive_cents: closeCtl.receive }).then(function (res) {
      var j = res.json || {};
      if (res.status === 200 && j.ok) {
        var out = j.result || {};
        return refreshLive().then(function () {
          busy = false;
          afterClosed(Number(out.receive_cents || 0), Number(out.pnl_cents || 0));
        });
      }
      busy = false;
      if (btn) { btn.disabled = false; btn.textContent = "确认平仓"; }
      if (j.code === "PRICE_CHANGED") { refreshCloseSheet(); toast("价格刚变了，请看一下新的数字再确认"); return; }
      if (j.code === "MARKET_CLOSED") { closeSheet(); render(); }
      toast(j.error || "平仓失败");
    }).catch(function () {
      busy = false;
      if (btn) { btn.disabled = false; btn.textContent = "确认平仓"; }
      toast("网络不通，平仓没有成功，请再试一次");
    });
  }

  function eventTime(ev) {
    return ev.ts || ev.created_at || ev.createdAt || "";
  }

  function eventNote(ev) {
    if (ev.note) return ev.note;
    var reasons = {
      signup: "开户拨入",
      genesis: "首次发行",
      supply_restate: "供给重述",
      fee: "手续费销毁",
      premium_escrow: "权利金托管",
      settlement_profit: "盈利增发赔付",
      settlement_loss: "亏损销毁",
      settlement_flat: "到期平局",
      refund: "退回权利金",
      reset: "重置试用",
    };
    return reasons[ev.reason] || reasons[ev.kind] || ev.kind || "";
  }

  function renderLedgerPreview(limit) {
    var rows = (state.events || []).slice(0, limit || 20);
    var html = '<h2 class="section">近期流水</h2><section class="card">';
    if (!rows.length) html += '<p class="empty">还没有流水。</p>';
    else rows.forEach(function (ev) { html += renderEvent(ev); });
    if ((state.events || []).length > rows.length) {
      html += '<p class="board-more"><button type="button" class="ghost" data-action="goto" data-value="dash">查看全部流水</button></p>';
    }
    html += "</section>";
    return html;
  }

  function renderWallet() {
    if (isLive()) {
      var email = session.me.profile && session.me.profile.email;
      return '<section class="panel">'
        + '<div class="k">可用余额</div>'
        + '<div class="nav-hero">' + coins(state.client_cents) + "</div>"
        + '<p class="muted">模拟 USDT ' + fmtU(state.usdt_micros || 0) + "（不可提现）</p>"
        + "<p>这是你登录后的账户，记在统一账本里。" + walletHint() + "</p>"
        + (email ? '<p class="muted">已登录 ' + esc(email) + "。换手机只要再用这个邮箱登录，账户还在。</p>" : "")
        + '<p class="muted">托管中的权利金 ' + coins(state.escrow_cents) + "，到期赚了由系统增发赔付，亏了销毁。</p>"
        + "</section>"
        + renderExchange()
        + renderTkMarketCard(false)
        + renderExchangeHistory()
        + renderLedgerPreview(20)
        + '<section class="card" style="margin-top:12px">'
        + '<button type="button" class="ghost" data-action="logout">退出登录</button>'
        + "</section>";
    }
    return '<section class="panel">'
      + '<div class="k">可用余额</div>'
      + '<div class="nav-hero">' + coins(state.client_cents) + "</div>"
      + '<p class="muted">模拟 USDT ' + fmtU(state.usdt_micros || 0) + "（不可提现）</p>"
      + "<p>这是本机试用，不计入统一账本。" + walletHint() + "</p>"
      + '<p class="muted">余额、持仓和流水只保存在这台手机的浏览器里。清掉浏览器数据或换一台手机，记录就没了。</p>'
      + "</section>"
      + renderExchange()
      + renderTkMarketCard(false)
      + renderExchangeHistory()
      + renderLedgerPreview(20)
      + '<section class="card" style="margin-top:12px">'
      + "<p>重置会把这台手机上的试用钱包、持仓和流水全部回到起点。不会影响已登录的统一账本。</p>"
      + '<button type="button" class="danger" data-action="reset-ask">重置试用</button>'
      + "</section>";
  }

  // Wallet copy follows what the account actually holds (new accounts start with USDT only,
  // older ones keep their coins), so it never contradicts the balance above.
  function walletHint() {
    var coinsNow = state.client_cents || 0;
    var usdt = state.usdt_micros || 0;
    var hasCoins = coinsNow >= T.MIN_NOTIONAL_CENTS;
    if (hasCoins && usdt <= 0) return "你的钱包里已经有太空币，可以直接去买期权，不用再兑换。";
    if (hasCoins) return "你的钱包里已经有太空币，可以直接买期权；手里的模拟 USDT 也可以继续在下面兑换成太空币。";
    if (usdt > 0) return "新开户送 10,000 模拟 USDT，先在下面兑换成太空币，再去买期权。";
    return "太空币和模拟 USDT 都用完了。已有持仓平仓或到期后，钱会回到余额。";
  }

  function renderEvent(ev) {
    var amt = "";
    var cls = "";
    if (ev.kind === "mint") {
      amt = "+" + formatCoins(ev.amount_cents);
      cls = "pnl-pos";
    } else if (ev.kind === "burn") {
      amt = "−" + formatCoins(ev.amount_cents);
      cls = "pnl-neg";
    } else if (ev.kind === "refund") {
      amt = "+" + formatCoins(ev.amount_cents);
      cls = "flat";
    } else if (ev.kind === "hold") {
      amt = formatCoins(ev.amount_cents);
      cls = "flat";
    } else if (ev.kind === "transfer") {
      if (ev.flow === "from_treasury" || (ev.note && ev.note.indexOf("兑付") >= 0)) {
        amt = "+" + formatCoins(ev.amount_cents);
        cls = "pnl-pos";
      } else {
        amt = "−" + formatCoins(ev.amount_cents);
        cls = "pnl-neg";
      }
    }
    return '<div class="event">'
      + '<div class="when">' + esc(formatWhen(eventTime(ev))) + "</div>"
      + '<div class="amt ' + cls + '">' + esc(amt) + "</div>"
      + '<div class="note">' + esc(eventNote(ev)) + "</div>"
      + "</div>";
  }

  function renderAdmin() {
    if (!isLive() || !session.me.profile || !session.me.profile.is_admin) {
      return '<section class="panel"><p>没有管理权限。</p></section>';
    }
    if (!adminData) {
      TKB_API.admin().then(function (res) {
        if (res.status === 200) { adminData = res.json; render(); }
        else toast((res.json && res.json.error) || "管理页加载失败");
      }).catch(function (err) { toast(err.message || "管理页加载失败"); });
      return '<section class="panel"><p>正在加载管理数据…</p></section>';
    }
    var d = adminData;
    var html = '<div class="pagebar"><h1>管理</h1></div><section class="panel">'
      + '<div class="k">统一账本</div>'
      + '<div class="stat-grid">'
      + stat("初始发行", coins(d.totals.issued_cents))
      + stat("累计增发", coins(d.totals.minted_cents || 0))
      + stat("累计销毁", coins(d.totals.burned_cents != null ? d.totals.burned_cents : d.fees_burned_cents))
      + stat("流通量", coins(d.totals.circulating_cents))
      + stat("系统库存", coins(d.totals.treasury_cents))
      + stat("储备 USDT", (d.totals.reserve_usdt != null ? d.totals.reserve_usdt : 10000000).toLocaleString("zh-CN"))
      + stat("系统盈亏", coins(d.system_pnl_cents, true))
      + "</div>"
      + "<p>" + (d.totals.ok ? "账本平衡：初始发行 + 累计增发 − 累计销毁 = 流通量 = 系统库存 + 客户余额 + 托管。机器人计入流通量。" : "账本不平衡，需要检查。") + "</p>"
      + "</section>";
    html += '<h2 class="section">客户</h2><section class="card"><table class="admin-table"><thead><tr><th>邮箱</th><th class="num">余额</th><th class="num">托管</th><th class="num">持仓</th></tr></thead><tbody>';
    d.clients.forEach(function (c) {
      html += "<tr><td>" + esc(c.email) + (c.is_admin ? " · 管理" : "") + "</td><td class=\"num\">" + formatCoins(c.balance_cents) + "</td><td class=\"num\">" + formatCoins(c.escrow_cents) + "</td><td class=\"num\">" + esc(c.open_positions) + "</td></tr>";
    });
    html += "</tbody></table></section>";
    html += '<h2 class="section">每只股票上押了多少</h2><section class="card">';
    if (!d.exposure.length) html += '<p class="empty">现在没有未到期的仓。</p>';
    else {
      html += '<table class="admin-table"><thead><tr><th>标的</th><th>方向</th><th class="num">名义</th><th class="num">笔数</th></tr></thead><tbody>';
      d.exposure.forEach(function (e) {
        html += "<tr><td>" + esc(e.name) + "<div class=\"muted\">" + esc(e.symbol) + "</div></td><td>" + sideLabel(e.side) + "</td><td class=\"num\">" + formatCoins(e.notional_cents) + "</td><td class=\"num\">" + e.positions + "</td></tr>";
      });
      html += "</tbody></table>";
    }
    html += "</section>";
    html += '<h2 class="section">大单（名义 ≥ 5 万）</h2><section class="card">';
    if (!d.large_orders.length) html += '<p class="empty">还没有达到门槛的订单。</p>';
    else {
      html += '<table class="admin-table"><thead><tr><th>标的</th><th>状态</th><th class="num">名义</th></tr></thead><tbody>';
      d.large_orders.forEach(function (o) {
        html += "<tr><td>" + esc(o.name) + " " + sideLabel(o.side) + " " + o.tenor + "天<div class=\"muted\">" + esc(o.symbol) + "</div></td><td>" + esc(o.status) + "</td><td class=\"num\">" + formatCoins(o.notional_cents) + "</td></tr>";
      });
      html += "</tbody></table>";
    }
    html += "</section>";
    return html;
  }

  function renderDash() {
    if (isLive()) {
      var html = '<section class="panel">'
        + '<div class="k">我的账户</div>'
        + '<div class="nav-hero">' + coins(state.client_cents) + "</div>"
        + '<div class="stat-grid">'
        + stat("初始发行", coins(state.issued_cents || (session.me.totals && session.me.totals.issued_cents)))
        + stat("累计增发", coins((session.me.totals && session.me.totals.minted_cents) || 0))
        + stat("累计销毁", coins((session.me.totals && session.me.totals.burned_cents) || state.burned_cents))
        + stat("流通量", coins(state.supply_cents))
        + stat("系统库存", coins(state.system_cents))
        + stat("托管权利金", coins(state.escrow_cents))
        + stat("可用余额", coins(state.client_cents))
        + stat("模拟 USDT", fmtU(state.usdt_micros || 0))
        + "</div>"
        + "<p>初始发行 10 亿枚。新开户送 10,000 模拟 USDT，用 USDT 向系统库存买太空币，USDT 进储备。客户赚了系统增发赔付，亏了销毁；手续费销毁。机器人和真人都计入在外流通。</p>"
        + "</section>"
        + renderTkMarketCard(true);
      if (session.me.profile && session.me.profile.is_admin) {
        html += '<section class="card" style="margin-top:12px"><p>你是管理员，可以看全部客户、系统盈亏和每只股票的敞口。</p>'
          + '<button type="button" class="primary" data-action="goto" data-value="admin">打开管理页</button></section>';
      }
      html += renderBoard();
      html += '<h2 class="section">增发 / 销毁记录</h2><section class="card">';
      if (!state.events.length) html += '<p class="empty">还没有流水。</p>';
      else state.events.forEach(function (ev) { html += renderEvent(ev); });
      html += "</section>";
      return html;
    }
    var ok = T.identityHolds(state);
    var html = '<section class="panel">'
      + '<div class="k">我的试用账户</div>'
      + '<div class="nav-hero">' + coins(state.client_cents) + "</div>"
      + '<p class="muted">模拟 USDT ' + fmtU(state.usdt_micros || 0) + "。这是本机试用账，不计入统一账本。</p>"
      + '<div class="stat-grid">'
      + stat("初始发行", coins(T.coinsToCents(T.INITIAL_SUPPLY_COINS)))
      + stat("累计增发", coins(state.minted_cents || 0))
      + stat("累计销毁", coins(state.burned_cents || 0))
      + stat("流通量", coins(state.supply_cents))
      + stat("系统库存", coins(state.system_cents))
      + stat("托管权利金", coins(state.escrow_cents))
      + stat("我的余额", coins(state.client_cents))
      + stat("模拟 USDT", fmtU(state.usdt_micros || 0))
      + "</div>"
      + '<p class="muted">试用的兑换按统一账本的当前币价算，但只记在这台手机上。</p>'
      + "<p>" + (ok ? "账本平衡：初始发行 + 累计增发 − 累计销毁 = 流通量 = 余额 + 系统库存 + 托管。" : "账本不平，建议在钱包里重置。") + "</p>"
      + "<p>系统是唯一对手方，不对冲。你赚钱，系统增发赔付；你亏钱，销毁亏损部分。手续费下单时销毁。</p>"
      + "</section>";
    html += renderTkMarketCard(true);
    html += '<h2 class="section">增发 / 销毁记录</h2><section class="card">';
    if (!state.events.length) {
      html += '<p class="empty">还没有流水。</p>';
    } else {
      state.events.forEach(function (ev) { html += renderEvent(ev); });
    }
    html += "</section>";
    html += '<p class="muted hint">这些记录只保存在这台手机的浏览器里，试用账不会上传。</p>';
    if (apiOn()) html += renderBoard();
    return html;
  }

  function stat(k, v) {
    return '<div class="stat"><div class="stat-k">' + k + '</div><div class="stat-v">' + v + "</div></div>";
  }

  // ---------- shell ----------
  function navTab() {
    if (route.view === "home" || route.view === "market" || route.view === "order") return "home";
    if (route.view === "pool") return "wallet";
    return route.view;
  }

  function renderHeader() {
    var nav = document.getElementById("nav-label");
    var chip = document.getElementById("auth-chip");
    if (sessionPending && !isLive()) {
      document.getElementById("balance").textContent = "—";
      nav.textContent = "正在登录…";
      if (chip) {
        chip.style.display = apiOn() ? "" : "none";
        chip.textContent = "登录";
        chip.disabled = true;
        chip.classList.remove("on");
        chip.setAttribute("data-action", "auth");
      }
      return;
    }
    if (chip) chip.disabled = false;
    document.getElementById("balance").innerHTML = coins(state.client_cents);
    var ub = document.getElementById("balance-usdt");
    if (ub) ub.textContent = "USDT " + fmtU(state.usdt_micros || 0);
    var pl = document.getElementById("tk-price");
    if (pl) {
      var sp0 = tkSpot();
      pl.innerHTML = "币价 " + fmtPx(sp0.price) + " U " + changeChip(marketSnap().change);
    }
    if (isLive()) {
      var mail = session.me.profile && session.me.profile.email ? session.me.profile.email : "已登录";
      nav.innerHTML = esc(mail) + ' <span class="mode-badge live">统一账本</span>';
      if (chip) { chip.textContent = "退出"; chip.classList.add("on"); chip.setAttribute("data-action", "logout"); }
    } else {
      nav.innerHTML = apiOn()
        ? '<span class="mode-badge">试用</span> 不入总账'
        : '<span class="mode-badge">试用</span> 不入总账';
      if (chip) {
        chip.style.display = apiOn() ? "" : "none";
        chip.textContent = "登录";
        chip.classList.remove("on");
        chip.setAttribute("data-action", "auth");
      }
    }
    var openCount = state.positions.filter(function (p) { return p.status === "open"; }).length;
    var current = navTab();
    document.querySelectorAll(".tabbar button").forEach(function (btn) {
      var on = btn.getAttribute("data-tab") === current;
      if (on) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
      if (btn.getAttribute("data-tab") === "positions") {
        var label = btn.querySelector(".tab-label");
        if (label) label.textContent = openCount ? "持仓" + openCount : "持仓";
      }
    });
  }

  function renderView() {
    if (route.view === "market") return renderMarketPage();
    if (route.view === "order") return renderOrder();
    if (route.view === "positions") return renderPositions();
    if (route.view === "wallet") return renderWallet();
    if (route.view === "pool") return renderPool();
    if (route.view === "dash") return renderDash();
    if (route.view === "guide") return renderGuide();
    if (route.view === "admin") return renderAdmin();
    return renderHome();
  }

  // Element.scrollTo(options) needs Chrome 61+; older Android WebViews / UC / X5 fall back to scrollLeft.
  function scrollBoxTo(box, left) {
    try { box.scrollTo({ left: left, behavior: "smooth" }); }
    catch (err) { box.scrollLeft = left; }
  }

  function measureHead() {
    var h = document.getElementById("app-head");
    if (h && h.offsetHeight) document.documentElement.style.setProperty("--head-h", h.offsetHeight + "px");
  }
  window.addEventListener("resize", measureHead);
  if (window.ResizeObserver && document.getElementById("app-head")) {
    new ResizeObserver(measureHead).observe(document.getElementById("app-head"));
  }

  function mountIntraday() {
    var el = document.getElementById("intra");
    var u = underlyingBySymbol(draft.symbol);
    if (!el || !u || !window.TKB_INTRA) return;
    TKB_INTRA.mount(el, { symbol: u.symbol, market: u.market, isOpen: function () { return marketOpenNow(u.market); } });
  }

  function render() {
    renderHeader();
    measureHead();
    var main = document.getElementById("main");
    if (sessionPending && !isLive()) {
      main.innerHTML = '<section class="panel loading-panel"><p>正在登录…</p></section>';
      main.classList.remove("has-dock");
      clearInterval(bannerTimer);
      return;
    }
    main.innerHTML = renderView();
    main.classList.toggle("has-dock", route.view === "order");
    if (route.view === "order") { fillBill(); mountIntraday(); } else if (window.TKB_INTRA) TKB_INTRA.stop();
    if (route.view === "home") startBanner();
    else clearInterval(bannerTimer);
  }

  function openSheet(title, bodyHtml, confirmLabel, handler) {
    document.getElementById("sheet-title").textContent = title;
    document.getElementById("sheet-body").innerHTML = bodyHtml;
    document.getElementById("sheet-confirm").textContent = confirmLabel;
    sheetHandler = handler;
    document.getElementById("sheet").hidden = false;
  }

  function closeSheet() {
    document.getElementById("sheet").hidden = true;
    sheetHandler = null;
    closeCtl.id = null;
    stopOtpTick();
    var confirm = document.getElementById("sheet-confirm");
    if (confirm) confirm.disabled = false;
  }

  var SIM_MOVES = [-10, -5, 0, 5, 10];
  var simMove = 0;
  var simPosition = null;

  function simSettlePrice(u) {
    return Math.round(u.price * (1 + simMove / 100) * 10000) / 10000;
  }

  function renderSimBody() {
    var position = simPosition;
    var u = underlyingBySymbol(position.symbol);
    var settle = simSettlePrice(u);
    var payoff = T.payoffCents(position.side, position.strike, settle, position.notional_cents);
    var pnl = payoff - position.premium_cents;
    var html = "<p>测试用：不等到 " + esc(position.expiry_date) + "，现在就结算 <b>"
      + esc(position.name) + " " + sideLabel(position.side) + "</b>。</p>"
      + '<div class="k">假设到期时股价相对最新收盘</div><div class="sim-moves">';
    SIM_MOVES.forEach(function (m) {
      var on = m === simMove;
      html += '<button type="button" class="chip' + (on ? " on" : "") + '" data-action="sim-move" data-value="' + m + '">'
        + (m > 0 ? "涨 " + m + "%" : m < 0 ? "跌 " + (-m) + "%" : "不变") + "</button>";
    });
    html += "</div>"
      + '<div class="kv sim-kv">'
      + '<div><span class="k">行权价</span><b>' + price(position.strike) + "</b></div>"
      + '<div><span class="k">结算价</span><b>' + price(settle) + "</b></div>"
      + '<div><span class="k">赔付</span><b>' + coins(payoff) + "</b></div>"
      + '<div><span class="k">净盈亏</span><b class="' + pnlClass(pnl) + '">' + coins(pnl, true) + "</b></div>"
      + "</div>"
      + "<p>" + (pnl > 0 ? "你赚了：系统<b>增发</b>赔付 " + coins(pnl) + "。"
        : pnl < 0 ? "你亏了：这 " + coins(-pnl) + " 会被<b>销毁</b>。" : "不赚不亏，不增发也不销毁。")
      + "手续费下单时已销毁，不在这笔净盈亏里。</p>"
      + '<p class="muted">「不变」= 按最新收盘价 ' + esc(u.as_of || "") + " 结算；平值期权这时赔付为 0，权利金整笔销毁。正式到期仍等行情里出现到期日或之后的收盘价。</p>";
    return html;
  }

  function askTestSettle(id) {
    var position = null;
    state.positions.forEach(function (p) {
      if (p.id === id && p.status === "open") position = p;
    });
    if (!position) return;
    var u = underlyingBySymbol(position.symbol);
    if (!u || !(u.price > 0)) {
      toast("没有当前价，不能测试结算");
      return;
    }
    simPosition = position;
    simMove = 0;
    openSheet("模拟快进", renderSimBody(), "按这个价结算", function () {
      if (busy) return;
      busy = true;
      var live = underlyingBySymbol(position.symbol);
      if (!live || !(live.price > 0)) {
        busy = false;
        closeSheet();
        toast("没有当前价，不能测试结算");
        return;
      }
      var settle = simSettlePrice(live);
      var result = T.settlePosition(
        state,
        position.id,
        settle,
        live.as_of || todayLocal(),
        new Date().toISOString(),
        true,
        simMove ? "测试结算（假设" + (simMove > 0 ? "涨 " : "跌 ") + Math.abs(simMove) + "%）" : "测试结算（按最新收盘价）"
      );
      busy = false;
      closeSheet();
      simPosition = null;
      if (!result.ok) {
        toast(result.error);
        return;
      }
      result.position.sim_move_pct = simMove;
      save();
      render();
      toast("测试结算完成，净盈亏 " + signedCoins(result.pnl_cents) + " 太空币"
        + (result.minted_cents ? "（已增发）" : result.burned_cents ? "（已销毁）" : ""));
    });
  }

  function startAuth() {
    if (!apiOn()) {
      toast("统一账本还没接上，现在只能本机试用");
      return;
    }
    if (sessionPending) {
      toast("正在登录，请稍候");
      return;
    }
    authStep = { stage: "email" };
    openSheet(
      "登录统一账本",
      "<p>用邮箱登录。系统会发一封邮件，请点开其中的登录链接。如果邮件里有 6 位验证码，也可以在下一步直接输入。</p><p>登录后，余额和持仓记在统一账本，换手机也能继续。不登录也可以试用，但试用不会写入总账。</p>"
        + '<input id="auth-email" type="email" inputmode="email" autocomplete="email" placeholder="邮箱">',
      "发送登录邮件",
      submitAuth
    );
    setTimeout(function () {
      var el = document.getElementById("auth-email");
      if (el) el.focus();
      syncAuthSendButton();
    }, 50);
  }

  // Supabase returns English auth errors; show them in Chinese.
  function authErrText(msg, fallback) {
    var m = String(msg || "");
    if (/rate limit|too many|seconds/i.test(m)) return "登录邮件发得太频繁，请过一会儿再试（免费邮箱每小时只能发两封）。不登录也可以先试用。";
    if (/email/i.test(m) && /valid|format/i.test(m)) return "邮箱格式不对，请检查后再试";
    if (/expired|invalid|not found/i.test(m)) return "登录链接或验证码已失效，请重新发送一封登录邮件";
    return m && !/^[\x00-\x7F]+$/.test(m) ? m : (fallback || "发送失败") + (m ? "（" + m + "）" : "");
  }

  async function submitAuth() {
    if (!authStep) return;
    if (authStep.stage === "email") {
      if (authSending || busy) return;
      if (otpCooldownLeft() > 0) {
        syncAuthSendButton();
        toast("发送太频繁，请稍后再试。免费邮箱每小时只能发两封。");
        return;
      }
      var emailInput = document.getElementById("auth-email");
      var email = emailInput ? emailInput.value : "";
      authSending = true;
      busy = true;
      syncAuthSendButton();
      try {
        var started = await TKB_API.startOtp(email);
        if (started.status !== 200 || !started.json.ok) {
          toast(authErrText(started.json && started.json.error, "发送失败"));
          return;
        }
        markOtpSent();
        stopOtpTick();
        authStep = { stage: "code", email: started.json.email };
        document.getElementById("sheet-title").textContent = "打开邮件或输入验证码";
        document.getElementById("sheet-body").innerHTML = "<p>登录邮件已发到 " + esc(started.json.email) + "。请打开邮件并点击登录链接；如果有 6 位验证码，也可以在下面输入。</p>"
          + (started.json.code ? '<p class="muted">测试环境验证码：' + esc(started.json.code) + "</p>" : "")
          + '<input id="auth-code" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="验证码（如有）">';
        var confirm = document.getElementById("sheet-confirm");
        if (confirm) { confirm.disabled = false; confirm.textContent = "登录"; }
        var codeInput = document.getElementById("auth-code");
        if (codeInput) codeInput.focus();
      } catch (err) {
        toast(authErrText(err.message, "发送失败"));
      } finally {
        authSending = false;
        busy = false;
        if (authStep && authStep.stage === "email") syncAuthSendButton();
      }
      return;
    }
    if (busy) return;
    var box = document.getElementById("auth-code");
    var code = box ? box.value : "";
    busy = true;
    var confirm = document.getElementById("sheet-confirm");
    if (confirm) { confirm.disabled = true; confirm.textContent = "正在登录…"; }
    try {
      var verified = await TKB_API.verifyOtp(authStep.email, code);
      if (verified.status !== 200 || !verified.json.token) {
        toast(authErrText(verified.json && verified.json.error, "登录失败"));
        return;
      }
      var me = await TKB_API.me();
      if (me.status !== 200 || !me.json.profile) {
        toast("登录成功，但账户加载失败");
        return;
      }
      applySession(verified.json.token, me.json);
      sessionPending = false;
      await loadBoard();
      closeSheet();
      authStep = null;
      render();
      toast(verified.json.created ? "欢迎！已送你 10,000 模拟 USDT，去钱包兑换成太空币再买期权" : "欢迎回来");
    } catch (err) {
      toast(authErrText(err.message, "登录失败"));
    } finally {
      busy = false;
      if (confirm && authStep && authStep.stage === "code") {
        confirm.disabled = false;
        confirm.textContent = "登录";
      }
    }
  }

  function logout() {
    clearSession();
    if (route.view === "admin") go("");
    else render();
    toast("已退出，现在是本机试用");
  }

  function askReset() {
    openSheet(
      "重置模拟",
      "<p>钱包、持仓、发行量、流通量、系统库存和流水都会回到起点。</p><p>这份只保存在这台手机浏览器里的存档会被清掉。</p>",
      "确认重置",
      function () {
        state = freshState("重置模拟 · 钱包回到 1,000,000 枚");
        save();
        closeSheet();
        go("wallet");
        toast("已重置");
      }
    );
  }

  var lastMarketFetch = 0;

  // Demo positions on names without market.json history: fetch daily closes from the server list.
  async function loadDemoSettlementCloses() {
    if (!U || !state || !state.positions) return;
    var today = todayLocal();
    var want = {};
    var from = null;
    state.positions.forEach(function (p) {
      if (p.status !== "open" || !p.expiry_date || p.expiry_date > today) return;
      var u = underlyingBySymbol(p.symbol);
      if (!u) return;
      var has = (u.history || []).some(function (b) { return b && b.date >= p.expiry_date && b.close > 0; });
      if (has) return;
      want[p.symbol] = true;
      if (!from || p.expiry_date < from) from = p.expiry_date;
    });
    var symbols = Object.keys(want);
    if (!symbols.length) return;
    try {
      var bars = await U.closes(symbols, from);
      symbols.forEach(function (sym) {
        var u = underlyingBySymbol(sym);
        if (u && bars && Array.isArray(bars[sym])) u.history = (u.history || []).concat(bars[sym]);
      });
    } catch (err) { /* settle next time */ }
  }

  async function loadMarket(manual, silent) {
    marketError = "";
    lastMarketFetch = Date.now();
    try {
      var res = await fetch("data/market.json?t=" + Date.now(), { cache: "no-store" });
      if (!res.ok) throw new Error("HTTP " + res.status);
      var data = await res.json();
      if (!data.underlyings || !data.underlyings.length) throw new Error("行情是空的");
      market = data;
      marketFromCache = false;
      localStorage.setItem(MARKET_CACHE_KEY, JSON.stringify(data));
    } catch (err) {
      if (!market) {
        try {
          var cached = localStorage.getItem(MARKET_CACHE_KEY);
          if (cached) {
            market = JSON.parse(cached);
            marketFromCache = true;
          }
        } catch (ignore) { /* keep the error */ }
      }
      marketError = market ? "网络不可用，正在用本机缓存的行情" : "行情加载失败";
    }
    if (market && market.underlyings && U) {
      try {
        U.merge(market, await U.load(!!manual));
      } catch (err) {
        if (!marketError) marketError = "股票名单暂时没加载到，先显示常用的 45 只";
      }
    }
    if (market && market.underlyings && !isLive()) {
      await loadDemoSettlementCloses();
    }
    if (market && market.underlyings && !isLive() && market.universe && market.universe.ok) {
      var refunded = T.refundDelisted(state, market.underlyings, new Date().toISOString());
      if (refunded.length) {
        save();
        toast(refunded.length + " 笔旧标的（ETF）已下架，权利金已退回钱包");
      }
    }
    if (market && market.underlyings && !isLive()) {
      var settled = T.autoSettle(state, market.underlyings, new Date().toISOString());
      if (settled.length) {
        save();
        toast("已按到期收盘价结算 " + settled.length + " 笔");
      } else if (manual && !marketError) {
        toast("行情已更新");
      }
    } else if (manual && !marketError && isLive()) {
      toast("行情已更新");
    }
    if (silent && route.view === "order" && document.activeElement && document.activeElement.id === "notional") {
      fillBill();
      scheduleLive(200);
      return;
    }
    render();
    scheduleLive(200);
  }

  function anyMarketOpen() {
    return MARKETS.some(function (m) { var s = T.marketSession(m.id, new Date()); return s && s.open; });
  }

  var OPEN_POLL_MS = 4000;
  var CLOSED_POLL_MS = 120000;
  var liveCtl = { timer: null, inflight: false, fails: 0 };

  var POLL_MAX = 160;

  function symbolsToPoll() {
    if (!market || !market.underlyings) return [];
    if (document.hidden) return [];
    var wanted = {};
    var out = [];
    function add(u) {
      if (!u || wanted[u.symbol] || out.length >= POLL_MAX) return;
      wanted[u.symbol] = true;
      out.push(u);
    }
    // Only what is on screen (plus the most active names that feed the 涨跌榜, and open positions).
    document.querySelectorAll("#main [data-symbol]").forEach(function (el) {
      add(underlyingBySymbol(el.getAttribute("data-symbol")));
    });
    if (route.view === "order") add(underlyingBySymbol(draft.symbol));
    if (route.view === "home" && !homeQuery) hotList(null, 40).forEach(add);
    if (route.view === "market") hotList(route.market, 40).forEach(add);
    if (route.view === "positions" || route.view === "home") {
      state.positions.forEach(function (p) { if (p.status === "open") add(underlyingBySymbol(p.symbol)); });
    }
    return out;
  }

  function applyTicks(ticks) {
    if (!ticks || !market) return false;
    var changed = false;
    market.underlyings.forEach(function (u) {
      var t = ticks[u.symbol];
      if (!t || !(t.price > 0)) return;
      var same = !pricesDiffer(u.price, t.price)
        && (!t.prev || !pricesDiffer(u.prev_close, t.prev))
        && u.price_time === t.time
        && (u.price_session || null) === (t.session || null)
        && !!u.live;
      if (same) return;
      u.price = t.price;
      if (t.prev > 0) u.prev_close = t.prev;
      if (t.time) u.price_time = t.time;
      u.price_kind = "live";
      u.live = true;
      u.live_delayed = !!t.delayed;
      u.price_session = t.session && t.session !== "regular" ? t.session : null;
      changed = true;
    });
    return changed;
  }

  function patchVisibleQuotes() {
    if (!market) return;
    document.querySelectorAll("[data-symbol]").forEach(function (el) {
      var u = underlyingBySymbol(el.getAttribute("data-symbol"));
      if (!u) return;
      var pEl = el.querySelector(".price");
      if (pEl) pEl.innerHTML = price(u.price);
      var cEl = el.querySelector(".change");
      if (cEl) {
        var chg = changeInfo(u.price, u.prev_close);
        cEl.className = "change " + (chg ? chg.cls : "flat");
        cEl.textContent = chg ? chg.text : "—";
      }
      var st = el.querySelector(".live-stamp");
      if (st) st.innerHTML = priceStamp(u);
      var strike = el.querySelector(".strike-px");
      if (strike) strike.textContent = T.formatPriceCoins(u.price);
    });
    var ms = document.getElementById("market-stamp");
    if (ms && route.view === "market") {
      ms.innerHTML = marketStamp(hotList(route.market, 40), route.market);
    }
    if (route.view === "order") fillBill();
    if (route.view === "positions") patchPositionCards();
    // Rebuild movers rows if the ranking changed, otherwise prices were already patched.
    var box = document.querySelector(".movers .rows");
    if (box && (route.view === "home" || route.view === "market")) {
      var src = route.view === "market" ? hotList(route.market, 40) : hotList(null, 40);
      var rows = T.topMovers(src, route.view === "home" ? 5 : 3, moversDir);
      var nowIds = rows.map(function (u) { return u.symbol; }).join(",");
      var oldIds = Array.prototype.map.call(box.querySelectorAll("[data-symbol]"), function (el) { return el.getAttribute("data-symbol"); }).join(",");
      if (nowIds !== oldIds) {
        box.innerHTML = rows.map(function (u, i) { return stockRow(u, '<span class="rank">' + (i + 1) + "</span>"); }).join("");
      }
    }
  }

  function pollDelay(list) {
    if (!list.length) return CLOSED_POLL_MS;
    var now = new Date();
    var open = list.some(function (u) {
      var s = T.marketSession(u.market, now);
      return s && s.open;
    });
    if (open) return OPEN_POLL_MS;
    if (liveCtl.fails >= 3) return CLOSED_POLL_MS;
    return CLOSED_POLL_MS;
  }

  function scheduleLive(ms) {
    clearTimeout(liveCtl.timer);
    liveCtl.timer = setTimeout(tickLive, ms);
  }

  function tickLive() {
    if (liveCtl.inflight) return;
    if (document.hidden) return;
    if (!window.TKB_LIVE || !market) { scheduleLive(OPEN_POLL_MS); return; }
    var list = symbolsToPoll();
    if (!list.length) { scheduleLive(OPEN_POLL_MS); return; }
    liveCtl.inflight = true;
    TKB_LIVE.fetchQuotes(list).then(function (ticks) {
      liveCtl.fails = 0;
      if (applyTicks(ticks)) patchVisibleQuotes();
      var note = document.querySelector(".feed-note");
      if (note && !feedNotice(route.view === "market" ? route.market : null)) note.remove();
    }).catch(function () {
      liveCtl.fails += 1;
      if (liveCtl.fails >= 3) {
        var html = feedNotice(route.view === "market" ? route.market : null);
        var host = document.querySelector(".stamp") || document.querySelector(".entries");
        if (html && host && !document.querySelector(".feed-note")) {
          host.insertAdjacentHTML("afterend", html);
        }
      }
    }).then(function () {
      liveCtl.inflight = false;
      scheduleLive(pollDelay(list));
    });
  }

  // Snapshot backup: quietly re-read market.json every 2 minutes while a market is open.
  setInterval(function () {
    if (document.hidden || !anyMarketOpen()) return;
    if (Date.now() - lastMarketFetch < 110000) return;
    loadMarket(false, true);
  }, 30000);
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      clearTimeout(liveCtl.timer);
      return;
    }
    tickLive();
    if (Date.now() - lastMarketFetch > 60000) loadMarket(false, true);
  });

  document.body.addEventListener("click", function (event) {
    var el = event.target.closest("[data-action], [data-tab]");
    if (!el) return;
    if (el.getAttribute("data-tab")) {
      var t = el.getAttribute("data-tab");
      if (t === "home") homeQuery = "";
      go(t === "home" ? "" : t);
      return;
    }
    var action = el.getAttribute("data-action");
    var value = el.getAttribute("data-value");
    if (action === "close-sheet") { closeSheet(); return; }
    if (action === "reload-market") { loadMarket(true); return; }
    if (action === "goto") { go(value || ""); return; }
    if (action === "back") {
      if (sessionNav > 0) history.back();
      else go(value || "");
      return;
    }
    if (action === "goto-market") { go("m/" + value); return; }
    if (action === "open-order") { go(orderHash(value, draft.side, draft.tenor)); return; }
    if (action === "pick-option") {
      var parts = value.split("|");
      go(orderHash(parts[0], parts[1], parts[2]));
      return;
    }
    if (action === "set-option") {
      var sp = value.split("|");
      draft.side = sp[0];
      draft.tenor = Number(sp[1]);
      history.replaceState(null, "", "#/" + orderHash(draft.symbol, draft.side, draft.tenor));
      render();
      return;
    }
    if (action === "notional") {
      draft.notional = value;
      var input = document.getElementById("notional");
      if (input) input.value = value;
      document.querySelectorAll(".quick button").forEach(function (b) { b.classList.toggle("on", b === el); });
      fillBill();
      return;
    }
    if (action === "submit-order") { placeOrder(); return; }
    if (action === "goto-exchange") {
      exDraft.side = "buy";
      go("wallet");
      setTimeout(function () { var ex = document.getElementById("exchange"); if (ex) ex.scrollIntoView({ block: "start" }); }, 60);
      return;
    }
    if (action === "goto-pool") { go("pool"); window.scrollTo(0, 0); return; }
    if (action === "ex-side") {
      exDraft.side = value === "sell" ? "sell" : "buy";
      exDraft.amount = "";
      exConfirm = null;
      render();
      return;
    }
    if (action === "ex-frac") {
      var avail = exAvailable();
      var frac = Number(value) || 0;
      var units = Math.floor(avail * frac);
      exDraft.amount = exDraft.side === "buy" ? (Math.floor(units / 10000) / 100).toFixed(2) : (Math.floor(units) / 100).toFixed(2);
      var ei = document.getElementById("ex-amount");
      if (ei) ei.value = exDraft.amount;
      exConfirm = null;
      refreshExchangeBill();
      return;
    }
    if (action === "ex-tol") {
      var tv = Number(value);
      if (tv === 0.005 || tv === 0.01 || tv === 0.02) {
        exTol = tv;
        exConfirm = null;
        try { localStorage.setItem("tkb-ex-tol", String(tv)); } catch (e) { /* ignore */ }
        refreshExchangeBill();
      }
      return;
    }
    if (action === "ex-submit") { submitExchange(); return; }
    if (action === "more-stocks") {
      marketShown[value] = Math.max(MARKET_PAGE, marketShown[value] || MARKET_PAGE) + MARKET_PAGE;
      refreshMarketList(value);
      return;
    }
    if (action === "movers") {
      moversDir = value === "down" ? "down" : "up";
      render();
      return;
    }
    if (action === "board-filter") {
      boardFilter = value === "human" || value === "bot" ? value : "all";
      render();
      return;
    }
    if (action === "slide") {
      var box = document.getElementById("slides");
      if (box) scrollBoxTo(box, Number(value) * box.clientWidth);
      return;
    }
    if (action === "clear-search") {
      homeQuery = "";
      var hs = document.getElementById("home-search");
      if (hs) { hs.value = ""; hs.focus(); }
      refreshHomeSearch();
      return;
    }
    if (action === "sim-move") {
      simMove = Number(value) || 0;
      if (simPosition) document.getElementById("sheet-body").innerHTML = renderSimBody();
      return;
    }
    if (action === "test-settle") { if (!isLive()) askTestSettle(Number(value)); return; }
    if (action === "close-ask") { askClose(value); return; }
    if (action === "pos-tab") { posTab = value === "ended" ? "ended" : "open"; render(); window.scrollTo(0, 0); return; }
    if (action === "auth") { startAuth(); return; }
    if (action === "logout") { logout(); return; }
    if (action === "reset-ask") { if (!isLive()) askReset(); }
  });

  document.body.addEventListener("input", function (event) {
    if (event.target.id === "home-search") {
      homeQuery = event.target.value;
      refreshHomeSearch();
      return;
    }
    if (event.target.id === "market-search") {
      var mid = event.target.getAttribute("data-market");
      marketQuery[mid] = event.target.value;
      marketShown[mid] = MARKET_PAGE;
      refreshMarketList(mid);
      return;
    }
    if (event.target.id === "ex-amount") {
      exDraft.amount = event.target.value;
      exConfirm = null;
      refreshExchangeBill();
      return;
    }
    if (event.target.id === "notional") {
      draft.notional = event.target.value;
      var cents = parseNotional(draft.notional);
      document.querySelectorAll(".quick button").forEach(function (b) {
        b.classList.toggle("on", cents === Number(b.getAttribute("data-value")) * 100);
      });
      fillBill();
    }
  });

  document.getElementById("sheet-confirm").addEventListener("click", function () {
    if (sheetHandler) sheetHandler();
  });

  var sessionNav = 0;
  window.addEventListener("hashchange", function () {
    sessionNav += 1;
    closeSheet();
    applyRoute();
  });

  state = loadState();
  route = parseHash();
  if (route.view === "order") {
    draft.symbol = route.symbol;
    if (route.side) draft.side = route.side;
    if (route.tenor) draft.tenor = route.tenor;
  }
  sessionPending = !!(window.TKB_API && TKB_API.sessionMaybePending && TKB_API.sessionMaybePending());
  render();
  loadMarket(false);
  scheduleLive(400);
  var boot = (window.TKB_API && TKB_API.restoreSession) ? TKB_API.restoreSession() : Promise.resolve();
  loadTkMarket().then(function () { render(); });
  setInterval(function () {
    if (document.hidden) return;
    loadTkMarket().then(function () {
      renderHeader();
      if (route.view === "dash" || route.view === "pool") render();
      else if (route.view === "wallet") {
        var ae = document.activeElement;
        if (ae && ae.id === "ex-amount") refreshExchangeBill(); else render();
      }
    });
  }, 30000);
  boot.then(function () {
    return Promise.all([refreshLive(), loadBoard()]);
  }).then(function () {
    sessionPending = false;
    render();
    return loadTkMarket().then(function () { if (route.view === "wallet" || route.view === "pool" || route.view === "dash") { var ae = document.activeElement; if (ae && ae.id === "ex-amount") refreshExchangeBill(); else render(); } else renderHeader(); });
  }).catch(function () {
    sessionPending = false;
    render();
  });

  // ---- phones: on-screen keyboard, device classes ----
  // While a text field has focus the keyboard takes about 40 % of the screen, so the fixed bars
  // (tab bar, pay dock, sticky header) are folded away and the field is scrolled into the middle.
  (function mobileInputs() {
    var root = document.documentElement;
    var ua = navigator.userAgent || "";
    if (/MicroMessenger/i.test(ua)) root.classList.add("is-wechat");
    if (/HuaweiBrowser|HMSCore|HarmonyOS/i.test(ua)) root.classList.add("is-huawei");
    if (/Android/i.test(ua)) root.classList.add("is-android");
    if (/iPhone|iPad|iPod/i.test(ua)) root.classList.add("is-ios");
    // low-end phones: no blur on the fixed bars (costly to repaint)
    try {
      if ((navigator.deviceMemory && navigator.deviceMemory <= 2) || (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4)) root.classList.add("lite");
    } catch (ignore) { /* ignore */ }

    function isTextField(el) {
      if (!el) return false;
      if (el.tagName === "TEXTAREA") return true;
      if (el.tagName !== "INPUT") return false;
      return !/^(button|checkbox|radio|range|submit|reset|file|image|color)$/i.test(el.type || "text");
    }
    var kbdTimer = null;
    function center(el) {
      try { el.scrollIntoView({ block: "center", inline: "nearest" }); }
      catch (err) { try { el.scrollIntoView(false); } catch (ignore) { /* ignore */ } }
    }
    document.addEventListener("focusin", function (event) {
      var el = event.target;
      if (!isTextField(el)) return;
      clearTimeout(kbdTimer);
      root.classList.add("kbd");
      // the keyboard animates in; centre the field after it has (re)sized the viewport
      setTimeout(function () { if (document.activeElement === el) center(el); }, 120);
      setTimeout(function () { if (document.activeElement === el) center(el); }, 420);
    });
    document.addEventListener("focusout", function () {
      clearTimeout(kbdTimer);
      kbdTimer = setTimeout(function () {
        if (!isTextField(document.activeElement)) root.classList.remove("kbd");
      }, 150);
    });
    // Chrome 108+ may overlay the keyboard instead of resizing: keep the focused field above it
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", function () {
        var el = document.activeElement;
        if (isTextField(el) && root.classList.contains("kbd")) setTimeout(function () { center(el); }, 60);
      });
    }
    // Older WebViews (no visualViewport) and Firefox resize the layout viewport instead
    window.addEventListener("resize", function () {
      var el = document.activeElement;
      if (isTextField(el) && root.classList.contains("kbd")) setTimeout(function () { center(el); }, 80);
    });
    // "完成 / 前往" on the keyboard closes it for the amount fields
    document.addEventListener("keydown", function (event) {
      var el = event.target;
      if (event.key === "Enter" && el && (el.id === "ex-amount" || el.id === "notional")) el.blur();
    });
  })();

  // Read-only snapshot for QA / debugging. Does not change behaviour.
  window.__tkbQuotes = function () {
    if (!market || !market.underlyings) return [];
    return market.underlyings.map(function (u) {
      return { symbol: u.symbol, name: u.name, market: u.market, price: u.price, prev_close: u.prev_close, sigma: u.sigma, live: !!u.live, live_delayed: !!u.live_delayed, price_time: u.price_time || null };
    });
  };
})();
