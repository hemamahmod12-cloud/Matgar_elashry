/* فحص دفعة ب — مسارات الكاشير (2026-12-24).
   كل بند باختبار سلوكي يفشل قبل الإصلاح وينجح بعده، على بيانات
   قديمة/ناقصة/خاطئة النوع وبكاشير حقيقي، بلا Firestore حي:
   - 1) طلب توصيل على بطاقة مطبخ وبطاقة توصيل معًا — بطاقة واحدة.
   - 2) توصيل بلا تاريخ أو أقدم من 48 ساعة يختفي — قسم قديم/بلا تاريخ.
   - 3) محفظة برصيد مكتوب يدويًا بلا مصدر — تأكيد صريح + مصدر مسجَّل.
   - 4) فتح/إغلاق وردية دون اتصال — رسالة صريحة ومسار آمن، بلا طابور ورديات.
   - 5) مزامنة مدير تُسقط وردية مفتوحة فعلًا — إعادة قراءة حالة الوردية.
   - 6) صاحب فاتورة زامَنها المدير لا يقدّم مطبخها/توصيلها — حق originalCashierId.
   - 7) كمية كسرية تقتل البيع/الاسترجاع — تطبيع roundQty في المسارين.
   - 8) خصم فاتورة ظاهر للكاشير ويُحسب ثم يُرفض — معطَّل من أول النافذة.
   - 9) رسوم توصيل معدَّلة بلا علامة، وسالبة تُصفَّر بصمت — انحراف + رفض السالب.
   - 10) طاولة بطلبين يُخفى الأحدث — كل الطلبات المفتوحة ظاهرة وقابلة للاختيار.
   - 11) بصمة بيع بلا طريقة دفع/طاولة/عميل — بيعان مميزان ينهاران في عملية واحدة.
   - 12) إجمالي صفر يُرفض متأخرًا — رفض مبكر في أول التأكيد وفي النافذة.
   القواعد تُحاكى بمرايا دقيقة لشروطها (نمط v59)؛ محاكي GitHub
   هو الحكم التنفيذي للقواعد لاحقًا (بلا Java محليًا). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createCashier, createQueue, extractFunction } = require('./offline-audit-harness.cjs');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');
const utilsSrc = read('src/shared-utils.js');
const salesSrc = read('src/sale-calculator.js');

const NOW = Date.now();
const HOUR = 3600000;
const ts = ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms });

function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(utilsSrc, context);
  return context.window.MatgarUtils;
}

function loadSales() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(salesSrc, context);
  return context.window.MatgarSales;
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
    'stores/main/products/tea': { name: 'شاي', qty: 100, sellPrice: 10, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: NOW - HOUR, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}

/* مقطع دالة من مصدر (للتأكد أن الربط في مكانه لا في تعليق). */
function fnBody(src, name) {
  const start = src.indexOf('function ' + name + '(');
  if (start < 0) throw new Error('function ' + name + ' not found');
  const end = src.indexOf('\n}\n', start);
  if (end < 0) throw new Error('function ' + name + ' has no col-0 close');
  return src.slice(start, end + '\n}\n'.length);
}

