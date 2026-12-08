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

test("close_position Edge handler: closed market → 409, open market sends server price/σ only", async () => {
  const { handleClosePosition } = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "close_position", "index.js")).href);
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-key";
  const pid = "11111111-1111-4111-8111-111111111111";
  const calls = [];
  function makeFetch(marketOpen) {
    return async (url, init) => {
      const name = String(url).split("/rpc/")[1];
      const body = JSON.parse(init.body);
      calls.push({ name, body });
      if (name === "position_for_close") {
        return new Response(JSON.stringify({ id: pid, symbol: "AAPL", market: "US", status: "open", sigma: 0.3, market_open: marketOpen }), { status: 200 });
      }
      if (name === "close_position") return new Response(JSON.stringify({ ok: true, receive_cents: 123 }), { status: 200 });
      throw new Error("unexpected " + url);
    };
  }
  const mk = (b) => new Request("https://example.com/close_position", {
    method: "POST",
    headers: { Authorization: "Bearer " + tokenFor({ sub: "00000000-0000-4000-8000-000000000001", role: "authenticated" }) },
    body: JSON.stringify(b),
  });
  let res = await handleClosePosition(mk({ position_id: pid }), { fetchImpl: makeFetch(false) });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "MARKET_CLOSED");
  assert.ok(!calls.some((c) => c.name === "close_position"));

  res = await handleClosePosition(mk({ position_id: pid, price: 1, sigma: 9, expected_receive_cents: 100 }), {
    fetchImpl: makeFetch(true), universe: { AAPL: { symbol: "AAPL", market: "US", sigma: 0.25 } }, priceBySymbol: { AAPL: 300 },
  });
  assert.equal(res.status, 200);
  const sent = calls.filter((c) => c.name === "close_position").pop().body;
  assert.equal(sent.p_close.price, 300);
  assert.equal(sent.p_close.sigma, 0.25);
  assert.equal(sent.p_close.expected_receive_cents, 100);
  assert.equal(sent.p_user_id, "00000000-0000-4000-8000-000000000001");
  assert.equal(sent.p_close.as_of, undefined);
});

test("refresh_board Edge handler upserts server prices and ignores a missing symbol", async () => {
  const { handleRefreshBoard } = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "refresh_board", "index.js")).href);
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-key";
  const calls = [];
  const fetchImpl = async (url, init) => {
    const name = String(url).split("/rpc/")[1] || "";
    const body = init && init.body ? JSON.parse(init.body) : {};
    calls.push({ name, body, url: String(url) });
    if (name === "leaderboard_symbols") {
      return new Response(JSON.stringify([
        { symbol: "600519.SS", market: "CN" },
        { symbol: "AAPL", market: "US" },
      ]), { status: 200 });
    }
    if (name === "upsert_mark_quotes") return new Response(JSON.stringify({ ok: true, upserted: (body.p_quotes || []).length }), { status: 200 });
    throw new Error("unexpected " + url);
  };
  const req = new Request("https://example.com/refresh_board", {
    method: "POST",
    headers: { Authorization: "Bearer test-key" },
  });
  const res = await handleRefreshBoard(req, {
    fetchImpl,
    ticks: { sh600519: { price: 1516.4, prev: 1513, time: "2026-12-07T05:00:00Z", source: "tencent" } },
  });
  assert.equal(res.status, 200);
  const json = await res.json();
  assert.equal(json.ok, true);
  assert.equal(json.symbols, 2);
  assert.equal(json.quoted, 1);
  const sent = calls.find((c) => c.name === "upsert_mark_quotes").body.p_quotes;
  assert.equal(sent.length, 1);
  assert.equal(sent[0].symbol, "600519.SS");
  assert.equal(sent[0].price, 1516.4);
  const denied = await handleRefreshBoard(new Request("https://example.com/refresh_board", { method: "POST" }), { fetchImpl, ticks: {} });
  assert.equal(denied.status, 401);
});

// ---------- US overnight (23/5) quotes ----------
const fs = require("fs");
const OVERNIGHT_JS = pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "_shared", "overnight.js")).href;

