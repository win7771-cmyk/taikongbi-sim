"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("url");
const path = require("path");
const T = require("../site/js/pricing.js");

test("shared Edge formula matches site/js/pricing.js and parses a Tencent payload", async () => {
  const mod = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "_shared", "formula.js")).href);
  const samples = [0.12, 0.24, 0.5, 1.1];
  for (const sigma of samples) {
    for (const tenor of [15, 30]) {
      const js = T.quoteCents(sigma, tenor, 1234567);
      const sh = mod.quoteCents(sigma, tenor, 1234567);
      assert.equal(sh.premiumCents, js.premiumCents);
      assert.equal(sh.feeCents, js.feeCents);
      assert.equal(sh.totalCents, js.totalCents);
    }
  }
  assert.equal(mod.payoffCents("put", 50, 40, 1000000), T.payoffCents("put", 50, 40, 1000000));
  assert.equal(mod.addDays("2026-01-01", 15), T.addDays("2026-01-01", 15));
  assert.equal(mod.tencentCode("600519.SS", "CN"), "sh600519");
  assert.equal(mod.tencentCode("0700.HK", "HK"), "hk00700");
  assert.equal(mod.tencentCode("AAPL", "US"), "usAAPL");
  const ticks = mod.parseTencentPayload('v_sh600519="1~茅台~600519~1500.00~1490.00~~~~~~~~~~~~~~~~~~~~~~~~~20261205150000";');
  assert.equal(ticks.sh600519.price, 1500);
  assert.equal(ticks.sh600519.prev, 1490);
});
