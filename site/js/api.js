/* Client for the 太空币 ledger.
   Demo mode does not use this.
   If supabaseUrl + supabaseAnonKey are set, login and writes go through
   Supabase Auth + Edge Functions (no always-on Node host).
   If apiBase is set (or ?api=), use the portable Node API instead
   (later Taiwan VPS, or local testing).
*/
(function (root) {
  var TOKEN_KEY = "taikongbi-sim-auth-v1";
  var supabaseClient = null;
  var supabaseReady = null;

  function config() {
    var base = root.TKB_CONFIG || {};
    try {
      var q = new URLSearchParams(root.location.search);
      var api = q.get("api");
      var url = q.get("supabaseUrl") || q.get("sburl");
      var key = q.get("supabaseAnonKey") || q.get("sbkey");
      var extra = {};
      if (api) extra.apiBase = api;
      if (url) extra.supabaseUrl = url;
      if (key) extra.supabaseAnonKey = key;
      return Object.assign({}, base, extra);
    } catch (err) {
      return base;
    }
  }

  function apiBase() {
    return String(config().apiBase || "").replace(/\/+$/, "");
  }

  function supabaseUrl() {
    return String(config().supabaseUrl || "").replace(/\/+$/, "");
  }

  function supabaseAnonKey() {
    return String(config().supabaseAnonKey || "");
  }

  function supabaseOn() {
    return !!(supabaseUrl() && supabaseAnonKey()) && !apiBase();
  }

  function enabled() {
    return !!apiBase() || !!(supabaseUrl() && supabaseAnonKey());
  }

  function getToken() {
    try { return localStorage.getItem(TOKEN_KEY) || ""; } catch (err) { return ""; }
  }

  function setToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch (err) { /* private mode */ }
  }

  function clearToken() {
    setToken("");
    if (supabaseClient && supabaseClient.auth && supabaseClient.auth.signOut) {
      try { supabaseClient.auth.signOut(); } catch (err) { /* ignore */ }
    }
  }

  // supabase-js is loaded as a classic script (no dynamic import(): that is a syntax error on Chrome < 63,
  // old UC / X5 WebViews). Self-hosted copy first, because jsdelivr / unpkg are slow or blocked on some
  // mainland-China networks; the CDNs are only a fallback.
  var SB_SOURCES = [
    "vendor/supabase.js?v=1",
    "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.js",
    "https://unpkg.com/@supabase/supabase-js@2/dist/umd/supabase.js",
  ];

  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var el = document.createElement("script");
      var timer = setTimeout(function () { el.onload = el.onerror = null; reject(new Error("timeout " + src)); }, 15000);
      el.async = true;
      el.onload = function () { clearTimeout(timer); resolve(); };
      el.onerror = function () { clearTimeout(timer); reject(new Error("load " + src)); };
      el.src = src;
      document.head.appendChild(el);
    });
  }

  function loadSupabaseLib(i) {
    if (root.supabase && root.supabase.createClient) return Promise.resolve(root.supabase);
    if (i >= SB_SOURCES.length) return Promise.reject(new Error("登录组件没加载出来，请检查网络后再试"));
    return loadScript(SB_SOURCES[i]).then(function () {
      if (root.supabase && root.supabase.createClient) return root.supabase;
      throw new Error("bad lib");
    }).catch(function () { return loadSupabaseLib(i + 1); });
  }

  function loadSupabase() {
    if (supabaseClient) return Promise.resolve(supabaseClient);
    if (supabaseReady) return supabaseReady;
    if (!supabaseUrl() || !supabaseAnonKey()) {
      return Promise.reject(new Error("还没有配置 Supabase"));
    }
    supabaseReady = loadSupabaseLib(0).then(function (lib) {
      supabaseClient = lib.createClient(supabaseUrl(), supabaseAnonKey(), {
        auth: {
          persistSession: true,
          detectSessionInUrl: true,
          storageKey: "taikongbi-sim-sb-v1",
          autoRefreshToken: true,
        },
      });
      return supabaseClient;
    }).catch(function (err) { supabaseReady = null; throw err; });
    return supabaseReady;
  }

  function request(path, opts) {
    var options = opts || {};
    if (!enabled()) return Promise.reject(new Error("统一账本还没接上"));
    var headers = Object.assign({ "Content-Type": "application/json" }, options.headers || {});
    var token = options.token != null ? options.token : getToken();
    if (token) headers.Authorization = "Bearer " + token;
    var url;
    if (supabaseOn() && options.fn) {
      url = supabaseUrl() + "/functions/v1/" + options.fn;
      headers.apikey = supabaseAnonKey();
    } else {
      if (!apiBase()) return Promise.reject(new Error("统一账本还没接上"));
      url = apiBase() + path;
    }
    return fetch(url, {
      method: options.method || "GET",
      headers: headers,
      cache: "no-store",
      body: options.body != null ? JSON.stringify(options.body) : undefined,
    }).then(function (res) {
      return res.json().then(function (json) {
        return { status: res.status, json: json };
      }, function () {
        return { status: res.status, json: { ok: false, error: "服务器返回无法解读" } };
      });
    });
  }

  function startOtp(email) {
    if (supabaseOn()) {
      return loadSupabase().then(function (sb) {
        return sb.auth.signInWithOtp({
          email: email,
          options: {
            shouldCreateUser: true,
            emailRedirectTo: "https://win7771-cmyk.github.io/taikongbi-sim/",
          },
        }).then(function (out) {
          if (out.error) return { status: 400, json: { ok: false, error: out.error.message || "发送验证码失败" } };
          return { status: 200, json: { ok: true, email: email, message: "验证码已发送，请查收邮箱。" } };
        });
      });
    }
    return request("/auth/otp/start", { method: "POST", body: { email: email }, token: "" });
  }

  function verifyOtp(email, code) {
    if (supabaseOn()) {
      return loadSupabase().then(function (sb) {
        var types = ["email", "signup", "magiclink"];
        function tryType(i) {
          return sb.auth.verifyOtp({ email: email, token: code, type: types[i] }).then(function (out) {
            if (out.error) {
              if (i < types.length - 1) return tryType(i + 1);
              return { status: 400, json: { ok: false, error: out.error.message || "验证码不正确" } };
            }
            var session = out.data && out.data.session;
            if (session && session.access_token) setToken(session.access_token);
            return { status: 200, json: { ok: true, token: session && session.access_token } };
          });
        }
        return tryType(0);
      });
    }
    return request("/auth/otp/verify", { method: "POST", body: { email: email, code: code }, token: "" }).then(function (res) {
      if (res.status === 200 && res.json.token) setToken(res.json.token);
      return res;
    });
  }

  function sessionMaybePending() {
    if (!enabled()) return false;
    try {
      var href = String((typeof location !== "undefined" && location.href) || "");
      if (/access_token=|refresh_token=|type=(signup|magiclink|email|recovery|invite)/.test(href)) return true;
      if (getToken()) return true;
      if (typeof localStorage !== "undefined") {
        if (localStorage.getItem(TOKEN_KEY)) return true;
        if (supabaseOn() && localStorage.getItem("taikongbi-sim-sb-v1")) return true;
      }
    } catch (err) { /* ignore */ }
    return false;
  }

  function restoreSession() {
    if (supabaseOn()) {
      return loadSupabase().then(function (sb) {
        return sb.auth.getSession().then(function (out) {
          var session = out.data && out.data.session;
          if (session && session.access_token) setToken(session.access_token);
          return !!session;
        });
      }).catch(function () { return false; });
    }
    return Promise.resolve(!!getToken());
  }

  function me() {
    if (supabaseOn()) return request("/me", { method: "POST", fn: "me", body: {} });
    return request("/me");
  }

  function quote(body) {
    if (supabaseOn()) {
      return request("/orders/quote", { method: "POST", fn: "place_order", body: Object.assign({}, body, { preview: true }) });
    }
    return request("/orders/quote", { method: "POST", body: body });
  }

  function place(body) {
    if (supabaseOn()) return request("/orders", { method: "POST", fn: "place_order", body: body });
    return request("/orders", { method: "POST", body: body });
  }

  function closePosition(body) {
    if (supabaseOn()) return request("/positions/close", { method: "POST", fn: "close_position", body: body });
    return request("/positions/close", { method: "POST", body: body });
  }

  function admin() {
    if (supabaseOn()) return request("/admin/overview", { method: "POST", fn: "admin_overview", body: {} });
    return request("/admin/overview");
  }

  function leaderboard() {
    if (supabaseOn()) {
      var headers = { "Content-Type": "application/json", apikey: supabaseAnonKey() };
      var token = getToken();
      if (token) headers.Authorization = "Bearer " + token;
      return fetch(supabaseUrl() + "/rest/v1/rpc/leaderboard", {
        method: "POST",
        headers: headers,
        body: "{}",
        cache: "no-store",
      }).then(function (res) {
        return res.json().then(function (json) {
          var payload = json;
          if (typeof payload === "string") {
            try { payload = JSON.parse(payload); } catch (e) { payload = []; }
          }
          var list = [];
          var meta = {};
          if (Array.isArray(payload)) {
            list = payload;
          } else if (payload && Array.isArray(payload.rows)) {
            list = payload.rows;
            meta = payload;
          } else if (payload && Array.isArray(payload.leaderboard)) {
            list = payload.leaderboard;
            meta = payload.board_meta || payload;
          }
          return { status: res.status, json: { ok: res.ok, leaderboard: list, board_meta: meta } };
        }, function () {
          return { status: res.status, json: { ok: false, error: "无法读取排行榜" } };
        });
      });
    }
    return request("/leaderboard");
  }

  function supplyOverview() {
    if (supabaseOn()) {
      var headers = { "Content-Type": "application/json", apikey: supabaseAnonKey() };
      var token = getToken();
      if (token) headers.Authorization = "Bearer " + token;
      else headers.Authorization = "Bearer " + supabaseAnonKey();
      return fetch(supabaseUrl() + "/rest/v1/rpc/supply_overview", {
        method: "POST",
        headers: headers,
        body: "{}",
        cache: "no-store",
      }).then(function (res) {
        return res.json().then(function (json) {
          return { status: res.status, json: json };
        }, function () {
          return { status: res.status, json: { ok: false } };
        });
      });
    }
    return request("/supply");
  }

  /** Public TK market: base price, market price, reserve, outstanding, 24h history. */
  function tkMarket(hours) {
    if (supabaseOn()) {
      var token = getToken();
      return fetch(supabaseUrl() + "/rest/v1/rpc/tk_market", {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: supabaseAnonKey(), Authorization: "Bearer " + (token || supabaseAnonKey()) },
        body: JSON.stringify({ p_hours: hours || 24 }),
        cache: "no-store",
      }).then(function (res) {
        return res.json().then(function (json) {
          if (typeof json === "string") { try { json = JSON.parse(json); } catch (e) { json = null; } }
          return { status: res.status, json: json };
        }, function () { return { status: res.status, json: null }; });
      });
    }
    return request("/market");
  }

  /** USDT <-> TK. body: { side, usdt_micros | tk_cents, expected_price, request_id } */
  function exchange(body) {
    if (supabaseOn()) return request("/exchange", { method: "POST", fn: "exchange", body: body });
    return request("/exchange", { method: "POST", body: body });
  }

  root.TKB_API = {
    tkMarket: tkMarket,
    exchange: exchange,
    enabled: enabled,
    supabaseOn: supabaseOn,
    apiBase: apiBase,
    getToken: getToken,
    setToken: setToken,
    clearToken: clearToken,
    restoreSession: restoreSession,
    sessionMaybePending: sessionMaybePending,
    request: request,
    startOtp: startOtp,
    verifyOtp: verifyOtp,
    me: me,
    quote: quote,
    place: place,
    closePosition: closePosition,
    admin: admin,
    leaderboard: leaderboard,
    supplyOverview: supplyOverview,
  };
})(typeof window !== "undefined" ? window : globalThis);
