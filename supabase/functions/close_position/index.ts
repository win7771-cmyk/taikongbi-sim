import { CORS, json } from "../_shared/cors.js";
import { rpc, userFromJwt, isServiceRole } from "../_shared/supabase.js";
import { livePrice } from "../_shared/formula.js";
import { universeUnderlying } from "../_shared/universe.js";

/**
 * POST { position_id, expected_receive_cents? }  (Authorization: the user's JWT)
 * Closes one of the caller's open positions early at the model value from the server price
 * and the server σ. Price and σ never come from the request body.
 */
export async function handleClosePosition(req, opts) {
  const options = opts || {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { ok: false, error: "只支持 POST" });

  const user = userFromJwt(req);
  if (!user || !user.id) return json(401, { ok: false, error: "未登录" });

  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  let userId = user.id;
  if (isServiceRole(user, req) && body.user_id) userId = body.user_id;
  const positionId = String(body.position_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(positionId)) return json(400, { ok: false, error: "单号无效" });

  try {
    const info = await rpc("position_for_close", { p_user_id: userId, p_position_id: positionId }, options);
    const pos = Array.isArray(info) ? info[0] : info;
    if (!pos || !pos.id) return json(404, { ok: false, error: "持仓不存在" });
    if (pos.status !== "open") {
      // Idempotent: let the SQL function return the stored early-close result (or the error).
      const again = await rpc("close_position", { p_user_id: userId, p_position_id: positionId, p_close: {} }, options);
      return json(200, { ok: true, result: again });
    }
    if (!pos.market_open && !options.forceOpen) {
      return json(409, { ok: false, code: "MARKET_CLOSED", error: "休市中，开盘后可平仓" });
    }
    const u = await universeUnderlying(pos.symbol, options);
    const sigma = u && u.sigma > 0 ? u.sigma : Number(pos.sigma);
    let tick;
    if (options.priceBySymbol && options.priceBySymbol[pos.symbol] > 0) {
      tick = { price: options.priceBySymbol[pos.symbol], prev: null, time: new Date().toISOString(), delayed: false, source: "test" };
    } else {
      tick = await livePrice({ symbol: pos.symbol, market: pos.market }, options.fetchImpl, { extended: true });
    }
    if (!tick || !(tick.price > 0)) return json(503, { ok: false, error: "现在取不到实时价，暂不能平仓" });
    const close = {
      price: tick.price,
      prev_close: tick.prev,
      sigma,
      sigma_source: u && u.sigma_source ? u.sigma_source : "position",
      source: tick.source || "tencent",
      delayed: !!tick.delayed,
      tick_time: tick.time,
    };
    if (body.expected_receive_cents != null && Number.isFinite(Number(body.expected_receive_cents))) {
      close.expected_receive_cents = Math.round(Number(body.expected_receive_cents));
    }
    const result = await rpc("close_position", { p_user_id: userId, p_position_id: positionId, p_close: close }, options);
    return json(200, { ok: true, result });
  } catch (err) {
    const msg = String(err.message || "平仓失败");
    if (msg.includes("休市")) return json(409, { ok: false, code: "MARKET_CLOSED", error: "休市中，开盘后可平仓" });
    if (msg.includes("价格已更新")) return json(409, { ok: false, code: "PRICE_CHANGED", error: "价格已更新，请确认后再平仓" });
    return json(err.status || 400, { ok: false, error: msg });
  }
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleClosePosition(req));
}
