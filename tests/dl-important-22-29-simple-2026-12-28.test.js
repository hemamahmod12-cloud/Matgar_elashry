/* بنود dl.new 22-29 + البسيطة (كاشير/جرد/أرقام عربية) 2026-12-28 —
   سلوكي على بيانات قديمة (أرقام عربية، حقول ناقصة، عدّادات كسرية). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');

function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}

/* ——— 22/24/25: معلّقة عبر محاكاة الكاشير الحقيقية ——— */
function parkedCashier({ user, parked, confirm = true, claimImpl } = {}) {
  const claims = { claim: 0, release: 0 };
  const product = { id: 'cake', name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true };
  const harness = createCashier({
    extract: ['resumeParkedInvoice', 'renderParkedSection',
      'releaseResumedParkedClaim', 'cleanMenuOptions', 'saleLineTotal'],
    queue: createQueue([]),
    currentUser: user || { id: 'cashier-1', name: 'كاشير', role: 'cashier' },
    state: {
      products: [product], deletedProducts: [], sales: [], moves: [],
      shifts: [], settings: { taxRate: 0 }, parked
    },
    collections: {
      claimParkedOrder: async () => {
        claims.claim += 1;
        if (claimImpl) return claimImpl();
      },
      releaseParkedClaim: async () => { claims.release += 1; }
    },
    extra: [`
      async function confirmInApp() { return ${confirm ? 'true' : 'false'}; }
      function restoreRestaurantOrder() {}
      function fmtDateShort() { return ''; }
      function findProduct(id) {
        return state.products.find(p => String(p.id) === String(id)) || null;
      }
      function availableServingsFor() { return 999999; }
    `]
  });
  return { ...harness, claims };
}
const parkedOrder = (extra = {}) => ({
  id: 'parked-1', name: 'طاولة 3', date: 1, deleted: false,
  createdById: 'cashier-1', createdByName: 'كاشير',
  items: [{ productId: 'cake', name: 'كيك', price: 30, qty: 1, discount: 0 }],
  ...extra
});

test('22: إلغاء استبدال السلة لا يحبس حجز المعلّقة (لا حجز قبل التأكيد أو تحريره)', async () => {
  const { api, claims } = parkedCashier({ parked: [parkedOrder()], confirm: false });
  api.cart = [{ productId: 'cake', name: 'كيك', price: 30, qty: 1 }];
  assert.equal(await api.resumeParkedInvoice('parked-1'), false);
  assert.ok(claims.claim === 0 || claims.release === 1,
    `حجز بلا تحرير عند الإلغاء: ${JSON.stringify(claims)}`);
});
test('22: معلّقة بلا أصناف صالحة لا تُحجز أصلًا', async () => {
  const { api, claims } = parkedCashier({
    parked: [parkedOrder({ items: [] })]
  });
  assert.equal(await api.resumeParkedInvoice('parked-1'), false);
  assert.equal(claims.claim, 0);
});
test('22: الاسترجاع الناجح يحجز مرة واحدة ويبني السلة', async () => {
  const { api, claims } = parkedCashier({ parked: [parkedOrder()] });
  assert.equal(await api.resumeParkedInvoice('parked-1'), true);
  assert.equal(claims.claim, 1);
  assert.equal(api.cart.length, 1);
});
test('22: فشل الحجز بعد الفحوص يرجع بالسلة السابقة كما هي', async () => {
  const { api } = parkedCashier({
    parked: [parkedOrder()],
    claimImpl: () => { throw Object.assign(new Error('محجوزة'), { code: 'parked-claimed' }); }
  });
  const before = [{ productId: 'cake', name: 'كيك', price: 30, qty: 2 }];
  api.cart = before;
  assert.equal(await api.resumeParkedInvoice('parked-1'), false);
  assert.equal(api.cart, before);
});

