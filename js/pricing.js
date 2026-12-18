/**
 * 太空币 play-money pricing and ledger.
 *
 * Premium fraction of notional = 0.4 × σ × sqrt(T/365) × 1.08
 * Fee = 0.2% of notional, burned at open.
 * Coin amounts are integer cents so the supply identity stays exact.
 * Stock prices are used 1:1 as 太空币: 茅台 1000 RMB = 1000 太空币,
 * 腾讯 700 HKD = 700 太空币, NVDA 500 USD = 500 太空币. No FX conversion.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  root.TKB = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var HOLIDAYS = typeof TKB_HOLIDAYS !== "undefined" ? TKB_HOLIDAYS : (typeof require !== "undefined" ? require("./holidays.js") : { CN: {}, HK: {}, US: {} });
  var FEE_RATE = 0.002;
  var PREMIUM_COEFF = 0.4;
  var MARGIN = 1.08;
  var RESERVE_USDT = 10000000;
  var INITIAL_SUPPLY_COINS = 1000000000;
  var INITIAL_CLIENT_COINS = 1000000;
  var TENORS = [15, 30];
  var MIN_NOTIONAL_CENTS = 10000;

  function premiumRate(sigma, days) {
    if (!(sigma > 0) || !(days > 0)) return NaN;
    return PREMIUM_COEFF * sigma * Math.sqrt(days / 365) * MARGIN;
  }

  function coinsToCents(coins) {
    var n = Number(coins);
    if (!Number.isFinite(n)) return NaN;
    return Math.round(n * 100);
  }

  function quoteCents(sigma, days, notionalCents) {
    var rate = premiumRate(sigma, days);
    if (!Number.isFinite(rate) || !(notionalCents > 0)) {
      return { rate: NaN, premiumCents: 0, feeCents: 0, totalCents: 0 };
    }
    var premiumCents = Math.round(rate * notionalCents);
    var feeCents = Math.round(FEE_RATE * notionalCents);
    return {
      rate: rate,
      premiumCents: premiumCents,
      feeCents: feeCents,
      totalCents: premiumCents + feeCents,
    };
  }

  function payoffCents(side, strike, settlePrice, notionalCents) {
    if (!(strike > 0) || !(settlePrice > 0) || !(notionalCents > 0)) return 0;
    var frac = side === "call"
      ? Math.max(settlePrice - strike, 0) / strike
      : Math.max(strike - settlePrice, 0) / strike;
    return Math.round(frac * notionalCents);
  }

  function normCdf(x) {
    var a1 = 0.254829592;
    var a2 = -0.284496736;
    var a3 = 1.421413741;
    var a4 = -1.453152027;
    var a5 = 1.061405429;
    var p = 0.3275911;
    var sign = x < 0 ? -1 : 1;
    var t = 1 / (1 + p * Math.abs(x) / Math.SQRT2);
    var y = 1 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-x * x / 2);
    return 0.5 * (1 + sign * y);
  }

  function bsPrice(side, spot, strike, years, sigma, rate) {
    var r = rate || 0;
    if (!(spot > 0) || !(strike > 0)) return 0;
    if (!(years > 0) || !(sigma > 0)) {
      return side === "call" ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
    }
    var sqrtT = Math.sqrt(years);
    var d1 = (Math.log(spot / strike) + (r + 0.5 * sigma * sigma) * years) / (sigma * sqrtT);
    var d2 = d1 - sigma * sqrtT;
    var df = Math.exp(-r * years);
    if (side === "call") return spot * normCdf(d1) - strike * df * normCdf(d2);
    return strike * df * normCdf(-d2) - spot * normCdf(-d1);
  }

  function addDays(isoDate, n) {
    var parts = isoDate.split("-").map(Number);
    var dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
    dt.setUTCDate(dt.getUTCDate() + n);
    return dt.toISOString().slice(0, 10);
  }

  function daysBetween(fromDate, toDate) {
    var a = Date.parse(fromDate + "T00:00:00Z");
    var b = Date.parse(toDate + "T00:00:00Z");
    return Math.round((b - a) / 86400000);
  }

  function markCents(position, spot, sigma, today) {
    var daysLeft = daysBetween(today, position.expiry_date);
    var years = Math.max(daysLeft, 0) / 365;
    var price = bsPrice(position.side, spot, position.strike, years, sigma, 0);
    if (!(position.strike > 0)) return 0;
    return Math.round((price / position.strike) * position.notional_cents);
  }

  /** Price of one share in 太空币: the local price number, 1:1, no FX. */
  function priceCoins(price) {
    var n = Number(price);
    return n > 0 && Number.isFinite(n) ? n : NaN;
  }

  /** "1,507.27" — plain number, no ¥ / HK$ / $ symbol. */
  function formatPriceCoins(price) {
    var n = priceCoins(price);
    if (!Number.isFinite(n)) return "—";
    var digits = n >= 1 ? 2 : 3;
    return n.toLocaleString("zh-CN", { minimumFractionDigits: digits, maximumFractionDigits: digits });
  }

  /** Shares a 太空币 notional covers at a 1:1 price. */
  function sharesFor(notionalCents, price) {
    var n = priceCoins(price);
    if (!Number.isFinite(n) || !(notionalCents > 0)) return NaN;
    return notionalCents / 100 / n;
  }

  var MARKET_LABELS = { CN: "A股", HK: "港股", US: "美股" };

  function normalizeQuery(text) {
    return String(text == null ? "" : text).replace(/\s+/g, "").toLowerCase();
  }

  /** Lower-cased strings a search query is matched against. */
  function searchKeys(u) {
    var symbol = String(u.symbol || "");
    var bare = symbol.replace(/\.[a-z]+$/i, "");
    var keys = [u.name, symbol, bare, u.en, u.aka, u.py];
    if (u.group === "ADR") keys.push("中概股", "中概");
    if (MARKET_LABELS[u.market]) keys.push(MARKET_LABELS[u.market]);
    return keys
      .filter(function (k) { return k != null && k !== ""; })
      .map(function (k) { return normalizeQuery(k); });
  }

  /**
   * Fuzzy substring match: any run of characters from the middle of the
   * Chinese name, the ticker (with or without .SS/.SZ/.HK) or the English
   * name. Case-insensitive; spaces ignored. Empty query matches everything.
   */
  function matchesQuery(u, query) {
    var q = normalizeQuery(query);
    if (!q) return true;
    var keys = searchKeys(u);
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf(q) !== -1) return true;
    }
    return false;
  }

  /** market: "ALL" | "CN" | "HK" | "US". */
  function filterUnderlyings(list, query, market) {
    return (list || []).filter(function (u) {
      if (market && market !== "ALL" && u.market !== market) return false;
      return matchesQuery(u, query);
    });
  }

  /**
   * An open position whose stock is no longer quoted (for example the old
   * 50ETF / 300ETF) cannot settle. Return its escrowed premium to the wallet.
   * The fee was burned at open and stays burned. Supply does not change.
   */
  function refundPosition(state, positionId, nowIso, reason) {
    var position = null;
    for (var i = 0; i < state.positions.length; i++) {
      if (state.positions[i].id === positionId && state.positions[i].status === "open") {
        position = state.positions[i];
        break;
      }
    }
    if (!position) return { ok: false, error: "持仓不存在" };
    state.escrow_cents -= position.premium_cents;
    state.client_cents += position.premium_cents;
    position.status = "refunded";
    position.refunded_at = nowIso;
    position.refund_reason = reason || "标的已下架";
    pushEvent(state, {
      ts: nowIso,
      kind: "refund",
      amount_cents: position.premium_cents,
      supply_cents: state.supply_cents,
      note: "退回权利金 · " + position.name + " · " + position.refund_reason,
    });
    return { ok: true, position: position, refund_cents: position.premium_cents };
  }

  function refundDelisted(state, underlyings, nowIso) {
    var live = {};
    (underlyings || []).forEach(function (u) { live[u.symbol] = true; });
    var results = [];
    state.positions
      .filter(function (p) { return p.status === "open" && !live[p.symbol]; })
      .forEach(function (p) {
        var r = refundPosition(state, p.id, nowIso, "标的已下架，只做个股");
        if (r.ok) results.push(r);
      });
    return results;
  }


  // ---- round 3: movers, break-even, trading hours ----

  function changePct(u) {
    if (!u || !(u.price > 0) || !(u.prev_close > 0)) return null;
    return (u.price - u.prev_close) / u.prev_close;
  }

  /** dir "up" = biggest gainers first, "down" = biggest losers first. */
  function topMovers(list, n, dir) {
    var rows = (list || []).filter(function (u) {
      var c = changePct(u);
      return c != null && (dir === "down" ? c < 0 : c > 0);
    });
    rows.sort(function (a, b) {
      return dir === "down" ? changePct(a) - changePct(b) : changePct(b) - changePct(a);
    });
    return rows.slice(0, n);
  }

  /**
   * Break-even including the 0.2% fee. totalCents / notionalCents is the
   * move the stock needs by expiry before the trade earns back what was paid.
   */
  function breakEven(side, strike, notionalCents, totalCents) {
    if (!(strike > 0) || !(notionalCents > 0)) return null;
    var pct = totalCents / notionalCents;
    var priceLevel = side === "call" ? strike * (1 + pct) : strike * (1 - pct);
    return { pct: pct, price: priceLevel };
  }

  /**
   * One place for every market's trading hours. Minutes are local wall-clock
   * minutes in that market's zone; `week` maps weekday (0 = Sunday) to sessions.
   * Holidays and half-days live in TKB_HOLIDAYS (site/data/holidays.json).
   *
   * US_24H: US equities move to 23/5 trading (Nasdaq, NYSE Arca, Cboe EDGX,
   * MEMX, 24X) from Sunday 2026-12-06 21:00 ET = 2026-12-07T02:00:00Z.
   * Sun 21:00 ET -> Fri 20:00 ET with a daily 20:00-21:00 ET pause.
   * To turn it off or move the date, change this one line.
   */
  var US_24H = { enabled: true, effective: "2026-12-07T02:00:00Z" };

  var WEEKDAYS = [1, 2, 3, 4, 5];
  function weekOf(days, parts) {
    var w = {};
    days.forEach(function (d) { w[d] = parts; });
    return w;
  }

  var MARKET_CONFIG = {
    CN: { zone: "Asia/Shanghai", utcOffset: 8, dst: null, gapLabel: "午间休市",
      week: weekOf(WEEKDAYS, [[570, 690], [780, 900]]), text: "9:30–11:30、13:00–15:00" },
    HK: { zone: "Asia/Hong_Kong", utcOffset: 8, dst: null, gapLabel: "午间休市",
      week: weekOf(WEEKDAYS, [[570, 720], [780, 960]]), text: "9:30–12:00、13:00–16:00" },
    US: { zone: "America/New_York", utcOffset: -5, dst: "US", gapLabel: "休市",
      week: weekOf(WEEKDAYS, [[570, 960]]) },
    // US 23/5 schedule, used from US_24H.effective.
    US_23x5: { zone: "America/New_York", utcOffset: -5, dst: "US", gapLabel: "暂停",
      week: { 0: [[1260, 1440]], 1: [[0, 1200], [1260, 1440]], 2: [[0, 1200], [1260, 1440]],
        3: [[0, 1200], [1260, 1440]], 4: [[0, 1200], [1260, 1440]], 5: [[0, 1200]], 6: [] },
      // ET phases inside the 23/5 window
      phases: [[0, 240, "夜盘"], [240, 570, "盘前"], [570, 960, "盘中"], [960, 1200, "盘后"], [1260, 1440, "夜盘"]] },
  };

  function nthSundayUtc(year, month, nth) {
    var d = new Date(Date.UTC(year, month, 1));
    var first = (7 - d.getUTCDay()) % 7 + 1;
    return first + (nth - 1) * 7;
  }

  /** US Eastern daylight time: 2nd Sunday of March 07:00 UTC to 1st Sunday of November 06:00 UTC. */
  function usDst(date) {
    var y = date.getUTCFullYear();
    var start = Date.UTC(y, 2, nthSundayUtc(y, 2, 2), 7);
    var end = Date.UTC(y, 10, nthSundayUtc(y, 10, 1), 6);
    var t = date.getTime();
    return t >= start && t < end;
  }

  function wallClock(date, offsetHours) {
    var d = new Date(date.getTime() + offsetHours * 3600000);
    return { day: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }

  function us24hActive(date) {
    return !!(US_24H.enabled && date.getTime() >= Date.parse(US_24H.effective));
  }

  function sessionConfig(marketId, date) {
    if (marketId === "US" && us24hActive(date)) return MARKET_CONFIG.US_23x5;
    return MARKET_CONFIG[marketId];
  }

  function pad2(n) { return String(n).padStart(2, "0"); }

  function ymdInOffset(date, offsetHours) {
    var d = new Date(date.getTime() + offsetHours * 3600000);
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }

  function addLocalDays(ymd, days) {
    var p = ymd.split("-");
    var t = Date.UTC(+p[0], +p[1] - 1, +p[2] + days);
    var d = new Date(t);
    return d.getUTCFullYear() + "-" + pad2(d.getUTCMonth() + 1) + "-" + pad2(d.getUTCDate());
  }

  function closeMinutes(entry) {
    if (!entry || !entry.close) return null;
    var p = String(entry.close).split(":");
    return +p[0] * 60 + +(p[1] || 0);
  }

  function holidayOn(marketId, ymd) {
    var book = (HOLIDAYS && HOLIDAYS[marketId]) || {};
    return book[ymd] || null;
  }

  function isFullHoliday(marketId, ymd) {
    var h = holidayOn(marketId, ymd);
    return !!(h && h.type === "closed");
  }

  function isTradingDay(marketId, ymd) {
    var parts = ymd.split("-");
    var dow = new Date(Date.UTC(+parts[0], +parts[1] - 1, +parts[2])).getUTCDay();
    if (dow === 0 || dow === 6) return false;
    return !isFullHoliday(marketId, ymd);
  }

  /**
   * Trading status for CN / HK / US at `date` (a Date; defaults to now).
   * Hours and next-open times are shown in Beijing time.
   */
  function sessionState(marketId, date, withNext) {
    var now = date || new Date();
    var cfg = sessionConfig(marketId, now);
    if (!cfg) return null;
    var dst = cfg.dst === "US" ? usDst(now) : false;
    var offset = cfg.utcOffset + (dst ? 1 : 0);
    var hoursText = cfg.text;
    var is24 = cfg === MARKET_CONFIG.US_23x5;
    if (marketId === "US") {
      if (is24) {
        hoursText = dst
          ? "周一09:00–周六08:00，每天08:00–09:00暂停（夏令时）"
          : "周一10:00–周六09:00，每天09:00–10:00暂停（冬令时）";
      } else {
        hoursText = dst ? "21:30–次日04:00（夏令时）" : "22:30–次日05:00（冬令时）";
      }
    }
    var wc = wallClock(now, offset);
    var ymd = ymdInOffset(now, offset);
    var tomorrow = addLocalDays(ymd, 1);
    var todayH = holidayOn(marketId, ymd);
    var nextH = holidayOn(marketId, tomorrow);
    var parts = (cfg.week[wc.day] || []).map(function (p) { return p.slice(); });
    var m = wc.minutes;
    var holiday = todayH && todayH.type === "closed" ? todayH : null;
    // 23/5: the 21:00-24:00 night session belongs to the next calendar day.
    if (is24) {
      var nightOk = isTradingDay(marketId, tomorrow);
      if (todayH && todayH.type === "closed") {
        parts = nightOk ? [[1260, 1440]] : [];
        holiday = m < 1260 ? todayH : null;
      } else {
        if (todayH && todayH.type === "half") {
          var midClose = closeMinutes(todayH);
          var lateEnd = Math.min(1020, midClose === 780 ? 1020 : midClose); // early close 13:00 ET, late session to 17:00
          parts = [];
          if (m < 1200 || nightOk) {
            if (lateEnd > 0) parts.push([0, lateEnd]);
            if (nightOk) parts.push([1260, 1440]);
          }
        }
        if (!nightOk) {
          parts = parts.filter(function (p) { return p[0] < 1260; }).map(function (p) {
            return [p[0], Math.min(p[1], 1260)];
          }).filter(function (p) { return p[1] > p[0]; });
        }
      }
    } else if (todayH && todayH.type === "closed") {
      parts = [];
    } else if (todayH && todayH.type === "half") {
      var cut = closeMinutes(todayH);
      parts = parts.map(function (p) { return [p[0], Math.min(p[1], cut)]; }).filter(function (p) { return p[1] > p[0]; });
    }

    var status;
    var label;
    var phase = null;
    if (!parts.length) {
      status = (todayH && todayH.type === "closed" && (m < 1260 || !is24)) ? "holiday" : "weekend";
      if (is24 && todayH && todayH.type === "closed" && m < 1260) status = "holiday";
    } else if (m < parts[0][0]) {
      status = "pre";
    } else if (m >= parts[parts.length - 1][1]) {
      status = "closed";
    } else {
      status = "lunch";
      for (var i = 0; i < parts.length; i++) {
        if (m >= parts[i][0] && m < parts[i][1]) status = "open";
      }
    }
    if (todayH && todayH.type === "closed" && !(is24 && m >= 1260 && isTradingDay(marketId, tomorrow))) {
      status = "holiday";
      holiday = todayH;
    }
    if (is24) {
      if (status === "open") {
        var phases = cfg.phases;
        if (todayH && todayH.type === "half") {
          var hc = closeMinutes(todayH);
          phases = [[0, 240, "夜盘"], [240, 570, "盘前"], [570, hc, "盘中"], [hc, 1020, "盘后"], [1260, 1440, "夜盘"]];
        }
        phases.forEach(function (ph) { if (m >= ph[0] && m < ph[1]) phase = ph[2]; });
        label = phase;
      } else if (status === "holiday") {
        label = "休市 · " + todayH.name;
      } else if (status === "lunch" || (status === "closed" && wc.day >= 1 && wc.day <= 4 && !(todayH && todayH.type === "half" && m >= closeMinutes(todayH)))) {
        status = status === "holiday" ? status : "lunch";
        if (status !== "holiday") label = "暂停";
      } else if (todayH && todayH.type === "half" && m >= closeMinutes(todayH) && m < 1260) {
        status = "closed";
        label = "半日收盘 · " + todayH.name;
      } else {
        label = "休市";
      }
    } else {
      var labels = { open: "交易中", lunch: cfg.gapLabel, pre: "未开盘", closed: "已收盘", weekend: "周末休市", holiday: "休市" };
      label = labels[status];
      if (status === "holiday") label = "休市 · " + todayH.name;
      else if (todayH && todayH.type === "half" && status === "closed") label = "半日收盘 · " + todayH.name;
    }
    var result = { market: marketId, status: status, open: status === "open", label: label, phase: phase,
      hours: hoursText, dst: dst, twentyThree: is24, holiday: holiday || (todayH && todayH.type === "half" ? todayH : null) || null };
    if (withNext !== false && !result.open) {
      var nxt = nextOpenTime(marketId, now);
      if (nxt) {
        result.nextOpen = nxt.toISOString();
        result.nextOpenLabel = "下一次开盘 " + formatBjFromDate(nxt) + " 北京时间";
      }
    }
    return result;
  }

  function formatBjFromDate(date) {
    var bj = new Date(date.getTime() + 8 * 3600000);
    return pad2(bj.getUTCMonth() + 1) + "-" + pad2(bj.getUTCDate()) + " " + pad2(bj.getUTCHours()) + ":" + pad2(bj.getUTCMinutes());
  }

  function nextOpenTime(marketId, date) {
    var t = new Date((date || new Date()).getTime());
    t.setUTCSeconds(0, 0);
    t = new Date(t.getTime() + 60000);
    for (var n = 0; n < 60 * 24 * 16; n++) {
      var s = sessionState(marketId, t, false);
      if (s && s.open) return t;
      t = new Date(t.getTime() + 60000);
    }
    return null;
  }

  function marketSession(marketId, date) {
    return sessionState(marketId, date, true);
  }

  function upgradeDemoState(state) {
    if (!state) return state;
    // Convert PR #7 treasury settlement events back to mint / burn.
    (state.events || []).forEach(function (ev) {
      if (!ev) return;
      var amt = Number(ev.amount_cents || 0);
      if (ev.kind === "transfer" && ev.flow === "from_treasury") {
        ev.kind = "mint";
        ev.flow = "";
        state.system_cents += amt;
        state.minted_cents = (state.minted_cents || 0) + amt;
        state.supply_cents += amt;
        if (ev.note) ev.note = String(ev.note).replace("库存兑付", "增发赔付");
      } else if (ev.kind === "transfer" && ev.flow === "to_treasury") {
        ev.kind = "burn";
        ev.flow = "";
        state.system_cents -= amt;
        state.burned_cents = (state.burned_cents || 0) + amt;
        state.supply_cents -= amt;
        if (ev.note) ev.note = String(ev.note).replace("退回库存", "销毁");
      }
    });
    var newIssued = coinsToCents(INITIAL_SUPPLY_COINS);
    var implied = state.supply_cents + (state.burned_cents || 0) - (state.minted_cents || 0);
    // Prior demo saves used 1 亿 (original) or 100 亿 (PR #7). Restate to 10 亿.
    if (implied === newIssued) return state;
    if (implied === coinsToCents(100000000) || implied === coinsToCents(10000000000)) {
      var delta = newIssued - implied;
      state.supply_cents += delta;
      state.system_cents += delta;
    }
    return state;
  }

  function createState() {
    var supply = coinsToCents(INITIAL_SUPPLY_COINS);
    var client = coinsToCents(INITIAL_CLIENT_COINS);
    return {
      supply_cents: supply,
      client_cents: client,
      system_cents: supply - client,
      escrow_cents: 0,
      minted_cents: 0,
      burned_cents: 0,
      positions: [],
      events: [],
      next_id: 1,
      event_seq: 1,
    };
  }

  function identityHolds(state) {
    var issued = coinsToCents(INITIAL_SUPPLY_COINS);
    return state.client_cents + state.system_cents + state.escrow_cents === state.supply_cents
      && state.supply_cents === issued + (state.minted_cents || 0) - (state.burned_cents || 0)
      && state.system_cents >= 0;
  }

  function nav(state) {
    return RESERVE_USDT / (state.supply_cents / 100);
  }

  function pushEvent(state, event) {
    event.seq = state.event_seq++;
    state.events.unshift(event);
    if (state.events.length > 200) state.events.length = 200;
  }

  function openPosition(state, spec, nowIso, tradeDate) {
    if (spec.side !== "call" && spec.side !== "put") {
      return { ok: false, error: "方向只支持看涨或看跌" };
    }
    if (spec.tenor !== 15 && spec.tenor !== 30) {
      return { ok: false, error: "期限只支持 15 天或 30 天" };
    }
    if (!(spec.strike > 0)) return { ok: false, error: "现价无效" };
    if (!(spec.notional_cents >= MIN_NOTIONAL_CENTS)) {
      return { ok: false, error: "名义本金至少 100 枚" };
    }
    var q = quoteCents(spec.sigma, spec.tenor, spec.notional_cents);
    if (!Number.isFinite(q.rate) || q.premiumCents < 0) {
      return { ok: false, error: "无法定价" };
    }
    if (q.totalCents > state.client_cents) {
      return { ok: false, error: "余额不足" };
    }

    state.client_cents -= q.totalCents;
    state.escrow_cents += q.premiumCents;
    state.supply_cents -= q.feeCents;
    state.burned_cents += q.feeCents;

    var label = spec.name + " " + (spec.side === "call" ? "看涨" : "看跌") + " " + spec.tenor + "天";
    var position = {
      id: state.next_id++,
      symbol: spec.symbol,
      name: spec.name,
      side: spec.side,
      tenor: spec.tenor,
      notional_cents: spec.notional_cents,
      strike: spec.strike,
      sigma: spec.sigma,
      sigma_source: spec.sigma_source,
      premium_rate: q.rate,
      premium_cents: q.premiumCents,
      fee_cents: q.feeCents,
      opened_on: tradeDate,
      opened_at: nowIso,
      expiry_date: addDays(tradeDate, spec.tenor),
      status: "open",
    };
    state.positions.unshift(position);
    pushEvent(state, {
      ts: nowIso,
      kind: "burn",
      amount_cents: q.feeCents,
      supply_cents: state.supply_cents,
      note: "销毁手续费 · " + label,
    });
    pushEvent(state, {
      ts: nowIso,
      kind: "hold",
      amount_cents: q.premiumCents,
      supply_cents: state.supply_cents,
      note: "权利金托管至结算 · " + label,
    });
    return { ok: true, position: position, quote: q };
  }

  function settlePosition(state, positionId, settlePrice, settleDate, nowIso, isTest, howLabel) {
    var position = null;
    for (var i = 0; i < state.positions.length; i++) {
      if (state.positions[i].id === positionId && state.positions[i].status === "open") {
        position = state.positions[i];
        break;
      }
    }
    if (!position) return { ok: false, error: "持仓不存在" };
    if (!(settlePrice > 0)) return { ok: false, error: "结算价无效" };

    var payoff = payoffCents(position.side, position.strike, settlePrice, position.notional_cents);
    var pnl = payoff - position.premium_cents;
    state.escrow_cents -= position.premium_cents;
    state.client_cents += payoff;

    var minted = 0;
    var burned = 0;
    if (pnl > 0) {
      minted = pnl;
      state.minted_cents += pnl;
      state.supply_cents += pnl;
    } else if (pnl < 0) {
      burned = -pnl;
      state.burned_cents += -pnl;
      state.supply_cents -= -pnl;
    }

    position.status = "settled";
    position.close_type = isTest ? "test" : "expiry";
    position.settle_price = settlePrice;
    position.settle_date = settleDate;
    position.payoff_cents = payoff;
    position.pnl_cents = pnl;
    position.test_settle = !!isTest;
    position.settled_at = nowIso;

    var label = position.name + " " + (position.side === "call" ? "看涨" : "看跌") + " " + position.tenor + "天";
    var how = howLabel || (isTest ? "测试结算（按当前价）" : "到期结算");
    if (minted > 0) {
      pushEvent(state, {
        ts: nowIso,
        kind: "mint",
        amount_cents: minted,
        supply_cents: state.supply_cents,
        note: "增发赔付 · " + how + " · " + label + " 净盈利",
      });
    } else if (burned > 0) {
      pushEvent(state, {
        ts: nowIso,
        kind: "burn",
        amount_cents: burned,
        supply_cents: state.supply_cents,
        note: "销毁 · " + how + " · " + label + " 净亏损",
      });
    } else {
      pushEvent(state, {
        ts: nowIso,
        kind: "flat",
        amount_cents: 0,
        supply_cents: state.supply_cents,
        note: "结算持平 · " + how + " · " + label,
      });
    }
    return {
      ok: true,
      position: position,
      payoff_cents: payoff,
      pnl_cents: pnl,
      minted_cents: minted,
      burned_cents: burned,
    };
  }

  /** Early-close numbers: model value (no 8% markup), fee 0.2% of notional capped at value. */
  function closeQuote(position, spot, sigma, today) {
    var days = daysBetween(today, position.expiry_date);
    if (days < 0) return { ok: false, error: "已过到期日，等按收盘价结算" };
    if (!(spot > 0)) return { ok: false, error: "取不到现价，暂不能平仓" };
    var sg = sigma > 0 ? sigma : position.sigma;
    var value = markCents(position, spot, sg, today);
    var fee = Math.max(Math.min(Math.round(FEE_RATE * position.notional_cents), Math.max(value, 0)), 0);
    var receive = value - fee;
    var pnl = receive - position.premium_cents;
    return {
      ok: true,
      days_left: days,
      sigma: sg,
      value_cents: value,
      fee_cents: fee,
      receive_cents: receive,
      pnl_cents: pnl,
      pnl_pct: position.premium_cents > 0 ? pnl / position.premium_cents * 100 : 0,
    };
  }

  /** Demo 提前平仓: escrow out, receive in, fee burned, mint excess / burn shortfall vs premium. */
  function closePosition(state, positionId, spot, sigma, today, nowIso, priceNote) {
    var position = null;
    for (var i = 0; i < state.positions.length; i++) {
      if (state.positions[i].id === positionId) { position = state.positions[i]; break; }
    }
    if (!position) return { ok: false, error: "持仓不存在" };
    if (position.status !== "open") {
      if (position.close_type === "early") {
        return { ok: true, already: true, position: position, receive_cents: position.close_value_cents - position.close_fee_cents, pnl_cents: position.pnl_cents };
      }
      return { ok: false, error: "这笔持仓已经结束" };
    }
    var q = closeQuote(position, spot, sigma, today);
    if (!q.ok) return q;
    var label = position.name + " " + (position.side === "call" ? "看涨" : "看跌") + " " + position.tenor + "天";
    var delta = q.value_cents - position.premium_cents;
    state.escrow_cents -= position.premium_cents;
    state.client_cents += q.receive_cents;
    if (q.fee_cents > 0) {
      state.burned_cents += q.fee_cents;
      state.supply_cents -= q.fee_cents;
      pushEvent(state, { ts: nowIso, kind: "burn", amount_cents: q.fee_cents, supply_cents: state.supply_cents, note: "提前平仓手续费销毁 · " + label });
    }
    if (delta > 0) {
      state.minted_cents += delta;
      state.supply_cents += delta;
      pushEvent(state, { ts: nowIso, kind: "mint", amount_cents: delta, supply_cents: state.supply_cents, note: "增发赔付 · 提前平仓 · " + label + " 价值高于权利金" });
    } else if (delta < 0) {
      state.burned_cents += -delta;
      state.supply_cents -= -delta;
      pushEvent(state, { ts: nowIso, kind: "burn", amount_cents: -delta, supply_cents: state.supply_cents, note: "销毁 · 提前平仓 · " + label + " 价值低于权利金" });
    } else {
      pushEvent(state, { ts: nowIso, kind: "flat", amount_cents: 0, supply_cents: state.supply_cents, note: "提前平仓持平 · " + label });
    }
    position.status = "settled";
    position.close_type = "early";
    position.settle_price = spot;
    position.settle_date = today;
    position.payoff_cents = q.value_cents;
    position.close_value_cents = q.value_cents;
    position.close_fee_cents = q.fee_cents;
    position.close_sigma = q.sigma;
    position.pnl_cents = q.pnl_cents;
    position.settled_at = nowIso;
    if (priceNote) position.close_price_note = priceNote;
    return {
      ok: true,
      already: false,
      position: position,
      value_cents: q.value_cents,
      fee_cents: q.fee_cents,
      receive_cents: q.receive_cents,
      pnl_cents: q.pnl_cents,
      minted_cents: Math.max(delta, 0),
      burned_cents: Math.max(-delta, 0) + q.fee_cents,
    };
  }

  function findSettlementBar(history, expiryDate) {
    if (!history || !history.length) return null;
    var bars = history.filter(function (bar) {
      return bar && bar.date >= expiryDate && bar.close > 0;
    });
    bars.sort(function (a, b) {
      if (a.date < b.date) return -1;
      if (a.date > b.date) return 1;
      return 0;
    });
    return bars.length ? bars[0] : null;
  }

  function autoSettle(state, underlyings, nowIso) {
    var results = [];
    var open = state.positions.filter(function (p) { return p.status === "open"; });
    open.forEach(function (position) {
      var underlying = null;
      for (var i = 0; i < underlyings.length; i++) {
        if (underlyings[i].symbol === position.symbol) {
          underlying = underlyings[i];
          break;
        }
      }
      if (!underlying) return;
      var bar = findSettlementBar(underlying.history, position.expiry_date);
      if (!bar) return;
      var result = settlePosition(state, position.id, bar.close, bar.date, nowIso, false);
      if (result.ok) results.push(result);
    });
    return results;
  }

  return {
    FEE_RATE: FEE_RATE,
    PREMIUM_COEFF: PREMIUM_COEFF,
    MARGIN: MARGIN,
    RESERVE_USDT: RESERVE_USDT,
    INITIAL_SUPPLY_COINS: INITIAL_SUPPLY_COINS,
    INITIAL_CLIENT_COINS: INITIAL_CLIENT_COINS,
    TENORS: TENORS,
    MIN_NOTIONAL_CENTS: MIN_NOTIONAL_CENTS,
    premiumRate: premiumRate,
    coinsToCents: coinsToCents,
    quoteCents: quoteCents,
    payoffCents: payoffCents,
    normCdf: normCdf,
    bsPrice: bsPrice,
    addDays: addDays,
    daysBetween: daysBetween,
    markCents: markCents,
    createState: createState,
    identityHolds: identityHolds,
    nav: nav,
    upgradeDemoState: upgradeDemoState,
    openPosition: openPosition,
    settlePosition: settlePosition,
    closeQuote: closeQuote,
    closePosition: closePosition,
    findSettlementBar: findSettlementBar,
    autoSettle: autoSettle,
    priceCoins: priceCoins,
    formatPriceCoins: formatPriceCoins,
    sharesFor: sharesFor,
    MARKET_LABELS: MARKET_LABELS,
    normalizeQuery: normalizeQuery,
    searchKeys: searchKeys,
    matchesQuery: matchesQuery,
    filterUnderlyings: filterUnderlyings,
    refundPosition: refundPosition,
    refundDelisted: refundDelisted,
    changePct: changePct,
    topMovers: topMovers,
    breakEven: breakEven,
    usDst: usDst,
    US_24H: US_24H,
    MARKET_CONFIG: MARKET_CONFIG,
    us24hActive: us24hActive,
    holidayOn: holidayOn,
    nextOpenTime: nextOpenTime,
    isTradingDay: isTradingDay,
    marketSession: marketSession,
  };
});
