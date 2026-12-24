/* فحص v82 — بنود 11/12/3/4/15 (2026-12-24):
   11) النسخة الكاملة لا تحمل returnAdjustments: تُفقد عند
       الاستعادة أو تبقى يتيمة مزدوجة.
   12) مدير بدور غير مطبّع (مدير/manager/ADMIN) يفقد صلاحيته
       بعد لقطة اشتراك تكتب الدور الخام فوق المطبّع.
   3) ورديتان مفتوحتان لنفس الكاشير: الأقدم يتيمة خلف الأحدث،
      وفتح جديد ممكن إن ضاع المؤشر.
   4) فاتورة أوفلاين failed نهائيًا تمنع إغلاق الوردية للأبد
      بلا حذف/إلغاء — مسار آمن: مدير + سبب + تدقيق قبل الحذف.
   15) أوفلاين عالق attempts>=5 بحالة pending لا يُزامن ولا
       يُحيى (زر الإحياء للفاشل فقط).
   اختبارات سلوكية ببيانات قديمة وكاشير حقيقي؛ Firestore وهمي
   واعٍ بالاستعلامات + IndexedDB وهمي. محلي فقط، لا حي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const rules = read('firestore.rules');

/* ---------- Firestore وهمي واعٍ بالاستعلامات ---------- */
function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  const fieldOf = (data, field) => String(field).split('.')
    .reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), data);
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
      async update(data) {
        if (!docs.has(pathName)) throw new Error('missing-doc');
        applySet(ref, data, { merge: true });
      },
      async delete() { docs.delete(pathName); },
      onSnapshot(onNext) { onNext(snapshot(ref)); return () => {}; },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName, state = {}) {
    const wheres = state.wheres || [];
    const order = state.order || null;
    const limitN = state.limitN ?? null;
    const limitLastN = state.limitLastN ?? null;
    function runQuery() {
      const prefix = `${pathName}/`;
      let found = [...docs.entries()]
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }));
      for (const [field, op, value] of wheres) {
        found = found.filter(item => {
          const actual = fieldOf(item.data, field);
          if (actual === undefined) return false; // غائب لا يطابق أي where
          if (op === '==') return actual === value;
          if (op === 'in') return Array.isArray(value) && value.includes(actual);
          if (op === '>=') return actual >= value;
          if (op === '<') return actual < value;
          if (op === '!=') return actual !== value;
          return false;
        });
      }
      if (order) {
        const [field, dir] = order;
        found = found.filter(item => fieldOf(item.data, field) !== undefined);
        found.sort((a, b) => {
          const av = fieldOf(a.data, field);
          const bv = fieldOf(b.data, field);
          const cmp = av < bv ? -1 : av > bv ? 1 : 0;
          return dir === 'desc' ? -cmp : cmp;
        });
      }
      if (limitLastN !== null) found = found.slice(-limitLastN);
      if (limitN !== null) found = found.slice(0, limitN);
      return found.map(item => {
        const ref = refFor(`${prefix}${item.id}`);
        return { id: item.id, ref, exists: true, data: () => clone(item.data) };
      });
    }
    const query = {
      where(field, op, value) {
        return collectionFor(pathName, { ...state, wheres: [...wheres, [field, op, value]] });
      },
      orderBy(field, dir) {
        return collectionFor(pathName, { ...state, order: [field, dir || 'asc'] });
      },
      limit(n) { return collectionFor(pathName, { ...state, limitN: n }); },
      limitToLast(n) { return collectionFor(pathName, { ...state, limitLastN: n }); },
      count() {
        return { async get() { return { data: () => ({ count: runQuery().length }) }; } };
      },
      async get() {
        const found = runQuery();
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot(onNext) {
        const found = runQuery();
        onNext({ docs: found, size: found.length, empty: found.length === 0 });
        return () => {};
      }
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
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid } })
  };
  return {
    firebase,
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); },
    ids(collection) {
      const prefix = `stores/main/${collection}/`;
      return [...docs.keys()].filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)).sort();
    }
  };
}

function loadAll(fake) {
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
  return { repo: ctx.MatgarCollections, utils: ctx.MatgarUtils };
}

