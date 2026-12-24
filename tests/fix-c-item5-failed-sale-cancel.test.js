/* إصلاح C — بند 5: فاتورة أوفلاين فاشلة بلا مسار إدارة/حذف.
   المسار موجود في الكود (cancelFailedOfflineSale) — هذا
   الاختبار يثبته سلوكيًا على بيانات قديمة، ويثبت الفجوة
   الباقية: شريط الحالة الأحمر يذكر «مركز المزامنة» بلا أي
   زر يفتحه، فالإلغاء لا يُوصَل إليه من الشريط نفسه.
   القواعد: مدير فقط + سبب إجباري + تأكيد + قيد تدقيق ناجح
   قبل الحذف؛ فشل التدقيق/غياب الاتصال يوقف الإلغاء. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');
const statusSrc = read('src/offline-status.js');
const cashierSrc = read('src/cashier.js');

const manager = { id: 'admin-1', name: 'المدير', role: 'admin' };
const cashier = { id: 'cashier-1', name: 'كاشير', role: 'cashier' };

// سجل قديم: بلا اسم كاشير، attempts نصي، وحمولة ناقصة
const failedLegacy = {
  clientOperationId: 'op-failed-1', status: 'failed', attempts: '5',
  lastError: 'insufficient-stock', createdAt: 1000,
  payload: { total: '120.50', cashierId: 'cashier-1' } // بلا cashierName وبلا items
};

function setup({ user, records, stateSales, auditFails, online = true }) {
  const queue = createQueue(records);
  const auditCalls = [];
  const extra = [
    `async function logAudit(action, target, details) {
       globalThis.__auditCalls.push({ action, target, details });
       ${auditFails ? 'throw new Error("audit-denied");' : 'return true;'}
     }`,
    `async function promptInApp() { return globalThis.__promptAnswer; }`,
    `async function confirmInApp() { return globalThis.__confirmAnswer !== false; }`
  ];
  const { api, calls, context } = createCashier({
    extract: ['cancelFailedOfflineSale'],
    queue,
    currentUser: user,
    online,
    state: { products: [], deletedProducts: [], sales: stateSales || [], moves: [], shifts: [], settings: { taxRate: 0 } },
    extra
  });
  context.__auditCalls = auditCalls;
  context.__promptAnswer = 'فاتورة مكررة — العميل دفع نقدًا وسُجلت يدويًا';
  context.__confirmAnswer = true;
  return { api, calls, queue, auditCalls, context };
}

test('بند 5: المدير يلغي فاشلة قديمة بسبب وتدقيق قبل الحذف', async () => {
  const { api, queue, auditCalls } = setup({ user: manager, records: [failedLegacy] });
  const ok = await api.cancelFailedOfflineSale('op-failed-1');
  assert.equal(ok, true);
  assert.equal(queue.store.has('op-failed-1'), false, 'حُذفت من الطابور');
  assert.equal(auditCalls.length, 1);
  assert.equal(auditCalls[0].action, 'إلغاء فاتورة أوفلاين فاشلة');
  assert.equal(auditCalls[0].target, 'offlineQueue');
  assert.equal(auditCalls[0].details.reason, 'فاتورة مكررة — العميل دفع نقدًا وسُجلت يدويًا');
  assert.equal(auditCalls[0].details.total, 120.5, 'إجمالي نصي قديم يُقرأ رقميًا في التدقيق');
  assert.equal(auditCalls[0].details.attempts, 5);
  assert.equal(auditCalls[0].details.alreadySynced, false);
});

test('بند 5: الكاشير صاحبها لا يلغيها، والمنتظرة لا تُلغى، وبلا سبب لا إلغاء', async () => {
  const pending = { ...failedLegacy, clientOperationId: 'op-pending', status: 'pending', attempts: 0 };
  const asCashier = setup({ user: cashier, records: [failedLegacy] });
  assert.equal(await asCashier.api.cancelFailedOfflineSale('op-failed-1'), false);
  assert.equal(asCashier.queue.store.has('op-failed-1'), true, 'بقيت للكاشير');
  assert.equal(asCashier.auditCalls.length, 0, 'بلا تدقيق لمحاولة مرفوضة');

  const asManager = setup({ user: manager, records: [pending] });
  assert.equal(await asManager.api.cancelFailedOfflineSale('op-pending'), false, 'منتظرة تُزامَن أولًا');
  assert.equal(asManager.queue.store.has('op-pending'), true);

  const noReason = setup({ user: manager, records: [failedLegacy] });
  noReason.context.__promptAnswer = '   ';
  assert.equal(await noReason.api.cancelFailedOfflineSale('op-failed-1'), false);
  assert.equal(noReason.queue.store.has('op-failed-1'), true, 'بلا سبب بقيت');
});

test('بند 5: فشل التدقيق أو غياب الاتصال يوقف الإلغاء فلا يختفي مال بلا أثر', async () => {
  const auditFail = setup({ user: manager, records: [failedLegacy], auditFails: true });
  assert.equal(await auditFail.api.cancelFailedOfflineSale('op-failed-1'), false);
  assert.equal(auditFail.queue.store.has('op-failed-1'), true, 'بقيت عند فشل التدقيق');
  assert.equal(auditFail.auditCalls.length, 1, 'محاولة التدقيق سُجلت رغم فشلها');

  const offline = setup({ user: manager, records: [failedLegacy], online: false });
  assert.equal(await offline.api.cancelFailedOfflineSale('op-failed-1'), false);
  assert.equal(offline.queue.store.has('op-failed-1'), true, 'بقيت دون اتصال');
});

test('بند 5: فاتورة متزامنة أصلًا تُلغى كتنظيف مع وسم alreadySynced', async () => {
  const synced = [{ id: 's1', clientOperationId: 'op-failed-1', total: 120.5 }];
  const { api, queue, auditCalls } = setup({ user: manager, records: [failedLegacy], stateSales: synced });
  assert.equal(await api.cancelFailedOfflineSale('op-failed-1'), true);
  assert.equal(auditCalls[0].details.alreadySynced, true);
  assert.equal(queue.store.has('op-failed-1'), false);
});

test('بند 5: شريط الحالة الأحمر يفتح مركز المزامنة — لا نص بلا زر', () => {
  // الفجوة: الشريط يقول «تحتاج مراجعة في مركز المزامنة» لكن
  // الضغط عليه لا يفعل شيئًا؛ الإلغاء لا يُوصَل إليه من الشريط.
  assert.match(statusSrc, /matgar:open-offline-sync-center|openOfflineSalesViewer/,
    'شريط الفشل يفتح مركز المزامنة');
  assert.match(cashierSrc, /matgar:open-offline-sync-center/,
    'الكاشير يستمع لطلب فتح مركز المزامنة من الشريط');
});
