/* ح-2 (دفعة A): الكاشير لا يرى طلبات الزملاء القديمة — فاتورة صالة بلا returned/kitchenStatus تظهر الطاولة متاحة، وتوصيل بلا deliveryStatus مختفٍ. القواعد operationalSale تعتبرهما مفتوحين، لكن الاستعلامات تشترط الحقول الغائبة نفسها (where لا يطابق الغائب في Firestore). اختبار سلوكي بكاشير حقيقي وبيانات قديمة ناقصة/بلا تاريخ؛ المحاكي الوهمي يحترم غياب الحقل. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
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
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName, state = {}) {
    // استعلامات Firestore غير قابلة للتعديل: كل where/orderBy
    // يرجع استعلامًا جديدًا — مشاركة الحالة كانت تخفي مبيعات
    // الكاشير في الوهمي فقط لا في الحقيقي.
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
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); }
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
    'stores/main/users/cashier1': { name: 'كاشير أول', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift-own' },
    'stores/main/users/cashier2': { name: 'كاشير ثانٍ', username: 'cashier2', role: 'cashier', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م', tables: ['طاولة 1', 'طاولة 2'] },
    'stores/main/products/tea': { name: 'شاي', qty: 50, sellPrice: 10, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 2000 },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 9 },
    'stores/main/shifts/shift-own': {
      shiftNo: 8, status: 'open', openedAt: NOW - 3600000, openedById: 'cashier1',
      openingCash: 100, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0,
      walletSales: 0, salesCount: 0
    },
    ...extra
  };
}
function legacySale(overrides = {}) {
  return {
    invoiceNo: 1400, cashierId: 'cashier2', cashierName: 'كاشير ثانٍ',
    items: [{ productId: 'tea', nameSnapshot: 'شاي', qty: 1, unitPrice: 10, lineDiscount: 0 }],
    subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
    received: 10, change: 0, date: NOW - 600000, createdAt: NOW - 600000,
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 1', note: '' },
    ...overrides
  };
}
function seedLegacy() {
  const dineIn = legacySale();
  delete dineIn.date; delete dineIn.createdAt; // بلا تاريخ أيضًا
  return baseSeed({
    // صالة زميل قديمة: بلا returned وبلا kitchenStatus وبلا تاريخ.
    'stores/main/sales/legacy-table': dineIn,
    // توصيل زميل قديم: بلا deliveryStatus وبلا returned.
    'stores/main/sales/legacy-delivery': legacySale({
      invoiceNo: 1401, kitchenStatus: 'ready',
      restaurantOrder: { orderType: 'delivery', reference: '', note: '' },
      customerName: 'عميل', customerPhone: '01001234567', customerAddress: 'عنوان'
    }),
    // صالة زميل مسلّمة ومرتجعة قديمة بلا حالة مطبخ — لا تعودان للوحة.
    'stores/main/sales/legacy-served': legacySale({
      invoiceNo: 1402, returned: false, kitchenStatus: 'served',
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2', note: '' }
    }),
    'stores/main/sales/legacy-returned': legacySale({
      invoiceNo: 1403, returned: true,
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2', note: '' }
    }),
    'stores/main/sales/legacy-delivered': legacySale({
      invoiceNo: 1404, returned: false, deliveryStatus: 'delivered',
      restaurantOrder: { orderType: 'delivery', reference: '', note: '' }
    })
  });
}

test('ح-2: الكاشير يرى صالة/توصيل الزميل القديمين بلا حقول حالة، والطاولة مشغولة', async () => {
  const { repo, utils } = loadAll(makeFakeFirestore(seedLegacy()));
  const result = await repo.readState({ id: 'cashier1', role: 'cashier' });
  const ids = (result.operationalSales || []).map(s => String(s.id));
  assert.ok(ids.includes('legacy-table'), 'صالة الزميل القديمة بلا returned/kitchenStatus لا تصل الكاشير');
  assert.ok(ids.includes('legacy-delivery'), 'توصيل الزميل القديم بلا deliveryStatus لا يصل الكاشير');
  assert.ok(!ids.includes('legacy-served'), 'مسلّمة زميل تسرّبت للتشغيلية');
  assert.ok(!ids.includes('legacy-returned'), 'مرتجعة زميل عادت للتشغيلية');
  assert.ok(!ids.includes('legacy-delivered'), 'توصيل منتهٍ تسرّب للتشغيلية');
  // الطاولة مشغولة لا متاحة، ولوحتا المطبخ/التوصيل تعرضان الطلبين.
  const merged = utils.mergeSalesById(result.operationalSales, result.sales);
  const options = utils.tablePickerOptions(merged, result.parked, ['طاولة 1', 'طاولة 2']);
  assert.equal(options.find(o => o.name === 'طاولة 1').status, 'busy');
  assert.equal(options.find(o => o.name === 'طاولة 2').status, 'free');
  assert.ok(merged.some(s => String(s.id) === 'legacy-table' && utils.isKitchenBoardSale(s)),
    'طلب الصالة القديم لا يظهر على لوحة المطبخ');
  assert.ok(utils.openDeliveryOrders(merged, NOW).some(s => String(s.id) === 'legacy-delivery'),
    'طلب التوصيل القديم لا يظهر على لوحة التوصيل');
  // طلبات الزملاء خارج مبيعات تقارير الكاشير كما كانت.
  assert.ok(!(result.sales || []).some(s => String(s.id).startsWith('legacy-')));
});

test('ح-2: الاشتراك التشغيلي اللحظي يشمل القديم بلا حقول حالة', () => {
  const { repo } = loadAll(makeFakeFirestore(seedLegacy()));
  const emissions = [];
  const unsub = repo.subscribeOperationalSales(items => emissions.push(items), () => {});
  const last = emissions.at(-1) || [];
  assert.ok(last.some(s => String(s.id) === 'legacy-table'), 'الاشتراك لا يرى صالة الزميل القديمة');
  assert.ok(last.some(s => String(s.id) === 'legacy-delivery'), 'الاشتراك لا يرى توصيل الزميل القديم');
  assert.ok(!last.some(s => String(s.id) === 'legacy-served'));
  assert.ok(!last.some(s => String(s.id) === 'legacy-returned'));
  unsub();
});
