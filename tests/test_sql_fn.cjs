"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { fromPglite, applyMigrations } = require("../server/src/db");
const ledger = require("../server/src/ledger");
const T = require("../site/js/pricing.js");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");

/** New account (10,000 USDT) that swaps the whole grant into TK. */
async function funded(db, opts) {
  const a = await ledger.ensureUser(db, opts);
  const ex = await ledger.buyTk(db, a.profile.id, 10000);
  assert.equal(ex.ok, true);
  a.start = Number(ex.account.balance_cents);
  return a;
}

// Older tests check the ledger rules with no issuance spread and no option risk limits;
// T-11 tests pass { t11: true } to keep the shipped defaults (1 % spread, limits on).
async function freshDb(opts) {
  const db = await fromPglite();
  await applyMigrations(db, MIGRATIONS_DIR);
  if (!(opts && opts.t11)) {
    await db.query("UPDATE app.settings SET value = 'false' WHERE key = 'risk_limits_enabled'");
    await db.query("UPDATE app.settings SET value = '0' WHERE key = 'tk_issue_spread'");
  }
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
  const a = await funded(db, { email: "sql@example.com" });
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
  assert.equal(Number(data.totals.issued_cents), 100000000000);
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
  const list = ledger.parseLeaderboard(board.rows[0].r).rows;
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
  assert.equal(Number(totals.issued_cents), 100000000000);
  assert.equal(Number(totals.treasury_cents), 100000000000);
  const usdt = (await db.query("SELECT count(*)::int AS n FROM app.accounts a JOIN app.profiles p ON p.id = a.user_id WHERE p.is_bot AND a.usdt_micros = 10000000000 AND a.balance_cents = 0")).rows[0].n;
  assert.equal(usdt, 300);
  assert.equal(!!(await db.query("SELECT app.usdt_identity_ok() AS ok")).rows[0].ok, true);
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
  const board = ledger.parseLeaderboard((await db.query("SELECT app.leaderboard() AS r")).rows[0].r).rows;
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

test("fixed issuance stays 1 billion and the treasury cannot go negative", async () => {
  const db = await freshDb();
  const a = await ledger.ensureUser(db, { email: "cap@example.com" });
  const totals = await ledger.supplyTotals(db);
  assert.equal(totals.issued_cents, 100000000000);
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
  const board = ledger.parseLeaderboard((await db.query("SELECT app.leaderboard() AS r")).rows[0].r).rows;
  assert.ok(board.every((row) => row.display_name !== "系统库存"));
});

async function placeTestOrder(db, userId, extra) {
  const placed = await db.query("SELECT app.place_order($1, $2::jsonb) AS r", [
    userId,
    JSON.stringify(Object.assign({
      symbol: "600519.SS", name: "贵州茅台", market: "CN", side: "call", tenor: 30,
      notional_cents: 300000 * 100, strike: 100, sigma: 0.3, sigma_source: "test",
      price: 100, price_source: "test", opened_on: "2026-12-07", expiry_date: "2027-01-06",
    }, extra || {})),
  ]);
  return ledger.asObj(placed.rows[0].r).position;
}

test("SQL mark_cents matches pricing.js markCents", async () => {
  const db = await freshDb();
  for (const side of ["call", "put"]) {
    for (const spot of [80, 97.3, 100, 104.2, 130]) {
      for (const days of [0, 1, 14, 30]) {
        for (const sigma of [0.15, 0.3, 0.9]) {
          const pos = { side, strike: 100, notional_cents: 300000 * 100, expiry_date: T.addDays("2026-12-07", days) };
          const js = T.markCents(pos, spot, sigma, "2026-12-07");
          const { rows } = await db.query("SELECT app.mark_cents($1, 100, 30000000, $2, $3, $4) AS v", [side, spot, sigma, days]);
          assert.equal(Number(rows[0].v), js, side + " " + spot + " " + days + " " + sigma);
        }
      }
    }
  }
});

test("SQL close_position: owner-only, open market, fresh tick, idempotent, identity holds", async () => {
  const db = await freshDb();
  const a = await funded(db, { email: "close@example.com" });
  const b = await funded(db, { email: "other@example.com" });
  const pos = await placeTestOrder(db, a.profile.id);
  const openAt = "2026-12-08T02:00:00Z"; // Tuesday 10:00 Beijing, CN open
  const close = { price: 104, sigma: 0.3, tick_time: openAt, as_of: openAt, source: "test" };
  const call = (uid, body) => db.query("SELECT app.close_position($1, $2, $3::jsonb) AS r", [uid, pos.id, JSON.stringify(body)]);

  await assert.rejects(() => call(b.profile.id, close), /持仓不存在/);
  await assert.rejects(() => call(a.profile.id, Object.assign({}, close, { as_of: "2026-12-06T02:00:00Z", tick_time: "2026-12-06T02:00:00Z" })), /休市中，开盘后可平仓/);
  await assert.rejects(() => call(a.profile.id, Object.assign({}, close, { tick_time: "2026-12-08T01:00:00Z" })), /行情不是最新的/);
  await assert.rejects(() => call(a.profile.id, Object.assign({}, close, { expected_receive_cents: 1 })), /价格已更新/);

  const before = await ledger.supplyTotals(db);
  const r = ledger.asObj((await call(a.profile.id, close)).rows[0].r);
  const js = T.closeQuote(Object.assign({}, pos, { strike: 100 }), 104, 0.3, "2026-12-08");
  assert.equal(Number(r.value_cents), js.value_cents);
  assert.equal(Number(r.fee_cents), js.fee_cents);
  assert.equal(Number(r.fee_cents), 60000); // 0.2% × 300,000
  assert.equal(Number(r.receive_cents), js.receive_cents);
  assert.equal(Number(r.pnl_cents), js.receive_cents - Number(pos.premium_cents));
  assert.equal(r.position.close_type, "early");
  assert.equal(r.position.status, "settled");
  const after = await ledger.supplyTotals(db);
  assert.equal(after.ok, true);
  assert.equal(after.burned_cents - before.burned_cents, Number(r.burned_cents));
  assert.equal(after.minted_cents - before.minted_cents, Number(r.minted_cents));
  const acct = (await db.query("SELECT balance_cents, escrow_cents FROM app.accounts WHERE user_id = $1", [a.profile.id])).rows[0];
  assert.equal(Number(acct.escrow_cents), 0);

  const entries = Number((await db.query("SELECT count(*) AS n FROM app.ledger_entries")).rows[0].n);
  const again = ledger.asObj((await call(a.profile.id, close)).rows[0].r);
  assert.equal(again.already, true);
  assert.equal(Number(again.receive_cents), Number(r.receive_cents));
  assert.equal(Number((await db.query("SELECT count(*) AS n FROM app.ledger_entries")).rows[0].n), entries);
  const acct2 = (await db.query("SELECT balance_cents FROM app.accounts WHERE user_id = $1", [a.profile.id])).rows[0];
  assert.equal(Number(acct2.balance_cents), Number(acct.balance_cents));
});

test("SQL close_position below premium burns the shortfall; expiry settle tags close_type", async () => {
  const db = await freshDb();
  const a = await funded(db, { email: "loss@example.com" });
  const pos = await placeTestOrder(db, a.profile.id, { side: "put" });
  const at = "2026-12-08T02:00:00Z";
  const r = ledger.asObj((await db.query("SELECT app.close_position($1, $2, $3::jsonb) AS r", [
    a.profile.id, pos.id, JSON.stringify({ price: 130, sigma: 0.3, tick_time: at, as_of: at }),
  ])).rows[0].r);
  assert.ok(Number(r.value_cents) < Number(pos.premium_cents));
  assert.equal(Number(r.minted_cents), 0);
  assert.equal(Number(r.receive_cents) >= 0, true);
  assert.equal((await ledger.supplyTotals(db)).ok, true);

  const p2 = await placeTestOrder(db, a.profile.id, { tenor: 15, expiry_date: "2026-12-22" });
  const s = ledger.asObj((await db.query("SELECT app.settle_position($1, $2::jsonb) AS r", [p2.id, JSON.stringify({ price: 101, settle_date: "2026-12-22" })])).rows[0].r);
  assert.equal(s.position.close_type, "expiry");
});

test("http_post_service and cron wrappers do not raise when pg_net is missing", async () => {
  const db = await freshDb();
  const def = (await db.query("SELECT pg_get_functiondef('app.http_post_service(text)'::regprocedure) AS d")).rows[0].d;
  assert.equal(/url := text/.test(def), false);
  assert.equal(/to_regprocedure\('net\.http_post\(url/.test(def), false);
  const ids = [];
  for (const q of [
    "SELECT app.http_post_service('bots_run_url') AS r",
    "SELECT app.invoke_run_bots() AS r",
    "SELECT app.invoke_keep_alive() AS r",
    "SELECT app.invoke_settle() AS r",
  ]) {
    const { rows } = await db.query(q);
    ids.push(rows[0].r);
  }
  assert.ok(ids.every((v) => v == null), "expected NULL without pg_net, got " + JSON.stringify(ids));
});

test("leaderboard ranks by mark-to-market equity valued in USDT", async () => {
  const db = await freshDb();
  const trader = await funded(db, { email: "trader@example.com", displayName: "有持仓" });
  const idle = await funded(db, { email: "idle@example.com", displayName: "未下单" });
  const cash = await ledger.ensureUser(db, { email: "cash@example.com", displayName: "只拿 USDT" });
  const pos = await placeTestOrder(db, trader.profile.id, {
    tenor: 30, expiry_date: "2027-01-06", strike: 100, sigma: 0.3, notional_cents: 100000 * 100,
  });
  const base = async () => Number(ledger.asObj((await db.query("SELECT app.tk_state() AS r")).rows[0].r).base_price);
  const usdtOf = (tkCents, b, usdt) => Math.round(tkCents * b * 10000) + (usdt || 0);
  // Without a quote, mark falls back to the escrowed premium.
  let payload = ledger.parseLeaderboard((await db.query("SELECT app.leaderboard() AS r")).rows[0].r);
  assert.equal(payload.meta.unit, "usdt");
  let b0 = await base();
  let rows = payload.rows;
  const idleRow = rows.find((r) => r.id === idle.profile.id);
  const tradeRow = rows.find((r) => r.id === trader.profile.id);
  const cashRow = rows.find((r) => r.id === cash.profile.id);
  assert.equal(Number(cashRow.equity_usdt_micros), 10000 * 1e6);
  assert.equal(Number(cashRow.pnl_usdt_micros), 0);
  assert.equal(Number(idleRow.equity_cents), idle.start);
  assert.ok(Math.abs(Number(idleRow.equity_usdt_micros) - usdtOf(idle.start, b0)) <= 1);
  assert.equal(Number(idleRow.pnl_usdt_micros), Number(idleRow.equity_usdt_micros) - 10000 * 1e6);
  assert.equal(Number(tradeRow.open_positions), 1);
  assert.equal(Number(tradeRow.equity_cents), trader.start - Number(pos.fee_cents));
  assert.ok(Math.abs(Number(tradeRow.equity_usdt_micros) - usdtOf(trader.start - Number(pos.fee_cents), b0)) <= 1);
  assert.ok(Number(tradeRow.equity_cents) < trader.start, "paid a fee");

  // A high spot makes the call valuable; trader should outrank everyone.
  const up = await db.query("SELECT app.upsert_mark_quotes($1::jsonb) AS r", [JSON.stringify([
    { symbol: "600519.SS", market: "CN", price: 130, source: "test" },
  ])]);
  assert.equal(ledger.asObj(up.rows[0].r).ok, true);
  const today = (await db.query("SELECT app.today_beijing()::text AS d")).rows[0].d;
  const sigmaRow = await db.query(
    "SELECT COALESCE((SELECT NULLIF(sigma, 0) FROM app.universe WHERE symbol = '600519.SS'), $1::numeric) AS s",
    [pos.sigma]
  );
  const sigma = Number(sigmaRow.rows[0].s);
  const quote = T.closeQuote(Object.assign({}, pos, { strike: 100, expiry_date: "2027-01-06" }), 130, sigma, today);
  payload = ledger.parseLeaderboard((await db.query("SELECT app.leaderboard() AS r")).rows[0].r);
  rows = payload.rows;
  const t2 = rows.find((r) => r.id === trader.profile.id);
  const i2 = rows.find((r) => r.id === idle.profile.id);
  const tkEq = trader.start - Number(pos.fee_cents) - Number(pos.premium_cents) + quote.value_cents;
  assert.equal(Number(t2.mark_cents), quote.value_cents);
  assert.equal(Number(t2.equity_cents), tkEq);
  assert.ok(Math.abs(Number(t2.equity_usdt_micros) - usdtOf(tkEq, b0)) <= 1);
  assert.equal(Number(t2.floating_pnl_cents), quote.value_cents - Number(pos.premium_cents));
  assert.equal(Number(t2.place), 1, "in-the-money trader should rank first");
  assert.ok(Number(t2.place) < Number(i2.place));
  assert.equal((await ledger.supplyTotals(db)).ok, true);
  const acct = (await db.query("SELECT balance_cents, escrow_cents FROM app.accounts WHERE user_id = $1", [trader.profile.id])).rows[0];
  assert.equal(Number(acct.balance_cents) + Number(acct.escrow_cents) + Number(pos.fee_cents), trader.start);
});

test("SQL bot_universe gives history returns and bot_open_positions lists only bot positions", async () => {
  const db = await freshDb();
  await db.query("SELECT app.ensure_bots()");
  const today = (await db.query("SELECT app.today_beijing()::text AS d")).rows[0].d;
  await db.query(
    "INSERT INTO app.universe (symbol, market, name, close, prev_close, sigma, active, rank) VALUES ('TST1','US','测试一',121,120,0.4,true,1), ('OFF1','US','停用',10,10,0.4,false,2) ON CONFLICT (symbol) DO UPDATE SET close = EXCLUDED.close, prev_close = EXCLUDED.prev_close, sigma = EXCLUDED.sigma, active = EXCLUDED.active"
  );
  for (let i = 0; i < 25; i++) {
    await db.query(
      "INSERT INTO app.universe_daily (symbol, d, market, close) VALUES ('TST1', ($1::date - $2::int), 'US', $3) ON CONFLICT DO NOTHING",
      [today, i, 121 - i]
    );
  }
  const uni = ledger.asObj((await db.query("SELECT app.bot_universe() AS r")).rows[0].r);
  const t = uni.find((u) => u.symbol === "TST1");
  assert.ok(t, "active stock listed");
  assert.ok(!uni.some((u) => u.symbol === "OFF1"), "inactive stock hidden");
  assert.ok(Math.abs(Number(t.r5) - (121 / 116 - 1)) < 1e-4);
  assert.ok(Math.abs(Number(t.r20) - (121 / 101 - 1)) < 1e-4);

  const botUser = (await db.query("SELECT app.bot_user_id('bot01') AS u")).rows[0].u;
  assert.equal((await ledger.buyTk(db, botUser, 10000)).ok, true);
  const human = await funded(db, { email: "human-pos@example.com" });
  const ex = { symbol: "TST1", name: "测试一", market: "US", sigma: 0.4, price: 121, strike: 121 };
  await placeTestOrder(db, botUser, ex);
  await placeTestOrder(db, human.profile.id, ex);
  const open = ledger.asObj((await db.query("SELECT app.bot_open_positions() AS r")).rows[0].r);
  assert.equal(open.length, 1);
  assert.equal(open[0].bot_id, "bot01");
  assert.ok(open[0].style && open[0].premium_cents > 0 && open[0].user_id === botUser);
  assert.equal(!!(await db.query("SELECT app.supply_identity_ok() AS ok")).rows[0].ok, true);
});

// ---------------- USDT <-> TK exchange ----------------
const fs = require("fs");
const os = require("os");
const EX = require("../site/js/exchange.js");
const EXCHANGE_MIGRATION = "20261207160000_usdt_exchange.sql";

async function q1(db, sql, params) {
  const { rows } = await db.query(sql, params || []);
  return rows[0];
}
async function state(db) {
  return ledger.asObj((await q1(db, "SELECT app.tk_state() AS r")).r);
}
async function identities(db) {
  const r = await q1(db, "SELECT app.supply_identity_ok() AS s, app.usdt_identity_ok() AS u");
  return { supply: !!r.s, usdt: !!r.u };
}

test("exchange migration on a live-like book: legacy TK kept, base price starts at exactly 0.01", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tkb-mig-"));
  fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql") && f < EXCHANGE_MIGRATION)
    .forEach((f) => fs.copyFileSync(path.join(MIGRATIONS_DIR, f), path.join(dir, f)));
  const db = await fromPglite();
  await applyMigrations(db, dir);
  await db.query("SELECT app.ensure_bots()");
  const legacy = await ledger.ensureUser(db, { email: "legacy@example.com" });
  await placeTestOrder(db, legacy.profile.id);
  const before = (await q1(db, "SELECT balance_cents, escrow_cents FROM app.accounts WHERE user_id = $1", [legacy.profile.id]));
  const out = Number((await q1(db, "SELECT SUM(balance_cents + escrow_cents) AS n FROM app.accounts WHERE user_id <> app.treasury_user_id()")).n);
  assert.ok(out > 300 * 100000000 - 100000000, "301 legacy accounts hold ~301M TK");
  await db.raw.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, EXCHANGE_MIGRATION), "utf8"));
  const st = await state(db);
  assert.equal(Number(st.outstanding_cents), out);
  assert.equal(Number(st.reserve_micros), out * 100);
  assert.equal(Number(st.base_price), 0.01);
  assert.equal(Number(st.market_price), 0.01);
  const after = await q1(db, "SELECT balance_cents, escrow_cents, usdt_micros FROM app.accounts WHERE user_id = $1", [legacy.profile.id]);
  assert.equal(Number(after.balance_cents), Number(before.balance_cents));
  assert.equal(Number(after.escrow_cents), Number(before.escrow_cents));
  assert.equal(Number(after.usdt_micros), 0, "existing accounts get no USDT top-up");
  assert.deepEqual(await identities(db), { supply: true, usdt: true });
  // A new signup after the migration gets USDT and leaves the base price alone.
  const fresh = await ledger.ensureUser(db, { email: "after@example.com" });
  assert.equal(Number(fresh.account.balance_cents), 0);
  assert.equal(Number((await state(db)).base_price), 0.01);
  // The legacy account sells 1,000 TK at the market price; base rises by the fee it leaves behind.
  const sell = ledger.asObj((await q1(db, "SELECT app.tk_exchange($1, $2::jsonb) AS r", [legacy.profile.id, JSON.stringify({ side: "sell", tk_cents: 100000, request_id: "s1" })])).r);
  assert.equal(sell.ok, true);
  assert.ok(Number(sell.exchange.usdt_micros) > 9.7 * 1e6 && Number(sell.exchange.usdt_micros) < 10 * 1e6);
  assert.ok(Number((await state(db)).base_price) > 0.01);
  assert.deepEqual(await identities(db), { supply: true, usdt: true });
});

