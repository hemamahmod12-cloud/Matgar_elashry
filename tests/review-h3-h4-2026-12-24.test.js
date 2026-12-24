/* ح-3: مرتجع فاتورة على وردية مغلقة — المال المُرجع يختفي من
   حساب كل الورديات (مجاميع الوردية تُعكس فقط إن كانت مفتوحة).
   الإصلاح: قيد محاسبي returnAdjustments يُسجَّل داخل معاملة
   الاسترجاع نفسها كلما لم تُعكس مجاميع وردية (مغلقة/غائبة/بلا
   وردية)، ويظهر في التقرير الدوري وعلى ورديته الأصلية، مع تحذير
   لحظة الاسترجاع إن كانت وردية الفاتورة مغلقة.
   ح-4: مزامنة أوفلاين تُنسب فاتورة لوردية ليست ورديتها وتغيّر
   مالكها (resolveOfflineShiftId كان يستبدل المغلقة/الغائبة
   بالمفتوحة الحالية — يلغي سلوك م-1 صراحةً).
   الإصلاح: المعرّف الأصلي يبقى كما هو دائمًا؛ المغلقة ترفض
   برسالة واضحة وتُعلَّم فاشلة من أول مرة، والمدير وحده في
   مزامنته اليدوية الصريحة يضعها بلا وردية مع حفظ originalCashierId،
   وصاحبها الأصلي يرى فاتورته ويرجعها (قواعد + قراءة + استرجاع).
   اختبارات سلوكية على بيانات قديمة (وردية بمجاميع نصية، فاتورة
   بلا عميل) ككاشير حقيقي — بلا محاكي قواعد محليًا (لا Java هنا؛
   المحاكي CI فقط) وبلا Firestore حي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');

/* ---------- أدوات مشتركة ---------- */
function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}
const utils = loadUtils();

/* ---------- Firestore وهمي (نمط v59-legacy-types) ---------- */
function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    const next = { ...clone(previous) };
    Object.entries(clone(data) || {}).forEach(([key, value]) => {
      if (value && value.__del) delete next[key];
      else next[key] = value;
    });
    docs.set(ref.path, next);
  }
  function refFor(pathName) {
    const ref = {
      id: pathName.split('/').at(-1), path: pathName,
      async get() { return snapshot(ref); },
      async set(data, options) { applySet(ref, data, options); },
      async update(data) { applySet(ref, data, { merge: true }); },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName) {
    const query = {
      where() { return query; },
      orderBy() { return query; },
      limit() { return query; },
      limitToLast() { return query; },
      async get() { return { docs: [], size: 0, empty: true }; },
      onSnapshot() { return () => {}; }
    };
    return { ...query, doc(id) { return refFor(`${pathName}/${id}`); } };
  }
  const db = {
    collection(name) { return collectionFor(name); },
    batch() {
      const ops = [];
      return {
        set(ref, data, options) { ops.push(() => applySet(ref, data, options)); },
        update(ref, data) { ops.push(() => applySet(ref, data, { merge: true })); },
        delete(ref) { ops.push(() => docs.delete(ref.path)); },
        async commit() { ops.forEach(op => op()); }
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const tx = {
        async get(ref) { return snapshot(ref); },
        set(ref, data, options) { writes.push(() => applySet(ref, data, options)); },
        update(ref, data) { writes.push(() => applySet(ref, data, { merge: true })); },
        delete(ref) { writes.push(() => docs.delete(ref.path)); }
      };
      const result = await callback(tx);
      writes.forEach(write => write());
      return result;
    }
  };
  const firebase = {
    firestore: Object.assign(() => db, {
      FieldValue: { serverTimestamp: () => ({ __ts: true }), delete: () => ({ __del: true }) },
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid } })
  };
  return {
    firebase,
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); },
    all(collection) {
      const prefix = `stores/main/${collection}/`;
      return [...docs.entries()]
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map(([key, data]) => ({ id: key.slice(prefix.length), ...clone(data) }));
    }
  };
}

