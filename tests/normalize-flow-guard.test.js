// حارس التطبيع: isAdminRole يقبل صيغ الدور القديمة ويرفض غير المدير، وزر التطبيع بتأكيد داخل المنصة وحارس دور متسامح.
'use strict';
/* إصلاح زر التطبيع الحي: حارس مدير متسامح مع صيغ الدور القديمة،
   وحوارات تأكيد داخل المنصة لا حوارات متصفح أصلية. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const sandbox = { console };
sandbox.globalThis = sandbox;
sandbox.window = sandbox;
sandbox.self = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('src/shared-utils.js', 'utf8'), sandbox);
const U = sandbox.MatgarUtils;

test('isAdminRole يقبل صيغ الدور القديمة ويرفض غير المدير', () => {
  for (const role of ['admin', 'Admin', ' ADMIN ', 'administrator', 'manager', 'مدير']) {
    assert.equal(U.isAdminRole(role), true, role);
  }
  for (const role of ['cashier', 'كاشير', '', null, undefined, 1, {}]) {
    assert.equal(U.isAdminRole(role), false, String(role));
  }
});

test('زر التطبيع: تأكيد داخل المنصة وحارس دور متسامح', () => {
  const app = fs.readFileSync('src/app.js', 'utf8');
  const flow = app.slice(app.indexOf('async function normalizeRecordsFlow'),
    app.indexOf('function importBackup'));
  assert.ok(flow.includes('confirmInApp('), 'تأكيد داخل المنصة');
  assert.ok(!/\bconfirm\(/.test(flow), 'لا confirm أصلي في تدفق التطبيع');
  assert.ok(!/\balert\(/.test(flow), 'لا alert أصلي في تدفق التطبيع');
  assert.ok(flow.includes('MatgarUtils.isAdminRole(currentUser.role)'), 'حارس دور متسامح');
  assert.ok(flow.includes('MatgarUtils.findById(state.users'), 'إعادة إيجاد المستخدم من أحدث قائمة');
  const repo = fs.readFileSync('src/collections-repository.js', 'utf8');
  // بند 7 (v82): حارس المستودع يطبّع الدور بـ normalizeRole وحده —
  // manager/مدير مديرٌ في المعاملة كما في الواجهة والقواعد.
  assert.ok(repo.includes("normalizeRole(userSnap.exists && userSnap.data().role) === 'admin'"),
    'حارس المستودع متسامح أيضًا');
});
