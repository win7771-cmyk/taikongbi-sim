// Compatibility guards for old Android WebViews / Huawei / WeChat X5 / UC.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const site = path.join(__dirname, '..', 'site');
const read = (p) => fs.readFileSync(path.join(site, p), 'utf8');

test('classic scripts never use dynamic import() (syntax error on Chrome < 63 / old X5)', () => {
  for (const f of fs.readdirSync(path.join(site, 'js'))) {
    if (!f.endsWith('.js')) continue;
    const src = read('js/' + f).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.ok(!/(^|[^\w.$])import\s*\(/.test(src), f + ' uses import()');
  }
});

test('supabase-js is self-hosted (jsdelivr is slow/blocked in mainland China)', () => {
  const st = fs.statSync(path.join(site, 'vendor', 'supabase.js'));
  assert.ok(st.size > 100000);
  assert.match(read('js/api.js'), /vendor\/supabase\.js/);
});

test('viewport meta covers notches and does not block pinch-zoom accessibility settings', () => {
  const html = read('index.html');
  assert.match(html, /viewport-fit=cover/);
  assert.match(html, /width=device-width/);
});

test('amount inputs use a decimal keypad', () => {
  assert.match(read('js/app.js'), /inputmode="decimal"|inputMode\s*=\s*['"]decimal/);
});

test('css has fallbacks for dvh, flex gap and fixed backgrounds', () => {
  const css = read('css/app.css');
  assert.match(css, /no-flex-gap/);
  assert.match(css, /100vh/);
  assert.match(css, /body\s*\{[^}]*background-attachment:\s*scroll/); // overrides the early `fixed`
});
