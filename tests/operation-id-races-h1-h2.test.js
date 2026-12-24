/* ح-1: بصمة بيع متطابقان في تبويبين تنهاران في فاتورة واحدة.
   المعرّف المعلق كان يُحفظ في localStorage مشترك مفتاحه بصمة
   السلة، فتبويب ثانٍ يبيع السلة نفسها يعيد استخدام معرّف الأول
   فيرجع الخادم الفاتورة الموجودة بدل بيع جديد.
   ح-2: بيع حي أثناء مزامنة أوفلاين يسرق معرّف العملية.
   المزامنة تستبدل السلة ثم تنتظر قبل confirmSale، والحارس
   saleInProgress لا يُضبط إلا داخل confirmSale، فبيع حي يبدأ
   في النافذة وينشر بمعرّف عملية الأوفلاين وبسلتها.
   الاختبارات سلوكية عبر offline-audit-harness: تشغّل الدوال
   الحقيقية من src/cashier.js بمحاكاة طابور/خادم/واجهة. */
const assert = require('node:assert/strict');
const test = require('node:test');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');

const liveLine = { productId: 'p1', name: 'شاي', price: 10, qty: 2, discount: 0 };
const offlineLine = { productId: 'p1', name: 'شاي', price: 10, qty: 1 };
const payment = { discount: 0, total: 20, deliveryFee: 0, loyaltyPointsRedeemed: 0 };
const matgarSales = {
  validatePayment() {},
  calculateSale({ lines, discount, deliveryFee }) {
    const total = lines.reduce((n, l) => n + Number(l.price || 0) * Number(l.qty || 0), 0)
      - Number(discount || 0) + Number(deliveryFee || 0);
    return {
      subtotal: total, discount: Number(discount || 0), tax: 0, total,
      paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: total }],
      cashReceived: total, received: total, walletBalance: 0, change: 0,
      deliveryFee: Number(deliveryFee || 0)
    };
  }
};

function fakeStorage() {
  const data = new Map();
  return {
    getItem(k) { return data.has(k) ? data.get(k) : null; },
    setItem(k, v) { data.set(k, String(v)); },
    removeItem(k) { data.delete(k); },
    _data: data
  };
}

function setup(collections, queue, seqState = { n: 0 }) {
  const harness = createCashier({
    extract: ['confirmSale', 'confirmSaleViaCollections', 'onlineSaleOperationId',
      'enqueueOfflineSaleSnapshot', 'syncOfflineSales', 'scheduleOfflineRetry'],
    queue,
    online: true,
    openShift: { id: 'shift-1', status: 'open' },
    collections,
    matgarSales,
    createClientOperationId: () => `op-${++seqState.n}`,
    state: {
      products: [{ id: 'p1', qty: 100 }], deletedProducts: [], sales: [], moves: [],
      shifts: [{ id: 'shift-1', status: 'open' }], settings: { taxRate: 0 }
    }
  });
  return harness;
}

const offlineRecord = () => ({
  clientOperationId: 'op-offline-1', status: 'pending', attempts: 0, nextAttemptAt: 0,
  createdAt: Date.now(),
  payload: {
    cashierId: 'cashier-1', cashierName: 'كاشير', shiftId: 'shift-1',
    items: [{ ...offlineLine }], total: 10, discount: 0, tax: 0,
    paymentMethod: 'نقدي', cashReceived: 10, received: 10, walletBalance: 0,
    deliveryFee: 0
  }
});

/* ---------- ح-1 ---------- */