test('24: معلّقة قديمة بلا createdById أزرارها للمدير فقط', () => {
  const legacy = parkedOrder(); delete legacy.createdById;
  const cashier = parkedCashier({ parked: [legacy] });
  cashier.api.renderParkedSection();
  const cashierHtml = cashier.elements.get('parkedSection').innerHTML;
  assert.doesNotMatch(cashierHtml, /data-resume|data-dropparked/);
  const admin = parkedCashier({
    parked: [legacy],
    user: { id: 'admin-1', name: 'مدير', role: 'admin' }
  });
  admin.api.renderParkedSection();
  assert.match(admin.elements.get('parkedSection').innerHTML, /data-resume/);
});
test('24: كاشير لا يسترجع معلّقة بلا مالك، والمدير يسترجعها', async () => {
  const legacy = parkedOrder(); delete legacy.createdById;
  const cashier = parkedCashier({ parked: [legacy] });
  assert.equal(await cashier.api.resumeParkedInvoice('parked-1'), false);
  assert.equal(cashier.claims.claim, 0);
  const admin = parkedCashier({
    parked: [legacy], user: { id: 'admin-1', name: 'مدير', role: 'admin' }
  });
  assert.equal(await admin.api.resumeParkedInvoice('parked-1'), true);
});

test('25: إجمالي المعلّقة المعروض يقرأ unitPrice والخصم والكمية العربية', () => {
  const order = parkedOrder({
    items: [{ productId: 'cake', name: 'كيك', unitPrice: '٥٠', qty: '٢', lineDiscount: '١٠' }]
  });
  const { api, elements } = parkedCashier({ parked: [order] });
  api.renderParkedSection();
  // 50×2 − 10 = 90 (money في المحاكاة ترجع الرقم نصًا)
  assert.match(elements.get('parkedSection').innerHTML, /1 صنف · 90 ·/);
});
test('25+بسيط: recalc ملفوف بـ try/catch برسالة، وتأكيد المحفظة يعيد الحساب', () => {
  const recalc = cashierSrc.slice(cashierSrc.indexOf('function recalc(){'),
    cashierSrc.indexOf('function recalc(){') + 2600);
  assert.match(recalc, /try\s*\{[\s\S]*calculateModalPayment\(cart\)/);
  assert.match(recalc, /catch[\s\S]*paymentErrorMessage/);
  assert.match(cashierSrc,
    /getElementById\('walletBalanceVerified'\)\?\.addEventListener\('change', recalc\)/);
});

/* ——— 23: معامل الحجم ——— */
test('23: لا factor: 1 ثابت في مسارات لقطة/طابور/فحص الأوفلاين بالكاشير', () => {
  assert.doesNotMatch(cashierSrc, /factor:\s*1\b/);
});

/* ——— 26/27/28/29: أدوات مشتركة ——— */
test('26: تسوية جرد بعدّ عربي نصي ومخزون عربي (مسودة قديمة)', () => {
  const U = loadUtils();
  const prepared = U.prepareStockCountSettlement(
    { lines: [{ productId: 'p1', name: 'سكر', countedQty: '٥' }] },
    [{ id: 'p1', name: 'سكر', qty: '١٠' }]);
  assert.equal(prepared.lines[0].systemQty, 10);
  assert.equal(prepared.lines[0].countedQty, 5);
  assert.equal(prepared.lines[0].diff, -5);
  // إنشاء سطور الجرد بعدّ عربي كان يعمل عبر roundQty — يبقى مثبتًا
  const lines = U.stockCountLines(
    [{ id: 'p1', name: 'سكر', qty: '١٠' }], { p1: '٥' }, {});
  assert.equal(lines[0].diff, -5);
});
test('27: كمية طابور عربية تُحجز، ومخزون عربي تُخصم منه الحجوزات', () => {
  const U = loadUtils();
  const records = [{ status: 'pending', payload: { items: [
    { productId: 'p1', qty: '٢', factor: '١٫٥' }] } }];
  assert.equal(U.queuedReservedQuantities(records).get('p1'), 3);
  const adjusted = U.productsWithQueuedReservations(
    [{ id: 'p1', name: 'سكر', qty: '١٠' }], records);
  assert.equal(adjusted[0].qty, 7);
  // فحص البيع المحلي يرى الحجز: بيع 8 من متاح فعلي 7 يُرفض
  assert.match(
    U.checkLocalSaleStock([{ productId: 'p1', qty: 8 }], adjusted) || '',
    /غير كافٍ/);
});
test('27+23: فحص محلي لصنف بلا وصفة يضرب الكمية في معامل الحجم', () => {
  const U = loadUtils();
  assert.match(
    U.checkLocalSaleStock(
      [{ productId: 'p1', qty: 2, factor: 3 }],
      [{ id: 'p1', name: 'عصير', qty: 5 }]) || '',
    /غير كافٍ/);
  assert.equal(
    U.checkLocalSaleStock(
      [{ productId: 'p1', qty: 2, factor: '٢' }],
      [{ id: 'p1', name: 'عصير', qty: '٥' }]),
    null);
});
test('28: مكوّن وصفة بمخزون نصي عربي متاحه بقيمته لا صفر', () => {
  const U = loadUtils();
  const products = [
    { id: 'cake', name: 'كيك', recipe: [{ productId: 'flour', qty: 2 }] },
    { id: 'flour', name: 'دقيق', qty: '١٠' }
  ];
  assert.equal(U.availableServings(products[0], products), 5);
  assert.equal(U.availableServings({ id: 'flour', qty: '١٠' }, products), 10);
  // خصومات وصفة بكمية/معامل عربي
  assert.deepEqual(
    JSON.parse(JSON.stringify(U.recipeDeductions(
      [{ qty: '٢', factor: '١٫٥', recipe: [{ productId: 'flour', qty: 1 }] }]))),
    [{ productId: 'flour', qty: 3 }]);
});
test('28: تغيّرات استيراد بمخزون عربي تسجّل حركة بقيمتها الحقيقية', () => {
  const U = loadUtils();
  assert.deepEqual(
    JSON.parse(JSON.stringify(U.importQtyChanges(
      [{ id: 'p1', qty: '١٠' }], [{ id: 'p1', name: 'سكر', qty: 7 }]))),
    [{ productId: 'p1', productName: 'سكر', delta: -3, previousQty: 10, newQty: 7 }]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(U.importQtyChanges(
      [{ id: 'p1', qty: 10 }], [{ id: 'p1', name: 'سكر', qty: '٧' }]))),
    [{ productId: 'p1', productName: 'سكر', delta: -3, previousQty: 10, newQty: 7 }]);
  assert.deepEqual(
    JSON.parse(JSON.stringify(U.importQtyChanges(
      [{ id: 'p1', qty: '١٠' }], [{ id: 'p1', name: 'سكر', qty: '١٠' }]))),
    []);
});
test('29: علامة حياة التبويب تُمسح عند pagehide فلا تضيع إعادة التحميل السريعة', () => {
  assert.match(cashierSrc, /addEventListener\('pagehide'/);
  const U = loadUtils();
  // بلا علامة (مُسحت عند pagehide) يحتفظ التبويب بمعرّفه ولو فورًا
  assert.deepEqual(
    JSON.parse(JSON.stringify(U.resolveTabId(
      { storedTabId: 'tab-1', liveMarkerMs: 0, nowMs: 1000 }))),
    { tabId: 'tab-1', duplicated: false });
});

/* ——— مستودع وهمي (نفس حاضنة الدفعات السابقة + count) ——— */
function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    const next = { ...clone(previous) };
    Object.entries(clone(data) || {}).forEach(([key, value]) => {
      if (value && value.__del) delete next[key]; else next[key] = value;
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
  function collectionFor(pathName, filters = []) {
    const matching = () => {
      const prefix = pathName + '/';
      return [...docs.entries()]
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
        .filter(item => filters.every(([field, op, value]) => op === '>='
          ? item.data[field] >= value : op === '<' ? item.data[field] < value
          : item.data[field] === value));
    };
    const query = {
      where(field, op, value) { return collectionFor(pathName, [...filters, [field, op, value]]); },
      orderBy() { return query; },
      limit() { return query; },
      limitToLast() { return query; },
      count() {
        return { async get() { return { data: () => ({ count: matching().length }) }; } };
      },
      async get() {
        const found = matching()
          .map(item => ({ id: item.id, exists: true, data: () => clone(item.data) }));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return { ...query, doc(id) { return refFor(`${pathName}/${id}`); },
      async add(data) { const ref = refFor(`${pathName}/auto-${docs.size}`); applySet(ref, data); return ref; } };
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
      return [...docs.entries()].filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => ({ id: k.slice(prefix.length), ...clone(v) }));
    }
  };
}
function loadRepository(fake) {
  const ctx = { console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase,
    setTimeout, clearTimeout };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(repoSrc, ctx);
  return ctx.MatgarCollections;
}
const adminUser = { name: 'مدير', username: 'manager1', role: 'admin', active: true };
function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/users/admin1': { ...adminUser },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1',
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}
function saleRequest(items, total, extra = {}) {
  return {
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items, subtotal: total, discount: 0, tax: 0, total,
    paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: total }],
    cashReceived: total, received: total, walletBalance: 0,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
    customer: { name: '', phone: '', address: '' },
    ...extra
  };
}

