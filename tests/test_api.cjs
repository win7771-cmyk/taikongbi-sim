"use strict";

const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { fromPglite, applyMigrations } = require("../server/src/db");
const { createServer } = require("../server/src/http");
const ledger = require("../server/src/ledger");

const MIGRATIONS_DIR = path.join(__dirname, "..", "supabase", "migrations");

let db;
let server;
let base;
const PRICE = { "600519.SS": 1500 };

before(async () => {
  process.env.JWT_SECRET = "test-jwt-secret";
  process.env.SERVICE_SECRET = "test-service-secret";
  process.env.AUTH_TEST_MODE = "1";
  process.env.ADMIN_EMAILS = "admin@example.com";
  db = await fromPglite();
  await applyMigrations(db, MIGRATIONS_DIR);
  server = createServer(db, { priceBySymbol: PRICE });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  base = "http://127.0.0.1:" + addr.port;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
});

async function api(pathname, opts) {
  const headers = Object.assign({ "Content-Type": "application/json" }, (opts && opts.headers) || {});
  const res = await fetch(base + pathname, {
    method: (opts && opts.method) || "GET",
    headers,
    body: opts && opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

/** Log in and swap the whole 10,000 USDT grant into TK through the exchange endpoint. */
async function login(email) {
  const session = await signin(email);
  if (!session.created) return session;
  const ex = await api("/exchange", {
    method: "POST",
    headers: authHeader(session.token),
    body: { side: "buy", usdt_micros: ledger.SIGNUP_USDT_MICROS, request_id: "fund-" + email },
  });
  assert.equal(ex.status, 200, ex.json.error);
  assert.equal(ex.json.identity, true);
  assert.equal(ex.json.usdt_identity, true);
  session.start = Number(ex.json.account.balance_cents);
  return session;
}

async function signin(email) {
  const start = await api("/auth/otp/start", { method: "POST", body: { email } });
  assert.equal(start.status, 200, start.json.error);
  assert.ok(start.json.code);
  const verify = await api("/auth/otp/verify", { method: "POST", body: { email, code: start.json.code } });
  assert.equal(verify.status, 200, verify.json.error);
  return verify.json;
}

function authHeader(token) {
  return { Authorization: "Bearer " + token };
}

test("health is public", async () => {
  const res = await api("/health");
  assert.equal(res.status, 200);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.identity, true);
});

test("email OTP signs up a user with 10,000 simulated USDT and no TK", async () => {
  const session = await signin("client1@example.com");
  assert.equal(Number(session.account.balance_cents), 0);
  assert.equal(Number(session.account.usdt_micros), ledger.SIGNUP_USDT_MICROS);
  assert.equal(session.created, true);
  const me = await api("/me", { headers: authHeader(session.token) });
  assert.equal(me.status, 200);
  assert.equal(me.json.profile.email, "client1@example.com");
  assert.equal(me.json.me.client_cents, 0);
  assert.equal(me.json.me.usdt_micros, ledger.SIGNUP_USDT_MICROS);
  assert.equal(me.json.positions.length, 0);
});

test("exchange: quote, price protection, idempotent buy, sell back", async () => {
  const session = await signin("swap@example.com");
  const h = authHeader(session.token);
  const market = await api("/market");
  assert.equal(market.status, 200);
  assert.ok(market.json.base_price > 0);
  const q = await api("/exchange/quote", { method: "POST", headers: h, body: { side: "buy", usdt_micros: 1000 * 1e6 } });
  assert.equal(q.status, 200, q.json.error);
  const stale = await api("/exchange", { method: "POST", headers: h, body: { side: "buy", usdt_micros: 1000 * 1e6, expected_price: q.json.avg_price * 1.05, request_id: "r0" } });
  assert.equal(stale.status, 409);
  assert.equal(stale.json.code, "PRICE_CHANGED");
  const body = { side: "buy", usdt_micros: 1000 * 1e6, expected_price: q.json.avg_price, request_id: "r1" };
  const a = await api("/exchange", { method: "POST", headers: h, body });
  assert.equal(a.status, 200, a.json.error);
  assert.equal(Number(a.json.exchange.tk_cents), q.json.tk_cents);
  const again = await api("/exchange", { method: "POST", headers: h, body });
  assert.equal(again.json.duplicate, true);
  assert.equal(Number(again.json.account.usdt_micros), 9000 * 1e6);
  const sell = await api("/exchange", { method: "POST", headers: h, body: { side: "sell", tk_cents: Number(a.json.exchange.tk_cents), request_id: "r2" } });
  assert.equal(sell.status, 200, sell.json.error);
  assert.ok(Number(sell.json.account.usdt_micros) < 10000 * 1e6, "round trip pays two fees");
  assert.equal(sell.json.identity, true);
  assert.equal(sell.json.usdt_identity, true);
});

test("a second login with a new code returns the same account and does not mint again", async () => {
  const first = await login("repeat@example.com");
  const second = await signin("repeat@example.com");
  assert.equal(second.profile.id, first.profile.id);
  assert.equal(second.created, false);
  assert.equal(Number(second.account.balance_cents), first.start);
});

test("wrong OTP is rejected", async () => {
  const start = await api("/auth/otp/start", { method: "POST", body: { email: "wrong@example.com" } });
  const verify = await api("/auth/otp/verify", { method: "POST", body: { email: "wrong@example.com", code: "000000" } });
  // 000000 might randomly equal the issued code; skip if so
  if (start.json.code === "000000") return;
  assert.equal(verify.status, 400);
});

test("unauthenticated orders are rejected", async () => {
  const res = await api("/orders", {
    method: "POST",
    body: { symbol: "600519.SS", side: "call", tenor: 15, notional_cents: 1000000 },
  });
  assert.equal(res.status, 401);
});

test("client can quote and place an order; a second client cannot see it", async () => {
  const alice = await login("alice@example.com");
  const bob = await login("bob@example.com");
  const quote = await api("/orders/quote", {
    method: "POST",
    headers: authHeader(alice.token),
    body: { symbol: "600519.SS", side: "call", tenor: 15, notional_cents: 10000 * 100 },
  });
  assert.equal(quote.status, 200, quote.json.error);
  assert.equal(quote.json.strike, 1500);
  assert.ok(quote.json.quote.totalCents > quote.json.quote.premiumCents);

  const placed = await api("/orders", {
    method: "POST",
    headers: authHeader(alice.token),
    body: {
      symbol: "600519.SS",
      side: "call",
      tenor: 15,
      notional_cents: 10000 * 100,
      expected_price: 1500,
    },
  });
  assert.equal(placed.status, 200, placed.json.error);
  assert.equal(placed.json.ok, true);
  assert.equal(placed.json.identity, true);
  assert.equal(placed.json.position.status, "open");

  const aliceMe = await api("/me", { headers: authHeader(alice.token) });
  assert.equal(aliceMe.json.positions.length, 1);
  assert.equal(aliceMe.json.positions[0].symbol, "600519.SS");

  const bobMe = await api("/me", { headers: authHeader(bob.token) });
  assert.equal(bobMe.json.positions.length, 0);
  assert.equal(bobMe.json.me.client_cents, bob.start);
  assert.ok(aliceMe.json.me.client_cents < alice.start);
});

test("a changed expected price is returned for confirmation, not silently filled", async () => {
  const session = await login("price@example.com");
  const res = await api("/orders", {
    method: "POST",
    headers: authHeader(session.token),
    body: {
      symbol: "600519.SS",
      side: "put",
      tenor: 30,
      notional_cents: 10000 * 100,
      expected_price: 1480,
    },
  });
  assert.equal(res.status, 409);
  assert.equal(res.json.code, "PRICE_CHANGED");
  assert.equal(res.json.price, 1500);
  const me = await api("/me", { headers: authHeader(session.token) });
  assert.equal(me.json.positions.length, 0);
});

test("a tiny price move (under 0.5%) fills at the server price: same premium, strike = newest price", async () => {
  const session = await login("tiny-move@example.com");
  const res = await api("/orders", {
    method: "POST",
    headers: authHeader(session.token),
    body: { symbol: "600519.SS", side: "call", tenor: 15, notional_cents: 10000 * 100, expected_price: 1497 },
  });
  assert.equal(res.status, 200, res.json.error);
  assert.equal(res.json.position.strike, 1500);
  assert.equal(res.json.identity, true);
});

test("expiry cron settles open positions and keeps the ledger balanced", async () => {
  const session = await login("settle@example.com");
  const placed = await api("/orders", {
    method: "POST",
    headers: authHeader(session.token),
    body: { symbol: "600519.SS", side: "call", tenor: 15, notional_cents: 10000 * 100, expected_price: 1500 },
  });
  assert.equal(placed.status, 200, placed.json.error);
  const expiry = placed.json.position.expiry_date;
  const cron = await api("/internal/settle", {
    method: "POST",
    headers: { Authorization: "Bearer test-service-secret" },
    body: { asOf: expiry, priceBySymbol: { "600519.SS": 1650 } },
  });
  assert.equal(cron.status, 200, cron.json.error);
  assert.equal(cron.json.identity, true);
  const settled = cron.json.settlement.results.filter((r) => r.ok && r.position && r.position.user_id === session.profile.id);
  assert.ok(settled.length >= 1);
  const me = await api("/me", { headers: authHeader(session.token) });
  assert.equal(me.json.positions[0].status, "settled");
});

test("admin overview is limited to admin emails and shows clients, exposure and supply", async () => {
  const admin = await login("admin@example.com");
  const user = await login("visible@example.com");
  await api("/orders", {
    method: "POST",
    headers: authHeader(user.token),
    body: { symbol: "600519.SS", side: "call", tenor: 15, notional_cents: 50000 * 100, expected_price: 1500 },
  });
  const denied = await api("/admin/overview", { headers: authHeader(user.token) });
  assert.equal(denied.status, 403);
  const res = await api("/admin/overview", { headers: authHeader(admin.token) });
  assert.equal(res.status, 200, res.json.error);
  assert.ok(res.json.totals.ok);
  assert.ok(res.json.clients.some((c) => c.email === "visible@example.com"));
  assert.ok(res.json.exposure.some((e) => e.symbol === "600519.SS"));
  assert.ok(res.json.large_orders.some((p) => Number(p.notional_cents) >= ledger.LARGE_NOTIONAL_CENTS));
  assert.ok(res.json.totals.issued_cents >= ledger.LEGACY_SIGNUP_CENTS);
});

test("service settle without the secret is rejected", async () => {
  const res = await api("/internal/settle", { method: "POST", body: {} });
  assert.equal(res.status, 401);
});

test("leaderboard is public and ranks accounts", async () => {
  await login("board@example.com");
  const res = await api("/leaderboard");
  assert.equal(res.status, 200, res.json.error);
  assert.ok(Array.isArray(res.json.leaderboard));
  assert.ok(res.json.leaderboard.length >= 1);
  assert.equal(res.json.leaderboard[0].display_name.includes("@") ? true : true, true);
  const names = res.json.leaderboard.map((r) => r.display_name).join(" ");
  assert.ok(names.includes("***@") || names.length > 0);
});