const NOW = Date.now();
function baseSeed(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير أول', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift-new' },
    'stores/main/users/cashier2': { name: 'كاشير ثانٍ', username: 'cashier2', role: 'كاشير', active: '1' },
    'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'مدير', active: '1' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م', tables: [] },
    'stores/main/products/tea': { name: 'شاي', qty: 50, sellPrice: 10, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 2000 },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 9 },
    'stores/main/shifts/shift-old': {
      shiftNo: 7, status: 'open', openedAt: NOW - 86400000, openedById: 'cashier1',
      openedByName: 'كاشير أول', openingCash: 50, deleted: false,
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    },
    'stores/main/shifts/shift-new': {
      shiftNo: 8, status: 'open', openedAt: NOW - 3600000, openedById: 'cashier1',
      openedByName: 'كاشير أول', openingCash: 100, deleted: false,
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    },
    ...extra
  };
}

/* ---------- 11) returnAdjustments في النسخة والاستعادة ---------- */

function extractFunction(src, startMarker, endMarker) {
  const start = src.indexOf(startMarker);
  assert.ok(start >= 0, `الدالة غير موجودة: ${startMarker}`);
  const end = src.indexOf(endMarker, start);
  assert.ok(end > start, `نهاية الدالة غير موجودة: ${endMarker}`);
  return src.slice(start, end);
}

test('11: حمولة النسخة الكاملة تحمل قيود المردود وعلامة اكتمالها', () => {
  const fn = extractFunction(appSrc, 'function buildBackupPayload', '// نسخة كاملة فعلًا');
  const adjustment = { id: 'sale-1_return', saleId: 'sale-1', total: 60 };
  const ctx = {
    console,
    COLLECTIONS_BACKEND_ENABLED: true,
    historyWindowStartMs: NOW - 90 * 86400000,
    storageMode: 'firebase',
    currentUser: { id: 'admin1', username: 'manager1', role: 'admin' },
    MatgarUtils: { isActiveFlag: v => v !== false },
    backupUser: user => user,
    state: {
      products: [], deletedProducts: [], sales: [], moves: [], categories: [],
      settings: {}, users: [], suppliers: [], parked: [], expenses: [], shifts: [],
      productCosts: [], purchaseOrders: [], stockCounts: [],
      returnAdjustments: [adjustment]
    }
  };
  vm.createContext(ctx);
  vm.runInContext(`${fn}\nthis.buildBackupPayload = buildBackupPayload;`, ctx);

  const full = ctx.buildBackupPayload({
    sales: [], moves: [], expenses: [], shifts: [], parkedOrders: [],
    customers: [], productCosts: [], purchaseOrders: [], stockCounts: [],
    returnAdjustments: [adjustment]
  });
  assert.equal(full.complete, true);
  assert.deepEqual(full.returnAdjustments, [adjustment],
    'النسخة الكاملة أسقطت قيود المردود رغم جلبها في التاريخ الكامل');
  assert.equal(full.returnAdjustmentsComplete, true);

  const partial = ctx.buildBackupPayload();
  assert.equal(partial.partial, true);
  assert.deepEqual(partial.returnAdjustments, [adjustment],
    'النسخة الجزئية لا تحمل حتى قيود النافذة المحلية');
  assert.equal(partial.returnAdjustmentsComplete, false,
    'جزئية بلا علامة اكتمال قيود — استعادتها قد تحذف الأقدم');
});

function backupSale(id, invoiceNo) {
  return {
    id, invoiceNo, cashierId: 'cashier1', items: [{ productId: 'tea', qty: 1, price: 10 }],
    subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
    returned: true, date: NOW - 1000, createdAt: NOW - 1000
  };
}
function backupBase(extra = {}) {
  return {
    schemaVersion: 2, complete: true,
    products: [{ id: 'tea', name: 'شاي', qty: 5, sellPrice: 10, deleted: false, active: true }],
    sales: [backupSale('sale-1', 1001)],
    moves: [], categories: [], suppliers: [], parked: [], expenses: [], shifts: [],
    shiftsComplete: true, parkedComplete: true, settings: {},
    ...extra
  };
}

