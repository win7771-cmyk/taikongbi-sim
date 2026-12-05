"use strict";

const fs = require("fs");
const path = require("path");
const dbMod = require("./db");
const { createServer } = require("./http");

const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "supabase", "migrations");

function loadDotEnv() {
  const file = path.join(__dirname, "..", ".env");
  if (!fs.existsSync(file)) return;
  fs.readFileSync(file, "utf8").split(/\n/).forEach((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.charAt(0) === "#") return;
    const eq = trimmed.indexOf("=");
    if (eq < 0) return;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] == null) process.env[key] = val;
  });
}

async function openDb() {
  if (process.env.DATABASE_URL) return dbMod.fromUrl(process.env.DATABASE_URL);
  const dataDir = process.env.PGLITE_DIR || path.join(__dirname, "..", ".data", "pglite");
  fs.mkdirSync(dataDir, { recursive: true });
  return dbMod.fromPglite({ dataDir });
}

async function migrate(db) {
  await dbMod.applyMigrations(db, MIGRATIONS_DIR);
}

async function main() {
  loadDotEnv();
  if (!process.env.JWT_SECRET) process.env.JWT_SECRET = "dev-only-jwt-secret-change-me";
  if (!process.env.SERVICE_SECRET) process.env.SERVICE_SECRET = "dev-only-service-secret";
  const db = await openDb();
  await migrate(db);
  const server = createServer(db, {});
  const port = Number(process.env.PORT || 8787);
  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
  console.log("太空币 API listening on http://127.0.0.1:" + port);
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}

module.exports = { openDb, migrate, loadDotEnv, MIGRATIONS_DIR };
