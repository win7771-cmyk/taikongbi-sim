/**
 * Pricing used by Edge Functions. Must stay in lockstep with site/js/pricing.js:
 * premium % = 0.4 · σ · √(T/365) · 1.08; fee = 0.2% of notional.
 */
import { fetchUsExtended, newerTick } from "./overnight.js";

export const FEE_RATE = 0.002;
export const PREMIUM_COEFF = 0.4;
export const MARGIN = 1.08;
export const SIGNUP_COINS = 1000000;
export const MIN_NOTIONAL_CENTS = 10000;
export const LARGE_NOTIONAL_CENTS = 50000 * 100;

export function premiumRate(sigma, days) {
  if (!(sigma > 0) || !(days > 0)) return NaN;
  return PREMIUM_COEFF * sigma * Math.sqrt(days / 365) * MARGIN;
}

export function quoteCents(sigma, days, notionalCents) {
  const rate = premiumRate(sigma, days);
  if (!Number.isFinite(rate) || !(notionalCents > 0)) {
    return { rate: NaN, premiumCents: 0, feeCents: 0, totalCents: 0 };
  }
  const premiumCents = Math.round(rate * notionalCents);
  const feeCents = Math.round(FEE_RATE * notionalCents);
  return { rate, premiumCents, feeCents, totalCents: premiumCents + feeCents };
}

export function payoffCents(side, strike, settlePrice, notionalCents) {
  if (!(strike > 0) || !(settlePrice > 0) || !(notionalCents > 0)) return 0;
  const frac = side === "call"
    ? Math.max(settlePrice - strike, 0) / strike
    : Math.max(strike - settlePrice, 0) / strike;
  return Math.round(frac * notionalCents);
}

export function addDays(isoDate, n) {
  const parts = String(isoDate).split("-").map(Number);
  const dt = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

export function todayBeijing(now) {
  const d = now ? new Date(now) : new Date();
  const bj = new Date(d.getTime() + 8 * 3600000);
  return bj.toISOString().slice(0, 10);
}

// A new option is always struck at the money, so its premium rate (0.4σ√(T/365)×1.08) does not
// depend on the price — only the strike moves. Small moves between the page and the server
// (e.g. US overnight ticks every few seconds) therefore fill at the server price instead of
// bouncing the order back; only a move above PRICE_TOLERANCE asks the customer to look again.
export const PRICE_TOLERANCE = 0.005;
export function pricesMoved(a, b, tol) {
  const t = tol == null ? PRICE_TOLERANCE : tol;
  if (!(a > 0) || !(b > 0)) return a !== b;
  return Math.abs(a - b) / Math.max(a, b) > t;
}

export function pricesDiffer(a, b) {
  if (!(a > 0) || !(b > 0)) return a !== b;
  return Math.abs(a - b) / Math.max(a, b) > 1e-6 && Math.abs(a - b) >= 5e-5;
}

export function tencentCode(symbol, market) {
  if (market === "US") return "us" + String(symbol);
  if (market === "HK") {
    let code = String(symbol).replace(/\.HK$/i, "");
    while (code.length < 5) code = "0" + code;
    return "hk" + code;
  }
  const parts = String(symbol).split(".");
  const num = parts[0];
  const ex = (parts[1] || "").toUpperCase();
  return (ex === "SS" || ex === "SH" ? "sh" : "sz") + num;
}

function usDst(date) {
  const y = date.getUTCFullYear();
  function nthSunday(month, nth) {
    const d = new Date(Date.UTC(y, month, 1));
    const first = (7 - d.getUTCDay()) % 7 + 1;
    return first + (nth - 1) * 7;
  }
  const start = Date.UTC(y, 2, nthSunday(2, 2), 7);
  const end = Date.UTC(y, 10, nthSunday(10, 1), 6);
  const t = date.getTime();
  return t >= start && t < end;
}

function parseTickTime(market, raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  let m;
  if (market === "CN" && /^\d{14}$/.test(s)) {
    const utc = Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(8, 10), +s.slice(10, 12), +s.slice(12, 14)) - 8 * 3600000;
    return new Date(utc);
  }
  m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m && (market === "HK" || market === "CN")) {
    const utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - 8 * 3600000;
    return new Date(utc);
  }
  m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m && market === "US") {
    const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    const probe = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 17, 0, 0));
    const offset = usDst(probe) ? -4 : -5;
    return new Date(naive - offset * 3600000);
  }
  const fallback = new Date(s);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

