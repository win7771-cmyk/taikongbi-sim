import { CORS, json } from "../_shared/cors.js";
import { env, rpc, userFromJwt, isServiceRole, serviceConfig } from "../_shared/supabase.js";
import { loadMarket, tencentCode, parseTencentPayload } from "../_shared/formula.js";
import { fetchUsExtended, newerTick, usSessionOf } from "../_shared/overnight.js";
import { DEFAULT_LIMITS, buildIndex, shortlistFor, finalizeFor, closeDecision } from "../_shared/bots.js";

const DEFAULT_MARKET = "https://win7771-cmyk.github.io/taikongbi-sim/data/market.json";
const DEFAULT_BATCH = 30;
const TIME_BUDGET_MS = 20000;

function authOk(req) {
  const user = userFromJwt(req);
  const cfg = serviceConfig();
  const authHeader = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  return isServiceRole(user, req) || (cfg.key && authHeader && authHeader === cfg.key);
}

export function cohortOffset(nowMs, total, batch) {
  const size = Number(batch) || DEFAULT_BATCH;
  const n = Number(total) || 0;
  if (n <= 0 || size <= 0) return 0;
  const tick = Math.floor(Number(nowMs) / 1800000);
  return (tick * size) % n;
}

const CONCURRENCY = 4;

/** Run fn over items with a small worker pool (keeps one bot's items in order via grouping by caller). */
async function pool(items, n, fn) {
  let next = 0;
  const workers = [];
  for (let w = 0; w < Math.min(n, items.length); w++) {
    workers.push((async () => {
      while (next < items.length) {
        const i = next++;
        await fn(items[i], i);
      }
    })());
  }
  await Promise.all(workers);
}

const MAX_TICK_AGE_ORDER_MS = 30 * 60000;
const MAX_TICK_AGE_CLOSE_MS = 18 * 60000;

/** Live quotes for just these stocks: { SYMBOL: { price, prev, time, delayed, source } }. */
async function fetchQuotes(rows, fetchImpl, deadline) {
  const fetchFn = fetchImpl || fetch;
  const byCode = new Map();
  rows.forEach((u) => { if (u && u.symbol && u.market) byCode.set(tencentCode(u.symbol, u.market), u.symbol); });
  const codes = Array.from(byCode.keys());
  const chunks = [];
  for (let i = 0; i < codes.length; i += 20) chunks.push(codes.slice(i, i + 20));
  const out = {};
  async function one(chunk) {
    if (deadline && Date.now() > deadline) return;
    try {
      const res = await fetchFn("https://qt.gtimg.cn/q=" + encodeURIComponent(chunk.join(",")), { headers: { Accept: "*/*" } });
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      let text;
      try { text = new TextDecoder("gbk").decode(buf); } catch { text = new TextDecoder("latin1").decode(buf); }
      const ticks = parseTencentPayload(text);
      Object.keys(ticks).forEach((code) => {
        const sym = byCode.get(code);
        if (sym) out[sym] = ticks[code];
      });
    } catch { /* skip this chunk */ }
  }
  for (let i = 0; i < chunks.length; i += 4) {
    await Promise.all(chunks.slice(i, i + 4).map(one));
  }
  // US overnight / pre / post-market: Tencent has no new trades, so use the newer extended-hours tick.
  // T-13: no extended tick exists during the US regular session; skipping avoids slow Sina/Nasdaq fallbacks.
  const us = usSessionOf(new Date()) === "regular" ? [] : rows.filter((u) => u && u.market === "US").map((u) => u.symbol);
  if (us.length && !(deadline && Date.now() > deadline)) {
    try {
      const ext = await fetchUsExtended(us, { fetchImpl: fetchFn, nasdaqMax: 6 });
      us.forEach((sym) => {
        const pick = newerTick(out[sym], ext[String(sym).toUpperCase()]);
        if (pick) out[sym] = pick;
      });
    } catch { /* keep Tencent */ }
  }
  return out;
}

function freshQuotes(quotes, now, maxAgeMs) {
  const out = {};
  Object.keys(quotes || {}).forEach((sym) => {
    const q = quotes[sym];
    if (!q || !(q.price > 0)) return;
    if (q.time && now.getTime() - Date.parse(q.time) > maxAgeMs) return;
    out[sym] = q;
  });
  return out;
}

