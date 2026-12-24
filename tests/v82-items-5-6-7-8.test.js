/* فحص v82 — بنود 5/6/7/8 (2026-12-24).
   كل بند باختبار سلوكي يفشل قبل الإصلاح وينجح بعده، على بيانات
   قديمة/ناقصة/خاطئة النوع وبكاشير حقيقي، بلا Firestore حي:
   - 5) استرجاع معلّقة بعد تغيّر السعر + لا حذف قبل نجاح البيع.
   - 6) إغلاق وردية من نسخة محلية: إعادة قراءة مبيعات الخادم لحظة الإغلاق.
   - 7) دور manager مدير في كل مسارات المعاملات لا الكاشير فقط.
   - 8) استرجاع فاتورة قديمة: returned نصي / shiftNo نصي / بلا invoiceNo.
   القواعد تُحاكى بمرايا دقيقة لشروطها (نمط v59)؛ محاكي GitHub
   هو الحكم التنفيذي للقواعد لاحقًا (بلا Java محليًا). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');
const repoSrc = read('src/collections-repository.js');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const utilsSrc = read('src/shared-utils.js');

const ts = ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms });
const NOW = Date.now();

function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}

/* ---------- مستودع وهمي (نمط v59-legacy-types: معاملة بكتابة مؤجلة) ---------- */
function toMs(value) {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (value.seconds === 'number') return value.seconds * 1000;
  }
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}
function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const denyPaths = new Set();
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    if (denyPaths.has(ref.path)) {
      throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
    }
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
  function matches(fieldValue, op, value) {
    if (op === 'in') return Array.isArray(value) && value.includes(fieldValue);
    if (op === '==') return fieldValue === value || (toMs(fieldValue) === toMs(value)
      && Number.isFinite(toMs(fieldValue)) && Number.isFinite(toMs(value)));
    const a = toMs(fieldValue);
    const b = toMs(value);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (op === '>=') return a >= b;
    if (op === '<=') return a <= b;
    if (op === '>') return a > b;
    if (op === '<') return a < b;
    return fieldValue === value;
  }
  function collectionFor(pathName) {
    let filters = [];
    let orderField = null;
    let limitCount = Infinity;
    const query = {
      where(field, op, value) { filters.push([field, op, value]); return query; },
      orderBy(field) { orderField = field; return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, op, value]) => matches(item.data[field], op, value)))
          .filter(item => orderField === null || item.data[orderField] !== undefined)
          .sort((a, b) => {
            if (orderField === null) return 0;
            return toMs(b.data[orderField]) - toMs(a.data[orderField]);
          })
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
    denyPaths,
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

