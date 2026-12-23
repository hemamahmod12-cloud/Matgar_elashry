/* ت-12: حقن HTML من معرّفات/قيم قديمة في السمات. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/shared-utils.js'), ctx);
const U = ctx.window.MatgarUtils;

test('ت-12: esc يكسر علامة الاقتباس والحمولة', () => {
  const payload = 'x" onmouseover="alert(1)';
  const html = `<button data-edit="${U.escapeHtml(payload)}">`;
  assert.doesNotMatch(html, /onmouseover="alert/);
  assert.match(html, /&quot;/);
  assert.equal(U.escapeHtml("a'b<c>&"), 'a&#39;b&lt;c&gt;&amp;');
  assert.equal(U.escapeHtml(null), '');
  assert.equal(U.escapeHtml(123), '123');
});

test('ت-12: لا قيمة سمة مُدخلة بلا esc في app/cashier', () => {
  const offenders = [];
  for (const file of ['src/app.js', 'src/cashier.js']) {
    read(file).split('\n').forEach((line, i) => {
      if (line.includes('querySelector')) return; // محدد CSS لا سمة HTML
      const re = /(?:data-[a-z-]+|value|href|src|id|for|aria-label|title|placeholder)="\$\{([^}]*)\}"/g;
      for (const m of line.matchAll(re)) {
        if (!m[1].startsWith('esc(')) offenders.push(`${file}:${i + 1} ${m[0]}`);
      }
    });
  }
  assert.deepEqual(offenders, []);
});