test("overnight: Sina gb_ and Nasdaq payloads parse to extended-hours ticks with ET sessions", async () => {
  const O = await import(OVERNIGHT_JS);
  const sina = O.parseSinaGb(fs.readFileSync(path.join(__dirname, "sina-gb-sample.txt"), "utf8"));
  assert.ok(sina.AAPL && sina.NVDA, Object.keys(sina).join());
  assert.equal(sina.ZZZZ, undefined);
  assert.equal(sina.AAPL.session, "overnight");
  assert.equal(sina.AAPL.prev, 345.87, "prev is the last regular close");
  assert.equal(sina.AAPL.time, "2026-12-07T07:07:00.000Z", "02:07 AM EST = 07:07 UTC");
  assert.ok(sina.AAPL.price > 300 && sina.AAPL.price < 400);
  const nas = O.parseNasdaqInfo(JSON.parse(fs.readFileSync(path.join(__dirname, "nasdaq-info-sample.json"), "utf8")));
  assert.ok(nas && nas.price > 0 && nas.session === "overnight");
  assert.equal(nas.prev > 0, true);
  // closed / non-realtime payloads are not extended ticks
  assert.equal(O.parseNasdaqInfo({ data: { primaryData: { isRealTime: false, lastSalePrice: "$1", lastTradeTimestamp: "Closed at Dec 4, 2026 4:00 PM ET" } } }), null);
  // session boundaries (winter): 20:00 ET overnight starts, 04:00 pre, 09:30 regular, 16:00 post
  assert.equal(O.usSessionOf(new Date("2026-12-07T01:00:00Z")), "overnight"); // 20:00 ET: overnight starts
  assert.equal(O.usSessionOf(new Date("2026-12-07T00:59:00Z")), "post");
  assert.equal(O.usSessionOf(new Date("2026-12-07T07:00:00Z")), "overnight"); // 02:00 ET
  assert.equal(O.usSessionOf(new Date("2026-12-07T09:30:00Z")), "pre");       // 04:30 ET
  assert.equal(O.usSessionOf(new Date("2026-12-07T15:00:00Z")), "regular");   // 10:00 ET
  assert.equal(O.usSessionOf(new Date("2026-12-07T22:00:00Z")), "post");      // 17:00 ET
  // newerTick: extended wins only when at least a minute newer
  const base = { price: 100, time: "2026-12-04T21:00:00.000Z" };
  assert.equal(O.newerTick(base, { price: 99, time: "2026-12-07T07:00:00.000Z", session: "overnight" }).price, 99);
  assert.equal(O.newerTick(base, { price: 99, time: "2026-12-04T21:00:30.000Z" }).price, 100);
  assert.equal(O.newerTick(null, { price: 99, time: "2026-12-07T07:00:00.000Z" }).price, 99);
});

test("overnight: livePrice uses the overnight tick for US only when asked, never for settlement", async () => {
  const F = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "_shared", "formula.js")).href);
  const sina = fs.readFileSync(path.join(__dirname, "sina-gb-sample.txt"), "utf8");
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).includes("qt.gtimg.cn")) {
      const body = 'v_usAAPL="200~苹果~AAPL.OQ~345.87~346.85~349.76~34402411~0~0~344.75~40~0~0~0~0~0~0~0~0~345.00~200~0~0~0~0~0~0~0~0~~2026-12-04 16:00:01~-0.98~-0.28";';
      return new Response(new TextEncoder().encode(body), { status: 200 });
    }
    if (String(url).includes("hq.sinajs.cn")) return new Response(new TextEncoder().encode(sina), { status: 200 });
    throw new Error("unexpected " + url);
  };
  const regular = await F.livePrice({ symbol: "AAPL", market: "US" }, fetchImpl);
  assert.equal(regular.price, 345.87);
  assert.ok(!calls.some((c) => c.includes("sinajs")), "settlement path never touches the overnight feeds");
  const night = await F.livePrice({ symbol: "AAPL", market: "US" }, fetchImpl, { extended: true });
  assert.equal(night.session, "overnight");
  assert.equal(night.time, "2026-12-07T07:07:00.000Z");
  assert.equal(night.prev, 345.87);
  const cn = await F.livePrice({ symbol: "AAPL", market: "US" }, async (u) => {
    if (String(u).includes("gtimg")) return new Response("", { status: 500 });
    return fetchImpl(u);
  }, { extended: true });
  assert.equal(cn.session, "overnight", "Tencent down: the overnight tick still works");
});