function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/users/mgr1': { name: 'مدير قديم', username: 'mgr1', role: 'manager', active: true, activeShiftId: 'shiftM' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 5, lastShiftId: 'shift1', lastCashierId: 'cashier1' },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/productCosts/cake': { buyPrice: 12 },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    'stores/main/shifts/shiftM': { shiftNo: 2, status: 'open', openedAt: 1, openedById: 'mgr1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}

/* مقطع دالة من مصدر (للتأكد أن الربط في مكانه لا في تعليق).
   الإغلاق سطر وحده بمسافة بادئة الدالة نفسها: col-0 في cashier.js،
   مسافتان داخل IIFE المستودع. */
function fnBody(src, name, indent) {
  const start = src.indexOf('function ' + name);
  if (start < 0) return '';
  const close = indent === 0 ? '\n}\n' : '\n  }\n';
  const end = src.indexOf(close, start);
  if (end < 0) return '';
  return src.slice(start, end + close.length);
}

/* ---------- 5) سعر السطر الحالي من مستند المنتج ---------- */
test('5) currentSaleLinePrice: أساسي + حجم + إضافات من المنيو الحالية', () => {
  const U = loadUtils();
  const product = {
    id: 'tea', name: 'شاي', sellPrice: 10, deleted: false,
    sizes: [{ name: 'كبير', price: 15, factor: 1 }],
    modifiers: [{ name: 'نعناع', price: 2 }]
  };
  assert.equal(U.currentSaleLinePrice({ productId: 'tea', size: '', modifiers: [] }, product), 10);
  assert.equal(U.currentSaleLinePrice({ productId: 'tea', size: 'كبير', modifiers: [{ name: 'نعناع', price: 99 }] }, product), 17,
    'سعر الإضافة المخزّن في المعلّقة (99) لا يُستخدم — سعر المنيو الحالي (2) هو الصحيح');
  assert.equal(U.currentSaleLinePrice({ productId: 'tea', size: 'وسط', modifiers: [] }, product), null, 'حجم حُذف من المنيو لا يُسعَّر');
  assert.equal(U.currentSaleLinePrice({ productId: 'tea', size: '', modifiers: [{ name: 'لبن', price: 3 }] }, product), null, 'إضافة حُذفت لا تُسعَّر');
  assert.equal(U.currentSaleLinePrice({ productId: 'tea' }, null), null, 'منتج غائب لا يُسعَّر');
  // د-4: علامة needsPrice قديمة لا تسمّم السعر — سعر حي صالح
  // يُسعَّر، وبلا سعر حي يُرفض.
  assert.equal(U.currentSaleLinePrice({ productId: 'tea' }, { ...product, needsPrice: true }), 10, 'علامة قديمة مع سعر صالح لا تمنع البيع');
  // د-4: سعر صفر حي يُرجع 0 من الدالة (رقم صالح) — والرفض عند
  // الكاشير (livePrice <= 0) لا في الدالة.
  assert.equal(U.currentSaleLinePrice({ productId: 'tea' }, { ...product, sellPrice: 0, needsPrice: true }), 0, 'علامة قديمة مع سعر صفر حي تُرجع صفرًا');
  // دفعة C م-1: سعر نصي/عربي قديم يُسعَّر بقيمته؛ غير المقروء وحده null.
  assert.equal(U.currentSaleLinePrice({ productId: 'tea' }, { ...product, sellPrice: '10' }), 10, 'سعر نصي قديم يُسعَّر بقيمته');
  assert.equal(U.currentSaleLinePrice({ productId: 'tea' }, { ...product, sellPrice: '١٠' }), 10, 'سعر عربي قديم يُسعَّر بقيمته');
  assert.equal(U.currentSaleLinePrice({ productId: 'tea' }, { ...product, sellPrice: 'abc' }), null, 'سعر غير مقروء لا يُسعَّر');
});

test('5) parkedPriceDrift: فرق سعري فقط، بلا إنذار كاذب على نصي مساوٍ', () => {
  const U = loadUtils();
  const products = {
    tea: { id: 'tea', name: 'شاي', sellPrice: 12, deleted: false, sizes: [], modifiers: [] },
    cake: { id: 'cake', name: 'كيك', sellPrice: 30, deleted: false, sizes: [{ name: 'كبير', price: 40 }], modifiers: [] }
  };
  const find = id => products[id];
  // سعر المعلّقة 10 والمنيو 12: فرق. سعر نصي '30' يساوي 30 رقميًا: بلا فرق.
  const drift = U.parkedPriceDrift([
    { productId: 'tea', name: 'شاي', price: 10, qty: 2 },
    { productId: 'cake', name: 'كيك', price: '30', qty: 1 }
  ], find);
  assert.equal(drift.length, 1);
  assert.equal(drift[0].name, 'شاي');
  assert.equal(drift[0].storedPrice, 10);
  assert.equal(drift[0].currentPrice, 12);
  // حجم حُذف من المنيو بعد التعليق: سعره الحالي null لا رقمًا قديمًا.
  const drift2 = U.parkedPriceDrift([
    { productId: 'cake', name: 'كيك', price: 40, qty: 1, size: 'وسط' }
  ], find);
  assert.equal(drift2.length, 1);
  assert.equal(drift2[0].currentPrice, null);
  assert.equal(U.parkedPriceDrift([], find).length, 0);
});

test('5) الاسترجاع لا يحذف المعلّقة قبل نجاح البيع، ويحذفها بعده', () => {
  const body = fnBody(cashierSrc, 'resumeParkedInvoice', 0);
  assert.ok(body.length > 0, 'resumeParkedInvoice موجودة');
  assert.doesNotMatch(body, /order\.deleted = true/, 'الاسترجاع نفسه لا يعلّم المعلّقة محذوفة');
  assert.match(body, /parkedPriceDrift/, 'الاسترجاع يفحص فرق الأسعار مع المنيو الحالية قبل بناء السلة');
  assert.match(body, /resumedParkedId/, 'الاسترجاع يسجّل المعلّقة المفتوحة في السلة بدل حذفها');
  // الحذف بعد البيع فقط: في مسار نجاح تأكيد البيع لا في الاسترجاع.
  assert.match(cashierSrc, /deleteParkedAfterSale|completedParkedId/, 'حذف المعلّقة مربوط بنجاح البيع');
  const confirmBody = cashierSrc.slice(cashierSrc.indexOf('async function confirmSale('));
  assert.match(confirmBody, /completedParkedId/, 'تأكيد البيع يحذف المعلّقة بعد نجاحه');
  // المعلّقة المفتوحة تظهر ولا تُسترجع مرتين ولا تُحذف خطأً أثناء بيعها.
  assert.match(cashierSrc, /مفتوحة في السلة/, 'المعلّقة المفتوحة في السلة معلَمة في القائمة');
  assert.match(cashierSrc, /مفتوحة في السلة حاليًا|مفتوحة في السلة/, 'إعادة استرجاع المعلّقة المفتوحة مرفوضة برسالة');
});

/* ---------- 6) دمج مبيعات الخادم لحظة الإغلاق ---------- */
test('6) mergeShiftSales: مبيعات الخادم الطازجة تحل محل نسخة الوردية المحلية', () => {
  const U = loadUtils();
  const local = [
    { id: 'a', shiftId: 'sh1', total: 100, returned: false },
    { id: 'b', shiftId: 'sh1', total: 50, returned: false },
    { id: 'c', shiftId: 'sh2', total: 70, returned: false }
  ];
  // الخادم: a مرتجعة الآن، وb غير موجودة (حُذفت/نُقلت)، وd جديدة من جهاز آخر.
  const fresh = [
    { id: 'a', shiftId: 'sh1', total: 100, returned: true },
    { id: 'd', shiftId: 'sh1', total: 200, returned: false }
  ];
  const merged = U.mergeShiftSales(local, fresh, 'sh1');
  assert.deepEqual([...merged.map(s => s.id)].sort(), ['a', 'c', 'd'], 'b المحلية القديمة تسقط، وc لوردية أخرى تبقى');
  assert.equal(merged.find(s => s.id === 'a').returned, true, 'حالة الخادم الطازجة هي المعتمدة');
  assert.equal(U.mergeShiftSales(local, [], 'sh1').length, 1, 'خادم بلا مبيعات للوردية يصفّر نسختها لا يبقي قديمها');
});

test('6) readShiftSales تقرأ مبيعات وردية من الخادم', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/s1': { invoiceNo: 1000, cashierId: 'cashier1', total: 100, returned: false, shiftId: 'shift1', createdAt: ts(NOW) },
    'stores/main/sales/s2': { invoiceNo: 1001, cashierId: 'cashier1', total: 50, returned: false, shiftId: 'shift1', createdAt: ts(NOW) },
    'stores/main/sales/s3': { invoiceNo: 1002, cashierId: 'cashier1', total: 70, returned: false, shiftId: 'shiftM', createdAt: ts(NOW) }
  }), 'cashier1');
  const repo = loadRepository(fake);
  assert.equal(typeof repo.readShiftSales, 'function', 'readShiftSales مصدَّرة من المستودع');
  const sales = await repo.readShiftSales('shift1');
  assert.deepEqual([...sales.map(s => s.id)].sort(), ['s1', 's2'], 'مبيعات الوردية وحدها');
});

