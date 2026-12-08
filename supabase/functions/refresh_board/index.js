import { CORS, json } from "../_shared/cors.js";
import { env, rpc, userFromJwt, isServiceRole, serviceConfig } from "../_shared/supabase.js";
import { tencentCode, parseTencentPayload } from "../_shared/formula.js";
import { fetchUsExtended, newerTick, usSessionOf } from "../_shared/overnight.js";

/**
 * POST (service role): fetch Tencent quotes for every symbol with an open position
 * and upsert them into app.mark_quotes for the mark-to-market leaderboard.
 */
const CHUNK = 60; // T-13: Tencent accepts hundreds of codes per request; fewer round trips

function authOk(req) {
  const user = userFromJwt(req);
  const cfg = serviceConfig();
  const authHeader = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  return isServiceRole(user, req) || (cfg.key && authHeader && authHeader === cfg.key);
}

async function fetchTicks(list, fetchImpl) {
  const fetchFn = fetchImpl || fetch;
  const ticks = {};
  const chunks = [];
  for (let i = 0; i < list.length; i += CHUNK) chunks.push(list.slice(i, i + CHUNK));
  // T-13: fetch chunks in parallel (was sequential) and give up on a slow source after 5 s.
  await Promise.all(chunks.map(async (chunk) => {
    const codes = chunk.map((s) => tencentCode(s.symbol, s.market));
    const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), 5000) : null;
    try {
      const res = await fetchFn("https://qt.gtimg.cn/q=" + encodeURIComponent(codes.join(",")), {
        headers: { Accept: "*/*" },
        signal: ctl ? ctl.signal : undefined,
      });
      if (!res.ok) return;
      const buf = await res.arrayBuffer();
      let text;
      try { text = new TextDecoder("gbk").decode(buf); } catch { text = new TextDecoder("latin1").decode(buf); }
      Object.assign(ticks, parseTencentPayload(text));
    } catch { /* skip this chunk */ } finally {
      if (timer) clearTimeout(timer);
    }
  }));
  // US overnight / pre / post-market trades are not in Tencent's feed: use the newer extended tick.
  // During the US regular session there is no extended tick to find, and the Sina/Nasdaq fallbacks
  // were the slow part behind the 8 s pg_net timeouts (02:30-05:00 Beijing), so skip them then.
  const us = usSessionOf(new Date()) === "regular" ? [] : list.filter((s) => s.market === "US").map((s) => s.symbol);
  if (us.length) {
    try {
      const ext = await fetchUsExtended(us, { fetchImpl: fetchFn, nasdaqMax: 6 });
      us.forEach((sym) => {
        const code = tencentCode(sym, "US");
        const pick = newerTick(ticks[code], ext[String(sym).toUpperCase()]);
        if (pick) ticks[code] = pick;
      });
    } catch { /* keep Tencent */ }
  }
  return ticks;
}

export async function handleRefreshBoard(req, opts) {
  const options = opts || {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST" && req.method !== "GET") return json(405, { ok: false, error: "只支持 GET 或 POST" });
  if (!authOk(req)) return json(401, { ok: false, error: "未授权" });

  try {
    const raw = await rpc("leaderboard_symbols", {}, options);
    const list = Array.isArray(raw) ? raw : (raw || []);
    const symbols = list.filter((s) => s && s.symbol);
    let ticks = options.ticks || {};
    if (!options.ticks) ticks = await fetchTicks(symbols, options.fetchImpl);
    const takenAt = new Date().toISOString();
    const quotes = [];
    symbols.forEach((s) => {
      const tick = ticks[tencentCode(s.symbol, s.market)] || ticks[s.symbol];
      if (!tick || !(tick.price > 0)) return;
      quotes.push({
        symbol: s.symbol,
        market: s.market,
        price: tick.price,
        prev_close: tick.prev || null,
        tick_time: tick.time || null,
        source: tick.source || "tencent",
        delayed: !!tick.delayed,
        taken_at: takenAt,
      });
    });
    const upserted = quotes.length
      ? await rpc("upsert_mark_quotes", { p_quotes: quotes }, options)
      : { ok: true, upserted: 0 };
    return json(200, {
      ok: true,
      symbols: symbols.length,
      quoted: quotes.length,
      upserted: upserted && upserted.upserted,
    });
  } catch (err) {
    return json(err.status || 500, { ok: false, error: String(err.message || "刷新行情失败") });
  }
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handleRefreshBoard(req));
}
