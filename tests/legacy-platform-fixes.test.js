/* إصلاحات البيانات القديمة على المنصة كلها:
   قواعد Firestore لا محاكي لها هنا، فنثبت نص الشروط ومرايا حسابية
   دقيقة؛ وسلوك العميل يُختبر بمستودع Firestore وهمي في الذاكرة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');

function loadUtilsAndPrint() {
  const context = { window: {}, console, TextEncoder, TextDecoder };
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  vm.runInContext(read('src/thermal-print.js'), context);
  return context.window;
}
const { MatgarUtils: U, MatgarPrint: Print } = loadUtilsAndPrint();

function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.parse(JSON.stringify(value))]));
  const clone = value => (value && typeof value === 'object'
    ? JSON.parse(JSON.stringify(value, (_key, item) => (typeof item === 'function' ? undefined : item)))
    : value);
  const snapshot = ref => {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  };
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
      id: pathName.split('/').at(-1),
      path: pathName,
      async get() { return snapshot(ref); },
      async set(data, options) { applySet(ref, data, options); },
      async update(data) { applySet(ref, data, { merge: true }); },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName) {
    let filters = [];
    let orderField = null;
    let limitCount = Infinity;
    const query = {
      where(field, _op, value) { filters.push([field, value]); return query; },
      orderBy(field) { orderField = field; return query; },
      limit(count) { limitCount = count; return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = `${pathName}/`;
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, value]) => item.data[field] === value))
          .filter(item => orderField === null || item.data[orderField] !== undefined)
          .slice(0, limitCount)
          .map(item => ({ id: item.id, exists: true, data: () => clone(item.data) }));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return { ...query, doc(id) { return refFor(`${pathName}/${id || `auto-${docs.size + 1}`}`); } };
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
      FieldValue: {
        serverTimestamp: () => ({ __ts: true }),
        delete: () => ({ __del: true })
      },
      Timestamp: {
        fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms })
      }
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
  const context = {
    console,
    crypto: require('node:crypto').webcrypto,
    location: { search: '' },
    URLSearchParams,
    firebase: fake.firebase
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/collections-repository.js'), context);
  return context.MatgarCollections;
}

function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 5, lastShiftId: 'shift1', lastCashierId: 'cashier1' },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/productCosts/cake': { buyPrice: 12 },
    'stores/main/shifts/shift1': {
      shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0,
      deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    },
    ...extra
  };
}

function salePayload(overrides = {}) {
  return {
    cashierId: 'cashier1',
    cashierName: 'كاشير',
    shiftId: 'shift1',
    items: [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
    subtotal: 30,
    discount: 0,
    tax: 0,
    total: 30,
    paymentMethod: 'نقدي',
    received: 30,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
    ...overrides
  };
}

async function sell(repo, payload, id) {
  await repo.createSaleRequest(payload, id);
  return repo.processSaleRequest(id);
}

/* ---------- قواعد Firestore: نص ومرايا ---------- */

