import { CORS, json } from "../_shared/cors.js";
import { rpc, userFromJwt, isServiceRole } from "../_shared/supabase.js";

// USDT <-> 太空币 exchange for the signed-in user. The SQL function app.tk_exchange
// does everything in one transaction (price, balances, reserve, ledgers, history).
// body: { side: "buy" | "sell", usdt_micros | tk_cents, expected_price, request_id, preview }
export async function handleExchange(req, opts) {
  const options = opts || {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { ok: false, error: "只支持 POST" });
  const user = userFromJwt(req);
  if (!user || !user.id) return json(401, { ok: false, error: "未登录" });
  let body = {};
  try { body = await req.json(); } catch { body = {}; }
  let userId = user.id;
  if (isServiceRole(user, req) && body.user_id) userId = body.user_id;
  const side = body.side === "sell" ? "sell" : body.side === "buy" ? "buy" : null;
  if (!side) return json(400, { ok: false, error: "方向只支持 buy 或 sell" });
  const amount = side === "buy" ? Math.floor(Number(body.usdt_micros)) : Math.floor(Number(body.tk_cents));
  if (!(amount > 0)) return json(400, { ok: false, error: "请输入兑换数量" });
  try {
    if (body.preview === true) {
      const q = await rpc("tk_quote", { p_side: side, p_amount: amount }, options);
      return json(200, Object.assign({ ok: true, preview: true }, q));
    }
    const reqBody = { side, request_id: String(body.request_id || "").slice(0, 80) };
    if (side === "buy") reqBody.usdt_micros = amount; else reqBody.tk_cents = amount;
    if (body.expected_price != null) reqBody.expected_price = Number(body.expected_price);
    if (body.min_out != null && Number(body.min_out) > 0) reqBody.min_out = Math.floor(Number(body.min_out));
    if (!reqBody.request_id) return json(400, { ok: false, error: "缺少请求编号" });
    const out = await rpc("tk_exchange", { p_user_id: userId, p_req: reqBody }, options);
    if (out && out.ok === false) return json(409, out);
    return json(200, out);
  } catch (err) {
    return json(err.status || 400, { ok: false, error: err.message || "兑换失败" });
  }
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleExchange(req));
}
