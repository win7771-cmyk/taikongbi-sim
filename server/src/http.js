"use strict";

const http = require("http");
const { URL } = require("url");
const auth = require("./auth");
const ledger = require("./ledger");
const orders = require("./orders");
const settle = require("./settle");
const admin = require("./admin");

function send(res, status, body, origin) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(data),
    "Access-Control-Allow-Origin": origin || process.env.CORS_ORIGIN || "*",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Service-Key",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 1e6) {
        reject(Object.assign(new Error("body too large"), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}")); }
      catch (err) { reject(Object.assign(new Error("JSON 无效"), { status: 400 })); }
    });
    req.on("error", reject);
  });
}

function publicAccount(account) {
  if (!account) return null;
  return {
    id: account.id,
    user_id: account.user_id,
    balance_cents: Number(account.balance_cents),
    escrow_cents: Number(account.escrow_cents),
    usdt_micros: Number(account.usdt_micros || 0),
    updated_at: account.updated_at,
  };
}

function mapPos(row) {
  const out = Object.assign({}, row);
  ["notional_cents", "premium_cents", "fee_cents", "payoff_cents", "pnl_cents"].forEach((k) => {
    if (out[k] != null) out[k] = Number(out[k]);
  });
  if (out.strike != null) out.strike = Number(out.strike);
  if (out.sigma != null) out.sigma = Number(out.sigma);
  if (out.premium_rate != null) out.premium_rate = Number(out.premium_rate);
  if (out.settle_price != null) out.settle_price = Number(out.settle_price);
  return out;
}

function mapEvent(row) {
  return {
    id: Number(row.id),
    ts: row.created_at,
    kind: row.kind,
    reason: row.reason,
    amount_cents: Number(row.amount_cents),
    note: row.note,
    position_id: row.position_id,
  };
}

async function userBundle(db, userId) {
  const profile = (await db.query(
    "SELECT id, email, is_admin, created_at FROM app.profiles WHERE id = $1",
    [userId]
  )).rows[0];
  const account = await ledger.getAccount(db, userId);
  const positions = (await ledger.listPositions(db, userId)).map(mapPos);
  const events = (await ledger.listLedger(db, userId)).map(mapEvent);
  const totals = await ledger.supplyTotals(db);
  const minted = events.filter((e) => e.kind === "mint").reduce((s, e) => s + e.amount_cents, 0);
  const burned = events.filter((e) => e.kind === "burn").reduce((s, e) => s + e.amount_cents, 0);
  return {
    profile,
    account: publicAccount(account),
    positions,
    events,
    totals,
    me: {
      client_cents: Number(account.balance_cents),
      escrow_cents: Number(account.escrow_cents),
      usdt_micros: Number(account.usdt_micros || 0),
      minted_cents: minted,
      burned_cents: burned,
    },
  };
}