function loadRepository(fake) {
  const ctx = {
    console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.MatgarCollections;
}

/* بذرة قديمة: وردية مغلقة بمجاميع نصية («500.00») كما وُجدت
   تاريخيًا، وفاتورة نقدية 60 عليها بلا عميل (بلا customerId). */
function returnSeed(shiftOverrides = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift-closed' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/shifts/shift-closed': {
      shiftNo: 7, status: 'closed', openedAt: 1700000000000, closedAt: 1700003600000,
      openedById: 'cashier1', openingCash: 100, deleted: false,
      totalSales: '500.00', cashSales: '500', cardSales: 0, walletSales: 0,
      deliveryFees: 0, salesCount: 5, expectedCash: 600, closingCash: 600, cashDifference: 0,
      ...shiftOverrides
    },
    'stores/main/sales/sale-closed-1': {
      invoiceNo: 1001, cashierId: 'cashier1', shiftId: 'shift-closed',
      items: [{ productId: 'cake', qty: 2, price: 30 }],
      subtotal: 60, discount: 0, tax: 0, total: 60,
      paymentMethod: 'نقدي', received: 60, change: 0, returned: false,
      date: 1700001000000, createdAt: 1700001000000
    },
    'stores/main/returnRequests/ret-closed-1': {
      cashierId: 'cashier1', saleId: 'sale-closed-1',
      items: [{ productId: 'cake', qty: 2 }], status: 'pending'
    }
  };
}

/* ---------- ح-3: قيد المردود ---------- */

test('ح-3: استرجاع فاتورة على وردية مغلقة يسجّل قيد مردود ولا يمس مجاميعها المغلقة', async () => {
  const fake = makeFakeFirestore(returnSeed());
  const repo = loadRepository(fake);
  const result = await repo.processReturnRequest('ret-closed-1');
  assert.equal(result.status, 'completed');
  assert.equal(result.adjustmentRecorded, true, 'الاسترجاع على وردية مغلقة يجب أن يسجّل قيدًا');
  assert.equal(fake.get('sales', 'sale-closed-1').returned, true);
  // الوردية المغلقة مجمّدة: مجاميعها النصية القديمة كما هي حرفيًا.
  const shift = fake.get('shifts', 'shift-closed');
  assert.equal(shift.totalSales, '500.00');
  assert.equal(shift.cashSales, '500');
  assert.equal(shift.salesCount, 5);
  // القيد موجود بمبالغ الفاتورة وورديتها الأصلية — المال لا يختفي.
  const adj = fake.get('returnAdjustments', 'sale-closed-1_return');
  assert.ok(adj, 'قيد المردود غير موجود — المبلغ المُرجع اختفى من حساب كل الورديات');
  assert.equal(adj.saleId, 'sale-closed-1');
  assert.equal(adj.invoiceNo, 1001);
  assert.equal(adj.originalShiftId, 'shift-closed');
  assert.equal(adj.shiftNo, 7);
  assert.equal(adj.total, 60);
  assert.equal(adj.cash, 60);
  assert.equal(adj.card, 0);
  assert.equal(adj.wallet, 0);
  assert.equal(adj.cashierId, 'cashier1');
  assert.equal(adj.returnedBy, 'cashier1');
  assert.equal(adj.salesCountDelta, -1);
  // المخزون رجع رغم إغلاق الوردية.
  assert.equal(fake.get('products', 'cake').qty, 12);
});

