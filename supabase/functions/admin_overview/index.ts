import { CORS, json } from "../_shared/cors.js";
import { rpc, userFromJwt } from "../_shared/supabase.js";

export async function handleAdmin(req, opts) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const user = userFromJwt(req);
  if (!user || !user.id) return json(401, { ok: false, error: "未登录" });
  try {
    const bundle = await rpc("user_bundle", { p_user_id: user.id }, opts);
    if (!bundle || !bundle.profile || !bundle.profile.is_admin) {
      return json(403, { ok: false, error: "没有管理权限" });
    }
    const data = await rpc("admin_overview", {}, opts);
    return json(200, data);
  } catch (err) {
    return json(err.status || 400, { ok: false, error: err.message || "无法读取管理总览" });
  }
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleAdmin(req));
}
