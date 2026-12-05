#!/usr/bin/env node
"use strict";

/**
 * 30 scripted traders for the 太空币 paper contest.
 * Default is a dry run: it only prints the planned orders.
 * Pass --create to open the 30 accounts (mints 1,000,000 coins each).
 * Pass --live to actually place orders through the same server path
 * (Node /orders or the place_order Edge Function), using live Tencent quotes,
 * and only during that market's open hours, with the roster's size caps.
 *
 * Do not schedule this until secrets are in GitHub Actions and someone
 * has explicitly enabled it.
 */

const fs = require("fs");
const path = require("path");
const T = require("../../site/js/pricing.js");

const ROOT = path.join(__dirname, "..", "..");
const ROSTER_PATH = path.join(__dirname, "roster.json");
const DEFAULT_MARKET = path.join(ROOT, "site", "data", "market.json");

function parseArgs(argv) {
  const out = { live: false, create: false, json: false, limit: null };
  for (const a of argv.slice(2)) {
    if (a === "--live") out.live = true;
    else if (a === "--create") out.create = true;
    else if (a === "--json") out.json = true;
    else if (a.startsWith("--limit=")) out.limit = Number(a.slice(8));
  }
  return out;
}

function loadRoster() {
  const data = JSON.parse(fs.readFileSync(ROSTER_PATH, "utf8"));
  if (!data.traders || data.traders.length !== 30) {
    throw new Error("roster.json must contain exactly 30 traders");
  }
  return data;
}

function loadMarket(filePath) {
  return JSON.parse(fs.readFileSync(filePath || process.env.MARKET_JSON_PATH || DEFAULT_MARKET, "utf8"));
}

function changePct(u) {
  if (!(u.price > 0) || !(u.prev_close > 0)) return 0;
  return (u.price - u.prev_close) / u.prev_close;
}

function midSigma(list) {
  const sig = list.map((u) => Number(u.sigma) || 0).filter((s) => s > 0).sort((a, b) => a - b);
  if (!sig.length) return 0;
  return sig[Math.floor(sig.length / 2)];
}

function pick(list, n, rng) {
  const copy = list.slice();
  const out = [];
  while (copy.length && out.length < n) {
    const i = Math.floor(rng() * copy.length);
    out.push(copy.splice(i, 1)[0]);
  }
  return out;
}

