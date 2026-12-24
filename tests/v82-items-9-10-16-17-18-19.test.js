/* فحص v82 — بنود 9/10/16/17/18/19 (2026-12-24).
   كل بند باختبار سلوكي يفشل قبل الإصلاح وينجح بعده، على بيانات
   قديمة/ناقصة/خاطئة النوع وبكاشير حقيقي، بلا Firestore حي:
   - 9) تعديل السلة أثناء مزامنة أوفلاين/بيع حي بلا حارس، والاستعادة بعدها.
   - 10) فرع already-returned ميت، وإعادة استرجاع مكتمل تضاعف المخزون محليًا.
   - 16) الجرد يُسقط سطور الوصفات بصمت؛ وكلها وصفات = فشل مضلل.
   - 17) مخزون سالب يُخفى صفرًا، وحفظ/تطبيع يُصفّره بصمت بلا أثر.
   - 18) تسوية جرد على رصيد سالب تُقدَّم كفائض؛ وعدّ سالب قديم يُصفَّر سحابيًا ويُعاد سالبًا محليًا.
   - 19) سطر شراء قديم بلا productId قد يُنسب لأول صنف أبجديًا؛ وسطر بلا كمية يُحذف بصمت.
   القواعد تُحاكى بمرايا دقيقة لشروطها (نمط v59)؛ محاكي GitHub
   هو الحكم التنفيذي للقواعد لاحقًا (بلا Java محليًا). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');
const utilsSrc = read('src/shared-utils.js');

function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(utilsSrc, context);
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
  vm.runInContext(utilsSrc, ctx);
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(repoSrc, ctx);
  return ctx.MatgarCollections;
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
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, deliveryFees: 0, salesCount: 0 },
    ...extra
  };
}

/* مقطع دالة من مصدر (للتأكد أن الربط في مكانه لا في تعليق).
   الإغلاق سطر وحده بمسافة بادئة الدالة نفسها: col-0 في app.js. */
function fnBody(src, name) {
  const start = src.indexOf('function ' + name);
  if (start < 0) throw new Error('function ' + name + ' not found');
  const end = src.indexOf('\n}\n', start);
  if (end < 0) throw new Error('function ' + name + ' has no col-0 close');
  return src.slice(start, end + '\n}\n'.length);
}

/* عنصر DOM وهمي: addEventListener يلتقط المعالجات لاستدعائها في الاختبار. */
function makeElement(id) {
  const handlers = {};
  const el = {
    id, value: '', textContent: '', disabled: false,
    style: { display: '' },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null,
    addEventListener(type, fn) { (handlers[type] = handlers[type] || []).push(fn); },
    querySelector: () => null,
    querySelectorAll: () => [],
    insertAdjacentHTML() {},
    closest: () => null,
    _handlers: handlers
  };
  return el;
}

/* ---------- 9) قفل تعديل السلة أثناء المزامنة/البيع، والاستعادة بعدها ---------- */
/* الحارس يُضمَّن دائمًا من المحاكي (offline-audit-harness.cjs). */
const queuedRecord = id => ({
  clientOperationId: id, status: 'pending', attempts: 0, nextAttemptAt: 0,
  createdAt: Date.now(),
  payload: {
    cashierId: 'cashier-1', cashierName: 'كاشير', shiftId: 'shift-1',
    items: [{ productId: 'p-queued', lineKey: 'p-queued:::', name: 'صنف معلّق', price: 10, qty: 1 }],
    total: 10, paymentMethod: 'بطاقة'
  }
});
const customerCart = [{ productId: 'p-live', lineKey: 'p-live:::', name: 'سلة العميل الحالي', price: 25, qty: 2 }];