test('6) الإغلاق يجدّد مبيعات الخادم قبل حساب المتوقع', () => {
  assert.match(appSrc, /async function refreshShiftSales/, 'refreshShiftSales موجودة في app.js');
  const closeBody = appSrc.slice(appSrc.indexOf("getElementById('closeShiftBtn')"));
  const refreshAt = closeBody.indexOf('refreshShiftSales(shift)');
  const summaryAt = closeBody.indexOf('shiftCloseSummary(shift,');
  assert.ok(refreshAt > 0 && summaryAt > refreshAt, 'زر الإغلاق يجدّد المبيعات قبل ملخص الإغلاق');
  assert.match(appSrc, /تعذّر تجديد مبيعات الوردية/, 'فشل التجديد يمنع الإغلاق الأعمى على نسخة قديمة');
  assert.ok(appSrc.indexOf('refreshShiftSales(shift)', appSrc.indexOf('async function openShiftManager')) > 0,
    'فتح مدير الوردية يجدّد المبيعات أيضًا');
  assert.ok(appSrc.indexOf('refreshShiftSales', appSrc.indexOf('async function closeOtherCashierShift')) > 0,
    'إغلاق مدير لوردية غيره يجدّد مبيعاتها أيضًا');
});

/* ---------- 7) دور manager مدير في كل مسارات المعاملات ---------- */
test('7) حركة مخزون يدوية بيد مدير role:manager تنجح', async () => {
  const fake = makeFakeFirestore(seedStore(), 'mgr1');
  const repo = loadRepository(fake);
  const result = await repo.createStockMove({ productId: 'cake', productName: 'كيك', type: 'in', qty: 2, reason: 'توريد' });
  assert.equal(result.newQty, 12);
  assert.equal(fake.get('products', 'cake').qty, 12);
  assert.equal(fake.all('stockMoves').length, 1);
});

