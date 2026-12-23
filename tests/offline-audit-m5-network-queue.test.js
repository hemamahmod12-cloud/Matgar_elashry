/* م-5: «متصل شكليًا» — navigator.onLine=true والخادم لا يردّ:
   البيع كان ينتهي بخطأ بلا إدراج فيضيع بإغلاق الصفحة. الآن
   فشل شبكي/مهلة يُدرج في الطابور بنفس operationId فلا ازدواج
   ولو نجح البيع خادميًا بلا ردّ. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const cartLine = { productId: 'p1', name: 'شاي', price: 10, qty: 2, discount: 0 };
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

function setup(collections, queue) {
  let seq = 0;
  const harness = createCashier({
    extract: ['confirmSale', 'confirmSaleViaCollections', 'onlineSaleOperationId',
      'enqueueOfflineSaleSnapshot', 'syncOfflineSales', 'scheduleOfflineRetry'],
    queue,
    online: true,
    openShift: { id: 'shift-1', status: 'open' },
    collections,
    matgarSales,
    createClientOperationId: () => `op-${++seq}`,
    state: {
      products: [{ id: 'p1', qty: 100 }], deletedProducts: [], sales: [], moves: [],
      shifts: [{ id: 'shift-1', status: 'open' }], settings: { taxRate: 0 }
    }
  });
  harness.api.cart = [{ ...cartLine }];
  return harness;
}

test('م-5: تصنيف الفشل الشبكي/المهلة بأشكال أخطاء قديمة', () => {
  const context = { window: {}, console };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  const isNet = context.window.MatgarUtils.isNetworkSyncError;
  assert.equal(typeof isNet, 'function');
  assert.equal(isNet(Object.assign(new Error('x'), { code: 'unavailable' })), true);
  assert.equal(isNet(Object.assign(new Error('x'), { code: 'firestore/unavailable' })), true);
  assert.equal(isNet(Object.assign(new Error('انتهت مهلة حفظ الفاتورة'), { code: 'operation-timeout' })), true);
  assert.equal(isNet(new Error('Failed to fetch')), true);
  assert.equal(isNet('network error'), true);
  assert.equal(isNet(Object.assign(new Error('رفضت قاعدة البيانات'), { code: 'permission-denied' })), false);
  assert.equal(isNet(new Error('insufficient-stock')), false);
  assert.equal(isNet(new Error('الخصم يحتاج صلاحية المدير')), false);
  assert.equal(isNet(new Error('رقم تليفون العميل غير صالح')), false);
  assert.equal(isNet(null), false);
  assert.equal(isNet(undefined), false);
  assert.equal(isNet({}), false);
});

test('م-5: فشل شبكي أثناء onLine=true يُدرج بنفس operationId ويحرر البصمة', async () => {
  const queue = createQueue([]);
  const seenOperationIds = [];
  const { api, calls, context } = setup({
    createSaleRequest: async (payload, id) => {
      seenOperationIds.push(id);
      throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
    },
    processSaleRequest: async () => { throw new Error('unreachable'); }
  }, queue);

  const result = await api.confirmSale();

  assert.equal(result.queued, true);
  assert.equal(queue.store.size, 1, 'البيع محفوظ محليًا رغم onLine=true');
  const record = [...queue.store.values()][0];
  assert.equal(record.clientOperationId, seenOperationIds[0],
    'نفس operationId الذي حاول الخادم — لا بيع مكرر عند المزامنة');
  assert.equal(record.payload.total, 20);
  assert.equal(record.payload.shiftId, 'shift-1');
  assert.ok(record.nextAttemptAt > Date.now(), 'استحقاق مؤجل لا إعادة فورية عمياء');
  assert.ok(record.nextAttemptAt <= Date.now() + 60000);
  assert.equal(api.cart.length, 0, 'السلة تُفرَّغ بعد الحفظ المحلي');
  assert.equal(api.pendingOnlineSaleOperation, null,
    'البصمة المعلقة حُررت — بيع مماثل جديد عملية جديدة لا يلتصق بالطابور');
  assert.match(calls.toasts.at(-1), /حفظ البيع محليًا/);
  void context;
});

test('م-5: مهلة غامضة نجح فيها الخادم — المزامنة لا تكرر الفاتورة', async () => {
  const queue = createQueue([]);
  const serverSales = new Map();
  let processCalls = 0;
  const { api } = setup({
    createSaleRequest: async (payload, id) => id,
    processSaleRequest: async (id) => {
      processCalls += 1;
      if (!serverSales.has(id)) serverSales.set(id, { saleId: id, invoiceNo: 1001 });
      if (processCalls === 1) {
        throw Object.assign(new Error('انتهت مهلة حفظ الفاتورة'), { code: 'operation-timeout' });
      }
      return serverSales.get(id);
    }
  }, queue);

  const result = await api.confirmSale();
  assert.equal(result.queued, true, 'المهلة أدرجت البيع محليًا');
  assert.equal(serverSales.size, 1);

  const record = [...queue.store.values()][0];
  record.nextAttemptAt = 0; // حلّ الاستحقاق
  await api.syncOfflineSales(false);

  assert.equal(processCalls, 2, 'أعيدت المحاولة بنفس العملية');
  assert.equal(serverSales.size, 1, 'فاتورة واحدة على الخادم لا اثنتان');
  assert.equal(queue.store.size, 0, 'حُذفت من الطابور بعد اعتمادها');
});

test('م-5: رفض صلاحية/مخزون لا يُدرج والسلة تبقى للتصحيح', async () => {
  for (const failure of [
    Object.assign(new Error('permission-denied'), { code: 'permission-denied' }),
    new Error('insufficient-stock')
  ]) {
    const queue = createQueue([]);
    const { api } = setup({
      createSaleRequest: async () => { throw failure; },
      processSaleRequest: async () => { throw failure; }
    }, queue);
    const result = await api.confirmSale();
    assert.ok(!result, 'لا نتيجة بيع');
    assert.equal(queue.store.size, 0, `لا إدراج لخطأ غير شبكي: ${failure.message}`);
    assert.equal(api.cart.length, 1, 'السلة باقية ليصححها الكاشير');
  }
});

test('م-5: enqueue الحقيقي يحترم nextAttemptAt المؤجل', async () => {
  const records = new Map();
  const later = fn => queueMicrotask(fn);
  const transaction = () => {
    const tx = { oncomplete: null, onerror: null, error: null };
    const store = {
      get(key) {
        const r = { result: records.get(key), onsuccess: null, onerror: null, error: null };
        later(() => r.onsuccess?.()); return r;
      },
      getAll() {
        const r = { result: [...records.values()], onsuccess: null, onerror: null, error: null };
        later(() => { r.onsuccess?.(); tx.oncomplete?.(); }); return r;
      },
      put(v) { records.set(v.clientOperationId, v); later(() => tx.oncomplete?.()); return {}; },
      delete(key) { records.delete(key); later(() => tx.oncomplete?.()); return {}; },
      createIndex() {}
    };
    tx.objectStore = () => store;
    return tx;
  };
  const indexedDB = {
    open() {
      const r = {
        result: { objectStoreNames: { contains: () => true }, transaction },
        onsuccess: null, onerror: null, onupgradeneeded: null, error: null
      };
      later(() => { r.onupgradeneeded?.(); r.onsuccess?.(); });
      return r;
    }
  };
  const context = { window: { indexedDB }, navigator: { onLine: true } };
  vm.createContext(context);
  vm.runInContext(read('src/offline-queue.js'), context);
  const queue = context.window.MatgarOfflineQueue;
  const due = Date.now() + 30000;
  await queue.enqueue({ clientOperationId: 'op-due', total: 10 }, { nextAttemptAt: due });
  await queue.enqueue({ clientOperationId: 'op-now', total: 10 });
  assert.equal(records.get('op-due').nextAttemptAt, due);
  assert.deepEqual((await queue.pending()).map(i => i.clientOperationId), ['op-now']);
});