test('23: لقطة أوفلاين بمعامل حجم لصنف بلا وصفة تخصم qty×factor', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 2, size: 'كبير', modifiers: [], lineDiscount: 0 }], 60,
    { offlineSnapshot: { soldAtMs: Date.now(), taxRate: 0,
      items: [{ productId: 'cake', qty: 2, unitPrice: 30, recipe: [], factor: 1.5 }] } }),
    'op-factor');
  await repo.processSaleRequest('op-factor');
  assert.equal(fake.get('products', 'cake').qty, 7);
  assert.equal(fake.get('sales', 'op-factor').items[0].factor, 1.5);
});
test('23: بيع أونلاين بحجم معامل لصنف بلا وصفة يخصم qty×factor', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false,
      active: true, sizes: [{ name: 'كبير', price: 45, factor: 1.5 }], modifiers: [] }
  }));
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 2, size: 'كبير', modifiers: [], lineDiscount: 0 }], 90),
    'op-size');
  await repo.processSaleRequest('op-size');
  assert.equal(fake.get('products', 'cake').qty, 7);
});
test('23: وصفة مجمدة مضروبة في المعامل لا تُضاعف ثانية (factor=1 معها)', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/flour': { name: 'دقيق', qty: 10, sellPrice: 5, deleted: false, active: true }
  }));
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 2, size: 'كبير', modifiers: [], lineDiscount: 0 }], 60,
    { offlineSnapshot: { soldAtMs: Date.now(), taxRate: 0,
      items: [{ productId: 'cake', qty: 2, unitPrice: 30,
        recipe: [{ productId: 'flour', qty: 1.5 }], factor: 1 }] } }),
    'op-recipe');
  await repo.processSaleRequest('op-recipe');
  assert.equal(fake.get('products', 'flour').qty, 7);
});

