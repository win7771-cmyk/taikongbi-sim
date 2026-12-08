import { CORS, json } from "../_shared/cors.js";
import { env, rpc, userFromJwt, isServiceRole } from "../_shared/supabase.js";
import { buildQuote, findUnderlying, livePrice, loadMarket, pricesMoved } from "../_shared/formula.js";
import { universeUnderlying } from "../_shared/universe.js";

const US_MAX_TICK_AGE_MIN = 45;
const DEFAULT_MARKET = "https://win7771-cmyk.github.io/taikongbi-sim/data/market.json";

async function resolveMarketAndTick(symbol, opts) {
  // Tests may pass a market.json-like file; live orders always use the server universe list.
  let file = opts.market || null;
  let underlying = null;
  if (file) {
    underlying = findUnderlying(file, symbol);
  } else {
    underlying = await universeUnderlying(symbol, opts);
    if (!underlying && env("UNIVERSE_FALLBACK_MARKET_JSON", "") === "1") {
      file = await loadMarket(env("MARKET_JSON_URL", DEFAULT_MARKET), opts.fetchImpl);
      underlying = findUnderlying(file, symbol);
    }
  }
  if (!underlying) throw Object.assign(new Error("找不到这只股票"), { status: 404 });
  if (underlying.active === false) {
    throw Object.assign(new Error("这只股票已不在可交易名单里，暂不能新开仓（已有持仓照常到期结算）"), { status: 400 });
  }
  if (!(underlying.sigma > 0)) throw Object.assign(new Error("没有波动率，无法定价"), { status: 400 });
  let tick;
  if (opts.priceBySymbol && opts.priceBySymbol[symbol] > 0) {
    tick = { price: opts.priceBySymbol[symbol], prev: underlying.prev_close || null, time: null, delayed: false, source: "test" };
  } else {
    tick = await livePrice(underlying, opts.fetchImpl, { extended: true });
  }
  if (!tick || !(tick.price > 0)) throw Object.assign(new Error("现在取不到实时价，暂不能下单"), { status: 503 });
  if (underlying.market === "US" && tick.time && !(opts.priceBySymbol && opts.priceBySymbol[symbol] > 0) && !opts.previewOnly) {
    const ageMin = (Date.now() - Date.parse(tick.time)) / 60000;
    if (ageMin > US_MAX_TICK_AGE_MIN) {
      throw Object.assign(new Error("美股夜盘暂无新报价（这只股票最近一笔成交在 " + Math.round(ageMin) + " 分钟前），暂不能下单"), { status: 503, code: "NO_FRESH_QUOTE" });
    }
  }
  return { file, underlying, tick };
}

export async function handlePlaceOrder(req, opts) {
  const options = opts || {};
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { ok: false, error: "只支持 POST" });

  const user = userFromJwt(req);
  if (!user || !user.id) return json(401, { ok: false, error: "未登录" });

  let body = {};
  try { body = await req.json(); } catch { body = {}; }

  let userId = user.id;
  if (isServiceRole(user, req) && body.user_id) userId = body.user_id;

  const side = body.side;
  const tenor = Number(body.tenor);
  const notional = Number(body.notional_cents);
  const previewOnly = body.preview === true || body.quote_only === true;

  try {
    const resolved = await resolveMarketAndTick(body.symbol, Object.assign({}, options, { previewOnly }));
    const previewed = buildQuote(resolved.underlying, resolved.tick, side, tenor, notional);
    if (body.expected_price != null && pricesMoved(Number(body.expected_price), previewed.price)) {
      return json(409, {
        ok: false,
        error: "价格已更新，请确认后再支付",
        code: "PRICE_CHANGED",
        price: previewed.price,
        preview: { price: previewed.price, quote: previewed.quote, expiry_date: previewed.expiry_date },
      });
    }
    if (previewOnly) {
      return json(200, Object.assign({ ok: true }, previewed, { quote: previewed.quote }));
    }
    const result = await rpc("place_order", {
      p_user_id: userId,
      p_order: {
        symbol: previewed.symbol,
        name: previewed.name,
        market: previewed.market,
        side: previewed.side,
        tenor: previewed.tenor,
        notional_cents: previewed.notional_cents,
        strike: previewed.strike,
        sigma: previewed.sigma,
        sigma_source: previewed.sigma_source,
        price: previewed.price,
        prev_close: previewed.prev_close,
        price_source: previewed.price_source,
        delayed: previewed.delayed,
        tick_time: previewed.price_time,
        opened_on: previewed.opened_on,
        expiry_date: previewed.expiry_date,
        // within tolerance: fill at the server price (premium is the same, only the strike moves)
        expected_price: body.expected_price != null ? previewed.price : null,
        // T-13: idempotency key from the client (optional; older clients send none)
        request_id: body.request_id != null ? String(body.request_id).slice(0, 80) : null,
      },
    }, options);
    return json(200, { ok: true, result, preview: previewed, quote: previewed.quote });
  } catch (err) {
    const status = err.status || 400;
    const bodyOut = { ok: false, error: err.message || "下单失败" };
    if (err.code === "NO_FRESH_QUOTE") bodyOut.code = "NO_FRESH_QUOTE";
    const det = String((err.payload && err.payload.details) || "");
    if (det.indexOf("RISK_LIMIT") === 0) {
      bodyOut.code = "RISK_LIMIT";
      bodyOut.limit = det.split(":")[1] || "";
      bodyOut.room_cents = Number((err.payload && err.payload.hint) || 0);
      return json(422, bodyOut);
    }
    if (String(err.message || "").includes("价格已更新")) {
      bodyOut.code = "PRICE_CHANGED";
      return json(409, bodyOut);
    }
    return json(status, bodyOut);
  }
}

if (typeof Deno !== "undefined" && typeof Deno.serve === "function") {
  Deno.serve((req) => handlePlaceOrder(req));
}