async function waitFor(fn, tries = 100) {
  for (let i = 0; i < tries; i += 1) {
    if (fn()) return true;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  return fn();
}

test('9) إضافة/كمية/حذف أثناء مزامنة أوفلاين جارية مرفوضة، والسلة تُستعاد بعدها', async () => {
  const queue = createQueue([queuedRecord('op-1')]);
  let releaseConfirm;
  const confirmGate = new Promise(resolve => { releaseConfirm = resolve; });
  const { api, calls } = createCashier({
    extract: ['syncOfflineSales', 'scheduleOfflineRetry', 'addToCart', 'addConfiguredLine',
      'changeCartQty', 'removeCartLine', 'cartLineKey', 'cleanMenuOptions'],
    queue,
    openShift: { id: 'shift-1', status: 'open' },
    confirmSaleImpl: async () => { await confirmGate; return { id: 'sale-1' }; }
  });
  api.cart = JSON.parse(JSON.stringify(customerCart));
  const syncPromise = api.syncOfflineSales(false);
  assert.ok(await waitFor(() => calls.confirmSale.length === 1), 'المزامنة وصلت لإرسال الفاتورة المعلقة');
  assert.equal(api.offlineSyncInProgress, true, 'علم المزامنة مرفوع أثناء الإرسال');
  assert.equal(api.activeOfflineOperationId, 'op-1');

  // الكاشير الحقيقي ينقر إضافة/كمية أثناء المزامنة — السلة الآن حمولة الطابور.
  const queuedCart = JSON.parse(JSON.stringify(api.cart));
  assert.equal(queuedCart[0].productId, 'p-queued', 'السلة مستبدلة بحمولة المزامنة أثناءها');
  api.addToCart({ id: 'p-new', name: 'صنف جديد', sellPrice: 7 });
  api.changeCartQty('p-queued:::', 1);
  api.removeCartLine('p-queued:::');
  assert.deepEqual(JSON.parse(JSON.stringify(api.cart)), JSON.parse(JSON.stringify(queuedCart)), 'لا نقرة غيّرت سلة المزامنة');
  assert.ok(calls.toasts.some(msg => msg.includes('مقفلة')), 'النقرة تُبلَّغ بقفل السلة لا بصمت');

  releaseConfirm({ id: 'sale-1' });
  await syncPromise;
  assert.deepEqual(api.cart, customerCart, 'سلة العميل الحالي عادت كما هي بعد المزامنة');
  assert.equal(queue.store.has('op-1'), false, 'الفاتورة المعلقة زُومنت');
});

test('9) إضافة/كمية أثناء بيع حي مقفلة، وتعود بعد انتهائه', () => {
  const { api, calls } = createCashier({
    extract: ['addToCart', 'addConfiguredLine', 'changeCartQty', 'cartLineKey', 'cleanMenuOptions'],
    queue: createQueue([])
  });
  api.cart = JSON.parse(JSON.stringify(customerCart));
  api.setSaleInProgress(true);
  api.addToCart({ id: 'p-new', name: 'صنف جديد', sellPrice: 7 });
  api.changeCartQty('p-live:::', 1);
  assert.deepEqual(api.cart, customerCart, 'لا نقرة غيّرت السلة أثناء البيع');
  assert.ok(calls.toasts.some(msg => msg.includes('مقفلة')), 'النقرة تُبلَّغ بقفل السلة');
  api.setSaleInProgress(false);
  api.addToCart({ id: 'p-new', name: 'صنف جديد', sellPrice: 7 });
  assert.equal(api.cart.length, 2, 'الإضافة تعمل بعد انتهاء البيع');
  assert.equal(api.cart[1].productId, 'p-new');
});

/* ---------- 10) already-returned موحّد، وإعادة الاسترجاع لا تضاعف ---------- */
function returnSaleSeed() {
  return seedStore({
    'stores/main/sales/sale1': {
      invoiceNo: 1001, total: 60, subtotal: 60, discount: 0, tax: 0,
      items: [{ productId: 'cake', qty: 2, price: 30 }],
      cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
      paymentMethod: 'نقدي', cashReceived: 60, received: 60, change: 0,
      date: Date.now(), returned: false, deleted: false
    }
  });
}

test('10) المستودع: إعادة معالجة طلب استرجاع مكتمل تُعلَّم ولا تعيد المخزون', async () => {
  const fake = makeFakeFirestore(returnSaleSeed(), 'cashier1');
  const repo = loadRepository(fake);
  const requestId = await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: 'sale1',
    items: [{ productId: 'cake', qty: 2 }]
  }, 'return_sale1');
  const first = await repo.processReturnRequest(requestId);
  assert.equal(first.status, 'completed');
  assert.equal(fake.get('products', 'cake').qty, 12, 'الاسترجاع الأول أعاد كميتين');
  const replay = await repo.processReturnRequest(requestId);
  assert.equal(replay.alreadyCompleted, true, 'الإعادة تُعلَّم مكتملة لا تُعامل كجديدة');
  assert.equal(fake.get('products', 'cake').qty, 12, 'الإعادة لم تضاعف المخزون');
  assert.equal(fake.all('stockMoves').filter(m => m.source === 'return').length, 1, 'حركة دخول واحدة فقط');
});