function uniqRows(list) {
  const seen = new Set();
  const out = [];
  list.forEach((u) => { if (u && !seen.has(u.symbol)) { seen.add(u.symbol); out.push(u); } });
  return out;
}

function marketRows(file) {
  return (file.underlyings || []).filter((u) => u.symbol && u.market && Number(u.sigma) > 0).map((u) => ({
    symbol: u.symbol, name: u.name, market: u.market, sigma: u.sigma, sigma_source: u.sigma_source,
    close: u.price, prev_close: u.prev_close, rank: null, r5: null, r20: null,
  }));
}

function sliceRuntime(runtime, offset, limit) {
  const all = (runtime && runtime.bots) || [];
  const total = Number((runtime && runtime.total) != null ? runtime.total : all.length);
  const off = Math.max(0, Number(offset) || 0);
  let bots;
  if (limit === 0) bots = [];
  else if (limit == null) bots = all.slice(off);
  else bots = all.slice(off, off + Math.max(0, Number(limit) || 0));
  return Object.assign({}, runtime, { total, offset: off, limit, bots });
}

async function callRpc(name, args, options) {
  if (options && typeof options.rpc === "function") return options.rpc(name, args, options);
  return rpc(name, args, options);
}

async function loadRuntime(body, options) {
  const offset = body.offset != null ? Number(body.offset) || 0 : 0;
  const limit = body.limit != null ? Number(body.limit) : null;
  if (options.runtime) return sliceRuntime(options.runtime, offset, limit);
  const args = {};
  if (body.as_of) args.p_at = body.as_of;
  if (body.offset != null) args.p_offset = offset;
  if (body.limit != null) args.p_limit = limit;
  return callRpc("bot_runtime", args, options);
}