test("SQL tk_quote_calc matches site/js/exchange.js", async () => {
  const db = await freshDb();
  const cases = [];
  for (const side of ["buy", "sell"]) {
    for (const amount of side === "buy" ? [1e6, 123456789, 1e10, 5e10] : [10000, 99999999, 1e8, 5e9]) {
      for (const x of [-150000, -20000, 0, 3333.3, 80000]) {
        for (const [r, c] of [[3e13, 3e11], [3.1e13, 2.9e11], [1e9, 1e7]]) cases.push([side, amount, r, c, x]);
      }
    }
  }
  for (const [side, amount, r, c, x, sp] of cases.flatMap((k) => [k.concat(0), k.concat(0.01)])) {
    const sql = ledger.asObj((await q1(db, "SELECT app.tk_quote_calc($1, $2, $3, $4, $5, $6) AS r", [side, amount, r, c, x, sp])).r);
    const js = EX.quote(side, amount, r, c, x, sp);
    const tag = [side, amount, r, c, x, sp].join(" ");
    assert.equal(!!sql.floored, js.floored, "floored " + tag);
    if (side === "buy") assert.ok(Number(sql.avg_price) >= Number(sql.base_price) * (1 + sp) * (1 - 1e-12), "buy never below the issue price " + tag);
    assert.ok(Math.abs(Number(sql.tk_cents) - js.tk_cents) <= 1, "tk " + tag);
    assert.ok(Math.abs(Number(sql.usdt_micros) - js.usdt_micros) <= 1, "usdt " + tag);
    assert.equal(Number(sql.fee_micros), js.fee_micros, "fee " + tag);
    assert.ok(Math.abs(Number(sql.avg_price) / js.avg_price - 1) < 1e-12, "price " + tag);
    assert.ok(Math.abs(Number(sql.spot_after) / js.spot_after - 1) < 1e-12, "spot " + tag);
  }
  // Premium is capped at ±20 %, larger orders slip more, zero pressure means no premium.
  assert.ok(Math.abs(EX.premium(1e9)) <= 0.2 && Math.abs(EX.premium(-1e9)) <= 0.2);
  assert.equal(EX.premium(0), 0);
  const small = EX.quote("buy", 100e6, 3e13, 3e11, 0);
  const big = EX.quote("buy", 50000e6, 3e13, 3e11, 0);
  assert.ok(big.avg_premium > small.avg_premium && big.slippage > small.slippage);
  // Without fee and premium the base price would not move: R and C change in proportion.
  const r = 3e13, c = 3e11, u = 1000e6;
  const tk = u / (EX.basePrice(r, c) * 10000);
  assert.ok(Math.abs(EX.basePrice(r + u, c + tk) - EX.basePrice(r, c)) < 1e-15);
  // Pressure halves every two hours.
  assert.ok(Math.abs(EX.decay(1000, 0, 7200 * 1000) - 500) < 1e-9);
});

