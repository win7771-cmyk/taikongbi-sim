"use strict";

const T = require("../../site/js/pricing.js");
const marketMod = require("./market");
const quotes = require("./quotes");
const ledger = require("./ledger");
const { todayBeijing } = require("./orders");

function fail(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

async function settleOne(db, position, settlePrice, settleDate, howLabel, tick) {
  const { rows } = await db.query("SELECT app.settle_position($1, $2::jsonb) AS r", [
    position.id,
    JSON.stringify({
      price: settlePrice,
      settle_date: settleDate,
      how: howLabel || "到期结算",
      prev_close: tick && tick.prev,
      source: tick && tick.source,
      delayed: !!(tick && tick.delayed),
      tick_time: tick && tick.time,
    }),
  ]);
  const r = ledger.asObj(rows[0].r);
  return {
    ok: true,
    position: r.position,
    payoff_cents: Number(r.payoff_cents),
    pnl_cents: Number(r.pnl_cents),
    minted_cents: Number(r.minted_cents || 0),
    burned_cents: Number(r.burned_cents || 0),
    paid_from_treasury_cents: Number(r.paid_from_treasury_cents || 0),
    returned_to_treasury_cents: Number(r.returned_to_treasury_cents || 0),
  };
}

async function priceForSettlement(underlying, opts) {
  const live = await quotes.livePrice(underlying);
  if (live && live.price > 0) return live;
  if (opts && opts.allowFallback === false) return live;
  return quotes.fallbackPrice(underlying);
}

async function settleExpired(db, opts) {
  const today = (opts && opts.asOf) || todayBeijing();
  const file = marketMod.loadMarket(opts && opts.marketPath);
  const { rows } = await db.query(
    "SELECT * FROM app.positions WHERE status = 'open' AND expiry_date <= $1 ORDER BY expiry_date, opened_at",
    [today]
  );
  const results = [];
  for (const position of rows) {
    const underlying = marketMod.findUnderlying(file, position.symbol);
    if (!underlying) {
      results.push({ ok: false, id: position.id, error: "标的已下架，未自动结算" });
      continue;
    }
    let tick = null;
    if (opts && opts.priceBySymbol && opts.priceBySymbol[position.symbol] > 0) {
      tick = { price: opts.priceBySymbol[position.symbol], source: "override", prev: null, time: null, delayed: false };
    } else {
      tick = await priceForSettlement(underlying, opts);
    }
    if (!tick || !(tick.price > 0)) {
      results.push({ ok: false, id: position.id, error: "取不到结算价" });
      continue;
    }
    try {
      const result = await settleOne(db, position, tick.price, today, "到期结算", tick);
      results.push(result);
    } catch (err) {
      results.push({ ok: false, id: position.id, error: err.message });
    }
  }
  return { as_of: today, results };
}

module.exports = { settleOne, settleExpired, priceForSettlement };
