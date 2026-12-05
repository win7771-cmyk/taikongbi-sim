import { json } from "./cors.js";

export function env(name, fallback) {
  const v = (typeof Deno !== "undefined" && Deno.env && Deno.env.get(name)) || (typeof process !== "undefined" && process.env && process.env[name]);
  return v == null || v === "" ? fallback : v;
}

export function serviceConfig() {
  const url = env("SUPABASE_URL") || env("PROJECT_URL");
  const key = env("SUPABASE_SERVICE_ROLE_KEY") || env("SERVICE_ROLE_KEY");
  return { url, key };
}

export async function rpc(name, args, opts) {
  const cfg = serviceConfig();
  if (!cfg.url || !cfg.key) throw Object.assign(new Error("缺少 SUPABASE_URL 或 SERVICE_ROLE_KEY"), { status: 500 });
  const res = await (opts && opts.fetchImpl || fetch)(cfg.url.replace(/\/+$/, "") + "/rest/v1/rpc/" + name, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: cfg.key,
      Authorization: "Bearer " + cfg.key,
      Prefer: "return=representation",
    },
    body: JSON.stringify(args || {}),
  });
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const msg = (data && (data.message || data.hint || data.details || data.error)) || text || ("RPC " + name + " 失败");
    const err = new Error(typeof msg === "string" ? msg : JSON.stringify(msg));
    err.status = res.status === 409 ? 409 : (res.status >= 400 && res.status < 500 ? 400 : 500);
    err.payload = data;
    throw err;
  }
  return data;
}

export function userFromJwt(req) {
  const header = req.headers.get("Authorization") || req.headers.get("authorization") || "";
  const token = header.replace(/^Bearer\s+/i, "").trim();
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const pad = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const jsonStr = typeof atob === "function"
      ? atob(pad)
      : Buffer.from(pad, "base64").toString("utf8");
    const payload = JSON.parse(jsonStr);
    return {
      id: payload.sub,
      email: payload.email,
      role: payload.role,
      token,
      payload,
    };
  } catch {
    return null;
  }
}

export function isServiceRole(user, req) {
  if (user && (user.role === "service_role" || user.payload && user.payload.role === "service_role")) return true;
  const secret = env("SERVICE_SECRET") || env("BOT_SECRET");
  const got = req.headers.get("x-service-key") || "";
  return !!(secret && got && got === secret);
}

export { json };