test("SQL tk_exchange: atomic buy/sell, idempotent, price protection, both identities, price history", async () => {
  const db = await freshDb();
  const a = await ledger.ensureUser(db, { email: "ex-a@example.com" });
  const b = await ledger.ensureUser(db, { email: "ex-b@example.com" });
  const call = async (uid, req) => ledger.asObj((await q1(db, "SELECT app.tk_exchange($1, $2::jsonb) AS r", [uid, JSON.stringify(req)])).r);
  const st0 = await state(db);
  assert.equal(Number(st0.base_price), 0.01);
  const pv = ledger.asObj((await q1(db, "SELECT app.tk_quote('buy', 10000000000) AS r")).r);
  const jsPv = EX.quoteFromMarket(pv.market, "buy", 10000e6, Date.parse(pv.market.as_of));
  assert.ok(Math.abs(jsPv.tk_cents - Number(pv.tk_cents)) <= 1);

  const stale = await call(a.profile.id, { side: "buy", usdt_micros: 10000e6, expected_price: Number(pv.avg_price) * 1.02, request_id: "a1" });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, "PRICE_CHANGED");
  assert.equal(Number((await q1(db, "SELECT count(*) AS n FROM app.tk_exchanges")).n), 0);

  const buy = await call(a.profile.id, { side: "buy", usdt_micros: 10000e6, expected_price: Number(pv.avg_price), request_id: "a1" });
  assert.equal(buy.ok, true);
  assert.equal(Number(buy.exchange.tk_cents), Number(pv.tk_cents));
  assert.equal(Number(buy.account.usdt_micros), 0);
  assert.equal(Number(buy.account.balance_cents), Number(pv.tk_cents));
  // fee 0.2 % + average premium ≈ 0.2 x tanh path → slightly under 1,000,000 TK
  assert.ok(Number(buy.exchange.tk_cents) < 1000000 * 100 && Number(buy.exchange.tk_cents) > 980000 * 100);
  const dup = await call(a.profile.id, { side: "buy", usdt_micros: 10000e6, request_id: "a1" });
  assert.equal(dup.duplicate, true);
  assert.equal(Number((await q1(db, "SELECT count(*) AS n FROM app.tk_exchanges")).n), 1);

  const st1 = await state(db);
  // Sole holder: all reserve backs a's TK, so base = 10,000 / TK held > 0.01 (fee + premium stayed in reserve).
  assert.ok(Number(st1.base_price) > 0.01);
  assert.ok(Number(st1.premium) > 0, "buying pushes the premium up");
  assert.ok(Number(st1.market_price) > Number(st1.base_price));

  await assert.rejects(() => call(b.profile.id, { side: "sell", tk_cents: 10000, request_id: "b0" }), /可用太空币不足/);
  await assert.rejects(() => call(b.profile.id, { side: "buy", usdt_micros: 20000e6, request_id: "b1" }), /USDT 余额不足/);
  await assert.rejects(() => call(b.profile.id, { side: "buy", usdt_micros: 1000, request_id: "b2" }), /至少兑换 1 USDT/);
  const bBuy = await call(b.profile.id, { side: "buy", usdt_micros: 5000e6, request_id: "b3" });
  assert.equal(bBuy.ok, true);
  assert.ok(Number(bBuy.exchange.avg_price) > Number(buy.exchange.avg_price), "second buyer pays more");

  const sell = await call(a.profile.id, { side: "sell", tk_cents: 500000 * 100, request_id: "a2" });
  assert.equal(sell.ok, true);
  const st2 = await state(db);
  assert.ok(Number(st2.pressure_usdt) < Number(st1.pressure_usdt) + 5000, "selling pulls the pressure down");
  assert.ok(Number(sell.exchange.fee_micros) > 0);
  assert.deepEqual(await identities(db), { supply: true, usdt: true });
  const u = await q1(db, "SELECT * FROM app.usdt_totals");
  assert.equal(Number(u.granted_micros), 20000e6);
  assert.equal(Number(u.granted_micros), Number(u.balances_micros) + Number(u.into_reserve_micros) - Number(u.out_of_reserve_micros));
  assert.equal(Number(u.reserve_micros), Number(u.into_reserve_micros) - Number(u.out_of_reserve_micros));
  const hist = Number((await q1(db, "SELECT count(*) AS n FROM app.tk_price_history WHERE source = 'exchange'")).n);
  assert.equal(hist, 3);
  const m = ledger.asObj((await q1(db, "SELECT app.tk_market(24) AS r")).r);
  assert.equal(m.ok, true);
  assert.ok(Array.isArray(m.history) && m.history.length >= 1);
  assert.equal(Number(m.volume.trades), 3);
  assert.equal(m.usdt_ok, true);
  assert.equal(m.supply_ok, true);
  // ledger rows are append-only for USDT too
  await assert.rejects(() => db.query("UPDATE app.usdt_ledger SET amount_micros = 0"), /append-only/);
});

