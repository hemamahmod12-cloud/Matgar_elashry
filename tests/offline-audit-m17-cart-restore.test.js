/* م-17: فشل تحديث حالة الطابور (IndexedDB لحظي) كان يستبدل سلة
   الكاشير بحمولة الفاتورة ثم يرمي خارج try الاستعادة — سلة
   العميل الحالي تختفي وبقية الطابور لا تُزامَن. */
const assert = require('node:assert/strict');
const test = require('node:test');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');

const record = id => ({
  clientOperationId: id, status: 'pending', attempts: 0, nextAttemptAt: 0,
  createdAt: Date.now(),
  payload: {
    cashierId: 'cashier-1', cashierName: 'كاشير', shiftId: 'shift-1',
    items: [{ productId: 'p-queued', name: 'صنف معلّق', price: 10, qty: 1 }],
    total: 10, paymentMethod: 'بطاقة'
  }
});
const customerCart = [{ productId: 'p-live', name: 'سلة العميل الحالي', price: 25, qty: 2 }];

test('م-17: فشل update قبل الإرسال لا يفقد السلة ولا يوقف بقية الطابور', async () => {
  const queue = createQueue([record('op-1'), record('op-2')]);
  let updateCalls = 0;
  const realUpdate = queue.update.bind(queue);
  queue.update = async (id, patch) => {
    updateCalls += 1;
    if (id === 'op-1') throw new Error('indexeddb-write-failed');
    return realUpdate(id, patch);
  };
  const { api, calls } = createCashier({
    extract: ['syncOfflineSales', 'scheduleOfflineRetry'],
    queue,
    openShift: { id: 'shift-1', status: 'open' }
  });
  api.cart = customerCart;

  await api.syncOfflineSales(false);

  assert.deepEqual(api.cart, customerCart, 'سلة العميل الحالي كما هي بعد فشل التحديث');
  assert.equal(queue.store.has('op-1'), true, 'الفاتورة الفاشل تحديثها باقية للمحاولة لاحقًا');
  assert.equal(queue.store.has('op-2'), false, 'بقية الطابور زُومنت رغم فشل الأولى');
  assert.equal(calls.confirmSale.length, 1, 'الثانية وحدها أُرسلت');
  assert.ok(updateCalls >= 2);
  assert.ok(calls.healthErrors.length >= 1, 'الفشل مُبلَّغ في سجل الصحة لا صامت');
});

test('م-17: فشل update عند تسجيل خطأ المزامنة لا يفقد السلة أيضًا', async () => {
  const queue = createQueue([record('op-1'), record('op-2')]);
  const realUpdate = queue.update.bind(queue);
  queue.update = async (id, patch) => {
    if (id === 'op-1' && patch.status === 'pending') {
      throw new Error('indexeddb-write-failed');
    }
    return realUpdate(id, patch);
  };
  let confirmCalls = 0;
  const { api } = createCashier({
    extract: ['syncOfflineSales', 'scheduleOfflineRetry'],
    queue,
    openShift: { id: 'shift-1', status: 'open' },
    confirmSaleImpl: async () => {
      confirmCalls += 1;
      if (confirmCalls === 1) throw new Error('unavailable');
      return { id: 'sale-2' };
    }
  });
  api.cart = customerCart;

  await api.syncOfflineSales(false);

  assert.deepEqual(api.cart, customerCart);
  assert.equal(queue.store.has('op-2'), false, 'المزامنة أكملت للثانية');
  assert.equal(confirmCalls, 2);
});