test('11: استعادة كاملة تستبدل قيود المردود — لا فقد ولا يتيم مزدوج', async () => {
  const fake = makeFakeFirestore(baseSeed({
    // يتيم من نسخة سابقة بلا قيود + مكرر بمعرّف غريب لنفس الفاتورة.
    'stores/main/returnAdjustments/sale-gone_return': {
      saleId: 'sale-gone', invoiceNo: 900, originalShiftId: 'shift-old', shiftNo: 7,
      total: 25, cash: 25, card: 0, wallet: 0, deliveryFee: 0, salesCountDelta: -1,
      cashierId: 'cashier1', returnedBy: 'cashier1', status: 'recorded', createdAt: NOW - 5000
    },
    'stores/main/returnAdjustments/weird-duplicate': {
      saleId: 'sale-1', invoiceNo: 1001, originalShiftId: '', shiftNo: null,
      total: 999, cash: 999, card: 0, wallet: 0, deliveryFee: 0, salesCountDelta: -1,
      cashierId: 'cashier1', returnedBy: 'cashier1', status: 'recorded', createdAt: NOW - 4000
    }
  }), 'admin1');
  const { repo } = loadAll(fake);
  const result = await repo.restoreBackup(backupBase({
    returnAdjustmentsComplete: true,
    returnAdjustments: [
      { // قيد قديم: مبالغ نصية وبلا status/delta وحقل date زائد
        id: 'sale-1_return', saleId: 'sale-1', invoiceNo: '1001',
        originalShiftId: 'shift-old', shiftNo: '7',
        total: '10', cash: '10', card: '0', wallet: '0', deliveryFee: '0',
        cashierId: 'cashier1', returnedBy: 'cashier1',
        createdAt: NOW - 3000, date: NOW - 3000
      },
      { // مكرر نفس الفاتورة بمعرّف آخر داخل النسخة نفسها
        id: 'another-id', saleId: 'sale-1', invoiceNo: 1001,
        originalShiftId: 'shift-old', shiftNo: 7,
        total: 10, cash: 10, card: 0, wallet: 0, deliveryFee: 0,
        salesCountDelta: -1, cashierId: 'cashier1', returnedBy: 'cashier1',
        status: 'recorded', createdAt: NOW - 2000
      }
    ]
  }), { id: 'admin1', role: 'admin' });

  assert.deepEqual(fake.ids('returnAdjustments'), ['sale-1_return'],
    'اليتيم/المكرر بقي بعد استعادة كاملة بقيودها');
  const saved = fake.get('returnAdjustments', 'sale-1_return');
  assert.equal(saved.total, 10);
  assert.equal(saved.cash, 10);
  assert.equal(saved.invoiceNo, 1001);
  assert.equal(saved.shiftNo, 7);
  assert.equal(saved.status, 'recorded');
  assert.equal(saved.salesCountDelta, -1);
  assert.equal(saved.date, undefined, 'حقل date المحلي تسرّب لمستند القيد');
  assert.equal(result.counts.returnAdjustments, 1);
});

test('11: نسخة قديمة بلا حقل القيود أو جزئية لا تمس القيود الحالية حذفًا', async () => {
  const seed = () => baseSeed({
    'stores/main/returnAdjustments/sale-keep_return': {
      saleId: 'sale-keep', invoiceNo: 901, originalShiftId: '', shiftNo: null,
      total: 30, cash: 30, card: 0, wallet: 0, deliveryFee: 0, salesCountDelta: -1,
      cashierId: 'cashier1', returnedBy: 'cashier1', status: 'recorded', createdAt: NOW - 5000
    }
  });

  const oldFake = makeFakeFirestore(seed(), 'admin1');
  await loadAll(oldFake).repo.restoreBackup(backupBase(), { id: 'admin1', role: 'admin' });
  assert.deepEqual(oldFake.ids('returnAdjustments'), ['sale-keep_return'],
    'غياب الحقل في نسخة قديمة مسح القيود الحالية');

  const partialFake = makeFakeFirestore(seed(), 'admin1');
  await loadAll(partialFake).repo.restoreBackup(backupBase({
    complete: false, partial: true, returnAdjustmentsComplete: false,
    returnAdjustments: [{
      id: 'sale-1_return', saleId: 'sale-1', invoiceNo: 1001, originalShiftId: '',
      shiftNo: null, total: 10, cash: 10, card: 0, wallet: 0, deliveryFee: 0,
      salesCountDelta: -1, cashierId: 'cashier1', returnedBy: 'cashier1',
      status: 'recorded', createdAt: NOW - 3000
    }]
  }), { id: 'admin1', role: 'admin' });
  assert.deepEqual(partialFake.ids('returnAdjustments'),
    ['sale-1_return', 'sale-keep_return'],
    'الجزئية حذفت قيدًا أقدم من نافذتها بدل الدمج');
});

