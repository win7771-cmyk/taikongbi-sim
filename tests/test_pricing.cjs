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
assert.strictEqual(T.RESERVE_USDT, 10000000);
assert.strictEqual(T.INITIAL_SUPPLY_COINS, 1000000000);
assert.strictEqual(T.INITIAL_CLIENT_COINS, 1000000);

const state = T.createState();
assert.strictEqual(state.supply_cents, T.coinsToCents(1000000000));
assert.strictEqual(state.client_cents, T.coinsToCents(1000000));
assert.strictEqual(state.system_cents, T.coinsToCents(999000000));
assert.ok(T.identityHolds(state));
approx(T.nav(state), 0.01, 12);

const opened = T.openPosition(state, {
  symbol: "AAPL",
  name: "苹果",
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
assert.strictEqual(state.supply_cents, T.coinsToCents(1000000000) - 2000 + 78982);
assert.strictEqual(state.system_cents, T.coinsToCents(999000000));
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
  T.coinsToCents(1000000000) - put.quote.feeCents - put.quote.premiumCents
);
assert.strictEqual(
  lossState.system_cents,
  T.coinsToCents(999000000)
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


// ---- 1:1 太空币 prices, no FX ----
const fs = require("fs");
const path = require("path");
assert.strictEqual(T.priceCoins(1000), 1000, "茅台 1000 RMB = 1000 太空币");
assert.strictEqual(T.priceCoins(700), 700, "腾讯 700 HKD = 700 太空币");
assert.strictEqual(T.priceCoins(500), 500, "NVDA 500 USD = 500 太空币");
assert.strictEqual(T.formatPriceCoins(1507.27), "1,507.27");
assert.strictEqual(T.formatPriceCoins(9.12), "9.12");
assert.strictEqual(T.formatPriceCoins(85.33), "85.33");
assert.ok(!/[¥$]|HK\$/.test(T.formatPriceCoins(336)), "no currency symbol");
assert.strictEqual(T.formatPriceCoins(0), "—");
approx(T.sharesFor(T.coinsToCents(10000), 1000), 10, 12);
approx(T.sharesFor(T.coinsToCents(7000), 700), 10, 12);
// Same 太空币 notional and the same % move pay the same coins whatever the listing market.
const hkPay = T.payoffCents("call", 700, 770, T.coinsToCents(7000));
const usPay = T.payoffCents("call", 500, 550, T.coinsToCents(7000));
assert.strictEqual(hkPay, usPay);
assert.strictEqual(hkPay, T.coinsToCents(700));

// ---- search ----
const market = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "site", "data", "market.json"), "utf8"));
const all = market.underlyings;
function syms(q, m) { return T.filterUnderlyings(all, q, m).map((u) => u.symbol); }
assert.ok(syms("台").includes("600519.SS"), "'台' finds 贵州茅台");
assert.ok(syms("70").includes("0700.HK"), "'70' finds 0700.HK");
assert.ok(syms("700").includes("0700.HK"));
assert.ok(syms("dd").includes("PDD"), "'dd' finds PDD");
assert.ok(syms("DD").includes("PDD"), "case-insensitive");
assert.ok(syms("拼多多").includes("PDD"), "Chinese name for ADR");
assert.ok(syms("pinduoduo").includes("PDD"));
assert.ok(syms("nvidia").includes("NVDA"), "English name for US");
assert.ok(syms("Apple").includes("AAPL"));
assert.ok(syms("600519").includes("600519.SS"), "code without suffix");
const hk = syms(".hk");
assert.ok(hk.length >= 10 && hk.every((s) => s.endsWith(".HK")), "'.hk' finds HK stocks only");
assert.ok(syms("中概").length >= 5 && syms("中概").every((s) => !s.includes(".")), "中概股 are US-listed");
assert.deepStrictEqual(syms("", "ALL").length, all.length);
assert.ok(syms("", "CN").every((s) => /\.(SS|SZ)$/.test(s)));
assert.ok(syms("阿里", "HK").every((s) => s === "9988.HK"));
assert.deepStrictEqual(syms("阿里").sort(), ["9988.HK", "BABA"].sort());
assert.deepStrictEqual(syms("zzzz-no-such"), []);
assert.ok(T.matchesQuery({ name: "腾讯控股", symbol: "0700.HK" }, " 腾 讯 "), "spaces ignored");

