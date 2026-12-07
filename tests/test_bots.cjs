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

// ---------- independent bot brains ----------
const { pathToFileURL } = require("url");
const BOTS_JS = pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "_shared", "bots.js")).href;
const RUN_JS = pathToFileURL(path.join(__dirname, "..", "supabase", "functions", "run_bots", "index.js")).href;

function fakeUniverse() {
  const rows = [];
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  [["CN", 400, ".SZ"], ["HK", 150, ".HK"], ["US", 200, ""]].forEach(([m, n, suf]) => {
    for (let i = 0; i < n; i++) {
      const close = 5 + rnd() * 200;
      rows.push({
        symbol: (m === "US" ? "U" + i : String(100000 + i)) + suf, name: m + i, market: m,
        sigma: 0.15 + rnd() * 0.7, close, prev_close: close * (1 + (rnd() - 0.5) * 0.08),
        rank: i + 1, r5: (rnd() - 0.5) * 0.15, r20: (rnd() - 0.5) * 0.3,
      });
    }
  });
  ["NVDA:US", "AAPL:US", "MSFT:US", "TSLA:US", "NIO:US", "BABA:US", "JPM:US", "AMD:US", "0700.HK:HK", "9988.HK:HK", "1810.HK:HK", "0388.HK:HK", "600519.SS:CN", "000858.SZ:CN", "600036.SS:CN", "688981.SS:CN", "002594.SZ:CN"].forEach((x, i) => {
    const [symbol, m] = x.split(":");
    const close = 20 + i * 9;
    rows.push({ symbol, name: symbol, market: m, sigma: 0.2 + (i % 7) * 0.08, close, prev_close: close * (1 + ((i % 5) - 2) * 0.015), rank: i + 1, r5: ((i % 4) - 1.5) * 0.02, r20: ((i % 6) - 2.5) * 0.03 });
  });
  return rows;
}

function liveQuotes(rows, now) {
  const q = {};
  rows.forEach((u, i) => { q[u.symbol] = { price: u.close * (1 + Math.sin(i) * 0.01), prev: u.prev_close, time: now.toISOString(), delayed: false, source: "test" }; });
  return q;
}

function sameStyleBots(style, n, extra) {
  const roster = loadRoster().traders.find((t) => t.style === style);
  const out = [];
  for (let i = 1; i <= n; i++) {
    out.push(Object.assign({
      bot_id: "bot" + String(i * 7).padStart(3, "0"), style, markets: roster.markets, sides: roster.sides, tenors: roster.tenors,
      bias: roster.bias, notional_lo: roster.notional_coins[0], notional_hi: roster.notional_coins[1],
      max_open: roster.max_open, max_new_per_run: roster.max_new_per_run, open_count: 0,
    }, extra || {}));
  }
  return out;
}

test("ten bots of one style decide differently: symbols, sides and amounts", async () => {
  const B = await import(BOTS_JS);
  const rows = fakeUniverse();
  const index = B.buildIndex(rows);
  const now = new Date("2026-12-09T02:30:00Z");
  const quotes = liveQuotes(rows, now);
  ["trend", "large_rare", "heavy_30d", "mean_revert", "breakout", "high_vol"].forEach((style) => {
    const bots = sameStyleBots(style, 10);
    const all = [];
    bots.forEach((bot) => {
      const sh = B.shortlistFor(bot, index, now, ["CN", "HK"], new Set(), B.DEFAULT_LIMITS, 1);
      const out = B.finalizeFor(sh, quotes, now, B.DEFAULT_LIMITS);
      out.orders.forEach((o) => all.push(Object.assign({ bot: bot.bot_id }, o)));
    });
    assert.ok(all.length >= 4, style + " should place several orders, got " + all.length);
    const syms = new Set(all.map((o) => o.symbol));
    assert.ok(syms.size >= Math.ceil(all.length * 0.7), style + " symbols too similar: " + syms.size + "/" + all.length);
    const sizes = new Set(all.map((o) => o.notional_cents));
    assert.ok(sizes.size >= Math.ceil(all.length * 0.5), style + " sizes too similar");
    all.forEach((o) => {
      assert.ok(["CN", "HK"].includes(o.market));
      assert.ok(o.notional_cents >= 2000 * 100 && o.notional_cents <= 30000 * 100);
    });
  });
});

