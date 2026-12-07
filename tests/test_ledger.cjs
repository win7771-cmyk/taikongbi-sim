"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { wrap, fromPglite, applyMigrations } = require("../server/src/db");
const ledger = require("../server/src/ledger");
const orders = require("../server/src/orders");
const settle = require("../server/src/settle");
const T = require("../site/js/pricing.js");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");

async function freshDb() {
  const db = await fromPglite();
  await applyMigrations(db, MIGRATIONS_DIR);
  return db;
}

async function signup(db, email) {
  return ledger.ensureUser(db, { email, adminEmails: ["admin@example.com"] });
}

/** Sign up and swap the 10,000 USDT grant into TK, like a new customer would. */
async function user(db, email) {
  const a = await signup(db, email);
  const ex = await ledger.buyTk(db, a.profile.id, 10000);
  assert.equal(ex.ok, true);
  a.start = Number(ex.account.balance_cents);
  return a;
}

function symbolPrice(symbol, price) {
  return { [symbol]: price };
}

test("signup gives 10,000 simulated USDT and no TK; both identities hold", async () => {
  const db = await freshDb();
  const a = await signup(db, "a@example.com");
  assert.equal(Number(a.account.balance_cents), 0);
  assert.equal(Number(a.account.usdt_micros), ledger.SIGNUP_USDT_MICROS);
  assert.equal(a.created, true);
  const again = await signup(db, "A@example.com");
  assert.equal(again.created, false);
  assert.equal(again.profile.id, a.profile.id);
  const totals = await ledger.supplyTotals(db);
  assert.equal(totals.issued_cents, T.coinsToCents(T.INITIAL_SUPPLY_COINS));
  assert.equal(totals.minted_cents, 0);
  assert.equal(totals.burned_cents, 0);
  assert.equal(totals.treasury_cents, T.coinsToCents(T.INITIAL_SUPPLY_COINS));
  assert.equal(totals.ok, true);
  assert.equal(totals.usdt_ok, true);
});

test("two customers buy TK from treasury stock and still balance", async () => {
  const db = await freshDb();
  const a = await user(db, "a@example.com");
  const b = await user(db, "b@example.com");
  const totals = await ledger.supplyTotals(db);
  assert.equal(totals.issued_cents, T.coinsToCents(T.INITIAL_SUPPLY_COINS));
  assert.equal(totals.treasury_cents, T.coinsToCents(T.INITIAL_SUPPLY_COINS) - a.start - b.start);
  assert.ok(a.start > 0 && a.start < 1000000 * 100, "fee and premium mean slightly under 1,000,000");
  assert.ok(b.start < a.start, "the second buyer pays a higher premium");
  assert.equal(totals.ok, true);
  assert.equal(totals.usdt_ok, true);
});

test("opening a position burns the fee, escrows the premium, and keeps the identity", async () => {
  const db = await freshDb();
  const a = await user(db, "a@example.com");
  const strike = 100;
  const notional = 10000 * 100;
  const result = await orders.placeOrder(db, a.profile.id, {
    symbol: "600519.SS",
    side: "call",
    tenor: 15,
    notional_cents: notional,
  }, { priceBySymbol: symbolPrice("600519.SS", strike) });
  assert.equal(result.ok, true);
  const q = result.quote;
  assert.equal(q.feeCents, Math.round(0.002 * notional));
  assert.equal(q.premiumCents, Math.round(T.premiumRate(result.position.sigma, 15) * notional));
  assert.equal(Number(result.account.balance_cents), a.start - q.totalCents);
  assert.equal(Number(result.account.escrow_cents), q.premiumCents);
  const totals = await ledger.supplyTotals(db);
  assert.equal(totals.burned_cents, q.feeCents);
  assert.equal(totals.circulating_cents, T.coinsToCents(T.INITIAL_SUPPLY_COINS) - q.feeCents);
  assert.equal(totals.usdt_ok, true);
  assert.equal(totals.ok, true);
  assert.equal(totals.balance_cents + totals.escrow_cents, totals.circulating_cents);
});

test("settlement profit mints the net gain", async () => {
  const db = await freshDb();
  const a = await user(db, "a@example.com");
  const strike = 100;
  const notional = 10000 * 100;
  const opened = await orders.placeOrder(db, a.profile.id, {
    symbol: "600519.SS",
    side: "call",
    tenor: 15,
    notional_cents: notional,
  }, { priceBySymbol: symbolPrice("600519.SS", strike) });
  const settlePx = 110;
  const out = await settle.settleExpired(db, {
    asOf: opened.position.expiry_date,
    priceBySymbol: symbolPrice("600519.SS", settlePx),
  });
  assert.equal(out.results.length, 1);
  assert.equal(out.results[0].ok, true);
  const payoff = T.payoffCents("call", strike, settlePx, notional);
  const pnl = payoff - opened.quote.premiumCents;
  assert.ok(pnl > 0);
  assert.equal(out.results[0].pnl_cents, pnl);
  assert.equal(out.results[0].minted_cents, pnl);
  const totals = await ledger.supplyTotals(db);
  const account = await ledger.getAccount(db, a.profile.id);
  assert.equal(Number(account.escrow_cents), 0);
  assert.equal(Number(account.balance_cents), a.start - opened.quote.totalCents + payoff);
  assert.equal(totals.issued_cents, T.coinsToCents(T.INITIAL_SUPPLY_COINS));
  assert.equal(totals.minted_cents, pnl);
  assert.equal(totals.burned_cents, opened.quote.feeCents);
  assert.equal(totals.ok, true);
});