test('ح-1: تبويبان يبيعان نفس السلة المتطابقة يأخذان معرّفين مختلفين', () => {
  const shared = fakeStorage(); // localStorage واحد يشترك فيه التبويبان
  const seqA = { n: 0 };
  const seqB = { n: 100 };
  const tabA = createCashier({
    extract: ['onlineSaleOperationId'],
    localStorage: shared, sessionStorage: fakeStorage(),
    createClientOperationId: () => `op-A-${++seqA.n}`
  });
  const tabB = createCashier({
    extract: ['onlineSaleOperationId'],
    localStorage: shared, sessionStorage: fakeStorage(),
    createClientOperationId: () => `op-B-${++seqB.n}`
  });
  tabA.api.cart = [{ ...liveLine }];
  tabB.api.cart = [{ ...liveLine }];
  const idA = tabA.api.onlineSaleOperationId(payment, 'shift-1');
  const idB = tabB.api.onlineSaleOperationId(payment, 'shift-1');
  assert.notEqual(idA, idB, 'بصمة متطابقة في تبويبين لا تعني عملية واحدة — كل بيع معرّفه');
});

test('ح-1/ح-8: إعادة المحاولة في التبويب نفسه وبعد إعادة تحميله تعيد المعرّف نفسه', () => {
  const tabStore = fakeStorage();
  const persisted = fakeStorage(); // localStorage يبقى عبر إعادة التحميل في المتصفح الحقيقي
  const seq = { n: 0 };
  const makeTab = () => createCashier({
    extract: ['onlineSaleOperationId'],
    localStorage: persisted, sessionStorage: tabStore,
    createClientOperationId: () => `op-${++seq.n}`
  });
  const tab = makeTab();
  tab.api.cart = [{ ...liveLine }];
  const first = tab.api.onlineSaleOperationId(payment, 'shift-1');
  assert.equal(tab.api.onlineSaleOperationId(payment, 'shift-1'), first,
    'إعادة محاولة البيع نفسه في التبويب نفسه تعيد استخدام معرّفه');
  // إعادة تحميل التبويب: ذاكرة جديدة، نفس تخزين التبويب.
  // د-تحسين (ح-1): المتصفح الحقيقي يطلق beforeunload عند إعادة
  // التحميل فيزيل علامة حياة التبويب، فيحتفظ بمعرّفه ويستعيد
  // عمليته — نحاكي ذلك بحذف العلامة قبل إنشاء التبويب الجديد.
  const tabId = tabStore.getItem('matgar-tab-id');
  persisted.removeItem('matgar-tab-live-' + tabId);
  const reloaded = makeTab();
  reloaded.api.cart = [{ ...liveLine }];
  assert.equal(reloaded.api.onlineSaleOperationId(payment, 'shift-1'), first,
    'نجاح خادمي بلا ردّ ثم إعادة تحميل لا يبني عملية جديدة');
});

test('ح-1: بيعتان متتاليتان متطابقتان في التبويب نفسه بعد اكتمال الأولى معرّفان مختلفان', async () => {
  const seen = [];
  const queue = createQueue([]);
  const harness = setup({
    createSaleRequest: async (payload, id) => { seen.push(id); return id; },
    processSaleRequest: async (id) => ({ saleId: id, invoiceNo: 1001 })
  }, queue);
  harness.api.cart = [{ ...liveLine }];
  const first = await harness.api.confirmSale();
  assert.ok(first && first.invoiceNo === 1001, 'البيع الأول اكتمل');
  harness.api.cart = [{ ...liveLine }];
  const second = await harness.api.confirmSale();
  assert.ok(second && second.invoiceNo === 1001, 'البيع الثاني اكتمل');
  assert.equal(seen.length, 2);
  assert.notEqual(seen[0], seen[1], 'اكتمال البيع يحرر معرّفه — بيع مماثل جديد عملية جديدة');
});

/* ---------- ح-2 ---------- */