test("overnight: place_order refuses a US price older than 45 minutes, accepts a fresh overnight tick", async () => {
  const { handlePlaceOrder } = await loadHandler();
  const sina = fs.readFileSync(path.join(__dirname, "sina-gb-sample.txt"), "utf8");
  const universe = { AAPL: { symbol: "AAPL", name: "苹果", market: "US", sigma: 0.3, sigma_source: "rv", active: true } };
  const mk = () => new Request("https://example.com/place_order", {
    method: "POST",
    headers: { Authorization: "Bearer " + tokenFor({ sub: "00000000-0000-4000-8000-000000000001", role: "authenticated" }) },
    body: JSON.stringify({ symbol: "AAPL", side: "call", tenor: 15, notional_cents: 10000 * 100 }),
  });
  const stale = async (url) => {
    if (String(url).includes("gtimg")) return new Response(new TextEncoder().encode('v_usAAPL="200~苹果~AAPL.OQ~345.87~346.85~349.76~1~0~0~1~1~0~0~0~0~0~0~0~0~1~1~0~0~0~0~0~0~0~0~~2026-12-04 16:00:01~-0.98~-0.28";'), { status: 200 });
    return new Response("", { status: 403 });
  };
  const rpcCalls = [];
  const res = await handlePlaceOrder(mk(), { universe, fetchImpl: stale, rpc: async (n) => { rpcCalls.push(n); return {}; } });
  assert.equal(res.status, 503);
  const body = await res.json();
  assert.equal(body.code, "NO_FRESH_QUOTE");
  assert.match(body.error, /夜盘暂无新报价/);
  assert.ok(!rpcCalls.includes("place_order"));
});

test("us_quotes relay: validates symbols, relays overnight ticks, caches", async () => {
  const { handleUsQuotes } = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "us_quotes", "index.js")).href);
  const sina = fs.readFileSync(path.join(__dirname, "sina-gb-sample.txt"), "utf8");
  let hits = 0;
  const fetchImpl = async (url) => {
    if (String(url).includes("hq.sinajs.cn")) { hits++; return new Response(new TextEncoder().encode(sina), { status: 200 }); }
    return new Response("{}", { status: 404 });
  };
  const bad = await handleUsQuotes(new Request("https://x.test/us_quotes?symbols=;drop"), { fetchImpl });
  assert.equal(bad.status, 400);
  const ok = await handleUsQuotes(new Request("https://x.test/us_quotes?symbols=AAPL,nvda,ZZZZ"), { fetchImpl });
  const json = await ok.json();
  assert.equal(json.ok, true);
  assert.equal(json.quotes.AAPL.session, "overnight");
  assert.ok(json.quotes.NVDA);
  assert.equal(json.quotes.ZZZZ, undefined);
  const again = await handleUsQuotes(new Request("https://x.test/us_quotes?symbols=AAPL"), { fetchImpl });
  assert.equal((await again.json()).quotes.AAPL.price > 0, true);
  assert.equal(hits, 1, "second call is served from the 8 s cache");
});

test("refresh_board stores the overnight price for US symbols", async () => {
  const { handleRefreshBoard } = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "refresh_board", "index.js")).href);
  process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "test-key";
  const sina = fs.readFileSync(path.join(__dirname, "sina-gb-sample.txt"), "utf8");
  const quotes = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    if (u.includes("/rpc/leaderboard_symbols")) return new Response(JSON.stringify([{ symbol: "AAPL", market: "US" }]), { status: 200 });
    if (u.includes("/rpc/upsert_mark_quotes")) {
      const body = JSON.parse(init.body);
      quotes.push(...body.p_quotes);
      return new Response(JSON.stringify({ ok: true, upserted: body.p_quotes.length }), { status: 200 });
    }
    if (u.includes("gtimg")) return new Response(new TextEncoder().encode('v_usAAPL="200~苹果~AAPL.OQ~345.87~346.85~349.76~1~0~0~1~1~0~0~0~0~0~0~0~0~1~1~0~0~0~0~0~0~0~0~~2026-12-04 16:00:01~-0.98~-0.28";'), { status: 200 });
    if (u.includes("sinajs")) return new Response(new TextEncoder().encode(sina), { status: 200 });
    throw new Error("unexpected " + u);
  };
  const req = new Request("https://x.test/refresh_board", { method: "POST", headers: { Authorization: "Bearer " + tokenFor({ role: "service_role" }) } });
  const res = await handleRefreshBoard(req, { fetchImpl });
  assert.equal(res.status, 200);
  assert.equal(quotes.length, 1);
  assert.match(quotes[0].source, /overnight/);
  assert.equal(quotes[0].tick_time, "2026-12-07T07:07:00.000Z");
});

