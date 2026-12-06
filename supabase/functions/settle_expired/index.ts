import { CORS, json } from "../_shared/cors.js";
import { env, rpc, userFromJwt, isServiceRole, serviceConfig } from "../_shared/supabase.js";
import { findUnderlying, livePrice, loadMarket, todayBeijing } from "../_shared/formula.js";
import { universeUnderlying } from "../_shared/universe.js";

const DEFAULT_MARKET = "https://win7771-cmyk.github.io/taikongbi-sim/data/market.json";

export async function handleSettle(req, opts) {
  const options = opts || {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const user = userFromJwt(req);
  const cfg = serviceConfig();
  const authHeader = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const allowed = isServiceRole(user, req) || (cfg.key && authHeader && authHeader === cfg.key);
  if (!allowed) return json(401, { ok: false, error: "需要服务密钥" });

  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  const asOf = body.as_of || todayBeijing();
  const marketUrl = env("MARKET_JSON_URL", DEFAULT_MARKET);
  let file = options.market || null;
  async function legacyFile() {
    if (!file) {
      try { file = await loadMarket(marketUrl, options.fetchImpl); } catch { file = { underlyings: [] }; }
    }
    return file;
  }
  const positions = await rpc("expired_positions", { p_as_of: asOf }, options);
  const list = Array.isArray(positions) ? positions : (positions ? [positions] : []);
  const results = [];
  for (const position of list) {
    // Dropped names stay in app.universe (inactive), so open positions still settle.
    let underlying = null;
    if (!options.market) {
      try { underlying = await universeUnderlying(position.symbol, options); } catch { underlying = null; }
    }
    if (!underlying) underlying = findUnderlying(await legacyFile(), position.symbol);
    if (!underlying) {
      results.push({ ok: false, id: position.id, error: "标的已下架，未自动结算" });
      continue;
    }
    let tick;
    try {
      if (body.priceBySymbol && body.priceBySymbol[position.symbol] > 0) {
        tick = { price: body.priceBySymbol[position.symbol], source: "override", prev: null, time: null, delayed: false };
      } else {
        tick = await livePrice(underlying, options.fetchImpl);
      }
    } catch (err) {
      results.push({ ok: false, id: position.id, error: err.message || "取不到结算价" });
      continue;
    }
    if (!tick || !(tick.price > 0)) {
      results.push({ ok: false, id: position.id, error: "取不到结算价" });
      continue;
    }
    try {
      const out = await rpc("settle_position", {
        p_position_id: position.id,
        p_settle: {
          price: tick.price,
          settle_date: asOf,
          how: "到期结算",
          prev_close: tick.prev,
          source: tick.source,
          delayed: !!tick.delayed,
          tick_time: tick.time,
          sigma: underlying.sigma,
          sigma_source: underlying.sigma_source,
        },
      }, options);
      results.push(out);
    } catch (err) {
      results.push({ ok: false, id: position.id, error: err.message });
    }
  }
  return json(200, { ok: true, as_of: asOf, results });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleSettle(req));
}