/* ---------- 1) طلب توصيل: بطاقة واحدة بمسار واحد ---------- */
test('1) isKitchenBoardSale: توصيل يُستبعد من المطبخ، وصالة تُقبل', () => {
  const U = loadUtils();
  const base = { id: 's1', items: [{ productId: 'tea', qty: 1 }], kitchenStatus: 'new', returned: false };
  const delivery = { ...base, restaurantOrder: { orderType: 'delivery' }, deliveryStatus: 'new' };
  const deliveryLegacy = { ...base, deliveryStatus: 'new' };
  const dineIn = { ...base, restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 1' } };
  const takeaway = { ...base, restaurantOrder: { orderType: 'takeaway' } };
  assert.equal(U.isKitchenBoardSale(delivery), false, 'توصيل بنوع صريح ليس بطاقة مطبخ');
  assert.equal(U.isKitchenBoardSale(deliveryLegacy), false, 'توصيل قديم بلا نوع طلب (له حالة توصيل) ليس بطاقة مطبخ');
  assert.equal(U.isKitchenBoardSale(dineIn), true);
  assert.equal(U.isKitchenBoardSale(takeaway), true);
  assert.equal(U.isKitchenBoardSale({ ...dineIn, returned: true }), false, 'مرتجع لا يظهر');
  assert.equal(U.isKitchenBoardSale({ ...dineIn, kitchenStatus: 'served' }), false, 'مسلَّم لا يظهر');
  assert.equal(U.isKitchenBoardSale({ ...dineIn, items: null }), false, 'بلا أصناف لا يظهر');
  assert.equal(U.isKitchenBoardSale({ ...dineIn, kitchenStatus: undefined }), false, 'بلا حالة مطبخ لا يظهر (له مسار العالق)');
  assert.equal(U.isKitchenBoardSale(null), false);
});

test('1) renderKitchen يصفّي ببطاقة المطبخ وحدها لا بالشرط القديم', () => {
  assert.match(appSrc, /MatgarUtils\.isKitchenBoardSale\(s\)/,
    'قائمة المطبخ المعلقة تُبنى من isKitchenBoardSale');
  assert.doesNotMatch(appSrc, /filter\(s => !MatgarUtils\.isReturned\(s\.returned\) && \['new','preparing','ready'\]\.includes\(s\.kitchenStatus\)/,
    'الشرط القديم بلا استبعاد التوصيل زال من renderKitchen');
});

/* ---------- 2) توصيل قديم/بلا تاريخ: قسم منفصل لا اختفاء ---------- */
function deliverySale(id, overrides = {}) {
  return {
    id, invoiceNo: 1000 + Number(id.slice(-1)), returned: false,
    restaurantOrder: { orderType: 'delivery' }, deliveryStatus: 'new',
    kitchenStatus: 'new', date: NOW - HOUR,
    items: [{ productId: 'tea', qty: 1 }], total: 10,
    ...overrides
  };
}

test('2) staleDeliveryOrders: قديم وبلا تاريخ فقط، والطازج والمنتهي خارجها', () => {
  const U = loadUtils();
  const fresh = deliverySale('d1');
  const old = deliverySale('d2', { date: NOW - 49 * HOUR });
  const undated = deliverySale('d3', { date: undefined });
  const undatedNull = deliverySale('d4', { date: null });
  const textDate = deliverySale('d5', { date: new Date(NOW - 60 * HOUR).toISOString() });
  const delivered = deliverySale('d6', { deliveryStatus: 'delivered' });
  const served = deliverySale('d7', { kitchenStatus: 'served' });
  const returned = deliverySale('d8', { returned: true });
  const dineIn = { ...deliverySale('d9'), restaurantOrder: { orderType: 'dine_in' }, deliveryStatus: null };
  const stale = U.staleDeliveryOrders([fresh, old, undated, undatedNull, textDate, delivered, served, returned, dineIn], NOW);
  assert.deepEqual([...stale.map(s => s.id)], ['d2', 'd5', 'd3', 'd4'], 'قديم (أحدث أولًا) ثم بلا تاريخ');
  assert.deepEqual([...U.openDeliveryOrders([fresh, old, undated], NOW).map(s => s.id)], ['d1'],
    'openDeliveryOrders كما هي: الطازج وحده (اختبار م-24 لم يتغير)');
  assert.equal(U.deliveryOrderAgeGroup(fresh, NOW), 'fresh');
  assert.equal(U.deliveryOrderAgeGroup(old, NOW), 'old');
  assert.equal(U.deliveryOrderAgeGroup(undated, NOW), 'undated');
  assert.equal(U.staleDeliveryOrders(null, NOW).length, 0);
});

test('2) renderDeliveryBoard تعرض قسم «قديمة / بلا تاريخ» تحت طلبات اليوم', () => {
  assert.match(appSrc, /MatgarUtils\.staleDeliveryOrders\(operationalSalesList\(\), Date\.now\(\)\)/,
    'اللوحة تقرأ الطلبات القديمة/بلا تاريخ');
  assert.match(appSrc, /طلبات قديمة \/ بلا تاريخ/,
    'عنوان القسم المنفصل في اللوحة');
  assert.match(appSrc, /deliveryOrderCardHtml\(sale\)/,
    'بطاقة التوصيل دالة واحدة تُستخدم للقسمين (بلا نسختين)');
});

/* ---------- 3) محفظة: رصيد يدوي بلا مصدر — تأكيد + مصدر مسجَّل ---------- */
test('3) validatePayment: محفظة بلا تأكيد رصيد تُرفض، وبتأكيد تمر', () => {
  const S = loadSales();
  const walletPayment = (verified, balance = 100) => ({
    subtotal: 50, discount: 0, tax: 0, total: 50,
    paymentMethod: 'محفظة',
    paymentParts: [{ method: 'محفظة', amount: 50 }],
    cashReceived: 0, received: 50, walletBalance: balance,
    walletBalanceVerified: verified, change: 0
  });
  assert.throws(() => S.validatePayment(walletPayment(false)), /unverified-wallet-balance/,
    'رصيد مكتوب (100) بلا تأكيد لا يكفي');
  assert.throws(() => S.validatePayment(walletPayment(undefined)), /unverified-wallet-balance/,
    'لقطة قديمة بلا حقل تأكيد تُرفض في البيع الجديد');
  assert.equal(S.validatePayment(walletPayment(true)), true);
  assert.throws(() => S.validatePayment(walletPayment(true, 40)), /insufficient-wallet-balance/,
    'التأكيد لا يلغي فحص كفاية الرصيد');
  const split = {
    subtotal: 50, discount: 0, tax: 0, total: 50, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 20 }, { method: 'محفظة', amount: 30 }],
    cashReceived: 20, received: 50, walletBalance: 30, walletBalanceVerified: false, change: 0
  };
  assert.throws(() => S.validatePayment(split), /unverified-wallet-balance/,
    'جزء محفظة في التقسيم يحتاج التأكيد أيضًا');
  assert.equal(S.validatePayment({ ...split, walletBalanceVerified: true }), true);
  const cash = {
    subtotal: 50, discount: 0, tax: 0, total: 50, paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 50 }],
    cashReceived: 50, received: 50, walletBalance: 0, change: 0
  };
  assert.equal(S.validatePayment(cash), true, 'نقدي بلا محفظة لا يحتاج تأكيدًا');
  const calculated = S.calculateSale({
    lines: [{ price: 50, qty: 1 }], paymentMethod: 'محفظة',
    walletBalance: 100, walletBalanceVerified: true
  });
  assert.equal(calculated.walletBalanceVerified, true, 'الحساب يمرّر التأكيد للفاتورة');
  assert.equal(S.calculateSale({
    lines: [{ price: 50, qty: 1 }], paymentMethod: 'محفظة', walletBalance: 100
  }).walletBalanceVerified, false, 'بلا تأكيد يمرّر false لا undefined');
});

test('3) النافذة: خانة تأكيد رصيد المحفظة + تحذير المصدر اليدوي', () => {
  assert.match(cashierSrc, /id="walletBalanceVerified"/, 'خانة تأكيد الرصيد في النافذة');
  assert.match(cashierSrc, /لا يوجد مصدر موثَّق له في المنصة/, 'تحذير المصدر اليدوي في النافذة');
  assert.match(cashierSrc, /unverified-wallet-balance.*رصيد المحفظة غير موثَّق/s,
    'رسالة الخطأ العربية للرصيد غير الموثَّق');
  assert.match(cashierSrc, /walletBalanceVerified: document\.getElementById\('walletBalanceVerified'\)\?\.checked/,
    'قراءة الدفع تحمل التأكيد');
  assert.match(cashierSrc, /walletBalanceVerified: payment\.walletBalanceVerified === true/,
    'لقطة الأوفلاين تحمل التأكيد');
  assert.match(cashierSrc, /walletBalanceSource/,
    'مصدر الرصيد يُسجَّل مع الفاتورة');
});

test('3) المستودع: مصدر رصيد المحفظة يُكتب في الفاتورة كما أرسله الكاشير', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/saleRequests/op-wallet': {
      cashierId: 'cashier1', status: 'pending', shiftId: 'shift1',
      items: [{ productId: 'tea', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'محفظة',
      paymentParts: [{ method: 'محفظة', amount: 10 }],
      received: 10, cashReceived: 0, walletBalance: 50, walletBalanceSource: 'manual-verified',
      restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
      customer: { name: '', phone: '', address: '' }
    }
  }), 'cashier1');
  const repo = loadRepository(fake);
  const result = await repo.processSaleRequest('op-wallet');
  assert.equal(fake.get('sales', result.saleId).walletBalanceSource, 'manual-verified');
});

/* ---------- 4) وردية دون اتصال: رسالة ومسار آمن، بلا طابور ورديات ---------- */
test('4) offlineShiftMessage: سبب + مسار آمن للفتح والإغلاق', () => {
  const U = loadUtils();
  const open = U.offlineShiftMessage('open');
  assert.match(open, /رقم الوردية يُحجز من الخادم/, 'سبب منع الفتح الأوفلاين');
  assert.match(open, /أعد الاتصال ثم افتح الوردية/, 'المسار الآمن للفتح');
  assert.match(open, /مبيعاتك المحفوظة دون اتصال آمنة في الطابور/, 'طمأنة على مبيعات الأوفلاين');
  const close = U.offlineShiftMessage('close');
  assert.match(close, /يحتاج مبيعات الخادم لحظة الإغلاق/, 'سبب منع الإغلاق الأوفلاين');
  assert.match(close, /زامِن من مركز المزامنة، ثم أغلق الوردية/, 'المسار الآمن للإغلاق');
});