test('11: قواعد القيود تسمح بإنشاء المدير للاستعادة وتمنع الكاشير المنفرد', () => {
  const start = rules.indexOf('match /returnAdjustments');
  const block = rules.slice(start, rules.indexOf('\n      }', start));
  assert.match(block, /allow create:[\s\S]*isAdmin\(storeId\)[\s\S]*validReturnAdjustmentRestore/,
    'استعادة مدير لقيد غير موجود تُرفض بقيد معاملة الاسترجاع (14)');
  assert.match(block, /validReturnAdjustment\(storeId, adjustmentId\)/,
    'مسار معاملة الاسترجاع للكاشير اختفى');
});

/* ---------- 12) دور غير مطبّع بعد لقطة الاشتراك ---------- */

test('12: subscribeUser يسلّم الدور مطبّعًا لكل الصيغ القديمة', async () => {
  for (const [raw, expected] of [
    ['مدير', 'admin'], ['manager', 'admin'], ['ADMIN', 'admin'],
    [' Administrator ', 'admin'], ['كاشير', 'cashier'], ['Cashier', 'cashier']
  ]) {
    const fake = makeFakeFirestore({
      'stores/main/users/u1': { name: 'مستخدم', username: 'u1', role: raw, active: '1' }
    }, 'u1');
    const { repo } = loadAll(fake);
    let record = null;
    repo.subscribeUser('u1', item => { record = item; }, () => {});
    assert.equal(record.role, expected, `دور خام ${raw} وصل الواجهة كما هو`);
    assert.equal(record.active, true, 'active نصي قديم وصل خامًا');
  }
});

test('12: لقطة الاشتراك في الواجهة لا تكتب الدور الخام فوق currentUser', () => {
  const start = appSrc.indexOf('MatgarCollections.subscribeUser');
  const block = appSrc.slice(start, start + 900);
  assert.match(block, /withNormalizedRole\(record\)/,
    'Object.assign بالسجل الخام يعيد مديرًا بدور مدير/manager/ADMIN بلا صلاحية');
  assert.doesNotMatch(block, /Object\.assign\(currentUser, record\)/);
});

/* ---------- 3) ورديتان مفتوحتان لنفس الكاشير ---------- */

test('3: الوردية الحالية هي الأقدم المفتوحة لا الأحدث', () => {
  const { utils } = loadAll(makeFakeFirestore(baseSeed()));
  assert.equal(typeof utils.ownOpenShifts, 'function', 'لا قائمة وردياتي المفتوحة مرتبة');
  const shifts = [
    { id: 'new', shiftNo: 8, status: 'open', openedAt: NOW - 1000, openedById: 'cashier1' },
    { id: 'old', shiftNo: 7, status: 'open', openedAt: NOW - 86400000, openedById: ' cashier1 ' },
    { id: 'undated', shiftNo: 6, status: 'open', openedById: 'cashier1' },
    { id: 'orphan', shiftNo: 5, status: 'open', openedAt: NOW - 2 * 86400000 },
    { id: 'colleague', shiftNo: 9, status: 'open', openedAt: NOW - 3 * 86400000, openedById: 'cashier2' },
    { id: 'deleted', shiftNo: 4, status: 'open', openedAt: NOW - 4 * 86400000, openedById: 'cashier1', deleted: 'true' },
    { id: 'closed', shiftNo: 3, status: 'closed', openedAt: NOW - 5 * 86400000, openedById: 'cashier1' }
  ];
  assert.deepEqual(
    utils.ownOpenShifts(shifts, 'cashier1').map(s => s.id),
    ['undated', 'orphan', 'old', 'new'],
    'الأقدم/بلا تاريخ/اليتيمة لا تتقدم، أو وردية زميل/محذوفة دخلت');

  const fn = extractFunction(appSrc, 'function currentOpenShift', '// قسم «ورديات مفتوحة');
  const ctx = {
    console, MatgarUtils: utils,
    currentUser: { id: 'cashier1', role: 'cashier' },
    state: { shifts: [shifts[0], shifts[1]] }
  };
  vm.createContext(ctx);
  vm.runInContext(`${fn}\nthis.currentOpenShift = currentOpenShift;`, ctx);
  assert.equal(ctx.currentOpenShift().id, 'old',
    'الواجهة تعرض الأحدث والأقدم يتيمة لا تُغلق');
});

