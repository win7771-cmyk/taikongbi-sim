/**
 * Locks the browser pricing engine to the decided model.
 * Run: node tests/test_pricing.cjs
 */
const assert = require("assert");
const T = require("../site/js/pricing.js");

function approx(actual, expected, places) {
  const tol = 10 ** -(places || 8);
  assert.ok(
    Math.abs(actual - expected) <= tol,
    actual + " != " + expected + " (tol " + tol + ")"
  );
}

const sigma = 0.24;
const rate15 = T.premiumRate(sigma, 15);
const expected15 = 0.4 * sigma * Math.sqrt(15 / 365) * 1.08;
assert.strictEqual(rate15, expected15);
assert.strictEqual(Math.round(rate15 * 10000) / 100, 2.1);
assert.ok(rate15 > 0.0205 && rate15 < 0.0215, "15-day 24% vol should be about 2.1%");

const rate30 = T.premiumRate(sigma, 30);
assert.strictEqual(rate30, 0.4 * sigma * Math.sqrt(30 / 365) * 1.08);
approx(rate30 / rate15, Math.sqrt(2), 10);

const notional = T.coinsToCents(10000);
const quote = T.quoteCents(sigma, 15, notional);
assert.strictEqual(quote.feeCents, 2000);
assert.strictEqual(quote.premiumCents, Math.round(expected15 * notional));
assert.strictEqual(quote.premiumCents, 21018);
assert.strictEqual(quote.totalCents, 23018);

assert.strictEqual(T.payoffCents("call", 100, 110, notional), T.coinsToCents(1000));
assert.strictEqual(T.payoffCents("call", 100, 90, notional), 0);
assert.strictEqual(T.payoffCents("put", 100, 90, notional), T.coinsToCents(1000));
assert.strictEqual(T.payoffCents("put", 100, 110, notional), 0);

assert.strictEqual(T.FEE_RATE, 0.002);
assert.strictEqual(T.MARGIN, 1.08);
assert.strictEqual(T.PREMIUM_COEFF, 0.4);
assert.strictEqual(T.RESERVE_USDT, 1000000);
assert.strictEqual(T.INITIAL_SUPPLY_COINS, 100000000);
assert.strictEqual(T.INITIAL_CLIENT_COINS, 1000000);

const state = T.createState();
assert.strictEqual(state.supply_cents, T.coinsToCents(100000000));
assert.strictEqual(state.client_cents, T.coinsToCents(1000000));
assert.strictEqual(state.system_cents, T.coinsToCents(99000000));
assert.ok(T.identityHolds(state));
approx(T.nav(state), 0.01, 12);

const opened = T.openPosition(state, {
  symbol: "AAPL",
  name: "苹果",
  currency: "USD",
  side: "call",
  tenor: 15,
  notional_cents: notional,
  strike: 100,
  sigma: sigma,
  sigma_source: "iv",
}, "2026-12-04T01:00:00Z", "2026-12-04");
assert.strictEqual(opened.ok, true);
assert.strictEqual(opened.position.expiry_date, "2026-12-19");
assert.strictEqual(state.burned_cents, 2000);
assert.strictEqual(state.escrow_cents, 21018);
assert.strictEqual(state.client_cents, T.coinsToCents(1000000) - 23018);
assert.ok(T.identityHolds(state));
assert.strictEqual(state.events[0].kind, "hold");
assert.strictEqual(state.events[1].kind, "burn");

const won = T.settlePosition(state, opened.position.id, 110, "2026-12-19", "2026-12-19T21:00:00Z", false);
assert.strictEqual(won.ok, true);
assert.strictEqual(won.payoff_cents, 100000);
assert.strictEqual(won.pnl_cents, 100000 - 21018);
assert.strictEqual(won.minted_cents, 78982);
assert.strictEqual(state.minted_cents, 78982);
assert.strictEqual(state.burned_cents, 2000);
assert.strictEqual(state.escrow_cents, 0);
assert.ok(T.identityHolds(state));
assert.strictEqual(state.supply_cents, T.coinsToCents(100000000) - 2000 + 78982);
assert.strictEqual(state.events[0].kind, "mint");

const lossState = T.createState();
const put = T.openPosition(lossState, {
  symbol: "AAPL",
  name: "苹果",
  side: "put",
  tenor: 30,
  notional_cents: notional,
  strike: 100,
  sigma: sigma,
  sigma_source: "rv",
}, "2026-12-04T01:00:00Z", "2026-12-04");
assert.strictEqual(put.position.expiry_date, "2027-01-03");
const lost = T.settlePosition(lossState, put.position.id, 110, "2027-01-03", "2027-01-03T00:00:00Z", true);
assert.strictEqual(lost.payoff_cents, 0);
assert.strictEqual(lost.burned_cents, put.quote.premiumCents);
assert.strictEqual(lost.position.test_settle, true);
assert.ok(T.identityHolds(lossState));
assert.strictEqual(
  lossState.supply_cents,
  T.coinsToCents(100000000) - put.quote.feeCents - put.quote.premiumCents
);
assert.ok(T.nav(lossState) > 0.01);