test('4) مدير الوردية يستخدم الرسالة الصريحة ويُظهر لافتة دون اتصال', () => {
  assert.match(appSrc, /MatgarUtils\.offlineShiftMessage\('open'\)/,
    'زر الفتح دون اتصال يستخدم الرسالة');
  assert.equal((appSrc.match(/MatgarUtils\.offlineShiftMessage\('close'\)/g) || []).length, 3,
    'زرا الإغلاق (ورديتي ووردية الغير) + لافتة نافذة الإغلاق يستخدمون الرسالة');
  assert.match(appSrc, /دون اتصال — \$\{esc\(MatgarUtils\.offlineShiftMessage\('open'\)\)\}/,
    'لافتة دون اتصال في نافذة الفتح');
  assert.match(appSrc, /دون اتصال — \$\{esc\(MatgarUtils\.offlineShiftMessage\('close'\)\)\}/,
    'لافتة دون اتصال في نافذة الإغلاق');
  assert.doesNotMatch(appSrc, /لا يوجد اتصال بالإنترنت — افتح الوردية بعد عودة الاتصال/,
    'رسالة الفتح القديمة بلا سبب زالت');
  assert.doesNotMatch(appSrc, /لا يوجد اتصال بالإنترنت — أغلق الوردية بعد عودة الاتصال/,
    'رسالة الإغلاق القديمة بلا سبب زالت');
});

/* ---------- 5) مزامنة مدير: حالة الوردية تُقرأ طازجة ---------- */
function managerSyncSetup({ localShifts, serverShifts, serverFails = false }) {
  const seen = [];
  const queue = createQueue([{
    clientOperationId: 'op-offline-1', status: 'pending', attempts: 0, nextAttemptAt: 0,
    createdAt: Date.now(),
    payload: {
      cashierId: 'cashier-1', cashierName: 'كاشير', shiftId: 'shift-old',
      items: [{ productId: 'p1', name: 'شاي', price: 10, qty: 1 }],
      total: 10, discount: 0, tax: 0, paymentMethod: 'نقدي',
      cashReceived: 10, received: 10, walletBalance: 0, deliveryFee: 0
    }
  }]);
  const matgarSales = {
    validatePayment() {},
    calculateSale({ lines, discount, deliveryFee }) {
      const total = lines.reduce((n, l) => n + Number(l.price || 0) * Number(l.qty || 0), 0)
        - Number(discount || 0) + Number(deliveryFee || 0);
      return {
        subtotal: total, discount: Number(discount || 0), tax: 0, total,
        paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: total }],
        cashReceived: total, received: total, walletBalance: 0, change: 0,
        deliveryFee: Number(deliveryFee || 0)
      };
    }
  };
  const harness = createCashier({
    extract: ['confirmSale', 'confirmSaleViaCollections', 'syncOfflineSales', 'scheduleOfflineRetry'],
    queue,
    online: true,
    openShift: { id: 'shift-admin', status: 'open' },
    currentUser: { id: 'admin-1', name: 'مدير', role: 'admin' },
    collections: {
      readShiftById: async id => {
        if (serverFails) throw new Error('network-down');
        return serverShifts[id] ? { ...serverShifts[id] } : null;
      },
      createSaleRequest: async (payload, id) => { seen.push({ ...payload }); return id; },
      processSaleRequest: async id => ({ saleId: id, invoiceNo: 1001 })
    },
    matgarSales,
    createClientOperationId: () => 'op-generated',
    state: {
      products: [{ id: 'p1', qty: 100 }], deletedProducts: [], sales: [], moves: [],
      shifts: localShifts,
      settings: { taxRate: 0 }
    }
  });
  return { harness, queue, seen };
}

test('5) مزامنة مدير: وردية مغلقة محليًا ومفتوحة على الخادم لا تُسقط', async () => {
  const { harness, queue, seen } = managerSyncSetup({
    localShifts: [
      { id: 'shift-old', status: 'closed' },
      { id: 'shift-admin', status: 'open' }
    ],
    serverShifts: { 'shift-old': { id: 'shift-old', status: 'open' } }
  });
  await harness.api.syncOfflineSales(true);
  assert.equal(seen.length, 1, 'المزامنة لم تحاول أصلًا');
  assert.equal(seen[0].shiftId, 'shift-old',
    'وردية مفتوحة فعلًا أُسقطت بلا وردية بسبب نسخة محلية قديمة');
  assert.equal(queue.store.size, 0, 'الفاتورة اكتملت');
});

test('5) مزامنة مدير: وردية مفتوحة محليًا ومغلقة على الخادم تُسقط بلا وردية', async () => {
  const { harness, seen } = managerSyncSetup({
    localShifts: [
      { id: 'shift-old', status: 'open' },
      { id: 'shift-admin', status: 'open' }
    ],
    serverShifts: { 'shift-old': { id: 'shift-old', status: 'closed' } }
  });
  await harness.api.syncOfflineSales(true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].shiftId, null,
    'وردية مغلقة فعلًا بقيت مسندة بسبب نسخة محلية قديمة');
});

test('5) مزامنة مدير: فشل قراءة الخادم يبقي القرار المحلي لا يُسقط بصمت', async () => {
  const { harness, seen } = managerSyncSetup({
    localShifts: [
      { id: 'shift-old', status: 'open' },
      { id: 'shift-admin', status: 'open' }
    ],
    serverShifts: {},
    serverFails: true
  });
  await harness.api.syncOfflineSales(true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].shiftId, 'shift-old',
    'فشل القراءة أسقط وردية مفتوحة محليًا بدل إبقائها');
});

test('5) المستودع: readShiftById تقرأ وردية واحدة طازجة أو null', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/shifts/shift-old': { shiftNo: 3, status: 'open', openedAt: NOW - HOUR, openedById: 'cashier1', openingCash: 0, deleted: false }
  }), 'admin1');
  const repo = loadRepository(fake);
  assert.equal(typeof repo.readShiftById, 'function');
  const shift = await repo.readShiftById('shift-old');
  assert.equal(shift.status, 'open');
  assert.equal(await repo.readShiftById('shift-missing'), null);
  assert.equal(await repo.readShiftById(''), null);
});

test('5) المزامنة تجدّد وردياتي قبل الحلقة وتقرأ وردية الفاتورة طازجة', () => {
  assert.match(cashierSrc, /await refreshOwnShifts\(\);/,
    'syncOfflineSales تجدّد وردياتي قبل قرارات المزامنة');
  assert.match(cashierSrc, /freshShiftStatus\(payload\.shiftId\)/,
    'قرار وردية المدير يقرأ حالتها طازجة');
  assert.match(repoSrc, /async function readShiftById\(shiftId\)/,
    'readShiftById في المستودع');
});