test('7) أمر شراء وجرد بيد مدير role:manager ينجحان', async () => {
  const fake = makeFakeFirestore(seedStore(), 'mgr1');
  const repo = loadRepository(fake);
  const order = await repo.savePurchaseOrder({ supplierName: 'مورد قديم', items: [{ productId: 'cake', qty: 2, unitCost: 12 }] });
  assert.ok(order && order.id, 'أمر الشراء حُفظ');
  assert.equal(fake.all('purchaseOrders').length, 1);
  const count = await repo.createStockCount({ counted: { cake: 9 } });
  assert.ok(count && count.id, 'جلسة الجرد أُنشئت');
  assert.equal(fake.all('stockCounts').length, 1);
});

test('7) ترحيل التكلفة بيد مدير role:manager ينجح', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/p-old2': { name: 'قهوة قديمة', qty: 5, sellPrice: 25, buyPrice: 20, deleted: false }
  }), 'mgr1');
  const repo = loadRepository(fake);
  const result = await repo.migrateProductCosts();
  assert.ok((result.migratedIds || []).includes('p-old2'), 'تكلفة الصنف القديم رُحّلت');
  assert.equal(fake.get('productCosts', 'p-old2').buyPrice, 20);
});

test('7) قراءة دخول بدور نصي قديم «كاشير» تُنطَّق كاشيرًا لا مديرًا', async () => {
  const recent = NOW - 1000;
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/cashier2': { name: 'كاشير آخر', username: 'cashier2', role: 'cashier', active: true, activeShiftId: 'shift2' },
    'stores/main/shifts/shift2': { shiftNo: 3, status: 'open', openedAt: recent, openedById: 'cashier2', openingCash: 0, deleted: false, totalSales: 70, cashSales: 70, cardSales: 0, walletSales: 0, salesCount: 1 },
    'stores/main/sales/sale-own': { invoiceNo: 1000, cashierId: 'cashier1', total: 100, returned: false, shiftId: 'shift1', date: recent, createdAt: ts(recent) },
    'stores/main/sales/sale-other': { invoiceNo: 1001, cashierId: 'cashier2', total: 70, returned: false, shiftId: 'shift2', date: recent, createdAt: ts(recent) }
  }), 'cashier1');
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'cashier1', role: 'كاشير' });
  assert.deepEqual([...state.sales.map(s => s.id)], ['sale-own'], 'كاشير نصي يرى فواتيره وحدها لا فواتير زميله');
  assert.deepEqual([...state.users.map(u => u.id)], ['cashier1'], 'كاشير نصي يرى سجله وحده لا كل المستخدمين');
  assert.deepEqual([...state.suppliers], [], 'كاشير نصي بلا موردين');
  assert.deepEqual([...state.productCosts], [], 'كاشير نصي بلا تكلفة سرية');
});