test('10) المستودع: فاتورة مرتجعة أصلًا ترفض بكود موحّد', async () => {
  const fake = makeFakeFirestore(returnSaleSeed(), 'cashier1');
  const repo = loadRepository(fake);
  const requestId = await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: 'sale1',
    items: [{ productId: 'cake', qty: 2 }]
  }, 'return_sale1');
  await repo.processReturnRequest(requestId);
  // طلب جديد لنفس الفاتورة بعد إتمام الأول (طلب قديم أعيد إنشاؤه).
  const secondId = await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: 'sale1',
    items: [{ productId: 'cake', qty: 2 }]
  }, 'return_sale1_retry');
  await assert.rejects(() => repo.processReturnRequest(secondId), err => {
    assert.equal(err.code, 'already-returned', 'الكود موحّد مع الواجهة');
    assert.match(err.message, /مرتجعة بالفعل/);
    return true;
  });
  assert.equal(fake.get('products', 'cake').qty, 12, 'الرفض لم يغيّر المخزون');
});

/* تنفيذ openSaleDetail الحقيقية من app.js في vm ببدائل للواجهة. */
function loadSaleDetail(options = {}) {
  const toasts = [];
  const renders = { stock: 0, pos: 0, prod: 0, reports: 0 };
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  const state = options.state || {
    products: [{ id: 'cake', name: 'كيك', qty: 10, sellPrice: 30 }],
    sales: [{
      id: 'sale1', invoiceNo: 1001, total: 60, subtotal: 60, discount: 0, tax: 0,
      items: [{ productId: 'cake', qty: 2, price: 30 }],
      cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
      paymentMethod: 'نقدي', cashReceived: 60, received: 60, change: 0,
      date: Date.now(), returned: false, deleted: false
    }],
    moves: [], returnAdjustments: [],
    shifts: [{ id: 'shift1', shiftNo: 1, status: 'open' }],
    settings: {}
  };
  const context = {
    console,
    document: { getElementById: element, querySelector: () => null },
    setTimeout, clearTimeout
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(utilsSrc, context);
  context.MatgarUtils = context.window.MatgarUtils;
  context.MatgarCollections = options.collections || {};
  const preamble = `
    const state = globalThis.__state;
    const currentUser = globalThis.__currentUser;
    let COLLECTIONS_BACKEND_ENABLED = globalThis.__backendEnabled;
    let customersLoadedAt = 0;
    let returnInProgress = false;
    let modalHtml = '';
    function toast(msg) { globalThis.__toasts.push(String(msg)); }
    function closeModal() { globalThis.__closed = true; }
    function openModal(html) { globalThis.__modalHtml = String(html); }
    function esc(v) { return String(v ?? ''); }
    function money(v) { return String(v ?? 0); }
    function fmtDateShort(v) { return String(v ?? ''); }
    function saleItemLabel(i) { return String((i && (i.name || i.productName)) || ''); }
    function saleItemName(i) { return String((i && (i.name || i.productName)) || ''); }
    function saleItemPrice(i) { return Number((i && (i.price ?? i.unitPrice)) || 0); }
    function receiptTotalsLines() { return ''; }
    function receiptCustomerLines() { return ''; }
    function findProduct(id) { return state.products.find(p => String(p.id) === String(id)) || null; }
    function invalidateProductIndex() {}
    function renderStockView() { globalThis.__renders.stock += 1; }
    function renderPosList() { globalThis.__renders.pos += 1; }
    function renderProdMgmt() { globalThis.__renders.prod += 1; }
    function renderReports() { globalThis.__renders.reports += 1; }
    async function save() { return true; }
    function logAudit() {}
    function requireCloudForSensitiveWrite() { return true; }
    async function confirmInApp() { return true; }
    function uid() { return 'uid-1'; }
    const MatgarUtils = globalThis.MatgarUtils;
    const MatgarCollections = globalThis.MatgarCollections;
  `;
  context.__state = state;
  context.__currentUser = options.currentUser || { id: 'cashier1', name: 'كاشير', role: 'cashier' };
  context.__backendEnabled = options.backendEnabled !== false;
  context.__toasts = toasts;
  context.__renders = renders;
  context.__closed = false;
  context.__modalHtml = '';
  vm.runInContext(preamble
    + fnBody(appSrc, 'returnGroupsOf')
    + fnBody(appSrc, 'openSaleDetail')
    + `
    globalThis.__api = {
      openSaleDetail,
      get modalHtml() { return globalThis.__modalHtml; },
      get closed() { return globalThis.__closed; },
      get state() { return state; },
      setBackend(v) { COLLECTIONS_BACKEND_ENABLED = v; },
      returnButton() { return document.getElementById('returnSaleBtn'); }
    };`, context);
  return { api: context.__api, toasts, renders, state, elements };
}

test('10) الواجهة: إعادة استرجاع مكتمل لا تضاعف المخزون ولا الحركات', async () => {
  const collections = {
    createReturnRequest: async () => 'req-1',
    processReturnRequest: async () => ({ status: 'completed', alreadyCompleted: true, saleId: 'sale1' })
  };
  const { api, toasts, state } = loadSaleDetail({ collections });
  api.openSaleDetail('sale1');
  assert.match(api.modalHtml, /استرجاع الفاتورة/, 'زر الاسترجاع ظاهر لفاتورة غير مرتجعة');
  const btn = api.returnButton();
  assert.equal(btn._handlers.click.length, 1);
  await btn._handlers.click[0]();
  const product = state.products.find(p => p.id === 'cake');
  assert.equal(product.qty, 10, 'الكمية كما هي — لا إعادة مخزون');
  assert.equal(state.moves.length, 0, 'لا حركة دخول ثانية');
  assert.equal((state.returnAdjustments || []).length, 0, 'لا قيد مردود ثانٍ');
  assert.equal(state.sales[0].returned, true, 'الفاتورة معلّمة مرتجعة محليًا');
  assert.ok(toasts.some(msg => msg.includes('اتسترجعت بالفعل')), 'رسالة الاسترجاع السابق واضحة');
});

test('10) الواجهة: خطأ already-returned بالكود يُظهر رسالته لا فشلًا عامًا', async () => {
  const collections = {
    createReturnRequest: async () => 'req-1',
    processReturnRequest: async () => {
      throw Object.assign(new Error('الفاتورة مرتجعة بالفعل'), { code: 'already-returned' });
    }
  };
  const { api, toasts, state } = loadSaleDetail({ collections });
  api.openSaleDetail('sale1');
  await api.returnButton()._handlers.click[0]();
  assert.equal(state.products.find(p => p.id === 'cake').qty, 10, 'المخزون لم يتغير');
  assert.equal(state.sales[0].returned, true, 'الحالة المحلية زُامنت مع الخادم');
  assert.ok(toasts.some(msg => msg.includes('اتسترجعت بالفعل من جهاز تاني')), 'رسالة الاسترجاع السابق لا رسالة فشل عامة');
  assert.ok(!toasts.some(msg => msg.includes('تعذر استرجاع الفاتورة')), 'لا رسالة فشل عامة');
});

test('10) الواجهة: استرجاع طازج يعيد المخزون مرة واحدة', async () => {
  const collections = {
    createReturnRequest: async () => 'req-1',
    processReturnRequest: async () => ({ status: 'completed', adjustmentRecorded: false, saleId: 'sale1' })
  };
  const { api, toasts, state } = loadSaleDetail({ collections });
  api.openSaleDetail('sale1');
  await api.returnButton()._handlers.click[0]();
  assert.equal(state.products.find(p => p.id === 'cake').qty, 12, 'الكمية عادت مرة واحدة');
  assert.equal(state.moves.length, 1, 'حركة دخول واحدة');
  assert.equal(state.sales[0].returned, true);
});

test('10) الواجهة: المسار المحلي يرفض استرجاع فاتورة عادت مرتجعة بعد فتح النافذة', async () => {
  const { api, toasts, state } = loadSaleDetail({ backendEnabled: false });
  api.openSaleDetail('sale1');
  // جهاز آخر استرجعها بعد فتح النافذة وقبل النقر.
  state.sales[0].returned = true;
  await api.returnButton()._handlers.click[0]();
  assert.equal(state.products.find(p => p.id === 'cake').qty, 10, 'المخزون لم يتضاعف');
  assert.equal(state.moves.length, 0, 'لا حركة دخول');
  assert.ok(toasts.some(msg => msg.includes('اتسترجعت بالفعل')), 'الحارس يبلّغ قبل أي تغيير');
});

/* ---------- 16) سطور الوصفات في الجرد تُسجَّل لا تُمحى بصمت ---------- */
test('16) المستودع: جلسة جرد تُسقط وصفة وتُسجّلها بأسمائها', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/latte': { name: 'لاتيه', qty: 999, sellPrice: 40, deleted: false, active: true, recipe: [{ productId: 'milk', qty: 1 }] },
    'stores/main/products/milk': { name: 'حليب', qty: 20, sellPrice: 0, deleted: false, active: true }
  }), 'admin1');
  const repo = loadRepository(fake);
  const saved = await repo.createStockCount({ counted: { latte: 3, milk: 18 }, note: 'جرد' });
  assert.deepEqual([...saved.lines.map(l => l.productId)], ['milk'], 'سطر المخزون وحده في الجلسة');
  assert.equal(saved.skippedRecipeLines.length, 1, 'الوصفة المُسقطة مسجّلة');
  assert.equal(saved.skippedRecipeLines[0].productId, 'latte');
  assert.equal(saved.skippedRecipeLines[0].countedQty, 3, 'العدّ المدخول للوصفة محفوظ لا مفقود');
  const stored = fake.get('stockCounts', saved.id);
  assert.equal(stored.skippedRecipeLines.length, 1, 'المُسقط محفوظ في المستند نفسه');
});