test('ح-3: استرجاع فاتورة على وردية مفتوحة يعكس مجاميعها كالسابق وبلا قيد مكرر', async () => {
  const fake = makeFakeFirestore(returnSeed({ status: 'open' }));
  const repo = loadRepository(fake);
  const result = await repo.processReturnRequest('ret-closed-1');
  assert.equal(result.status, 'completed');
  assert.equal(result.adjustmentRecorded, false, 'الوردية المفتوحة تُعكس مجاميعها — لا قيد خارجي');
  const shift = fake.get('shifts', 'shift-closed');
  assert.equal(shift.totalSales, 440);
  assert.equal(shift.cashSales, 440);
  assert.equal(shift.salesCount, 4);
  assert.equal(fake.get('returnAdjustments', 'sale-closed-1_return'), undefined);
});

test('ح-3: وردية الفاتورة غائبة (محذوفة) — المردود يُسجَّل قيدًا بمعرّفها الأصلي', async () => {
  const seed = returnSeed();
  delete seed['stores/main/shifts/shift-closed'];
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  const result = await repo.processReturnRequest('ret-closed-1');
  assert.equal(result.status, 'completed');
  assert.equal(result.adjustmentRecorded, true);
  const adj = fake.get('returnAdjustments', 'sale-closed-1_return');
  assert.ok(adj);
  assert.equal(adj.originalShiftId, 'shift-closed');
  assert.equal(adj.shiftNo, null);
  assert.equal(adj.total, 60);
});

test('ح-3: التقرير الدوري يعرض قيد المردود على ورديته ولا يخصمه مرتين من الإيراد', () => {
  const now = Date.now();
  const start = now - 86400000;
  const report = utils.storePeriodReport({
    sales: [
      { id: 'sale-closed-1', invoiceNo: 1001, shiftId: 'shift-closed', total: 60, returned: true, date: now - 3600000, items: [] },
      { id: 'sale-live-1', invoiceNo: 1002, shiftId: 'shift-closed', total: 100, returned: false, date: now - 1800000, items: [] }
    ],
    expenses: [],
    shifts: [{ id: 'shift-closed', shiftNo: 7, status: 'closed', openedAt: now - 7200000, closedAt: now - 3600000, openedByName: 'كاشير', openingCash: 100, totalSales: 500, cashSales: 500 }],
    products: [], productCosts: {},
    returnAdjustments: [
      { id: 'sale-closed-1_return', saleId: 'sale-closed-1', invoiceNo: 1001, originalShiftId: 'shift-closed', total: 60, cash: 60, card: 0, wallet: 0, deliveryFee: 0, createdAt: now - 1800000 }
    ],
    startMs: start, endMs: now, previousStartMs: start - 86400000, previousEndMs: start
  });
  // الإيراد يستبعد المرتجعة مرة واحدة فقط (100 لا 40).
  assert.equal(report.totals.revenue, 100);
  assert.equal(report.totals.returnsCount, 1);
  assert.equal(report.totals.returnsTotal, 60);
  assert.ok(report.returnAdjustments, 'التقرير بلا قسم قيود المردود');
  assert.equal(report.returnAdjustments.count, 1);
  assert.equal(report.returnAdjustments.total, 60);
  assert.equal(report.returnAdjustments.cash, 60);
  const shift = report.shifts.find(s => s.id === 'shift-closed');
  assert.ok(shift);
  assert.equal(shift.returnAdjustmentsTotal, 60, 'قيد المردود لا يظهر على ورديته الأصلية في التقرير');
  assert.equal(shift.returnAdjustmentsCount, 1);
});

test('ح-3: تحذير لحظة الاسترجاع إن كانت وردية الفاتورة مغلقة (واجهة)', () => {
  const app = read('src/app.js');
  assert.match(app, /وردية الفاتورة مغلقة/, 'نافذة الاسترجاع بلا تحذير صريح عن الوردية المغلقة');
  assert.match(app, /قيد مردود|كقيد/, 'التحذير لا يذكر أن المبلغ سيُسجَّل قيدًا خارج الوردية');
});

test('ح-3: قواعد returnAdjustments — إنشاء مربوط بفاتورة مرتجعة ومبالغ مطابقة', () => {
  assert.match(rules, /match \/returnAdjustments\/\{adjustmentId\}/);
  assert.match(rules, /function validReturnAdjustment\(storeId, adjustmentId\)/);
  assert.match(rules, /sale\.get\('returned', false\) == true/);
  assert.match(rules, /originalShiftId/);
});

