"use strict";

/**
 * Tiny query adapter. The rest of the server only calls db.query and db.tx.
 * Backends: node-postgres, PGlite, or any object with query(sql, params).
 */

function wrap(client) {
  async function query(sql, params) {
    const result = await client.query(sql, params || []);
    return { rows: result.rows || [], rowCount: result.rowCount ?? (result.rows ? result.rows.length : 0) };
  }

  async function tx(fn) {
    if (typeof client.transaction === "function") {
      return client.transaction(async (inner) => fn(wrap(inner)));
    }
    await query("BEGIN");
    try {
      const out = await fn(wrap(client));
      await query("COMMIT");
      return out;
    } catch (err) {
      try { await query("ROLLBACK"); } catch (ignore) { /* keep original error */ }
      throw err;
    }
  }

  async function withUser(userId, fn) {
    return tx(async (t) => {
      if (userId) {
        await t.query("SELECT set_config('app.user_id', $1, true)", [String(userId)]);
      }
      return fn(t);
    });
  }

  return { query, tx, withUser, raw: client };
}

async function fromPglite(options) {
  const { PGlite } = require("@electric-sql/pglite");
  const db = new PGlite(options && options.dataDir ? options.dataDir : undefined);
  await db.waitReady;
  return wrap(db);
}

async function fromUrl(databaseUrl) {
  const { Client } = require("pg");
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  return wrap(client);
}

function splitSql(sql) {
  const statements = [];
  let buf = "";
  let i = 0;
  const src = String(sql);
  while (i < src.length) {
    const ch = src[i];
    if (ch === "-" && src[i + 1] === "-") {
      const end = src.indexOf("\n", i);
      i = end < 0 ? src.length : end + 1;
      buf += "\n";
      continue;
    }
    if (ch === "'") {
      buf += ch;
      i += 1;
      while (i < src.length) {
        buf += src[i];
        if (src[i] === "'" && src[i + 1] === "'") {
          buf += src[i + 1];
          i += 2;
          continue;
        }
        if (src[i] === "'") {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (ch === "$") {
      const m = src.slice(i).match(/^\$([A-Za-z0-9_]*)\$/);
      if (m) {
        const tag = m[0];
        const end = src.indexOf(tag, i + tag.length);
        if (end < 0) {
          buf += src.slice(i);
          break;
        }
        buf += src.slice(i, end + tag.length);
        i = end + tag.length;
        continue;
      }
    }
    if (ch === ";") {
      const stmt = buf.trim();
      if (stmt) statements.push(stmt);
      buf = "";
      i += 1;
      continue;
    }
    buf += ch;
    i += 1;
  }
  const tail = buf.trim();
  if (tail) statements.push(tail);
  return statements;
}

async function applyMigration(db, sql) {
  const statements = splitSql(sql);
  for (const stmt of statements) {
    await db.query(stmt);
  }
}

const fs = require("fs");
const path = require("path");

const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, "..", "..", "supabase", "migrations");

async function applyMigrations(db, dir) {
  const folder = dir || DEFAULT_MIGRATIONS_DIR;
  await db.query("CREATE SCHEMA IF NOT EXISTS app");
  await db.query(
    "CREATE TABLE IF NOT EXISTS app.schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())"
  );
  const files = fs.readdirSync(folder).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const done = await db.query("SELECT 1 FROM app.schema_migrations WHERE id = $1", [file]);
    if (done.rows.length) continue;
    await applyMigration(db, fs.readFileSync(path.join(folder, file), "utf8"));
    await db.query("INSERT INTO app.schema_migrations (id) VALUES ($1)", [file]);
  }
  return files;
}

module.exports = {
  wrap,
  fromPglite,
  fromUrl,
  applyMigration,
  applyMigrations,
  splitSql,
  DEFAULT_MIGRATIONS_DIR,
};
