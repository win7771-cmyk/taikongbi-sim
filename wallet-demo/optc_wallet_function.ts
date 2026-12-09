// 期权币钱包演示：登录后自动创建 BNB Smart Chain 测试网 (chainId 97) 内置钱包。
// 私钥用 AES-GCM 加密后存库，加密密钥只在 Edge Function secret OPTC_WALLET_KEK 里，从不返回给前端。
import { Wallet } from "npm:ethers@6.13.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (s: number, b: unknown) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const URL_ = Deno.env.get("SUPABASE_URL")!;
const SR = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const ANON = Deno.env.get("SUPABASE_ANON_KEY")!;

async function rpc(name: string, args: unknown) {
  const r = await fetch(`${URL_}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  if (!r.ok) throw new Error(`rpc ${name} ${r.status}`);
  return await r.json();
}

async function encrypt(plain: string) {
  const kekB64 = Deno.env.get("OPTC_WALLET_KEK");
  if (!kekB64) throw new Error("KEK missing");
  const raw = Uint8Array.from(atob(kekB64), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(plain)));
  const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
  return `v1:${b64(iv)}:${b64(ct)}`;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { ok: false, error: "只支持 POST" });
  const auth = req.headers.get("Authorization") || "";
  const u = await fetch(`${URL_}/auth/v1/user`, { headers: { apikey: ANON, Authorization: auth } });
  if (!u.ok) return json(401, { ok: false, error: "未登录" });
  const user = await u.json();
  try {
    const existing = await rpc("optc_wallet_address", { p_user_id: user.id });
    if (existing) return json(200, { ok: true, address: existing, created: false });
    const w = Wallet.createRandom();
    const enc = await encrypt(w.privateKey);
    const out = await rpc("optc_store_wallet", { p_user_id: user.id, p_address: w.address, p_enc: enc });
    return json(200, { ok: true, address: out.address, created: out.address === w.address.toLowerCase() });
  } catch (e) {
    return json(500, { ok: false, error: "创建钱包失败，请稍后再试" });
  }
});