test("settlement at the strike burns the premium (loss)", async () => {
  const db = await freshDb();
  const a = await user(db, "a@example.com");
  const strike = 100;
  const notional = 50000 * 100;
  const opened = await orders.placeOrder(db, a.profile.id, {
    symbol: "600519.SS",
    side: "put",
    tenor: 30,
    notional_cents: notional,
  }, { priceBySymbol: symbolPrice("600519.SS", strike) });
  const out = await settle.settleExpired(db, {
    asOf: opened.position.expiry_date,
    priceBySymbol: symbolPrice("600519.SS", strike),
  });
  assert.equal(out.results[0].ok, true);
  assert.equal(out.results[0].payoff_cents, 0);
  assert.equal(out.results[0].burned_cents, opened.quote.premiumCents);
  const totals = await ledger.supplyTotals(db);
  const account = await ledger.getAccount(db, a.profile.id);
  assert.equal(Number(account.escrow_cents), 0);
  assert.equal(Number(account.balance_cents), a.start - opened.quote.totalCents);
  assert.equal(totals.burned_cents, opened.quote.feeCents + opened.quote.premiumCents);
  assert.equal(totals.ok, true);
});

test("insufficient balance is rejected and leaves the ledger untouched", async () => {
  const db = await freshDb();
  const a = await user(db, "a@example.com");
  await assert.rejects(
    () => orders.placeOrder(db, a.profile.id, {
      symbol: "600519.SS",
      side: "call",
      tenor: 15,
      notional_cents: 100000000 * 100,
    }, { priceBySymbol: symbolPrice("600519.SS", 100) }),
    (err) => err.message === "余额不足"
  );
  const totals = await ledger.supplyTotals(db);
  assert.equal(totals.issued_cents, T.coinsToCents(T.INITIAL_SUPPLY_COINS));
  assert.equal(totals.burned_cents, 0);
  assert.equal(totals.ok, true);
  const positions = await ledger.listPositions(db, a.profile.id);
  assert.equal(positions.length, 0);
});

test("append-only ledger rejects updates and deletes", async () => {
  const db = await freshDb();
  await user(db, "a@example.com");
  await assert.rejects(() => db.query("UPDATE app.ledger_entries SET note = 'x'"), /append-only/);
  await assert.rejects(() => db.query("DELETE FROM app.ledger_entries"), /append-only/);
});

test("row-level security hides another client's rows from a user role", async () => {
  const db = await freshDb();
  const a = await user(db, "a@example.com");
  const b = await user(db, "b@example.com");
  await db.query("CREATE ROLE tkb_reader NOLOGIN");
  await db.query("GRANT USAGE ON SCHEMA app TO tkb_reader");
  await db.query("GRANT SELECT ON ALL TABLES IN SCHEMA app TO tkb_reader");
  await db.query("GRANT SELECT ON app.supply_totals TO tkb_reader");

  async function asUser(userId, sql, params) {
    return db.tx(async (t) => {
      await t.query("SET LOCAL ROLE tkb_reader");
      await t.query("SELECT set_config('app.user_id', $1, true)", [userId]);
      return t.query(sql, params);
    });
  }

  const seen = await asUser(a.profile.id, "SELECT email FROM app.profiles ORDER BY email");
  assert.deepEqual(seen.rows.map((r) => r.email), ["a@example.com"]);

  const otherAcct = await asUser(
    a.profile.id,
    "SELECT user_id FROM app.accounts WHERE user_id = $1",
    [b.profile.id]
  );
  assert.equal(otherAcct.rows.length, 0);

  const own = await asUser(a.profile.id, "SELECT user_id FROM app.accounts");
  assert.equal(own.rows.length, 1);
  assert.equal(own.rows[0].user_id, a.profile.id);

  const snapshotsWithoutUser = await db.tx(async (t) => {
    await t.query("SET LOCAL ROLE tkb_reader");
    await t.query("SELECT set_config('app.user_id', '', true)");
    return t.query("SELECT count(*)::int AS n FROM app.price_snapshots");
  });
  assert.equal(snapshotsWithoutUser.rows[0].n, 0);
});