const flat = T.createState();
const flatOpen = T.openPosition(flat, {
  symbol: "TSLA",
  name: "特斯拉",
  side: "call",
  tenor: 15,
  notional_cents: notional,
  strike: 100,
  sigma: sigma,
  sigma_source: "iv",
}, "2026-12-04T00:00:00Z", "2026-12-04");
const strikeBack = flatOpen.position.strike;
const settleAt = strikeBack * (1 + flatOpen.quote.premiumCents / notional);
const even = T.settlePosition(flat, flatOpen.position.id, settleAt, "2026-12-19", "2026-12-19T00:00:00Z", false);
assert.strictEqual(even.pnl_cents, 0);
assert.strictEqual(flat.minted_cents, 0);
assert.strictEqual(flat.burned_cents, flatOpen.quote.feeCents);
assert.ok(T.identityHolds(flat));

assert.strictEqual(T.openPosition(T.createState(), {
  symbol: "AAPL", name: "苹果", side: "call", tenor: 15,
  notional_cents: 100, strike: 100, sigma: 0.2, sigma_source: "rv",
}, "2026-12-04T00:00:00Z", "2026-12-04").ok, false);

const broke = T.createState();
const tooBig = T.openPosition(broke, {
  symbol: "AAPL", name: "苹果", side: "call", tenor: 15,
  notional_cents: T.coinsToCents(100000000), strike: 100, sigma: 0.2, sigma_source: "iv",
}, "2026-12-04T00:00:00Z", "2026-12-04");
assert.strictEqual(tooBig.ok, false);
assert.strictEqual(broke.client_cents, T.coinsToCents(1000000));

const auto = T.createState();
const pos = T.openPosition(auto, {
  symbol: "NVDA", name: "英伟达", side: "call", tenor: 15,
  notional_cents: notional, strike: 100, sigma: 0.3, sigma_source: "iv",
}, "2026-01-01T00:00:00Z", "2026-01-01");
assert.strictEqual(pos.position.expiry_date, "2026-01-16");
const early = T.autoSettle(auto, [{
  symbol: "NVDA",
  history: [{ date: "2026-01-15", close: 150 }],
}], "2026-01-15T00:00:00Z");
assert.strictEqual(early.length, 0);
assert.strictEqual(auto.positions[0].status, "open");
const later = T.autoSettle(auto, [{
  symbol: "NVDA",
  history: [
    { date: "2026-01-15", close: 150 },
    { date: "2026-01-17", close: 110 },
    { date: "2026-01-20", close: 80 },
  ],
}], "2026-01-18T00:00:00Z");
assert.strictEqual(later.length, 1);
assert.strictEqual(later[0].position.settle_price, 110);
assert.strictEqual(later[0].position.settle_date, "2026-01-17");
assert.strictEqual(later[0].position.test_settle, false);
assert.ok(T.identityHolds(auto));
const again = T.autoSettle(auto, [{
  symbol: "NVDA",
  history: [{ date: "2026-01-20", close: 80 }],
}], "2026-01-21T00:00:00Z");
assert.strictEqual(again.length, 0);

approx(T.normCdf(0), 0.5, 6);
const spot = 100;
const years = 15 / 365;
const call = T.bsPrice("call", spot, spot, years, sigma, 0);
const putPrice = T.bsPrice("put", spot, spot, years, sigma, 0);
approx(call, putPrice, 8);
const rough = 0.4 * sigma * Math.sqrt(years) * spot;
approx(call / rough, 1, 2);
assert.ok(Math.abs(call - rough) / rough < 0.02);

const markState = T.createState();
const marked = T.openPosition(markState, {
  symbol: "AAPL", name: "苹果", side: "call", tenor: 15,
  notional_cents: notional, strike: 100, sigma: sigma, sigma_source: "iv",
}, "2026-12-04T00:00:00Z", "2026-12-04");
const mtm = T.markCents(marked.position, 100, sigma, "2026-12-04");
approx(mtm / notional, call / spot, 6);
const intrinsic = T.markCents(marked.position, 110, sigma, "2026-12-19");
assert.strictEqual(intrinsic, T.coinsToCents(1000));

console.log("pricing ok");
console.log("AAPL-style σ=24% 15-day premium = " + (rate15 * 100).toFixed(4) + "%");
console.log("per 10,000 coins: premium " + (quote.premiumCents / 100).toFixed(2) + " fee " + (quote.feeCents / 100).toFixed(2));
