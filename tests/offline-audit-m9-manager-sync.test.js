/* م-9: فاتورة مستخدم آخر/قديمة بلا cashierId كانت عالقة للأبد.
   مزامنة المدير اليدوية الصريحة وحدها تُزامنها مع بقاء النسبة
   لصاحبها (originalCashierId/Name)؛ التلقائية والكاشير لا. */
const assert = require('node:assert/strict');
const test = require('node:test');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');

const record = (id, payloadExtra = {}, extra = {}) => ({
  clientOperationId: id, status: 'pending', attempts: 0, nextAttemptAt: 0,
  createdAt: Date.now(),
  payload: {
    cashierId: 'cashier-2', cashierName: 'كاشير سابق', shiftId: 'shift-2',
    items: [{ productId: 'p1', name: 'شاي', price: 10, qty: 1 }], total: 10,
    ...payloadExtra
  },
  ...extra
});
const admin = { id: 'admin-1', name: 'المدير', role: 'admin' };
const shifts = [
  { id: 'shift-2', status: 'open', openedById: 'cashier-2' },
  { id: 'shift-admin', status: 'open', openedById: 'admin-1' }
];

function setup(queue, currentUser) {
  return createCashier({
    extract: ['syncOfflineSales', 'scheduleOfflineRetry', 'retryOfflineQueue',
      // بند 6 (إصلاح C): retryOfflineQueue مندوب للمسار الموحد —
      // يستدعي syncAllOfflineQueues + reviveFailedOfflineSales.
      'syncAllOfflineQueues', 'reviveFailedOfflineSales'],
    queue,
    currentUser,
    openShift: { id: 'shift-admin', status: 'open' },
    state: {
      products: [], deletedProducts: [], sales: [], moves: [],
      shifts, settings: { taxRate: 0 }
    }
  });
}

test('م-9: مدير + مزامنة يدوية صريحة يزامن فاتورة غيره منسوبة لصاحبها', async () => {
  const queue = createQueue([record('op-other')]);
  const { api, calls } = setup(queue, admin);
  await api.syncOfflineSales(true);
  assert.equal(calls.confirmSale.length, 1);
  const payload = calls.confirmSale[0].payload;
  assert.equal(payload.originalCashierId, 'cashier-2', 'النسبة الأصلية محفوظة');
  assert.equal(payload.originalCashierName, 'كاشير سابق');
  assert.equal(payload.shiftId, 'shift-2', 'وردية صاحبها المفتوحة تبقى لا وردية المدير');
  assert.equal(queue.store.has('op-other'), false);
  assert.match(calls.toasts.at(-1), /تمت مزامنة 1/);
});

test('م-9: مدير + مزامنة تلقائية لا يمس فاتورة غيره', async () => {
  const queue = createQueue([record('op-other')]);
  const { api, calls } = setup(queue, admin);
  await api.syncOfflineSales(false);
  assert.equal(calls.confirmSale.length, 0);
  assert.equal(queue.store.has('op-other'), true);
});

test('م-9: كاشير + يدوية لا يزامن فاتورة غيره ويُقال له السبب', async () => {
  const queue = createQueue([record('op-other')]);
  const { api, calls } = setup(queue, { id: 'cashier-1', name: 'كاشير', role: 'cashier' });
  await api.syncOfflineSales(true);
  assert.equal(calls.confirmSale.length, 0);
  assert.equal(queue.store.has('op-other'), true);
  assert.match(calls.toasts.at(-1), /المدير|صاحبها/);
});

test('م-9: فاتورة قديمة بلا cashierId يزامنها المدير يدويًا باسمها المحفوظ', async () => {
  const queue = createQueue([
    record('op-legacy', { cashierId: null, cashierName: 'اسم قديم', shiftId: 'shift-gone' })
  ]);
  const { api, calls } = setup(queue, admin);
  await api.syncOfflineSales(true);
  assert.equal(calls.confirmSale.length, 1);
  const payload = calls.confirmSale[0].payload;
  assert.equal(payload.originalCashierId, null);
  assert.equal(payload.originalCashierName, 'اسم قديم');
  // ح-4 (تلغي م-1): وردية غائبة لا تُسند لوردية المدير المفتوحة —
  // مزامنة المدير اليدوية تضعها بلا وردية مع بقاء النسبة لصاحبها.
  assert.equal(payload.shiftId, null, 'وردية غائبة لا تُسند لمفتوحة المدير (ح-4)');
  assert.equal(queue.store.has('op-legacy'), false);
});

test('م-9: إعادة يدوية للفاشل: المدير يحيي فاشل غيره، الكاشير لا يحيي إلا فاشله', async () => {
  const failedOther = () => record('op-failed', {}, { status: 'failed', attempts: 5 });
  const queueAdmin = createQueue([failedOther()]);
  const asAdmin = setup(queueAdmin, admin);
  await asAdmin.api.retryOfflineQueue();
  assert.equal(asAdmin.calls.confirmSale.length, 1, 'المدير أحيا فاشل غيره وزامنه');
  assert.equal(queueAdmin.store.has('op-failed'), false);

  const queueCashier = createQueue([failedOther()]);
  const asCashier = setup(queueCashier, { id: 'cashier-1', name: 'كاشير', role: 'cashier' });
  await asCashier.api.retryOfflineQueue();
  assert.equal(asCashier.calls.confirmSale.length, 0);
  assert.equal(queueCashier.store.get('op-failed').status, 'failed',
    'فاشل غيره لا تُصفَّر محاولاته بيد كاشير آخر');
  assert.equal(queueCashier.store.get('op-failed').attempts, 5);
});

test('م-9: طلب البيع يحمل النسبة الأصلية وcashierId للمزامِن (قيد القواعد)', async () => {
  const requests = [];
  const queue = createQueue([]);
  const { api } = createCashier({
    extract: ['confirmSaleViaCollections'],
    queue,
    currentUser: admin,
    collections: {
      createSaleRequest: async (payload, id) => { requests.push([payload, id]); return id; },
      processSaleRequest: async () => ({ saleId: 'op-other', invoiceNo: 1001 })
    }
  });
  api.cart = [{ productId: 'p1', name: 'شاي', price: 10, qty: 1, discount: 0 }];
  api.setActiveOfflineOperationId('op-other');
  const payment = {
    subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 10 }],
    cashReceived: 10, received: 10, walletBalance: 0, deliveryFee: 0
  };
  await api.confirmSaleViaCollections(payment, 'shift-2', {
    soldAtMs: Date.now(), taxRate: 0,
    originalCashierId: 'cashier-2', originalCashierName: 'كاشير سابق'
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0][0].cashierId, 'admin-1',
    'القواعد تشترط cashierId = المزامِن الحالي');
  assert.equal(requests[0][0].originalCashierId, 'cashier-2');
  assert.equal(requests[0][0].originalCashierName, 'كاشير سابق');
  assert.equal(requests[0][0].cashierName, 'كاشير سابق', 'الاسم الظاهر اسم صاحب البيع');
});
