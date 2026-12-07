/**
 * US extended-hours quotes (夜盘 / 盘前 / 盘后).
 * Tencent's US feed does not carry the new 23/5 overnight trades, so for US stocks we also ask
 *   1. Sina's US feed  (hq.sinajs.cn/list=gb_xxx, many symbols per request, field 21 = extended-hours last price)
 *   2. Nasdaq's public quote API (api.nasdaq.com/api/quote/XXX/info, real-time primaryData during extended hours)
 * Both are free and need no key. Tencent stays the primary source in regular hours.
 */

const MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";
const SINA_CHUNK = 40;

function nthSunday(year, month, nth) {
  const d = new Date(Date.UTC(year, month, 1));
  const first = (7 - d.getUTCDay()) % 7 + 1;
  return first + (nth - 1) * 7;
}

/** US Eastern DST for an instant. */
export function usDst(date) {
  const y = date.getUTCFullYear();
  const start = Date.UTC(y, 2, nthSunday(y, 2, 2), 7);
  const end = Date.UTC(y, 10, nthSunday(y, 10, 1), 6);
  const t = date.getTime();
  return t >= start && t < end;
}

/** Session label for a trade at this instant: overnight (20:00–04:00 ET), pre, regular, post. */
export function usSessionOf(date) {
  const off = usDst(date) ? -4 : -5;
  const d = new Date(date.getTime() + off * 3600000);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (m < 240 || m >= 1200) return "overnight";
  if (m < 570) return "pre";
  if (m < 960) return "regular";
  return "post";
}

export const SESSION_LABEL = { overnight: "夜盘价", pre: "盘前价", post: "盘后价", regular: "实时价" };

/** "Dec 07 02:02AM EST" (year from the Beijing stamp) -> Date */
export function parseSinaEt(raw, beijingStamp) {
  const m = String(raw || "").trim().match(/^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s+(E[SD]T)$/i);
  if (!m || MONTHS[m[1]] == null) return null;
  let h = Number(m[3]) % 12;
  if (/pm/i.test(m[5])) h += 12;
  const bj = String(beijingStamp || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  const year = bj ? Number(bj[1]) : new Date().getUTCFullYear();
  const offset = /edt/i.test(m[6]) ? 4 : 5;
  let t = Date.UTC(year, MONTHS[m[1]], Number(m[2]), h, Number(m[4])) + offset * 3600000;
  const ref = bj ? Date.UTC(Number(bj[1]), Number(bj[2]) - 1, Number(bj[3])) : Date.now();
  if (t - ref > 40 * 86400000) t = Date.UTC(year - 1, MONTHS[m[1]], Number(m[2]), h, Number(m[4])) + offset * 3600000;
  return new Date(t);
}

/** Sina gb_ payload -> { SYMBOL: { price, prev, time, session, source } } (only symbols with a fresh extended trade). */
export function parseSinaGb(text) {
  const out = {};
  String(text || "").split(";").forEach((chunk) => {
    const m = chunk.match(/hq_str_gb_([^=]+)="([^"]*)"/);
    if (!m || !m[2]) return;
    const f = m[2].split(",");
    if (f.length < 26) return;
    const sym = m[1].toUpperCase();
    const regular = Number(f[1]);
    const ext = Number(f[21]);
    const when = parseSinaEt(f[24], f[3]);
    const regularWhen = parseSinaEt(f[25], f[3]);
    if (!(ext > 0) || !when) return;
    if (regularWhen && when.getTime() <= regularWhen.getTime()) return; // no extended trade after the last regular close yet
    const session = usSessionOf(when);
    if (session === "regular") return;
    out[sym] = { price: ext, prev: regular > 0 ? regular : null, time: when.toISOString(), session, delayed: false, source: "sina-" + session };
  });
  return out;
}