test("exchange mints at the trade price only when treasury stock runs out; option P&L moves the base price", async () => {
  const db = await freshDb();
  const whale = await ledger.ensureUser(db, { email: "whale@example.com" });
  const buyer = await ledger.ensureUser(db, { email: "buyer@example.com" });
  const call = async (uid, req) => ledger.asObj((await q1(db, "SELECT app.tk_exchange($1, $2::jsonb) AS r", [uid, JSON.stringify(req)])).r);
  assert.equal((await call(whale.profile.id, { side: "buy", usdt_micros: 10000e6, request_id: "w" })).ok, true);
  // Pretend the treasury was sold out: move all but 100 TK of stock to the whale as a plain transfer (identity holds).
  const t = Number((await q1(db, "SELECT balance_cents FROM app.accounts WHERE user_id = app.treasury_user_id()")).balance_cents);
  await db.query("UPDATE app.accounts SET balance_cents = 10000 WHERE user_id = app.treasury_user_id()");
  await db.query("UPDATE app.accounts SET balance_cents = balance_cents + $1 WHERE user_id = $2", [t - 10000, whale.profile.id]);
  // ...and give the whale's extra TK reserve backing so the base price is unchanged by the test setup.
  await db.query("UPDATE app.tk_market_state SET reserve_micros = reserve_micros + $1, genesis_micros = genesis_micros + $1", [(t - 10000) * 100]);
  await db.query("INSERT INTO app.usdt_ledger (kind, amount_micros, note) VALUES ('reserve_genesis', $1, 'test backing')", [(t - 10000) * 100]);
  assert.deepEqual(await identities(db), { supply: true, usdt: true });
  const before = await state(db);
  const buy = await call(buyer.profile.id, { side: "buy", usdt_micros: 10000e6, request_id: "m" });
  assert.equal(buy.ok, true);
  assert.equal(Number(buy.exchange.minted_cents), Number(buy.exchange.tk_cents) - 10000);
  const mintRow = await q1(db, "SELECT sum(amount_cents) AS n FROM app.ledger_entries WHERE reason = 'exchange_mint'");
  assert.equal(Number(mintRow.n), Number(buy.exchange.minted_cents));
  const after = await state(db);
  assert.ok(Number(after.base_price) >= Number(before.base_price), "minting at the trade price never dilutes the base");
  assert.equal(Number(after.treasury_cents), 0);
  assert.deepEqual(await identities(db), { supply: true, usdt: true });

  // Option P&L: fee burn raises the base price, a profitable settlement (mint) lowers it.
  const b0 = Number((await state(db)).base_price);
  const pos = await placeTestOrder(db, buyer.profile.id, { notional_cents: 100000 * 100 });
  const b1 = Number((await state(db)).base_price);
  assert.ok(b1 > b0, "fee burned → base up");
  await db.query("SELECT app.settle_position($1, $2::jsonb)", [pos.id, JSON.stringify({ price: 150, settle_date: "2027-01-06" })]);
  const b2 = Number((await state(db)).base_price);
  assert.ok(b2 < b1, "client profit minted → base down");
  assert.deepEqual(await identities(db), { supply: true, usdt: true });
});

