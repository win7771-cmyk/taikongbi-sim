#!/usr/bin/env node
"use strict";

const { openDb, migrate, loadDotEnv } = require("../src/index");
const settle = require("../src/settle");
const ledger = require("../src/ledger");

async function main() {
  loadDotEnv();
  const db = await openDb();
  await migrate(db);
  const out = await settle.settleExpired(db, {});
  const totals = await ledger.supplyTotals(db);
  console.log(JSON.stringify({ ok: true, identity: totals.ok, totals, settlement: out }, null, 2));
  const failed = out.results.filter((r) => !r.ok);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
