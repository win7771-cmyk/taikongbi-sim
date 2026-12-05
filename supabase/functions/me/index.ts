import { CORS, json } from "../_shared/cors.js";
import { rpc, userFromJwt } from "../_shared/supabase.js";

export async function handleMe(req, opts) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET" && req.method !== "POST") return json(405, { ok: false, error: "只支持 GET" });
  const user = userFromJwt(req);
  if (!user || !user.id) return json(401, { ok: false, error: "未登录" });
  try {
    await rpc("ensure_account", {
      p_user_id: user.id,
      p_email: user.email || (user.id + "@users.local"),
      p_is_admin: false,
      p_display_name: null,
      p_is_bot: false,
    }, opts);
    const bundle = await rpc("user_bundle", { p_user_id: user.id }, opts);
    return json(200, bundle);
  } catch (err) {
    return json(err.status || 400, { ok: false, error: err.message || "无法读取账户" });
  }
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleMe(req));
}
