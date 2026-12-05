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
  assert.equal(Number(data.totals.issued_cents), ledger.SIGNUP_CENTS * 2);
});