test('26: تأكيد جرد سحابي بعدّ عربي في مسودة قديمة يسوّي بقيمته', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/cake': { name: 'كيك', qty: '١٠', sellPrice: 30, deleted: false },
    'stores/main/stockCounts/sc1': { status: 'draft', deleted: false,
      lines: [{ productId: 'cake', name: 'كيك', countedQty: '٥', unitCost: 0 }] }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.confirmStockCount('sc1');
  assert.equal(fake.get('products', 'cake').qty, 5);
  const count = fake.get('stockCounts', 'sc1');
  assert.equal(count.lines[0].systemQty, 10);
  assert.equal(count.lines[0].diff, -5);
});

test('بسيط: استرجاع بكمية عربية (مباعة ومطلوبة) يمر ويرجع المخزون', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/s1': { cashierId: 'cashier1', shiftId: 'shift1', invoiceNo: 1000,
      total: 60, paymentMethod: 'نقدي', returned: false, deleted: false,
      items: [{ productId: 'cake', qty: '٢', unitPrice: 30 }] },
    'stores/main/returnRequests/r1': { cashierId: 'cashier1', status: 'pending',
      saleId: 's1', items: [{ productId: 'cake', qty: '٢' }] }
  }));
  const repo = loadRepository(fake);
  const result = await repo.processReturnRequest('r1');
  assert.equal(result.status, 'completed');
  assert.equal(fake.get('products', 'cake').qty, 12);
});
test('بسيط+23: استرجاع صنف بمعامل حجم يرجع ما خُصم فعلًا', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/s1': { cashierId: 'cashier1', shiftId: 'shift1', invoiceNo: 1000,
      total: 90, paymentMethod: 'نقدي', returned: false, deleted: false,
      items: [{ productId: 'cake', qty: 2, unitPrice: 45, factor: 1.5, recipe: [] }] },
    'stores/main/returnRequests/r1': { cashierId: 'cashier1', status: 'pending',
      saleId: 's1', items: [{ productId: 'cake', qty: 2 }] }
  }));
  const repo = loadRepository(fake);
  await repo.processReturnRequest('r1');
  assert.equal(fake.get('products', 'cake').qty, 13);
});