test('16) المستودع: كلها وصفات = رفض صريح يسمّيها ويوجّه للمكونات', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/latte': { name: 'لاتيه', qty: 999, sellPrice: 40, deleted: false, active: true, recipe: [{ productId: 'milk', qty: 1 }] }
  }), 'admin1');
  const repo = loadRepository(fake);
  await assert.rejects(() => repo.createStockCount({ counted: { latte: 3 } }), err => {
    assert.match(err.message, /كل الأصناف المختارة وصفات/);
    assert.match(err.message, /لاتيه/);
    assert.match(err.message, /مكوناتها/);
    return true;
  });
  assert.equal(fake.all('stockCounts').length, 0, 'لا جلسة فارغة مؤكدة');
});

test('16) المحلي: stockCountLines يستبعد الوصفة وstockCountSkippedRecipes يسجّلها، والسالب مرفوض', () => {
  const U = loadUtils();
  const products = [
    { id: 'latte', name: 'لاتيه', qty: 999, recipe: [{ productId: 'milk', qty: 1 }] },
    { id: 'milk', name: 'حليب', qty: 20, unit: 'لتر' }
  ];
  const lines = U.stockCountLines(products, { latte: 3, milk: 18 }, []);
  assert.deepEqual([...lines.map(l => l.productId)], ['milk']);
  assert.deepEqual(JSON.parse(JSON.stringify(U.stockCountSkippedRecipes(products, { latte: 3, milk: 18 }))),
    [{ productId: 'latte', name: 'لاتيه', countedQty: 3 }]);
  assert.throws(() => U.stockCountLines(products, { milk: -2 }, []),
    /العدّ الفعلي يجب أن يكون رقمًا \(0 أو أكثر\) للصنف: حليب/);
});

