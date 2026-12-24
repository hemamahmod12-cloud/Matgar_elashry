/* فشل صامت ووعود وسباقات واشتراكات:
   1) معرّف عملية البيع الأونلاين المعلق يُحفظ محليًا حتى تنجو إعادة
      المحاولة بعد إعادة تحميل الصفحة (معاملة نجحت على الخادم دون
      وصول ردها) بدل بناء معرّف جديد يبيع البيع نفسه مرتين.
   2) إضافة فئة جديدة من نموذج الصنف كانت حفظًا نارًا ونسيانًا بلا
      await: فشل الحفظ يترك الفئة في الذاكرة فقط فتختفي بعد التحديث.
      الآن يُنتظر الحفظ، والفشل يتراجع عن الإضافة ويُعلن خطأ صريحًا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const { MatgarUtils } = context.window;

function fakeStorage() {
  const data = new Map();
  return {
    getItem: key => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
    removeItem: key => { data.delete(key); },
    _data: data
  };
}

const FINGERPRINT = JSON.stringify({ userId: 'u1', shiftId: 's1', items: [['p1', 1, 10, '', [], 0]], total: 10 });

/* ---------- معرّف عملية البيع المعلق ---------- */

test('كتابة ثم قراءة بنفس البصمة تعيد المعرّف نفسه', () => {
  const storage = fakeStorage();
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(storage, FINGERPRINT), null);
  assert.equal(MatgarUtils.writePendingOnlineSaleOperation(storage, FINGERPRINT, 'op-123'), 'op-123');
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(storage, FINGERPRINT), 'op-123');
});

test('إعادة تحميل الصفحة (ذاكرة جديدة، نفس التخزين) تعيد المعرّف نفسه', () => {
  const storage = fakeStorage();
  MatgarUtils.writePendingOnlineSaleOperation(storage, FINGERPRINT, 'op-abc');
  // محاكاة تبويب أُعيد تحميله: لا ذاكرة سابقة، نفس localStorage.
  const reloadedRead = MatgarUtils.readPendingOnlineSaleOperation(storage, FINGERPRINT);
  assert.equal(reloadedRead, 'op-abc');
});

test('بصمة مختلفة لا تعيد معرّف عملية أخرى', () => {
  const storage = fakeStorage();
  MatgarUtils.writePendingOnlineSaleOperation(storage, FINGERPRINT, 'op-123');
  const other = JSON.stringify({ userId: 'u1', shiftId: 's1', items: [['p1', 2, 10, '', [], 0]], total: 20 });
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(storage, other), null);
  // مستخدم آخر ببصمة مختلفة أيضًا لا يرث المعرّف.
  const otherUser = JSON.stringify({ userId: 'u2', shiftId: 's1', items: [['p1', 1, 10, '', [], 0]], total: 10 });
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(storage, otherUser), null);
});

test('المسح بعد اكتمال البيع يمنع إعادة استخدام معرّف منتهٍ', () => {
  const storage = fakeStorage();
  MatgarUtils.writePendingOnlineSaleOperation(storage, FINGERPRINT, 'op-123');
  MatgarUtils.clearPendingOnlineSaleOperation(storage);
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(storage, FINGERPRINT), null);
  assert.equal(storage._data.size, 0);
});

test('قيمة فاسدة في التخزين لا ترمي خطأ ولا تعيد معرّفًا وهميًا', () => {
  const storage = fakeStorage();
  storage.setItem(MatgarUtils.PENDING_ONLINE_SALE_KEY, '{not-json');
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(storage, FINGERPRINT), null);
  storage.setItem(MatgarUtils.PENDING_ONLINE_SALE_KEY, JSON.stringify({ fingerprint: FINGERPRINT }));
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(storage, FINGERPRINT), null);
  storage.setItem(MatgarUtils.PENDING_ONLINE_SALE_KEY, JSON.stringify({ fingerprint: FINGERPRINT, id: '' }));
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(storage, FINGERPRINT), null);
});