// ---- stock list: individual stocks only ----
["CN", "HK", "US"].forEach((m) => {
  const n = all.filter((u) => u.market === m).length;
  assert.ok(n >= 10 && n <= 15, m + " has " + n + " stocks");
});
all.forEach((u) => {
  assert.ok(!/ETF|指数/i.test(u.name), "no ETF/index: " + u.name);
  assert.ok(!/^(51|15|56|58)\d{4}\./.test(u.symbol), "no fund code: " + u.symbol);
  assert.ok(!("currency" in u), "no currency field: " + u.symbol);
});

// ---- delisted ETF positions are refunded, ledger stays balanced ----
const rs = T.createState();
const etf = T.openPosition(rs, {
  symbol: "510050.SS", name: "上证50ETF", side: "call", tenor: 15,
  notional_cents: notional, strike: 2.9, sigma: 0.12, sigma_source: "rv",
}, "2026-12-01T00:00:00Z", "2026-12-01");
const live = T.openPosition(rs, {
  symbol: "AAPL", name: "苹果", side: "put", tenor: 30,
  notional_cents: notional, strike: 100, sigma: 0.24, sigma_source: "iv",
}, "2026-12-01T00:00:00Z", "2026-12-01");
const before = rs.client_cents;
const supplyBefore = rs.supply_cents;
const refunds = T.refundDelisted(rs, all, "2026-12-04T00:00:00Z");
assert.strictEqual(refunds.length, 1);
assert.strictEqual(refunds[0].position.symbol, "510050.SS");
assert.strictEqual(rs.client_cents, before + etf.position.premium_cents);
assert.strictEqual(rs.supply_cents, supplyBefore, "refund neither mints nor burns");
assert.strictEqual(rs.escrow_cents, live.position.premium_cents);
assert.ok(T.identityHolds(rs));
assert.strictEqual(T.refundDelisted(rs, all, "2026-12-04T00:00:00Z").length, 0, "idempotent");
const ls = T.createState();
const lp = T.openPosition(ls, { symbol: "NVDA", name: "英伟达", side: "call", tenor: 15, notional_cents: notional, strike: 500, sigma: 0.5, sigma_source: "iv" }, "2026-12-04T00:00:00Z", "2026-12-04");
const lr = T.settlePosition(ls, lp.position.id, 550, "2026-12-04", "2026-12-04T01:00:00Z", true, "测试结算（假设涨 10%）");
assert.strictEqual(lr.payoff_cents, T.coinsToCents(1000));
assert.ok(ls.events[0].note.indexOf("假设涨 10%") !== -1 && ls.events[0].kind === "mint");
assert.ok(T.identityHolds(ls));
console.log("1:1 coins, search, stock list, refunds ok");