test('3: فتح وردية ثالثة ممنوع ولو ضاع المؤشر، والمؤشر يُشفى للأقدم', async () => {
  const seed = baseSeed();
  seed['stores/main/users/cashier1'].activeShiftId = null; // مؤشر ضائع
  const fake = makeFakeFirestore(seed, 'cashier1');
  const { repo } = loadAll(fake);
  await assert.rejects(
    repo.openShift({ id: 'shift-third', openedAt: NOW, openedByName: 'كاشير أول', openingCash: 0 }),
    /ورديات مفتوحة/,
    'فُتحت وردية ثالثة فوق ورديتين مفتوحتين');
  assert.equal(fake.get('shifts', 'shift-third'), undefined);
  assert.equal(fake.get('users', 'cashier1').activeShiftId, 'shift-old',
    'المؤشر لم يُشفَ للأقدم المفتوحة');
  assert.equal(fake.get('invoiceCounters', 'shift').nextShiftNo, 9,
    'عدّاد الورديات تقدم رغم رفض الفتح');
});

test('3: إغلاق الأحدث يعيد المؤشر للأقدم فلا تبقى يتيمة', async () => {
  const fake = makeFakeFirestore(baseSeed(), 'cashier1');
  const { repo } = loadAll(fake);
  const closed = await repo.closeShift('shift-new', {
    closedAt: NOW, closingCash: 100, expectedCash: 100
  });
  assert.equal(fake.get('shifts', 'shift-new').status, 'closed');
  assert.equal(fake.get('users', 'cashier1').activeShiftId, 'shift-old',
    'المؤشر أُخلي والأقدم مفتوحة يتيمة');
  assert.equal(closed.nextOpenShiftId, 'shift-old');

  await repo.closeShift('shift-old', {
    closedAt: NOW, closingCash: 50, expectedCash: 50
  });
  assert.equal(fake.get('users', 'cashier1').activeShiftId, null,
    'لا وردية متبقية والمؤشر لم يُخلَ');
});

test('3: مدير يغلق أحدث وردية كاشير يعيد مؤشر الكاشير لأقدمه', async () => {
  const fake = makeFakeFirestore(baseSeed(), 'admin1');
  const { repo } = loadAll(fake);
  const closed = await repo.closeShift('shift-new', {
    closedAt: NOW, closingCash: 100, expectedCash: 100
  });
  assert.equal(fake.get('users', 'cashier1').activeShiftId, 'shift-old');
  assert.equal(closed.nextOpenShiftId, 'shift-old');
});

/* ---------- 4 + 15) طابور الأوفلاين ---------- */

