/* Tradable stock list for the 太空币 simulator.
   The list (A股 / 港股 / 美股, refreshed every trading day inside Supabase) comes from
   POST {supabaseUrl}/rest/v1/rpc/universe_list with the public anon key.
   Rows: [symbol, name, market, py, sigma, close, prev_close, amt20, rank, active, grp, as_of, kind].
   market.json still provides the original 45 names and their price history (offline fallback).
*/
(function (root) {
  var CACHE_KEY = "taikongbi-universe-v1";
  var MAX_AGE_MS = 10 * 60 * 1000;
  var data = null;
  var loadedAt = 0;
  var inflight = null;

  function cfg() {
    var base = root.TKB_CONFIG || {};
    var url = base.supabaseUrl;
    var key = base.supabaseAnonKey;
    try {
      var q = new URLSearchParams(root.location.search);
      url = q.get("supabaseUrl") || q.get("sburl") || url;
      key = q.get("supabaseAnonKey") || q.get("sbkey") || key;
    } catch (ignore) { /* no location */ }
    return { url: String(url || "").replace(/\/+$/, ""), key: String(key || "") };
  }

  function rpc(name, body) {
    var c = cfg();
    if (!c.url || !c.key) return Promise.reject(new Error("no supabase"));
    return fetch(c.url + "/rest/v1/rpc/" + name, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: c.key, Authorization: "Bearer " + c.key },
      body: JSON.stringify(body || {}),
      cache: "no-store",
    }).then(function (res) {
      if (!res.ok) throw new Error("universe HTTP " + res.status);
      return res.json();
    });
  }

  function valid(d) {
    return d && Array.isArray(d.rows) && d.rows.length > 0;
  }

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var c = JSON.parse(raw);
      return valid(c.data) ? c : null;
    } catch (err) { return null; }
  }

  function load(force) {
    if (!force && data && Date.now() - loadedAt < MAX_AGE_MS) return Promise.resolve(data);
    if (!data) {
      var cached = readCache();
      if (cached) {
        data = cached.data;
        loadedAt = cached.at || 0;
        if (!force && Date.now() - loadedAt < MAX_AGE_MS) return Promise.resolve(data);
      }
    }
    if (inflight) return inflight;
    inflight = rpc("universe_list", {}).then(function (d) {
      if (!valid(d)) throw new Error("universe empty");
      data = d;
      loadedAt = Date.now();
      try { localStorage.setItem(CACHE_KEY, JSON.stringify({ at: loadedAt, data: d })); } catch (ignore) { /* quota */ }
      return d;
    }).catch(function (err) {
      if (data) return data;
      throw err;
    }).then(function (d) { inflight = null; return d; }, function (err) { inflight = null; throw err; });
    return inflight;
  }

  var SIGMA_LABEL = "近60个交易日";

  /** Merge the server list into a market.json object (in place). Returns counts. */
  function merge(market, d) {
    if (!market || !Array.isArray(market.underlyings) || !valid(d)) return null;
    var bySymbol = {};
    market.underlyings.forEach(function (u) { bySymbol[u.symbol] = u; });
    var seen = {};
    d.rows.forEach(function (r) {
      var symbol = r[0];
      if (!symbol) return;
      seen[symbol] = true;
      var u = bySymbol[symbol];
      var fresh = !u;
      if (fresh) {
        u = {
          symbol: symbol, name: r[1], market: r[2], group: r[10] || "",
          price: r[5], prev_close: r[6], as_of: r[11] || "", price_kind: "close", price_time: null,
          history: [], stale: false,
        };
        market.underlyings.push(u);
        bySymbol[symbol] = u;
      }
      u.py = r[3] || "";
      u.sigma = Number(r[4]);
      u.sigma_source = "rv60";
      u.sigma_label = SIGMA_LABEL;
      u.amt20 = Number(r[7]) || 0;
      u.rank = r[8] == null ? 99999 : Number(r[8]);
      u.active = r[9] === 1 || r[9] === true;
      u.kind = r[12] || "stock";
      if (r[10]) u.group = r[10];
      if (!fresh && !(u.price > 0)) { u.price = r[5]; u.prev_close = r[6]; }
      if (!fresh && r[11] && (!u.as_of || r[11] > u.as_of) && u.price_kind !== "live") {
        u.price = r[5];
        u.prev_close = r[6];
        u.as_of = r[11];
      }
    });
    // Legacy names missing from the server list cannot be opened any more.
    market.underlyings.forEach(function (u) {
      if (!seen[u.symbol]) { u.active = false; if (u.rank == null) u.rank = 99999; }
    });
    market.universe = { ok: true, counts: d.counts || {}, as_of: d.as_of || {}, updated_at: d.updated_at || null };
    return market.universe;
  }

  /** Daily closes from the server, for settling demo positions on names without market.json history. */
  function closes(symbols, fromDate) {
    var list = (symbols || []).slice(0, 60);
    if (!list.length) return Promise.resolve({});
    return rpc("universe_closes", { p_symbols: list, p_from: fromDate });
  }

  function tradable(list, marketId) {
    return (list || []).filter(function (u) {
      if (u.active === false) return false;
      return !marketId || u.market === marketId;
    });
  }

  function byRank(a, b) {
    var ra = a.rank == null ? 99999 : a.rank;
    var rb = b.rank == null ? 99999 : b.rank;
    if (ra !== rb) return ra - rb;
    return String(a.symbol).localeCompare(String(b.symbol));
  }

  /** Most active names of one market (or of every market when marketId is empty). */
  function hot(list, marketId, n) {
    var per = n || 40;
    var ids = marketId ? [marketId] : ["CN", "HK", "US"];
    var out = [];
    ids.forEach(function (id) {
      out = out.concat(tradable(list, id).sort(byRank).slice(0, per));
    });
    return out;
  }

  function norm(text) {
    return String(text == null ? "" : text).replace(/\s+/g, "").toLowerCase();
  }

  /** Search tradable names: exact code first, then name / pinyin prefix, then anything containing it; ties by turnover. */
  function search(list, query, marketId, matches) {
    var q = norm(query);
    var rows = tradable(list, marketId && marketId !== "ALL" ? marketId : null);
    if (!q) return rows.sort(byRank);
    var scored = [];
    rows.forEach(function (u) {
      if (!matches(u, q)) return;
      var sym = norm(u.symbol);
      var bare = sym.replace(/\.[a-z]+$/, "");
      var name = norm(u.name);
      var py = norm(u.py);
      var s = 4;
      if (sym === q || bare === q || bare.replace(/^0+/, "") === q.replace(/^0+/, "")) s = 0;
      else if (name === q) s = 0;
      else if (name.indexOf(q) === 0 || bare.indexOf(q) === 0) s = 1;
      else if (py && py.split("|").some(function (v) { return v.indexOf(q) === 0; })) s = 2;
      else if (name.indexOf(q) !== -1) s = 3;
      scored.push({ u: u, s: s });
    });
    scored.sort(function (a, b) { return a.s - b.s || byRank(a.u, b.u); });
    return scored.map(function (x) { return x.u; });
  }

  var api = {
    load: load,
    merge: merge,
    closes: closes,
    tradable: tradable,
    hot: hot,
    byRank: byRank,
    search: search,
    SIGMA_LABEL: SIGMA_LABEL,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.TKB_UNIVERSE = api;
})(typeof window !== "undefined" ? window : globalThis);