// ---- round 3: trading hours (Beijing time), movers, break-even ----
const S = (m, iso) => T.marketSession(m, new Date(iso));
// 2026-12-04 is a Friday. Beijing = UTC+8.
assert.strictEqual(S("CN", "2026-12-04T01:29:00Z").status, "pre");      // 09:29
assert.strictEqual(S("CN", "2026-12-04T01:30:00Z").status, "open");     // 09:30
assert.strictEqual(S("CN", "2026-12-04T03:30:00Z").status, "lunch");    // 11:30
assert.strictEqual(S("CN", "2026-12-04T05:00:00Z").status, "open");     // 13:00
assert.strictEqual(S("CN", "2026-12-04T07:00:00Z").status, "closed");   // 15:00
assert.strictEqual(S("HK", "2026-12-04T03:59:00Z").status, "open");     // 11:59
assert.strictEqual(S("HK", "2026-12-04T04:30:00Z").status, "lunch");    // 12:30
assert.strictEqual(S("HK", "2026-12-04T07:59:00Z").status, "open");     // 15:59
assert.strictEqual(S("HK", "2026-12-04T08:00:00Z").status, "closed");   // 16:00
assert.strictEqual(S("CN", "2026-12-05T02:00:00Z").status, "weekend");  // Saturday
// US winter: 22:30–05:00 Beijing (EST). Friday 2026-12-04 22:30 Beijing = 14:30Z.
assert.strictEqual(S("US", "2026-12-04T14:29:00Z").status, "pre");
assert.strictEqual(S("US", "2026-12-04T14:30:00Z").status, "open");
assert.strictEqual(S("US", "2026-12-04T20:59:00Z").status, "open");     // Sat 04:59 Beijing, still Fri in New York
assert.strictEqual(S("US", "2026-12-04T21:00:00Z").status, "closed");
assert.strictEqual(S("US", "2026-12-05T15:00:00Z").status, "weekend");
assert.ok(/22:30/.test(S("US", "2026-12-04T15:00:00Z").hours));
// US summer (EDT): 21:30–04:00 Beijing. 2026-07-06 (Mon) 21:30 Beijing = 13:30Z.
assert.strictEqual(S("US", "2026-07-06T13:29:00Z").status, "pre");
assert.strictEqual(S("US", "2026-07-06T13:30:00Z").status, "open");
assert.strictEqual(S("US", "2026-07-06T20:00:00Z").status, "closed");
assert.ok(/21:30/.test(S("US", "2026-07-06T15:00:00Z").hours));
// DST switch 2026: starts Sun 2026-03-08 07:00Z, ends Sun 2026-11-01 06:00Z.
assert.strictEqual(T.usDst(new Date("2026-03-08T06:59:00Z")), false);
assert.strictEqual(T.usDst(new Date("2026-03-08T07:00:00Z")), true);
assert.strictEqual(T.usDst(new Date("2026-11-01T05:59:00Z")), true);
assert.strictEqual(T.usDst(new Date("2026-11-01T06:00:00Z")), false);
assert.strictEqual(S("XX", "2026-12-04T02:00:00Z"), null);

const mv = [
  { symbol: "A", price: 110, prev_close: 100 },
  { symbol: "B", price: 95, prev_close: 100 },
  { symbol: "C", price: 103, prev_close: 100 },
  { symbol: "D", price: 80, prev_close: 100 },
  { symbol: "E", price: 100, prev_close: 100 },
  { symbol: "F", price: 100 },
];
assert.deepStrictEqual(T.topMovers(mv, 5, "up").map((u) => u.symbol), ["A", "C"]);
assert.deepStrictEqual(T.topMovers(mv, 1, "down").map((u) => u.symbol), ["D"]);
approx(T.changePct(mv[0]), 0.1, 12);
assert.strictEqual(T.changePct(mv[5]), null);

// 10,000 notional, σ 24%, 15 days: premium 210.18 + fee 20.00 = 230.18 -> break-even 2.3018%
const beq = T.quoteCents(0.24, 15, T.coinsToCents(10000));
const be = T.breakEven("call", 1000, T.coinsToCents(10000), beq.totalCents);
approx(be.pct, 0.023018, 12);
approx(be.price, 1023.018, 9);
approx(T.breakEven("put", 1000, T.coinsToCents(10000), beq.totalCents).price, 976.982, 9);
assert.strictEqual(beq.feeCents, Math.round(0.002 * T.coinsToCents(10000)));
console.log("sessions, movers, break-even ok");

