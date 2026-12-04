(function () {
  var T = window.TKB;
  var STORAGE_KEY = "taikongbi-sim-v1";
  var MARKET_CACHE_KEY = "taikongbi-sim-market-v1";
  var REF_CENTS = 1000000;

  var tab = "market";
  var state = null;
  var market = null;
  var marketError = "";
  var marketFromCache = false;
  var draft = { symbol: null, side: "call", tenor: 15, notional: "10000" };
  var sheetHandler = null;
  var busy = false;
  var toastTimer = null;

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

  function formatPrice(value, currency) {
    if (!(value > 0)) return "—";
    var digits = value >= 100 ? 2 : 3;
    var body = Number(value).toLocaleString("zh-CN", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    });
    if (currency === "CNY") return "¥" + body;
    if (currency === "HKD") return "HK$" + body;
    if (currency === "USD") return "$" + body;
    return body;
  }

  function formatUpdated(iso) {
    if (!iso) return "未知";
    var d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    var p = function (n) { return String(n).padStart(2, "0"); };
    return d.getUTCFullYear() + "-" + p(d.getUTCMonth() + 1) + "-" + p(d.getUTCDate())
      + " " + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()) + " UTC";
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
    s.events.unshift({
      seq: s.event_seq++,
      ts: new Date().toISOString(),
      kind: "reset",
      amount_cents: 0,
      supply_cents: s.supply_cents,
      note: note || "模拟开始 · 钱包 1,000,000 枚 · 流通 100,000,000 枚 · 储备 1,000,000 USDT",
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
      if (!validState(parsed)) return freshState("存档无法校验，已回到起点");
      return parsed;
    } catch (err) {
      return freshState();
    }
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (err) {
      toast("这台浏览器没能写下 localStorage，刷新后记录会丢");
    }
  }

  function underlyingBySymbol(symbol) {
    if (!market || !market.underlyings) return null;
    for (var i = 0; i < market.underlyings.length; i++) {
      if (market.underlyings[i].symbol === symbol) return market.underlyings[i];
    }
    return null;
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

  function renderHeader() {
    document.getElementById("balance").textContent = formatCoins(state.client_cents) + " 枚";
    document.getElementById("nav-label").textContent = "净值 " + formatNav(T.nav(state)) + " USDT";
    var openCount = state.positions.filter(function (p) { return p.status === "open"; }).length;
    document.querySelectorAll(".tabbar button").forEach(function (btn) {
      var on = btn.getAttribute("data-tab") === tab;
      if (on) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
      if (btn.getAttribute("data-tab") === "positions") {
        var label = btn.querySelector(".tab-label");
        if (label) label.textContent = openCount ? "持仓" + openCount : "持仓";
      }
    });
  }

  function renderQuotes(u) {
    if (!(u.sigma > 0)) {
      return '<p class="muted">暂无波动率，不能报价。</p>';
    }
    var html = '<div class="quotes">';
    [15, 30].forEach(function (days) {
      ["call", "put"].forEach(function (side) {
        var q = T.quoteCents(u.sigma, days, REF_CENTS);
        html += '<div class="quote-cell">'
          + '<div class="quote-k">' + days + "天" + sideLabel(side) + "</div>"
          + '<div class="quote-pct">' + formatPct(q.rate) + "</div>"
          + '<div class="quote-coin">' + formatCoins(q.premiumCents) + " 枚</div>"
          + "</div>";
      });
    });
    html += "</div>";
    return html;
  }

  function renderUnderlying(u) {
    var chg = changeInfo(u.price, u.prev_close);
    var sourceClass = u.sigma_source === "iv" ? "badge" : "badge badge-rv";
    var html = '<article class="card">';
    html += '<div class="card-head"><div><div class="name">' + esc(u.name) + '</div>'
      + '<div class="symbol">' + esc(u.symbol) + "</div></div><div>"
      + '<div class="price">' + formatPrice(u.price, u.currency) + "</div>";
    if (chg) html += '<div class="change ' + chg.cls + '">' + esc(chg.text) + "</div>";
    html += "</div></div>";
    html += '<div class="badges">';
    if (u.sigma > 0) {
      html += '<span class="' + sourceClass + '">σ ' + formatSigma(u.sigma) + " · " + esc(u.sigma_label || "") + "</span>";
    }
    if (u.stale) html += '<span class="badge badge-stale">沿用上次数据</span>';
    html += "</div>";
    if (u.sigma_note) html += '<p class="muted">' + esc(u.sigma_note) + "</p>";
    if (u.warning) html += '<p class="muted">刷新提示：' + esc(u.warning) + "</p>";
    html += renderQuotes(u);
    html += '<p class="muted hint">金额按每 10,000 枚名义。收盘 ' + esc(u.as_of || "") + "</p>";
    html += '<div class="card-actions"><button type="button" class="primary" data-action="trade" data-value="'
      + esc(u.symbol) + '">用这只下单</button></div>';
    html += "</article>";
    return html;
  }

  function renderMarket() {
    if (!market) {
      return '<section class="panel"><p>' + esc(marketError || "正在加载行情…") + "</p>"
        + '<button type="button" class="ghost" data-action="reload-market">重试</button></section>';
    }
    var html = '<section class="panel intro">'
      + "<p>平值欧式期权，只做 15 天和 30 天，到期按收盘价现金结算。系统是唯一对手方，不对冲。</p>"
      + '<p class="formula">权利金比例 = 0.4 × σ × √(天数/365) × 1.08</p>'
      + '<p class="muted">看涨和看跌报价相同。红涨绿跌。</p>'
      + '<p class="muted">行情更新 ' + esc(formatUpdated(market.updated_at))
      + (marketFromCache ? " · 本机缓存" : "") + "</p>"
      + (marketError ? '<p class="err">' + esc(marketError) + "</p>" : "")
      + '<button type="button" class="ghost" data-action="reload-market">刷新行情</button>'
      + "</section>";
    var groups = [
      { id: "CN", title: "A股" },
      { id: "HK", title: "港股" },
      { id: "US", title: "美股" },
    ];
    groups.forEach(function (group) {
      var items = market.underlyings.filter(function (u) { return u.market === group.id; });
      if (!items.length) return;
      html += '<h2 class="group-title">' + group.title + "</h2>";
      items.forEach(function (u) { html += renderUnderlying(u); });
    });
    return html;
  }

  function orderPreview() {
    var u = underlyingBySymbol(draft.symbol);
    var cents = parseNotional(draft.notional);
    if (!u) return { error: "请选择标的" };
    if (!(u.price > 0) || !(u.sigma > 0)) return { error: "这只标的暂时没有价格或波动率" };
    if (cents == null) return { error: "请输入名义本金（太空币）" };
    if (cents < T.MIN_NOTIONAL_CENTS) return { error: "名义本金至少 100 枚" };
    var q = T.quoteCents(u.sigma, Number(draft.tenor), cents);
    var error = "";
    if (q.totalCents > state.client_cents) {
      error = "余额不足，需要 " + formatCoins(q.totalCents) + " 枚，可用 " + formatCoins(state.client_cents) + " 枚";
    }
    return {
      error: error,
      quote: q,
      underlying: u,
      notionalCents: cents,
      expiry: T.addDays(todayLocal(), Number(draft.tenor)),
    };
  }

  function renderOrder() {
    if (!market) {
      return '<section class="panel"><p>' + esc(marketError || "行情还没加载，暂时不能下单。") + "</p></section>";
    }
    var html = '<section class="panel">';
    html += '<div class="field"><label>标的</label><div class="chips">';
    market.underlyings.forEach(function (u) {
      var on = u.symbol === draft.symbol ? " on" : "";
      html += '<button type="button" class="chip' + on + '" data-action="symbol" data-value="' + esc(u.symbol) + '">'
        + esc(u.name) + "</button>";
    });
    html += "</div></div>";
    html += '<div class="field"><label>方向</label><div class="seg">'
      + '<button type="button" class="call' + (draft.side === "call" ? " on" : "") + '" data-action="side" data-value="call">看涨</button>'
      + '<button type="button" class="put' + (draft.side === "put" ? " on" : "") + '" data-action="side" data-value="put">看跌</button>'
      + "</div></div>";
    html += '<div class="field"><label>期限</label><div class="seg">'
      + '<button type="button"' + (Number(draft.tenor) === 15 ? ' class="on"' : "") + ' data-action="tenor" data-value="15">15 天</button>'
      + '<button type="button"' + (Number(draft.tenor) === 30 ? ' class="on"' : "") + ' data-action="tenor" data-value="30">30 天</button>'
      + "</div></div>";
    html += '<div class="field"><label for="notional">名义本金（太空币）</label>'
      + '<input id="notional" type="text" inputmode="decimal" autocomplete="off" value="' + esc(draft.notional) + '">'
      + '<div class="quick">'
      + '<button type="button" data-action="notional" data-value="1000">1千</button>'
      + '<button type="button" data-action="notional" data-value="10000">1万</button>'
      + '<button type="button" data-action="notional" data-value="50000">5万</button>'
      + '<button type="button" data-action="notional" data-value="100000">10万</button>'
      + "</div></div>";
    html += '<div id="quote-box" class="quote-box"></div>';
    html += "</section>";
    html += '<div class="order-dock"><div id="dock-summary"></div>'
      + '<button type="button" class="primary submit" id="submit-order" data-action="submit-order">确认下单</button></div>';
    return html;
  }

  function fillQuote() {
    var box = document.getElementById("quote-box");
    var dock = document.getElementById("dock-summary");
    var button = document.getElementById("submit-order");
    if (!box || !dock || !button) return;
    var preview = orderPreview();
    if (!preview.quote) {
      box.innerHTML = '<p class="muted">选好标的和名义本金后，这里给出权利金。</p>';
      dock.innerHTML = '<p class="err">' + esc(preview.error) + "</p>";
      button.disabled = true;
      return;
    }
    var u = preview.underlying;
    var q = preview.quote;
    box.innerHTML = ""
      + "<div class=\"row\"><span class=\"k\">现价 / 行权价</span><b>" + formatPrice(u.price, u.currency) + "</b></div>"
      + "<div class=\"row\"><span class=\"k\">波动率</span><b>" + formatSigma(u.sigma) + " · " + esc(u.sigma_label || "") + "</b></div>"
      + "<div class=\"row\"><span class=\"k\">到期日</span><b>" + esc(preview.expiry) + "</b></div>"
      + "<div class=\"row\"><span class=\"k\">权利金 " + formatPct(q.rate) + "</span><b>" + formatCoins(q.premiumCents) + " 枚</b></div>"
      + "<div class=\"row\"><span class=\"k\">手续费 0.20%（立即销毁）</span><b>" + formatCoins(q.feeCents) + " 枚</b></div>"
      + '<p class="muted">权利金先托管，结算时按净盈亏增发或销毁。手续费不退。</p>';
    dock.innerHTML = '<div class="dock-line">权利金 ' + formatCoins(q.premiumCents)
      + " 枚 · 手续费 " + formatCoins(q.feeCents) + " 枚</div>"
      + '<div class="total">合计支出 ' + formatCoins(q.totalCents) + " 枚</div>"
      + (preview.error ? '<p class="err">' + esc(preview.error) + "</p>" : "");
    button.disabled = !!preview.error;
  }

  function renderOpenPosition(p) {
    var u = underlyingBySymbol(p.symbol);
    var spot = u && u.price > 0 ? u.price : null;
    var sigma = u && u.sigma > 0 ? u.sigma : p.sigma;
    var today = todayLocal();
    var daysLeft = T.daysBetween(today, p.expiry_date);
    var mtm = spot && sigma > 0 ? T.markCents(p, spot, sigma, today) : null;
    var html = '<article class="card">';
    html += '<div class="pos-title">' + esc(p.name) + " · " + sideLabel(p.side) + " · " + p.tenor + "天</div>";
    html += '<div class="meta">' + esc(p.symbol) + " · 开仓 " + esc(p.opened_on) + "</div>";
    html += '<div class="kv">'
      + "<div><span class=\"k\">名义</span><b>" + formatCoins(p.notional_cents) + " 枚</b></div>"
      + "<div><span class=\"k\">权利金</span><b>" + formatCoins(p.premium_cents) + " 枚</b></div>"
      + "<div><span class=\"k\">行权价</span><b>" + formatPrice(p.strike, p.currency) + "</b></div>"
      + "<div><span class=\"k\">现价</span><b>" + (spot ? formatPrice(spot, u.currency) : "—") + "</b></div>"
      + "<div><span class=\"k\">到期</span><b>" + esc(p.expiry_date) + "</b></div>"
      + "<div><span class=\"k\">剩余</span><b>" + (daysLeft >= 0 ? daysLeft + " 天" : "已过期") + "</b></div>";
    if (mtm != null) {
      var pnl = mtm - p.premium_cents;
      html += "<div><span class=\"k\">估值</span><b>" + formatCoins(mtm) + " 枚</b></div>"
        + "<div><span class=\"k\">浮动盈亏</span><b class=\"" + pnlClass(pnl) + "\">" + signedCoins(pnl) + " 枚</b></div>";
    }
    html += "</div>";
    if (daysLeft < 0) {
      html += '<p class="muted hint">已过到期日。行情里出现到期日或之后的收盘价时会自动结算；休市就顺延到下一笔收盘。</p>';
    } else {
      html += '<p class="muted hint">估值用 Black-Scholes、利率按 0，不含 8% 保证金，只供参考。现价还在行权价附近时，估值会低于权利金，差额主要是这 8%。真正结算只看到期收盘价。</p>';
    }
    html += '<button type="button" class="test-btn" data-action="test-settle" data-value="' + p.id + '"'
      + (spot ? "" : " disabled") + ">模拟快进 / 立即按当前价结算</button>";
    html += '<p class="muted hint">测试按钮：不等 15 天或 30 天，按最新收盘价立刻结算。</p>';
    html += "</article>";
    return html;
  }

  function renderSettled(p) {
    var html = '<article class="card">';
    html += '<div class="badges">';
    if (p.test_settle) html += '<span class="badge badge-test">测试结算</span>';
    else html += '<span class="badge">到期结算</span>';
    html += "</div>";
    html += '<div class="pos-title">' + esc(p.name) + " · " + sideLabel(p.side) + " · " + p.tenor + "天</div>";
    html += '<div class="kv">'
      + "<div><span class=\"k\">行权价</span><b>" + formatPrice(p.strike, p.currency) + "</b></div>"
      + "<div><span class=\"k\">结算价</span><b>" + formatPrice(p.settle_price, p.currency) + "</b></div>"
      + "<div><span class=\"k\">赔付</span><b>" + formatCoins(p.payoff_cents) + " 枚</b></div>"
      + "<div><span class=\"k\">净盈亏</span><b class=\"" + pnlClass(p.pnl_cents) + "\">" + signedCoins(p.pnl_cents) + " 枚</b></div>"
      + "</div>";
    html += '<p class="muted hint">' + esc(p.settle_date || "") + (p.test_settle ? " · 按当时最新价，不是等到期" : " · 到期日或之后的第一笔收盘") + "</p>";
    html += "</article>";
    return html;
  }

  function renderPositions() {
    var open = state.positions.filter(function (p) { return p.status === "open"; });
    var settled = state.positions.filter(function (p) { return p.status === "settled"; }).slice(0, 20);
    var html = '<section class="panel intro">'
      + "<p>未到期的仓位停在这里。行情文件里一旦有到期日或更晚的收盘价，打开页面就会自动结算。</p>";
    if (open.length) {
      html += '<p class="muted">每笔持仓上的「模拟快进 / 立即按当前价结算」是测试用的，方便不用干等半个月。</p>';
    }
    html += "</section>";
    if (!open.length) {
      html += '<section class="card empty">还没有未平仓。去行情里挑一只，下一笔 15 天或 30 天的平值期权。'
        + '<div class="card-actions"><button type="button" class="primary" data-action="goto" data-value="market">去行情</button></div></section>';
    } else {
      open.forEach(function (p) { html += renderOpenPosition(p); });
    }
    if (settled.length) {
      html += '<h2 class="section">已结算</h2>';
      settled.forEach(function (p) { html += renderSettled(p); });
    }
    return html;
  }

  function renderWallet() {
    return '<section class="panel">'
      + '<div class="k">可用余额</div>'
      + '<div class="nav-hero">' + formatCoins(state.client_cents) + " 枚</div>"
      + "<p>起始给你 1,000,000 枚虚拟太空币。初始一共发行 100,000,000 枚，由 1,000,000 USDT 储备支撑，起始净值 0.01 USDT。</p>"
      + '<p class="muted">余额、持仓、增发和销毁都写在这台手机浏览器的 localStorage 里。只有你这一份存档，不上传、不登录。清掉浏览器数据或换一台手机，记录就没了。</p>'
      + "</section>"
      + '<section class="card" style="margin-top:12px">'
      + "<p>重置会把钱包、持仓、流通量和流水全部回到起点。</p>"
      + '<button type="button" class="danger" data-action="reset-ask">重置模拟</button>'
      + "</section>";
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
    } else if (ev.kind === "hold") {
      amt = formatCoins(ev.amount_cents);
      cls = "flat";
    }
    return '<div class="event">'
      + '<div class="when">' + esc(formatWhen(ev.ts)) + "</div>"
      + '<div class="amt ' + cls + '">' + esc(amt) + "</div>"
      + '<div class="note">' + esc(ev.note || "") + "</div>"
      + "</div>";
  }

  function renderDash() {
    var ok = T.identityHolds(state);
    var html = '<section class="panel">'
      + '<div class="k">币净值 · 储备 / 流通量</div>'
      + '<div class="nav-hero">' + formatNav(T.nav(state)) + "</div>"
      + '<p class="muted">USDT / 枚。储备固定 1,000,000 USDT。销毁会抬高净值，增发会稀释净值。</p>'
      + '<div class="stat-grid">'
      + stat("流通量", formatCoins(state.supply_cents))
      + stat("累计增发", formatCoins(state.minted_cents))
      + stat("累计销毁", formatCoins(state.burned_cents))
      + stat("托管权利金", formatCoins(state.escrow_cents))
      + stat("我的余额", formatCoins(state.client_cents))
      + stat("系统库存", formatCoins(state.system_cents))
      + "</div>"
      + "<p>" + (ok ? "账本平衡：余额 + 系统库存 + 托管 = 流通量。" : "账本不平，建议在钱包里重置。") + "</p>"
      + '<p class="muted">初始发行 1 亿枚不计入累计增发。累计销毁含手续费和结算亏损。客户净盈利才增发，净亏损才销毁，净额等于赔付减去权利金。手续费在下单时就销毁。</p>'
      + "<p>系统是唯一对手方，不对冲。你赚钱，就多印太空币给你；你亏钱，就把亏掉的那些烧掉。</p>"
      + "</section>";
    html += '<h2 class="section">增发 / 销毁记录</h2><section class="card">';
    if (!state.events.length) {
      html += '<p class="empty">还没有流水。</p>';
    } else {
      state.events.forEach(function (ev) { html += renderEvent(ev); });
    }
    html += "</section>";
    html += '<p class="muted hint">这些记录只在本机 localStorage，单人模拟，不会上传。</p>';
    return html;
  }

  function stat(k, v) {
    return '<div class="stat"><div class="stat-k">' + k + '</div><div class="stat-v">' + v + "</div></div>";
  }

  function renderTab(name) {
    if (name === "market") return renderMarket();
    if (name === "order") return renderOrder();
    if (name === "positions") return renderPositions();
    if (name === "wallet") return renderWallet();
    return renderDash();
  }

  function render() {
    renderHeader();
    var main = document.getElementById("main");
    main.innerHTML = renderTab(tab);
    main.classList.toggle("has-dock", tab === "order");
    if (tab === "order") fillQuote();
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
  }

  function askOpen() {
    var preview = orderPreview();
    if (!preview.quote || preview.error) {
      toast(preview.error || "现在不能下单");
      fillQuote();
      return;
    }
    var u = preview.underlying;
    var q = preview.quote;
    var body = "<p><b>" + esc(u.name) + " " + esc(u.symbol) + "</b> · " + sideLabel(draft.side)
      + " · " + draft.tenor + " 天</p>"
      + "<p>名义 " + formatCoins(preview.notionalCents) + " 枚，行权价 " + formatPrice(u.price, u.currency) + "</p>"
      + "<p>权利金 " + formatCoins(q.premiumCents) + " 枚，先托管。</p>"
      + "<p>手续费 " + formatCoins(q.feeCents) + " 枚，确认后立即销毁。</p>"
      + "<p>合计支出 <b>" + formatCoins(q.totalCents) + "</b> 枚。到期 " + esc(preview.expiry) + "，按收盘价现金结算。</p>";
    openSheet("确认开仓", body, "确认支付", function () {
      if (busy) return;
      busy = true;
      var again = orderPreview();
      if (!again.quote || again.error) {
        busy = false;
        closeSheet();
        toast(again.error || "价格变了，请重试");
        fillQuote();
        return;
      }
      var result = T.openPosition(state, {
        symbol: again.underlying.symbol,
        name: again.underlying.name,
        currency: again.underlying.currency,
        side: draft.side,
        tenor: Number(draft.tenor),
        notional_cents: again.notionalCents,
        strike: again.underlying.price,
        sigma: again.underlying.sigma,
        sigma_source: again.underlying.sigma_source,
      }, new Date().toISOString(), todayLocal());
      busy = false;
      if (!result.ok) {
        closeSheet();
        toast(result.error);
        return;
      }
      save();
      closeSheet();
      tab = "positions";
      render();
      toast("已开仓，手续费已销毁");
    });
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
    var payoff = T.payoffCents(position.side, position.strike, u.price, position.notional_cents);
    var pnl = payoff - position.premium_cents;
    var body = "<p>这是测试，不会等到 " + esc(position.expiry_date) + "。</p>"
      + "<p>按最新收盘价 " + formatPrice(u.price, u.currency) + "（" + esc(u.as_of || "") + "）立刻结算 "
      + esc(position.name) + " " + sideLabel(position.side) + "。</p>"
      + "<p>赔付 " + formatCoins(payoff) + " 枚，净盈亏 <b class=\"" + pnlClass(pnl) + "\">" + signedCoins(pnl) + "</b> 枚。手续费已经销毁，不在这笔净盈亏里。</p>"
      + "<p class=\"muted\">现价等于行权价时，到期赔付就是 0，权利金会整笔烧掉。正式到期仍等行情里出现到期日或之后的收盘价。</p>";
    openSheet("模拟快进", body, "按当前价结算", function () {
      if (busy) return;
      busy = true;
      var live = underlyingBySymbol(position.symbol);
      if (!live || !(live.price > 0)) {
        busy = false;
        closeSheet();
        toast("没有当前价，不能测试结算");
        return;
      }
      var result = T.settlePosition(
        state,
        position.id,
        live.price,
        live.as_of || todayLocal(),
        new Date().toISOString(),
        true
      );
      busy = false;
      closeSheet();
      if (!result.ok) {
        toast(result.error);
        return;
      }
      save();
      render();
      toast("测试结算完成，净盈亏 " + signedCoins(result.pnl_cents) + " 枚");
    });
  }

  function askReset() {
    openSheet(
      "重置模拟",
      "<p>钱包、持仓、流通量、累计增发销毁和流水都会回到起点。</p><p>本机 localStorage 里的这份存档会被清掉。</p>",
      "确认重置",
      function () {
        state = freshState("重置模拟 · 钱包回到 1,000,000 枚");
        save();
        closeSheet();
        tab = "wallet";
        render();
        toast("已重置");
      }
    );
  }

  async function loadMarket(manual) {
    marketError = "";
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
    if (market && market.underlyings) {
      if (!draft.symbol || !underlyingBySymbol(draft.symbol)) {
        draft.symbol = market.underlyings[0].symbol;
      }
      var settled = T.autoSettle(state, market.underlyings, new Date().toISOString());
      if (settled.length) {
        save();
        toast("已按到期收盘价结算 " + settled.length + " 笔");
      } else if (manual && !marketError) {
        toast("行情已更新");
      }
    }
    render();
  }

  document.body.addEventListener("click", function (event) {
    var el = event.target.closest("[data-action], [data-tab]");
    if (!el) return;
    if (el.getAttribute("data-tab")) {
      tab = el.getAttribute("data-tab");
      render();
      window.scrollTo(0, 0);
      return;
    }
    var action = el.getAttribute("data-action");
    if (action === "close-sheet") {
      closeSheet();
      return;
    }
    if (action === "reload-market") {
      loadMarket(true);
      return;
    }
    if (action === "trade") {
      draft.symbol = el.getAttribute("data-value");
      tab = "order";
      render();
      window.scrollTo(0, 0);
      return;
    }
    if (action === "goto") {
      tab = el.getAttribute("data-value");
      render();
      return;
    }
    if (action === "symbol") {
      draft.symbol = el.getAttribute("data-value");
      render();
      return;
    }
    if (action === "side") {
      draft.side = el.getAttribute("data-value");
      render();
      return;
    }
    if (action === "tenor") {
      draft.tenor = Number(el.getAttribute("data-value"));
      render();
      return;
    }
    if (action === "notional") {
      draft.notional = el.getAttribute("data-value");
      render();
      return;
    }
    if (action === "submit-order") {
      askOpen();
      return;
    }
    if (action === "test-settle") {
      askTestSettle(Number(el.getAttribute("data-value")));
      return;
    }
    if (action === "reset-ask") {
      askReset();
    }
  });

  document.body.addEventListener("input", function (event) {
    if (event.target.id === "notional") {
      draft.notional = event.target.value;
      fillQuote();
    }
  });

  document.getElementById("sheet-confirm").addEventListener("click", function () {
    if (sheetHandler) sheetHandler();
  });

  state = loadState();
  render();
  loadMarket(false);
})();
