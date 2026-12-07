"use strict";

const crypto = require("crypto");
const T = require("../../site/js/pricing.js");

const SIGNUP_CENTS = T.coinsToCents(T.INITIAL_CLIENT_COINS);
const LARGE_NOTIONAL_CENTS = 50000 * 100;


function asObj(value) {
  if (value == null) return null;
  if (typeof value === "string") return JSON.parse(value);
  return value;
}

function numFields(row, keys) {
  if (!row) return row;
  const out = Object.assign({}, row);
  keys.forEach((k) => {
    if (out[k] != null) out[k] = Number(out[k]);
  });
  return out;
}

function normalizeEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function newUserId() {
  return crypto.randomUUID();
}

function isAdminEmail(email, adminList) {
  const want = normalizeEmail(email);
  return (adminList || []).some((e) => normalizeEmail(e) === want);
}

async function supplyTotals(db) {
  const { rows } = await db.query("SELECT * FROM app.supply_totals");
  const row = rows[0] || {};
  const issued = Number(row.issued_cents || 0);
  const minted = Number(row.minted_cents || 0);
  const burned = Number(row.burned_cents || 0);
  const circulating = Number(row.circulating_cents || 0);
  const balances = Number(row.balance_cents || 0);
  const escrow = Number(row.escrow_cents || 0);
  const treasury = Number(row.treasury_cents || 0);
  const clientEquity = Number(row.client_equity_cents || 0);
  const reserve = Number(row.reserve_usdt || 0);
  return {
    issued_cents: issued,
    minted_cents: minted,
    burned_cents: burned,
    circulating_cents: circulating,
    balance_cents: balances,
    escrow_cents: escrow,
    treasury_cents: treasury,
    client_equity_cents: clientEquity,
    reserve_usdt: reserve,
    ok: circulating === balances + escrow && circulating === issued + minted - burned && treasury >= 0,
  };
}

async function ensureUser(db, { id, email, adminEmails, displayName, isBot }) {
  const addr = normalizeEmail(email);
  if (!addr || !addr.includes("@")) throw Object.assign(new Error("请输入有效邮箱"), { status: 400 });
  if (Array.isArray(adminEmails) && adminEmails.length) {
    const list = adminEmails.map(normalizeEmail).join(",");
    await db.query(
      `INSERT INTO app.settings (key, value) VALUES ('admin_emails', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [list]
    );
  }
  const { rows } = await db.query(
    "SELECT app.ensure_account($1, $2, $3, $4, $5) AS r",
    [id || null, addr, isAdminEmail(addr, adminEmails), displayName || null, !!isBot]
  );
  const r = asObj(rows[0].r);
  return {
    profile: r.profile,
    account: numFields(r.account, ["balance_cents", "escrow_cents"]),
    created: !!r.created,
  };
}

function parseLeaderboard(raw) {
  const obj = asObj(raw);
  if (Array.isArray(obj)) return { rows: obj, meta: {} };
  const rows = obj && Array.isArray(obj.rows) ? obj.rows : [];
  return { rows, meta: obj || {} };
}

async function leaderboard(db) {
  const { rows } = await db.query("SELECT app.leaderboard() AS r");
  const parsed = parseLeaderboard(rows[0].r);
  const list = parsed.rows.map((row) => numFields(row, [
    "place", "rank", "group_place", "balance_cents", "escrow_cents", "mark_cents",
    "equity_cents", "pnl_cents", "realized_pnl_cents", "floating_pnl_cents",
    "profit_minted_cents", "loss_burned_cents", "open_positions", "trades",
  ]));
  list.meta = parsed.meta;
  return list;
}

async function getAccount(db, userId) {
  const { rows } = await db.query("SELECT * FROM app.accounts WHERE user_id = $1", [userId]);
  return rows[0] || null;
}

async function listPositions(db, userId, opts) {
  const all = opts && opts.all;
  if (all) {
    const { rows } = await db.query(
      "SELECT * FROM app.positions ORDER BY opened_at DESC"
    );
    return rows;
  }
  const { rows } = await db.query(
    "SELECT * FROM app.positions WHERE user_id = $1 ORDER BY opened_at DESC",
    [userId]
  );
  return rows;
}

async function listLedger(db, userId, opts) {
  const limit = (opts && opts.limit) || 200;
  if (opts && opts.all) {
    const { rows } = await db.query(
      "SELECT * FROM app.ledger_entries ORDER BY id DESC LIMIT $1",
      [limit]
    );
    return rows;
  }
  const { rows } = await db.query(
    "SELECT * FROM app.ledger_entries WHERE user_id = $1 ORDER BY id DESC LIMIT $2",
    [userId, limit]
  );
  return rows;
}

async function insertSnapshot(t, row) {
  const { rows } = await t.query(
    `INSERT INTO app.price_snapshots
      (symbol, market, price, prev_close, sigma, sigma_source, source, purpose, delayed, tick_time)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     RETURNING id`,
    [
      row.symbol,
      row.market,
      row.price,
      row.prev_close || null,
      row.sigma || null,
      row.sigma_source || null,
      row.source,
      row.purpose,
      !!row.delayed,
      row.tick_time || null,
    ]
  );
  return Number(rows[0].id);
}

module.exports = {
  SIGNUP_CENTS,
  LARGE_NOTIONAL_CENTS,
  normalizeEmail,
  newUserId,
  asObj,
  numFields,
  supplyTotals,
  ensureUser,
  leaderboard,
  parseLeaderboard,
  getAccount,
  listPositions,
  listLedger,
  insertSnapshot,
};
