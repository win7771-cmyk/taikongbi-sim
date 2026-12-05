export const DEFAULT_LIMITS = {
  min_notional_coins: 2000,
  max_notional_coins: 30000,
  max_open_positions: 8,
  max_new_orders_per_run: 2,
  min_balance_buffer_mult: 2,
};

export function midSigma(list) {
  const sig = (list || []).map((u) => Number(u.sigma) || 0).filter((s) => s > 0).sort((a, b) => a - b);
  if (!sig.length) return 0;
  return sig[Math.floor(sig.length / 2)];
}

export function changePct(u) {
  if (!(u.price > 0) || !(u.prev_close > 0)) return 0;
  return (u.price - u.prev_close) / u.prev_close;
}

function pick(list, n, rng) {
  const copy = list.slice();
  const out = [];
  while (copy.length && out.length < n) {
    const i = Math.floor(rng() * copy.length);
    out.push(copy.splice(i, 1)[0]);
  }
  return out;
}

export function rngFor(seed) {
  let h = 2166136261;
  const s = String(seed);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return function () {
    h += 0x6D2B79F5;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function sizeFor(bot, rng, limits) {
  const lo = Number(bot.notional_lo != null ? bot.notional_lo : (bot.notional_coins && bot.notional_coins[0]) || 2000);
  const hi = Number(bot.notional_hi != null ? bot.notional_hi : (bot.notional_coins && bot.notional_coins[1]) || lo);
  const coins = Math.round(lo + (hi - lo) * rng());
  const minC = (limits && limits.min_notional_coins) || 2000;
  const maxC = (limits && limits.max_notional_coins) || 30000;
  return Math.max(minC, Math.min(maxC, coins)) * 100;
}

export function sideFor(bot, underlying) {
  const chg = changePct(underlying);
  const sides = bot.sides || ["call"];
  const bias = bot.bias || "follow_1d";
  if (bias === "always_put") return "put";
  if (bias === "always_call") return "call";
  if (bias === "dip_call") return chg < 0 ? "call" : null;
  if (bias === "fade_1d") return chg >= 0 ? "put" : "call";
  if (bias === "big_move_follow") {
    if (Math.abs(chg) < 0.01) return null;
    return chg > 0 ? "call" : "put";
  }
  if (bias === "both_sides") return sides;
  if (sides.length === 1) return sides[0];
  if (bias === "follow_1d" || bias === "low_sigma_follow" || bias === "high_sigma_follow" || bias === "rotate" || bias === "one_per_market" || bias === "named" || bias === "rotate_named" || bias === "highest_sigma" || bias === "lowest_sigma") {
    return chg >= 0 ? (sides.includes("call") ? "call" : sides[0]) : (sides.includes("put") ? "put" : sides[0]);
  }
  return sides[0];
}

export function candidatesFor(bot, marketFile, openMarkets) {
  const allowed = (bot.markets || []).filter((m) => (openMarkets || []).includes(m));
  let list = (marketFile.underlyings || []).filter((u) => allowed.includes(u.market) && u.sigma > 0 && u.price > 0);
  if (bot.symbols && bot.symbols.length) {
    list = list.filter((u) => bot.symbols.includes(u.symbol));
  }
  return list;
}

export function planForBot(bot, marketFile, now, limits, openMarkets) {
  const list = candidatesFor(bot, marketFile, openMarkets);
  if (!list.length) return { bot, orders: [], reason: "该风格的市场目前休市，或没有符合条件的标的" };
  const mid = midSigma(marketFile.underlyings || []);
  let pool = list.slice();
  if (bot.bias === "highest_sigma" || bot.bias === "high_sigma_follow") {
    pool.sort((a, b) => b.sigma - a.sigma);
    if (bot.bias === "high_sigma_follow" && mid > 0) pool = pool.filter((u) => u.sigma >= mid);
  } else if (bot.bias === "lowest_sigma" || bot.bias === "low_sigma_follow") {
    pool.sort((a, b) => a.sigma - b.sigma);
    if (bot.bias === "low_sigma_follow" && mid > 0) pool = pool.filter((u) => u.sigma <= mid);
  }
  if (!pool.length) return { bot, orders: [], reason: "当前没有符合波动率条件的标的" };

  const bj = new Date((now || new Date()).getTime() + 8 * 3600000);
  const todayKey = bj.toISOString().slice(0, 10) + ":" + bot.id;
  const r = rngFor(todayKey);
  const want = Math.min(bot.max_new_per_run || 1, (limits && limits.max_new_orders_per_run) || 2);
  let picks;
  if (bot.bias === "one_per_market") {
    picks = [];
    ["CN", "HK", "US"].forEach((m) => {
      const one = pool.filter((u) => u.market === m);
      if (one.length) picks.push(one[Math.floor(r() * one.length)]);
    });
    picks = picks.slice(0, want);
  } else if (bot.bias === "rotate_named" || bot.bias === "rotate") {
    const idx = Math.floor(r() * pool.length);
    picks = pool.slice(idx, idx + want);
    if (picks.length < want) picks = picks.concat(pool.slice(0, want - picks.length));
  } else {
    picks = pick(pool.slice(0, Math.max(6, want * 3)), want, r);
  }

  const orders = [];
  picks.forEach((u) => {
    const sideVal = sideFor(bot, u);
    const sides = Array.isArray(sideVal) ? sideVal : (sideVal ? [sideVal] : []);
    const tenor = bot.tenors[Math.floor(r() * bot.tenors.length)];
    sides.forEach((side) => {
      if (orders.length >= want) return;
      const notional = sizeFor(bot, r, limits);
      if (notional > ((limits && limits.max_notional_coins) || 30000) * 100) return;
      orders.push({
        symbol: u.symbol,
        name: u.name,
        market: u.market,
        side,
        tenor,
        notional_cents: notional,
        sigma: u.sigma,
        sigma_source: u.sigma_source,
        price: u.price,
        prev_close: u.prev_close,
      });
    });
  });
  return { bot, orders, reason: orders.length ? null : "这一轮没有符合条件的下单" };
}

export function planAll(traders, marketFile, now, openMarkets, limits) {
  const cap = limits || DEFAULT_LIMITS;
  const open = openMarkets || [];
  const list = Array.isArray(traders) ? traders : (traders && traders.traders) || [];
  const plans = list.map((bot) => planForBot(bot, marketFile, now, cap, open));
  return { as_of: (now || new Date()).toISOString(), open_markets: open, plans };
}

