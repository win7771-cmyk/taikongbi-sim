import { CORS, json } from "../_shared/cors.js";
import { fetchUsExtended } from "../_shared/overnight.js";

/**
 * GET ?symbols=AAPL,NVDA  or  POST { symbols: [...] }   (public, read-only)
 * Returns the latest US extended-hours (夜盘 / 盘前 / 盘后) trades for those stocks:
 *   { ok, quotes: { AAPL: { price, prev, time, session, source } }, as_of }
 * The browser cannot call the upstream feeds directly (CORS / referer checks), so this function relays them.
 */
const MAX_SYMBOLS = 60;
const CACHE_MS = 8000;
const cache = new Map();

export async function handleUsQuotes(req, opts) {
  const options = opts || {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "GET" && req.method !== "POST") return json(405, { ok: false, error: "只支持 GET 或 POST" });
  let raw = [];
  if (req.method === "GET") {
    raw = String(new URL(req.url).searchParams.get("symbols") || "").split(",");
  } else {
    try {
      const body = await req.json();
      raw = Array.isArray(body && body.symbols) ? body.symbols : String((body && body.symbols) || "").split(",");
    } catch { raw = []; }
  }
  const symbols = Array.from(new Set(raw.map((s) => String(s).trim().toUpperCase()).filter((s) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s)))).slice(0, MAX_SYMBOLS);
  if (!symbols.length) return json(400, { ok: false, error: "请给出美股代码，例如 ?symbols=AAPL,NVDA" });
  const now = Date.now();
  const quotes = {};
  const need = [];
  symbols.forEach((s) => {
    const hit = cache.get(s);
    if (hit && now - hit.at < CACHE_MS && !options.noCache) {
      if (hit.tick) quotes[s] = hit.tick;
    } else need.push(s);
  });
  if (need.length) {
    try {
      const got = await fetchUsExtended(need, { fetchImpl: options.fetchImpl, nasdaqMax: 4 });
      need.forEach((s) => {
        cache.set(s, { at: now, tick: got[s] || null });
        if (got[s]) quotes[s] = got[s];
      });
    } catch (err) {
      return json(502, { ok: false, error: "夜盘行情源暂时连不上" });
    }
  }
  return json(200, { ok: true, as_of: new Date().toISOString(), quotes });
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleUsQuotes(req));
}
