/* ح-5: طاولة صالة عالقة «مشغولة» للأبد لفاتورة قديمة بلا
   kitchenStatus — لا المطبخ يعرضها (فقط new/preparing/ready)
   ولا «تسليم القديم» يشملها، ولا تفاصيل الطاولة تحررها.
   الإصلاح: مسار مدير واضح يحرر الطاولة العالقة — زر في تفاصيل
   الطاولة + تنبيه في شاشة المطبخ — يكتب الانتقالات المتتابعة
   التي تسمح بها القواعد لفاتورة بلا حالة (تحضير ← جاهز ←
   تم التسليم)، بلا قفزة وبلا مساس بحماية المطبخ.
   ح-6: صنف بلا سعر (needsPrice + sellPrice: 0) يُباع مجانًا
   عبر استرجاع فاتورة معلّقة — الحارس الوحيد عند إضافة الصنف
   للسلة، وresumeParkedInvoice وconfirmSale والمعاملة بلا فحص.
   الإصلاح: فحص needsPrice/سعر صفر في الاسترجاع وفي تأكيد
   البيع وفي تسعير المعاملة، برسالة عربية تحدد الصنف.
   اختبارات سلوكية على بيانات قديمة ككاشير حقيقي، بلا محاكي
   قواعد محليًا وبلا Firestore حي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const app = read('src/app.js');
const cashier = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');
const rules = read('firestore.rules');

function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}
const U = loadUtils();

/* ---------- Firestore وهمي (نمط v59-legacy-types) ---------- */
function makeFakeFirestore(seed, uid = 'owner1') {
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

function loadRepo(fake) {
  const ctx = {
    console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase, TextEncoder
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  vm.runInContext(read('src/sale-calculator.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.MatgarCollections;
}

/* ---------- ح-5: الفاتورة القديمة بلا حالة ---------- */
// فاتورة صالة قديمة (بلا kitchenStatus أصلًا، بلا returned، بلا
// kitchenUpdatedAt) — كما وُجدت تاريخيًا قبل إضافة حالة المطبخ.
const OLD = Date.now() - 3 * 24 * 3600e3;
function stuckSale(overrides = {}) {
  return {
    id: 'sale-old', invoiceNo: 77, date: OLD,
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3' },
    items: [{ productId: 'p1', name: 'شاي', qty: 2, price: 10 }],
    total: 20, paymentMethod: 'نقدي', cashierId: 'owner1',
    ...overrides
  };
}

test('ح-5: فاتورة صالة قديمة بلا kitchenStatus تعلّق طاولتها مشغولة', () => {
  const options = U.tablePickerOptions([stuckSale()], [], ['طاولة 3']);
  const table = options.find(t => t.name === 'طاولة 3');
  assert.equal(table.status, 'busy', 'الطاولة مشغولة بالفاتورة القديمة');
  // والمطبخ لا يراها أصلًا — هذا هو العالق نفسه.
  const visible = [stuckSale()].filter(s => ['new', 'preparing', 'ready'].includes(s.kitchenStatus));
  assert.equal(visible.length, 0, 'بلا حالة لا تظهر في المطبخ');
  assert.equal(U.staleKitchenOrders([stuckSale()], Date.now()).length, 0,
    '«تسليم القديم» يستبعدها أيضًا');
});

test('ح-5: كشف العالق — بلا حالة أو حالة مجهولة فقط، والمسلَّم والمرتجع خارجها', () => {
  const sales = [
    stuckSale({ id: 'a' }),
    stuckSale({ id: 'b', kitchenStatus: 'مجهولة' }),
    stuckSale({ id: 'c', kitchenStatus: 'new' }),
    stuckSale({ id: 'd', kitchenStatus: 'served' }),
    stuckSale({ id: 'e', returned: true }),
    { id: 'f', invoiceNo: 78, date: OLD, items: [], total: 0,
      restaurantOrder: { orderType: 'takeaway', reference: '' } }
  ];
  const stuck = U.stuckTableSales(sales);
  assert.deepEqual(stuck.map(s => s.id), ['a', 'b'],
    'العالق فقط: بلا حالة أو حالة مجهولة، صالة، غير مرتجعة');
  assert.equal(U.isStuckKitchenSale(stuckSale()), true);
  assert.equal(U.isStuckKitchenSale(stuckSale({ kitchenStatus: 'ready' })), false);
  assert.equal(U.isStuckKitchenSale(stuckSale({ kitchenStatus: 'served' })), false);
});

test('ح-5: خطة تحرير العالق قانونية حسب القواعد — تحضير ثم جاهز ثم تم التسليم', () => {
  // مرآة فرع القواعد: بلا حالة ← «تحضير» فقط، وحالة مجهولة ← «تحضير» فقط.
  assert.match(rules, /!\('kitchenStatus' in resource\.data\) && request\.resource\.data\.kitchenStatus == 'preparing'/);
  assert.deepEqual(plain(U.kitchenStuckReleasePlan(undefined)), ['preparing', 'ready', 'served']);
  assert.deepEqual(plain(U.kitchenStuckReleasePlan('مجهولة')), ['preparing', 'ready', 'served']);
  assert.deepEqual(plain(U.kitchenStuckReleasePlan('ready')), [],
    'حالة معروفة ليست عالقة — مسارها العادي لا هذا');
  assert.deepEqual(plain(U.kitchenStuckReleasePlan('served')), []);
  // وضغطة المطبخ العادية نفسها لا تكتب «جديد» لفاتورة بلا حالة
  // (القواعد ترفض الهدف «جديد» أصلًا) — بل تبدأ من «تحضير».
  assert.deepEqual(plain(U.kitchenAdvancePlan(undefined, false)), ['preparing']);
  assert.deepEqual(plain(U.kitchenAdvancePlan(undefined, true)), ['preparing', 'ready', 'served']);
  assert.deepEqual(plain(U.kitchenAdvancePlan('new', false)), ['preparing'],
    'الحالة المعروفة كما هي بلا تغيير');
});

test('ح-5: تحرير العالق يحرر الطاولة — وبعد التسليم تظهر متاحة', () => {
  const sale = stuckSale();
  for (const step of U.kitchenStuckReleasePlan(sale.kitchenStatus)) sale.kitchenStatus = step;
  assert.equal(sale.kitchenStatus, 'served');
  const table = U.tablePickerOptions([sale], [], ['طاولة 3']).find(t => t.name === 'طاولة 3');
  assert.equal(table.status, 'free', 'بعد التسليم الطاولة متاحة');
});

test('ح-5: واجهة التحرير — زر مدير في تفاصيل الطاولة وتنبيه في المطبخ', () => {
  assert.match(app, /isStuckKitchenSale\(sale\)/,
    'تفاصيل الطاولة تفرّق العالق عن طلب المطبخ العادي');
  assert.match(app, /serveStuckTableSale/,
    'مسار تحرير العالق موجود في app.js');
  assert.match(app, /stuckTableSales\(operationalSalesList\(\)/,
    'شاشة المطبخ تنبّه المدير للعالق الذي لا يظهر في بطاقاتها');
  assert.match(app, /تسليم الطلب وتحرير الطاولة/,
    'زر التحرير بتسمية واضحة للمدير');
  // الحماية: التحرير للمدير فقط، وبتأكيد، وبالكتابة المتتابعة
  // نفسها (updateSaleKitchenStatus) لا بحذف أو كتابة مختصرة.
  const fnBody = app.slice(app.indexOf('async function serveStuckTableSale'));
  assert.match(fnBody, /role !== 'admin'/);
  assert.match(fnBody, /confirmInApp/);
  assert.match(fnBody, /updateSaleKitchenStatus/);
  assert.match(fnBody, /kitchenStuckReleasePlan/);
});

/* ---------- ح-6: صنف بلا سعر ---------- */
function products() {
  return [
    { id: 'p-free', name: 'صنف بلا سعر', sellPrice: 0, needsPrice: true, qty: 10, active: true },
    { id: 'p-zero', name: 'صنف صفر', sellPrice: 0, qty: 10, active: true },
    { id: 'p-ok', name: 'قهوة', sellPrice: 50, qty: 10, active: true },
    { id: 'p-size', name: 'عصير', sellPrice: 40, qty: 10, active: true,
      sizes: [{ name: 'كبير', price: 0 }, { name: 'صغير', price: 30 }], modifiers: [] }
  ];
}
const findProduct = id => products().find(p => String(p.id) === String(id));

test('ح-6: كشف سطور السعر صفر — needsPrice أو سعر سطر صفر، والصحيح يمر', () => {
  const bad = U.findZeroPriceSaleLines([
    { productId: 'p-free', name: 'صنف بلا سعر', price: 0, qty: 1 },
    { productId: 'p-zero', name: 'صنف صفر', price: 0, qty: 2 },
    { productId: 'p-ok', name: 'قهوة', price: 50, qty: 1 }
  ], findProduct);
  assert.deepEqual(plain(bad.map(b => b.name)), ['صنف بلا سعر', 'صنف صفر']);
  assert.equal(U.findZeroPriceSaleLines([
    { productId: 'p-ok', name: 'قهوة', price: 50, qty: 1 }
  ], findProduct).length, 0);
  // د-4: سطر بسعر مخزّن صفر لصنف سعره صحيح في المنيو لا يُرفض —
  // الحكم سعر لحظة التأكيد من المنيو الحالية، وإعادة التسعير
  // تفكّ المعلّقة (كان يُرفض حتى بعد تحديد السعر).
  assert.equal(U.findZeroPriceSaleLines([
    { productId: 'p-ok', name: 'قهوة', price: 0, qty: 1 }
  ], findProduct).length, 0);
  // الصنف الغائب من المنيو ليس من هذا الفحص (المعاملة ترفضه
  // برسالتها «غير موجود») — لا يمرر صامتًا ولا يرفض هنا.
  assert.equal(U.findZeroPriceSaleLines([
    { productId: 'p-gone', name: 'صنف محذوف', price: 0, qty: 1 }
  ], findProduct).length, 0);
});

test('ح-6: رسالة الرفض عربية وتحدد الصنف', () => {
  const msg = U.zeroPriceSaleMessage([
    { productId: 'p-free', name: 'صنف بلا سعر', price: 0, qty: 1 }
  ], findProduct);
  assert.match(msg, /صنف بلا سعر/);
  assert.match(msg, /سعر/);
  assert.match(msg, /إدارة المنتجات/);
  assert.equal(U.zeroPriceSaleMessage([
    { productId: 'p-ok', name: 'قهوة', price: 50, qty: 1 }
  ], findProduct), '');
});

test('ح-6: واجهة الرفض — الاسترجاع وتأكيد البيع يفحصان قبل لمس السلة', () => {
  const resumeBody = cashier.slice(cashier.indexOf('async function resumeParkedInvoice'));
  assert.match(resumeBody, /findZeroPriceSaleLines/,
    'استرجاع الفاتورة المعلّقة يفحص needsPrice/سعر صفر');
  assert.match(resumeBody, /zeroPriceSaleMessage/);
  const confirmBody = cashier.slice(cashier.indexOf('async function confirmSale('));
  assert.match(confirmBody, /findZeroPriceSaleLines/,
    'تأكيد البيع يفحص السلة قبل الحفظ');
  // الفحص قبل setSaleInProgress حتى لا يعلق الزر عند الرفض.
  assert.ok(confirmBody.indexOf('findZeroPriceSaleLines') < confirmBody.indexOf('setSaleInProgress(true)'),
    'فحص السعر الصفري قبل بدء الحفظ');
  // الحارس القديم عند إضافة الصنف استُبدل بفحص السعر الحي
  // (د-4): علم needsPrice القديم كان يمنع إضافة صنف مسعّر.
  assert.match(cashier, /livePrice === null \|\| livePrice <= 0/);
});

test('ح-6: المعاملة ترفض بيع صنف بلا سعر — بلا فاتورة وبلا خصم مخزون', async () => {
  const fake = makeFakeFirestore({
    'stores/main/users/owner1': { name: 'صاحب المحل', username: 'owner', role: 'admin', activeShiftId: 'shift-legacy' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1001 },
    'stores/main/products/p-free': { name: 'صنف بلا سعر', qty: 10, sellPrice: 0, needsPrice: true, active: true },
    'stores/main/shifts/shift-legacy': { shiftNo: 7, status: 'open', openedAt: Date.now() - 3600e3, openedById: 'owner1', openingCash: 0 }
  });
  const repo = loadRepo(fake);
  const payload = {
    cashierId: 'owner1', cashierName: 'صاحب المحل', shiftId: 'shift-legacy',
    items: [{ productId: 'p-free', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
    subtotal: 0, discount: 0, tax: 0, total: 0, paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 0 }], cashReceived: 0, received: 0, walletBalance: 0,
    restaurantOrder: { orderType: 'takeaway', reference: '' },
    customer: { name: '', phone: '', address: '' }, deliveryFee: 0
  };
  await repo.createSaleRequest(payload, 'op-h6-free');
  await assert.rejects(repo.processSaleRequest('op-h6-free'), /صنف بلا سعر/,
    'المعاملة ترفض برسالة تحدد الصنف');
  assert.equal(fake.all('sales').length, 0, 'بلا فاتورة للبيع المرفوض');
  assert.equal(fake.get('products', 'p-free').qty, 10, 'المخزون لم يُخصم');
});

test('ح-6: المعاملة ترفض حجمًا بسعر صفر حتى لو سعر الصنف الأساسي صحيح', async () => {
  const fake = makeFakeFirestore({
    'stores/main/users/owner1': { name: 'صاحب المحل', username: 'owner', role: 'admin', activeShiftId: 'shift-legacy' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1001 },
    'stores/main/products/p-size': { name: 'عصير', qty: 10, sellPrice: 40, active: true,
      sizes: [{ name: 'كبير', price: 0 }, { name: 'صغير', price: 30 }], modifiers: [] },
    'stores/main/shifts/shift-legacy': { shiftNo: 7, status: 'open', openedAt: Date.now() - 3600e3, openedById: 'owner1', openingCash: 0 }
  });
  const repo = loadRepo(fake);
  const payload = {
    cashierId: 'owner1', cashierName: 'صاحب المحل', shiftId: 'shift-legacy',
    items: [{ productId: 'p-size', qty: 1, size: 'كبير', modifiers: [], lineDiscount: 0 }],
    subtotal: 0, discount: 0, tax: 0, total: 0, paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 0 }], cashReceived: 0, received: 0, walletBalance: 0,
    restaurantOrder: { orderType: 'takeaway', reference: '' },
    customer: { name: '', phone: '', address: '' }, deliveryFee: 0
  };
  await repo.createSaleRequest(payload, 'op-h6-size');
  await assert.rejects(repo.processSaleRequest('op-h6-size'), /عصير/,
    'حجم بسعر صفر يُرفض برسالة تحدد الصنف');
  assert.equal(fake.all('sales').length, 0);
});

test('ح-6: ضابط — صنف بسعر صحيح يُباع كما كان (بلا كسر للبيع العادي)', async () => {
  const fake = makeFakeFirestore({
    'stores/main/users/owner1': { name: 'صاحب المحل', username: 'owner', role: 'admin', activeShiftId: 'shift-legacy' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1001 },
    'stores/main/products/p-ok': { name: 'قهوة', qty: 10, sellPrice: 50, active: true },
    'stores/main/shifts/shift-legacy': { shiftNo: 7, status: 'open', openedAt: Date.now() - 3600e3, openedById: 'owner1', openingCash: 0 }
  });
  const repo = loadRepo(fake);
  const payload = {
    cashierId: 'owner1', cashierName: 'صاحب المحل', shiftId: 'shift-legacy',
    items: [{ productId: 'p-ok', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
    subtotal: 50, discount: 0, tax: 0, total: 50, paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 50 }], cashReceived: 50, received: 50, walletBalance: 0,
    restaurantOrder: { orderType: 'takeaway', reference: '' },
    customer: { name: '', phone: '', address: '' }, deliveryFee: 0
  };
  await repo.createSaleRequest(payload, 'op-h6-ok');
  const result = await repo.processSaleRequest('op-h6-ok');
  assert.equal(fake.all('sales').length, 1, 'البيع الصحيح يتم');
  assert.equal(fake.get('sales', result.saleId).total, 50);
  assert.equal(fake.get('products', 'p-ok').qty, 9);
});
