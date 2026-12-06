const test = require("node:test");
const assert = require("node:assert");
const T = require("../site/js/pricing.js");
const U = require("../site/js/universe.js");

function sample() {
  return {
    underlyings: [
      { symbol: "600519.SS", name: "贵州茅台", market: "CN", price: 1500, prev_close: 1490, sigma: 0.2, history: [{ date: "2026-12-01", close: 1500 }] },
      { symbol: "OLD.SS", name: "旧股", market: "CN", price: 10, prev_close: 10, sigma: 0.3, history: [] },
    ],
  };
}
const list = {
  counts: { CN: 2, HK: 1, US: 1 },
  rows: [
    ["600519.SS", "贵州茅台", "CN", "gzmt", 0.21, 1513, 1485, 8e9, 3, 1, null, "2026-12-04", "stock"],
    ["300308.SZ", "中际旭创", "CN", "zjxc", 0.6, 440, 484, 2e10, 1, 1, null, "2026-12-04", "stock"],
    ["0700.HK", "腾讯控股", "HK", "txkg", 0.3, 334.4, 341.8, 8e9, 1, 1, null, "2026-12-04", "stock"],
    ["DROP", "掉出", "US", "dc", 0.5, 5, 5, 1e7, null, 0, null, "2026-12-04", "stock"],
  ],
};

test("merge keeps legacy history, adds new names, marks dropped and unknown names inactive", () => {
  const m = sample();
  const info = U.merge(m, list);
  assert.ok(info.ok);
  const by = Object.fromEntries(m.underlyings.map((u) => [u.symbol, u]));
  assert.strictEqual(by["600519.SS"].sigma, 0.21);
  assert.strictEqual(by["600519.SS"].history.length, 1);
  assert.strictEqual(by["300308.SZ"].price, 440);
  assert.strictEqual(by["DROP"].active, false);
  assert.strictEqual(by["OLD.SS"].active, false);
  assert.deepStrictEqual(U.tradable(m.underlyings, "CN").map((u) => u.symbol).sort(), ["300308.SZ", "600519.SS"]);
});

test("search finds by pinyin initials, code and name; exact code first; inactive hidden", () => {
  const m = sample();
  U.merge(m, list);
  assert.strictEqual(U.search(m.underlyings, "gzmt", "ALL", T.matchesQuery)[0].symbol, "600519.SS");
  assert.strictEqual(U.search(m.underlyings, "700", "ALL", T.matchesQuery)[0].symbol, "0700.HK");
  assert.strictEqual(U.search(m.underlyings, "旭创", "ALL", T.matchesQuery)[0].symbol, "300308.SZ");
  assert.strictEqual(U.search(m.underlyings, "掉出", "ALL", T.matchesQuery).length, 0);
  assert.deepStrictEqual(U.hot(m.underlyings, "CN", 1).map((u) => u.symbol), ["300308.SZ"]);
});

test("premium for a newly added name uses the server sigma", () => {
  const m = sample();
  U.merge(m, list);
  const u = m.underlyings.find((x) => x.symbol === "300308.SZ");
  const q = T.quoteCents(u.sigma, 30, 1000000);
  assert.strictEqual(q.feeCents, 2000);
  assert.strictEqual(q.premiumCents, Math.round(0.4 * 0.6 * Math.sqrt(30 / 365) * 1.08 * 1000000));
});