function createServer(db, opts) {
  const options = opts || {};

  async function handle(req, res) {
    const origin = process.env.CORS_ORIGIN || "*";
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": origin,
        "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Service-Key",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      });
      res.end();
      return;
    }
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname.replace(/\/+$/, "") || "/";

    try {
      if (req.method === "GET" && path === "/health") {
        const totals = await ledger.supplyTotals(db);
        return send(res, 200, { ok: true, identity: totals.ok, totals }, origin);
      }

      if (req.method === "POST" && path === "/auth/otp/start") {
        const body = await readBody(req);
        const out = await auth.startOtp(db, body.email);
        return send(res, 200, out, origin);
      }

      if (req.method === "POST" && path === "/auth/otp/verify") {
        const body = await readBody(req);
        const out = await auth.verifyOtp(db, body.email, body.code);
        return send(res, 200, {
          ok: true,
          token: out.token,
          profile: out.profile,
          account: publicAccount(out.account),
          created: out.created,
        }, origin);
      }

      if (req.method === "POST" && path === "/internal/settle") {
        auth.requireService(req);
        const body = await readBody(req).catch(() => ({}));
        const out = await settle.settleExpired(db, body || {});
        const totals = await ledger.supplyTotals(db);
        return send(res, 200, { ok: true, identity: totals.ok, totals, settlement: out }, origin);
      }

      if (req.method === "GET" && path === "/supply") {
        const totals = await ledger.supplyTotals(db);
        json(res, 200, { ok: true, totals });
        return;
      }
      if (req.method === "GET" && path === "/leaderboard") {
        const board = await ledger.leaderboard(db);
        return send(res, 200, { ok: true, leaderboard: board, board_meta: board.meta || {} }, origin);
      }

      if (req.method === "GET" && path === "/market") {
        return send(res, 200, await ledger.tkMarket(db), origin);
      }

      const payload = auth.requireUser(req, process.env.JWT_SECRET);
      const userId = payload.sub;

      if (req.method === "GET" && path === "/me") {
        return send(res, 200, await userBundle(db, userId), origin);
      }

      if (req.method === "GET" && path === "/account") {
        const bundle = await userBundle(db, userId);
        return send(res, 200, bundle, origin);
      }

      if (req.method === "POST" && path === "/orders/quote") {
        const body = await readBody(req);
        const preview = await orders.preview(
          body.symbol,
          body.side,
          Number(body.tenor),
          Number(body.notional_cents),
          options
        );
        return send(res, 200, {
          ok: true,
          symbol: preview.symbol,
          name: preview.name,
          side: preview.side,
          tenor: preview.tenor,
          notional_cents: preview.notional_cents,
          strike: preview.strike,
          sigma: preview.sigma,
          sigma_source: preview.sigma_source,
          price: preview.price,
          price_source: preview.price_source,
          price_time: preview.price_time,
          delayed: preview.delayed,
          quote: preview.quote,
          expiry_date: preview.expiry_date,
          opened_on: preview.opened_on,
        }, origin);
      }

      if (req.method === "POST" && path === "/orders") {
        const body = await readBody(req);
        const result = await orders.placeOrder(db, userId, body, options);
        const totals = await ledger.supplyTotals(db);
        return send(res, 200, {
          ok: true,
          position: mapPos(result.position),
          quote: result.quote,
          account: publicAccount(result.account),
          identity: totals.ok,
        }, origin);
      }

      if (req.method === "POST" && path === "/exchange/quote") {
        const body = await readBody(req);
        const side = body.side === "sell" ? "sell" : "buy";
        const amount = side === "buy" ? Number(body.usdt_micros) : Number(body.tk_cents);
        return send(res, 200, Object.assign({ ok: true }, await ledger.tkQuote(db, side, amount)), origin);
      }

      if (req.method === "POST" && path === "/exchange") {
        const body = await readBody(req);
        const out = await ledger.tkExchange(db, userId, body);
        if (out && out.ok === false) return send(res, 409, out, origin);
        const totals = await ledger.supplyTotals(db);
        return send(res, 200, Object.assign({}, out, { identity: totals.ok, usdt_identity: totals.usdt_ok }), origin);
      }

      if (req.method === "GET" && path === "/admin/overview") {
        const profile = (await db.query("SELECT is_admin FROM app.profiles WHERE id = $1", [userId])).rows[0];
        if (!profile || !profile.is_admin) {
          const err = new Error("没有管理权限");
          err.status = 403;
          throw err;
        }
        const data = await admin.overview(db);
        return send(res, 200, data, origin);
      }

      send(res, 404, { ok: false, error: "找不到接口" }, origin);
    } catch (err) {
      const status = err.status || (err.message === "expired" || err.message === "bad token" || err.message === "bad signature" ? 401 : 500);
      const body = { ok: false, error: err.message || "服务器错误" };
      if (err.code) body.code = err.code;
      if (err.preview) {
        body.price = err.preview.price;
        body.preview = {
          price: err.preview.price,
          quote: err.preview.quote,
          expiry_date: err.preview.expiry_date,
        };
      }
      if (status >= 500) console.error(err);
      send(res, status, body, origin);
    }
  }

  return http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error(err);
      if (!res.headersSent) send(res, 500, { ok: false, error: "服务器错误" });
    });
  });
}

module.exports = { createServer, userBundle };