/* ---------- 17) مخزون سالب يظهر، والتصفير عند الحفظ موثّق ---------- */
test('17) العرض: مخزون سالب يظهر كما هو لا صفرًا', () => {
  const U = loadUtils();
  assert.equal(U.availableServings({ id: 'a', qty: -5 }, []), -5, 'المتاح سالب لا صفر');
  const rows = U.currentStockRows([
    { id: 'a', name: 'سكر', qty: -5, minQty: 2, unit: 'كجم' },
    { id: 'b', name: 'شاي', qty: 3, minQty: 2, unit: 'علبة' }
  ]);
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.equal(byId.a.qty, -5, 'السالب يظهر في صف المخزون');
  assert.equal(byId.a.negative, true, 'علامة سالب للواجهة');
  assert.equal(byId.a.status, 'out');
  assert.equal(byId.b.qty, 3);
  assert.match(appSrc, /row\.negative \? ' <span class="pill pill-bad">سالب<\/span>'/,
    'شاشة المخزون تعرض شارة سالب');
});

test('17) الحفظ: منتج قديم بكمية سالبة يُكتب صفرًا مع حركة تصحيح موثقة', async () => {
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  const repo = loadRepository(fake);
  const ok = await repo.writeState('products', [
    { id: 'sugar', name: 'سكر', qty: -5, sellPrice: 10, deleted: false, active: true }
  ]);
  assert.equal(ok, true, 'الحفظ نفسه ينجح');
  assert.equal(fake.get('products', 'sugar').qty, 0, 'المكتوب صفر كما تشترط القواعد');
  const moves = fake.all('stockMoves').filter(m => m.productId === 'sugar');
  assert.equal(moves.length, 1, 'حركة تصحيح واحدة توثّق التصفير');
  assert.equal(moves[0].type, 'in');
  assert.equal(moves[0].qty, 5, 'مقدار العجز المصحَّح');
  assert.match(moves[0].reason, /تصحيح مخزون سالب/);
  assert.equal(moves[0].source, 'manual');
});

