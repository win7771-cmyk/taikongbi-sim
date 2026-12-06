"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { fromPglite, applyMigrations } = require("../server/src/db");
const ledger = require("../server/src/ledger");
const T = require("../site/js/pricing.js");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");

async function freshDb() {
  const db = await fromPglite();
  await applyMigrations(db, MIGRATIONS_DIR);
  return db;
}

test("SQL quote_cents and payoff_cents match the JavaScript formula", async () => {
  const db = await freshDb();
  const sigmas = [0.15, 0.24, 0.4, 0.8, 1.2];
  const notionals = [10000 * 100, 50000 * 100, 12345 * 100];
  for (const sigma of sigmas) {
    for (const tenor of [15, 30]) {
      for (const notional of notionals) {
        const { rows } = await db.query("SELECT app.quote_cents($1, $2, $3) AS r", [sigma, tenor, notional]);
        const sql = typeof rows[0].r === "string" ? JSON.parse(rows[0].r) : rows[0].r;
        const js = T.quoteCents(sigma, tenor, notional);
        assert.equal(Number(sql.premium_cents), js.premiumCents, "premium " + sigma + " " + tenor);
        assert.equal(Number(sql.fee_cents), js.feeCents);
        assert.equal(Number(sql.total_cents), js.totalCents);
      }
    }
  }
  const { rows } = await db.query("SELECT app.payoff_cents('call', 100, 110, 1000000) AS c");
  assert.equal(Number(rows[0].c), T.payoffCents("call", 100, 110, 1000000));
  const put = await db.query("SELECT app.payoff_cents('put', 100, 90, 1000000) AS c");
  assert.equal(Number(put.rows[0].c), T.payoffCents("put", 100, 90, 1000000));
});

test("SQL ensure/place/settle keep the supply identity", async () => {
  const db = await freshDb();
  const a = await ledger.ensureUser(db, { email: "sql@example.com" });
  const notional = 10000 * 100;
  const strike = 100;
  const sigma = 0.24;
  const quote = T.quoteCents(sigma, 15, notional);
  const placed = await db.query("SELECT app.place_order($1, $2::jsonb) AS r", [
    a.profile.id,
    JSON.stringify({
      symbol: "600519.SS",
      name: "贵州茅台",
      market: "CN",
      side: "call",
      tenor: 15,
      notional_cents: notional,
      strike,
      sigma,
      sigma_source: "test",
      price: strike,
      price_source: "test",
      opened_on: "2026-01-01",
      expiry_date: "2026-01-16",
    }),
  ]);
  const r = ledger.asObj(placed.rows[0].r);
  assert.equal(Number(r.quote.premium_cents), quote.premiumCents);
  let totals = await ledger.supplyTotals(db);
  assert.equal(totals.ok, true);
  assert.equal(totals.burned_cents, quote.feeCents);

  const settled = await db.query("SELECT app.settle_position($1, $2::jsonb) AS r", [
    r.position.id,
    JSON.stringify({ price: 110, settle_date: "2026-01-16", how: "test", source: "test" }),
  ]);
  const s = ledger.asObj(settled.rows[0].r);
  const payoff = T.payoffCents("call", 100, 110, notional);
  assert.equal(Number(s.payoff_cents), payoff);
  assert.equal(Number(s.pnl_cents), payoff - quote.premiumCents);
  totals = await ledger.supplyTotals(db);
  assert.equal(totals.ok, true);
});

test("SQL place_order rejects a bad expected_price and does not write", async () => {
  const db = await freshDb();
  const a = await ledger.ensureUser(db, { email: "price@example.com" });
  await assert.rejects(
    () => db.query("SELECT app.place_order($1, $2::jsonb) AS r", [
      a.profile.id,
      JSON.stringify({
        symbol: "600519.SS", name: "贵州茅台", market: "CN", side: "call", tenor: 15,
        notional_cents: 10000 * 100, strike: 200, sigma: 0.24, price: 200,
        expected_price: 100, opened_on: "2026-01-01", expiry_date: "2026-01-16",
      }),
    ]),
    /价格已更新/
  );
  const positions = await ledger.listPositions(db, a.profile.id);
  assert.equal(positions.length, 0);
});

test("leaderboard and admin overview after two signups", async () => {
  const db = await freshDb();
  await ledger.ensureUser(db, { email: "a@example.com", displayName: "甲" });
  await ledger.ensureUser(db, { email: "bot@example.com", displayName: "机器人甲", isBot: true });
  const board = await ledger.leaderboard(db);
  assert.equal(board.length, 2);
  assert.ok(board[0].place >= 1);
  assert.ok(board.some((r) => r.display_name === "机器人甲" && r.is_bot));
  const overview = (await db.query("SELECT app.admin_overview() AS r")).rows[0].r;
  const data = ledger.asObj(overview);
  assert.equal((data.clients || []).length, 2);
  assert.equal(Number(data.totals.issued_cents), 1000000000000);
});