/* ---------- 6) صاحب فاتورة زامَنها المدير يقدّم مطبخها/توصيلها ---------- */
test('6) القواعد: فرعا المطبخ والتوصيل يسمّيان originalCashierId مالكًا', () => {
  const kitchenBranch = rules.slice(
    rules.indexOf("changedOnly(['kitchenStatus'"),
    rules.indexOf("changedOnly(['deliveryStatus'"));
  assert.match(kitchenBranch, /resource\.data\.get\('originalCashierId', ''\) == request\.auth\.uid/,
    'فرع المطبخ بلا حق للمالك الأصلي');
  assert.match(kitchenBranch, /operationalSale\(resource\.data\)/,
    'فرع المطبخ يحفظ تقديم أي موظف لطلب مفتوح (محطة مشتركة)');
  const deliveryBranch = rules.slice(
    rules.indexOf("changedOnly(['deliveryStatus'"),
    rules.indexOf("changedOnly(['returned'"));
  assert.match(deliveryBranch, /resource\.data\.get\('originalCashierId', ''\) == request\.auth\.uid/,
    'فرع التوصيل بلا حق للمالك الأصلي');
});

test('6) المستودع: صاحب فاتورة زامَنها المدير يقدّم مطبخها وتوصيلها', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/sale-mgr': {
      invoiceNo: 1001, cashierId: 'admin1', cashierName: 'مدير',
      originalCashierId: 'cashier1', originalCashierName: 'كاشير',
      syncedById: 'admin1',
      items: [{ productId: 'tea', qty: 1 }], subtotal: 10, discount: 0, tax: 0,
      total: 10, paymentMethod: 'نقدي', received: 10, change: 0,
      returned: false, shiftId: null, kitchenStatus: 'new',
      deliveryStatus: 'new', date: NOW - HOUR, createdAt: ts(NOW - HOUR),
      restaurantOrder: { orderType: 'delivery', reference: '', note: '' }
    }
  }), 'cashier1');
  const repo = loadRepository(fake);
  assert.equal(await repo.updateSaleKitchenStatus('sale-mgr', { kitchenStatus: 'preparing', kitchenUpdatedAt: NOW }), true);
  assert.equal(fake.get('sales', 'sale-mgr').kitchenStatus, 'preparing',
    'تقديم المطبخ لفاتورة المدير عن صاحبها');
  assert.equal(await repo.updateDeliveryStatus('sale-mgr', 'on_way'), true);
  assert.equal(fake.get('sales', 'sale-mgr').deliveryStatus, 'on_way',
    'تقديم التوصيل لفاتورة المدير عن صاحبها');
});

/* ---------- 7) كمية كسرية: تطبيع roundQty في البيع والاسترجاع ---------- */
test('7) checkLocalSaleStock: كسرية تمر، والصفر/السالب/غير الرقمي يُرفض', () => {
  const U = loadUtils();
  const products = [{ id: 'rice', name: 'أرز', qty: 10, sellPrice: 20 }];
  assert.equal(U.checkLocalSaleStock([{ productId: 'rice', qty: 1.5 }], products), null,
    '1.5 كيلو تُقبل');
  assert.equal(U.checkLocalSaleStock([{ productId: 'rice', qty: 1.5000001 }], products), null,
    'غبار عشري يُطبَّع لا يُرفض');
  assert.equal(U.checkLocalSaleStock([{ productId: 'rice', qty: 0 }], products), 'كمية المنتج غير صالحة');
  assert.equal(U.checkLocalSaleStock([{ productId: 'rice', qty: -2 }], products), 'كمية المنتج غير صالحة');
  assert.equal(U.checkLocalSaleStock([{ productId: 'rice', qty: 'abc' }], products), 'كمية المنتج غير صالحة');
  assert.equal(U.checkLocalSaleStock([{ productId: 'rice', qty: 0.0000001 }], products), 'كمية المنتج غير صالحة',
    'كمية تصفّر بعد التطبيع تُرفض لا تُباع صفرًا');
  assert.equal(U.checkLocalSaleStock([{ productId: 'rice', qty: 11 }], products), 'المخزون غير كافٍ للمنتج: أرز',
    'فحص الكفاية ما زال يعمل على الكمية المطبَّعة');
});

function fractionalSaleSeed() {
  return seedStore({
    'stores/main/saleRequests/op-frac': {
      cashierId: 'cashier1', status: 'pending', shiftId: 'shift1',
      items: [{ productId: 'tea', qty: 1.5, size: '', modifiers: [], lineDiscount: 0 }],
      subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي',
      received: 15, cashReceived: 15,
      restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
      customer: { name: '', phone: '', address: '' }
    }
  });
}

test('7) المستودع: بيع بكمية 1.5 ينجح ويخصم 1.5 ويكتبها مطبَّعة', async () => {
  const fake = makeFakeFirestore(fractionalSaleSeed(), 'cashier1');
  const repo = loadRepository(fake);
  const result = await repo.processSaleRequest('op-frac');
  const sale = fake.get('sales', result.saleId);
  assert.ok(sale, 'الفاتورة حُفظت');
  assert.equal(sale.items[0].qty, 1.5, 'الكمية المطبَّعة في الفاتورة');
  assert.equal(fake.get('products', 'tea').qty, 98.5, 'المخزون خُصم 1.5 لا 1 ولا 2');
});

test('7) المستودع: استرجاع فاتورة مباعة بـ 1.5 ينجح ويعيد 1.5', async () => {
  const fake = makeFakeFirestore(fractionalSaleSeed(), 'cashier1');
  const repo = loadRepository(fake);
  const result = await repo.processSaleRequest('op-frac');
  const requestId = await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: result.saleId,
    items: [{ productId: 'tea', qty: 1.5 }]
  }, 'return_frac');
  const processed = await repo.processReturnRequest(requestId);
  assert.equal(processed.status, 'completed');
  assert.equal(fake.get('products', 'tea').qty, 100, 'المخزون عاد كاملًا');
  assert.equal(fake.get('sales', result.saleId).returned, true);
});

test('7) المستودع: استرجاع فاتورة قديمة بكمية 1.5000001 يُطابِق المباع', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/saleDust': {
      invoiceNo: 1001, cashierId: 'cashier1', cashierName: 'كاشير',
      items: [{ productId: 'tea', qty: 1.5000001, price: 10 }],
      subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي',
      received: 15, change: 0, returned: false, shiftId: 'shift1',
      date: NOW - HOUR, createdAt: ts(NOW - HOUR)
    }
  }), 'cashier1');
  const repo = loadRepository(fake);
  const requestId = await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: 'saleDust',
    items: [{ productId: 'tea', qty: 1.5 }]
  }, 'return_dust');
  const processed = await repo.processReturnRequest(requestId);
  assert.equal(processed.status, 'completed', 'غبار عشري في المباع لا يقتل استرجاعًا كاملًا');
  assert.equal(fake.get('products', 'tea').qty, 101.5, 'المخزون عاد بالمطبَّع 1.5');
});

