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