test("a bot is deterministic within a tick, changes between ticks, and skips what it holds", async () => {
  const B = await import(BOTS_JS);
  const rows = fakeUniverse();
  const index = B.buildIndex(rows);
  const t1 = new Date("2026-12-09T02:30:00Z");
  const t2 = new Date("2026-12-09T05:00:00Z");
  const bot = sameStyleBots("trend", 1, { bot_id: "bot042" })[0];
  const run = (now, held) => {
    const sh = B.shortlistFor(bot, index, now, ["CN", "HK", "US"], held || new Set(), B.DEFAULT_LIMITS, 1);
    return B.finalizeFor(sh, liveQuotes(rows, now), now, B.DEFAULT_LIMITS).orders.map((o) => o.symbol + o.side + o.notional_cents);
  };
  assert.deepEqual(run(t1), run(t1));
  const seen = new Set();
  for (let k = 0; k < 12; k++) run(new Date(t1.getTime() + k * 1800000)).forEach((x) => seen.add(x));
  assert.ok(seen.size >= 6, "the same bot should vary across ticks");
  const first = run(t1);
  if (first.length) {
    const sym = first[0].replace(/(call|put)\d+$/, "");
    const again = run(t1, new Set([sym]));
    assert.ok(!again.some((x) => x.startsWith(sym + "call") || x.startsWith(sym + "put")));
  }
});

test("every one of the 30 styles produces orders from the whole universe", async () => {
  const B = await import(BOTS_JS);
  const rows = fakeUniverse();
  const index = B.buildIndex(rows);
  const now = new Date("2026-12-09T14:30:00Z");
  const quotes = liveQuotes(rows, now);
  const seen = new Set();
  loadRoster().traders.forEach((t) => {
    let made = 0;
    for (let i = 1; i <= 10 && !made; i++) {
      for (let k = 0; k < 6 && !made; k++) {
        const bot = sameStyleBots(t.style, 1, { bot_id: "bot" + (t.id || "x") + i })[0];
        const at = new Date(now.getTime() + k * 1800000);
        const sh = B.shortlistFor(bot, index, at, ["CN", "HK", "US"], new Set(), B.DEFAULT_LIMITS, 1);
        const out = B.finalizeFor(sh, quotes, at, B.DEFAULT_LIMITS);
        out.orders.forEach((o) => { made++; seen.add(o.symbol); assert.ok(bot.sides.includes(o.side) || t.style === "hedged"); assert.ok(bot.tenors.includes(o.tenor)); });
      }
    }
    assert.ok(made > 0, "style " + t.style + " never traded");
  });
  assert.ok(seen.size >= 20);
});

test("early close: take-profit and stop-loss fire on the bot's own levels", async () => {
  const B = await import(BOTS_JS);
  const now = new Date("2026-12-09T03:00:00Z");
  const pos = { id: "p1", bot_id: "bot007", style: "trend", symbol: "AAA", market: "US", side: "call", strike: 100, notional_cents: 1000000, premium_cents: 40000, sigma: 0.4, expiry_date: "2026-12-24", opened_at: "2026-12-08T03:00:00Z" };
  const persona = B.personaFor(pos);
  assert.ok(persona.tp > 0.4 && persona.sl > 0.25);
  const up = B.closeDecision(pos, { price: 135 }, 0.4, now, 0);
  assert.ok(up.pnl_pct > 100);
  assert.ok(up.close === true || up.close === false);
  let fired = 0; let stops = 0;
  for (let i = 0; i < 40; i++) {
    const p = Object.assign({}, pos, { id: "p" + i, bot_id: "bot" + (100 + i) });
    if (B.closeDecision(p, { price: 140 }, 0.4, now, 0).close) fired++;
    const d = B.closeDecision(p, { price: 88 }, 0.4, now, 0);
    if (d.close) { stops++; assert.equal(d.why, "止损"); }
    assert.equal(B.closeDecision(p, { price: 100 }, 0.4, now, 0).close, false);
  }
  assert.ok(fired >= 25, "most bots should take a big profit, got " + fired);
  assert.ok(stops >= 25, "most bots should cut a deep loss, got " + stops);
  assert.equal(B.closeDecision(pos, { price: 140 }, 0.4, now, 999 * 3600000).close, false, "min hold respected");
});

