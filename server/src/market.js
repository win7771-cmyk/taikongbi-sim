"use strict";

const fs = require("fs");
const path = require("path");

const DEFAULT_PATH = path.join(__dirname, "..", "..", "site", "data", "market.json");

function loadMarket(filePath) {
  const p = filePath || process.env.MARKET_JSON_PATH || DEFAULT_PATH;
  const data = JSON.parse(fs.readFileSync(p, "utf8"));
  if (!data || !Array.isArray(data.underlyings)) {
    throw new Error("market.json is missing underlyings");
  }
  return data;
}

function findUnderlying(market, symbol) {
  const list = market && market.underlyings ? market.underlyings : [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].symbol === symbol) return list[i];
  }
  return null;
}

module.exports = { loadMarket, findUnderlying, DEFAULT_PATH };
