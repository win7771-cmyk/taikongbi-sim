const assert = require("assert");
const fs = require("fs");
const path = require("path");
const L = require("../site/js/live.js");

assert.strictEqual(L.tencentCode("600519.SS", "CN"), "sh600519");
assert.strictEqual(L.tencentCode("300750.SZ", "CN"), "sz300750");
assert.strictEqual(L.tencentCode("688981.SS", "CN"), "sh688981");
assert.strictEqual(L.tencentCode("0700.HK", "HK"), "hk00700");
assert.strictEqual(L.tencentCode("0005.HK", "HK"), "hk00005");
assert.strictEqual(L.tencentCode("AAPL", "US"), "usAAPL");

function iso(d) { return d.toISOString(); }
assert.strictEqual(iso(L.parseTickTime("CN", "20261204161453")), "2026-12-04T08:14:53.000Z");
assert.strictEqual(iso(L.parseTickTime("HK", "2026/12/04 16:08:18")), "2026-12-04T08:08:18.000Z");
// winter (EST = UTC-5)
assert.strictEqual(iso(L.parseTickTime("US", "2026-12-04 15:07:20")), "2026-12-04T20:07:20.000Z");
// summer (EDT = UTC-4)
assert.strictEqual(iso(L.parseTickTime("US", "2026-07-06 10:00:00")), "2026-07-06T14:00:00.000Z");

const sample = fs.readFileSync(path.join(__dirname, "gtimg-sample.txt"), "utf8");
const parsed = L.parsePayload(sample);
assert.ok(parsed.sh600519, Object.keys(parsed));
assert.ok(parsed.sh600519.price > 0);
assert.ok(parsed.sh600519.prev > 0);
assert.ok(parsed.sh600519.time instanceof Date);
assert.strictEqual(parsed.hk00700.delayed, true);
assert.strictEqual(parsed.usAAPL.delayed, false);
assert.ok(parsed.usAAPL.price > 0);
assert.ok(!parsed.sh600519.delayed);

console.log("live parse ok", {
  a: parsed.sh600519.price,
  hk: parsed.hk00700.price,
  us: parsed.usAAPL.price,
  usTime: parsed.usAAPL.time && parsed.usAAPL.time.toISOString(),
});