function rngFor(seed) {
  let h = 2166136261;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return function () {
    h += 0x6D2B79F5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sizeFor(bot, rng) {
  const [lo, hi] = bot.notional_coins;
  const coins = Math.round(lo + (hi - lo) * rng());
  return Math.max(2000, Math.min(30000, coins)) * 100;
}

function openMarkets(now) {
  return ["CN", "HK", "US"].filter((m) => {
    const s = T.marketSession(m, now);
    return s && s.open;
  });
}

function candidatesFor(bot, marketFile, now) {
  const open = openMarkets(now);
  const allowed = bot.markets.filter((m) => open.includes(m));
  let list = (marketFile.underlyings || []).filter((u) => allowed.includes(u.market) && u.sigma > 0 && u.price > 0);
  if (bot.symbols && bot.symbols.length) {
    list = list.filter((u) => bot.symbols.includes(u.symbol));
  }
  return list;
}

function sideFor(bot, underlying) {
  const chg = changePct(underlying);
  const sides = bot.sides || ["call"];
  const bias = bot.bias || "follow_1d";
  if (bias === "always_put") return "put";
  if (bias === "always_call") return "call";
  if (bias === "dip_call") return chg < 0 ? "call" : null;
  if (bias === "fade_1d") return chg >= 0 ? "put" : "call";
  if (bias === "big_move_follow") {
    if (Math.abs(chg) < 0.01) return null;
    return chg > 0 ? "call" : "put";
  }
  if (bias === "both_sides") return sides;
  if (sides.length === 1) return sides[0];
  if (bias === "follow_1d" || bias === "low_sigma_follow" || bias === "high_sigma_follow" || bias === "rotate" || bias === "one_per_market" || bias === "named" || bias === "rotate_named" || bias === "highest_sigma" || bias === "lowest_sigma") {
    return chg >= 0 ? (sides.includes("call") ? "call" : sides[0]) : (sides.includes("put") ? "put" : sides[0]);
  }
  return sides[0];
}

function planForBot(bot, marketFile, now, limits) {
  const list = candidatesFor(bot, marketFile, now);
  if (!list.length) return { bot, orders: [], reason: "该风格的市场目前休市，或没有符合条件的标的" };
  const mid = midSigma(marketFile.underlyings || []);
  let pool = list.slice();
  if (bot.bias === "highest_sigma" || bot.bias === "high_sigma_follow") {
    pool.sort((a, b) => b.sigma - a.sigma);
    if (bot.bias === "high_sigma_follow" && mid > 0) pool = pool.filter((u) => u.sigma >= mid);
  } else if (bot.bias === "lowest_sigma" || bot.bias === "low_sigma_follow") {
    pool.sort((a, b) => a.sigma - b.sigma);
    if (bot.bias === "low_sigma_follow" && mid > 0) pool = pool.filter((u) => u.sigma <= mid);
  }
  if (!pool.length) return { bot, orders: [], reason: "当前没有符合波动率条件的标的" };

  const todayKey = (function () {
    const bj = new Date((now || new Date()).getTime() + 8 * 3600000);
    return bj.toISOString().slice(0, 10) + ":" + bot.id;
  }());
  const r = rngFor(todayKey);
  const want = Math.min(bot.max_new_per_run || 1, (limits && limits.max_new_orders_per_run) || 2);
  let picks;
  if (bot.bias === "one_per_market") {
    picks = [];
    ["CN", "HK", "US"].forEach((m) => {
      const one = pool.filter((u) => u.market === m);
      if (one.length) picks.push(one[Math.floor(r() * one.length)]);
    });
    picks = picks.slice(0, want);
  } else if (bot.bias === "rotate_named" || bot.bias === "rotate") {
    const idx = Math.floor(r() * pool.length);
    picks = pool.slice(idx, idx + want);
    if (picks.length < want) picks = picks.concat(pool.slice(0, want - picks.length));
  } else {
    picks = pick(pool.slice(0, Math.max(6, want * 3)), want, r);
  }

  const orders = [];
  picks.forEach((u) => {
    const sideVal = sideFor(bot, u);
    const sides = Array.isArray(sideVal) ? sideVal : (sideVal ? [sideVal] : []);
    const tenor = bot.tenors[Math.floor(r() * bot.tenors.length)];
    sides.forEach((side) => {
      if (orders.length >= want) return;
      const notional = sizeFor(bot, r);
      if (notional > ((limits && limits.max_notional_coins) || 30000) * 100) return;
      orders.push({
        symbol: u.symbol,
        name: u.name,
        market: u.market,
        side,
        tenor,
        notional_cents: notional,
        sigma: u.sigma,
      });
    });
  });
  return { bot, orders, reason: orders.length ? null : "这一轮没有符合条件的下单" };
}

function planAll(roster, marketFile, now) {
  const open = openMarkets(now);
  const plans = roster.traders.map((bot) => planForBot(bot, marketFile, now, roster.limits));
  return { as_of: (now || new Date()).toISOString(), open_markets: open, plans };
}

async function nodeRpc(base, pathname, opts) {
  const res = await fetch(base.replace(/\/+$/, "") + pathname, opts);
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function createAccounts(roster, opts) {
  const results = [];
  if (opts.databaseUrl || !opts.apiBase && !opts.functionsUrl) {
    const dbMod = require("../../server/src/db");
    const ledger = require("../../server/src/ledger");
    const db = opts.db || (opts.databaseUrl ? await dbMod.fromUrl(opts.databaseUrl) : await dbMod.fromPglite());
    if (!opts.db) await dbMod.applyMigrations(db);
    for (const bot of roster.traders) {
      const out = await ledger.ensureUser(db, {
        email: bot.email,
        displayName: bot.display_name,
        isBot: true,
      });
      results.push({ id: bot.id, email: bot.email, user_id: out.profile.id, created: out.created });
    }
    return { db, results };
  }
  throw new Error("创建账户需要 DATABASE_URL，或在本地用 PGlite");
}

async function placeLive(plan, opts) {
  const placed = [];
  for (const item of plan.plans) {
    if (!item.orders.length) continue;
    for (const order of item.orders) {
      if (opts.functionsUrl && opts.serviceRoleKey && item.bot.user_id) {
        const res = await fetch(opts.functionsUrl.replace(/\/+$/, "") + "/functions/v1/place_order", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            apikey: opts.serviceRoleKey,
            Authorization: "Bearer " + opts.serviceRoleKey,
          },
          body: JSON.stringify(Object.assign({ user_id: item.bot.user_id }, order)),
        });
        const json = await res.json().catch(() => ({}));
        placed.push({ bot: item.bot.id, order, status: res.status, json });
      } else if (opts.apiBase && opts.tokenFor) {
        const token = opts.tokenFor[item.bot.email];
        const res = await nodeRpc(opts.apiBase, "/orders", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify(order),
        });
        placed.push({ bot: item.bot.id, order, status: res.status, json: res.json });
      } else {
        placed.push({ bot: item.bot.id, order, status: 0, json: { dry: true } });
      }
    }
  }
  return placed;
}

