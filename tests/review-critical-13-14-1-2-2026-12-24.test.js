/* فحص v82 — أربعة بنود حرجة (2026-12-24):
   13) تزوير originalCashierId بيد أي كاشير: نسبة فاتورة لزميل
      لا تمر إلا بمزامنة مدير موثّقة (قواعد + عميل).
   14) تزوير قيد مردود منفردًا: returnAdjustment لا يُنشأ إلا
      داخل معاملة استرجاع وردية مغلقة/غائبة مطابقة (قواعد).
   1) الكاشير لا يرى طلبات غيره: مطبخ/طاولات/توصيل ناقصة وطاولة
      مشغولة بطلب زميل تظهر متاحة — رؤية تشغيلية كاملة للطلبات
      المفتوحة بلا كشف تكاليف/تقارير (قواعد + عميل متسقان،
      وطلبات الزملاء خارج مبيعات التقارير).
   2) وردية بلا مالك أو بلا openedAt لا تصل للكاشير ولا يستطيع
      إغلاقها — تصل وتُشفى وتُغلق بأمان.
   اختبارات سلوكية ببيانات قديمة وكاشير حقيقي؛ المحاكي الوهمي
   هنا يحترم دلالات Firestore لغياب الحقل (where == '' لا يطابق
   الغائب، وorderBy يستبعد الغائب) حتى لا تنجح قراءة مستحيلة حيًا.
   قواعد Firestore نفسها تُفحص بنيويًا هنا وتنفيذيًا في محاكي CI. */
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
    'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م', tables: ['طاولة 1', 'طاولة 2', 'طاولة 3'] },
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
function saleDoc(overrides = {}) {
  return {
    invoiceNo: 1500, cashierId: 'cashier2', cashierName: 'كاشير ثانٍ',
    items: [{ productId: 'tea', nameSnapshot: 'شاي', qty: 1, unitPrice: 10, lineDiscount: 0 }],
    subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
    received: 10, change: 0, returned: false, date: NOW - 600000,
    createdAt: NOW - 600000, kitchenStatus: 'new', deliveryStatus: null,
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 1', note: '' },
    ...overrides
  };
}

/* ---------- 1) رؤية تشغيلية للطلبات المفتوحة ---------- */

