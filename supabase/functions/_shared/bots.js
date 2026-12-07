/**
 * Independent paper-trader brains.
 *
 * Every bot has its own persona (derived only from its bot_id), its own stable stock pool drawn from the
 * whole tradable universe, and its own per-tick randomness. Same-style bots share a *kind* of rule
 * ("chase gainers", "buy dips", ...) but never the same picks, sides, tenors or sizes.
 */
export const DEFAULT_LIMITS = {
  min_notional_coins: 2000,
  max_notional_coins: 30000,
  max_open_positions: 8,
  max_new_orders_per_run: 2,
  min_balance_buffer_mult: 2,
  max_closes_per_tick: 15,
};

export const TICK_MS = 30 * 60 * 1000;

// ---------- randomness ----------
function fnv(str) {
  let h = 2166136261;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function rngFor(seed) {
  let h = fnv(seed) | 0;
  return function () {
    h += 0x6D2B79F5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Stable pseudo-random number in [0,1) for a string key. */
export function hash01(key) {
  let h = fnv(key);
  h ^= h >>> 16; h = Math.imul(h, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function gauss(r) {
  const u = Math.max(r(), 1e-9);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

export function tickKey(now) {
  return Math.floor((now || new Date()).getTime() / TICK_MS);
}

// ---------- styles ----------
const KIND_BY_STYLE = {
  trend: "momentum", short_15d: "momentum", heavy_30d: "momentum", small_frequent: "momentum",
  large_rare: "momentum", us_only: "momentum", hk_only: "momentum", cn_only: "momentum",
  patient_30d: "momentum", call_only: "momentum",
  tech: "momentum", finance: "momentum", china_internet: "momentum", consumer: "momentum",
  semi: "momentum", ev: "momentum", blue_chip: "momentum",
  dip_buy: "dip", mean_revert: "fade", contrarian: "fade", put_only: "put_only", breakout: "breakout",
  high_vol: "high_vol", low_vol: "low_vol", buy_rich_vol: "rich_vol", buy_cheap_vol: "cheap_vol",
  hedged: "hedged", diversified: "diversified", rotate_15d: "rotate", equal_weight: "basket",
};
const KIND_BY_BIAS = {
  follow_1d: "momentum", dip_call: "dip", fade_1d: "fade", always_put: "put_only", always_call: "momentum",
  big_move_follow: "breakout", highest_sigma: "high_vol", lowest_sigma: "low_vol",
  high_sigma_follow: "rich_vol", low_sigma_follow: "cheap_vol", both_sides: "hedged",
  one_per_market: "diversified", rotate: "rotate", rotate_named: "basket", named: "momentum",
};
export function kindFor(bot) {
  return KIND_BY_STYLE[bot.style] || KIND_BY_BIAS[bot.bias] || "momentum";
}

// Theme baskets (only symbols that exist in the live universe are used).
const THEMES = {
  tech: ["NVDA", "AAPL", "MSFT", "GOOGL", "META", "AMZN", "NFLX", "CRM", "ORCL", "ADBE", "AVGO", "AMD", "0700.HK", "1810.HK", "3690.HK", "1024.HK", "300059.SZ", "603501.SS"],
  finance: ["000001.SZ", "600036.SS", "601318.SS", "601398.SS", "601939.SS", "601288.SS", "600030.SS", "300059.SZ", "0388.HK", "0939.HK", "1398.HK", "3988.HK", "2318.HK", "2628.HK", "1299.HK", "JPM", "BAC", "GS", "MS", "V", "MA"],
  china_internet: ["BABA", "JD", "PDD", "BIDU", "NIO", "XPEV", "LI", "9988.HK", "0700.HK", "3690.HK", "1810.HK", "9618.HK", "9888.HK", "1024.HK", "9868.HK", "2015.HK"],
  consumer: ["600519.SS", "000858.SZ", "000568.SZ", "600809.SS", "603288.SS", "000333.SZ"],
  semi: ["NVDA", "AMD", "AVGO", "TSM", "INTC", "QCOM", "MU", "ASML", "AMAT", "LRCX", "688981.SS", "0981.HK", "002371.SZ", "603501.SS", "688256.SS"],
  ev: ["TSLA", "NIO", "XPEV", "LI", "1211.HK", "9868.HK", "2015.HK", "002594.SZ"],
};

function groupOf(kind, style) {
  if (kind === "dip" || kind === "fade") return "reversion";
  if (style === "low_vol" || style === "patient_30d" || style === "blue_chip" || style === "equal_weight" || style === "finance" || style === "consumer" || kind === "cheap_vol") return "patient";
  if (kind === "high_vol" || kind === "rich_vol" || kind === "hedged" || kind === "diversified" || kind === "rotate" || kind === "breakout") return "swing";
  return "momentum";
}

const CLOSE_RANGES = {
  // take-profit % of premium, stop-loss % of premium
  momentum: { tp: [0.45, 1.0], sl: [0.30, 0.50] },
  reversion: { tp: [0.25, 0.55], sl: [0.50, 0.75] },
  swing: { tp: [0.35, 0.85], sl: [0.35, 0.60] },
  patient: { tp: [0.80, 1.6], sl: [0.65, 0.90] },
};

export function personaFor(bot) {
  const id = String(bot.bot_id || bot.id || "unknown");
  const r = rngFor("persona:" + id);
  const kind = kindFor(bot);
  const grp = groupOf(kind, bot.style);
  const cr = CLOSE_RANGES[grp];
  const signals = ["d1", "d5", "d20"];
  const p = {
    id, kind, group: grp,
    poolPerMarket: 28 + Math.floor(r() * 33),
    noise: 0.35 + r() * 0.9,
    flip: 0.03 + r() * 0.12,
    activity: 0.5 + r() * 0.5,
    signal: signals[Math.floor(r() * 3)],
    marketWeight: { CN: r() * 0.9, HK: r() * 0.9, US: r() * 0.9 },
    tenor15: r(),
    sizeTilt: r(),
    breakoutMin: 0.015 + r() * 0.025,
    putMode: r() < 0.5 ? "weak" : "overbought",
    closeEager: 0.6 + r() * 0.4,
    tp: cr.tp[0] + r() * (cr.tp[1] - cr.tp[0]),
    sl: cr.sl[0] + r() * (cr.sl[1] - cr.sl[0]),
  };
  return p;
}

// ---------- universe index ----------
function quantile(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))];
}

/** rows: [{symbol,name,market,sigma,close,prev_close,rank,r5,r20}] */
export function buildIndex(rows) {
  const list = (rows || []).filter((u) => u && u.symbol && u.market && Number(u.sigma) > 0 && Number(u.close || u.price) > 0);
  const byMarket = { CN: [], HK: [], US: [] };
  const bySymbol = new Map();
  list.forEach((u) => {
    const row = Object.assign({}, u, { sigma: Number(u.sigma), close: Number(u.close || u.price) });
    if (!byMarket[row.market]) byMarket[row.market] = [];
    byMarket[row.market].push(row);
    bySymbol.set(row.symbol, row);
  });
  const sigmaQ = {};
  Object.keys(byMarket).forEach((m) => {
    const s = byMarket[m].map((u) => u.sigma).sort((a, b) => a - b);
    sigmaQ[m] = { p20: quantile(s, 0.2), p40: quantile(s, 0.4), p60: quantile(s, 0.6), p80: quantile(s, 0.8) };
  });
  return { rows: list, byMarket, bySymbol, sigmaQ };
}

function snapshotReturn(u, sig) {
  const c = Number(u.close) || 0;
  if (sig === "d5") return u.r5 != null ? Number(u.r5) : 0;
  if (sig === "d20") return u.r20 != null ? Number(u.r20) : 0;
  const p = Number(u.prev_close) || 0;
  return c > 0 && p > 0 ? c / p - 1 : 0;
}

/** Signal with live quote: 1d move is price vs prev close; 5d/20d chain the live move onto history. */
function liveSignal(u, quote, sig) {
  if (!quote || !(quote.price > 0)) return snapshotReturn(u, sig);
  const prev = quote.prev > 0 ? quote.prev : Number(u.close) || 0;
  const d1 = prev > 0 ? quote.price / prev - 1 : 0;
  if (sig === "d1") return d1;
  const hist = snapshotReturn(u, sig);
  const live = Number(u.close) > 0 ? quote.price / Number(u.close) - 1 : 0;
  return (1 + hist) * (1 + live) - 1;
}

function eligible(kind, style, u, index) {
  const q = (index.sigmaQ[u.market] || {});
  if (kind === "high_vol") return u.sigma >= q.p80;
  if (kind === "low_vol") return u.sigma <= q.p20;
  if (kind === "rich_vol") return u.sigma >= q.p60;
  if (kind === "cheap_vol") return u.sigma <= q.p40;
  if (style === "blue_chip") return u.rank != null && u.rank <= 60;
  return true;
}

/** A bot's own stable stock pool: hash-ordered subset of the universe, per market it trades. */
export function poolFor(bot, persona, index) {
  const markets = (bot.markets && bot.markets.length ? bot.markets : ["CN", "HK", "US"]);
  const out = [];
  markets.forEach((m) => {
    const all = index.byMarket[m] || [];
    let cand = all.filter((u) => eligible(persona.kind, bot.style, u, index));
    const theme = THEMES[bot.style];
    if (theme) {
      const set = new Set(theme);
      const themed = cand.filter((u) => set.has(u.symbol));
      if (themed.length) cand = themed;
      else if (["tech", "finance", "china_internet", "consumer", "semi", "ev"].includes(bot.style)) cand = [];
    }
    const scored = cand.map((u) => ({ u, k: hash01(persona.id + "|" + u.symbol) }));
    scored.sort((a, b) => a.k - b.k);
    const n = persona.kind === "basket" ? 12 : persona.poolPerMarket;
    scored.slice(0, n).forEach((x) => out.push(x.u));
  });
  return out;
}

// ---------- decisions ----------
function sideAllowed(bot, side) {
  const sides = (bot.sides && bot.sides.length) ? bot.sides : ["call", "put"];
  return sides.includes(side);
}

/**
 * Score one candidate for this bot's rule. Returns { side, score } or null (not interested).
 * Higher score = more attractive. `sig` is the bot's own lookback return.
 */
function judge(bot, persona, u, sig, d1, scale, rng) {
  const kind = persona.kind;
  const z = sig / scale;
  let side = null; let score = 0;
  if (kind === "momentum") {
    side = sig >= 0 ? "call" : "put";
    score = Math.abs(z);
  } else if (kind === "dip") {
    if (!(sig < 0)) return null;
    side = "call"; score = -z;
  } else if (kind === "fade") {
    side = sig >= 0 ? "put" : "call"; score = Math.abs(z);
  } else if (kind === "put_only") {
    side = "put"; score = persona.putMode === "weak" ? -z : z;
  } else if (kind === "breakout") {
    if (Math.abs(d1) < persona.breakoutMin) return null;
    side = d1 > 0 ? "call" : "put"; score = Math.abs(d1) / scale;
  } else if (kind === "high_vol") {
    side = sig >= 0 ? "call" : "put"; score = u.sigma * 4 + Math.abs(z) * 0.3;
  } else if (kind === "low_vol") {
    side = "call"; score = -u.sigma * 4 + z * 0.3;
  } else if (kind === "rich_vol") {
    side = sig >= 0 ? "call" : "put"; score = Math.abs(z) + u.sigma;
  } else if (kind === "cheap_vol") {
    side = sig >= 0 ? "call" : "put"; score = Math.abs(z) - u.sigma;
  } else if (kind === "hedged") {
    side = "both"; score = Math.abs(z);
  } else {
    // diversified / rotate / basket: pick with no view on direction
    side = sig >= 0 ? "call" : "put"; score = 0;
  }
  if (side !== "both" && !sideAllowed(bot, side)) return null;
  if (side !== "both" && rng() < persona.flip && (bot.sides || []).length > 1 && kind !== "put_only") {
    side = side === "call" ? "put" : "call";
  }
  return { side, score };
}

function spread(values) {
  if (!values.length) return 0.01;
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  const v = values.reduce((a, b) => a + (b - m) * (b - m), 0) / values.length;
  return Math.max(Math.sqrt(v), 0.003);
}

function rankCandidates(bot, persona, rows, quotes, rng, signals) {
  const view = rows.map((u) => {
    const q = quotes ? quotes[u.symbol] : null;
    return { u, q, sig: liveSignal(u, q, persona.signal), d1: liveSignal(u, q, "d1") };
  });
  const scale = spread(view.map((v) => v.sig));
  const ranked = [];
  view.forEach((v) => {
    const j = judge(bot, persona, v.u, v.sig, v.d1, scale, rng);
    if (!j) return;
    const mw = persona.marketWeight[v.u.market] || 0;
    const tot = j.score + mw + gauss(rng) * persona.noise;
    ranked.push({ u: v.u, q: v.q, side: j.side, score: tot, sig: v.sig, d1: v.d1 });
  });
  ranked.sort((a, b) => b.score - a.score);
  if (signals) signals.scale = scale;
  return ranked;
}

function botRng(bot, now, tag) {
  return rngFor("tick:" + tickKey(now) + ":" + tag + ":" + bot.bot_id);
}

/** Stage 1 (snapshot data): does this bot trade this tick, and which few stocks does it look at? */
export function shortlistFor(bot, index, now, openMarkets, held, limits, tradeProbability) {
  const persona = personaFor(bot);
  const open = openMarkets || [];
  const lim = limits || DEFAULT_LIMITS;
  const want = Math.max(1, Math.min(bot.max_new_per_run || 1, lim.max_new_orders_per_run || 2));
  const rng = botRng(bot, now, "s1");
  const p = Math.min(1, persona.activity * (tradeProbability == null ? 1 : tradeProbability));
  if (rng() > p) return { bot, persona, want, candidates: [], reason: "本轮按自己的节奏休息" };
  const pool = poolFor(bot, persona, index).filter((u) => open.includes(u.market) && !(held && held.has(u.symbol)));
  if (!pool.length) return { bot, persona, want, candidates: [], reason: "自选池里没有开市中且未持有的标的" };
  let candidates;
  if (persona.kind === "diversified") {
    candidates = [];
    ["CN", "HK", "US"].forEach((m) => {
      const one = pool.filter((u) => u.market === m);
      if (one.length) candidates.push(one[Math.floor(rng() * one.length)]);
    });
  } else if (persona.kind === "basket") {
    const k = tickKey(now);
    const base = pool.slice().sort((a, b) => hash01(persona.id + a.symbol) - hash01(persona.id + b.symbol));
    candidates = [base[k % base.length], base[(k + 1) % base.length]].filter(Boolean);
  } else if (persona.kind === "rotate") {
    const picks = [];
    const bucket = pool.slice();
    for (let i = 0; i < 3 && bucket.length; i++) picks.push(bucket.splice(Math.floor(rng() * bucket.length), 1)[0]);
    candidates = picks;
  } else {
    const ranked = rankCandidates(bot, persona, pool, null, rng);
    candidates = ranked.slice(0, want * 2 + 2).map((x) => x.u);
  }
  const uniq = [];
  const seen = new Set();
  candidates.forEach((u) => { if (!seen.has(u.symbol)) { seen.add(u.symbol); uniq.push(u); } });
  return { bot, persona, want, candidates: uniq, reason: uniq.length ? null : "这一轮没有看中的标的" };
}

function sizeCents(bot, persona, rng, limits) {
  const lo = Number(bot.notional_lo != null ? bot.notional_lo : 2000);
  const hi = Number(bot.notional_hi != null ? bot.notional_hi : lo);
  const frac = Math.min(1, Math.max(0, 0.15 + persona.sizeTilt * 0.55 + (rng() - 0.5) * 0.5));
  let coins = Math.round((lo + (hi - lo) * frac) / 10) * 10;
  const minC = (limits && limits.min_notional_coins) || 2000;
  const maxC = (limits && limits.max_notional_coins) || 30000;
  coins = Math.max(minC, Math.min(maxC, coins));
  return coins * 100;
}

function tenorFor(bot, persona, rng) {
  const ts = (bot.tenors && bot.tenors.length) ? bot.tenors : [15, 30];
  if (ts.length === 1) return ts[0];
  return rng() < persona.tenor15 ? Math.min.apply(null, ts) : Math.max.apply(null, ts);
}

/** Stage 2 (live quotes): final choice of symbol / side / tenor / size for this tick. */
export function finalizeFor(short, quotes, now, limits) {
  const { bot, persona, want } = short;
  if (!short.candidates.length) return { bot, persona, orders: [], reason: short.reason };
  const rng = botRng(bot, now, "s2");
  const live = short.candidates.filter((u) => quotes && quotes[u.symbol] && quotes[u.symbol].price > 0);
  if (!live.length) return { bot, persona, orders: [], reason: "候选标的拿不到新鲜行情" };
  let ranked;
  if (["diversified", "basket", "rotate"].includes(persona.kind)) {
    ranked = live.map((u) => {
      const q = quotes[u.symbol];
      const sig = liveSignal(u, q, persona.signal);
      let side = sig >= 0 ? "call" : "put";
      if (!sideAllowed(bot, side)) side = bot.sides && bot.sides[0] || "call";
      if ((bot.sides || []).length > 1 && rng() < persona.flip) side = side === "call" ? "put" : "call";
      return { u, q, side, score: 0, sig };
    });
  } else {
    ranked = rankCandidates(bot, persona, live, quotes, rng);
  }
  if (!ranked.length) return { bot, persona, orders: [], reason: "按自己的规则这一轮没有合适的" };
  const orders = [];
  const taken = new Set();
  for (const x of ranked) {
    if (orders.length >= want) break;
    if (taken.has(x.u.symbol)) continue;
    taken.add(x.u.symbol);
    const sides = x.side === "both" ? ["call", "put"] : [x.side];
    const tenor = tenorFor(bot, persona, rng);
    for (const side of sides) {
      if (orders.length >= want) break;
      orders.push({
        symbol: x.u.symbol,
        name: x.u.name,
        market: x.u.market,
        side,
        tenor,
        notional_cents: sizeCents(bot, persona, rng, limits),
        sigma: x.u.sigma,
        sigma_source: x.u.sigma_source || "universe",
        price: x.q.price,
        prev_close: x.q.prev > 0 ? x.q.prev : x.u.prev_close,
        tick_time: x.q.time || null,
        delayed: !!x.q.delayed,
        price_source: x.q.source || "tencent",
        view: Math.round(x.sig * 10000) / 100,
      });
    }
  }
  return { bot, persona, orders, reason: orders.length ? null : "这一轮没有符合条件的下单" };
}

// ---------- early close ----------
function normCdf(x) {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

export function bsPrice(side, spot, strike, years, sigma) {
  if (!(spot > 0) || !(strike > 0)) return 0;
  if (!(years > 0) || !(sigma > 0)) return side === "call" ? Math.max(spot - strike, 0) : Math.max(strike - spot, 0);
  const sq = Math.sqrt(years);
  const d1 = (Math.log(spot / strike) + 0.5 * sigma * sigma * years) / (sigma * sq);
  const d2 = d1 - sigma * sq;
  return side === "call"
    ? spot * normCdf(d1) - strike * normCdf(d2)
    : strike * normCdf(-d2) - spot * normCdf(-d1);
}

export function daysBetween(isoA, isoB) {
  return Math.round((Date.parse(String(isoA).slice(0, 10)) - Date.parse(String(isoB).slice(0, 10))) / 86400000);
}

export function positionValueCents(pos, price, sigma, todayIso) {
  const days = Math.max(0, daysBetween(pos.expiry_date, todayIso));
  const strike = Number(pos.strike);
  const v = bsPrice(pos.side, price, strike, days / 365, sigma > 0 ? sigma : Number(pos.sigma));
  return Math.floor(v / strike * Number(pos.notional_cents) + 0.5);
}

/**
 * Should this bot cash out this position now? Returns { close, pnl_pct, why } .
 * Take-profit / stop-loss levels are the bot's own (by style group, then individual).
 */
export function closeDecision(pos, quote, sigma, now, minHoldMs) {
  const persona = personaFor({ bot_id: pos.bot_id, style: pos.style });
  const today = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const value = positionValueCents(pos, quote.price, sigma, today);
  const premium = Number(pos.premium_cents) || 0;
  const pnl = premium > 0 ? (value - premium) / premium : 0;
  const base = { close: false, pnl_pct: Math.round(pnl * 1000) / 10, value_cents: value, persona };
  const heldMs = now.getTime() - Date.parse(pos.opened_at);
  if (heldMs < (minHoldMs == null ? 20 * 60000 : minHoldMs)) return base;
  const rng = rngFor("close:" + tickKey(now) + ":" + pos.id);
  const daysLeft = daysBetween(pos.expiry_date, today);
  let why = null;
  if (pnl >= persona.tp) why = "止盈";
  else if (pnl <= -persona.sl) why = "止损";
  else if (daysLeft <= 2 && pnl >= 0.1 && persona.group !== "patient") why = "临近到期落袋";
  if (!why) return base;
  if (rng() > persona.closeEager) return base;
  return Object.assign(base, { close: true, why });
}
