(function () {
  "use strict";
  var C = window.TKB_CONFIG || {}, W = window.OPTC_WALLET_CONFIG || {};
  var sb = window.supabase.createClient(C.supabaseUrl, C.supabaseAnonKey, {
    auth: { storageKey: "optc-wallet-demo-v1", flowType: "implicit", detectSessionInUrl: true, persistSession: true }
  });
  var app = document.getElementById("app");
  var params = new URLSearchParams(location.search);
  var ref = (params.get("ref") || "").trim().toUpperCase();
  if (ref) localStorage.setItem("optc_ref", ref); else ref = localStorage.getItem("optc_ref") || "";
  var claimMsg = null;

  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function fmt(n) { return Number(n || 0).toLocaleString("zh-CN", { maximumFractionDigits: 2 }); }
  function day(t) { if (!t) return ""; var d = new Date(t); return d.toLocaleDateString("zh-CN", { timeZone: "Asia/Shanghai" }); }
  function toast(t) { var el = document.getElementById("toast"); el.textContent = t; el.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(function () { el.hidden = true; }, 2600); }
  function base() { return location.origin + location.pathname; }
  function inviteUrl(c) { return base() + "?ref=" + encodeURIComponent(c); }
  function copy(t, label) {
    var done = function () { toast((label || "已") + "复制"); };
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(done, fallback); else fallback();
    function fallback() { var a = document.createElement("textarea"); a.value = t; document.body.appendChild(a); a.select(); try { document.execCommand("copy"); done(); } catch (e) { toast("复制失败，请长按选择"); } a.remove(); }
  }
  var CLAIM_TEXT = {
    CLAIMED: ["ok", "已领取新人礼 20,000 B（体验券），推荐人已记录"],
    ALREADY_MINE: ["ok", "这个邀请链接你已经用过了，新人礼已在钱包里，不会重复发"],
    INVITE_USED: ["bad", "这个邀请链接已被别人使用，一个链接只能用一次。请向推荐人要一个新的链接"],
    INVITE_NOT_FOUND: ["bad", "邀请链接无效，请检查链接是否完整"],
    ALREADY_JOINED: ["bad", "你已经通过其他邀请链接加入过，新人礼每人只能领一次；这个链接没有被占用"],
    SELF_INVITE: ["bad", "不能用自己的邀请链接"],
    NO_WALLET: ["bad", "钱包还没创建好，请刷新重试"]
  };

  async function landing() {
    var info = null;
    if (ref) { var r = await sb.rpc("optc_invite_check", { p_code: ref }); info = r.data; }
    var inv = "";
    if (!ref) inv = '<p class="muted">没有邀请链接。新人礼只能通过团队发的一次性邀请链接领取，你仍然可以登录查看钱包。</p>';
    else if (!info || !info.exists) inv = '<p class="bad">邀请码 ' + esc(ref) + ' 无效，请检查链接是否完整。</p>';
    else if (info.used) inv = '<p class="bad">这个邀请链接已经被使用（一个链接只能用一次）。如果是你自己用过的，登录后可以直接看钱包。</p>';
    else inv = '<p class="muted">推荐人：<b>' + esc(info.referrer) + '</b>　邀请码 ' + esc(ref) + '</p><div class="gift">20,000 B</div><p class="muted">新人体验券，登录后自动到账</p>';
    app.innerHTML =
      '<section class="card hero center"><h1>欢迎来到期权币</h1>' + inv + '</section>' +
      '<section class="card"><h2>用邮箱登录，自动创建钱包</h2>' +
      '<p class="muted small">不用下载 App，不用记助记词。登录后自动生成你的 BNB Smart Chain 钱包地址。</p>' +
      '<label for="em">邮箱</label><input id="em" type="email" inputmode="email" autocomplete="email" placeholder="name@example.com">' +
      '<button class="btn" id="send">发送登录链接</button>' +
      '<p class="muted small" id="sent" hidden></p>' +
      '<button class="btn sec" disabled>通行密钥登录（接入正式钱包服务后开放）</button>' +
      '</section>' +
      '<section class="card muted small">登录即表示你了解：这是测试网演示，余额没有真实价值；体验券（B币）只能用来下单，不能转账、不能换 USDT，发放后 30 天过期。</section>';
    document.getElementById("send").onclick = async function () {
      var em = document.getElementById("em").value.trim();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { toast("邮箱格式不对"); return; }
      this.disabled = true; this.textContent = "发送中…";
      var out = await sb.auth.signInWithOtp({ email: em, options: { emailRedirectTo: ref ? inviteUrl(ref) : base(), shouldCreateUser: true } });
      var s = document.getElementById("sent"); s.hidden = false;
      if (out.error) {
        this.disabled = false; this.textContent = "发送登录链接";
        s.innerHTML = '<span class="bad">发送失败：' + esc(/rate|limit|seconds/i.test(out.error.message) ? "发送太频繁，请稍后再试（免费邮件通道每小时限量）" : out.error.message) + '</span>';
      } else {
        this.textContent = "已发送";
        s.innerHTML = '登录链接已发到 <b>' + esc(em) + '</b>。请在<b>这台手机</b>上打开邮件，点“Sign in”，会自动回到这里。没收到请看垃圾邮件。';
      }
    };
  }

  async function ensureWallet(session) {
    var r = await fetch(C.supabaseUrl + "/functions/v1/optc_wallet", { method: "POST",
      headers: { Authorization: "Bearer " + session.access_token, apikey: C.supabaseAnonKey, "Content-Type": "application/json" }, body: "{}" });
    var j = await r.json().catch(function () { return {}; });
    if (!r.ok || !j.ok) throw new Error(j.error || "创建钱包失败");
    return j;
  }

  async function tbnb(addr) {
    try {
      var r = await fetch(W.rpc, { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getBalance", params: [addr, "latest"] }) });
      var j = await r.json(); return Number(BigInt(j.result)) / 1e18;
    } catch (e) { return null; }
  }

  async function walletView(session) {
    app.innerHTML = '<div class="card center"><div class="spin"></div><p>正在创建你的钱包…</p></div>';
    var w;
    try { w = await ensureWallet(session); } catch (e) { app.innerHTML = '<div class="card bad">' + esc(e.message) + '</div>'; return; }
    var me = (await sb.rpc("optc_me")).data || {};
    if (ref && !(me.joined && me.invite_code === ref) && !claimMsg) {
      var c = (await sb.rpc("optc_claim", { p_code: ref })).data || {};
      claimMsg = CLAIM_TEXT[c.code] || ["bad", "领取失败：" + (c.code || "未知错误")];
      if (c.code === "CLAIMED" || c.code === "ALREADY_MINE" || c.code === "INVITE_USED" || c.code === "INVITE_NOT_FOUND" || c.code === "ALREADY_JOINED" || c.code === "SELF_INVITE") localStorage.removeItem("optc_ref");
      me = (await sb.rpc("optc_me")).data || {};
    } else if (ref && me.joined && me.invite_code === ref) {
      claimMsg = claimMsg || CLAIM_TEXT.ALREADY_MINE; localStorage.removeItem("optc_ref");
    }
    render(me, w.created);
  }

  function render(me, justCreated) {
    var gift = (me.ledger || []).filter(function (x) { return x.source === "new_user_gift"; })[0];
    var html = "";
    if (claimMsg) html += '<div class="card ' + claimMsg[0] + '">' + esc(claimMsg[1]) + '</div>';
    html += '<section class="card"><h2>我的钱包 <span class="tag">BNB Smart Chain 测试网 · 97</span></h2>' +
      (justCreated ? '<p class="ok small">钱包已自动创建，没有助记词</p>' : '') +
      '<div class="addr" id="addr">' + esc(me.address) + '</div>' +
      '<div class="row"><button class="btn sec" id="cp">复制地址</button><a class="btn sec" style="text-align:center;line-height:46px;text-decoration:none" target="_blank" rel="noopener" href="' + W.explorer + '/address/' + esc(me.address) + '">区块浏览器</a></div>' +
      '<p class="muted small" id="gas">测试网 tBNB：查询中…（gas 由平台代付，你不需要持有 BNB）</p></section>';
    html += '<section class="card"><h2>余额</h2><div class="bal">' +
      '<div><span class="muted small">A币 OPTC <span class="tag">演示</span></span><b>' + fmt(me.a_balance) + '</b><span class="muted small">可下单、可换 USDT</span></div>' +
      '<div class="b"><span class="muted small">B币 体验券</span><b>' + fmt(me.b_balance) + '</b><span class="muted small">' + (gift ? day(gift.expires_at) + ' 过期' : '暂无') + '</span></div></div>' +
      '<div class="note">体验券只能下单，30天过期；不能转账、不能换 USDT。体验券下单赢了只发利润（用 A币发），体验券本身用掉。</div>' +
      '<div class="row" style="margin-top:6px"><button class="btn" disabled>下单（即将开放）</button></div>' +
      '<div class="row"><button class="btn sec" disabled>A币换成 USDT</button><button class="btn sec" disabled>提现到币安</button></div>' +
      '<p class="muted small">以上三个功能本演示暂未开放。提现到币安走 BEP-20 USDT（币安充值地址）。</p></section>';
    html += '<section class="card"><h2>推荐关系</h2>' +
      '<div class="kv"><span>推荐我的人</span><span>' + esc(me.referrer || "无") + '</span></div>' +
      '<div class="kv"><span>我用的邀请码</span><span>' + esc(me.invite_code || "—") + (me.invite_code ? ' <span class="bad small">已作废</span>' : '') + '</span></div>' +
      '<div class="kv"><span>加入时间</span><span>' + esc(me.joined_at ? new Date(me.joined_at).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" }) + "（北京时间）" : "—") + '</span></div></section>';
    html += '<section class="card"><h2>入账记录</h2><ul class="list">' +
      ((me.ledger || []).map(function (x) { return '<li><span>' + esc(x.note || x.source) + '<br><span class="muted small">' + day(x.created_at) + (x.expires_at ? ' · ' + day(x.expires_at) + ' 过期' : '') + '</span></span><b>+' + fmt(x.amount) + ' ' + esc(x.coin) + '</b></li>'; }).join("") || '<li class="muted">暂无</li>') + '</ul></section>';
    if (me.joined) {
      html += '<section class="card"><h2>邀请朋友</h2><p class="muted small">每个链接只能用一次。朋友用你的链接加入后，你就是他的推荐人。推荐奖励按朋友真实交易计，不按人数（本演示不发推荐奖励）。</p>' +
        '<button class="btn" id="newinv">生成一次性邀请链接</button><ul class="list" style="margin-top:8px">' +
        (me.my_invites || []).map(function (i) { return '<li><span>' + esc(i.code) + '<br><span class="muted small">' + (i.used ? '已被 ' + esc(i.used_by) + ' 使用' : '未使用') + '</span></span>' + (i.used ? '<span class="muted small">已作废</span>' : '<button class="copy" data-c="' + esc(i.code) + '">复制链接</button>') + '</li>'; }).join("") + '</ul></section>';
    }
    html += '<section class="card"><div class="kv"><span>登录邮箱</span><span>' + esc(me.email) + '</span></div><button class="btn sec" id="out">退出登录</button>' +
      '<p class="muted small">正式版会支持导出私钥、关联 MetaMask / Trust Wallet，资产不会被平台锁住。</p></section>';
    app.innerHTML = html;
    document.getElementById("cp").onclick = function () { copy(me.address, "地址已"); };
    document.getElementById("out").onclick = async function () { await sb.auth.signOut(); claimMsg = null; location.href = base(); };
    var ni = document.getElementById("newinv");
    if (ni) ni.onclick = async function () {
      ni.disabled = true;
      var r = (await sb.rpc("optc_new_invite")).data || {};
      if (r.ok) { copy(inviteUrl(r.invite), "邀请链接已"); } else toast(r.code === "TOO_MANY" ? "未使用的链接最多 10 个" : "生成失败");
      var s = (await sb.auth.getSession()).data.session; var m = (await sb.rpc("optc_me")).data || {}; render(m, false);
    };
    Array.prototype.forEach.call(document.querySelectorAll(".copy[data-c]"), function (b) { b.onclick = function () { copy(inviteUrl(b.getAttribute("data-c")), "邀请链接已"); }; });
    tbnb(me.address).then(function (v) { var g = document.getElementById("gas"); if (g) g.textContent = "测试网 tBNB：" + (v == null ? "暂时查不到" : v.toFixed(4)) + "（gas 由平台代付，你不需要持有 BNB）"; });
  }

  async function boot() {
    var started = false;
    sb.auth.onAuthStateChange(function (ev, session) {
      if (ev === "SIGNED_IN" && session && !started) { started = true; if (location.hash) history.replaceState(null, "", location.pathname + location.search); walletView(session); }
    });
    var s = (await sb.auth.getSession()).data.session;
    if (s && !started) { started = true; if (location.hash) history.replaceState(null, "", location.pathname + location.search); walletView(s); }
    else if (!s && !/access_token|error_description/.test(location.hash)) landing();
    else if (/error_description/.test(location.hash)) { landing().then(function () { toast("登录链接已失效，请重新发送"); }); }
  }
  window.addEventListener("hashchange", function () { if (/access_token|error_description/.test(location.hash)) location.reload(); });
  boot();
})();