test('1: الكاشير يرى مطبخ/طاولة/توصيل زميله المفتوحة، وخارج مبيعات تقاريره', async () => {
  const fake = makeFakeFirestore(baseSeed({
    // طلب صالة زميل على طاولة 1 (مطبخ مفتوح) — كانت تظهر متاحة.
    'stores/main/sales/sale-colleague-table': saleDoc(),
    // طلب توصيل زميل مفتوح.
    'stores/main/sales/sale-colleague-delivery': saleDoc({
      invoiceNo: 1501, kitchenStatus: 'ready', deliveryStatus: 'on_way',
      restaurantOrder: { orderType: 'delivery', reference: '', note: '' },
      customerName: 'عميل', customerPhone: '01001234567', customerAddress: 'عنوان'
    }),
    // فاتورة زميل مسلّمة منتهية — تاريخ/تقرير، لا تصل الكاشير.
    'stores/main/sales/sale-colleague-served': saleDoc({
      invoiceNo: 1502, kitchenStatus: 'served',
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2', note: '' }
    }),
    // فاتورة زميل مرتجعة بمطبخ معلّق — لا تعود للوحة التشغيل.
    'stores/main/sales/sale-colleague-returned': saleDoc({
      invoiceNo: 1503, returned: true,
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2', note: '' }
    }),
    // فاتورتي أنا.
    'stores/main/sales/sale-own': saleDoc({
      invoiceNo: 1504, cashierId: 'cashier1', cashierName: 'كاشير أول',
      kitchenStatus: 'served', shiftId: 'shift-own',
      restaurantOrder: { orderType: 'takeaway', reference: '', note: '' }
    }),
    // معلّقة زميل على طاولة 3 (بتنتظر الحساب) ومعلّقتي.
    'stores/main/parkedOrders/park-colleague': {
      name: 'طاولة 3', date: NOW - 300000, deleted: false,
      createdById: 'cashier2', createdByName: 'كاشير ثانٍ',
      items: [{ productId: 'tea', name: 'شاي', qty: 2, price: 10 }],
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
    },
    'stores/main/parkedOrders/park-own': {
      name: 'طلبي', date: NOW - 200000, deleted: false,
      createdById: 'cashier1', createdByName: 'كاشير أول',
      items: [{ productId: 'tea', name: 'شاي', qty: 1, price: 10 }],
      restaurantOrder: { orderType: 'takeaway', reference: '', note: '' }
    }
  }));
  const { repo, utils } = loadAll(fake);
  const result = await repo.readState({ id: 'cashier1', role: 'cashier' });

  const operationalIds = (result.operationalSales || []).map(s => String(s.id));
  assert.ok(operationalIds.includes('sale-colleague-table'),
    'طلب مطبخ الزميل لا يصل الكاشير — الطاولة تظهر متاحة وهي مشغولة');
  assert.ok(operationalIds.includes('sale-colleague-delivery'),
    'طلب توصيل الزميل المفتوح لا يصل الكاشير');
  assert.ok(!operationalIds.includes('sale-colleague-served'),
    'فاتورة زميل منتهية تسرّبت للرؤية التشغيلية (تاريخ/تقرير)');
  assert.ok(!operationalIds.includes('sale-colleague-returned'),
    'فاتورة زميل مرتجعة عادت للوحة التشغيل');

  // مبيعات التقارير تبقى مبيعاتي فقط — طلبات الزملاء لا تلوّثها.
  const ownIds = (result.sales || []).map(s => String(s.id));
  assert.ok(ownIds.includes('sale-own'));
  assert.ok(!ownIds.includes('sale-colleague-table'),
    'طلب زميل دخل مبيعات تقارير الكاشير');
  assert.ok(!ownIds.includes('sale-colleague-delivery'));

  // المعلّقة: زميلي تظهر (طاولة بتنتظر الحساب) مع معلّقتي.
  const parkedIds = (result.parked || []).map(o => String(o.id));
  assert.ok(parkedIds.includes('park-colleague'), 'معلّقة الزميل لا تصل — طاولتها تظهر متاحة');
  assert.ok(parkedIds.includes('park-own'));

  // شاشة الطاولات/المنتقي من نفس الدمج الذي تستخدمه الواجهة.
  assert.equal(typeof utils.mergeSalesById, 'function', 'لا دمج تشغيلي في shared-utils');
  const options = utils.tablePickerOptions(
    utils.mergeSalesById(result.operationalSales, result.sales),
    result.parked, ['طاولة 1', 'طاولة 2', 'طاولة 3']);
  const byName = Object.fromEntries(options.map(o => [o.name, o]));
  assert.equal(byName['طاولة 1'].status, 'busy', 'طاولة الزميل المشغولة لا تظهر مشغولة');
  assert.equal(byName['طاولة 3'].status, 'awaiting_payment', 'طاولة معلّقة الزميل لا تظهر بتنتظر الحساب');
  assert.equal(byName['طاولة 2'].status, 'free', 'طاولة منتهية/مرتجعة ظهرت مشغولة');
});

test('1: اشتراك تشغيلي لحظي للكاشير بطلبات المطبخ/التوصيل المفتوحة', async () => {
  const fake = makeFakeFirestore(baseSeed({
    'stores/main/sales/sale-colleague-table': saleDoc(),
    'stores/main/sales/sale-colleague-served': saleDoc({
      invoiceNo: 1502, kitchenStatus: 'served',
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2', note: '' }
    })
  }));
  const { repo } = loadAll(fake);
  assert.equal(typeof repo.subscribeOperationalSales, 'function',
    'لا اشتراك تشغيلي — طلب زميل جديد لا يظهر إلا بإعادة تحميل');
  const emissions = [];
  const unsub = repo.subscribeOperationalSales(items => emissions.push(items), () => {});
  assert.equal(typeof unsub, 'function');
  const last = emissions.at(-1) || [];
  assert.ok(last.some(s => String(s.id) === 'sale-colleague-table'));
  assert.ok(!last.some(s => String(s.id) === 'sale-colleague-served'));
  unsub();
});

