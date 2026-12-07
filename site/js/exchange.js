/* USDT <-> 太空币 (TK) exchange math. Same formulas as the SQL functions
   app.tk_quote_calc / app.tk_premium / app.tk_avg_premium / app.tk_decay
   (supabase/migrations/20261207160000_usdt_exchange.sql).

   Base price = USDT reserve / TK outstanding (TK held outside the system treasury).
   Trade price = base x (1 + premium); premium = 0.20 x tanh(X / 100,000 USDT),
   X = recent net buying in USDT, halving every 2 hours. A trade pays the
   average premium along its own path, so a large order slips. Fee 0.2 %.
   Issuance spread (T-11): buys pay base x (1 + issue_spread) x (1 + max(avg premium, 0));
   issue_spread comes from app.settings 'tk_issue_spread' (default 1 %). Sells are unchanged.
   Units: USDT in micros (1e-6), TK in cents (1/100 coin).
*/
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.TKB_EX = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  var P = {
    START_PRICE: 0.01,
    FEE_RATE: 0.002,
    CAP: 0.2,
    DEPTH_USDT: 100000,
    HALF_LIFE_SEC: 7200,
    QUOTE_TOLERANCE: 0.01,
    GRANT_USDT: 10000,
    GRANT_MICROS: 10000 * 1000000,
    MIN_BUY_MICROS: 1000000,
    MIN_SELL_CENTS: 10000,
    ISSUE_SPREAD: 0.01,
  };

  function basePrice(reserveMicros, outstandingCents) {
    if (!(outstandingCents > 0)) return P.START_PRICE;
    return reserveMicros / (outstandingCents * 10000.0);
  }

  function lncosh(x) {
    var a = Math.abs(x);
    return a + Math.log(1.0 + Math.exp(-2.0 * a)) - Math.log(2.0);
  }

  function premium(pressure) {
    return 0.20 * Math.tanh(pressure / 100000.0);
  }

  function avgPremium(x0, d) {
    if (Math.abs(d) < 1e-9) return premium(x0);
    return 0.20 * 100000.0 * (lncosh((x0 + d) / 100000.0) - lncosh(x0 / 100000.0)) / d;
  }

  function decay(pressure, sinceMs, nowMs) {
    var sec = Math.max((nowMs - sinceMs) / 1000, 0);
    return pressure * Math.pow(2.0, -sec / 7200.0);
  }

  /** side "buy": amount = USDT micros paid (fee included). side "sell": amount = TK cents. */
  function quote(side, amount, reserveMicros, outstandingCents, pressure, issueSpread) {
    var base = basePrice(reserveMicros, outstandingCents);
    var s = Math.min(Math.max(Number(issueSpread) || 0, 0), 0.2);
    var spot = base * (1.0 + premium(pressure));
    var buySpot = base * (1.0 + s) * (1.0 + Math.max(premium(pressure), 0.0));
    var mult = 1.0, floored = false, ref = spot;
    var amt = Math.floor(Number(amount));
    if (!(amt > 0)) return { ok: false, error: "兑换数量无效" };
    var fee, net, gross, out, tk, d, avg, price, resAfter, outAfter;
    if (side === "buy") {
      fee = Math.ceil(amt * 0.002);
      net = amt - fee;
      d = net / 1000000.0;
      avg = avgPremium(pressure, d);
      floored = avg < 0;
      mult = (1.0 + s) * (1.0 + Math.max(avg, 0.0));
      price = base * mult;
      tk = Math.floor(net / (price * 10000.0));
      ref = buySpot;
      gross = amt;
      out = amt;
      resAfter = reserveMicros + amt;
      outAfter = outstandingCents + tk;
    } else if (side === "sell") {
      tk = amt;
      d = -(amt * base / 100.0);
      avg = avgPremium(pressure, d);
      mult = 1.0 + avg;
      price = base * mult;
      gross = Math.floor(amt * price * 10000.0);
      fee = Math.ceil(gross * 0.002);
      out = gross - fee;
      resAfter = reserveMicros - out;
      outAfter = outstandingCents - amt;
    } else {
      return { ok: false, error: "方向只支持 buy / sell" };
    }
    var baseAfter = basePrice(resAfter, outAfter);
    return {
      ok: true,
      side: side,
      usdt_micros: out,
      gross_micros: gross,
      fee_micros: fee,
      tk_cents: tk,
      base_price: base,
      avg_price: price,
      avg_premium: avg,
      price_mult: mult,
      issue_spread: side === "buy" ? s : 0,
      issue_price: base * (1.0 + s),
      floored: floored,
      spread_micros: side === "buy" ? Math.max(net - Math.floor(tk * base * 10000.0), 0) : 0,
      spot_before: spot,
      buy_spot_before: buySpot,
      pressure_before: pressure,
      pressure_after: pressure + d,
      reserve_after: resAfter,
      outstanding_after: outAfter,
      base_after: baseAfter,
      spot_after: baseAfter * (1.0 + premium(pressure + d)),
      slippage: ref > 0 ? price / ref - 1.0 : 0,
    };
  }

  /** Quote against a market snapshot from app.tk_market / tk_state (pressure decayed to now). */
  function quoteFromMarket(m, side, amount, nowMs) {
    if (!m) return { ok: false, error: "币价还没加载" };
    var asOf = m.as_of ? Date.parse(m.as_of) : nowMs;
    var x = decay(Number(m.pressure_usdt || 0), asOf, nowMs == null ? Date.now() : nowMs);
    return quote(side, amount, Number(m.reserve_micros || 0), Number(m.outstanding_cents || 0), x, issueSpreadOf(m));
  }

  function issueSpreadOf(m) {
    if (m && m.issue_spread != null) return Number(m.issue_spread) || 0;
    if (m && m.params && m.params.issue_spread != null) return Number(m.params.issue_spread) || 0;
    return 0;
  }

  function spotFromMarket(m, nowMs) {
    if (!m) return null;
    var asOf = m.as_of ? Date.parse(m.as_of) : nowMs;
    var x = decay(Number(m.pressure_usdt || 0), asOf, nowMs == null ? Date.now() : nowMs);
    var base = basePrice(Number(m.reserve_micros || 0), Number(m.outstanding_cents || 0));
    var s = issueSpreadOf(m);
    return { base: base, premium: premium(x), price: base * (1 + premium(x)), pressure: x,
             issue_spread: s, issue_price: base * (1 + s), buy_price: base * (1 + s) * (1 + Math.max(premium(x), 0)) };
  }

  /** Trial (local, not on the ledger): apply a quote to a demo wallet. */
  function applyTrial(state, q, nowIso) {
    if (!q || !q.ok) return { ok: false, error: (q && q.error) || "报价无效" };
    state.usdt_micros = Number(state.usdt_micros || 0);
    if (q.side === "buy") {
      if (state.usdt_micros < q.gross_micros) return { ok: false, error: "USDT 余额不足" };
      if (state.system_cents < q.tk_cents) return { ok: false, error: "试用库存不足" };
      state.usdt_micros -= q.gross_micros;
      state.system_cents -= q.tk_cents;
      state.client_cents += q.tk_cents;
    } else {
      if (state.client_cents < q.tk_cents) return { ok: false, error: "可用太空币不足" };
      state.client_cents -= q.tk_cents;
      state.system_cents += q.tk_cents;
      state.usdt_micros += q.usdt_micros;
    }
    state.exchanges = state.exchanges || [];
    state.exchanges.unshift({ side: q.side, usdt_micros: q.usdt_micros, tk_cents: q.tk_cents, avg_price: q.avg_price, fee_micros: q.fee_micros, created_at: nowIso });
    if (state.exchanges.length > 50) state.exchanges.length = 50;
    return { ok: true };
  }

  function formatUsdt(micros, digits) {
    var n = Number(micros) / 1000000;
    var d = digits == null ? 2 : digits;
    return n.toLocaleString("zh-CN", { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function formatPrice(p) {
    if (!(p > 0)) return "—";
    return p.toLocaleString("zh-CN", { minimumFractionDigits: 6, maximumFractionDigits: 6 });
  }

  return {
    P: P,
    basePrice: basePrice,
    premium: premium,
    avgPremium: avgPremium,
    decay: decay,
    quote: quote,
    quoteFromMarket: quoteFromMarket,
    spotFromMarket: spotFromMarket,
    issueSpreadOf: issueSpreadOf,
    applyTrial: applyTrial,
    formatUsdt: formatUsdt,
    formatPrice: formatPrice,
  };
});