test("SQL bot_exchange_tick trades a little, within caps, and records price history", async () => {
  const db = await freshDb();
  await db.query("SELECT app.ensure_bots()");
  await db.query("SELECT setseed(0.42)");
  const dry = ledger.asObj((await q1(db, "SELECT app.bot_exchange_tick(60, true) AS r")).r);
  assert.equal(dry.ok, true);
  assert.equal(Number((await q1(db, "SELECT count(*) AS n FROM app.tk_exchanges")).n), 0);
  let total = 0;
  for (let i = 0; i < 4; i++) {
    const r = ledger.asObj((await q1(db, "SELECT app.bot_exchange_tick(40, false) AS r")).r);
    assert.equal(r.ok, true);
    assert.ok(Number(r.gross_usdt) <= 4000 + 1e-6);
    assert.ok(Math.abs(Number(r.net_usdt)) <= 2000 + 1e-6);
    total += Number(r.trades);
  }
  assert.ok(total > 0, "bots made some exchanges");
  const rows = await db.query("SELECT is_bot, usdt_micros, side FROM app.tk_exchanges");
  assert.ok(rows.rows.every((r) => r.is_bot));
  assert.ok(rows.rows.every((r) => Number(r.usdt_micros) <= 300e6 + 1));
  assert.ok(Number((await q1(db, "SELECT count(*) AS n FROM app.tk_price_history")).n) >= total);
  assert.deepEqual(await identities(db), { supply: true, usdt: true });
  const st = await state(db);
  assert.ok(Math.abs(Number(st.premium)) < 0.05, "a few ticks do not blow the price up");
  await db.query("SELECT app.set_bots_enabled(false)");
  const off = ledger.asObj((await q1(db, "SELECT app.bot_exchange_tick() AS r")).r);
  assert.equal(off.skipped, "bots_disabled");
});