/* ---------- نافذة الدفع في vm (بند 8 و9 و12): تحميل الدالة الحقيقية ---------- */
const PAY_MODAL_PREAMBLE = `function esc(s){ return String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function money(v){ return String(Number(v || 0)); }
const SPLIT_PART_FIELDS = [
  ['نقدي', 'splitCashInput'],
  ['بطاقة', 'splitCardInput'],
  ['محفظة', 'splitWalletInput']
];
let payModalDraft = null;
let selectedCustomer = null;
function cartLineKey(c){ return String(c.lineKey || c.productId); }
function lineTotal(c){ return Math.max(0, (Number(c.price)||0)*(Number(c.qty)||0) - (Number(c.discount)||0)); }
function cartTotal(){ return cart.reduce((s,c) => s + lineTotal(c), 0); }
function syncDeliveryFeeField() {
  const order = readRestaurantOrder();
  const zoneEl = document.getElementById('payDeliveryZone');
  if (zoneEl) zoneEl.value = order.deliveryZone || '';
  const feeEl = document.getElementById('payDeliveryFee');
  if (feeEl && feeEl.value === '') feeEl.value = order.deliveryFee ?? '';
}
function syncReferenceField() {}
function calculateModalPayment(lines){
  return MatgarSales.calculateSale({
    lines,
    discount: Number(document.getElementById('discountInput')?.value || 0),
    taxRate: state.settings.taxRate || 0,
    paymentMethod: document.getElementById('paymentMethod')?.value || 'نقدي',
    received: Number(document.getElementById('cashReceived')?.value || 0),
    walletBalance: document.getElementById('walletBalance')?.value,
    walletBalanceVerified: document.getElementById('walletBalanceVerified')?.checked === true,
    deliveryFee: Number(document.getElementById('payDeliveryFee')?.value || 0) || 0
  });
}`;

function loadPayModal({ currentUser, cart, settings, readOrder }) {
  const elements = new Map();
  const makeElement = id => {
    const el = {
      id, value: '', textContent: '', disabled: false, checked: false,
      style: {}, dataset: {},
      addEventListener() {}, removeEventListener() {},
      focus() {}, blur() {}, click() {},
      querySelector() { return null; }, querySelectorAll() { return []; }
    };
    elements.set(id, el);
    return el;
  };
  const captured = { html: '' };
  const context = {
    console,
    document: { getElementById: id => elements.get(id) || makeElement(id) },
    openModal: html => { captured.html = html; },
    closeModal: () => {},
    state: {
      settings: settings || {
        taxRate: 0, currency: 'ج.م', deliveryFee: 10,
        deliveryZones: [{ name: 'المعادي', fee: 20 }]
      }
    },
    currentUser: currentUser || { id: 'cashier1', name: 'كاشير', role: 'cashier' },
    cart: cart || [{ productId: 'tea', name: 'شاي', price: 10, qty: 2, discount: 0 }],
    readRestaurantOrder: readOrder || (() => ({
      orderType: 'dine_in', reference: 'طاولة 1', note: '',
      customerName: '', customerPhone: '', customerAddress: '', deliveryFee: 0, deliveryZone: ''
    }))
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(PAY_MODAL_PREAMBLE, context);
  vm.runInContext(utilsSrc, context);
  vm.runInContext(salesSrc, context);
  vm.runInContext(fnBody(cashierSrc, 'renderPayModal'), context);
  vm.runInContext('renderPayModal();', context);
  return { elements, html: captured.html, context };
}

/* ---------- 8) خصم الفاتورة: معطَّل للكاشير من أول النافذة ---------- */
test('8) نافذة الدفع: الخصم معطَّل وموسوم «للمدير فقط» للكاشير، مفتوح للمدير', () => {
  const cashierModal = loadPayModal({ currentUser: { id: 'c1', role: 'cashier' } });
  assert.match(cashierModal.html, /id="discountInput"[^>]*disabled/,
    'حقل الخصم معطَّل للكاشير في HTML النافذة');
  assert.match(cashierModal.html, /للمدير فقط/, 'وسم «للمدير فقط» يوضح أن الخصم ليس للكاشير');
  const adminModal = loadPayModal({ currentUser: { id: 'a1', role: 'admin' } });
  assert.doesNotMatch(adminModal.html, /id="discountInput"[^>]*disabled/,
    'المدير يبقي حقل الخصم مفتوحًا');
  assert.doesNotMatch(adminModal.html, /للمدير فقط/,
    'وسم «للمدير فقط» لا يظهر للمدير');
  assert.match(cashierModal.html, /id="walletBalanceVerified"/,
    'خانة تأكيد المحفظة في النافذة (بند 3)');
});

test('8) الربط: الخصم يُفرض صفرًا بعد استعادة مسودة كاشير', () => {
  assert.match(cashierSrc, /if\(!isManagerDiscount\) document\.getElementById\('discountInput'\)\.value = '0';/,
    'استعادة المسودة تفرض صفرًا للخصم لغير المدير');
  assert.match(cashierSrc, /const isManagerDiscount = currentUser\?\.role === 'admin';/,
    'التعريف يعتمد الدور من المستخدم الحالي');
});

/* ---------- 9) رسوم التوصيل: انحراف عن المنطقة + رفض السالب ---------- */
test('9) deliveryFeeCheck: انحراف عن المنطقة والمساواة والسالب', () => {
  const U = loadUtils();
  const deviates = U.deliveryFeeCheck(25, 20);
  assert.equal(deviates.fee, 25);
  assert.equal(deviates.deviates, true, '25 ≠ 20 منطقة');
  assert.equal(deviates.zoneFee, 20);
  assert.equal(deviates.negative, false);
  assert.equal(U.deliveryFeeCheck(20, 20).deviates, false, 'تساوي المنطقة ليس انحرافًا');
  assert.equal(U.deliveryFeeCheck(20.001, 20).deviates, false, 'قرش واحد غبار عشري لا يُحسب انحرافًا');
  assert.equal(U.deliveryFeeCheck(-5, 20).negative, true, 'سالب يُكشف');
  assert.equal(U.deliveryFeeCheck(-5, 20).fee, -5, 'السالب يُكشف بقيمته لا يُصفَّر بصمت');
  assert.equal(U.deliveryFeeCheck(0, null).deviates, false, 'بلا منطقة لا انحراف');
  assert.equal(U.deliveryFeeCheck('abc', 20).fee, 0, 'غير رقمي يُعامل صفرًا في الفحص لا سالبًا');
});

test('9) نافذة الدفع: ملاحظة انحراف الرسوم عن سعر المنطقة', () => {
  const modal = loadPayModal({
    readOrder: () => ({
      orderType: 'delivery', reference: '', note: '',
      customerName: 'عميل', customerPhone: '01000000000', customerAddress: 'المعادي',
      deliveryFee: 25, deliveryZone: 'المعادي'
    })
  });
  assert.match(modal.elements.get('payDeliveryFeeNote').textContent, /مختلفة عن سعر المنطقة/,
    'ملاحظة الانحراف (25 مقابل 20) تظهر تحت حقل الرسوم');
  assert.match(modal.elements.get('payDeliveryFeeNote').textContent, /20/,
    'ملاحظة الانحراف تذكر سعر المنطقة');
  const equalModal = loadPayModal({
    readOrder: () => ({
      orderType: 'delivery', reference: '', note: '',
      customerName: 'عميل', customerPhone: '01000000000', customerAddress: 'المعادي',
      deliveryFee: 20, deliveryZone: 'المعادي'
    })
  });
  assert.equal(equalModal.elements.get('payDeliveryFeeNote').textContent, '',
    'الرسوم المطابقة للمنطقة بلا ملاحظة');
});

function confirmSaleSetup({ readOrder, feeValue, walletVerified = true }) {
  const seen = [];
  const queue = createQueue([]);
  const matgarSales = {
    validatePayment(payment) {
      if (payment.total <= 0) throw new Error('invalid-total');
      if (payment.walletBalanceVerified === false && payment.paymentParts
        && payment.paymentParts.some(p => p.method === 'محفظة')) {
        throw new Error('unverified-wallet-balance');
      }
    },
    calculateSale({ lines, discount, deliveryFee }) {
      const total = lines.reduce((n, l) => n + Number(l.price || 0) * Number(l.qty || 0), 0)
        - Number(discount || 0) + Number(deliveryFee || 0);
      return {
        subtotal: total, discount: Number(discount || 0), tax: 0, total,
        paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: total }],
        cashReceived: total, received: total, walletBalance: 0, walletBalanceVerified,
        change: 0, deliveryFee: Number(deliveryFee || 0)
      };
    }
  };
  const harness = createCashier({
    extract: ['confirmSale', 'confirmSaleViaCollections', 'onlineSaleOperationId'],
    queue,
    online: true,
    openShift: { id: 'shift-1', status: 'open' },
    currentUser: { id: 'cashier1', name: 'كاشير', role: 'cashier' },
    collections: {
      createSaleRequest: async (payload, id) => { seen.push({ ...payload, restaurantOrder: { ...payload.restaurantOrder } }); return id; },
      processSaleRequest: async id => ({ saleId: id, invoiceNo: 1001 })
    },
    matgarSales,
    createClientOperationId: () => 'op-generated',
    readRestaurantOrder: readOrder,
    state: {
      products: [{ id: 'p1', qty: 100 }], deletedProducts: [], sales: [], moves: [],
      shifts: [{ id: 'shift-1', status: 'open' }],
      settings: { taxRate: 0, deliveryFee: 10, deliveryZones: [{ name: 'المعادي', fee: 20 }] }
    }
  });
  harness.api.cart = [{ productId: 'p1', name: 'شاي', price: 10, qty: 1 }];
  if (feeValue !== undefined) {
    harness.context.document.getElementById('payDeliveryFee').value = feeValue;
  }
  return { harness, queue, seen };
}

