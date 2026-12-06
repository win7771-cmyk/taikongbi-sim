import { CORS, json } from "../_shared/cors.js";
import { env, rpc, userFromJwt, isServiceRole, serviceConfig } from "../_shared/supabase.js";
import { loadMarket, tencentCode, parseTencentPayload } from "../_shared/formula.js";
import { planForBot, DEFAULT_LIMITS, rngFor } from "../_shared/bots.js";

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

async function refreshPrices(file, fetchImpl) {
  const fetchFn = fetchImpl || fetch;
  const list = (file.underlyings || []).filter((u) => u.symbol && u.market);
  const codes = list.map((u) => tencentCode(u.symbol, u.market));
  const ticks = {};
  for (let i = 0; i < codes.length; i += 20) {
    const chunk = codes.slice(i, i + 20);
    const res = await fetchFn("https://qt.gtimg.cn/q=" + encodeURIComponent(chunk.join(",")), {
      headers: { Accept: "*/*" },
    });
    if (!res.ok) continue;
    const buf = await res.arrayBuffer();
    let text;
    try { text = new TextDecoder("gbk").decode(buf); } catch { text = new TextDecoder("latin1").decode(buf); }
    Object.assign(ticks, parseTencentPayload(text));
  }
  list.forEach((u) => {
    const tick = ticks[tencentCode(u.symbol, u.market)];
    if (tick && tick.price > 0) {
      u.price = tick.price;
      if (tick.prev > 0) u.prev_close = tick.prev;
      u.price_source = "tencent";
      u.tick_time = tick.time || null;
    }
  });
  return file;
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

  const runtime = await loadRuntime({ as_of: body.as_of, offset, limit }, options);
  const bots = (runtime && runtime.bots) || [];

  const marketUrl = env("MARKET_JSON_URL", DEFAULT_MARKET);
  let file = options.market || await loadMarket(marketUrl, options.fetchImpl);
  if (!dryRun && (!options.market || body.refresh_prices !== false)) {
    try { file = await refreshPrices(file, options.fetchImpl); } catch (err) { /* fall back to snapshot */ }
  } else if (options.market && body.refresh_prices === true) {
    try { file = await refreshPrices(file, options.fetchImpl); } catch (err) { /* keep snapshot */ }
  }
  const limits = Object.assign({}, DEFAULT_LIMITS, (runtime && runtime.limits) || meta.limits || {});
  const placed = [];
  const skipped = [];
  const plannedOut = [];
  let stoppedForTime = false;

  for (const bot of bots) {
    if (!dryRun && Date.now() - started > TIME_BUDGET_MS) {
      stoppedForTime = true;
      skipped.push({ bot_id: bot.bot_id, reason: "本轮时间到，留到下一批" });
      continue;
    }
    if (placed.length >= maxPlace) {
      skipped.push({ bot_id: bot.bot_id, reason: "本轮下单已达上限" });
      continue;
    }
    const room = Math.max(0, (bot.max_open || limits.max_open_positions || 8) - Number(bot.open_count || 0));
    if (room <= 0) {
      skipped.push({ bot_id: bot.bot_id, reason: "已达持仓上限" });
      continue;
    }
    if (tradeProbability < 1) {
      const r = rngFor(String(now.toISOString()).slice(0, 16) + ":" + bot.bot_id);
      if (r() > tradeProbability) {
        skipped.push({ bot_id: bot.bot_id, reason: "本轮按概率休息" });
        continue;
      }
    }
    const planned = planForBot(bot, file, now, limits, open);
    const want = Math.min(planned.orders.length, bot.max_new_per_run || 1, room, limits.max_new_orders_per_run || 2, maxPlace - placed.length);
    if (!want) {
      skipped.push({ bot_id: bot.bot_id, reason: planned.reason || "这一轮没有单" });
      continue;
    }
    for (const order of planned.orders.slice(0, want)) {
      const u = (file.underlyings || []).find((x) => x.symbol === order.symbol) || {};
      const price = u.price || order.price;
      if (!(price > 0) || !(order.sigma > 0)) {
        skipped.push({ bot_id: bot.bot_id, symbol: order.symbol, reason: "没有价格或波动率" });
        continue;
      }
      const buffer = Number(limits.min_balance_buffer_mult || 1);
      if (bot.balance_cents != null && bot.balance_cents < order.notional_cents * 0.03 * buffer) {
        skipped.push({ bot_id: bot.bot_id, symbol: order.symbol, reason: "余额缓冲不足" });
        continue;
      }
      plannedOut.push({ bot_id: bot.bot_id, symbol: order.symbol, side: order.side, tenor: order.tenor, notional_cents: order.notional_cents });
      if (dryRun) {
        placed.push({ bot_id: bot.bot_id, symbol: order.symbol, side: order.side, tenor: order.tenor, notional_cents: order.notional_cents, dry_run: true, ok: true });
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
            strike: price,
            sigma: order.sigma || u.sigma,
            sigma_source: order.sigma_source || u.sigma_source,
            price: price,
            prev_close: u.prev_close,
            price_source: u.price_source || "tencent",
            delayed: !!u.delayed,
            tick_time: u.tick_time || null,
          },
        }, options);
        placed.push({ bot_id: bot.bot_id, symbol: order.symbol, side: order.side, tenor: order.tenor, notional_cents: order.notional_cents, ok: !!(out && out.ok) });
        if (out && out.account && out.account.balance_cents != null) bot.balance_cents = out.account.balance_cents;
        bot.open_count = Number(bot.open_count || 0) + 1;
      } catch (err) {
        skipped.push({ bot_id: bot.bot_id, symbol: order.symbol, reason: err.message || "下单失败" });
      }
    }
  }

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
    skipped: skipped.length,
    stopped_for_time: stoppedForTime,
    ms: Date.now() - started,
    orders: placed,
    plans: dryRun ? plannedOut : undefined,
    notes: skipped.slice(0, 40),
  });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleRunBots(req));
}