// ---------------- T-11: issuance spread, option risk limits, market-like bots ----------------

test("T-11 issuance spread: buys pay base x 1.01 (x positive market premium; issue price is the floor), base rises, sells unchanged, toggle", async () => {
  const db = await freshDb({ t11: true });
  const a = await ledger.ensureUser(db, { email: "iss@example.com" });
  const s0 = await state(db);
  assert.equal(Number(s0.issue_spread), 0.01);
  const ex = ledger.asObj((await q1(db, "SELECT app.tk_exchange($1, $2::jsonb) AS r", [a.profile.id,
    JSON.stringify({ side: "buy", usdt_micros: 1000e6, request_id: "b1" })])).r);
  assert.equal(ex.ok, true);
  const q = ex.quote;
  const base0 = Number(s0.base_price);
  const avg = EX.avgPremium(Number(s0.pressure_usdt), 998);
  assert.ok(Math.abs(Number(q.avg_price) / (base0 * 1.01 * (1 + Math.max(avg, 0))) - 1) < 1e-12, "spread first, then market premium");
  assert.equal(Number(q.issue_spread), 0.01);
  assert.ok(Math.abs(Number(q.issue_price) / (base0 * 1.01) - 1) < 1e-12);
  assert.ok(Number(q.spread_micros) > 9.9e6, "about 1 % of 998 USDT above base stays in the reserve");
  const s1 = await state(db);
  assert.ok(Number(s1.base_price) > base0, "base price rises with a buy");
  assert.equal(Number((await q1(db, "SELECT issue_spread FROM app.tk_exchanges WHERE request_id = 'b1'")).issue_spread), 0.01);
  assert.deepEqual(await identities(db), { supply: true, usdt: true });
  // sell: no spread, market premium only, minus 0.2 %
  const tk = Number(ex.exchange.tk_cents);
  const sell = ledger.asObj((await q1(db, "SELECT app.tk_quote('sell', $1) AS r", [tk])).r);
  assert.equal(Number(sell.issue_spread), 0);
  assert.ok(Math.abs(Number(sell.price_mult) - (1 + Number(sell.avg_premium))) < 1e-12);
  // a weak market does not discount new coins (floor = issue price) but sellers get the discount
  await db.query("UPDATE app.tk_market_state SET pressure_usdt = -40000, pressure_at = now() WHERE id = 1");
  const weak = ledger.asObj((await q1(db, "SELECT app.tk_quote('buy', 100000000) AS r")).r);
  assert.equal(weak.floored, true);
  assert.ok(Math.abs(Number(weak.avg_price) / (Number(weak.base_price) * 1.01) - 1) < 1e-12);
  const weakSell = ledger.asObj((await q1(db, "SELECT app.tk_quote('sell', 1000000) AS r")).r);
  assert.ok(Number(weakSell.avg_price) < Number(weakSell.base_price));
  // a hot market multiplies on top of the issue price
  await db.query("UPDATE app.tk_market_state SET pressure_usdt = 40000, pressure_at = now() WHERE id = 1");
  const hot = ledger.asObj((await q1(db, "SELECT app.tk_quote('buy', 100000000) AS r")).r);
  assert.ok(Math.abs(Number(hot.avg_price) / (Number(hot.base_price) * 1.01 * (1 + Number(hot.avg_premium))) - 1) < 1e-12);
  // toggle off
  await db.query("UPDATE app.settings SET value = '0' WHERE key = 'tk_issue_spread'");
  await db.query("UPDATE app.tk_market_state SET pressure_usdt = 0, pressure_at = now() WHERE id = 1");
  const off = ledger.asObj((await q1(db, "SELECT app.tk_quote('buy', 100000000) AS r")).r);
  assert.equal(Number(off.issue_spread), 0);
  assert.ok(Math.abs(Number(off.price_mult) - (1 + Number(off.avg_premium))) < 1e-12);
  const m = ledger.asObj((await q1(db, "SELECT public.tk_market(24) AS r")).r);
  assert.equal(Number(m.issue_spread), 0);
  assert.equal(m.risk.enabled, true);
});