test('9) تأكيد البيع: رسوم سالبة تُرفض برسالة ولا تصل إلى الخادم', async () => {
  const { harness, seen } = confirmSaleSetup({
    readOrder: () => ({
      orderType: 'delivery', reference: '', note: '',
      customerName: 'عميل', customerPhone: '01000000000', customerAddress: 'المعادي',
      deliveryFee: 25, deliveryZone: 'المعادي'
    }),
    feeValue: '-5'
  });
  const result = await harness.api.confirmSale();
  assert.equal(result, null, 'بيع برسوم سالبة مرفوض');
  assert.match(harness.calls.toasts.join('\n'), /رسوم التوصيل لا يمكن أن تكون سالبة/,
    'رسالة السالب تظهر للكاشير');
  assert.equal(seen.length, 0, 'لا طلب بيع إلى الخادم');
});

test('9) تأكيد البيع: رسوم منحرفة تُسجَّل في الطلب وتصل إلى الخادم', async () => {
  const { harness, seen } = confirmSaleSetup({
    readOrder: () => ({
      orderType: 'delivery', reference: '', note: '',
      customerName: 'عميل', customerPhone: '01000000000', customerAddress: 'المعادي',
      deliveryFee: 25, deliveryZone: 'المعادي'
    })
  });
  const result = await harness.api.confirmSale();
  assert.ok(result, 'بيع برسوم منحرفة لا يُرفض — يُعلَّم فقط');
  assert.equal(seen.length, 1, 'طلب البيع وصل إلى الخادم');
  assert.equal(seen[0].restaurantOrder.deliveryFeeDeviatesFromZone, true,
    'علامة الانحراف في الطلب المرسل');
  assert.equal(seen[0].restaurantOrder.deliveryFeeZoneFee, 20,
    'سعر المنطقة في الطلب المرسل');
});

/* ---------- 10) طاولة بطلبين: كلاهما ظاهر وقابل للاختيار ---------- */
test('10) tablePickerOptions: طاولة بطلبين تعرضهما معًا، الأحدث أولًا', () => {
  const U = loadUtils();
  const sales = [
    {
      id: 's1', invoiceNo: 1001, kitchenStatus: 'new', returned: false, total: 50,
      date: NOW - 2 * HOUR, restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 1' },
      items: [{ productId: 'tea', qty: 1, price: 50 }]
    },
    {
      id: 's2', invoiceNo: 1002, kitchenStatus: 'preparing', returned: false, total: 30,
      date: NOW - HOUR, restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 1' },
      items: [{ productId: 'tea', qty: 3, price: 10 }]
    },
    {
      id: 's3', invoiceNo: 1003, kitchenStatus: 'served', returned: false, total: 20,
      date: NOW - HOUR, restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 1' },
      items: [{ productId: 'tea', qty: 2, price: 10 }]
    }
  ];
  const options = U.tablePickerOptions(sales, [], ['طاولة 1', 'طاولة 2']);
  const table1 = options.find(o => o.name === 'طاولة 1');
  assert.equal(table1.openCount, 3, 'المسلَّم أيضًا طلب مفتوح على الطاولة');
  assert.deepEqual([...table1.openSales.map(s => s.invoiceNo)], [1002, 1003, 1001],
    'الأحدث أولًا — الفاتورة الأحدث لم تعد مخفية خلف الأقدم');
  assert.equal(table1.openSales[0].itemCount, 3, 'عدد الأصناف لكل طلب');
  assert.equal(options.find(o => o.name === 'طاولة 2').openCount, 0);
  const legacy = U.tablePickerOptions(
    [{ id: 's4', invoiceNo: 1004, kitchenStatus: 'new', returned: false, total: 10, date: null,
       restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2' },
       items: [{ productId: 'tea', qty: 1 }] }], [], ['طاولة 2']);
  assert.equal(legacy[0].openCount, 1, 'فاتورة بلا تاريخ تظهر في طاولتها');
});

