"use strict";

const crypto = require("crypto");

function b64url(value) {
  const buf = Buffer.isBuffer(value) ? value : Buffer.from(value);
  return buf.toString("base64url");
}

function sign(payload, secret, expiresSec) {
  if (!secret) throw new Error("JWT_SECRET is not set");
  const now = Math.floor(Date.now() / 1000);
  const body = Object.assign({ iat: now, exp: now + (expiresSec || 60 * 60 * 24 * 14) }, payload);
  const head = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const mid = b64url(JSON.stringify(body));
  const data = head + "." + mid;
  const sig = crypto.createHmac("sha256", secret).update(data).digest("base64url");
  return data + "." + sig;
}

function timingEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) {
    crypto.timingSafeEqual(left, left);
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

function verify(token, secret) {
  if (!secret) throw new Error("JWT_SECRET is not set");
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("bad token");
  const data = parts[0] + "." + parts[1];
  const expected = crypto.createHmac("sha256", secret).update(data).digest("base64url");
  if (!timingEqual(expected, parts[2])) throw new Error("bad signature");
  const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
  if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) throw new Error("expired");
  return payload;
}

function hashOtp(email, code, secret) {
  return crypto.createHmac("sha256", secret || "otp").update(String(email).toLowerCase() + ":" + code).digest("hex");
}

function randomOtp() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, "0");
}

module.exports = { sign, verify, hashOtp, randomOtp, timingEqual };