/** Nasdaq quote/info JSON -> tick or null. */
export function parseNasdaqInfo(json) {
  const d = json && json.data;
  const p = d && d.primaryData;
  if (!p || !p.isRealTime) return null;
  const stamp = String(p.lastTradeTimestamp || "");
  if (/^closed/i.test(stamp)) return null;
  const m = stamp.match(/^([A-Za-z]{3})\s+(\d{1,2}),\s+(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)\s+ET$/i);
  if (!m || MONTHS[m[1]] == null) return null;
  const price = Number(String(p.lastSalePrice || "").replace(/[$,]/g, ""));
  if (!(price > 0)) return null;
  let h = Number(m[4]) % 12;
  if (/pm/i.test(m[6])) h += 12;
  const guess = new Date(Date.UTC(Number(m[3]), MONTHS[m[1]], Number(m[2]), 17));
  const offset = usDst(guess) ? 4 : 5;
  const when = new Date(Date.UTC(Number(m[3]), MONTHS[m[1]], Number(m[2]), h, Number(m[5])) + offset * 3600000);
  const session = usSessionOf(when);
  if (session === "regular") return null;
  const close = d.secondaryData && /closed/i.test(String(d.secondaryData.lastTradeTimestamp || ""))
    ? Number(String(d.secondaryData.lastSalePrice || "").replace(/[$,]/g, "")) : null;
  return { price, prev: close > 0 ? close : null, time: when.toISOString(), session, delayed: false, source: "nasdaq-" + session };
}

async function fetchText(fetchFn, url, headers, timeoutMs) {
  const ctl = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs || 6000) : null;
  try {
    const res = await fetchFn(url, { headers, signal: ctl ? ctl.signal : undefined });
    if (!res.ok) return { ok: false, status: res.status, buf: null };
    return { ok: true, status: res.status, buf: await res.arrayBuffer() };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function decode(buf) {
  try { return new TextDecoder("gbk").decode(buf); } catch { return new TextDecoder("latin1").decode(buf); }
}

async function fromSina(symbols, fetchFn) {
  const out = {};
  const chunks = [];
  for (let i = 0; i < symbols.length; i += SINA_CHUNK) chunks.push(symbols.slice(i, i + SINA_CHUNK));
  await Promise.all(chunks.map(async (chunk) => {
    try {
      const url = "https://hq.sinajs.cn/list=" + chunk.map((s) => "gb_" + String(s).toLowerCase()).join(",");
      const r = await fetchText(fetchFn, url, { Referer: "https://finance.sina.com.cn", "User-Agent": UA, Accept: "*/*" });
      if (r.ok) Object.assign(out, parseSinaGb(decode(r.buf)));
    } catch { /* fall through to Nasdaq */ }
  }));
  return out;
}

async function fromNasdaq(symbol, fetchFn) {
  for (const cls of ["stocks", "etf"]) {
    try {
      const r = await fetchText(fetchFn, "https://api.nasdaq.com/api/quote/" + encodeURIComponent(symbol) + "/info?assetclass=" + cls,
        { Accept: "application/json", "User-Agent": UA });
      if (!r.ok) continue;
      const json = JSON.parse(new TextDecoder("utf-8").decode(r.buf));
      if (json && json.data) return parseNasdaqInfo(json);
    } catch { /* try next */ }
  }
  return null;
}

/**
 * Extended-hours ticks for US symbols. Sina first (one request per 40 symbols), Nasdaq for the leftovers
 * (at most `nasdaqMax` of them, so a tick stays fast).
 */
export async function fetchUsExtended(symbols, opts) {
  const options = opts || {};
  const fetchFn = options.fetchImpl || fetch;
  const list = Array.from(new Set((symbols || []).map((s) => String(s).toUpperCase()).filter((s) => /^[A-Z][A-Z0-9.\-]{0,9}$/.test(s))));
  if (!list.length) return {};
  const out = await fromSina(list, fetchFn);
  const missing = list.filter((s) => !out[s]);
  const cap = options.nasdaqMax != null ? options.nasdaqMax : 8;
  if (missing.length && cap > 0) {
    const part = missing.slice(0, cap);
    for (let i = 0; i < part.length; i += 4) {
      await Promise.all(part.slice(i, i + 4).map(async (s) => {
        const t = await fromNasdaq(s, fetchFn);
        if (t) out[s] = t;
      }));
    }
  }
  return out;
}

/** Pick the newer of the Tencent tick and the extended tick (extended must be at least a minute newer). */
export function newerTick(base, ext) {
  if (!ext || !(ext.price > 0)) return base;
  if (!base || !(base.price > 0)) return ext;
  const tb = base.time ? Date.parse(base.time) : 0;
  const te = ext.time ? Date.parse(ext.time) : 0;
  if (te > tb + 60000) return Object.assign({}, ext, { prev: ext.prev || base.price });
  return base;
}