test('قاعدة البيع تخصم خصم الولاء من حد الإجمالي الأدنى', () => {
  assert.match(rules, /math\.abs\(data\.total - \(data\.subtotal - data\.discount/);
  assert.match(rules, /oldNum\(data, 'loyaltyDiscount'\)/);
  const oldPasses = sale => sale.total >= sale.subtotal - sale.discount;
  const newPasses = sale => sale.total >= sale.subtotal - sale.discount - (sale.loyaltyDiscount || 0);
  const loyaltySale = { subtotal: 145, discount: 0, loyaltyDiscount: 20, tax: 0, total: 125 };
  assert.equal(oldPasses(loyaltySale), false, 'القاعدة القديمة كانت ترفض أي استبدال نقاط أكبر من الضريبة');
  assert.equal(newPasses(loyaltySale), true);
});

test('قاعدتا تحديث الوردية والمنتج تتسامحان مع حقل غائب من المستندين', () => {
  assert.match(rules, /function validShiftUpdate\(data\) \{[\s\S]*?!\('openingCash' in data\)/);
  assert.match(rules, /data\.openedAt is number && data\.openedAt > 0/);
  assert.match(rules, /function validProductUpdate\(data\) \{[\s\S]*?data\.get\('name', o\.get\('name', ''\)\)/);
  assert.match(rules, /!\('qty' in data\)/);
  assert.match(rules, /data\.get\('sellPrice', o\.get\('sellPrice', 0\)\)/);
});

test('عدّاد الفواتير يتحقق من فاتورة ما بعد المعاملة في الإنشاء والتحديث', () => {
  const matches = rules.match(/&& validCounterSaleLink\(storeId\)/g) || [];
  assert.equal(matches.length, 2, 'فرعا إنشاء وتحديث العدّاد للكاشير');
  assert.match(rules, /resource\.data\.restaurantOrder\.get\('orderType', ''\) == 'delivery'/); // م-3: غائبة الحالة لنوع توصيل فقط
});

/* ---------- مسار البيع على بيانات قديمة ---------- */

test('بيع على وردية قديمة بلا openingCash ينجح في العميل', async () => {
  const seed = seedStore();
  delete seed['stores/main/shifts/shift1'].openingCash;
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  const result = await sell(repo, salePayload(), 'legacy-shift-sale');
  assert.equal(result.status, 'completed');
  assert.equal(fake.get('shifts', 'shift1').salesCount, 1);
  assert.equal(fake.get('shifts', 'shift1').totalSales, 30);
});

test('صنف بلا سعر أو بلا اسم يرفض البيع برسالة تحدد المشكلة', async () => {
  const priceless = makeFakeFirestore(seedStore({
    'stores/main/products/cake': { name: 'كيك', qty: 10, deleted: false, active: true, sizes: [], modifiers: [] }
  }));
  await assert.rejects(
    sell(loadRepository(priceless), salePayload(), 'priceless-sale'),
    /سعر البيع ناقص لهذا الصنف: كيك/
  );

  const nameless = makeFakeFirestore(seedStore({
    'stores/main/products/cake': { qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] }
  }));
  await assert.rejects(
    sell(loadRepository(nameless), salePayload(), 'nameless-sale'),
    /بيانات الصنف ناقصة \(بلا اسم\): cake/
  );
});

test('وصفة بمكون بلا كمية ترفض البيع بدل إسقاط المكون صامتًا', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/cake': {
      name: 'كيك', qty: 0, sellPrice: 30, deleted: false, active: true,
      sizes: [], modifiers: [], recipe: [{ productId: 'flour' }]
    },
    'stores/main/products/flour': { name: 'دقيق', qty: 100, sellPrice: 0, deleted: false, active: false }
  }));
  await assert.rejects(
    sell(loadRepository(fake), salePayload(), 'recipe-missing-qty'),
    /وصفة الصنف ناقصة كمية مكون: كيك/
  );
  assert.equal(fake.get('products', 'flour').qty, 100, 'لا خصم جزئي عند الرفض');
});

test('عميل قديم بعدّادات تالفة لا يرفض البيع وتُكتب قيم توافق القواعد', async () => {
  const phone = '01012345678';
  const fake = makeFakeFirestore(seedStore({
    [`stores/main/customers/${phone}`]: {
      name: 'عميل', phone, address: '', points: 0,
      ordersCount: 2.5, totalSpent: '100', lastSaleId: ''
    }
  }));
  const repo = loadRepository(fake);
  const result = await sell(repo, salePayload({
    customer: { name: 'عميل', phone, address: '' }
  }), 'legacy-customer-sale');
  assert.equal(result.status, 'completed');
  const customer = fake.get('customers', phone);
  // المرحلة 4: الشفاء قبل المعاملة يحفظ التاريخ المقروء بدل تصفيره —
  // الكسري يُقصّ لصحيحه (2.5 → 2) ثم +1، والنصي يُقرأ بقيمته (100) ثم + الإجمالي.
  assert.equal(customer.ordersCount, 3, 'الكسري يُقصّ لصحيحه ثم +1');
  assert.equal(customer.totalSpent, 130, 'النصي يُقرأ بقيمته ثم + الإجمالي');
});

/* ---------- شراء وجرد ---------- */