test("run_bots: batch of 30 same-style bots places distinct orders, closes winners, honours caps", async () => {
  const { handleRunBots } = await import(RUN_JS);
  const rows = fakeUniverse();
  const now = new Date("2026-12-09T02:30:00Z");
  const quotes = liveQuotes(rows, now);
  const bots = sameStyleBots("trend", 40).map((b, i) => Object.assign(b, { user_id: "00000000-0000-5000-a000-" + String(i).padStart(12, "0"), balance_cents: 1e9 }));
  const positions = [];
  for (let i = 0; i < 20; i++) {
    positions.push({ id: "10000000-0000-4000-8000-" + String(i).padStart(12, "0"), user_id: bots[i].user_id, bot_id: bots[i].bot_id, style: "trend",
      symbol: rows[i].symbol, market: rows[i].market, side: "call", tenor: 15, strike: rows[i].close, notional_cents: 1000000,
      premium_cents: 40000, sigma: rows[i].sigma, expiry_date: "2026-12-20", opened_at: "2026-12-08T02:00:00Z" });
    quotes[rows[i].symbol].price = rows[i].close * 1.12;
  }
  const calls = [];
  const runtime = { ok: true, enabled: true, as_of: now.toISOString(), open_markets: ["CN", "HK"], total: 40, batch_size: 40, rotate: false, trade_probability: 1, max_place_per_tick: 40, bots };
  const mk = (b) => new Request("https://example.test/run_bots", {
    method: "POST",
    headers: { Authorization: "Bearer " + Buffer.from("x").toString("base64"), "Content-Type": "application/json" },
    body: JSON.stringify(b),
  });
  const token = "x." + Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url") + ".x";
  const req = (b) => new Request("https://example.test/run_bots", { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify(b) });
  void mk;
  const rpc = async (name, args) => { calls.push({ name, args }); if (name === "place_order") return { ok: true, account: { balance_cents: 1e9 } }; if (name === "close_position") return { ok: true, receive_cents: 1 }; return runtime; };
  const res = await handleRunBots(req({ as_of: now.toISOString(), all: true }), { runtime, universe: rows, quotes, positions, rpc });
  const out = await res.json();
  assert.equal(out.ok, true);
  assert.ok(out.placed >= 10 && out.placed <= 40, "placed " + out.placed);
  assert.ok(out.distinct_symbols >= Math.floor(out.placed * 0.7), "distinct " + out.distinct_symbols + "/" + out.placed);
  assert.ok(out.closed >= 1 && out.closed <= 15, "closed " + out.closed);
  assert.equal(calls.filter((c) => c.name === "place_order").length, out.placed);
  assert.equal(calls.filter((c) => c.name === "close_position").length, out.closed);
  assert.ok(out.orders.every((o) => ["CN", "HK"].includes(o.market)));
  // dry run places nothing
  calls.length = 0;
  const dry = await (await handleRunBots(req({ as_of: now.toISOString(), all: true, dry_run: true }), { runtime, universe: rows, quotes, positions, rpc })).json();
  assert.equal(dry.dry_run, true);
  assert.equal(calls.filter((c) => c.name === "place_order" || c.name === "close_position").length, 0);
  // switch off / closed markets
  const off = await (await handleRunBots(req({ as_of: now.toISOString() }), { runtime: Object.assign({}, runtime, { enabled: false }), universe: rows, quotes, positions, rpc })).json();
  assert.equal(off.skipped, "bots_disabled");
  const shut = await (await handleRunBots(req({ as_of: now.toISOString() }), { runtime: Object.assign({}, runtime, { open_markets: [] }), universe: rows, quotes, positions, rpc })).json();
  assert.equal(shut.skipped, "markets_closed");
});