test('تخزين غير متاح أو يرمي لا يكسر القراءة/الكتابة/المسح', () => {
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(null, FINGERPRINT), null);
  assert.equal(MatgarUtils.writePendingOnlineSaleOperation(null, FINGERPRINT, 'op-1'), 'op-1');
  assert.doesNotThrow(() => MatgarUtils.clearPendingOnlineSaleOperation(null));
  const throwing = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
    removeItem: () => { throw new Error('denied'); }
  };
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(throwing, FINGERPRINT), null);
  assert.equal(MatgarUtils.writePendingOnlineSaleOperation(throwing, FINGERPRINT, 'op-1'), 'op-1');
  assert.doesNotThrow(() => MatgarUtils.clearPendingOnlineSaleOperation(throwing));
});

/* ---------- التوصيل في الكاشير ---------- */

test('onlineSaleOperationId يستعيد المعرّف المحفوظ ويكتبه عند إنشائه', () => {
  const cashier = read('src/cashier.js');
  // د-تحسين (ح-1): المفتاح يشمل معرّف التبويب — تبويب مكرَّر
  // لا يرى عملية الأصل المعلقة ولا يتبناها.
  assert.match(cashier, /readPendingOnlineSaleOperation\(storage, storageFingerprint\(fingerprint\)\)/);
  assert.match(cashier, /writePendingOnlineSaleOperation\(storage, storageFingerprint\(fingerprint\), id\)/);
  // لا يبقى أي إنشاء معرّف بلا حفظ محلي.
  assert.doesNotMatch(cashier, /pendingOnlineSaleOperation = \{ fingerprint, id: createClientOperationId\(\) \};/);
});

test('اكتمال البيع يمسح المعرّف المعلق من تخزين التبويب', () => {
  const cashier = read('src/cashier.js');
  // ح-1: المسح من تخزين التبويب (sessionStorage) لا المشترك، حتى
  // لا يمسح معلّق تبويب آخر ببيع مماثل. ح-8: بصمة هذه العملية فقط.
  // د-تحسين: المسح ببصمة التبويب نفسه (storageFingerprint).
  assert.match(cashier, /clearPendingOnlineSaleOperation\(\s*pendingOnlineSaleStorage\(\),\s*pendingOnlineSaleOperation \? storageFingerprint\(pendingOnlineSaleOperation\.fingerprint\)/);
  // المسح داخل فرع نجاح البيع الحي فقط (بعد processSaleRequest)،
  // لا في مسار المزامنة (payload موجود).
  const fnAt = cashier.indexOf('async function confirmSaleViaCollections');
  const fnBody = cashier.slice(fnAt, cashier.indexOf('function validateCustomer', fnAt));
  const processAt = fnBody.indexOf('MatgarCollections.processSaleRequest(requestId)');
  const clearAt = fnBody.indexOf('clearPendingOnlineSaleOperation', processAt);
  assert.ok(processAt !== -1 && clearAt > processAt, 'المسح يأتي بعد نجاح processSaleRequest');
  assert.match(fnBody.slice(0, clearAt + 200), /if\(!payload\)\{/);
});

/* ---------- إضافة فئة جديدة ---------- */

test('إضافة فئة تنتظر الحفظ وتتراجع وتُعلن الخطأ عند فشله', () => {
  const app = read('src/app.js');
  assert.match(app, /f_category'\)\.addEventListener\('change', async \(e\) => \{/);
  assert.match(app, /const saved = await save\('categories'\);/);
  assert.match(app, /if\(!saved\)\{\s*\n\s*state\.categories = state\.categories\.filter\(c => c !== name\);/);
  assert.match(app, /تعذر حفظ الفئة الجديدة/);
  // لا يبقى أي حفظ نارٍ ونسيانٍ للفئات.
  assert.doesNotMatch(app, /state\.categories\.push\(nc\.trim\(\)\); save\('categories'\);/);
});