test('استلام أمر شراء قديم بلا اسم مورد يشفى باسم عام', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/purchaseOrders/po-old': {
      items: [{ productId: 'cake', name: 'كيك', qty: 5, receivedQty: 0, unitCost: 10 }],
      status: 'sent', totalCost: 50, deleted: false
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.receivePurchaseOrder('po-old', { cake: 5 });
  assert.equal(fake.get('purchaseOrders', 'po-old').supplierName, 'مورد');
  assert.equal(fake.get('products', 'cake').qty, 15);
});

test('أمر شراء بلا سطور صالحة وجرد بلا عدّ فعلي يرفضان صراحة', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/purchaseOrders/po-empty': {
      supplierName: 'مورد', items: [{ productId: 'cake', qty: 0 }],
      status: 'draft', totalCost: 0, deleted: false
    },
    'stores/main/stockCounts/count-bad': {
      status: 'draft', deleted: false,
      lines: [{ productId: 'cake', name: 'كيك', systemQty: 10 }]
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  await assert.rejects(repo.receivePurchaseOrder('po-empty', { cake: 1 }), /بلا أصناف صالحة/);
  await assert.rejects(repo.confirmStockCount('count-bad'), /سطر جرد بلا عدّ فعلي: كيك/);
  assert.equal(fake.get('products', 'cake').qty, 10, 'الجرد الناقص لا يصفّر المخزون');
});

/* ---------- استعادة النسخة الاحتياطية ---------- */

test('استعادة بلا moves وعميل بمعرّف قديم وفاتورة بلا تاريخ تنجح بلا ختم اليوم', async () => {
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  const repo = loadRepository(fake);
  const result = await repo.restoreBackup({
    schemaVersion: 2,
    products: [{ id: 'p9', name: 'شاي', qty: 3, sellPrice: 15, deleted: false }],
    sales: [{
      id: 's9', invoiceNo: 1500, cashierId: 'cashier1',
      items: [{ productId: 'p9', qty: 1 }],
      subtotal: 15, discount: 0, tax: 0, total: 15,
      paymentMethod: 'نقدي', received: 15, returned: false
    }],
    customers: [{ id: 'local-1', name: 'عميل', phone: '01012345678', points: 0 }],
    categories: [], suppliers: [], parked: [], expenses: [], shifts: [],
    settings: { storeName: 'مستعاد', taxRate: 0 }
  }, { id: 'admin1', role: 'admin' });
  assert.equal(result.undated.sales, 1);
  assert.equal(fake.get('sales', 's9').date, 0);
  assert.ok(fake.get('customers', '01012345678'), 'العميل أُعيد تعيينه لمفتاح تليفونه');
  assert.equal(fake.get('customers', 'local-1'), undefined);
});

test('استعادة جزئية لا تحذف ورديات أو طلبات معلقة قديمة', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/parkedOrders/parked-old': {
      name: 'طلب قديم', items: [], deleted: false, createdById: 'cashier1'
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.restoreBackup({
    schemaVersion: 2,
    products: [{ id: 'p9', name: 'شاي', qty: 3, sellPrice: 15, deleted: false }],
    sales: [],
    moves: [], categories: [], suppliers: [], parked: [], expenses: [], shifts: [],
    settings: { storeName: 'مستعاد', taxRate: 0 }
    // بلا shiftsComplete/parkedComplete: نسخة جزئية/قديمة
  }, { id: 'admin1', role: 'admin' });
  assert.ok(fake.get('shifts', 'shift1'), 'الوردية القديمة باقية');
  assert.ok(fake.get('parkedOrders', 'parked-old'), 'الطلب المعلق القديم باقٍ');
});

/* ---------- أدوات نقية ---------- */

