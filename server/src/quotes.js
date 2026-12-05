"use strict";

const live = require("../../site/js/live.js");

async function fetchTicks(underlyings) {
  if (!underlyings || !underlyings.length) return {};
  return live.fetchQuotes(underlyings);
}

async function livePrice(underlying) {
  if (!underlying) return null;
  try {
    const ticks = await fetchTicks([underlying]);
    const tick = ticks[underlying.symbol];
    if (tick && tick.price > 0) {
      return {
        price: tick.price,
        prev: tick.prev || underlying.prev_close || null,
        time: tick.time || null,
        delayed: !!tick.delayed,
        source: "tencent",
      };
    }
  } catch (err) {
    return { error: err.message || String(err) };
  }
  return { error: "行情源没有返回价格" };
}

function fallbackPrice(underlying) {
  if (!underlying || !(underlying.price > 0)) return null;
  return {
    price: underlying.price,
    prev: underlying.prev_close || null,
    time: underlying.price_time || underlying.as_of || null,
    delayed: false,
    source: "market.json",
  };
}

module.exports = { fetchTicks, livePrice, fallbackPrice };