test('ح-2: بيع حي أثناء مزامنة أوفلاين يُرفض ولا يسرق معرّف العملية ولا سلة المزامنة', async () => {
  const seen = [];
  const queue = createQueue([offlineRecord()]);
  // أوقف المزامنة بعد استبدال السلة وقبل confirmSale.
  let resolveUpdate;
  const origUpdate = queue.update.bind(queue);
  queue.update = (id, patch) => new Promise((resolve) => {
    resolveUpdate = () => resolve(origUpdate(id, patch));
  });
  const harness = setup({
    createSaleRequest: async (payload, id) => { seen.push(id); return id; },
    processSaleRequest: async (id) => ({ saleId: id, invoiceNo: 1001 })
  }, queue);
  harness.api.cart = [{ ...liveLine }];
  const syncPromise = harness.api.syncOfflineSales(false);
  for (let i = 0; i < 50 && harness.api.activeOfflineOperationId !== 'op-offline-1'; i++) {
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(harness.api.activeOfflineOperationId, 'op-offline-1', 'المزامنة استبدلت السلة وبدأت');
  // السلة كائنات من سياق vm آخر: قارن JSON لا deepEqual (النماذج تختلف).
  assert.equal(JSON.stringify(harness.api.cart), JSON.stringify([{ ...offlineLine }]), 'السلة الآن سلة الأوفلاين');

  const liveResult = await harness.api.confirmSale();
  assert.equal(liveResult, null, 'البيع الحي يُرفض أثناء المزامنة بدل نشره بسلة غيره');
  assert.equal(seen.length, 0, 'البيع الحي لم يسرق معرّف عملية الأوفلاين');
  assert.match(harness.calls.toasts.at(-1), /مزامنة/, 'الكاشير يعرف أن المزامنة جارية');
  assert.equal(JSON.stringify(harness.api.cart), JSON.stringify([{ ...offlineLine }]), 'سلة المزامنة لم تُمس');
  assert.equal(harness.api.activeOfflineOperationId, 'op-offline-1');

  resolveUpdate();
  await syncPromise;
  assert.deepEqual(seen, ['op-offline-1'], 'المزامنة وحدها أكملت فاتورتها بمعرّفها');
  assert.equal(queue.store.size, 0, 'حُذفت الفاتورة من الطابور بعد اعتمادها');
  assert.equal(JSON.stringify(harness.api.cart), JSON.stringify([{ ...liveLine }]), 'سلة الكاشير الحية عادت بعد المزامنة');
});

test('ح-2: مزامنة تبدأ أثناء بيع حي لا تستبدل سلته وتُعاد جدولتها بعد انتهائه', async () => {
  const seen = [];
  const queue = createQueue([offlineRecord()]);
  let resolveCreate;
  const harness = setup({
    createSaleRequest: async (payload, id) => {
      seen.push(id);
      return new Promise((resolve) => { resolveCreate = () => resolve(id); });
    },
    processSaleRequest: async (id) => ({ saleId: id, invoiceNo: 1002 })
  }, queue);
  harness.api.cart = [{ ...liveLine }];
  const livePromise = harness.api.confirmSale();
  for (let i = 0; i < 50 && seen.length === 0; i++) {
    await new Promise((r) => setImmediate(r));
  }
  assert.equal(seen.length, 1, 'البيع الحي بدأ وينتظر الخادم');

  await harness.api.syncOfflineSales(false);
  assert.equal(JSON.stringify(harness.api.cart), JSON.stringify([{ ...liveLine }]), 'المزامنة لم تستبدل سلة البيع الحي');
  assert.equal(harness.api.activeOfflineOperationId, null);
  assert.equal(seen.length, 1, 'المزامنة لم تبدأ طلبًا وهي ترى بيعًا حيًا');
  const record = queue.store.get('op-offline-1');
  assert.equal(record.attempts, 0, 'الفاتورة المعلقة لم تُحسب محاولة فاشلة');
  assert.equal(record.nextAttemptAt, 0, 'الفاتورة المعلقة بقيت مستحقة لا مؤجلة');
  assert.ok(harness.calls.timers.some((t) => t.ms === 2000),
    'المزامنة المؤجلة أُعيدت جدولتها بعد انتهاء البيع الحي');

  resolveCreate();
  const sale = await livePromise;
  assert.ok(sale && sale.invoiceNo === 1002, 'البيع الحي اكتمل بعدها بلا تدخل');
  assert.equal(harness.api.cart.length, 0, 'السلة فُرّغت بعد البيع الحي');
});
