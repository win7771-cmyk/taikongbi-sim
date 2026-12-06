/**
 * Tradable stock list ("universe") kept in Postgres (app.universe), refreshed daily by pg_cron.
 * Edge Functions read one row through the service-role RPC public.universe_get.
 */
import { rpc } from "./supabase.js";

export function universeRowToUnderlying(row) {
  if (!row || !row.symbol) return null;
  return {
    symbol: row.symbol,
    name: row.name,
    market: row.market,
    sigma: Number(row.sigma),
    sigma_source: row.sigma_source || "rv60",
    prev_close: row.prev_close != null ? Number(row.prev_close) : null,
    active: row.active !== false,
    group: row.group || "",
    from_universe: true,
  };
}

/** Returns an underlying (active or not) or null. opts.universe = { SYMBOL: row } for tests. */
export async function universeUnderlying(symbol, opts) {
  const options = opts || {};
  if (!symbol) return null;
  if (options.universe) return universeRowToUnderlying(options.universe[symbol]);
  const row = await rpc("universe_get", { p_symbol: String(symbol) }, options);
  return universeRowToUnderlying(Array.isArray(row) ? row[0] : row);
}
