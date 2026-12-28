/* الحرجة التسعة من فحص dl.new 2026-12-28 + خطأ فاتورة #1015 — سلوكي، بيانات قديمة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');
const validRequest = rules.slice(rules.indexOf('function validRequest(data, storeId)'), rules.indexOf('function requestItemsOk'));
const validSale = rules.slice(rules.indexOf('function validSale(data, storeId)'), rules.indexOf('function validShift(data)'));

/* حرجة 1: الضريبة من الإعدادات فقط — لقطة الأوفلاين لا تفرض نسبتها
   (تُذكر اللقطة في validRequest فقط لاستثناء مزامنة الولاء، لا للضريبة). */
test('حرجة1: validRequest يتجاهل taxRate من offlineSnapshot ويستخدم الإعدادات', () => {
  assert.doesNotMatch(validRequest, /snapRate/);
  assert.match(validRequest, /let rate = settingsData\.get\('taxRate'/);
});
/* حرجة 2: معادلة إجمالي الطلب في validRequest. */
test('حرجة2: validRequest يشترط total = subtotal - discount - loyaltyDiscount + tax + deliveryFee', () => {
  assert.match(validRequest, /math\.abs\(data\.total - \(data\.subtotal - data\.get\('discount', 0\)/);
});
/* حرجة 3: لا استثناء نقاط يتجاوز فحص الضريبة. */
test('حرجة3: validRequest بلا استثناء loyaltyPoints > 0 من فحص الضريبة', () => {
  assert.doesNotMatch(validRequest, /loyaltyPoints > 0/);
});
/* حرجة 4: خصم الطلب للمدير فقط ومقيد بالفرعي. */
test('حرجة4: validRequest يقيد discount (مدير فقط، <= subtotal)', () => {
  assert.match(validRequest, /data\.get\('discount', 0\) == 0 \|\| isAdmin\(storeId\)/);
  assert.match(validRequest, /data\.get\('discount', 0\) <= data\.subtotal/);
});
/* حرجة 5: خصم نقاط الفاتورة مربوط بطلبها. */
test('حرجة5: validSale يربط loyaltyDiscount بـ loyaltyRedeemPoints في الطلب', () => {
  assert.match(validSale, /loyaltyRedeemPoints/);
  assert.match(validSale, /loyaltyPointsRedeemed/);
});

/* ——— مستودع: لقطة أوفلاين ونقاط (نفس حاضنة critical-five) ——— */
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
  function collectionFor(pathName) {
    let filters = [];
    const query = {
      where(field, op, value) { filters.push([field, value]); return query; },
      orderBy() { return query; },
      limit() { return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, value]) => item.data[field] === value))
          .map(item => ({ id: item.id, exists: true, data: () => clone(item.data) }));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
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
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); }
  };
}
function loadRepository(fake) {
  const ctx = { console, crypto: require('node:crypto').webcrypto, location: { search: '' }, URLSearchParams, firebase: fake.firebase };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.MatgarCollections;
}
function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م', loyaltyEnabled: true, loyaltyPointValue: 1, loyaltyMaxPercent: 100, loyaltyRedeemRole: 'cashier' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}
function saleRequest(items, total, extra = {}) {
  return {
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items, subtotal: total, discount: 0, tax: 0, total,
    paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: total }],
    cashReceived: total, received: total, walletBalance: 0,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
    customer: { name: '', phone: '', address: '' },
    ...extra
  };
}

/* حرجة 6: لقطة أوفلاين بلا taxRate رقمية مرفوضة، لا صفر صامت. */
test('حرجة6: لقطة أوفلاين بلا taxRate رقمية (مفقودة أو نصية) تُرفض عند المعالجة', async () => {
  const now = Date.now();
  for (const [label, snapshot] of [
    ['مفقودة', { soldAtMs: now, items: [{ productId: 'cake', qty: 1, unitPrice: 30 }] }],
    ['نصية', { soldAtMs: now, taxRate: '14', items: [{ productId: 'cake', qty: 1, unitPrice: 30 }] }]
  ]) {
    const fake = makeFakeFirestore(seedStore());
    const repo = loadRepository(fake);
    await repo.createSaleRequest(saleRequest(
      [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }], 30,
      { offlineSnapshot: snapshot }), 'op-' + label);
    await assert.rejects(repo.processSaleRequest('op-' + label), /ضريبة|لقطة/);
  }
});

/* حرجة 8: طلب جديد باستبدال نقاط مرفوض في القواعد؛ إكمال طلب تاريخي
   قائم يترك رصيد النقاط كما هو (تصميم موثّق — الرصيد التاريخي مجمّد،
   والتكرار يُغلق عند الإنشاء لا بإنقاص الرصيد). */
test('حرجة8: طلب جديد باستبدال نقاط مرفوض إلا مزامنة أوفلاين بلقطة، والتاريخي لا يغيّر الرصيد', async () => {
  assert.match(validRequest, /loyaltyPoints == 0/);
  assert.match(validRequest, /offlineSnapshot/);
  const fake = makeFakeFirestore(seedStore({
    'stores/main/customers/01000000000': { name: 'عميل', phone: '01000000000', address: '', points: 100, ordersCount: 0, totalSpent: 0 }
  }));
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }], 20,
    {
      subtotal: 30, tax: 0, loyaltyRedeemPoints: 10,
      customer: { name: 'عميل', phone: '01000000000', address: '' }
    }), 'op-loyal');
  await repo.processSaleRequest('op-loyal');
  const sale = fake.get('sales', 'op-loyal');
  assert.equal(sale.loyaltyDiscount, 10);
  assert.equal(sale.loyaltyPointsRedeemed, 10);
  assert.equal('loyaltyBalanceAfter' in sale, false);
  assert.equal(fake.get('customers', '01000000000').points, 100, 'الرصيد التاريخي لا يُمس');
});

/* حرجة 9: فشل قراءة طابور الأوفلاين يمنع استرجاع المعلّقة، لا يسمح به. */
test('حرجة9: فشل قراءة الطابور يمنع استرجاع المعلّقة برسالة', () => {
  const cashier = read('src/cashier.js');
  const block = cashier.slice(cashier.indexOf('MatgarOfflineQueue.list()'), cashier.indexOf('MatgarOfflineQueue.list()') + 600);
  assert.match(block, /catch/);
  assert.match(block, /return false/);
  assert.doesNotMatch(block, /لا يمنع الاسترجاع وحده/);
});

/* #1015: نافذة الطاولة تعرض اسم الصنف من nameSnapshot عبر saleItemLabel. */
test('#1015: نافذة الطاولة تعرض nameSnapshot لا «صنف»', () => {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  assert.equal(ctx.window.MatgarUtils.saleItemLabel({ nameSnapshot: 'شاي', size: '', modifiers: [] }), 'شاي');
  const app = read('src/app.js');
  const modal = app.slice(app.indexOf('طلب ${esc(sale.restaurantOrder'), app.indexOf('طلب ${esc(sale.restaurantOrder') + 1500);
  assert.match(modal, /saleItemLabel\(i\)/);
  assert.doesNotMatch(modal, /i\.name \|\| i\.baseName \|\| 'صنف'/);
});