/* ---------- 18) تسوية جرد على رصيد سالب: تصحيح لا فائض ---------- */
test('18) المستودع: عدّ سالب قديم في مسودة يُرفض مسمّيًا السطر لا يُصفَّر', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/stockCounts/count1': {
      status: 'draft', lines: [
        { productId: 'cake', name: 'كيك', systemQty: 10, countedQty: -2, diff: -12, unitCost: 12 }
      ], deleted: false
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  await assert.rejects(() => repo.confirmStockCount('count1'), err => {
    assert.match(err.message, /عدّ سالب أو غير رقمي في سطر الجرد: كيك/);
    return true;
  });
  assert.equal(fake.get('products', 'cake').qty, 10, 'لا تسوية تمت');
  assert.equal(fake.get('stockCounts', 'count1').status, 'draft', 'المسودة باقية');
});

test('18) المستودع: تسوية على رصيد سالب تُعلَّم تصحيحًا لا فائضًا', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/cake': { name: 'كيك', qty: -5, sellPrice: 30, deleted: false, active: true },
    'stores/main/stockCounts/count1': {
      status: 'draft', lines: [
        { productId: 'cake', name: 'كيك', systemQty: -5, countedQty: 0, diff: 5, unitCost: 12 }
      ], deleted: false
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  const result = await repo.confirmStockCount('count1');
  assert.equal(fake.get('products', 'cake').qty, 0, 'الرصيد صار العدّ الفعلي صفرًا');
  assert.equal(result.count.lines[0].healedNegativeQty, 5, 'الجزء المصحِّح للسالب معلَّم');
  const move = result.moves[0];
  assert.equal(move.type, 'in');
  assert.equal(move.qty, 5);
  assert.match(move.reason, /تصحيح رصيد سالب/, 'سبب الحركة يسمّي التصحيح لا جردًا عامًا');
  const U = loadUtils();
  const totals = U.stockCountTotals(result.count.lines);
  assert.equal(totals.surplusValue, 0, 'لا فائض من تصحيح سالب');
  assert.equal(totals.healedNegativeValue, 60, 'قيمة التصحيح في بندها الخاص');
  assert.equal(totals.healedNegativeItems, 1);
});