console.log("pricing ok");
console.log("AAPL-style σ=24% 15-day premium = " + (rate15 * 100).toFixed(4) + "%");
console.log("per 10,000 coins: premium " + (quote.premiumCents / 100).toFixed(2) + " fee " + (quote.feeCents / 100).toFixed(2));

// ---- US 23/5 trading from Sunday 2026-12-06 21:00 ET ----
(function () {
  const T2 = require("../site/js/pricing.js");
  const a = require("assert");
  const at = (iso) => T2.marketSession("US", new Date(iso));
  a.strictEqual(T2.US_24H.effective, "2026-12-07T02:00:00Z");
  // Before the switch: Friday 2026-12-04 regular hours only.
  a.strictEqual(at("2026-12-04T15:00:00Z").label, "交易中");
  a.strictEqual(at("2026-12-04T22:00:00Z").label, "已收盘");
  a.strictEqual(at("2026-12-07T01:59:00Z").label, "周末休市");
  // After: Sunday 21:00 ET (Mon 10:00 Beijing) opens the night session.
  let s = at("2026-12-07T02:00:00Z");
  a.ok(s.open && s.label === "夜盘" && s.twentyThree);
  a.strictEqual(at("2026-12-07T10:00:00Z").label, "盘前");   // 05:00 ET
  a.strictEqual(at("2026-12-07T15:00:00Z").label, "盘中");   // 10:00 ET
  a.strictEqual(at("2026-12-07T22:00:00Z").label, "盘后");   // 17:00 ET
  s = at("2026-12-08T01:30:00Z");                             // 20:30 ET Monday
  a.ok(!s.open && s.label === "暂停");
  a.strictEqual(at("2026-12-08T02:30:00Z").label, "夜盘");   // 21:30 ET
  a.strictEqual(at("2026-12-12T00:30:00Z").label, "盘后");   // Fri 19:30 ET
  s = at("2026-12-12T01:30:00Z");                             // Fri 20:30 ET
  a.ok(!s.open && s.label === "休市");
  a.strictEqual(at("2026-12-12T12:00:00Z").label, "休市");   // Saturday
  a.ok(at("2026-12-07T02:00:00Z").hours.indexOf("周一10:00–周六09:00") >= 0);
  // Summer: pause 20:00-21:00 EDT = 00:00-01:00 UTC
  a.strictEqual(at("2027-07-13T00:30:00Z").label, "暂停");
  a.ok(at("2027-07-13T00:30:00Z").hours.indexOf("夏令时") >= 0);
  // CN/HK unchanged
  a.strictEqual(T2.marketSession("CN", new Date("2026-12-07T04:00:00Z")).label, "午间休市");
  console.log("us 23/5 ok");
})();


(function () {
  const T = require("../site/js/pricing.js");
  const a = require("assert");
  const at = (m, iso) => T.marketSession(m, new Date(iso));
  a.strictEqual(at("CN", "2026-02-16T04:00:00Z").label, "休市 · 春节");
  a.ok(at("CN", "2026-02-16T04:00:00Z").nextOpenLabel.indexOf("02-24 09:30") >= 0);
  a.strictEqual(at("CN", "2026-10-01T02:00:00Z").label, "休市 · 国庆节");
  a.strictEqual(at("HK", "2026-02-16T03:00:00Z").label, "交易中");
  a.ok(at("HK", "2026-02-16T05:00:00Z").label.indexOf("半日收盘 · 农历新年前夕") === 0);
  a.strictEqual(at("US", "2026-11-26T18:00:00Z").label, "休市 · 感恩节"); // 23/5 not yet on
  a.ok(at("US", "2026-11-26T18:00:00Z").nextOpenLabel.indexOf("11-27 22:30") >= 0);
  a.strictEqual(at("US", "2026-11-27T17:30:00Z").label, "交易中"); // 12:30 ET half day
  a.ok(at("US", "2026-11-27T18:00:00Z").label.indexOf("半日收盘") === 0);
  // After 23/5, Thanksgiving night opens the next day's session
  a.strictEqual(at("US", "2027-11-25T18:00:00Z").label, "休市 · 感恩节");
  a.ok(at("US", "2027-11-25T18:00:00Z").nextOpenLabel.indexOf("11-26 10:00") >= 0);
  a.ok(at("US", "2027-11-26T02:00:00Z").open && at("US", "2027-11-26T02:00:00Z").label === "夜盘");
  // Regular weekend next-open still works
  a.ok(at("CN", "2026-12-05T04:00:00Z").label === "周末休市");
  console.log("holidays ok");
})();

