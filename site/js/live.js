/* Tencent quote helper for the 太空币 simulator.
   GET https://qt.gtimg.cn/q=sh600519,hk00700,usAAPL  (GBK, CORS *).
   Field 3 = last, field 4 = previous close, field 30 = quote time.
   Live quotes only overwrite price / prev_close / time; IV and history stay in market.json.
*/
(function (root) {
  var ENDPOINT = "https://qt.gtimg.cn/q=";

  function tencentCode(symbol, market) {
    if (market === "US") return "us" + String(symbol);
    if (market === "HK") {
      var code = String(symbol).replace(/\.HK$/i, "");
      while (code.length < 5) code = "0" + code;
      return "hk" + code;
    }
    var parts = String(symbol).split(".");
    var num = parts[0];
    var ex = (parts[1] || "").toUpperCase();
    return (ex === "SS" || ex === "SH" ? "sh" : "sz") + num;
  }

  function usDst(date) {
    if (root.TKB && typeof root.TKB.usDst === "function") return root.TKB.usDst(date);
    var y = date.getUTCFullYear();
    function nthSunday(month, nth) {
      var d = new Date(Date.UTC(y, month, 1));
      var first = (7 - d.getUTCDay()) % 7 + 1;
      return first + (nth - 1) * 7;
    }
    var start = Date.UTC(y, 2, nthSunday(2, 2), 7);
    var end = Date.UTC(y, 10, nthSunday(10, 1), 6);
    var t = date.getTime();
    return t >= start && t < end;
  }

  /** Parse the exchange's wall-clock time into a Date (UTC instants). */
  function parseTickTime(market, raw) {
    var s = String(raw || "").trim();
    if (!s) return null;
    var y, mo, d, h, mi, se, utc;
    var m;
    if (market === "CN" && /^\d{14}$/.test(s)) {
      y = +s.slice(0, 4); mo = +s.slice(4, 6); d = +s.slice(6, 8);
      h = +s.slice(8, 10); mi = +s.slice(10, 12); se = +s.slice(12, 14);
      utc = Date.UTC(y, mo - 1, d, h, mi, se) - 8 * 3600000;
      return new Date(utc);
    }
    m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (m && (market === "HK" || market === "CN")) {
      utc = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) - 8 * 3600000;
      return new Date(utc);
    }
    m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (m && market === "US") {
      var naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
      var probe = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], 17, 0, 0));
      var offset = usDst(probe) ? -4 : -5;
      return new Date(naive - offset * 3600000);
    }
    var fallback = new Date(s);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
  }

  function decodeBuffer(buf) {
    var bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : buf;
    var names = ["gbk", "gb18030", "latin1"];
    for (var i = 0; i < names.length; i++) {
      try { return new TextDecoder(names[i]).decode(bytes); } catch (ignore) { /* try next */ }
    }
    return String.fromCharCode.apply(null, Array.from(bytes));
  }

  function marketOfCode(code) {
    if (code.indexOf("us") === 0) return "US";
    if (code.indexOf("hk") === 0) return "HK";
    return "CN";
  }

  function parsePayload(text) {
    var out = {};
    String(text).split(/;/).forEach(function (chunk) {
      var line = chunk.trim();
      if (!line) return;
      var eq = line.indexOf("=");
      if (eq < 0) return;
      var key = line.slice(0, eq).replace(/^var\s+/, "").replace(/^v_/, "");
      var body = line.slice(eq + 1).trim();
      if (body.charAt(0) === '"') body = body.slice(1);
      if (body.charAt(body.length - 1) === '"') body = body.slice(0, -1);
      var f = body.split("~");
      if (f.length < 5) return;
      var price = parseFloat(f[3]);
      var prev = parseFloat(f[4]);
      if (!(price > 0)) return;
      var market = marketOfCode(key);
      var when = parseTickTime(market, f[30] || "");
      out[key] = {
        code: key,
        market: market,
        price: price,
        prev: prev > 0 ? prev : null,
        time: when,
        timeRaw: f[30] || "",
        delayed: market === "HK",
      };
    });
    return out;
  }

  function indexUnderlyings(list) {
    var byCode = {};
    (list || []).forEach(function (u) {
      byCode[tencentCode(u.symbol, u.market)] = u;
    });
    return byCode;
  }

  var BATCH = 60;

  /** Large lists are split into batches of 60 codes (one request each, in parallel). */
  function fetchQuotes(underlyings) {
    var list = underlyings || [];
    if (!list.length) return Promise.resolve({});
    if (list.length > BATCH) {
      var parts = [];
      for (var i = 0; i < list.length; i += BATCH) parts.push(fetchBatch(list.slice(i, i + BATCH)));
      return Promise.all(parts.map(function (p) { return p.catch(function () { return null; }); })).then(function (all) {
        var ok = all.filter(function (x) { return x; });
        if (!ok.length) throw new Error("quote batches failed");
        return Object.assign.apply(Object, [{}].concat(ok));
      });
    }
    return fetchBatch(list);
  }

  function fetchBatch(underlyings) {
    var list = underlyings || [];
    var codes = list.map(function (u) { return tencentCode(u.symbol, u.market); });
    var url = ENDPOINT + codes.join(",") + "&_=" + Date.now();
    return fetch(url, { cache: "no-store" }).then(function (res) {
      if (!res.ok) throw new Error("quote HTTP " + res.status);
      return res.arrayBuffer();
    }).then(function (buf) {
      var parsed = parsePayload(decodeBuffer(buf));
      var ticks = {};
      list.forEach(function (u) {
        var row = parsed[tencentCode(u.symbol, u.market)];
        if (!row) return;
        ticks[u.symbol] = {
          price: row.price,
          prev: row.prev,
          time: row.time ? row.time.toISOString() : null,
          delayed: row.delayed,
        };
      });
      return ticks;
    });
  }

  var api = {
    ENDPOINT: ENDPOINT,
    tencentCode: tencentCode,
    parseTickTime: parseTickTime,
    parsePayload: parsePayload,
    decodeBuffer: decodeBuffer,
    fetchQuotes: fetchQuotes,
    indexUnderlyings: indexUnderlyings,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.TKB_LIVE = api;
})(typeof window !== "undefined" ? window : globalThis);