test('10) الربط: بطاقة الطاولة وبطاقة اختيار الطلب تعرضان كل الطلبات', () => {
  assert.match(appSrc, /table\.openCount > 1/,
    'بطاقة الطاولة تميّز الطاولة متعددة الطلبات');
  assert.match(appSrc, /طلبات مفتوحة: \$\{table\.openSales\.map\(s => '#' \+ \(s\.invoiceNo/,
    'بطاقة الطاولة تذكر أرقام الفواتير المفتوحة');
  assert.match(appSrc, /function openTableOrdersChooser\(name, sales\)/,
    'نافذة اختيار الطلب موجودة');
  assert.match(appSrc, /openTableOrdersChooser\(name, tableSales\)/,
    'بطاقة الطاولة المزدحمة تفتح نافذة الاختيار بكل الطلبات');
  assert.match(appSrc, /data-table-choose-sale/,
    'كل طلب في النافذة زر اختيار خاص به');
  assert.match(cashierSrc, /مشغولة \(\$\{o\.openCount\} طلبات:/,
    'المنتقي يذكر عدد الطلبات في الطاولة المشغولة');
});

/* ---------- 11) بصمة البيع: الدفع والطاولة والعميل يميّزون البيع ---------- */
function fingerprintSetup() {
  const harness = createCashier({
    extract: ['onlineSaleOperationId'],
    online: true,
    openShift: { id: 'shift-1', status: 'open' },
    currentUser: { id: 'cashier1', name: 'كاشير', role: 'cashier' },
    createClientOperationId: (() => { let n = 0; return () => 'op-' + (++n); })(),
    state: {
      products: [], deletedProducts: [], sales: [], moves: [],
      shifts: [{ id: 'shift-1', status: 'open' }],
      settings: { taxRate: 0 }
    }
  });
  // تخزين تبويب حقيقي (خريطة) حتى يتذكر onlineSaleOperationId
  // بصمات سابقة كما في المتصفح — بلا sessionStorage لا تعود
  // بصمة قديمة بعد بصمة أخرى (h-8)، فيبدو الاسم/الملاحظة
  // مميِّزًا خطأً.
  harness.context.sessionStorage = {
    _m: new Map(),
    getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
    setItem(k, v) { this._m.set(k, String(v)); },
    removeItem(k) { this._m.delete(k); }
  };
  harness.api.cart = [{ productId: 'p1', name: 'شاي', price: 10, qty: 1 }];
  harness.api.restaurantOrder = {
    orderType: 'dine_in', reference: 'طاولة 1', note: '',
    customerName: 'أحمد', customerPhone: '01000000000', customerAddress: ''
  };
  const payment = (method, parts) => ({
    subtotal: 10, discount: 0, tax: 0, total: 10,
    paymentMethod: method, paymentParts: parts || [{ method, amount: 10 }],
    cashReceived: 10, received: 10, walletBalance: 0, change: 0, deliveryFee: 0
  });
  return { harness, payment };
}

test('11) بصمة البيع: نفس المدخلات = نفس البصمة؛ اختلاف الدفع/الطاولة/الهاتف = بصمة أخرى', () => {
  const { harness, payment } = fingerprintSetup();
  const base = payment('نقدي');
  const id1 = harness.api.onlineSaleOperationId(base, 'shift-1');
  const idSame = harness.api.onlineSaleOperationId(payment('نقدي'), 'shift-1');
  assert.equal(idSame, id1, 'إعادة تأكيد نفس البيع تعيد نفس البصمة (بلا تكرار)');
  harness.api.restaurantOrder = { ...harness.api.restaurantOrder, reference: 'طاولة 2' };
  const idTable = harness.api.onlineSaleOperationId(payment('نقدي'), 'shift-1');
  assert.notEqual(idTable, id1, 'طاولة أخرى = بيع آخر لا يُطابِق الأول');
  harness.api.restaurantOrder = { ...harness.api.restaurantOrder, reference: 'طاولة 1' };
  const idCard = harness.api.onlineSaleOperationId(payment('بطاقة'), 'shift-1');
  assert.notEqual(idCard, id1, 'طريقة دفع أخرى = بيع آخر');
  const idSplit = harness.api.onlineSaleOperationId(
    payment('تقسيم', [{ method: 'نقدي', amount: 5 }, { method: 'بطاقة', amount: 5 }]), 'shift-1');
  assert.notEqual(idSplit, id1, 'تقسيم مختلف = بيع آخر');
  harness.api.restaurantOrder = { ...harness.api.restaurantOrder, customerPhone: '01000000001' };
  const idPhone = harness.api.onlineSaleOperationId(payment('نقدي'), 'shift-1');
  assert.notEqual(idPhone, id1, 'هاتف عميل آخر = بيع آخر');
  harness.api.restaurantOrder = {
    orderType: 'dine_in', reference: 'طاولة 1', note: 'ملاحظة مختلفة',
    customerName: 'محمد', customerPhone: '01000000000', customerAddress: ''
  };
  const idNameOnly = harness.api.onlineSaleOperationId(payment('نقدي'), 'shift-1');
  assert.equal(idNameOnly, id1,
    'الاسم/الملاحظة وحدها لا تغيّر البصمة (h-8: إعادة بعد نجاح بلا رد لا تتكرر)');
});

test('11) الربط: البصمة تقرأ الدفع ونوع الطلب والطاولة والهاتف', () => {
  assert.match(cashierSrc, /paymentMethod: payment\.paymentMethod/,
    'البصمة تقرأ طريقة الدفع');
  assert.match(cashierSrc, /paymentParts: \(payment\.paymentParts \|\| \[\]\)\.map\(part =>/,
    'البصمة تقرأ أجزاء الدفع');
  assert.match(cashierSrc, /orderType: restaurantOrder\.orderType/,
    'البصمة تقرأ نوع الطلب');
  assert.match(cashierSrc, /tableReference: restaurantOrder\.orderType === 'dine_in' \? \(restaurantOrder\.reference \|\| ''\) : ''/,
    'البصمة تقرأ مرجع الطاولة للصالة فقط');
  assert.match(cashierSrc, /customerPhone: MatgarUtils\.normalizeCustomerPhone\(restaurantOrder\.customerPhone/,
    'البصمة تقرأ هاتف العميل مطبَّعًا');
});

/* ---------- 12) إجمالي صفر: رفض مبكر في التأكيد وفي النافذة ---------- */
test('12) تأكيد البيع: إجمالي صفر يُرفض في أول التأكيد قبل أي خادم', async () => {
  const queue = createQueue([]);
  const seen = [];
  const harness = createCashier({
    extract: ['confirmSale'],
    queue,
    online: true,
    openShift: { id: 'shift-1', status: 'open' },
    currentUser: { id: 'cashier1', name: 'كاشير', role: 'cashier' },
    collections: {
      createSaleRequest: async payload => { seen.push(payload); return 'op-generated'; },
      processSaleRequest: async id => ({ saleId: id, invoiceNo: 1001 })
    },
    createClientOperationId: () => 'op-generated',
    state: {
      products: [{ id: 'p1', qty: 100 }], deletedProducts: [], sales: [], moves: [],
      shifts: [{ id: 'shift-1', status: 'open' }],
      settings: { taxRate: 0 }
    }
  });
  harness.api.cart = [{ productId: 'p1', name: 'شاي', price: 0, qty: 1 }];
  const result = await harness.api.confirmSale();
  assert.equal(result, null, 'بيع بإجمالي صفر مرفوض');
  assert.match(harness.calls.toasts.join('\n'), /إجمالي الفاتورة صفر — لا بيع بلا مبلغ/,
    'رسالة الرفع المبكر واضحة');
  assert.equal(seen.length, 0, 'لا طلب بيع ولا عملية إلى الخادم');
  assert.equal(queue.store.size, 0, 'ولا لقطة أوفلاين');
});

test('12) تأكيد البيع: إجمالي موجب يمرّ بالرفض المبكر إلى الخادم', async () => {
  const queue = createQueue([]);
  const seen = [];
  const matgarSales = {
    validatePayment() {},
    calculateSale({ lines, discount, deliveryFee }) {
      const total = lines.reduce((n, l) => n + Number(l.price || 0) * Number(l.qty || 0), 0)
        - Number(discount || 0) + Number(deliveryFee || 0);
      return {
        subtotal: total, discount: Number(discount || 0), tax: 0, total,
        paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: total }],
        cashReceived: total, received: total, walletBalance: 0, change: 0,
        deliveryFee: Number(deliveryFee || 0)
      };
    }
  };
  const harness = createCashier({
    extract: ['confirmSale', 'confirmSaleViaCollections', 'onlineSaleOperationId'],
    queue,
    online: true,
    openShift: { id: 'shift-1', status: 'open' },
    currentUser: { id: 'cashier1', name: 'كاشير', role: 'cashier' },
    collections: {
      createSaleRequest: async (payload, id) => { seen.push(payload); return id; },
      processSaleRequest: async id => ({ saleId: id, invoiceNo: 1001 })
    },
    matgarSales,
    createClientOperationId: () => 'op-generated',
    state: {
      products: [{ id: 'p1', qty: 100 }], deletedProducts: [], sales: [], moves: [],
      shifts: [{ id: 'shift-1', status: 'open' }],
      settings: { taxRate: 0 }
    }
  });
  harness.api.cart = [{ productId: 'p1', name: 'شاي', price: 10, qty: 1 }];
  const result = await harness.api.confirmSale();
  assert.ok(result, 'بيع بمبلغ موجب يُكمل');
  assert.equal(seen.length, 1, 'طلب البيع وصل إلى الخادم');
});

test('12) نافذة الدفع: زر التأكيد معطَّل عند إجمالي صفر ومفتوح عند مبلغ موجب', () => {
  const zeroModal = loadPayModal({
    cart: [{ productId: 'tea', name: 'شاي', price: 0, qty: 1, discount: 0 }]
  });
  assert.equal(zeroModal.elements.get('confirmSaleBtn').disabled, true,
    'زر التأكيد معطَّل عندما لا مبلغ في الفاتورة');
  const okModal = loadPayModal({
    cart: [{ productId: 'tea', name: 'شاي', price: 10, qty: 1, discount: 0 }]
  });
  assert.equal(okModal.elements.get('confirmSaleBtn').disabled, false,
    'زر التأكيد مفتوح عندما يوجد مبلغ');
});

test('12) الربط: فحص الإجمالي قبل setSaleInProgress في المسارين', () => {
  const fn = fnBody(cashierSrc, 'confirmSale');
  const checkAt = fn.indexOf('إجمالي الفاتورة صفر');
  const progressAt = fn.indexOf('setSaleInProgress(true)');
  assert.ok(checkAt > 0 && progressAt > 0 && checkAt < progressAt,
    'فحص الإجمالي يسبق بدء عملية البيع');
  assert.match(cashierSrc, /confirmEl\.disabled = !\(payment\.total > 0\)/,
    'نافذة الدفع تعطّل التأكيد عند إجمالي صفر');
});

/* ---------- 3) تأكيد البيع: محفظة بلا تأكيد تُرفض في المسار الكامل ---------- */
test('3) تأكيد البيع: محفظة بلا تأكيد رصيد تُرفض، وبتأكيد تُكمل', async () => {
  const matgarSales = loadSales();
  const walletPayment = verified => ({
    subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'محفظة',
    paymentParts: [{ method: 'محفظة', amount: 10 }],
    cashReceived: 0, received: 10, walletBalance: 50, walletBalanceVerified: verified,
    change: 0, deliveryFee: 0
  });
  async function run(verified) {
    const seen = [];
    const harness = createCashier({
      extract: ['confirmSale', 'confirmSaleViaCollections', 'onlineSaleOperationId'],
      queue: createQueue([]),
      online: true,
      openShift: { id: 'shift-1', status: 'open' },
      currentUser: { id: 'cashier1', name: 'كاشير', role: 'cashier' },
      collections: {
        createSaleRequest: async (payload, id) => { seen.push(payload); return id; },
        processSaleRequest: async id => ({ saleId: id, invoiceNo: 1001 })
      },
      matgarSales,
      createClientOperationId: () => 'op-generated',
      calculateModalPayment: () => walletPayment(verified),
      // مرآة paymentErrorMessage الحقيقية للرمز الجديد فقط
      // (الافتراضي في الـ harness يرجع '' لكل رمز).
      paymentErrorMessage: e => e.message === 'unverified-wallet-balance'
        ? 'رصيد المحفظة غير موثَّق — تأكد من الرصيد قبل البيع' : '',
      state: {
        products: [{ id: 'p1', qty: 100 }], deletedProducts: [], sales: [], moves: [],
        shifts: [{ id: 'shift-1', status: 'open' }],
        settings: { taxRate: 0 }
      }
    });
    harness.api.cart = [{ productId: 'p1', name: 'شاي', price: 10, qty: 1 }];
    const result = await harness.api.confirmSale();
    return { harness, seen, result };
  }
  const bad = await run(false);
  assert.equal(bad.result, null, 'محفظة بلا تأكيد مرفوضة في المسار الكامل');
  assert.match(bad.harness.calls.toasts.join('\n'), /رصيد المحفظة غير موثَّق/,
    'رسالة المحفظة غير الموثَّقة تظهر للكاشير');
  assert.equal(bad.seen.length, 0, 'لا طلب بيع إلى الخادم');
  const good = await run(true);
  assert.ok(good.result, 'محفظة بتأكيد صريح تُكمل');
  assert.equal(good.seen.length, 1);
  assert.equal(good.seen[0].walletBalanceSource, 'manual-verified',
    'مصدر الرصيد اليدوي المؤكَّد مسجَّل في الطلب');
});