test("SQL market_is_open follows cash hours, weekends and holidays", async () => {
  const db = await freshDb();
  async function open(market, iso) {
    const { rows } = await db.query("SELECT app.market_is_open($1, $2::timestamptz) AS o", [market, iso]);
    return !!rows[0].o;
  }
  // Monday 2026-12-07 09:30 Beijing = 01:30 UTC
  assert.equal(await open("CN", "2026-12-07T01:30:00Z"), true);
  assert.equal(await open("HK", "2026-12-07T01:30:00Z"), true);
  assert.equal(await open("CN", "2026-12-07T01:29:00Z"), false);
  assert.equal(await open("CN", "2026-12-07T03:30:00Z"), false); // 11:30 close, lunch
  assert.equal(await open("CN", "2026-12-07T05:00:00Z"), true); // 13:00
  assert.equal(await open("CN", "2026-12-07T07:00:00Z"), false); // 15:00 close
  assert.equal(await open("CN", "2026-12-06T01:30:00Z"), false); // Sunday
  assert.equal(await open("CN", "2026-01-01T01:30:00Z"), false); // CN holiday
  // US before 23/5: Monday 09:30 ET winter = 14:30 UTC
  assert.equal(await open("US", "2026-12-07T14:30:00Z"), true);
  // 23/5 starts 2026-12-07T02:00:00Z; 02:30 UTC is 21:30 ET Sunday night / Monday morning Beijing
  assert.equal(await open("US", "2026-12-07T02:30:00Z"), true);
  // Saturday afternoon ET still closed
  assert.equal(await open("US", "2026-12-05T18:00:00Z"), false);
});

test("SQL ensure_bots creates 300 marked bot accounts without minting twice", async () => {
  const db = await freshDb();
  const first = await db.query("SELECT app.ensure_bots() AS r");
  const a = ledger.asObj(first.rows[0].r);
  assert.equal(a.ok, true);
  assert.equal(Number(a.created), 300);
  const second = await db.query("SELECT app.ensure_bots() AS r");
  const b = ledger.asObj(second.rows[0].r);
  assert.equal(Number(b.created), 0);
  assert.equal(Number(b.existing), 300);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM app.profiles WHERE is_bot");
  assert.equal(rows[0].n, 300);
  const board = await db.query("SELECT app.leaderboard() AS r");
  const list = ledger.asObj(board.rows[0].r);
  const bots = list.filter((r) => r.is_bot);
  assert.equal(bots.length, 300);
  assert.ok(bots.every((r) => r.display_name && r.group_place >= 1 && r.place >= 1));
  const enabled = await db.query("SELECT app.bots_are_enabled() AS e, app.set_bots_enabled(false) AS off");
  assert.equal(!!enabled.rows[0].e, true);
  const after = await db.query("SELECT app.bots_are_enabled() AS e");
  assert.equal(!!after.rows[0].e, false);
  await db.query("SELECT app.set_bots_enabled(true)");
  const totals = await ledger.supplyTotals(db);
  assert.equal(totals.ok, true);
  assert.equal(Number(totals.issued_cents), 1000000000000);
  assert.equal(Number(totals.treasury_cents), 1000000000000 - 300 * 100000000);
  assert.equal(!!totals.ok, true);
});

test("SQL bot_runtime pages the roster and leaderboard has combined and group ranks", async () => {
  const db = await freshDb();
  await db.query("SELECT app.ensure_bots()");
  const human = await ledger.ensureUser(db, { email: "rankme@example.com" });
  const page = await db.query("SELECT app.bot_runtime(now(), 30, 30) AS r");
  const runtime = ledger.asObj(page.rows[0].r);
  assert.equal(runtime.ok, true);
  assert.equal(Number(runtime.total), 300);
  assert.equal(Number(runtime.offset), 30);
  assert.equal((runtime.bots || []).length, 30);
  const meta = await db.query("SELECT app.bot_runtime(now(), 0, 0) AS r");
  const head = ledger.asObj(meta.rows[0].r);
  assert.equal(Number(head.total), 300);
  assert.equal((head.bots || []).length, 0);
  const board = ledger.asObj((await db.query("SELECT app.leaderboard() AS r")).rows[0].r);
  const me = board.find((r) => r.id === human.profile.id);
  assert.ok(me);
  assert.equal(!!me.is_bot, false);
  assert.equal(Number(me.group_place), 1);
  assert.ok(Number(me.place) >= 1 && Number(me.place) <= 301);
  const bots = board.filter((r) => r.is_bot).sort((a, b) => a.group_place - b.group_place);
  assert.equal(bots.length, 300);
  assert.equal(Number(bots[0].group_place), 1);
  assert.equal(Number(bots[299].group_place), 300);
});

test("fixed issuance stays 10 billion and the treasury cannot go negative", async () => {
  const db = await freshDb();
  const a = await ledger.ensureUser(db, { email: "cap@example.com" });
  const totals = await ledger.supplyTotals(db);
  assert.equal(totals.issued_cents, 1000000000000);
  assert.equal(totals.ok, true);
  assert.ok(totals.treasury_cents >= 0);
  // Debiting more than the treasury has must fail and leave balances unchanged.
  const before = await db.query("SELECT balance_cents FROM app.accounts WHERE user_id = app.treasury_user_id()");
  const treasuryBefore = Number(before.rows[0].balance_cents);
  await assert.rejects(
    () => db.query(
      "UPDATE app.accounts SET balance_cents = balance_cents - $1 WHERE user_id = app.treasury_user_id()",
      [treasuryBefore + 1]
    ),
    /check|violat|不足|负/i
  );
  const after = await db.query("SELECT balance_cents FROM app.accounts WHERE user_id = app.treasury_user_id()");
  assert.equal(Number(after.rows[0].balance_cents), treasuryBefore);
  assert.equal(!!(await db.query("SELECT app.supply_identity_ok() AS ok")).rows[0].ok, true);
  const board = ledger.asObj((await db.query("SELECT app.leaderboard() AS r")).rows[0].r);
  assert.ok(board.every((row) => row.display_name !== "系统库存"));
});