test('استيراد المنيو يعلّم الصنف بلا سعر needsPrice ويزيل العلامة بسعر صريح', () => {
  const row = values => [{ rowNumber: 2, values, presentFields: Object.keys(values) }];
  const created = U.prepareMenuImport(row({ name: 'عصير' }), [], () => 'new1');
  assert.equal(created.writes[0].needsPrice, true);
  assert.equal(created.writes[0].sellPrice, 0);

  const explicitZero = U.prepareMenuImport(row({ name: 'ماء', sellPrice: '0' }), [], () => 'new2');
  assert.equal(explicitZero.writes[0].needsPrice, false, 'صفر صريح اختيار المدير لا نقص');

  const existing = [{ id: 'p1', name: 'كيك', qty: 5, deleted: false }];
  const updatedNoPrice = U.prepareMenuImport(row({ name: 'كيك' }), existing, () => 'x');
  assert.equal(updatedNoPrice.writes[0].needsPrice, true);
  const updatedWithPrice = U.prepareMenuImport(row({ name: 'كيك', sellPrice: '40' }), existing, () => 'x');
  assert.equal(updatedWithPrice.writes[0].needsPrice, false);
  assert.equal(updatedWithPrice.writes[0].sellPrice, 40);
});

test('ملخص الوردية يعدّ الفواتير بلا وردية في الفترة دون نسبتها لها', () => {
  const shift = { id: 'shift1', openedAt: 1000, closedAt: 5000, openingCash: 100 };
  const sales = [
    { shiftId: 'shift1', date: 2000, total: 50, paymentMethod: 'نقدي', returned: false },
    { shiftId: null, date: 3000, total: 70, paymentMethod: 'نقدي', returned: false },
    { shiftId: '', date: 6000, total: 90, paymentMethod: 'نقدي', returned: false },
    { shiftId: null, date: 3500, total: 20, paymentMethod: 'نقدي', returned: true }
  ];
  const summary = U.shiftCashSummary(shift, sales, [], 5000);
  assert.equal(summary.unassignedCount, 1);
  assert.equal(summary.unassignedTotal, 70);
  assert.equal(summary.expectedCash, 150, 'النقد المتوقع لا يشمل غير المنسوبة');
});

test('سجل دخول بلا دور يُرفض بسبب صريح لا متجر فارغ', () => {
  assert.equal(U.loginRecordDecision({ username: 'cashier1', active: true }, 'cashier1'), 'role-missing');
  assert.equal(U.loginRecordDecision({ username: 'cashier1', role: 'cashier' }, 'cashier1'), 'ok');
  assert.equal(U.loginRecordDecision({ username: 'other', active: true }, 'cashier1'), 'username-changed');
});

test('إيصال بلا تاريخ يطبع شرطة لا تاريخ اليوم', () => {
  const html = Print.receiptDocument({
    invoiceNo: 1001, cashierName: 'كاشير', items: [],
    subtotal: 0, discount: 0, tax: 0, total: 0,
    paymentMethod: 'نقدي', received: 0, change: 0
  }, {});
  assert.match(html, /<div class="meta">—<\/div>/);
});

test('إسناد فاتورة أوفلاين: مغلقة أو غائبة لا تُستبدل بالمفتوحة (ح-4 تلغي م-1)', () => {
  const shifts = [
    { id: 'closed1', status: 'closed' },
    { id: 'open1', status: 'open' }
  ];
  assert.equal(U.resolveOfflineShiftId(null, shifts, 'open1'), 'open1');
  assert.equal(U.resolveOfflineShiftId('', shifts, ''), null);
  // ح-4: المغلقة تبقى بمعرّفها الأصلي — المعاملة ترفضها برسالة
  // واضحة (خطأ دائم) بدل نسبتها لوردية/مالك غير ورديتها.
  assert.equal(U.resolveOfflineShiftId('closed1', shifts, 'open1'), 'closed1');
  assert.equal(U.resolveOfflineShiftId('closed1', shifts, ''), 'closed1', 'بلا مفتوحة تبقى لإعادة المحاولة');
  assert.equal(U.resolveOfflineShiftId('open1', shifts, 'open1'), 'open1');
  // ح-4: المجهولة محليًا (محذوفة/أقدم من سقف القراءة) تبقى
  // بمعرّفها — المعاملة تقرأها من الخادم، فإن كانت مفتوحة هناك
  // تمرّ، وإن كانت مغلقة تُرفض بسبب واضح.
  assert.equal(U.resolveOfflineShiftId('unknown1', shifts, 'open1'), 'unknown1');
});
