import { CORS, json } from "../_shared/cors.js";
import { rpc, userFromJwt, isServiceRole, serviceConfig } from "../_shared/supabase.js";

export async function handleKeepAlive(req, opts) {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const user = userFromJwt(req);
  const cfg = serviceConfig();
  const authHeader = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const allowed = isServiceRole(user, req) || (cfg.key && authHeader && authHeader === cfg.key);
  if (!allowed) return json(401, { ok: false, error: "需要服务密钥" });

  let identity = null;
  try {
    identity = await rpc("leaderboard", {}, opts);
  } catch (err) {
    identity = { error: err.message };
  }
  return json(200, {
    ok: true,
    purpose: "keep-alive",
    ts: new Date().toISOString(),
    leaderboard_n: Array.isArray(identity) ? identity.length : null,
  });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleKeepAlive(req));
}
