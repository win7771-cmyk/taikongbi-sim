"use strict";

const jwt = require("./jwt");
const ledger = require("./ledger");

const OTP_TTL_MS = 10 * 60 * 1000;

function adminEmails() {
  return String(process.env.ADMIN_EMAILS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function testMode() {
  return process.env.AUTH_TEST_MODE === "1" || process.env.AUTH_TEST_MODE === "true";
}

async function startOtp(db, email) {
  const addr = ledger.normalizeEmail(email);
  if (!addr || !addr.includes("@")) {
    const err = new Error("请输入有效邮箱");
    err.status = 400;
    throw err;
  }
  const code = jwt.randomOtp();
  const hash = jwt.hashOtp(addr, code, process.env.JWT_SECRET);
  const expires = new Date(Date.now() + OTP_TTL_MS).toISOString();
  await db.query(
    "INSERT INTO app.otp_challenges (email, code_hash, expires_at) VALUES ($1, $2, $3)",
    [addr, hash, expires]
  );
  const out = { ok: true, email: addr, expires_at: expires };
  if (testMode()) out.code = code;
  else console.log("[auth] OTP issued for", addr);
  return out;
}

async function verifyOtp(db, email, code) {
  const addr = ledger.normalizeEmail(email);
  const hash = jwt.hashOtp(addr, String(code || ""), process.env.JWT_SECRET);
  const { rows } = await db.query(
    `SELECT * FROM app.otp_challenges
      WHERE email = $1 AND consumed_at IS NULL AND expires_at > now()
      ORDER BY created_at DESC
      LIMIT 5`,
    [addr]
  );
  const match = rows.find((row) => jwt.timingEqual(row.code_hash, hash));
  if (!match) {
    const err = new Error("验证码不对或已过期");
    err.status = 400;
    throw err;
  }
  await db.query(
    "UPDATE app.otp_challenges SET consumed_at = now() WHERE id = $1",
    [match.id]
  );
  const user = await ledger.ensureUser(db, { email: addr, adminEmails: adminEmails() });
  const token = jwt.sign(
    { sub: user.profile.id, email: user.profile.email, role: user.profile.is_admin ? "admin" : "authenticated" },
    process.env.JWT_SECRET
  );
  return { ok: true, token, profile: user.profile, account: user.account, created: user.created };
}

function readBearer(req) {
  const header = req.headers && (req.headers.authorization || req.headers.Authorization);
  if (!header) return null;
  const m = String(header).match(/^Bearer\s+(.+)$/i);
  return m ? m[1].trim() : null;
}

function requireUser(req, secret) {
  const token = readBearer(req);
  if (!token) {
    const err = new Error("请先登录");
    err.status = 401;
    throw err;
  }
  const payload = jwt.verify(token, secret || process.env.JWT_SECRET);
  if (!payload.sub) {
    const err = new Error("无效登录");
    err.status = 401;
    throw err;
  }
  return payload;
}

function requireService(req) {
  const token = readBearer(req);
  const key = req.headers && (req.headers["x-service-key"] || req.headers["X-Service-Key"]);
  const got = token || key;
  if (!process.env.SERVICE_SECRET || !got || !jwt.timingEqual(got, process.env.SERVICE_SECRET)) {
    const err = new Error("未授权");
    err.status = 401;
    throw err;
  }
}

module.exports = { startOtp, verifyOtp, requireUser, requireService, adminEmails, testMode, readBearer };
