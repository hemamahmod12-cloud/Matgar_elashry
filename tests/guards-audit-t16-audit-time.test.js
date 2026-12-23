/* ت-16: قيد مراجعة بلا وقت كان يظهر كأنه الآن. */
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

test('ت-16: auditTimeMs يقرأ الصيغ القديمة ويرجع null للغائب/الفاسد', () => {
  assert.equal(typeof U.auditTimeMs, 'function');
  assert.equal(U.auditTimeMs({ createdAt: 1700000000000 }), 1700000000000);
  assert.equal(U.auditTimeMs({ at: '1700000000000' }), 1700000000000);
  assert.equal(U.auditTimeMs({ createdAt: { toMillis: () => 1700000000000 } }), 1700000000000);
  assert.equal(U.auditTimeMs({ createdAt: { seconds: 1700000000, nanoseconds: 500000000 } }), 1700000000500);
  assert.equal(U.auditTimeMs({ createdAt: '2023-11-14T22:13:20.000Z' }), 1700000000000);
  for (const bad of [{}, { createdAt: null }, { createdAt: 0 }, { createdAt: -5 },
    { createdAt: 'نص' }, { createdAt: NaN }, null, undefined, { at: '' }]) {
    assert.equal(U.auditTimeMs(bad), null, JSON.stringify(bad));
  }
});

test('ت-16: العارض يكتب «بلا وقت» ولا يستخدم Date.now بديلًا', () => {
  const app = read('src/app.js');
  const start = app.indexOf('async function openAuditLogViewer');
  const body = app.slice(start, app.indexOf('\nasync function openAutoBackupsViewer', start));
  assert.match(body, /بلا وقت/);
  assert.doesNotMatch(body, /Date\.now\(\)/);
  assert.match(body, /MatgarUtils\.auditTimeMs\(e\)/);
});
