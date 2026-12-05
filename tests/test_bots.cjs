"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { loadRoster, loadMarket, planAll, openMarkets } = require("../scripts/bots/run_traders.cjs");
const T = require("../site/js/pricing.js");

test("roster has 30 distinct styles, emails, and size caps", () => {
  const roster = loadRoster();
  assert.equal(roster.traders.length, 30);
  const ids = new Set(roster.traders.map((t) => t.id));
  const emails = new Set(roster.traders.map((t) => t.email));
  const styles = new Set(roster.traders.map((t) => t.style));
  const names = new Set(roster.traders.map((t) => t.display_name));
  assert.equal(ids.size, 30);
  assert.equal(emails.size, 30);
  assert.equal(styles.size, 30);
  assert.equal(names.size, 30);
  roster.traders.forEach((t) => {
    assert.ok(t.email.endsWith("@bots.taikongbi.local"));
    assert.ok(t.notional_coins[0] >= 2000);
    assert.ok(t.notional_coins[1] <= 30000);
    assert.ok(t.notional_coins[1] < 50000, "must stay under the large-order threshold");
    assert.ok(t.max_new_per_run <= 2);
    assert.ok(t.max_open <= 8);
    assert.ok(t.markets.every((m) => ["CN", "HK", "US"].includes(m)));
    assert.ok(t.tenors.every((n) => n === 15 || n === 30));
    assert.ok(t.sides.every((s) => s === "call" || s === "put"));
  });
});

test("planner only uses open markets and respects caps, even on a weekday", () => {
  const roster = loadRoster();
  const market = loadMarket();
  // Wednesday 10:30 Beijing = A and HK regular hours (UTC 02:30).
  const cnOpen = new Date("2026-12-09T02:30:00Z");
  assert.equal(T.marketSession("CN", cnOpen).open, true);
  assert.equal(T.marketSession("HK", cnOpen).open, true);
  const planned = planAll(roster, market, cnOpen);
  assert.ok(planned.open_markets.includes("CN"));
  const withOrders = planned.plans.filter((p) => p.orders.length);
  assert.ok(withOrders.length >= 8, "expected several CN/HK styles to produce a plan");
  planned.plans.forEach((p) => {
    assert.ok(p.orders.length <= (p.bot.max_new_per_run || 2));
    p.orders.forEach((o) => {
      assert.ok(planned.open_markets.includes(o.market));
      assert.ok(p.bot.markets.includes(o.market));
      assert.ok(o.notional_cents <= 30000 * 100);
      assert.ok(o.notional_cents >= 2000 * 100);
      assert.ok(p.bot.tenors.includes(o.tenor));
      assert.ok(p.bot.sides.includes(o.side));
    });
  });

  const sunday = new Date("2026-12-06T02:30:00Z");
  const weekend = planAll(roster, market, sunday);
  const open = openMarkets(sunday);
  if (!open.length) {
    assert.ok(weekend.plans.every((p) => p.orders.length === 0));
  }
});
