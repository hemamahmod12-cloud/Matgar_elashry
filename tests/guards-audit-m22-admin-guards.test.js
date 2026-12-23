/* م-22: حراس مدير داخل الدوال لا إخفاء أزرار فقط. */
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

test('م-22: isAdminUser يرفض الفارغ والكاشير ويقبل صيغ المدير القديمة', () => {
  for (const bad of [null, undefined, {}, { role: 'cashier' }, { role: 'كاشير' },
    { role: '' }, { role: 'owner' }, 'admin']) {
    assert.equal(U.isAdminUser(bad), false, JSON.stringify(bad));
  }
  for (const good of [{ role: 'admin' }, { role: ' Admin ' }, { role: 'manager' },
    { role: 'مدير' }]) {
    assert.equal(U.isAdminUser(good), true, JSON.stringify(good));
  }
});

test('م-22: كل دالة حساسة تبدأ بحارس قبل أي عمل', () => {
  const app = read('src/app.js');
  const head = (name, len = 400) => {
    const i = app.indexOf(name);
    assert.ok(i >= 0, name);
    return app.slice(i, i + len);
  };
  assert.match(head('async function exportReportsCsv()'),
    /if\(!MatgarUtils\.isAdminUser\(currentUser\)\)/);
  assert.match(head('async function importProductsCsv(e)'),
    /if\(!MatgarUtils\.isAdminUser\(currentUser\)\)/);
  assert.match(head('async function openAuditLogViewer()'),
    /if\(!MatgarUtils\.isAdminUser\(currentUser\)\)/);
  assert.match(head('async function openAutoBackupsViewer()'),
    /if\(!MatgarUtils\.isAdminUser\(currentUser\)\)/);
  const exp = head('async function exportProductsCsv()');
  assert.match(exp, /if\(!MatgarUtils\.isAdminUser\(currentUser\)\)/);
  assert.doesNotMatch(exp, /currentUser && currentUser\.role !== 'admin'/);
});