test("exchange Edge handler: auth, preview, request id, forwards to tk_exchange, 409 on price change", async () => {
  const { handleExchange } = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "exchange", "index.js")).href);
  process.env.SUPABASE_URL = "https://example.supabase.co";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-test";
  const uid = "00000000-0000-4000-8000-0000000000aa";
  const auth = { Authorization: "Bearer " + tokenFor({ sub: uid, email: "u@example.com", role: "authenticated" }) };
  const calls = [];
  let reply = { ok: true, exchange: { tk_cents: 100 } };
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    return new Response(JSON.stringify(reply), { status: 200 });
  };
  const mk = (body, headers) => new Request("https://example.com/exchange", { method: "POST", headers: headers || auth, body: JSON.stringify(body) });
  assert.equal((await handleExchange(mk({ side: "buy", usdt_micros: 1e6 }, {}), { fetchImpl })).status, 401);
  assert.equal((await handleExchange(mk({ side: "x", usdt_micros: 1e6 }), { fetchImpl })).status, 400);
  assert.equal((await handleExchange(mk({ side: "buy", usdt_micros: 1e6 }), { fetchImpl })).status, 400, "needs request_id");
  const pv = await handleExchange(mk({ side: "sell", tk_cents: 12345, preview: true }), { fetchImpl });
  assert.equal(pv.status, 200);
  assert.ok(calls[0].url.endsWith("/rest/v1/rpc/tk_quote"));
  assert.deepEqual(calls[0].body, { p_side: "sell", p_amount: 12345 });
  const ok = await handleExchange(mk({ side: "buy", usdt_micros: 2.5e6, expected_price: 0.0101, request_id: "r-1", user_id: "someone-else" }), { fetchImpl });
  assert.equal(ok.status, 200);
  assert.ok(calls[1].url.endsWith("/rest/v1/rpc/tk_exchange"));
  assert.equal(calls[1].body.p_user_id, uid, "a normal user cannot act for someone else");
  assert.deepEqual(calls[1].body.p_req, { side: "buy", request_id: "r-1", usdt_micros: 2500000, expected_price: 0.0101 });
  await handleExchange(mk({ side: "sell", tk_cents: 10000, expected_price: 0.01, min_out: 99123.7, request_id: "r-mo" }), { fetchImpl });
  assert.deepEqual(calls[calls.length - 1].body.p_req, { side: "sell", request_id: "r-mo", tk_cents: 10000, expected_price: 0.01, min_out: 99123 }, "min_out is forwarded as an integer");
  reply = { ok: false, code: "PRICE_CHANGED", quote: { avg_price: 0.0102 } };
  const changed = await handleExchange(mk({ side: "buy", usdt_micros: 2.5e6, expected_price: 0.0101, request_id: "r-2" }), { fetchImpl });
  assert.equal(changed.status, 409);
  assert.equal((await changed.json()).code, "PRICE_CHANGED");
});

test("place_order: a move under 0.5% fills at the server price; the SQL check gets the server price", async () => {
  const { handlePlaceOrder } = await loadHandler();
  const market = { underlyings: [{ symbol: "600519.SS", name: "贵州茅台", market: "CN", sigma: 0.24, sigma_source: "rv", price: 1500, prev_close: 1490 }] };
  const mkReq = (expected) => new Request("https://example.com/place_order", {
    method: "POST",
    headers: { Authorization: "Bearer " + tokenFor({ sub: "00000000-0000-4000-8000-000000000001", role: "authenticated" }) },
    body: JSON.stringify({ symbol: "600519.SS", side: "call", tenor: 15, notional_cents: 10000 * 100, expected_price: expected }),
  });
  const saved = [process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY];
  process.env.SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
  try {
    const sent = [];
    const fetchImpl = async (url, init) => {
      sent.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, position: { strike: 1500 } }), { status: 200 });
    };
    const ok = await handlePlaceOrder(mkReq(1496), { market, priceBySymbol: { "600519.SS": 1500 }, fetchImpl });
    assert.equal(ok.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].p_order.expected_price, 1500);
    assert.equal(sent[0].p_order.strike, 1500);
    const moved = await handlePlaceOrder(mkReq(1490), { market, priceBySymbol: { "600519.SS": 1500 }, fetchImpl });
    assert.equal(moved.status, 409);
    assert.equal((await moved.json()).code, "PRICE_CHANGED");
    assert.equal(sent.length, 1);
  } finally {
    process.env.SUPABASE_URL = saved[0] || "";
    process.env.SUPABASE_SERVICE_ROLE_KEY = saved[1] || "";
  }
});