function queueContext() {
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
  const ctx = { window: { indexedDB }, navigator: { onLine: true }, console, setTimeout, clearTimeout };
  vm.createContext(ctx);
  vm.runInContext(read('src/offline-queue.js'), ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  return { queue: ctx.window.MatgarOfflineQueue, utils: ctx.window.MatgarUtils, records };
}
const queueRec = (id, extra = {}) => ({
  clientOperationId: id, type: 'SALE', createdAt: NOW - 60000,
  payload: {
    cashierId: 'cashier1', cashierName: 'كاشير أول', shiftId: 'shift-old',
    total: 40, items: [{ productId: 'tea', qty: 4 }]
  },
  ...extra
});

test('15: pending بمحاولات مستنفدة تظهر فاشلة وتُحيى بزر الإحياء', async () => {
  const { queue, records, utils } = queueContext();
  records.set('stuck5', queueRec('stuck5', { status: 'pending', attempts: 5, nextAttemptAt: 0 }));
  records.set('stuck7', queueRec('stuck7', { status: ' Pending ', attempts: '7', nextAttemptAt: 0 }));
  records.set('legacy', queueRec('legacy', { attempts: 6, nextAttemptAt: 0 })); // بلا حالة
  records.set('ok', queueRec('ok', { status: 'pending', attempts: 4, nextAttemptAt: 0 }));

  const byId = Object.fromEntries((await queue.list()).map(i => [i.clientOperationId, i]));
  for (const id of ['stuck5', 'stuck7', 'legacy']) {
    assert.equal(byId[id].status, 'failed', `${id} عالقة pending لا تُزامن ولا تُحيى`);
    assert.ok(byId[id].lastError, `${id} بلا سبب ظاهر`);
  }
  assert.equal(byId.ok.status, 'pending');
  assert.equal(await queue.failedCount(), 3);
  assert.equal(await queue.count(), 1, 'العالقة تُحسب منتظرة في الشريط');
  assert.deepEqual((await queue.pending()).map(i => i.clientOperationId), ['ok']);

  // مسار الإحياء اليدوي القائم (failed فقط + تصفير attempts) يعمل عليها الآن.
  await queue.update('stuck5', { status: 'pending', attempts: 0, lastError: null, nextAttemptAt: 0 });
  assert.deepEqual((await queue.pending()).map(i => i.clientOperationId).sort(),
    ['ok', 'stuck5'], 'الإحياء لم يعيد العالقة للمزامنة');

  // حجز المخزون لا يبقى للأبد على مستنفدة.
  const reserved = utils.queuedReservedQuantities([
    queueRec('a', { status: 'pending', attempts: 5 }),
    queueRec('b', { status: 'pending', attempts: 1 })
  ]);
  assert.equal(reserved.get('tea'), 4, 'مستنفدة ما زالت تحجز مخزونًا');
});

test('15: syncing راكدة بمحاولات مستنفدة تصبح فاشلة لا pending عالقة', async () => {
  const { queue, records } = queueContext();
  records.set('crashed', queueRec('crashed', {
    status: 'syncing', attempts: 5, updatedAt: NOW - 3600000, nextAttemptAt: 0
  }));
  records.set('interrupted', queueRec('interrupted', {
    status: 'syncing', attempts: 2, updatedAt: NOW - 3600000, nextAttemptAt: 0
  }));
  records.set('fresh', queueRec('fresh', {
    status: 'syncing', attempts: 5, updatedAt: NOW, nextAttemptAt: 0
  }));
  await queue.recoverStaleSyncing();
  const byId = Object.fromEntries((await queue.list()).map(i => [i.clientOperationId, i]));
  assert.equal(byId.crashed.status, 'failed',
    'انهيار أثناء المحاولة الخامسة تركها pending عالقة');
  assert.equal(byId.interrupted.status, 'pending');
  assert.equal(byId.fresh.status, 'syncing', 'مزامنة جارية فعلًا قُلبت فاشلة');
  assert.deepEqual((await queue.pending()).map(i => i.clientOperationId), ['interrupted']);
});

test('4: حارس إغلاق الوردية يميّز الفاشل النهائي من المنتظر', () => {
  const { utils } = queueContext();
  const result = utils.queuedInvoicesForShift([
    queueRec('f1', { status: 'failed', attempts: 5 }),
    queueRec('f2', { status: 'pending', attempts: 9 }),
    queueRec('p1', { status: 'pending', attempts: 1 }),
    queueRec('done1', { status: 'done', attempts: 1 }),
    { ...queueRec('other', { status: 'failed' }),
      payload: { shiftId: 'shift-new', total: 99 } }
  ], 'shift-old');
  assert.equal(result.count, 3);
  assert.equal(result.failedCount, 2, 'الفاشل النهائي غير مميز في رسالة المنع');
  assert.equal(result.pendingCount, 1);
  assert.equal(result.failedTotal, 80);
});

test('4: إلغاء الفاشل للمدير فقط وبسبب وتدقيق ناجح قبل الحذف', async () => {
  const fn = extractFunction(cashierSrc,
    'async function cancelFailedOfflineSale', 'async function openOfflineSalesViewer');
  const { queue, records, utils } = queueContext();
  records.set('failed1', queueRec('failed1', {
    status: 'failed', attempts: 5, lastError: 'الوردية المحددة ليست مفتوحة'
  }));
  const events = [];
  const ctx = {
    console,
    MatgarUtils: utils,
    window: { MatgarOfflineQueue: queue },
    navigator: { onLine: true },
    currentUser: { id: 'cashier1', name: 'كاشير أول', role: 'cashier' },
    state: { sales: [] },
    money: v => `${v} ج.م`,
    toast: msg => events.push(`toast:${msg}`),
    promptInApp: async () => 'فاتورة مكررة ورقيًا',
    confirmInApp: async () => true,
    logAudit: async (action, target, details) => {
      events.push(`audit:${action}:${details.reason}:${details.total}`);
      return true;
    },
    dispatchOfflineQueueChanged: () => events.push('changed')
  };
  // remove الحقيقي مع تسجيل ترتيبه بالنسبة للتدقيق.
  const realRemove = queue.remove.bind(queue);
  ctx.window.MatgarOfflineQueue = {
    ...queue,
    remove: async id => { events.push(`remove:${id}`); return realRemove(id); }
  };
  vm.createContext(ctx);
  vm.runInContext(`${fn}\nthis.cancelFailedOfflineSale = cancelFailedOfflineSale;`, ctx);

  // كاشير حقيقي صاحب الفاتورة: لا إلغاء ولا تدقيق ولا حذف.
  assert.equal(await ctx.cancelFailedOfflineSale('failed1'), false);
  assert.equal(records.has('failed1'), true, 'الكاشير حذف فاتورته الفاشلة بنفسه');
  assert.ok(!events.some(e => e.startsWith('audit:')), 'تدقيق كُتب رغم رفض الصلاحية');

  // مدير بدور قديم غير مطبّع + بلا سبب: لا حذف.
  ctx.currentUser = { id: 'admin1', name: 'مدير', role: 'مدير' };
  ctx.promptInApp = async () => '   ';
  vm.runInContext('this.cancelFailedOfflineSale = cancelFailedOfflineSale;', ctx);
  assert.equal(await ctx.cancelFailedOfflineSale('failed1'), false);
  assert.equal(records.has('failed1'), true, 'حُذفت بلا سبب');

  // تدقيق فاشل: لا حذف (لا إلغاء صامت بلا أثر).
  ctx.promptInApp = async () => 'مكررة';
  ctx.logAudit = async () => false;
  vm.runInContext('this.cancelFailedOfflineSale = cancelFailedOfflineSale;', ctx);
  assert.equal(await ctx.cancelFailedOfflineSale('failed1'), false);
  assert.equal(records.has('failed1'), true, 'حُذفت رغم فشل التدقيق');

  // مدير + سبب + تدقيق ناجح: التدقيق قبل الحذف، والوردية تتحرر.
  events.length = 0;
  ctx.logAudit = async (action, target, details) => {
    events.push(`audit:${action}:${details.reason}:${details.total}:${details.shiftId}`);
    return true;
  };
  vm.runInContext('this.cancelFailedOfflineSale = cancelFailedOfflineSale;', ctx);
  assert.equal(await ctx.cancelFailedOfflineSale('failed1'), true);
  assert.equal(records.has('failed1'), false);
  assert.ok(events.findIndex(e => e.startsWith('audit:'))
    < events.findIndex(e => e.startsWith('remove:')),
    'الحذف سبق التدقيق');
  assert.match(events.find(e => e.startsWith('audit:')), /مكررة:40:shift-old/);
  assert.equal(utils.queuedInvoicesForShift(await queue.list(), 'shift-old').count, 0,
    'الوردية ما زالت ممنوعة من الإغلاق بعد الإلغاء المدقق');
});

test('4: زر الإلغاء في مركز المزامنة للمدير على الفاشل فقط', () => {
  const start = cashierSrc.indexOf('async function openOfflineSalesViewer');
  const block = cashierSrc.slice(start, start + 3500);
  assert.match(block, /data-cancel-failed/, 'لا زر إلغاء في مركز المزامنة');
  assert.match(block, /isAdminRole\(currentUser\?\.role\)[\s\S]{0,200}data-cancel-failed/,
    'زر الإلغاء ظاهر لغير المدير');
  assert.match(block, /cancelFailedOfflineSale/);
  const blockStart = appSrc.indexOf('async function queuedShiftCloseBlock');
  const guard = appSrc.slice(blockStart, blockStart + 1600);
  assert.match(guard, /failedCount/, 'رسالة منع الإغلاق لا تذكر مسار الفاشل النهائي');
  assert.match(guard, /مركز المزامنة/);
});
