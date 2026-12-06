"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { pathToFileURL } = require("url");
const path = require("path");

function tokenFor(payload) {
  const json = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return "x." + json + ".x";
}

async function loadHandler() {
  return import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "place_order", "index.js")).href);
}

test("place_order Edge handler previews with a supplied test price and does not call RPC", async () => {
  const { handlePlaceOrder } = await loadHandler();
  const market = {
    underlyings: [
      { symbol: "600519.SS", name: "贵州茅台", market: "CN", sigma: 0.24, sigma_source: "rv", price: 1500, prev_close: 1490 },
    ],
  };
  const req = new Request("https://example.com/place_order", {
    method: "POST",
    headers: { Authorization: "Bearer " + tokenFor({ sub: "00000000-0000-4000-8000-000000000001", email: "u@example.com", role: "authenticated" }) },
    body: JSON.stringify({
      symbol: "600519.SS",
      side: "call",
      tenor: 15,
      notional_cents: 10000 * 100,
      preview: true,
    }),
  });
  const res = await handlePlaceOrder(req, {
    market,
    priceBySymbol: { "600519.SS": 1500 },
    fetchImpl: async () => { throw new Error("network should not be used"); },
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.price, 1500);
  assert.ok(json.quote.premiumCents > 0);
  assert.equal(json.quote.feeCents, 2000);
});

test("place_order Edge handler returns 409 when the expected price moved", async () => {
  const { handlePlaceOrder } = await loadHandler();
  const market = {
    underlyings: [
      { symbol: "600519.SS", name: "贵州茅台", market: "CN", sigma: 0.24, sigma_source: "rv", price: 1500, prev_close: 1490 },
    ],
  };
  const req = new Request("https://example.com/place_order", {
    method: "POST",
    headers: { Authorization: "Bearer " + tokenFor({ sub: "00000000-0000-4000-8000-000000000001", role: "authenticated" }) },
    body: JSON.stringify({
      symbol: "600519.SS",
      side: "call",
      tenor: 15,
      notional_cents: 10000 * 100,
      expected_price: 1000,
    }),
  });
  const res = await handlePlaceOrder(req, { market, priceBySymbol: { "600519.SS": 1500 } });
  assert.equal(res.status, 409);
  const json = await res.json();
  assert.equal(json.code, "PRICE_CHANGED");
});

test("shared bot planner only uses open markets and size caps", async () => {
  const { planForBot } = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "_shared", "bots.js")).href);
  const market = {
    underlyings: [
      { symbol: "600519.SS", name: "茅台", market: "CN", price: 1500, prev_close: 1480, sigma: 0.22 },
      { symbol: "AAPL", name: "苹果", market: "US", price: 200, prev_close: 198, sigma: 0.3 },
    ],
  };
  const bot = {
    id: "bot01",
    markets: ["CN", "HK", "US"],
    sides: ["call", "put"],
    tenors: [15, 30],
    bias: "follow_1d",
    notional_lo: 8000,
    notional_hi: 15000,
    max_new_per_run: 2,
  };
  const closed = planForBot(bot, market, new Date("2026-12-07T01:30:00Z"), { max_notional_coins: 30000, max_new_orders_per_run: 2 }, []);
  assert.equal(closed.orders.length, 0);
  const cnOnly = planForBot(bot, market, new Date("2026-12-07T01:30:00Z"), { max_notional_coins: 30000, max_new_orders_per_run: 2 }, ["CN"]);
  assert.ok(cnOnly.orders.length >= 1);
  assert.ok(cnOnly.orders.every((o) => o.market === "CN"));
  assert.ok(cnOnly.orders.every((o) => o.notional_cents >= 8000 * 100 && o.notional_cents <= 15000 * 100));
});

test("run_bots dry-run uses a rotating batch and does not call place_order", async () => {
  const { handleRunBots, cohortOffset } = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "run_bots", "index.js")).href);
  assert.equal(cohortOffset(0, 300, 30), 0);
  assert.equal(cohortOffset(30 * 60 * 1000, 300, 30), 30);
  assert.equal(cohortOffset(10 * 30 * 60 * 1000, 300, 30), 0);

  const market = {
    underlyings: [
      { symbol: "600519.SS", name: "茅台", market: "CN", price: 1500, prev_close: 1480, sigma: 0.22, sigma_source: "test" },
    ],
  };
  const bots = [];
  for (let i = 1; i <= 40; i++) {
    bots.push({
      bot_id: "bot" + String(i).padStart(2, "0"),
      user_id: "00000000-0000-5000-a000-" + String(i).padStart(12, "0"),
      markets: ["CN"],
      sides: ["call"],
      tenors: [15],
      bias: "always_call",
      notional_lo: 8000,
      notional_hi: 8000,
      max_open: 6,
      max_new_per_run: 1,
      open_count: 0,
      balance_cents: 100000000,
    });
  }
  let placeCalls = 0;
  const runtime = {
    ok: true,
    enabled: true,
    as_of: "2026-12-07T01:30:00Z",
    open_markets: ["CN"],
    total: 40,
    batch_size: 30,
    rotate: true,
    trade_probability: 1,
    max_place_per_tick: 40,
    bots,
  };
  const req = new Request("https://example.test/run_bots", {
    method: "POST",
    headers: { Authorization: "Bearer " + tokenFor({ role: "service_role" }), "Content-Type": "application/json" },
    body: JSON.stringify({ dry_run: true, as_of: "2026-12-07T01:30:00Z", offset: 0, limit: 30 }),
  });
  const res = await handleRunBots(req, {
    runtime,
    market,
    rpc: async function (name) {
      if (name === "place_order") { placeCalls += 1; throw new Error("should not place"); }
      return runtime;
    },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.dry_run, true);
  assert.equal(body.processed, 30);
  assert.ok(body.placed >= 1);
  assert.ok(body.placed <= 40);
  assert.equal(placeCalls, 0);
  assert.ok(body.ms < 5000);

  const closedReq = new Request("https://example.test/run_bots", {
    method: "POST",
    headers: { Authorization: "Bearer " + tokenFor({ role: "service_role" }), "Content-Type": "application/json" },
    body: JSON.stringify({ dry_run: true }),
  });
  const closed = await handleRunBots(closedReq, {
    runtime: Object.assign({}, runtime, { open_markets: [] }),
    market,
  });
  const closedBody = await closed.json();
  assert.equal(closedBody.skipped, "markets_closed");
});
