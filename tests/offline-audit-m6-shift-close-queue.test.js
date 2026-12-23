/* م-6: إغلاق وردية وفواتيرها في الطابور = نقد متوقع ناقص ثم
   إيراد يُنسب لوردية أخرى عند المزامنة. الإغلاق يُمنع حتى
   تُزامَن فواتير الوردية (منتظرة أو فاشلة). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const context = { window: {}, console };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const queuedForShift = context.window.MatgarUtils.queuedInvoicesForShift;

const rec = (id, status, shiftId, total) => ({
  clientOperationId: id, status,
  payload: shiftId === undefined ? { total } : { shiftId, total }
});

test('م-6: عدّ فواتير الوردية في الطابور منتظرة وفاشلة فقط', () => {
  assert.equal(typeof queuedForShift, 'function');
  const records = [
    rec('a', 'pending', 'shift-1', 100),
    rec('b', 'failed', 'shift-1', '50.5'),
    rec('c', undefined, 'shift-1', 25), // بلا حالة = منتظر قديم
    rec('d', 'syncing', 'shift-1', 10),
    rec('e', 'weird', 'shift-1', 5), // مجهولة = فاشلة بعد التطبيع
    rec('f', 'pending', 'shift-2', 999),
    rec('g', 'done', 'shift-1', 999),
    rec('h', 'pending', undefined, 999),
    rec('i', 'pending', 123, 7),
    null, {}, { payload: null }
  ];
  const got = queuedForShift(records, 'shift-1');
  assert.equal(got.count, 5);
  assert.equal(got.total, 190.5);
  // معرّف رقمي قديم يقارن بالنص.
  assert.equal(queuedForShift(records, '123').count, 1);
  assert.equal(queuedForShift(records, 123).count, 1);
  assert.equal(queuedForShift(records, 'shift-none').count, 0);
  assert.equal(queuedForShift(null, 'shift-1').count, 0);
  assert.equal(queuedForShift(records, null).count, 0);
  assert.equal(queuedForShift(records, '').count, 0);
});

test('م-6: مسارا الإغلاق (الوردية ووردية كاشير آخر) يفحصان الطابور قبل الإغلاق', () => {
  const app = read('src/app.js');
  assert.match(app, /async function queuedShiftCloseBlock\(shiftId\)/);
  assert.match(app, /MatgarUtils\.queuedInvoicesForShift\(/);
  const ownClose = app.slice(app.indexOf("document.getElementById('closeShiftBtn').addEventListener"));
  assert.match(ownClose.slice(0, 1600), /await queuedShiftCloseBlock\(shift\.id\)/);
  const otherClose = app.slice(app.indexOf('async function closeOtherCashierShift'));
  assert.match(otherClose.slice(0, 1600), /await queuedShiftCloseBlock\(shift\.id\)/);
});
