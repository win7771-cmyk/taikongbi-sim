"use strict";

const T = require("../../site/js/pricing.js");
const marketMod = require("./market");
const quotes = require("./quotes");
const ledger = require("./ledger");

function todayBeijing(now) {
  const d = now ? new Date(now) : new Date();
  const bj = new Date(d.getTime() + 8 * 3600000);
  return bj.toISOString().slice(0, 10);
}

const PRICE_TOLERANCE = 0.005;
function pricesMoved(a, b, tol) {
  const t = tol == null ? PRICE_TOLERANCE : tol;
  if (!(a > 0) || !(b > 0)) return a !== b;
  return Math.abs(a - b) / Math.max(a, b) > t;
}

function pricesDiffer(a, b) {
  if (!(a > 0) || !(b > 0)) return a !== b;
  return Math.abs(a - b) / Math.max(a, b) > 1e-6 && Math.abs(a - b) >= 5e-5;
}

function fail(status, message, extra) {
  const err = new Error(message);
  err.status = status;
  if (extra) Object.assign(err, extra);
  return err;
}

async function resolveQuote(symbol, opts) {
  const file = marketMod.loadMarket(opts && opts.marketPath);
  const underlying = marketMod.findUnderlying(file, symbol);
  if (!underlying) throw fail(404, "找不到这只股票");
  if (!(underlying.sigma > 0)) throw fail(400, "没有波动率，无法定价");
  let tick = null;
  if (opts && opts.priceBySymbol && opts.priceBySymbol[symbol] > 0) {
    tick = {
      price: opts.priceBySymbol[symbol],
      prev: underlying.prev_close || null,
      time: null,
      delayed: false,
      source: "test",
    };
  } else {
    tick = await quotes.livePrice(underlying);
    if (!tick || !tick.price) {
      if (opts && opts.allowFallback) {
        tick = quotes.fallbackPrice(underlying);
      }
    }
  }
  if (!tick || !(tick.price > 0)) {
    throw fail(503, "现在取不到实时价，暂不能下单" + (tick && tick.error ? "：" + tick.error : ""));
  }
  return { underlying, tick, file };
}

function buildQuote(underlying, tick, side, tenor, notionalCents) {
  if (side !== "call" && side !== "put") throw fail(400, "方向只支持看涨或看跌");
  if (tenor !== 15 && tenor !== 30) throw fail(400, "期限只支持 15 天或 30 天");
  if (!(notionalCents >= T.MIN_NOTIONAL_CENTS)) throw fail(400, "名义本金至少 100 枚");
  const q = T.quoteCents(underlying.sigma, tenor, notionalCents);
  if (!Number.isFinite(q.rate) || q.premiumCents < 0) throw fail(400, "无法定价");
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
    delayed: !!tick.delayed,
    quote: q,
    expiry_date: T.addDays(tradeDate, tenor),
    opened_on: tradeDate,
  };
}

async function preview(symbol, side, tenor, notionalCents, opts) {
  const resolved = await resolveQuote(symbol, opts);
  return Object.assign(buildQuote(resolved.underlying, resolved.tick, side, tenor, notionalCents), {
    tick: resolved.tick,
    underlying: resolved.underlying,
  });
}

async function placeOrder(db, userId, body, opts) {
  const side = body.side;
  const tenor = Number(body.tenor);
  const notional = Number(body.notional_cents);
  const previewed = await preview(body.symbol, side, tenor, notional, opts);
  if (body.expected_price != null && pricesMoved(Number(body.expected_price), previewed.price)) {
    throw fail(409, "价格已更新，请确认后再支付", { code: "PRICE_CHANGED", preview: previewed });
  }

  try {
    const { rows } = await db.query("SELECT app.place_order($1, $2::jsonb) AS r", [
      userId,
      JSON.stringify({
        symbol: previewed.symbol,
        name: previewed.name,
        market: previewed.market,
        side,
        tenor,
        notional_cents: notional,
        strike: previewed.strike,
        sigma: previewed.sigma,
        sigma_source: previewed.sigma_source,
        price: previewed.price,
        prev_close: previewed.tick.prev,
        price_source: previewed.price_source,
        delayed: previewed.delayed,
        tick_time: previewed.price_time,
        opened_on: previewed.opened_on,
        expiry_date: previewed.expiry_date,
        expected_price: body.expected_price != null ? previewed.price : null,
      }),
    ]);
    const r = ledger.asObj(rows[0].r);
    const quote = {
      rate: Number(r.quote.rate),
      premiumCents: Number(r.quote.premium_cents),
      feeCents: Number(r.quote.fee_cents),
      totalCents: Number(r.quote.total_cents),
    };
    return {
      ok: true,
      position: r.position,
      quote,
      account: ledger.numFields(r.account, ["balance_cents", "escrow_cents"]),
      preview: previewed,
    };
  } catch (err) {
    const msg = err.message || String(err);
    if (msg.includes("余额不足")) throw fail(400, "余额不足");
    if (msg.includes("价格已更新")) {
      throw fail(409, "价格已更新，请确认后再支付", { code: "PRICE_CHANGED", preview: previewed });
    }
    if (msg.includes("账户不存在")) throw fail(400, "账户不存在");
    throw err;
  }
}

module.exports = { todayBeijing, pricesDiffer, pricesMoved, PRICE_TOLERANCE, preview, placeOrder, resolveQuote, buildQuote };