test('7) لا مقارنة دور خام في المستودع — التطبيع وحده يحكم', () => {
  const codeLines = repoSrc.split('\n')
    .filter(line => !line.trim().startsWith('//') && !line.trim().startsWith('*'));
  const code = codeLines.join('\n');
  assert.doesNotMatch(code, /\.role\s*===\s*'(admin|cashier)'/, 'لا role === admin/cashier خام');
  assert.doesNotMatch(code, /\.role\s*!==\s*'(admin|cashier)'/, 'لا role !== admin/cashier خام');
  assert.match(code, /normalizeRole\(userSnap\.data\(\)\.role\) !== 'admin'/, 'فحوص المدير في المعاملات مطبَّعة');
  assert.match(code, /normalizeRole\(currentUser && currentUser\.role\) === 'cashier'/, 'فحوص الكاشير في القراءات مطبَّعة');
});

/* ---------- 8) تسامح قديم في قيد ح-3 والاسترجاع كله ---------- */
// مرايا دقيقة لشروط القواعد المعدلة (oldNum/flagOn كما في firestore.rules).
function rulesOldNum(data, key) {
  const v = data == null ? 0 : data[key];
  if (typeof v === 'number') return v;
  return (typeof v === 'string' && /^-?[0-9]+(\.[0-9]+)?$/.test(v)) ? parseFloat(v) : 0;
}
function rulesFlagOn(v) {
  return v === true || v === 1 || (typeof v === 'string' && ['true', '1'].includes(v.trim().toLowerCase()));
}
test('8) مرآة فرع الاسترجاع: returned نصي «false» غير مرتجعة', () => {
  const allowed = resource => !rulesFlagOn(resource == null ? false : resource.returned);
  assert.equal(allowed({ returned: 'false' }), true, 'نص false يمر كما يمر false المنطقي');
  assert.equal(allowed({ returned: false }), true);
  assert.equal(allowed({}), true, 'فاتورة بلا returned تُعامل غير مرتجعة');
  assert.equal(allowed({ returned: 'true' }), false, 'نص true مرتجعة فعلًا فتُرفض');
  assert.equal(allowed({ returned: true }), false);
  assert.match(rules, /!flagOn\(resource\.data\.get\('returned', false\)\)\s*&&\s*request\.resource\.data\.returned == true/,
    'فرع الاسترجاع في القواعد يستخدم flagOn لا == false الصارمة');
  assert.doesNotMatch(rules, /\(\!\(\'returned\' in resource\.data\) \|\| resource\.data\.returned == false\)/,
    'الشرط الصارم القديم زال من فرع الاسترجاع');
});

test('8) مرآة ح-3: رقم فاتورة نصي أو غائب يطابق القيد', () => {
  const matches = (dInvoiceNo, sale) => dInvoiceNo === rulesOldNum(sale, 'invoiceNo');
  assert.equal(matches(1005, { invoiceNo: '1005' }), true, 'فاتورة برقم نصي «1005» تطابق قيدًا برقم 1005');
  assert.equal(matches(1005, { invoiceNo: 1005 }), true);
  assert.equal(matches(0, {}), true, 'فاتورة بلا invoiceNo تطابق قيدًا بصفر');
  assert.equal(matches(1005, { invoiceNo: 1006 }), false, 'رقم مختلف ما زال مرفوضًا');
  assert.equal(matches(1005, { invoiceNo: 'abc' }), false, 'رقم غير رقمي لا يُخترع له تطابق');
  assert.match(rules, /d\.invoiceNo == oldNum\(sale, 'invoiceNo'\)/,
    'قيد ح-3 يقارن رقم الفاتورة بـ oldNum لا بالمساواة الصارمة');
  // قيد المراجعة نفسه: تفاصيل الفاتورة برقم مطبَّع تطابق فاتورة برقم نصي.
  const auditMatches = (detailsInvoiceNo, sale) =>
    rulesOldNum({ invoiceNo: detailsInvoiceNo }, 'invoiceNo') === rulesOldNum(sale, 'invoiceNo');
  assert.equal(auditMatches(1005, { invoiceNo: '1005' }), true);
  assert.equal(auditMatches(undefined, {}), true);
  assert.match(rules, /oldNum\(d\.details, 'invoiceNo'\) == oldNum\(sale, 'invoiceNo'\)/,
    'قيد المراجعة يقارن رقم الفاتورة بـ oldNum من الطرفين');
});

test('8) مرآة ح-3: رقم وردية نصي «5» لا يقتل القيد', () => {
  // (shiftId == '' || !exists || !(shift.shiftNo is int) || d.shiftNo == shift.shiftNo)
  const shiftOk = (shiftId, shiftExists, shift, dShiftNo) =>
    shiftId === '' || !shiftExists || !(Number.isInteger(shift && shift.shiftNo)) || dShiftNo === shift.shiftNo;
  assert.equal(shiftOk('sh1', true, { shiftNo: '5' }, null), true, 'وردية برقم نصي «5» تمر بلا مقارنة رقمية');
  assert.equal(shiftOk('sh1', true, { shiftNo: 5 }, 5), true);
  assert.equal(shiftOk('sh1', true, { shiftNo: 5 }, 6), false, 'رقم وردية رقمي مختلف ما زال مرفوضًا');
  assert.equal(shiftOk('sh1', false, null, null), true, 'وردية غائبة تمر');
  assert.match(rules, /!\(shift\.get\('shiftNo', null\) is int\) \|\| d\.shiftNo == shift\.shiftNo/,
    'حارس رقم الوردية النصي باقٍ في ح-3');
});

test('8) العميل يطبّع رقم الفاتورة القديم قبل كتابة القيد والمراجعة', () => {
  const body = fnBody(repoSrc, 'processReturnRequest', 2);
  assert.ok(body.length > 0, 'processReturnRequest موجودة');
  assert.match(body, /legacyInvoiceNo\(sale\.invoiceNo\)/, 'رقم الفاتورة يُطبَّع قبل كتابة القيد');
  assert.match(body, /invoiceNo: legacyInvoiceNo\(sale\.invoiceNo\)/, 'القيد يحمل الرقم المطبَّع لا undefined');
  assert.doesNotMatch(body, /invoiceNo: sale\.invoiceNo,/, 'لا كتابة خام لرقم فاتورة قد يكون غائبًا');
  const U = loadUtils();
  assert.equal(typeof U.legacyInvoiceNo, 'undefined', 'التطبيع دالة مستودع داخلية لا أداة عامة');
});

test('8) استرجاع فاتورة قديمة كاملًا: بلا invoiceNo وreturned نصي ووردية مغلقة برقم نصي', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/shifts/shiftLegacy': { shiftNo: '5', status: 'closed', openedAt: 1, closedAt: 2, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 30, cashSales: 30, cardSales: 0, walletSales: 0, salesCount: 1 },
    'stores/main/sales/saleLegacy': {
      cashierId: 'cashier1', cashierName: 'كاشير',
      items: [{ productId: 'cake', qty: 1 }], subtotal: 30, discount: 0, tax: 0,
      total: 30, paymentMethod: 'نقدي', received: 30, change: 0,
      returned: 'false', shiftId: 'shiftLegacy', createdAt: ts(NOW)
    },
    'stores/main/returnRequests/retLegacy': { cashierId: 'cashier1', saleId: 'saleLegacy', status: 'pending', items: [{ productId: 'cake', qty: 1 }] }
  }), 'cashier1');
  const repo = loadRepository(fake);
  const result = await repo.processReturnRequest('retLegacy');
  assert.equal(result.status, 'completed');
  assert.equal(fake.get('sales', 'saleLegacy').returned, true, 'الفاتورة عُلّمت مرتجعة');
  const adjustment = fake.get('returnAdjustments', 'saleLegacy_return');
  assert.ok(adjustment, 'قيد المردود سُجّل رغم الوردية المغلقة');
  assert.equal(adjustment.invoiceNo, 0, 'فاتورة بلا رقم تُقيَّد بصفر لا بـ undefined');
  assert.equal(adjustment.shiftNo, null, 'رقم وردية نصي «5» يُقيَّد null لا نصًا');
  assert.equal(adjustment.total, 30);
  assert.equal(adjustment.cash, 30);
  const audit = fake.get('auditLog', 'saleLegacy_return');
  assert.equal(audit.details.invoiceNo, 0, 'قيد المراجعة يحمل الرقم المطبَّع نفسه');
  assert.equal(fake.get('products', 'cake').qty, 11, 'المخزون رُجع');
});
