import { CORS, json } from "../_shared/cors.js";
import { env, rpc, userFromJwt, isServiceRole, serviceConfig } from "../_shared/supabase.js";
import { loadMarket, tencentCode, parseTencentPayload } from "../_shared/formula.js";
import { planForBot, DEFAULT_LIMITS } from "../_shared/bots.js";

const DEFAULT_MARKET = "https://win7771-cmyk.github.io/taikongbi-sim/data/market.json";

function authOk(req) {
  const user = userFromJwt(req);
  const cfg = serviceConfig();
  const authHeader = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  return isServiceRole(user, req) || (cfg.key && authHeader && authHeader === cfg.key);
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

export async function handleRunBots(req, opts) {
  const options = opts || {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!authOk(req)) return json(401, { ok: false, error: "需要服务密钥" });

  let body = {};
  try { body = await req.json(); } catch { body = {}; }

  const runtime = options.runtime || await rpc("bot_runtime", body.as_of ? { p_at: body.as_of } : {}, options);
  if (!runtime || runtime.ok === false) {
    return json(200, { ok: true, skipped: "runtime_unavailable", detail: runtime });
  }
  if (!runtime.enabled && !body.force) {
    return json(200, { ok: true, skipped: "bots_disabled", as_of: runtime.as_of });
  }
  const open = Array.isArray(runtime.open_markets) ? runtime.open_markets : [];
  if (!open.length) {
    return json(200, { ok: true, skipped: "markets_closed", open_markets: [], as_of: runtime.as_of });
  }

  const marketUrl = env("MARKET_JSON_URL", DEFAULT_MARKET);
  let file = options.market || await loadMarket(marketUrl, options.fetchImpl);
  if (!options.market || body.refresh_prices !== false) {
    try { file = await refreshPrices(file, options.fetchImpl); } catch (err) { /* fall back to snapshot */ }
  }
  const limits = Object.assign({}, DEFAULT_LIMITS, runtime.limits || {});
  const now = body.as_of ? new Date(body.as_of) : new Date();
  const bots = runtime.bots || [];
  const placed = [];
  const skipped = [];

  for (const bot of bots) {
    const room = Math.max(0, (bot.max_open || limits.max_open_positions || 8) - Number(bot.open_count || 0));
    if (room <= 0) {
      skipped.push({ bot_id: bot.bot_id, reason: "已达持仓上限" });
      continue;
    }
    const planned = planForBot(bot, file, now, limits, open);
    const want = Math.min(planned.orders.length, bot.max_new_per_run || 1, room, limits.max_new_orders_per_run || 2);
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
      try {
        const out = await rpc("place_order", {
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
    as_of: runtime.as_of || now.toISOString(),
    open_markets: open,
    placed: placed.length,
    skipped: skipped.length,
    orders: placed,
    notes: skipped.slice(0, 40),
  });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleRunBots(req));
}