test('18) الإجماليات: فائض حقيقي فوق الصفر يبقى فائضًا، والمصحَّح وحده يُفصل', () => {
  const U = loadUtils();
  const totals = U.stockCountTotals([
    { systemQty: -5, countedQty: 3, diff: 8, diffValue: 80, unitCost: 10 },
    { systemQty: 10, countedQty: 12, diff: 2, diffValue: 20, unitCost: 10 },
    { systemQty: 10, countedQty: 7, diff: -3, diffValue: -30, unitCost: 10 }
  ]);
  assert.equal(totals.healedNegativeValue, 50, '5 من 8 تصحيح سالب');
  assert.equal(totals.surplusValue, 50, '3 فوق الصفر + 2 فائض حقيقي');
  assert.equal(totals.shortageValue, 30);
  assert.equal(totals.netDiffValue, 70);
});

/* ---------- 19) سطر شراء بلا صنف/بلا كمية لا يُنسب ولا يُحذف بصمت ---------- */
test('19) التحقق: سطر بلا صنف وسطر بلا كمية يُسمَّيان قبل الحفظ', () => {
  const U = loadUtils();
  const nameOf = id => ({ p1: 'شاي', p2: 'قهوة' }[id] || '');
  assert.equal(U.validatePurchaseLines([
    { productId: 'p1', qty: 2, unitCost: 5 },
    { productId: 'p2', qty: 1, unitCost: 3 }
  ], nameOf).length, 0, 'سطور صحيحة تمر');
  const problems = U.validatePurchaseLines([
    { productId: 'p1', qty: 0 },
    { qty: 5 },
    { productId: 'p2', qty: NaN }
  ], nameOf);
  assert.equal(problems.length, 3, 'كل سطر فاسد يُبلَّغ');
  assert.match(problems[0], /شاي.*بلا كمية/, 'سطر بلا كمية يُسمّى صنفه');
  assert.match(problems[1], /بلا صنف/, 'سطر بلا صنف يُبلَّغ');
  assert.match(problems[2], /قهوة.*بلا كمية/);
});

/* تنفيذ openPurchaseOrderForm الحقيقية من app.js في vm ببدائل للواجهة. */
function loadPurchaseForm(options = {}) {
  const toasts = [];
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, makeElement(id));
    return elements.get(id);
  };
  const state = options.state || {
    products: [
      { id: 'p1', name: 'أرز', qty: 10, unit: 'كجم' },
      { id: 'p2', name: 'سكر', qty: 5, unit: 'كجم' }
    ],
    suppliers: [],
    purchaseOrders: []
  };
  const context = {
    console,
    document: { getElementById: element, querySelector: () => null },
    setTimeout, clearTimeout
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(utilsSrc, context);
  context.MatgarUtils = context.window.MatgarUtils;
  context.MatgarCollections = options.collections || {};
  const preamble = `
    const state = globalThis.__state;
    let COLLECTIONS_BACKEND_ENABLED = true;
    let db = {};
    let storageMode = 'firebase';
    function toast(msg) { globalThis.__toasts.push(String(msg)); }
    function closeModal() { globalThis.__closed = true; }
    function openModal(html) { globalThis.__modalHtml = String(html); }
    function esc(v) { return String(v ?? ''); }
    function money(v) { return String(v ?? 0); }
    function findProduct(id) { return state.products.find(p => String(p.id) === String(id)) || null; }
    function renderStockView() {}
    function logAudit() {}
    async function save() { return true; }
    function uid() { return 'uid-1'; }
    const MatgarUtils = globalThis.MatgarUtils;
    const MatgarCollections = globalThis.MatgarCollections;
  `;
  context.__state = state;
  context.__toasts = toasts;
  context.__closed = false;
  context.__modalHtml = '';
  const formSrc = fnBody(appSrc, 'openPurchaseOrderForm');
  vm.runInContext(preamble
    + fnBody(appSrc, 'supplierNameOf')
    + fnBody(appSrc, 'upsertById')
    + formSrc
    + `
    globalThis.__api = {
      openPurchaseOrderForm,
      get modalHtml() { return globalThis.__modalHtml; },
      get closed() { return globalThis.__closed; },
      get state() { return state; },
      el(id) { return document.getElementById(id); }
    };`, context);
  return { api: context.__api, toasts, state, elements };
}