test("T-11 risk limits: single order, per user, per symbol; clear errors; nothing written; scales with buffer; toggle", async () => {
  const db = await freshDb({ t11: true });
  const users = [];
  for (let i = 0; i < 6; i++) users.push(await funded(db, { email: "risk" + i + "@example.com" }));
  const lastUser = users.pop();
  const lim = ledger.asObj((await q1(db, "SELECT app.risk_limits() AS r")).r);
  assert.equal(Number(lim.buffer_usdt), 40000);
  const base = Number(lim.base_price);
  assert.ok(Math.abs(Number(lim.single_order_cents) - Math.floor(800 / base * 100)) <= 1);
  assert.ok(Math.abs(Number(lim.symbol_open_cents) - Math.floor(6000 / base * 100)) <= 1);
  const single = Number(lim.single_order_cents);
  const tryOrder = async (uid, notional, symbol) => {
    try {
      await placeTestOrder(db, uid, { notional_cents: notional, symbol: symbol || "600519.SS" });
      return null;
    } catch (err) { return err; }
  };
  const before = Number((await q1(db, "SELECT count(*) AS n FROM app.positions")).n);
  let err = await tryOrder(users[0].profile.id, single + 100);
  assert.ok(err && /单笔名义本金最多/.test(err.message), String(err && err.message));
  assert.equal(Number((await q1(db, "SELECT count(*) AS n FROM app.positions")).n), before, "rejected order writes nothing");
  // per user: 5 % of buffer = 2.5 single orders
  assert.equal(await tryOrder(users[0].profile.id, single), null);
  assert.equal(await tryOrder(users[0].profile.id, single), null);
  err = await tryOrder(users[0].profile.id, single);
  assert.ok(err && /未到期名义本金合计最多/.test(err.message), String(err && err.message));
  // per symbol: 15 % of buffer across everyone (fees burned by orders grow the buffer a little, so re-read live)
  const symRoom = async () => Number((await q1(db, "SELECT (app.risk_limits()->>'symbol_open_cents')::bigint AS v")).v)
    - Number((await q1(db, "SELECT COALESCE(sum(notional_cents), 0) AS s FROM app.positions WHERE symbol = '600519.SS' AND status = 'open'")).s);
  let room = await symRoom();
  let k = 1, sawPartial = false;
  while (room >= 10000 && k < 60) {
    const u = users[1 + (k % 4)];
    k += 1;
    if (room < single && !sawPartial) {
      err = await tryOrder(u.profile.id, Math.floor(room / 100) * 100 + 5000);
      assert.ok(err && /该股票平台总敞口只剩/.test(err.message), String(err && err.message));
      sawPartial = true;
    }
    const e = await tryOrder(u.profile.id, Math.max(10000, Math.min(single, Math.floor(room / 100) * 100 - 100)));
    assert.ok(!e || /未到期名义本金/.test(e.message), String(e && e.message));
    room = await symRoom();
  }
  assert.ok(sawPartial, "saw the partial-room message");
  const symCap = Number(lim.symbol_open_cents);
  err = await tryOrder(lastUser.profile.id, 100000);
  assert.equal(err && err.message, "该股票平台总敞口已满，请换一只或稍后再试");
  assert.equal(await tryOrder(lastUser.profile.id, 100000, "000858.SZ"), null, "another symbol still has room");
  assert.deepEqual(await identities(db), { supply: true, usdt: true });
  // snapshot for bots
  const snap = ledger.asObj((await q1(db, "SELECT app.risk_snapshot() AS r")).r);
  assert.ok(Number(snap.symbols["600519.SS"]) >= symCap - 10000);
  // a bigger buffer raises every limit in proportion
  await db.query("UPDATE app.settings SET value = '80000' WHERE key = 'risk_buffer_usdt'");
  const lim2 = ledger.asObj((await q1(db, "SELECT app.risk_limits() AS r")).r);
  assert.ok(Math.abs(Number(lim2.symbol_open_cents) / Number((await q1(db, "SELECT (app.risk_limits()->>'symbol_open_cents')::bigint AS v")).v) - 1) < 1e-9);
  assert.ok(Number(lim2.symbol_open_cents) > 1.9 * symCap * (Number(lim.base_price) / Number(lim2.base_price)) * 0.99);
  assert.equal(await tryOrder(lastUser.profile.id, 100000), null, "room again after the buffer doubled");
  // reserve mode and the off switch
  await db.query("UPDATE app.settings SET value = 'reserve' WHERE key = 'risk_buffer_mode'");
  const lim3 = ledger.asObj((await q1(db, "SELECT app.risk_limits() AS r")).r);
  assert.equal(lim3.mode, "reserve");
  assert.ok(Number(lim3.buffer_usdt) > 0);
  await db.query("UPDATE app.settings SET value = 'fixed' WHERE key = 'risk_buffer_mode'");
  await db.query("UPDATE app.settings SET value = '1000' WHERE key = 'risk_buffer_usdt'");
  err = await tryOrder(users[1].profile.id, 100000, "300750.SZ");
  assert.ok(err && /单笔名义本金最多|未到期名义本金/.test(err.message));
  await db.query("UPDATE app.settings SET value = 'false' WHERE key = 'risk_limits_enabled'");
  assert.equal(await tryOrder(users[1].profile.id, 100000, "300750.SZ"), null);
});

