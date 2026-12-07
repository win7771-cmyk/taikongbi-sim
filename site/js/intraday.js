/* Intraday (分时) chart for the order page.
   Source: Tencent minute endpoints (CORS *), one request per stock:
     CN  https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=sh600519
     HK  https://web.ifzq.gtimg.cn/appstock/app/hkMinute/query?code=hk00700
     US  https://web.ifzq.gtimg.cn/appstock/app/UsMinute/query?code=usORCL
   Rows are "HHMM price cumVolume [cumAmount]" for the latest trading day (US in exchange time).
   Display only: pricing and ordering never depend on this module.
*/
(function (root) {
  var BASE = "https://web.ifzq.gtimg.cn/appstock/app/";
  var PATH = { CN: "minute/query?code=", HK: "hkMinute/query?code=", US: "UsMinute/query?code=" };
  // Minutes in the (collapsed) trading day, and the x ticks drawn on the time axis.
  var SPEC = {
    CN: { total: 240, ticks: [[0, "09:30", "start"], [120, "11:30/13:00", "middle"], [240, "15:00", "end"]], breaks: [120] },
    HK: { total: 330, ticks: [[0, "09:30", "start"], [150, "12:00/13:00", "middle"], [330, "16:00", "end"]], breaks: [150] },
    US: { total: 390, ticks: [[0, "09:30", "start"], [195, "12:45", "middle"], [390, "16:00", "end"]], breaks: [] },
  };
  var WEEK = ["日", "一", "二", "三", "四", "五", "六"];

  function slot(market, hhmm) {
    var h = +hhmm.slice(0, 2), m = +hhmm.slice(2, 4), t = h * 60 + m;
    if (market === "US") return t >= 570 && t <= 960 ? t - 570 : -1;
    if (market === "HK") {
      if (t >= 570 && t <= 720) return t - 570;
      if (t >= 780 && t <= 960) return 150 + (t - 780);
      return -1;
    }
    if (t >= 570 && t <= 690) return t - 570;
    if (t >= 780 && t <= 900) return 120 + (t - 780);
    return -1;
  }

  /** Parse a Tencent minute payload into { date, prev, points:[{i,hhmm,p,avg}] }. */
  function parse(market, code, json) {
    var node = json && json.data && json.data[code];
    if (!node || !node.data || !Array.isArray(node.data.data)) return null;
    var date = String(node.data.date || "");
    var qt = node.qt && node.qt[code];
    var prev = qt && parseFloat(qt[4]) > 0 ? parseFloat(qt[4]) : null;
    var pts = [], lastIdx = -1, cumV = 0, cumPV = 0, prevVol = 0;
    node.data.data.forEach(function (line) {
      var f = String(line).trim().split(/\s+/);
      if (f.length < 2) return;
      var i = slot(market, f[0]);
      var p = parseFloat(f[1]);
      if (i < 0 || !(p > 0)) return;
      var vol = parseFloat(f[2]);
      var amt = parseFloat(f[3]);
      var avg;
      if (vol > 0 && amt > 0) {
        avg = amt / (market === "CN" ? vol * 100 : vol);
        if (!(avg > p * 0.5 && avg < p * 2)) avg = null;
      }
      if (avg == null && vol >= prevVol) {
        cumPV += p * (vol - prevVol); cumV += vol - prevVol;
        avg = cumV > 0 ? cumPV / cumV : null;
      }
      if (vol >= prevVol) prevVol = vol;
      var row = { i: i, hhmm: f[0], p: p, avg: avg };
      if (i === lastIdx) { pts[pts.length - 1] = row; return; } // 11:30 / 13:00 style duplicates
      if (i < lastIdx) return;
      lastIdx = i;
      pts.push(row);
    });
    if (!pts.length) return null;
    return { date: date, prev: prev, points: pts };
  }

  var curMarket = "CN";
  function fmtPx(p) {
    var d = curMarket === "HK" && p < 10 ? 3 : 2;
    if (p >= 1000) return p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return p.toFixed(d);
  }
  function fmtPct(x, signed) {
    var s = Math.abs(x) < 0.005 ? 0 : x;
    return (signed && s > 0 ? "+" : "") + s.toFixed(2) + "%";
  }
  function cls(delta) { return delta > 0.0000001 ? "up" : (delta < -0.0000001 ? "down" : "flat"); }

  function usDstNow(d) {
    if (root.TKB && typeof root.TKB.usDst === "function") return root.TKB.usDst(d);
    return false;
  }
  /** Exchange-local { ymd, minutes } for "now". */
  function localNow(market, now) {
    var off = market === "US" ? (usDstNow(now) ? -4 : -5) : 8;
    var d = new Date(now.getTime() + off * 3600000);
    var p = function (n) { return String(n).padStart(2, "0"); };
    return { ymd: d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
  function dateLabel(ymd) {
    var y = +ymd.slice(0, 4), m = +ymd.slice(4, 6), d = +ymd.slice(6, 8);
    var wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    return ymd.slice(4, 6) + "-" + ymd.slice(6, 8) + " 周" + WEEK[wd];
  }

  // ---------- fetching (cached; fails soft) ----------
  var cache = {}; // code -> { at, data }
  var inflight = {};
  function code(symbol, market) {
    if (root.TKB_LIVE && root.TKB_LIVE.tencentCode) return root.TKB_LIVE.tencentCode(symbol, market);
    return null;
  }
  function load(symbol, market, maxAgeMs) {
    var c = code(symbol, market);
    if (!c || !PATH[market]) return Promise.reject(new Error("unsupported"));
    var hit = cache[c];
    if (hit && Date.now() - hit.at < maxAgeMs) return Promise.resolve(hit.data);
    if (inflight[c]) return inflight[c];
    var ctl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, 9000);
    var p = fetch(BASE + PATH[market] + c + "&_=" + Math.floor(Date.now() / 20000), { cache: "no-store", signal: ctl ? ctl.signal : undefined })
      .then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); })
      .then(function (j) {
        var data = parse(market, c, j);
        if (!data) throw new Error("empty");
        cache[c] = { at: Date.now(), data: data };
        return data;
      })
      .then(function (d) { clearTimeout(timer); delete inflight[c]; return d; }, function (e) { clearTimeout(timer); delete inflight[c]; throw e; });
    inflight[c] = p;
    return p;
  }

  // ---------- drawing ----------
  var expanded = false;
  var SVGNS = "http://www.w3.org/2000/svg";
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }

  function layout(width, tall) {
    return { w: width, h: tall ? 190 : 98, l: 46, r: 40, t: 8, b: 16 };
  }

  function buildSvg(data, market, lay, ctx) {
    var spec = SPEC[market];
    var pts = data.points;
    var prev = data.prev || pts[0].p;
    var hi = -Infinity, lo = Infinity;
    pts.forEach(function (q) {
      hi = Math.max(hi, q.p); lo = Math.min(lo, q.p);
      if (q.avg) { hi = Math.max(hi, q.avg); lo = Math.min(lo, q.avg); }
    });
    var half = Math.max(Math.abs(hi - prev), Math.abs(prev - lo), prev * 0.004) * 1.06;
    var top = prev + half, bot = prev - half;
    var pw = lay.w - lay.l - lay.r, ph = lay.h - lay.t - lay.b;
    var X = function (i) { return lay.l + pw * i / spec.total; };
    var Y = function (p) { return lay.t + ph * (top - p) / (top - bot); };
    var last = pts[pts.length - 1];
    var dir = cls(last.p - prev);
    var color = dir === "up" ? "var(--rise)" : (dir === "down" ? "var(--fall)" : "var(--muted)");
    var line = pts.map(function (q, k) { return (k ? "L" : "M") + X(q.i).toFixed(1) + " " + Y(q.p).toFixed(1); }).join("");
    var area = line + "L" + X(last.i).toFixed(1) + " " + (lay.t + ph) + "L" + X(pts[0].i).toFixed(1) + " " + (lay.t + ph) + "Z";
    var avgPts = pts.filter(function (q) { return q.avg; });
    var avgLine = avgPts.length > 3 ? avgPts.map(function (q, k) { return (k ? "L" : "M") + X(q.i).toFixed(1) + " " + Y(q.avg).toFixed(1); }).join("") : "";
    var s = '<svg class="intra-svg" width="' + lay.w + '" height="' + lay.h + '" viewBox="0 0 ' + lay.w + " " + lay.h + '" role="img" aria-label="当日分时图">';
    s += '<defs><linearGradient id="intra-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + color + '" stop-opacity="0.28"/><stop offset="1" stop-color="' + color + '" stop-opacity="0"/></linearGradient></defs>';
    // frame: top / bottom hairlines, dashed prev-close, session break
    s += '<g class="intra-grid">';
    s += '<line x1="' + lay.l + '" x2="' + (lay.l + pw) + '" y1="' + Y(top).toFixed(1) + '" y2="' + Y(top).toFixed(1) + '"/>';
    s += '<line x1="' + lay.l + '" x2="' + (lay.l + pw) + '" y1="' + Y(bot).toFixed(1) + '" y2="' + Y(bot).toFixed(1) + '"/>';
    spec.breaks.forEach(function (b) { s += '<line class="v" x1="' + X(b).toFixed(1) + '" x2="' + X(b).toFixed(1) + '" y1="' + lay.t + '" y2="' + (lay.t + ph) + '"/>'; });
    s += "</g>";
    s += '<line class="intra-prev" x1="' + lay.l + '" x2="' + (lay.l + pw) + '" y1="' + Y(prev).toFixed(1) + '" y2="' + Y(prev).toFixed(1) + '"/>';
    s += '<path d="' + area + '" fill="url(#intra-fill)"/>';
    if (avgLine) s += '<path class="intra-avg" d="' + avgLine + '"/>';
    s += '<path class="intra-line" d="' + line + '" stroke="' + color + '"/>';
    // scales
    var ly = function (p, dy) { return (Y(p) + dy).toFixed(1); };
    s += '<g class="intra-scale">';
    s += '<text class="up" x="' + (lay.l - 5) + '" y="' + ly(top, 8) + '" text-anchor="end">' + fmtPx(top, prev) + "</text>";
    s += '<text class="flat" x="' + (lay.l - 5) + '" y="' + ly(prev, 3.5) + '" text-anchor="end">' + fmtPx(prev, prev) + "</text>";
    s += '<text class="down" x="' + (lay.l - 5) + '" y="' + ly(bot, 0) + '" text-anchor="end">' + fmtPx(bot, prev) + "</text>";
    s += '<text class="up" x="' + (lay.l + pw + 5) + '" y="' + ly(top, 8) + '">' + fmtPct(half / prev * 100, true) + "</text>";
    s += '<text class="flat" x="' + (lay.l + pw + 5) + '" y="' + ly(prev, 3.5) + '">0.00%</text>';
    s += '<text class="down" x="' + (lay.l + pw + 5) + '" y="' + ly(bot, 0) + '">' + fmtPct(-half / prev * 100, true) + "</text>";
    s += "</g>";
    // time axis
    s += '<g class="intra-axis">';
    spec.ticks.forEach(function (t) {
      s += '<text x="' + X(t[0]).toFixed(1) + '" y="' + (lay.h - 3) + '" text-anchor="' + t[2] + '">' + t[1] + "</text>";
    });
    s += "</g>";
    // last-point marker
    s += '<circle class="intra-dot' + (ctx.live ? " live" : "") + '" cx="' + X(last.i).toFixed(1) + '" cy="' + Y(last.p).toFixed(1) + '" r="3" fill="' + color + '"/>';
    // scrub cursor (positioned by pointer handlers)
    s += '<g class="intra-cursor" hidden><line y1="' + lay.t + '" y2="' + (lay.t + ph) + '"/><circle r="3.5"/></g>';
    s += "</svg>";
    return { svg: s, X: X, Y: Y, prev: prev, last: last, color: dir, geom: { l: lay.l, pw: pw, total: spec.total, t: lay.t, ph: ph } };
  }

  function headHtml(data, market, ctx) {
    var tz = market === "US" ? '<i class="intra-tz">美东时间</i>' : "";
    var label;
    if (ctx.live) label = '<b class="intra-live"><i></i>今日分时</b>';
    else if (ctx.today) label = "<b>今日分时</b><i class=\"intra-tz\">已收盘</i>";
    else label = "<b>" + dateLabel(data.date) + " 分时</b><i class=\"intra-tz\">收盘</i>";
    return '<div class="intra-info">' + label + tz + "</div>"
      + '<button type="button" class="intra-toggle" data-intra-toggle aria-expanded="' + expanded + '">' + (expanded ? "收起 ▴" : "放大 ▾") + "</button>";
  }

  function draw(el, data, opts) {
    var market = opts.market;
    var ln = localNow(market, new Date());
    var last = data.points[data.points.length - 1];
    var lastMin = +last.hhmm.slice(0, 2) * 60 + +last.hhmm.slice(2, 4);
    var today = data.date === ln.ymd;
    var isOpen = typeof opts.isOpen === "function" ? opts.isOpen() : false;
    var live = !!(isOpen && today && Math.abs(ln.minutes - lastMin) <= 12);
    var width = Math.max(240, Math.floor(el.clientWidth || 340));
    var lay = layout(width, expanded);
    curMarket = market;
    var built = buildSvg(data, market, lay, { live: live });
    el.classList.remove("loading", "failed");
    el.innerHTML = '<div class="intra-head">' + headHtml(data, market, { live: live, today: today }) + "</div>"
      + '<div class="intra-plot">' + built.svg + "</div>";
    el.__intra = { data: data, built: built, market: market, live: live, today: today, width: width };
    bindScrub(el);
  }

  function bindScrub(el) {
    var plot = el.querySelector(".intra-plot");
    var svg = el.querySelector(".intra-svg");
    var cur = el.querySelector(".intra-cursor");
    var info = el.querySelector(".intra-info");
    var st = el.__intra;
    if (!plot || !svg || !cur || !info) return;
    var home = info.innerHTML;
    function show(ev) {
      var rect = svg.getBoundingClientRect();
      var g = st.built.geom;
      var x = (ev.clientX - rect.left) * (st.width / rect.width);
      var idx = Math.round((x - g.l) / g.pw * g.total);
      var pts = st.data.points, best = null;
      for (var k = 0; k < pts.length; k++) if (!best || Math.abs(pts[k].i - idx) < Math.abs(best.i - idx)) best = pts[k];
      if (!best || idx < -3 || idx > g.total + 3) return;
      var cx = st.built.X(best.i), cy = st.built.Y(best.p);
      cur.removeAttribute("hidden");
      cur.setAttribute("class", "intra-cursor " + cls(best.p - st.built.prev));
      cur.querySelector("line").setAttribute("x1", cx); cur.querySelector("line").setAttribute("x2", cx);
      cur.querySelector("circle").setAttribute("cx", cx); cur.querySelector("circle").setAttribute("cy", cy);
      var chg = (best.p / st.built.prev - 1) * 100;
      info.innerHTML = '<b>' + best.hhmm.slice(0, 2) + ":" + best.hhmm.slice(2) + '</b> <span class="' + cls(best.p - st.built.prev) + '">' + fmtPx(best.p, st.built.prev) + " " + fmtPct(chg, true) + "</span>"
        + (best.avg ? ' <i class="intra-tz">均价 ' + fmtPx(best.avg, st.built.prev) + "</i>" : "");
    }
    function hide() { cur.setAttribute("hidden", ""); info.innerHTML = home; }
    if (root.PointerEvent) {
      plot.addEventListener("pointerdown", show);
      plot.addEventListener("pointermove", function (ev) { if (ev.pointerType === "mouse" || ev.buttons) show(ev); });
      plot.addEventListener("pointerup", hide);
      plot.addEventListener("pointercancel", hide);
      plot.addEventListener("pointerleave", hide);
    } else {
      // Chrome < 55 / old UC and X5 WebViews have no pointer events
      var pt = function (ev) { var t = ev.touches && ev.touches[0]; return t ? { clientX: t.clientX, clientY: t.clientY } : ev; };
      plot.addEventListener("touchstart", function (ev) { show(pt(ev)); }, { passive: true });
      plot.addEventListener("touchmove", function (ev) { show(pt(ev)); }, { passive: true });
      plot.addEventListener("touchend", hide);
      plot.addEventListener("touchcancel", hide);
      plot.addEventListener("mousedown", show);
      plot.addEventListener("mouseup", hide);
    }
    // a long press on Android would open the image / text menu over the crosshair
    plot.addEventListener("contextmenu", function (ev) { ev.preventDefault(); });
  }

  var active = null; // { el, opts, timer }
  function stop() { if (active && active.timer) clearTimeout(active.timer); active = null; }

  function placeholder(el, text, failed) {
    el.classList.toggle("failed", !!failed);
    el.classList.toggle("loading", !failed);
    el.innerHTML = failed
      ? '<div class="intra-msg">' + esc(text) + ' <button type="button" class="link" data-intra-retry>重试</button></div>'
      : '<div class="intra-msg">' + esc(text) + "</div>";
  }

  /** Mount (or re-mount after a re-render) the chart into `el`. */
  function mount(el, opts) {
    stop();
    if (!el || !PATH[opts.market]) { if (el) el.hidden = true; return; }
    var me = { el: el, opts: opts, timer: null };
    el.__me = me;
    active = me;
    var first = true;
    function tick() {
      if (active !== me) return;
      if (!root.document.body.contains(el)) { stop(); return; }
      var isOpen = typeof opts.isOpen === "function" && opts.isOpen();
      load(opts.symbol, opts.market, first ? (isOpen ? 15000 : 600000) : 12000).then(function (d) {
        if (active !== me) return;
        first = false;
        draw(el, d, opts);
        var live = el.__intra && el.__intra.live;
        me.timer = setTimeout(tick, live ? 20000 : 120000);
      }, function () {
        if (active !== me) return;
        if (!el.__intra || el.classList.contains("loading")) placeholder(el, "分时图暂时加载不了，不影响下单。", true);
        me.timer = setTimeout(tick, 60000);
      });
    }
    var hit = cache[code(opts.symbol, opts.market)];
    if (hit) draw(el, hit.data, opts); else placeholder(el, "分时图加载中…", false);
    tick();
    if (!el.__bound) {
      el.__bound = true;
      el.addEventListener("click", function (ev) {
        var me = el.__me;
        if (!me) return;
        if (ev.target.closest("[data-intra-toggle]")) {
          expanded = !expanded;
          if (el.__intra) draw(el, el.__intra.data, me.opts);
        } else if (ev.target.closest("[data-intra-retry]")) {
          placeholder(el, "分时图加载中…", false);
          if (active === me) { clearTimeout(me.timer); first = true; tick(); }
        }
      });
    }
  }

  if (typeof window !== "undefined") {
    window.addEventListener("resize", function () {
      if (active && active.el && active.el.__intra && Math.abs(active.el.clientWidth - active.el.__intra.width) > 4) {
        draw(active.el, active.el.__intra.data, active.opts);
      }
    });
  }

  var api = { parse: parse, slot: slot, mount: mount, stop: stop, localNow: localNow, dateLabel: dateLabel, SPEC: SPEC };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  root.TKB_INTRA = api;
})(typeof window !== "undefined" ? window : globalThis);
