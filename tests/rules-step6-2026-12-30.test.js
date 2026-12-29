/* خطوة 6 (2026-12-30) — باقي بنود قواعد تقرير المرحلتين A/B:
   10 buyPrice لا تُكتب على منتج، 11 سقف رسوم توصيل 100000 كما
   العميل، 20 يتيمة مفتوحة فقط، 21 قفزة عدّاد بسقف العميل نفسه،
   23 حدود تحقق. بنود 8/9 ومعلّقة 20 قرار أبو موثق في القواعد.
   فحص نصي محلي للقواعد؛ الحكم التنفيذي محاكي CI. استعادة العميل
   سلوكية على Firestore وهمي وبيانات قديمة خارج الحدود. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const repoSrc = fs.readFileSync(path.join(root, 'src/collections-repository.js'), 'utf8');
const slice = (from, to) => rules.slice(rules.indexOf(from), rules.indexOf(to));

test('بند10: إنشاء منتج بـ buyPrice ممنوع، وتحديثها لقيمة جديدة ممنوع وبقاء القديمة/حذفها يمر', () => {
  const valid = slice('function validProduct(data)', 'function validProductUpdate');
  assert.match(valid, /!\('buyPrice' in data\)/);
  const update = slice('function validProductUpdate(data)', 'function validProductCost');
  assert.match(update, /data\.get\('buyPrice', o\.get\('buyPrice', 0\)\) == o\.get\('buyPrice', 0\)/);
  assert.doesNotMatch(update, /money\(data\.buyPrice\)/);
});

test('بند11: رسوم التوصيل بسقف 100000 في الإعدادات والطلب والفاتورة', () => {
  const settings = slice('function validSettings(data, old)', 'function validUser');
  assert.match(settings, /data\.deliveryFee <= 100000 \|\| data\.deliveryFee == old\.get\('deliveryFee', null\)/);
  assert.match(settings, /data\.deliveryZones\.size\(\) <= 30 \|\| data\.deliveryZones == old\.get\('deliveryZones', null\)/);
  const request = slice('function validRequest(data, storeId)', 'function requestItemsOk');
  assert.match(request, /data\.get\('deliveryFee', 0\) <= 100000/);
  const sale = slice('function validSale(data, storeId)', 'function validShift(data)');
  assert.match(sale, /data\.deliveryFee <= 100000/);
  // استعادة مدير لفاتورة قديمة برسوم أكبر تبقى بشكل الاستعادة.
  const shape = slice('function adminSaleShape(data)', 'function validSale(data, storeId)');
  assert.doesNotMatch(shape, /100000/);
});

test('بند20: وردية/مصروف يتيم يُقرأ مفتوحًا فقط، ووردية المالك كما هي', () => {
  const shifts = slice('match /shifts/{shiftId}', 'match /expenses/{expenseId}');
  assert.match(shifts, /resource\.data\.get\('status', ''\) == 'open'/);
  const expenses = slice('match /expenses/{expenseId}', 'match /parkedOrders/{orderId}');
  assert.match(expenses, /get\(docRef\('main', 'shifts', resource\.data\.shiftId\)\)\.data\.get\('status', ''\) == 'open'/);
});

test('بند21: قفزة العدّاد بسقف ceil القديم أو 1000 أو عدّاد إعدادات قديم', () => {
  const counter = slice('function validCounterSaleLink(storeId)', 'function validSaleRequestComplete');
  assert.match(counter, /math\.ceil\(oldNext\)/);
  assert.doesNotMatch(counter, /oldNext \+ 10000/);
  assert.doesNotMatch(counter, /oldNext < 1000/);
});

test('بند23: حدود فئات/مورّدين/مصروف/أحجام وإضافات وطلب استرجاع لمرتجعة قديمة', () => {
  const valid = slice('function validProduct(data)', 'function validProductUpdate');
  assert.match(valid, /data\.category\.size\(\) <= 100/);
  assert.match(valid, /data\.barcode\.size\(\) <= 64/);
  assert.match(valid, /data\.sizes\.size\(\) <= 50/);
  assert.match(valid, /data\.modifiers\.size\(\) <= 50/);
  const update = slice('function validProductUpdate(data)', 'function validProductCost');
  assert.match(update, /data\.sizes\.size\(\) <= 50/);
  assert.match(update, /data\.modifiers\.size\(\) <= 50/);
  const categories = slice('match /categories/{categoryId}', 'match /productCosts/{productId}');
  assert.match(categories, /name\.size\(\) <= 200/);
  const suppliers = slice('match /suppliers/{supplierId}', 'match /sales/{saleId}');
  assert.match(suppliers, /name\.size\(\) <= 200/);
  const expenses = slice('match /expenses/{expenseId}', 'match /parkedOrders/{orderId}');
  assert.match(expenses, /amount <= 100000000/);
  const returns = slice('match /returnRequests/{requestId}', 'match /returnAdjustments/{adjustmentId}');
  assert.match(returns, /!returnedLegacy\(get\(docRef\('main', 'sales',/);
});

test('بنود 8/9 ومعلّقة 20: حدّ موثق صراحة في رأس القواعد لا ادعاء إصلاح', () => {
  assert.match(rules, /boardListSale/);
  assert.match(rules, /قرار أبو/);
  assert.match(rules, /حفظ العميل من الكاشير/);
});

/* ---------- استعادة قديمة خارج الحدود الجديدة: قصّ/رفض قبل الكتابة ---------- */
function makeFake(seed) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? (Array.isArray(v) ? v.map(clone)
      : Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x !== 'function').map(([k, x]) => [k, clone(x)])))
    : v);
  const snap = ref => ({ exists: docs.has(ref.path), id: ref.id, ref, data: () => clone(docs.get(ref.path)) });
  const applySet = (ref, data, options) => docs.set(ref.path,
    { ...(options?.merge ? docs.get(ref.path) || {} : {}), ...clone(data) });
  function refFor(p) {
    const ref = {
      id: p.split('/').at(-1), path: p,
      async get() { return snap(ref); },
      async set(d, o) { applySet(ref, d, o); },
      async update(d) { if (!docs.has(p)) throw new Error('missing'); applySet(ref, d, { merge: true }); },
      async delete() { docs.delete(p); },
      collection(n) { return collFor(`${p}/${n}`); }
    };
    return ref;
  }
  function collFor(p) {
    const q = {
      where() { return q; }, orderBy() { return q; }, limit() { return q; }, limitToLast() { return q; },
      async get() {
        const prefix = `${p}/`;
        const found = [...docs.entries()].filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
          .map(([k, data]) => { const ref = refFor(k); return { id: ref.id, ref, exists: true, data: () => clone(data) }; });
        return { docs: found, size: found.length, empty: !found.length };
      },
      onSnapshot() { return () => {}; }
    };
    return { ...q, doc: id => refFor(`${p}/${id || 'auto'}`) };
  }
  const db = {
    collection: n => collFor(n),
    batch() {
      const ops = [];
      return {
        set(ref, d, o) { ops.push(() => applySet(ref, d, o)); },
        update(ref, d) { ops.push(() => applySet(ref, d, { merge: true })); },
        delete(ref) { ops.push(() => docs.delete(ref.path)); },
        async commit() { ops.forEach(op => op()); }
      };
    },
    async runTransaction(cb) {
      const writes = [];
      const tx = {
        async get(ref) { return snap(ref); },
        set(ref, d, o) { writes.push(() => applySet(ref, d, o)); },
        update(ref, d) { writes.push(() => applySet(ref, d, { merge: true })); },
        delete(ref) { writes.push(() => docs.delete(ref.path)); }
      };
      const r = await cb(tx); writes.forEach(w => w()); return r;
    }
  };
  return {
    docs,
    firebase: {
      firestore: Object.assign(() => db, {
        FieldValue: { serverTimestamp: () => ({ __ts: true }), delete: () => ({ __del: true }) },
        Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0, toMillis: () => ms }) }
      }),
      auth: () => ({ currentUser: { uid: 'admin1' } })
    },
    get: (c, id) => clone(docs.get(`stores/main/${c}/${id}`)),
    all(c) {
      const prefix = `stores/main/${c}/`;
      return [...docs.entries()].filter(([k]) => k.startsWith(prefix))
        .map(([k, d]) => ({ id: k.slice(prefix.length), ...clone(d) }));
    }
  };
}
function loadRepo(fake) {
  const ctx = { console, crypto: require('node:crypto').webcrypto, location: { search: '' }, URLSearchParams, firebase: fake.firebase };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(repoSrc, ctx);
  return ctx.MatgarCollections;
}
const seed = () => ({
  'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'admin', active: true },
  'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
  'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
  'stores/main/invoiceCounters/shift': { nextShiftNo: 2 },
  'stores/main/products/p1': { name: 'قهوة', qty: 10, sellPrice: 50, deleted: false }
});
const backup = extra => ({
  schemaVersion: 2, complete: true,
  products: [{ id: 'p9', name: 'شاي', qty: 3, sellPrice: 15, deleted: false, active: true }],
  sales: [{ id: 's9', invoiceNo: 1500, cashierId: 'admin1', items: [{ productId: 'p9', qty: 1 }], subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي', received: 15, returned: false, date: 10 }],
  settings: { storeName: 'مستعاد', taxRate: 0 },
  ...extra
});

test('استعادة قديمة: رسوم/مناطق/فئة/صنف خارج الحدود تُقصّ لحد العميل لا تفشل', async () => {
  const fake = makeFake(seed());
  const repo = loadRepo(fake);
  const zones = Array.from({ length: 35 }, (_, i) => ({ name: 'منطقة' + i, fee: 200000 }));
  await repo.restoreBackup(backup({
    products: [{
      id: 'p9', name: 'شاي', qty: 3, sellPrice: 15, deleted: false, active: true,
      category: 'ف'.repeat(150), barcode: '1'.repeat(90),
      sizes: Array.from({ length: 60 }, (_, i) => ({ name: 'حجم' + i, price: 10 })),
      modifiers: Array.from({ length: 60 }, (_, i) => ({ name: 'إضافة' + i, price: 1 }))
    }],
    categories: ['ف'.repeat(250)],
    suppliers: [{ id: 'sup1', name: 'م'.repeat(250), deleted: false }],
    settings: { storeName: 'مستعاد', taxRate: 0, deliveryFee: 500000, deliveryZones: zones }
  }), { id: 'admin1', role: 'admin' });
  const p = fake.get('products', 'p9');
  assert.equal(p.category.length, 100);
  assert.equal(p.barcode.length, 64);
  assert.equal(p.sizes.length, 50);
  assert.equal(p.modifiers.length, 50);
  assert.equal(fake.all('categories')[0].name.length, 200);
  assert.equal(fake.get('suppliers', 'sup1').name.length, 200);
  const s = fake.get('settings', 'main');
  assert.equal(s.deliveryFee, 100000);
  assert.equal(s.deliveryZones.length, 30);
  assert.equal(s.deliveryZones[0].fee, 100000);
});

test('استعادة قديمة: مصروف فوق سقف money يُرفض صراحة قبل أي كتابة', async () => {
  const fake = makeFake(seed());
  const repo = loadRepo(fake);
  const before = JSON.stringify([...fake.docs.entries()].sort());
  await assert.rejects(repo.restoreBackup(backup({
    expenses: [{ id: 'e1', amount: 100000001, deleted: false, date: 10 }]
  }), { id: 'admin1', role: 'admin' }), /مصروف.*خارج الحد/);
  assert.equal(JSON.stringify([...fake.docs.entries()].sort()), before);
});
