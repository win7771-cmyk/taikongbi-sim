"use strict";

const ledger = require("./ledger");

function num(row, keys) {
  if (!row) return row;
  const out = Object.assign({}, row);
  keys.forEach((k) => {
    if (out[k] != null) out[k] = Number(out[k]);
  });
  return out;
}

async function overview(db) {
  const { rows } = await db.query("SELECT app.admin_overview() AS r");
  const data = ledger.asObj(rows[0].r) || {};
  const totals = data.totals || {};
  return {
    totals: {
      issued_cents: Number(totals.issued_cents || 0),
      minted_cents: Number(totals.minted_cents || 0),
      burned_cents: Number(totals.burned_cents || 0),
      circulating_cents: Number(totals.circulating_cents || 0),
      balance_cents: Number(totals.balance_cents || 0),
      escrow_cents: Number(totals.escrow_cents || 0),
      ok: !!totals.ok,
    },
    system_pnl_cents: Number(data.system_pnl_cents || 0),
    fees_burned_cents: Number(data.fees_burned_cents || 0),
    clients: (data.clients || []).map((row) => num(row, [
      "balance_cents", "escrow_cents", "profit_minted_cents", "loss_burned_cents",
      "fees_cents", "open_positions",
    ])),
    exposure: (data.exposure || []).map((row) => num(row, ["notional_cents", "premium_cents", "positions"])),
    large_orders: data.large_orders || [],
    large_notional_cents: Number(data.large_notional_cents || ledger.LARGE_NOTIONAL_CENTS),
  };
}

module.exports = { overview };