export async function handleRunBots(req, opts) {
  const options = opts || {};
  const started = Date.now();
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!authOk(req)) return json(401, { ok: false, error: "需要服务密钥" });

  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  const dryRun = !!body.dry_run;
  const now = body.as_of ? new Date(body.as_of) : new Date();

  const meta = options.runtime || await loadRuntime({
    as_of: body.as_of,
    offset: 0,
    limit: 0,
  }, options);
  if (!meta || meta.ok === false) {
    return json(200, { ok: true, skipped: "runtime_unavailable", detail: meta, ms: Date.now() - started });
  }
  if (!meta.enabled && !body.force) {
    return json(200, { ok: true, skipped: "bots_disabled", as_of: meta.as_of, ms: Date.now() - started });
  }
  const open = Array.isArray(meta.open_markets) ? meta.open_markets : [];
  if (!open.length) {
    return json(200, { ok: true, skipped: "markets_closed", open_markets: [], as_of: meta.as_of, ms: Date.now() - started });
  }

  const total = Number(meta.total || (meta.bots && meta.bots.length) || 0);
  const batchSize = Math.max(1, Number(body.limit || meta.batch_size || DEFAULT_BATCH));
  const rotate = body.all ? false : (meta.rotate !== false);
  const offset = body.offset != null
    ? Math.max(0, Number(body.offset) || 0)
    : (rotate ? cohortOffset(now.getTime(), total, batchSize) : 0);
  const limit = body.all ? total : batchSize;
  const tradeProbability = Math.max(0, Math.min(1, Number(
    body.trade_probability != null ? body.trade_probability : (meta.trade_probability != null ? meta.trade_probability : 1)
  )));
  const maxPlace = Math.max(0, Number(body.max_place != null ? body.max_place : (meta.max_place_per_tick || 40)));

  const tLoad = Date.now();
  async function loadUniverse() {
    let rows = [];
    if (options.universe) return options.universe;
    if (options.market) return marketRows(options.market);
    try {
      const u = await callRpc("bot_universe", {}, options);
      rows = Array.isArray(u) ? u : [];
    } catch (err) { rows = []; }
    if (!rows.length) {
      try { rows = marketRows(await loadMarket(env("MARKET_JSON_URL", DEFAULT_MARKET), options.fetchImpl)); } catch (err) { rows = []; }
    }
    return rows;
  }
  async function loadPositions() {
    if (Array.isArray(options.positions)) return options.positions;
    if (body.close === false) return [];
    try {
      const ps = await callRpc("bot_open_positions", {}, options);
      return Array.isArray(ps) ? ps : [];
    } catch (err) { return []; }
  }
  const [runtime, rows, positions] = await Promise.all([
    loadRuntime({ as_of: body.as_of, offset, limit }, options),
    loadUniverse(),
    loadPositions(),
  ]);
  const loadMs = Date.now() - tLoad;
  const bots = (runtime && runtime.bots) || [];
  const limits = Object.assign({}, DEFAULT_LIMITS, (runtime && runtime.limits) || meta.limits || {});
  const placed = [];
  const skipped = [];
  const plannedOut = [];
  const closes = [];
  let stoppedForTime = false;
  const index = buildIndex(rows);
  if (!index.rows.length) {
    return json(200, { ok: true, skipped: "no_universe", as_of: meta.as_of, ms: Date.now() - started });
  }
  const held = new Map();
  positions.forEach((p) => {
    if (!held.has(p.bot_id)) held.set(p.bot_id, new Set());
    held.get(p.bot_id).add(p.symbol);
  });

  // ---- stage 1: each bot looks at its own pool and shortlists a few stocks ----
  const shorts = [];
  for (const bot of bots) {
    const room = Math.max(0, (bot.max_open || limits.max_open_positions || 8) - Number(bot.open_count || 0));
    if (room <= 0) { skipped.push({ bot_id: bot.bot_id, reason: "已达持仓上限" }); continue; }
    const sh = shortlistFor(bot, index, now, open, held.get(bot.bot_id), limits, tradeProbability);
    if (!sh.candidates.length) { skipped.push({ bot_id: bot.bot_id, reason: sh.reason || "这一轮没有单" }); continue; }
    sh.room = room;
    shorts.push(sh);
  }
  const closable = positions.filter((p) => open.includes(p.market));

  // ---- live quotes for only the stocks that matter this tick ----
  const wantRows = uniqRows([].concat(
    shorts.reduce((acc, sh) => acc.concat(sh.candidates), []),
    closable.map((p) => index.bySymbol.get(p.symbol) || { symbol: p.symbol, market: p.market }),
  ));
  const tQuote = Date.now();
  const useSnapshot = !!((options.market || options.universe) && !options.fetchImpl && body.refresh_prices !== true);
  let rawQuotes = {};
  if (options.quotes) rawQuotes = options.quotes;
  else if (useSnapshot) {
    wantRows.forEach((u) => { if (u.close > 0) rawQuotes[u.symbol] = { price: u.close, prev: u.prev_close || null, time: null, delayed: false, source: "snapshot" }; });
  } else {
    try { rawQuotes = await fetchQuotes(wantRows, options.fetchImpl, started + TIME_BUDGET_MS * 0.5); } catch (err) { rawQuotes = {}; }
  }
  const orderQuotes = freshQuotes(rawQuotes, now, MAX_TICK_AGE_ORDER_MS);
  const closeQuotes = freshQuotes(rawQuotes, now, MAX_TICK_AGE_CLOSE_MS);

  // ---- early close: each bot cashes out on its own take-profit / stop-loss levels ----
  const maxCloses = Math.max(0, Number(body.max_closes != null ? body.max_closes : limits.max_closes_per_tick));
  const botById = new Map(bots.map((b) => [b.bot_id, b]));
  const wantClose = [];
  closable.forEach((pos) => {
    const q = closeQuotes[pos.symbol];
    if (!q) return;
    const row = index.bySymbol.get(pos.symbol);
    const sigma = row && row.sigma > 0 ? row.sigma : Number(pos.sigma);
    const d = closeDecision(pos, q, sigma, now);
    if (d.close) wantClose.push({ pos, q, sigma, row, d });
  });
  wantClose.sort((x, y) => Math.abs(y.d.pnl_pct) - Math.abs(x.d.pnl_pct));
  const tClose = Date.now();
  const quoteMs = tClose - tQuote;
  const closeGroups = new Map();
  wantClose.slice(0, maxCloses).forEach((c) => {
    if (!closeGroups.has(c.pos.bot_id)) closeGroups.set(c.pos.bot_id, []);
    closeGroups.get(c.pos.bot_id).push(c);
  });
  await pool(Array.from(closeGroups.values()), dryRun ? 1 : CONCURRENCY, async (group) => {
    for (const c of group) {
      if (!dryRun && Date.now() - started > TIME_BUDGET_MS * 0.4) { stoppedForTime = true; return; }
      const rec = { bot_id: c.pos.bot_id, symbol: c.pos.symbol, side: c.pos.side, why: c.d.why, pnl_pct: c.d.pnl_pct };
      if (dryRun) { closes.push(Object.assign(rec, { dry_run: true, ok: true })); continue; }
      try {
        const out = await callRpc("close_position", {
          p_user_id: c.pos.user_id,
          p_position_id: c.pos.id,
          p_close: {
            price: c.q.price,
            prev_close: c.q.prev || null,
            sigma: c.sigma,
            sigma_source: (c.row && c.row.sigma_source) || "universe",
            source: c.q.source || "tencent",
            delayed: !!c.q.delayed,
            tick_time: c.q.time,
          },
        }, options);
        closes.push(Object.assign(rec, { ok: !!(out && out.ok), receive_cents: out && out.receive_cents != null ? out.receive_cents : null }));
        const b = botById.get(c.pos.bot_id);
        if (b) b.open_count = Math.max(0, Number(b.open_count || 0) - 1);
      } catch (err) {
        closes.push(Object.assign(rec, { ok: false, error: err.message || "平仓失败" }));
      }
    }
  });
  const closeMs = Date.now() - tClose;

  // ---- stage 2: with live quotes each bot makes its own final call ----
  const tPlace = Date.now();
  // Platform risk limits (single order / per bot / per symbol). The database enforces them on every
  // insert; checking here lets bots shrink or skip an order instead of failing it.
  let risk = null;
  if (!body.ignore_risk) {
    try { risk = await callRpc("risk_snapshot", {}, options); } catch (err) { risk = null; }
    if (risk && risk.enabled === false) risk = null;
  }
  let riskSkips = 0;
  function riskFit(userId, order) {
    if (!risk) return { ok: true, notional: order.notional_cents };
    const minN = 10000;
    const symOpen = Number((risk.symbols || {})[order.symbol] || 0);
    const userOpen = Number((risk.users || {})[userId] || 0);
    const room = Math.min(
      Number(risk.single_order_cents || Infinity),
      Number(risk.user_open_cents || Infinity) - userOpen,
      Number(risk.symbol_open_cents || Infinity) - symOpen,
    );
    if (Number(risk.symbol_open_cents || Infinity) - symOpen < minN) return { ok: false, reason: "该股票平台总敞口已满，换下一只" };
    if (Number(risk.user_open_cents || Infinity) - userOpen < minN) return { ok: false, reason: "自己的未到期名义本金已到上限" };
    if (room < minN) return { ok: false, reason: "风控额度不足" };
    return { ok: true, notional: Math.min(order.notional_cents, Math.floor(room / 100) * 100) };
  }
  function riskBook(userId, order) {
    if (!risk) return;
    risk.symbols = risk.symbols || {};
    risk.users = risk.users || {};
    risk.symbols[order.symbol] = Number(risk.symbols[order.symbol] || 0) + order.notional_cents;
    risk.users[userId] = Number(risk.users[userId] || 0) + order.notional_cents;
  }
  const jobs = [];
  let reserved = 0;
  for (const sh of shorts) {
    const bot = sh.bot;
    if (!dryRun && Date.now() - started > TIME_BUDGET_MS) {
      stoppedForTime = true;
      skipped.push({ bot_id: bot.bot_id, reason: "本轮时间到，留到下一批" });
      continue;
    }
    if (reserved >= maxPlace) {
      skipped.push({ bot_id: bot.bot_id, reason: "本轮下单已达上限" });
      continue;
    }
    const room = Math.max(0, (bot.max_open || limits.max_open_positions || 8) - Number(bot.open_count || 0));
    const planned = finalizeFor(sh, orderQuotes, now, limits);
    const want = Math.min(planned.orders.length, room, limits.max_new_orders_per_run || 2, maxPlace - reserved);
    if (!want) {
      skipped.push({ bot_id: bot.bot_id, reason: planned.reason || "这一轮没有单" });
      continue;
    }
    const orders = planned.orders.slice(0, want);
    reserved += orders.length;
    jobs.push({ bot, orders });
  }
  async function placeJob(job) {
    const bot = job.bot;
    for (const order of job.orders) {
      if (!dryRun && Date.now() - started > TIME_BUDGET_MS) {
        stoppedForTime = true;
        skipped.push({ bot_id: bot.bot_id, symbol: order.symbol, reason: "本轮时间到，留到下一批" });
        continue;
      }
      const buffer = Number(limits.min_balance_buffer_mult || 1);
      if (bot.balance_cents != null && bot.balance_cents < order.notional_cents * 0.03 * buffer) {
        skipped.push({ bot_id: bot.bot_id, symbol: order.symbol, reason: "余额缓冲不足" });
        continue;
      }
      const fit = riskFit(bot.user_id, order);
      if (!fit.ok) {
        riskSkips += 1;
        skipped.push({ bot_id: bot.bot_id, symbol: order.symbol, reason: fit.reason });
        continue;
      }
      if (fit.notional < order.notional_cents) order.notional_cents = fit.notional;
      riskBook(bot.user_id, order);
      const brief = { bot_id: bot.bot_id, symbol: order.symbol, market: order.market, side: order.side, tenor: order.tenor, notional_cents: order.notional_cents };
      plannedOut.push(brief);
      if (dryRun) {
        placed.push(Object.assign({}, brief, { dry_run: true, ok: true }));
        bot.open_count = Number(bot.open_count || 0) + 1;
        continue;
      }
      try {
        const out = await callRpc("place_order", {
          p_user_id: bot.user_id,
          p_order: {
            symbol: order.symbol,
            name: order.name,
            market: order.market,
            side: order.side,
            tenor: order.tenor,
            notional_cents: order.notional_cents,
            strike: order.price,
            sigma: order.sigma,
            sigma_source: order.sigma_source,
            price: order.price,
            prev_close: order.prev_close,
            price_source: order.price_source || "tencent",
            delayed: !!order.delayed,
            tick_time: order.tick_time || null,
          },
        }, options);
        placed.push(Object.assign({}, brief, { ok: !!(out && out.ok) }));
        if (out && out.account && out.account.balance_cents != null) bot.balance_cents = out.account.balance_cents;
        bot.open_count = Number(bot.open_count || 0) + 1;
      } catch (err) {
        skipped.push({ bot_id: bot.bot_id, symbol: order.symbol, reason: err.message || "下单失败" });
      }
    }
  }
  await pool(jobs, dryRun ? 1 : CONCURRENCY, placeJob);
  const placeMs = Date.now() - tPlace;

  const symbols = new Set(placed.map((o) => o.symbol));
  const byMarket = {};
  placed.forEach((o) => { byMarket[o.market] = (byMarket[o.market] || 0) + 1; });
  return json(200, {
    ok: true,
    dry_run: dryRun,
    as_of: (runtime && runtime.as_of) || meta.as_of || now.toISOString(),
    open_markets: open,
    total_bots: total,
    offset,
    limit,
    processed: bots.length,
    placed: placed.length,
    calls: placed.filter((o) => o.side === "call").length,
    puts: placed.filter((o) => o.side === "put").length,
    distinct_symbols: symbols.size,
    by_market: byMarket,
    closed: closes.filter((c) => c.ok).length,
    close_candidates: wantClose.length,
    skipped: skipped.length,
    risk_skips: riskSkips,
    risk: risk ? { buffer_usdt: risk.buffer_usdt, single_order_cents: risk.single_order_cents, user_open_cents: risk.user_open_cents, symbol_open_cents: risk.symbol_open_cents } : null,
    stopped_for_time: stoppedForTime,
    ms: Date.now() - started,
    timing_ms: { load: loadMs, quotes: quoteMs, close: closeMs, place: placeMs, total_setup: tClose - started },
    orders: placed,
    closes,
    plans: dryRun ? plannedOut : undefined,
    notes: skipped.slice(0, 40),
  });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleRunBots(req));
}
