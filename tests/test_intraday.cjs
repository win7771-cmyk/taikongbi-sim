const test = require("node:test");
const assert = require("node:assert");
const I = require("../site/js/intraday.js");

function payload(code, rows, qt) {
  return { code: 0, data: { [code]: { data: { data: rows, date: "20261207" }, qt: { [code]: qt } } } };
}

test("slot maps session minutes without the lunch gap", () => {
  assert.strictEqual(I.slot("CN", "0930"), 0);
  assert.strictEqual(I.slot("CN", "1130"), 120);
  assert.strictEqual(I.slot("CN", "1300"), 120);
  assert.strictEqual(I.slot("CN", "1500"), 240);
  assert.strictEqual(I.slot("CN", "1200"), -1);
  assert.strictEqual(I.slot("HK", "1200"), 150);
  assert.strictEqual(I.slot("HK", "1600"), 330);
  assert.strictEqual(I.slot("US", "0930"), 0);
  assert.strictEqual(I.slot("US", "1600"), 390);
  assert.strictEqual(I.slot("US", "0900"), -1);
});

test("parse CN: prev close, exact average from amount, duplicate 11:30/13:00 collapsed", () => {
  const rows = ["0930 10.00 100 100000.00", "0931 10.20 300 304000.00", "1130 10.10 500 505000.00", "1300 10.10 500 505000.00", "1301 10.30 700 711000.00"];
  const qt = ["1", "名", "000001", "10.30", "9.90"];
  const d = I.parse("CN", "sz000001", payload("sz000001", rows, qt));
  assert.strictEqual(d.prev, 9.9);
  assert.deepStrictEqual(d.points.map((p) => p.i), [0, 1, 120, 121]);
  assert.ok(Math.abs(d.points[1].avg - 304000 / 30000) < 1e-9); // CN volume is in lots of 100
});

test("parse US: running VWAP from cumulative volume when no amount column", () => {
  const rows = ["0930 100.00 1000", "0931 102.00 3000", "0932 101.00 4000"];
  const qt = ["x", "n", "ORCL.N", "101", "99.5"];
  const d = I.parse("US", "usORCL", payload("usORCL", rows, qt));
  assert.strictEqual(d.prev, 99.5);
  assert.ok(Math.abs(d.points[2].avg - (100 * 1000 + 102 * 2000 + 101 * 1000) / 4000) < 1e-9);
});

test("parse returns null for empty or malformed payloads", () => {
  assert.strictEqual(I.parse("CN", "sh1", {}), null);
  assert.strictEqual(I.parse("CN", "sh1", { data: { sh1: { data: { data: [] } } } }), null);
  assert.strictEqual(I.parse("CN", "sh1", payload("sh1", ["0800 1.00 1"], [])), null);
});

test("dateLabel shows weekday", () => {
  assert.strictEqual(I.dateLabel("20261204"), "12-04 周五");
});