require("./test_live.cjs");



(function demoClose() {
  const T = require("../site/js/pricing.js");
  const st = T.createState();
  const o = T.openPosition(st, { symbol: "AAPL", name: "苹果", side: "call", tenor: 30, notional_cents: 30000000, strike: 100, sigma: 0.3, sigma_source: "t" }, "2026-12-06T05:00:00Z", "2026-12-06");
  assert.equal(o.ok, true);
  const q = T.closeQuote(o.position, 110, 0.3, "2026-12-07");
  assert.equal(q.fee_cents, 60000);
  const before = st.client_cents;
  const r = T.closePosition(st, o.position.id, 110, 0.3, "2026-12-07", "2026-12-07T02:00:00Z");
  assert.equal(r.ok, true);
  assert.equal(r.receive_cents, q.receive_cents);
  assert.equal(st.client_cents - before, q.receive_cents);
  assert.equal(st.escrow_cents, 0);
  assert.ok(r.minted_cents > 0);
  assert.equal(T.identityHolds(st), true);
  assert.equal(o.position.close_type, "early");
  const again = T.closePosition(st, o.position.id, 120, 0.3, "2026-12-07", "x");
  assert.equal(again.already, true);
  assert.equal(st.client_cents - before, q.receive_cents);
  const o2 = T.openPosition(st, { symbol: "AAPL", name: "苹果", side: "put", tenor: 15, notional_cents: 1000000, strike: 100, sigma: 0.3 }, "2026-12-06T05:00:00Z", "2026-12-06");
  const r2 = T.closePosition(st, o2.position.id, 200, 0.3, "2026-12-07", "x");
  assert.equal(r2.receive_cents, 0); // value ~0, fee capped at value
  assert.equal(T.identityHolds(st), true);
  console.log("demo close ok");
})();


// ---- trial exchange (site/js/exchange.js) keeps the demo identity ----
{
  const EX = require("../site/js/exchange.js");
  const s = T.createState();
  s.system_cents += s.client_cents;
  s.client_cents = 0;
  s.usdt_micros = EX.P.GRANT_MICROS;
  const m = { reserve_micros: 3e13, outstanding_cents: 3e11, pressure_usdt: 0, as_of: new Date(0).toISOString() };
  const qb = EX.quoteFromMarket(m, "buy", 4000e6, 0);
  assert.strictEqual(EX.applyTrial(s, qb, "x").ok, true);
  assert.strictEqual(s.usdt_micros, 6000e6);
  assert.strictEqual(s.client_cents, qb.tk_cents);
  assert.ok(T.identityHolds(s));
  assert.ok(qb.tk_cents > 39.0e6 && qb.tk_cents < 40e6, "4,000 USDT ≈ 39.x 万枚 at 0.01 plus fee and premium");
  const qs = EX.quoteFromMarket(m, "sell", qb.tk_cents, 0);
  assert.strictEqual(EX.applyTrial(s, qs, "y").ok, true);
  assert.strictEqual(s.client_cents, 0);
  assert.ok(s.usdt_micros < 10000e6 && s.usdt_micros > 9850e6, "round trip costs two fees plus slippage both ways");
  assert.ok(T.identityHolds(s));
  assert.strictEqual(EX.applyTrial(s, EX.quoteFromMarket(m, "buy", 20000e6, 0), "z").ok, false);
  console.log("trial exchange ok");
}