/* ---------- ح-4: لا إعادة إسناد للأوفلاين ---------- */

test('ح-4: وردية مغلقة أو غائبة لا تُستبدل بالمفتوحة الحالية — المعرّف الأصلي يبقى', () => {
  const shifts = [{ id: 'shift-now', status: 'open' }, { id: 'shift-old', status: 'closed' }];
  const resolve = utils.resolveOfflineShiftId;
  assert.equal(resolve('shift-old', shifts, 'shift-now'), 'shift-old',
    'مغلقة تُستبدل بالمفتوحة — فاتورة وردية قديمة تُنسب لوردية غيرها');
  assert.equal(resolve('shift-deleted', shifts, 'shift-now'), 'shift-deleted',
    'غائبة محليًا تُستبدل بالمفتوحة — نفس العيب بصيغة م-1');
  assert.equal(resolve(12345, shifts, 'shift-now'), '12345', 'معرّف رقمي قديم يبقى كما هو');
  assert.equal(resolve('shift-now', shifts, 'shift-now'), 'shift-now', 'المفتوحة نفسها تبقى');
  assert.equal(resolve(null, shifts, 'shift-now'), 'shift-now', 'بلا وردية أصلًا تُسند للحالية كما كان');
  assert.equal(resolve('', shifts, 'shift-now'), 'shift-now');
  assert.equal(resolve(undefined, shifts, null), null);
  assert.equal(resolve('shift-old', shifts, null), 'shift-old');
  assert.equal(resolve('shift-x', null, 'shift-now'), 'shift-x', 'بيانات ورديات فاسدة لا تعني إسنادًا لغيرها');
});

test('ح-4: «الوردية المحددة ليست مفتوحة» خطأ مزامنة دائم — يفشل من أول مرة بسبب واضح', () => {
  assert.equal(utils.isPermanentSyncError('الوردية المحددة ليست مفتوحة'), true,
    'بلا هذا تعيد المزامنة 5 مرات بلا داعٍ ثم تموت بالسبب نفسه');
});

/* مزامنة عبر الكاشير الحقيقي: الخادم الوهمي يرفض وردية مغلقة
   وينجح على المفتوحة، فقبل الإصلاح تنجح المزامنة على الوردية
   الخطأ، وبعده تفشل بسبب واضح وتبقى الفاتورة لصاحبها. */
const liveLine = { productId: 'p1', name: 'شاي', price: 10, qty: 1 };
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

function offlineRecord() {
  return {
    clientOperationId: 'op-offline-1', status: 'pending', attempts: 0, nextAttemptAt: 0,
    createdAt: Date.now(),
    payload: {
      cashierId: 'cashier-1', cashierName: 'كاشير', shiftId: 'shift-old',
      items: [{ ...liveLine }], total: 10, discount: 0, tax: 0,
      paymentMethod: 'نقدي', cashReceived: 10, received: 10, walletBalance: 0,
      deliveryFee: 0
    }
  };
}

function setupSync({ currentUser, collections, openShift, shifts }) {
  const queue = createQueue([offlineRecord()]);
  const harness = createCashier({
    extract: ['confirmSale', 'confirmSaleViaCollections', 'syncOfflineSales', 'scheduleOfflineRetry'],
    queue,
    online: true,
    openShift,
    currentUser: currentUser || { id: 'cashier-1', name: 'كاشير', role: 'cashier' },
    collections,
    matgarSales,
    createClientOperationId: () => 'op-generated',
    state: {
      products: [{ id: 'p1', qty: 100 }], deletedProducts: [], sales: [], moves: [],
      shifts: shifts || [
        { id: 'shift-old', status: 'closed' },
        { id: 'shift-now', status: 'open' }
      ],
      settings: { taxRate: 0 }
    }
  });
  return { harness, queue };
}