export function parseTencentPayload(text) {
  const out = {};
  String(text || "").split(";").forEach((chunk) => {
    const eq = chunk.indexOf("=");
    if (eq < 0) return;
    const code = chunk.slice(0, eq).trim().replace(/^v_/, "");
    const body = chunk.slice(eq + 1).replace(/^"/, "").replace(/";?$/, "");
    const fields = body.split("~");
    if (fields.length < 5) return;
    const market = code.indexOf("us") === 0 ? "US" : code.indexOf("hk") === 0 ? "HK" : "CN";
    const price = Number(fields[3]);
    const prev = Number(fields[4]);
    if (!(price > 0)) return;
    const time = parseTickTime(market, fields[30]);
    out[code] = { price, prev: prev > 0 ? prev : null, time: time ? time.toISOString() : null, delayed: false, source: "tencent" };
  });
  return out;
}

/**
 * Latest tick for one stock. Tencent is the main source. With opts.extended, US stocks also look at the
 * extended-hours feeds (夜盘 / 盘前 / 盘后) and use that tick when it is newer than Tencent's.
 * Settlement never passes opts.extended: expiry always uses the regular close.
 */
export async function livePrice(underlying, fetchImpl, opts) {
  const fetchFn = fetchImpl || fetch;
  const code = tencentCode(underlying.symbol, underlying.market);
  let tick = null;
  let failure = null;
  try {
    const res = await fetchFn("https://qt.gtimg.cn/q=" + encodeURIComponent(code), {
      headers: { Accept: "*/*" },
    });
    if (!res.ok) throw new Error("行情源返回 " + res.status);
    const buf = await res.arrayBuffer();
    let text;
    try {
      text = new TextDecoder("gbk").decode(buf);
    } catch {
      text = new TextDecoder("latin1").decode(buf);
    }
    const ticks = parseTencentPayload(text);
    tick = ticks[code];
    if (!tick || !(tick.price > 0)) throw new Error("行情源没有返回价格");
  } catch (err) {
    failure = err;
    tick = null;
  }
  if (opts && opts.extended && underlying.market === "US") {
    try {
      const ext = await fetchUsExtended([underlying.symbol], { fetchImpl: fetchFn, nasdaqMax: 2 });
      tick = newerTick(tick, ext[String(underlying.symbol).toUpperCase()]);
    } catch { /* keep Tencent */ }
  }
  if (!tick || !(tick.price > 0)) throw failure || new Error("行情源没有返回价格");
  return tick;
}

export async function loadMarket(url, fetchImpl) {
  const fetchFn = fetchImpl || fetch;
  const res = await fetchFn(url, { cache: "no-store" });
  if (!res.ok) throw new Error("无法读取 market.json");
  const data = await res.json();
  if (!data || !Array.isArray(data.underlyings)) throw new Error("market.json 无效");
  return data;
}

export function findUnderlying(market, symbol) {
  const list = market && market.underlyings ? market.underlyings : [];
  return list.find((u) => u.symbol === symbol) || null;
}

export function buildQuote(underlying, tick, side, tenor, notionalCents) {
  if (side !== "call" && side !== "put") throw Object.assign(new Error("方向只支持看涨或看跌"), { status: 400 });
  if (tenor !== 15 && tenor !== 30) throw Object.assign(new Error("期限只支持 15 天或 30 天"), { status: 400 });
  if (!(notionalCents >= MIN_NOTIONAL_CENTS)) throw Object.assign(new Error("名义本金至少 100 枚"), { status: 400 });
  const q = quoteCents(underlying.sigma, tenor, notionalCents);
  if (!Number.isFinite(q.rate) || q.premiumCents < 0) throw Object.assign(new Error("无法定价"), { status: 400 });
  const tradeDate = todayBeijing();
  return {
    symbol: underlying.symbol,
    name: underlying.name,
    market: underlying.market,
    side,
    tenor,
    notional_cents: notionalCents,
    strike: tick.price,
    sigma: underlying.sigma,
    sigma_source: underlying.sigma_source,
    price: tick.price,
    price_source: tick.source,
    price_time: tick.time,
    price_session: tick.session || null,
    delayed: !!tick.delayed,
    quote: q,
    expiry_date: addDays(tradeDate, tenor),
    opened_on: tradeDate,
    prev_close: tick.prev,
  };
}