async function main() {
  const args = parseArgs(process.argv);
  const roster = loadRoster();
  const market = loadMarket();
  const now = new Date();
  const planned = planAll(roster, market, now);
  if (!args.live && !args.create) {
    const summary = planned.plans.map((p) => ({
      id: p.bot.id,
      name: p.bot.display_name,
      style: p.bot.style,
      reason: p.reason,
      orders: p.orders,
    }));
    if (args.json) {
      console.log(JSON.stringify({ dry_run: true, open_markets: planned.open_markets, traders: summary }, null, 2));
    } else {
      console.log("Dry run only. Open markets now:", planned.open_markets.join(", ") || "(none)");
      summary.forEach((s) => {
        if (!s.orders.length) {
          console.log("- " + s.name + " (" + s.id + "): " + (s.reason || "no orders"));
          return;
        }
        s.orders.forEach((o) => {
          console.log("- " + s.name + " (" + s.id + "): " + o.side + " " + o.tenor + "d " + o.symbol + " " + (o.notional_cents / 100) + " 枚");
        });
      });
      console.log("\nThis did not create accounts or place orders. Use --create and/or --live after secrets are set.");
    }
    return;
  }
  if (!args.live && args.create) {
    const out = await createAccounts(roster, { databaseUrl: process.env.DATABASE_URL });
    console.log("Created or reused " + out.results.length + " bot accounts.");
    out.results.forEach((r) => console.log("- " + r.email + " " + r.user_id + (r.created ? " (new)" : " (existing)")));
    return;
  }
  if (args.live) {
    console.error("Refusing to place live bot orders unless you pass secrets and understand this spends paper coins.");
    console.error("Set CONFIRM_BOT_LIVE=yes plus DATABASE_URL or SUPABASE_URL + SERVICE_ROLE_KEY, then re-run.");
    if (process.env.CONFIRM_BOT_LIVE !== "yes") process.exit(2);
    const created = await createAccounts(roster, { databaseUrl: process.env.DATABASE_URL });
    const idByEmail = Object.fromEntries(created.results.map((r) => [r.email, r.user_id]));
    planned.plans.forEach((p) => { p.bot.user_id = idByEmail[p.bot.email]; });
    const placed = await placeLive(planned, {
      functionsUrl: process.env.SUPABASE_URL,
      serviceRoleKey: process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY,
      apiBase: process.env.API_BASE,
    });
    console.log(JSON.stringify({ live: true, placed }, null, 2));
  }
}

module.exports = {
  parseArgs,
  loadRoster,
  loadMarket,
  openMarkets,
  planForBot,
  planAll,
  candidatesFor,
  sizeFor,
  ROSTER_PATH,
};

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