test('ح-4: مزامنة فاتورة ورديتها مغلقة لا تُنسب للوردية المفتوحة الحالية', async () => {
  const seen = [];
  const { harness, queue } = setupSync({
    openShift: { id: 'shift-now', status: 'open' },
    collections: {
      createSaleRequest: async (payload, id) => { seen.push({ ...payload }); return id; },
      processSaleRequest: async (id) => {
        const payload = seen[seen.length - 1];
        // مرآة الخادم: وردية مغلقة تُرفض، والمفتوحة تنجح.
        if (payload.shiftId === 'shift-old') throw new Error('الوردية المحددة ليست مفتوحة');
        return { saleId: id, invoiceNo: 1001 };
      }
    }
  });
  await harness.api.syncOfflineSales(false);
  assert.equal(seen.length, 1, 'المزامنة لم تحاول أصلًا');
  assert.equal(seen[0].shiftId, 'shift-old',
    `الفاتورة أُسندت لـ ${seen[0].shiftId} بدل ورديتها الأصلية shift-old`);
  assert.equal(seen[0].cashierId, 'cashier-1', 'مالك الفاتورة لم يتغير');
  const record = queue.store.get('op-offline-1');
  assert.equal(record.status, 'failed', 'فاتورة الوردية المغلقة يجب أن تفشل بسبب واضح لا أن تُعاد 5 مرات');
  assert.equal(record.lastError, 'الوردية المحددة ليست مفتوحة');
  assert.equal(record.attempts, 1, 'خطأ دائم يفشل من أول محاولة');
});

test('ح-4: مزامنة مدير يدوية لفاتورة غيره وورديتها مغلقة — بلا وردية لا وردية المدير', async () => {
  const seen = [];
  const { harness, queue } = setupSync({
    currentUser: { id: 'admin-1', name: 'مدير', role: 'admin' },
    openShift: { id: 'shift-admin', status: 'open' },
    shifts: [
      { id: 'shift-old', status: 'closed' },
      { id: 'shift-admin', status: 'open' }
    ],
    collections: {
      createSaleRequest: async (payload, id) => { seen.push({ ...payload }); return id; },
      processSaleRequest: async (id) => ({ saleId: id, invoiceNo: 1001 })
    }
  });
  await harness.api.syncOfflineSales(true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].shiftId, null,
    `مزامنة المدير أسندت فاتورة غيره لورديته هو (${seen[0].shiftId}) بدل بلا وردية`);
  assert.equal(seen[0].originalCashierId, 'cashier-1', 'النسبة الأصلية محفوظة');
  assert.equal(queue.store.size, 0, 'فاتورة المدير اليدوية اكتملت بلا وردية');
});

test('ح-4: قواعد القراءة والاسترجاع ترى originalCashierId — بلا permission-denied لصاحبها', () => {
  assert.match(rules, /resource\.data\.get\('originalCashierId', ''\) == request\.auth\.uid/,
    'قواعد قراءة المبيعات بلا فرع originalCashierId');
  assert.match(rules, /sale\.get\('originalCashierId', ''\) == request\.auth\.uid/,
    'قيد التدقيق/الاسترجاع بلا فرع originalCashierId');
  const repo = read('src/collections-repository.js');
  assert.match(repo, /String\(sale\.originalCashierId \|\| ''\) !== uid/,
    'معاملة الاسترجاع في المستودع ترفض صاحبها الأصلي كـ«مستخدم آخر»');
});

test('ح-4: مركز المزامنة يشرح سبب فشل وردية مغلقة بلغة واضحة', () => {
  const cashier = read('src/cashier.js');
  assert.match(cashier, /وردية الفاتورة مغلقة — لن تُنسب لوردية أخرى/,
    'الفاتورة الفاشلة تظهر برسالة الخادم الخام بلا شرح');
});