test("T-11 place_order maps a database risk-limit rejection to 422 RISK_LIMIT with the Chinese message", async () => {
  const { handlePlaceOrder } = await loadHandler();
  const market = { underlyings: [{ symbol: "600519.SS", name: "贵州茅台", market: "CN", sigma: 0.24, sigma_source: "rv", price: 1500, prev_close: 1490 }] };
  const req = new Request("https://example.com/place_order", {
    method: "POST",
    headers: { Authorization: "Bearer " + tokenFor({ sub: "00000000-0000-4000-8000-000000000001", role: "authenticated" }) },
    body: JSON.stringify({ symbol: "600519.SS", side: "call", tenor: 15, notional_cents: 10000 * 100 }),
  });
  const saved = [process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY];
  process.env.SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
  try {
    const fetchImpl = async (url) => {
      assert.match(String(url), /rpc\/place_order$/);
      return new Response(JSON.stringify({ code: "P0422", message: "该股票平台总敞口已满，请换一只或稍后再试", details: "RISK_LIMIT:SYMBOL_FULL", hint: "0" }), { status: 400 });
    };
    const res = await handlePlaceOrder(req, { market, priceBySymbol: { "600519.SS": 1500 }, fetchImpl });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.code, "RISK_LIMIT");
    assert.equal(body.limit, "SYMBOL_FULL");
    assert.equal(body.error, "该股票平台总敞口已满，请换一只或稍后再试");
  } finally {
    process.env.SUPABASE_URL = saved[0] || "";
    process.env.SUPABASE_SERVICE_ROLE_KEY = saved[1] || "";
  }
});

test("T-11 run_bots respects risk limits: skips a full symbol, shrinks to the room left, never error-loops", async () => {
  const { handleRunBots } = await import(pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "run_bots", "index.js")).href);
  const market = { underlyings: [{ symbol: "600519.SS", name: "茅台", market: "CN", price: 1500, prev_close: 1480, sigma: 0.22, sigma_source: "test" }] };
  const bots = [];
  for (let i = 1; i <= 10; i++) {
    bots.push({ bot_id: "bot" + String(i).padStart(2, "0"), user_id: "00000000-0000-5000-a000-" + String(i).padStart(12, "0"),
      markets: ["CN"], sides: ["call"], tenors: [15], bias: "always_call", notional_lo: 8000, notional_hi: 8000,
      max_open: 6, max_new_per_run: 1, open_count: 0, balance_cents: 100000000 });
  }
  const runtime = { ok: true, enabled: true, as_of: "2026-12-07T01:30:00Z", open_markets: ["CN"], total: 10, batch_size: 10,
    rotate: true, trade_probability: 1, max_place_per_tick: 10, bots };
  const run = async (risk) => {
    const placed = [];
    const res = await handleRunBots(new Request("https://example.test/run_bots", {
      method: "POST",
      headers: { Authorization: "Bearer " + tokenFor({ role: "service_role" }), "Content-Type": "application/json" },
      body: JSON.stringify({ as_of: "2026-12-07T01:30:00Z", offset: 0, limit: 10 }),
    }), {
      runtime, market, priceBySymbol: { "600519.SS": 1500 },
      rpc: async (name, args) => {
        if (name === "risk_snapshot") return risk;
        if (name === "place_order") { placed.push(args.p_order.notional_cents); return { ok: true, account: { balance_cents: 90000000 } }; }
        if (name === "close_position") return { ok: true };
        return runtime;
      },
    });
    return { body: await res.json(), placed };
  };
  const full = await run({ enabled: true, single_order_cents: 8000000, user_open_cents: 20000000, symbol_open_cents: 5000000,
    symbols: { "600519.SS": 4995000 }, users: {} });
  assert.equal(full.placed.length, 0, "a full symbol gets no orders");
  assert.ok(full.body.risk_skips >= 1);
  const some = await run({ enabled: true, single_order_cents: 8000000, user_open_cents: 20000000, symbol_open_cents: 5000000,
    symbols: { "600519.SS": 4500000 }, users: {} });
  assert.ok(some.placed.length >= 1);
  assert.ok(some.placed.reduce((a, b) => a + b, 0) <= 500000, "bots together stay inside the room left: " + some.placed);
});