test('بسيط: عدّاد ورديات كسري لا يعيد رقمًا (ceil في المعاملة والاستعادة)', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1',
      role: 'cashier', active: true, activeShiftId: '' },
    'stores/main/shifts/shift1': { shiftNo: 5, status: 'closed', openedAt: 1,
      openedById: 'cashier1', openingCash: 0, deleted: false },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 5.7 }
  }));
  const repo = loadRepository(fake);
  // الشفاء قبل المعاملة قد يرفع العدّاد؛ الرقم المفتوح لا يكون 5 أبدًا
  const record = await repo.openShift({ id: 'shift-new', openingCash: 0 });
  assert.equal(record.shiftNo, 6);
  assert.equal(fake.get('invoiceCounters', 'shift').nextShiftNo, 7);
});
test('بسيط: استعادة بعدّاد ورديات كسري ترفعه بـ ceil', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/invoiceCounters/shift': { nextShiftNo: 5.7 }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.restoreBackup({
    products: [{ id: 'cake', name: 'كيك', qty: 1, sellPrice: 30 }],
    sales: [{ id: 's1', invoiceNo: 1000, total: 30, subtotal: 30,
      items: [{ productId: 'cake', qty: 1, unitPrice: 30 }] }],
    shifts: [{ id: 'shift1', shiftNo: 5, status: 'closed', openedAt: 1, openedById: 'cashier1' }]
  }, { id: 'admin1', role: 'admin' });
  assert.equal(fake.get('invoiceCounters', 'shift').nextShiftNo, 6);
});

test('بسيط: تقدير قراءات النسخة الكاملة يشمل كل مجموعات الجلب', async () => {
  const extra = {};
  for (const name of ['sales', 'stockMoves', 'expenses', 'customers', 'productCosts',
    'purchaseOrders', 'stockCounts', 'shifts', 'parkedOrders', 'returnAdjustments',
    'saleCosts', 'auditLog', 'ledgerMoves']) {
    extra[`stores/main/${name}/doc1`] = { cashierId: 'admin1', date: 1 };
  }
  const fake = makeFakeFirestore(seedStore(extra), 'admin1');
  const repo = loadRepository(fake);
  const estimate = await repo.estimateHistoryFetch(
    { id: 'admin1', role: 'admin' }, { startMs: 0, fullHistory: true });
  assert.equal(estimate.documents, 14); // 13 مجموعة + وردية البذرة
});

test('بسيط: استعادة دفتر ب partyName مسافات مرفوضة، وcreatedAt رقمي يصبح Timestamp', async () => {
  const base = {
    products: [{ id: 'cake', name: 'كيك', qty: 1, sellPrice: 30 }],
    sales: [{ id: 's1', invoiceNo: 1000, total: 30, subtotal: 30,
      items: [{ productId: 'cake', qty: 1, unitPrice: 30 }] }]
  };
  const bad = makeFakeFirestore(seedStore(), 'admin1');
  await assert.rejects(loadRepository(bad).restoreBackup({
    ...base,
    ledgerMoves: [{ id: 'l1', kind: 'supplier-debt', partyName: '   ',
      amount: 10, createdAt: 1700000000000 }]
  }, { id: 'admin1', role: 'admin' }), /بلا طرف/);
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  await loadRepository(fake).restoreBackup({
    ...base,
    ledgerMoves: [{ id: 'l1', kind: 'supplier-debt', partyName: '  مورد  ',
      amount: 10, createdAt: 1700000000000 }]
  }, { id: 'admin1', role: 'admin' });
  const move = fake.get('ledgerMoves', 'l1');
  assert.equal(move.partyName, 'مورد');
  // clone المحاكاة JSON يحذف toMillis؛ seconds هي بصمة Timestamp
  assert.equal(move.createdAt.seconds, 1700000000);
});
test('بسيط: حركة مخزون مستعادة بتاريخ مبعوج (رقمي/ISO) تُكتب Timestamp', async () => {
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  await loadRepository(fake).restoreBackup({
    products: [{ id: 'cake', name: 'كيك', qty: 1, sellPrice: 30 }],
    sales: [{ id: 's1', invoiceNo: 1000, total: 30, subtotal: 30,
      items: [{ productId: 'cake', qty: 1, unitPrice: 30 }] }],
    moves: [
      { id: 'm1', productId: 'cake', type: 'in', qty: 1, createdAt: 1700000000000 },
      { id: 'm2', productId: 'cake', type: 'out', qty: 1,
        createdAt: '2023-11-14T22:13:20.000Z' }
    ]
  }, { id: 'admin1', role: 'admin' });
  assert.equal(fake.get('stockMoves', 'm1').createdAt.seconds, 1700000000);
  assert.equal(fake.get('stockMoves', 'm2').createdAt.seconds, 1700000000);
});
