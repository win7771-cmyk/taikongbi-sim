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
  assert.equal(Number(totals.treasury_cents), 100000000000 - 300 * 100000000);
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
  const a = await ledger.ensureUser(db, { email: "close@example.com" });
  const b = await ledger.ensureUser(db, { email: "other@example.com" });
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
  const a = await ledger.ensureUser(db, { email: "loss@example.com" });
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

test("leaderboard ranks by mark-to-market equity, not escrowed premium", async () => {
  const db = await freshDb();
  const idle = await ledger.ensureUser(db, { email: "idle@example.com", displayName: "未下单" });
  const trader = await ledger.ensureUser(db, { email: "trader@example.com", displayName: "有持仓" });
  const pos = await placeTestOrder(db, trader.profile.id, {
    tenor: 30, expiry_date: "2027-01-06", strike: 100, sigma: 0.3, notional_cents: 10000 * 100,
  });
  // Without a quote, mark falls back to the escrowed premium: equity = signup - fee, PnL = -fee.
  let payload = ledger.parseLeaderboard((await db.query("SELECT app.leaderboard() AS r")).rows[0].r);
  let rows = payload.rows;
  const idleRow = rows.find((r) => r.id === idle.profile.id);
  const tradeRow = rows.find((r) => r.id === trader.profile.id);
  assert.equal(Number(idleRow.equity_cents), 100000000);
  assert.equal(Number(idleRow.pnl_cents), 0);
  assert.equal(Number(idleRow.open_positions), 0);
  assert.equal(Number(tradeRow.open_positions), 1);
  assert.equal(Number(tradeRow.pnl_cents), -Number(pos.fee_cents));
  assert.equal(Number(tradeRow.equity_cents), 100000000 - Number(pos.fee_cents));
  assert.ok(Number(idleRow.place) < Number(tradeRow.place), "idle should still rank first at cost");

  // A high spot makes the call valuable; trader should outrank the idle account.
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
  assert.equal(Number(t2.mark_cents), quote.value_cents);
  assert.equal(Number(t2.equity_cents), 100000000 - Number(pos.fee_cents) - Number(pos.premium_cents) + quote.value_cents);
  assert.equal(Number(t2.pnl_cents), Number(t2.equity_cents) - 100000000);
  assert.equal(Number(t2.realized_pnl_cents), -Number(pos.fee_cents));
  assert.equal(Number(t2.floating_pnl_cents), quote.value_cents - Number(pos.premium_cents));
  assert.equal(Number(i2.pnl_cents), 0);
  assert.ok(Number(t2.place) < Number(i2.place), "in-the-money trader should rank first");
  assert.equal((await ledger.supplyTotals(db)).ok, true);
  const acct = (await db.query("SELECT balance_cents, escrow_cents FROM app.accounts WHERE user_id = $1", [trader.profile.id])).rows[0];
  assert.equal(Number(acct.balance_cents) + Number(acct.escrow_cents) + Number(pos.fee_cents), 100000000);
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
  const human = await ledger.ensureUser(db, { email: "human-pos@example.com" });
  const ex = { symbol: "TST1", name: "测试一", market: "US", sigma: 0.4, price: 121, strike: 121 };
  await placeTestOrder(db, botUser, ex);
  await placeTestOrder(db, human.profile.id, ex);
  const open = ledger.asObj((await db.query("SELECT app.bot_open_positions() AS r")).rows[0].r);
  assert.equal(open.length, 1);
  assert.equal(open[0].bot_id, "bot01");
  assert.ok(open[0].style && open[0].premium_cents > 0 && open[0].user_id === botUser);
  assert.equal(!!(await db.query("SELECT app.supply_identity_ok() AS ok")).rows[0].ok, true);
});