function stubPurchaseRow(productValue, qtyValue, costValue) {
  return {
    querySelector(sel) {
      if (sel === '.purchase-product') return { value: productValue };
      if (sel === '.purchase-qty') return { value: qtyValue };
      if (sel === '.purchase-cost') return { value: costValue };
      return null;
    }
  };
}

test('19) النموذج: سطر قديم بلا productId لا يُنسب لأول صنف أبجديًا', () => {
  const { api } = loadPurchaseForm();
  api.openPurchaseOrderForm({
    id: 'po-old', supplierName: 'مورد', status: 'draft',
    items: [{ qty: 5, unitCost: 10 }]
  });
  assert.match(api.modalHtml, /<option value="" selected>— اختر الصنف —<\/option>/,
    'سطر بلا صنف يعرض خيارًا فارغًا مختارًا لا أول صنف');
  const productSelects = [...api.modalHtml.matchAll(/<select class="purchase-product">([\s\S]*?)<\/select>/g)]
    .map(m => m[1]);
  assert.equal(productSelects.length, 1, 'سطر واحد في النموذج');
  const selectedOptions = [...productSelects[0].matchAll(/<option value="([^"]*)" selected>/g)]
    .map(m => m[1]);
  assert.deepEqual(selectedOptions, [''], 'لا صنف حقيقي مختار في السطر القديم');
});

test('19) النموذج: حفظ سطر بلا كمية أو بلا صنف مرفوض برسالة لا حذف صامت', async () => {
  const savedCalls = [];
  const collections = {
    savePurchaseOrder: async payload => {
      savedCalls.push(payload);
      return { ...payload, id: 'po-1', totalCost: 0, status: 'draft' };
    }
  };
  const { api } = loadPurchaseForm({ collections });
  const rowsEl = api.el('purchaseRows');
  const errEl = api.el('purchaseFormError');
  api.el('po_supplier').value = 'مورد';
  api.el('po_status').value = 'draft';
  api.el('po_note').value = '';
  api.openPurchaseOrderForm(null);

  // سطر بصنف بلا كمية.
  rowsEl.querySelectorAll = () => [stubPurchaseRow('p1', '', '5')];
  await api.el('savePurchaseOrderBtn')._handlers.click[0]();
  assert.match(errEl.textContent, /أرز.*بلا كمية/, 'سطر بلا كمية مرفوض مسمّيًا صنفه');
  assert.equal(savedCalls.length, 0, 'لم يُحفظ شيء');

  // سطر بكمية بلا صنف.
  rowsEl.querySelectorAll = () => [stubPurchaseRow('', '5', '10')];
  await api.el('savePurchaseOrderBtn')._handlers.click[0]();
  assert.match(errEl.textContent, /بلا صنف/, 'سطر بلا صنف مرفوض');
  assert.equal(savedCalls.length, 0, 'لم يُحفظ شيء');

  // سطر صحيح يُحفظ.
  rowsEl.querySelectorAll = () => [stubPurchaseRow('p1', '2', '5')];
  await api.el('savePurchaseOrderBtn')._handlers.click[0]();
  assert.equal(savedCalls.length, 1, 'السطر الصحيح يُحفظ');
  assert.deepEqual(JSON.parse(JSON.stringify(savedCalls[0].items)),
    [{ productId: 'p1', qty: 2, unitCost: 5, receivedQty: 0 }]);
});