test('1: قواعد الرؤية التشغيلية — مفتوح فقط، بلا تكاليف/تقارير، وتقديم حالة لأي موظف', () => {
  assert.match(rules, /function operationalSale\(data\)/,
    'القواعد بلا تعريف طلب تشغيلي مفتوح');
  assert.match(rules, /operationalSale\(resource\.data\)/,
    'قراءة المبيعات لا تسمح بالطلب التشغيلي المفتوح لزميل');
  // التكلفة والتقارير تبقى مقفلة: productCosts للمدير، وقائمة
  // المبيعات الكاملة ليست لأي موظف.
  assert.match(rules, /match \/productCosts\/\{productId\} \{\s*allow read: if isAdmin\(storeId\);/);
  assert.doesNotMatch(rules, /match \/sales\/\{saleId\} \{[^}]*allow list: if isStaff\(storeId\);/s,
    'قائمة مبيعات مفتوحة لأي موظف = تقارير مكشوفة');
  // المعلّقة تُقرأ تشغيليًا لكل موظف، وتُعدَّل لصاحبها/المدير فقط.
  assert.match(rules, /match \/parkedOrders\/\{orderId\} \{[\s\S]*?allow get, list: if isStaff\(storeId\);/,
    'المعلّقة لا تُقرأ تشغيليًا لكل موظف');
  // تقديم المطبخ/التوصيل لم يعد مقيدًا بصاحب الفاتورة وحده.
  assert.doesNotMatch(rules, /changedOnly\(\['kitchenStatus', 'kitchenUpdatedAt', 'kitchenCreatedAt'\]\)\s*&& \(isAdmin\(storeId\) \|\| resource\.data\.cashierId == request\.auth\.uid\)/,
    'تقديم مطبخ زميل ما زال مرفوضًا في القواعد');
  assert.doesNotMatch(rules, /changedOnly\(\['deliveryStatus', 'deliveryUpdatedAt'\]\)\s*&& \(isAdmin\(storeId\) \|\| resource\.data\.cashierId == request\.auth\.uid\)/,
    'تقديم توصيل زميل ما زال مرفوضًا في القواعد');
});

/* ---------- 2) وردية بلا مالك / بلا openedAt ---------- */

test('2: وردية مفتوحة بلا openedAt ووردية يتيمة تصلان الكاشير عند الدخول والتجديد', async () => {
  const seed = baseSeed({
    // ورديتي المفتوحة بلا openedAt (قديمة) — orderBy كان يستبعدها.
    'stores/main/shifts/shift-own': {
      shiftNo: 8, status: 'open', openedById: 'cashier1', openingCash: 100,
      deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    },
    // يتيمة صريحة '' وبلا openedAt.
    'stores/main/shifts/shift-orphan-empty': {
      shiftNo: 7, status: 'open', openedById: '', openingCash: 50,
      deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    },
    // يتيمة بلا حقل مالك أصلًا ومؤشر المستخدم يشير إليها.
    'stores/main/shifts/shift-orphan-missing': {
      shiftNo: 6, status: 'open', openingCash: 20, deleted: false,
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    }
  });
  seed['stores/main/users/cashier1'].activeShiftId = 'shift-orphan-missing';
  const fake = makeFakeFirestore(seed);
  const { repo } = loadAll(fake);
  const result = await repo.readState({ id: 'cashier1', role: 'cashier' });
  const ids = (result.shifts || []).map(s => String(s.id));
  assert.ok(ids.includes('shift-own'), 'وردية الكاشير بلا openedAt لا تصله عند الدخول');
  assert.ok(ids.includes('shift-orphan-empty'), 'وردية يتيمة (مالك فارغ) لا تصل الكاشير');
  assert.ok(ids.includes('shift-orphan-missing'),
    'وردية يتيمة بلا حقل مالك ومؤشرها على المستخدم لا تصله');

  const fresh = await repo.readOwnShifts();
  const freshIds = (fresh || []).map(s => String(s.id));
  assert.ok(freshIds.includes('shift-own'), 'تجديد الورديات يسقط وردية بلا openedAt');
  assert.ok(freshIds.includes('shift-orphan-empty'), 'تجديد الورديات يسقط اليتيمة');
  assert.ok(freshIds.includes('shift-orphan-missing'), 'تجديد الورديات يسقط يتيمة المؤشر');
});

test('2: إغلاق وردية يتيمة بلا مالك وبلا openedAt يُشفى بأمان', async () => {
  const seed = baseSeed({
    'stores/main/shifts/shift-orphan': {
      shiftNo: 6, status: 'open', openingCash: 100, deleted: false,
      totalSales: 60, cashSales: 60, cardSales: 0, walletSales: 0, salesCount: 1
    }
  });
  seed['stores/main/users/cashier1'].activeShiftId = 'shift-orphan';
  const fake = makeFakeFirestore(seed);
  const { repo } = loadAll(fake);
  const closed = await repo.closeShift('shift-orphan', {
    closedAt: NOW, closingCash: 160, expectedCash: 160
  });
  assert.equal(closed.status, 'closed');
  const stored = fake.get('shifts', 'shift-orphan');
  assert.equal(stored.status, 'closed');
  assert.equal(stored.openedById, 'cashier1', 'المالك لم يُشفَ باسم من أغلقها');
  assert.ok(Number(stored.openedAt) > 0, 'openedAt لم يُشفَ — الوردية تبقى بلا تاريخ');
  assert.equal(stored.cashDifference, 0);
  // وردية زميل حقيقية تبقى ممنوعة على الكاشير.
  const seed2 = baseSeed({
    'stores/main/shifts/shift-colleague': {
      shiftNo: 5, status: 'open', openedAt: NOW - 3600000, openedById: 'cashier2',
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, salesCount: 0
    }
  });
  const fake2 = makeFakeFirestore(seed2);
  const { repo: repo2 } = loadAll(fake2);
  await assert.rejects(
    repo2.closeShift('shift-colleague', { closedAt: NOW, closingCash: 0, expectedCash: 0 }),
    /مستخدم آخر/, 'الكاشير أغلق وردية زميله');
});

test('2: دمج تجديد الورديات يُسقط يتيمة مفتوحة أُغلقت من جهاز آخر', () => {
  const { utils } = loadAll(makeFakeFirestore(baseSeed()));
  const existing = [
    { id: 'shift-orphan', status: 'open', openedById: '', openedAt: NOW - 7200000 },
    { id: 'shift-own', status: 'open', openedById: 'cashier1', openedAt: NOW - 3600000 }
  ];
  const fresh = [
    { id: 'shift-own', status: 'open', openedById: 'cashier1', openedAt: NOW - 3600000 }
  ];
  const merged = utils.mergeOwnShifts(existing, fresh, 'cashier1');
  assert.ok(!merged.some(s => String(s.id) === 'shift-orphan'),
    'يتيمة مفتوحة قديمة بقيت بعد إغلاقها من جهاز آخر — الكاشير عالق عليها');
});

test('2: قواعد إغلاق اليتيمة — شفاء مالك/openedAt داخل الإغلاق فقط', () => {
  assert.match(rules, /changedOnly\(\['status', 'closedAt', 'closingCash', 'expectedCash', 'expensesTotal', 'cashReturnsOtherShift', 'cashDifference', 'cashDifferenceNote', 'updatedAt', 'deleted', 'openedById', 'openedAt'\]\)/,
    'قائمة حقول الإغلاق لا تسمح بشفاء المالك/openedAt');
});

/* ---------- 13) تزوير originalCashierId ---------- */

function saleRequestSeed(actorId, requestOverrides = {}) {
  const seed = baseSeed({
    'stores/main/saleRequests/op-orig': {
      cashierId: actorId, status: 'pending', shiftId: actorId === 'cashier1' ? 'shift-own' : null,
      items: [{ productId: 'tea', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
      customer: { name: '', phone: '', address: '' },
      ...requestOverrides
    }
  });
  if (actorId === 'admin1') seed['stores/main/users/admin1'].activeShiftId = null;
  return seed;
}

test('13: كاشير ينسب فاتورته لزميل بـ originalCashierId — تُجرَّد النسبة', async () => {
  const fake = makeFakeFirestore(saleRequestSeed('cashier1', {
    originalCashierId: 'cashier2', originalCashierName: 'كاشير ثانٍ',
    cashierName: 'كاشير ثانٍ'
  }), 'cashier1');
  const { repo } = loadAll(fake);
  const result = await repo.processSaleRequest('op-orig');
  const sale = fake.get('sales', result.saleId);
  assert.equal(sale.cashierId, 'cashier1');
  assert.notEqual(sale.originalCashierId, 'cashier2',
    'فاتورة الكاشير نُسبت لزميله بـ originalCashierId مزوَّر');
  assert.notEqual(sale.cashierName, 'كاشير ثانٍ',
    'اسم الكاشير الظاهر زُوّر باسم الزميل');
});

test('13: مزامنة مدير موثّقة تحفظ نسبة صاحب الفاتورة الأصلي', async () => {
  const fake = makeFakeFirestore(saleRequestSeed('admin1', {
    originalCashierId: 'cashier2', originalCashierName: 'كاشير ثانٍ',
    cashierName: 'كاشير ثانٍ'
  }), 'admin1');
  const { repo } = loadAll(fake);
  const result = await repo.processSaleRequest('op-orig');
  const sale = fake.get('sales', result.saleId);
  assert.equal(sale.cashierId, 'admin1');
  assert.equal(sale.originalCashierId, 'cashier2',
    'مزامنة المدير فقدت نسبة صاحبها الأصلي');
  assert.equal(sale.syncedById, 'admin1');
});

test('13: قواعد النسبة — طلب وفاتورة لا يحملان original لغير صاحبهما إلا للمدير', () => {
  assert.match(rules, /function originalAttributionOk\(data, storeId\)/,
    'القواعد بلا حارس نسبة originalCashierId');
  const uses = rules.match(/originalAttributionOk\(data, storeId\)/g) || [];
  assert.ok(uses.length >= 2,
    'حارس النسبة لا يُطبَّق على طلب البيع والفاتورة معًا');
  // مزامنة العميل: حمولة أوفلاين مزروعة بـ original لا تمر بيد كاشير.
  const cashier = read('src/cashier.js');
  assert.match(cashier, /delete syncPayload\.originalCashierId|originalCashierId: undefined/,
    'مزامنة الأوفلاين لا تجرّد original مزروعًا في الحمولة');
});

/* ---------- 14) تزوير قيد مردود منفردًا ---------- */

test('14: قواعد قيد المردود مربوطة بمعاملة الاسترجاع ووردية مغلقة/غائبة', () => {
  const fn = rules.match(/function validReturnAdjustment\(storeId, adjustmentId\) \{([\s\S]*?)\n    \}/);
  assert.ok(fn, 'validReturnAdjustment غير موجودة');
  const body = fn[1];
  // قبل المعاملة: الفاتورة غير مرتجعة وطلبها pending — قيد منفرد
  // بعد استرجاع سابق (أو بلا استرجاع) مرفوض.
  assert.match(body, /get\(docRef\(storeId, 'sales',/,
    'القيد لا يفحص صورة الفاتورة قبل المعاملة — يُنشأ منفردًا بعد استرجاع سابق');
  assert.match(body, /returnRequests/,
    'القيد غير مربوط بطلب استرجاع داخل المعاملة نفسها');
  assert.match(body, /status', ''\) == 'pending'|status == 'pending'/,
    'طلب الاسترجاع قبل المعاملة ليس pending في الفحص');
  assert.match(body, /status', ''\) == 'completed'|status == 'completed'/,
    'طلب الاسترجاع بعد المعاملة ليس completed في الفحص');
  // الوردية الأصلية مغلقة/غائبة/بلا وردية — مفتوحة تُعكس مجاميعها
  // فالقيد معها ازدواج.
  assert.match(body, /'shifts'/,
    'القيد لا يفحص حالة الوردية الأصلية — ازدواج مع عكس مجاميع مفتوحة');
  assert.match(body, /returnedBy/,
    'القيد غير مربوط بالمسترجع الفعلي على الفاتورة');
});