test("T-11 risk buffer grows with platform option P&L (fixed_plus_pnl)", async () => {
  const db = await freshDb({ t11: true });
  const u = await funded(db, { email: "pnl@example.com" });
  const l0 = ledger.asObj((await q1(db, "SELECT app.risk_limits() AS r")).r);
  const pos = await placeTestOrder(db, u.profile.id, { notional_cents: 50000 * 100 });
  // fee burned at order time is platform income
  const l1 = ledger.asObj((await q1(db, "SELECT app.risk_limits() AS r")).r);
  assert.ok(Number(l1.platform_pnl_usdt) > 0 && Number(l1.buffer_usdt) > Number(l0.buffer_usdt));
  // settle at the strike: the premium is burned, platform pnl grows again
  await db.query("SELECT app.settle_position($1, $2::jsonb)", [pos.id, JSON.stringify({ price: 100, settle_date: "2027-01-06" })]);
  const l2 = ledger.asObj((await q1(db, "SELECT app.risk_limits() AS r")).r);
  assert.ok(Number(l2.buffer_usdt) > Number(l1.buffer_usdt), "a client loss adds to the buffer");
});

test("T-11 bots: the further the price is below base, the more each bot leans to buy", async () => {
  const db = await freshDb({ t11: true });
  await db.query("SELECT app.ensure_bots()");
  await db.query(`SELECT app.tk_exchange(app.bot_user_id(bot_id),
      jsonb_build_object('side', 'buy', 'usdt_micros', 5000000000, 'request_id', 'seed-' || bot_id)) FROM app.bot_roster`);
  const share = async (pressure) => {
    await db.query("UPDATE app.tk_market_state SET pressure_usdt = $1, pressure_at = now() WHERE id = 1", [pressure]);
    let buys = 0, n = 0, pb = 0;
    for (let i = 0; i < 6; i++) {
      await db.query("SELECT setseed($1)", [0.1 + i / 10]);
      const r = ledger.asObj((await q1(db, "SELECT app.bot_exchange_tick(300, true) AS r")).r);
      for (const d of r.done) { n += 1; pb += Number(d.p_buy); if (d.side === "buy") buys += 1; }
    }
    return { buyShare: buys / n, pBuy: pb / n, n };
  };
  const below = await share(-15114);  // market about 3 % under base
  const flat = await share(0);
  const above = await share(15114);   // about 3 % over base
  assert.ok(below.pBuy > flat.pBuy && flat.pBuy > above.pBuy, JSON.stringify({ below, flat, above }));
  assert.ok(below.buyShare > 0.65, "most bots buy a 3 % discount: " + below.buyShare);
  assert.ok(above.buyShare < 0.4, "most bots sell a 3 % premium: " + above.buyShare);
  // USDT-starved bots (most live bots hold < 5 USDT) must not net-sell a discount just to raise cash
  // like the live book: about 2/3 of bots hold no USDT, the rest about 150 USDT each
  await db.query("UPDATE app.accounts SET usdt_micros = CASE WHEN abs(hashtext(user_id::text)) % 3 = 0 THEN 150000000 ELSE 0 END WHERE user_id IN (SELECT app.bot_user_id(bot_id) FROM app.bot_roster)");
  await db.query("UPDATE app.tk_market_state SET pressure_usdt = $1, pressure_at = now() WHERE id = 1", [-11000]);
  let bu = 0, su = 0;
  for (let i = 0; i < 6; i++) {
    await db.query("SELECT setseed($1)", [0.2 + i / 10]);
    const r = ledger.asObj((await q1(db, "SELECT app.bot_exchange_tick(300, true) AS r")).r);
    for (const d of r.done) { if (d.side === "buy") bu += Number(d.usdt); else su += Number(d.usdt); }
  }
  assert.ok(bu > 3 * su, "below base, starved bots clearly net-buy (sells shrink, no dumping for cash): buy " + bu + " vs sell " + su);
  await db.query("UPDATE app.settings SET value = 'legacy' WHERE key = 'bot_exchange_mode'");
  const legacy = ledger.asObj((await q1(db, "SELECT app.bot_exchange_tick(30, true) AS r")).r);
  assert.equal(legacy.mode, "legacy");
});
