/* الحرجة الخمسة من الفحص الشامل 2026-12-28 — سلوكي، بيانات قديمة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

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
    let filters = [];
    let limitCount = Infinity;
    const query = {
      where(field, op, value) { filters.push([field, value]); return query; },
      orderBy() { return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, value]) => item.data[field] === value))
          .slice(0, limitCount)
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
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.MatgarCollections;
}

function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/productCosts/cake': { buyPrice: 12 },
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
    ...extra
  };
}


test('حرجة1: استعادة دفتر موجود لا تكتب فوقه ولا تحذف زائدًا، والجديد بـcreatedBy حالي', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/ledgerMoves/a': { kind: 'treasury-in', partyType: 'treasury', partyName: '', amount: 100, note: '', relatedId: '', relatedType: '', createdBy: 'admin1', createdAt: 1 },
    'stores/main/ledgerMoves/z': { kind: 'treasury-out', partyType: 'treasury', partyName: '', amount: 5, note: '', relatedId: '', relatedType: '', createdBy: 'admin1', createdAt: 2 }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.restoreBackup({
    complete: true, ledgerMovesComplete: true,
    products: [{ id: 'cake', name: 'كيك', qty: 10, sellPrice: 30 }],
    sales: [],
    ledgerMoves: [
      { id: 'a', kind: 'treasury-in', partyName: '', amount: 999, createdBy: 'other', createdAt: 1 },
      { id: 'b', kind: 'supplier-debt', partyName: 'مورد', amount: '٤٠', createdBy: 'other', createdAt: 3 }
    ]
  }, { id: 'admin1', role: 'admin' });
  assert.equal(fake.get('ledgerMoves', 'a').amount, 100, 'الموجود لا يُكتب فوقه');
  assert.ok(fake.get('ledgerMoves', 'z'), 'الزائد لا يُحذف أبدًا');
  const b = fake.get('ledgerMoves', 'b');
  assert.equal(b.amount, 40);
  assert.equal(b.createdBy, 'admin1', 'القواعد تشترط الكاتب الحالي');
  assert.equal(b.restoredFromCreatedBy, 'other', 'الأصلي محفوظ');
});

test('حرجة2: مبيعات وردية فوق 500 تُقرأ كاملة لا قصّ صامت', async () => {
  const extra = {};
  for (let i = 0; i < 501; i++) {
    extra[`stores/main/sales/s${i}`] = { shiftId: 'shift1', total: 10, paymentMethod: 'نقدي', returned: false, deleted: false, date: i };
  }
  extra['stores/main/sales/old'] = { shiftId: 'shift1', total: 10, paymentMethod: 'نقدي', returned: false, deleted: 'true', date: 0 };
  const fake = makeFakeFirestore(seedStore(extra));
  const repo = loadRepository(fake);
  const sales = await repo.readShiftSales('shift1');
  assert.equal(sales.length, 501);
  assert.equal(sales.reduce((s, x) => s + x.total, 0), 5010);
});

test('حرجة3: مرتجع فاتورة محذوفة ناعمًا مرفوض إنشاءً ومعالجةً بلا مضاعفة مخزون', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/sale1': { invoiceNo: 1000, cashierId: 'cashier1', shiftId: 'shift1', total: 60, returned: false, deleted: 'true', items: [{ productId: 'cake', qty: 2, unitPrice: 30 }] }
  }));
  const repo = loadRepository(fake);
  await assert.rejects(
    repo.createReturnRequest({ cashierId: 'cashier1', saleId: 'sale1', items: [{ productId: 'cake', qty: 2 }] }, 'ret1'),
    /محذوفة/);
  // طلب قائم من قبل الحذف: المعالجة ترفض أيضًا.
  const fake2 = makeFakeFirestore(seedStore({
    'stores/main/sales/sale1': { invoiceNo: 1000, cashierId: 'cashier1', shiftId: 'shift1', total: 60, returned: false, deleted: true, items: [{ productId: 'cake', qty: 2, unitPrice: 30 }] },
    'stores/main/returnRequests/ret1': { cashierId: 'cashier1', saleId: 'sale1', status: 'pending', items: [{ productId: 'cake', qty: 2 }] }
  }));
  const repo2 = loadRepository(fake2);
  await assert.rejects(repo2.processReturnRequest('ret1'), /محذوفة/);
  assert.equal(fake2.get('products', 'cake').qty, 10, 'المخزون لا يتضاعف');
});

test('حرجة4: لقطة أوفلاين بسعر صفر أو تاريخ 1970 مرفوضة، والانحراف يُعلَّم للمدير', async () => {
  const mk = (snapshot, total) => {
    const fake = makeFakeFirestore(seedStore());
    const repo = loadRepository(fake);
    return { fake, repo, req: saleRequest(
      [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }], total,
      { tax: 0, offlineSnapshot: snapshot }) };
  };
  const now = Date.now();
  let c = mk({ soldAtMs: now, taxRate: 0, items: [{ productId: 'cake', qty: 1, unitPrice: 0 }] }, 0);
  await c.repo.createSaleRequest(c.req, 'op-zero');
  await assert.rejects(c.repo.processSaleRequest('op-zero'), /سعر|لقطة/);
  c = mk({ soldAtMs: 0, taxRate: 0, items: [{ productId: 'cake', qty: 1, unitPrice: 30 }] }, 30);
  await c.repo.createSaleRequest(c.req, 'op-1970');
  await assert.rejects(c.repo.processSaleRequest('op-1970'), /تاريخ|لقطة/);
  // سعر قديم مختلف عن المنيو الحالي: بيع مدفوع يكمل لكن معلَّم انحرافًا.
  c = mk({ soldAtMs: now - 86400000, taxRate: 0, items: [{ productId: 'cake', qty: 1, unitPrice: 25 }] }, 25);
  await c.repo.createSaleRequest(c.req, 'op-drift');
  await c.repo.processSaleRequest('op-drift');
  assert.equal(c.fake.get('sales', 'op-drift').offlineDeviation, true);
});

test('حرجة5: بيع معلّقة محجوزة لغيري مرفوض، وبيعها يحذفها داخل المعاملة', async () => {
  const now = Date.now();
  const parked = { name: 'طاولة 3', items: [{ productId: 'cake', qty: 1 }], deleted: false, createdById: 'other1', createdByName: 'زميل', resumedById: 'other1', resumedAtMs: now, date: now };
  let fake = makeFakeFirestore(seedStore({ 'stores/main/parkedOrders/p1': parked }));
  let repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }], 30,
    { parkedId: 'p1' }), 'op-parked-theirs');
  await assert.rejects(repo.processSaleRequest('op-parked-theirs'), /معلّقة|مرتين/);
  assert.ok(fake.get('parkedOrders', 'p1'), 'المعلّقة باقية عند الرفض');
  // محجوزة لي: البيع ينجح والمعلّقة تُحذف ذريًا معه.
  fake = makeFakeFirestore(seedStore({
    'stores/main/parkedOrders/p1': { ...parked, resumedById: 'cashier1' }
  }));
  repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }], 30,
    { parkedId: 'p1' }), 'op-parked-mine');
  await repo.processSaleRequest('op-parked-mine');
  assert.equal(fake.get('parkedOrders', 'p1'), undefined, 'حُذفت داخل معاملة البيع');
});

test('حرجة5ب: قواعد المعلّقة تسمح بحجز/حذف المحتجِز، والواجهة تقف عند فشل الحجز وأثناء البيع', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /resumedById/);
  const parked = rules.slice(rules.indexOf('match /parkedOrders'), rules.indexOf('match /customers'));
  assert.match(parked, /changedOnly\(\['resumedById', 'resumedAtMs', 'resumedByName'\]\)/);
  assert.match(parked, /allow delete:[\s\S]*resumedById/);
  const cashier = read('src/cashier.js');
  assert.match(cashier, /saleInProgress[\s\S]{0,200}resumeParkedInvoice|resumeParkedInvoice[\s\S]{0,400}saleInProgress/);
  assert.doesNotMatch(cashier, /تعذّر تأكيد حجز الفاتورة المعلّقة — قد يكون جهاز آخر استرجعها؛ تحقق قبل الدفع'\);\n    \}/);
});
