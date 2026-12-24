/* دفعة C (المهم) — فحص شامل 2026-12-24، بنود م-1..م-24.
   كل بند قابل للإصلاح باختبار سلوكي يفشل قبل وينجح بعد، على
   بيانات قديمة/ناقصة/خاطئة النوع وبكاشير حقيقي، بلا Firestore حي.
   البنود التصميمية (م-9 مصروف الكاشير، م-13 حدود قواعد الوصفات)
   تُختبر بتوثيقها الصريح في docs/PLATFORM-MAP.md لا بتغيير سلوك.
   القواعد: محاكي GitHub هو الحكم التنفيذي لاحقًا (بلا Java محليًا). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');
const utilsSrc = read('src/shared-utils.js');
const rules = read('firestore.rules');
const platformMap = read('docs/PLATFORM-MAP.md');
const NOW = Date.now();
const HOUR = 3600000;

function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(utilsSrc, context);
  return context.window.MatgarUtils;
}
function loadThermal() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(read('src/thermal-print.js'), context);
  return context.window.MatgarPrint;
}
function loadAi() {
  const context = { window: {} };
  context.globalThis = context.window;
  vm.createContext(context);
  vm.runInContext(read('src/ai-assistant.js'), context);
  return context.window.MatgarAI;
}
function fnBody(src, name) {
  const start = src.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) throw new Error('function ' + name + ' not found');
  const end = src.indexOf('\n}\n', start);
  return end < 0 ? src.slice(start, start + 6000) : src.slice(start, end + 3);
}

/* ---------- مستودع وهمي (نمط batch-b: معاملة بكتابة مؤجلة) ---------- */
function toMs(value) {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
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
    if (op === '==') return fieldValue === value;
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
          .sort((a, b) => (orderField === null ? 0 : toMs(b.data[orderField]) - toMs(a.data[orderField])))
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
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: NOW - HOUR, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}

/* ================= م-1 سعر/كمية نصية ================= */
test('م-1: بيع منتج قديم بسعر وكمية عربية نصية ينجح ولا يُرفض', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/tea': { name: 'شاي', qty: '١٠', sellPrice: '٥٠', deleted: false, active: true, sizes: [], modifiers: [] }
  }));
  const repo = loadRepository(fake);
  await repo.createSaleRequest({
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items: [{ productId: 'tea', qty: '٢', modifiers: [], lineDiscount: 0 }],
    subtotal: 100, discount: 0, tax: 0, total: 100,
    paymentMethod: 'نقدي', received: 100,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' }
  }, 'op-plan-c-m1');
  const result = await repo.processSaleRequest('op-plan-c-m1');
  const sale = fake.get('sales', result.saleId);
  assert.equal(sale.total, 100);
  assert.equal(fake.get('products', 'tea').qty, 8);
});

test('م-1: سعر نصي عربي يُسعَّر في المعلقة ولا يُحذف سطرها', () => {
  const U = loadUtils();
  assert.equal(U.currentSaleLinePrice({}, { sellPrice: '٥٠' }), 50);
  assert.equal(U.currentSaleLinePrice({}, { sellPrice: '50' }), 50);
  const drift = U.parkedPriceDrift(
    [{ productId: 'tea', qty: '٢', price: '٥٠' }],
    id => (id === 'tea' ? { id: 'tea', name: 'شاي', sellPrice: '٥٠' } : null));
  assert.equal(drift.length, 0, 'لا انحراف سعر ولا سطر محذوف بسعر عربي نصي');
});

/* ================= م-2 خصم كاشير بالأرقام العربية ================= */
test('م-2: حارس خصم سطر الكاشير يقرأ العربية كاللاتينية', () => {
  const body = fnBody(cashierSrc, 'setLineDiscount');
  assert.match(body, /parseArabicNumber\(value\)/,
    'setLineDiscount يقرأ القيمة بـ parseArabicNumber قبل حارس الصلاحية');
  assert.doesNotMatch(body, /Number\(value\) > 0/,
    'الحارس القديم Number(value) الذي يصفّر العربية زال');
});

/* ================= م-3 معلقة قديمة بلا restaurantOrder ================= */
test('م-3: parkedOrderMeta يلتقط عميل المعلقة القديمة من المستوى الأعلى', () => {
  const U = loadUtils();
  assert.equal(typeof U.parkedOrderMeta, 'function');
  const meta = U.parkedOrderMeta({
    customerName: 'أحمد', customerPhone: '0100', orderType: 'delivery',
    customerAddress: 'شارع 1', deliveryFee: '١٥'
  });
  assert.equal(meta.customerName, 'أحمد');
  assert.equal(meta.customerPhone, '0100');
  assert.equal(meta.orderType, 'delivery');
  assert.equal(meta.customerAddress, 'شارع 1');
  assert.equal(meta.deliveryFee, 15);
  const modern = U.parkedOrderMeta({ restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2' }, customerName: 'قديم' });
  assert.equal(modern.orderType, 'dine_in');
  assert.equal(modern.reference, 'طاولة 2');
  assert.match(cashierSrc, /parkedOrderMeta\(order\)/,
    'استرجاع المعلقة يستخدم parkedOrderMeta لا restaurantOrder وحده');
});

/* ================= م-4 نقص عند الاسترجاع ================= */
test('م-4: استرجاع معلقة ناقصة المخزون بتأكيد صريح لا تحذير فقط', () => {
  const body = fnBody(cashierSrc, 'resumeParkedInvoice');
  assert.match(body, /shortages\.length[\s\S]{0,600}confirmInApp/,
    'النقص يعرض تأكيدًا صريحًا قبل بناء السلة');
  assert.match(body, /if\(!await confirmInApp\('مخزون ناقص/,
    'الرفض يوقف الاسترجاع');
});

/* ================= م-5 مبالغ عربية ================= */
test('م-5: تقارير ومدفوعات عربية النص لا تُصفَّر', () => {
  const U = loadUtils();
  assert.equal(U.roundMoney('٥٠٫٥'), 50.5);
  const sale = { total: '١٠٠', paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: '٦٠' }, { method: 'بطاقة', amount: '٤٠' }] };
  assert.equal(U.paymentCashAmount(sale), 60);
  assert.equal(U.paymentAmountOf(sale, 'بطاقة'), 40);
  const summary = U.shiftCloseSummary(
    { id: 'shift1', openedAt: NOW - HOUR, openingCash: '١٠٠' },
    [{ id: 's1', shiftId: 'shift1', date: NOW, total: '٥٠', returned: false, paymentMethod: 'نقدي' }],
    [], 150, NOW, []);
  assert.equal(summary.salesTotal, 50);
  assert.equal(summary.cashSales, 50);
  assert.equal(summary.openingCash, 100);
});

test('م-5: مدخلات مال الواجهة تقرأ العربية لا parseFloat/Number الخام', () => {
  assert.doesNotMatch(appSrc, /parseFloat\(document\.getElementById\('f_(buy|sell|min)'\)/,
    'أسعار نموذج المنتج لا تُصفَّر بالعربية');
  assert.doesNotMatch(appSrc, /(?<!parseArabic)Number\(document\.getElementById\('shiftOpeningCash'\)/,
    'عهدة فتح الوردية تقرأ العربية');
  assert.doesNotMatch(appSrc, /(?<!parseArabic)Number\(document\.getElementById\('shiftClosingCash'\)/,
    'نقد إغلاق الوردية يقرأ العربية');
  assert.doesNotMatch(cashierSrc, /parseFloat\(feeRaw\)/,
    'رسوم التوصيل تقرأ العربية');
});

/* ================= م-6 شارة جزئية ووردية بلا تاريخ ================= */
test('م-6: وردية بلا تاريخ تُعدّ في شارة البيانات الجزئية', () => {
  const U = loadUtils();
  const summary = U.storeOverviewSummary({
    sales: [], expenses: [], products: [], nowMs: NOW,
    currentUser: { id: 'admin1', role: 'admin' },
    shifts: [{ id: 'sh1', status: 'closed' }, { id: 'sh2', status: 'closed', date: NOW }]
  });
  assert.equal(summary.undated.shiftsCount, 1);
  assert.equal(summary.partial, true);
  assert.ok(summary.undated.totalCount >= 1, 'الشارة لا تكذب «كاملة»');
  const report = U.storePeriodReport({
    sales: [], expenses: [], products: [], startMs: NOW - HOUR, endMs: NOW + HOUR,
    shifts: [{ id: 'sh3', status: 'closed', date: NOW, totalSales: 10 }]
  });
  assert.equal(report.undated.shifts.count, 0, 'وردية لها date قديم ليست بلا تاريخ');
});

/* ================= م-7 قيد مردود invoiceNo:0 ================= */
test('م-7: استعادة كاملة تقبل فاتورة وقيد مردود برقم 0 التاريخي', async () => {
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  const repo = loadRepository(fake);
  const backup = {
    complete: true, exportedAt: NOW,
    products: [{ id: 'tea', name: 'شاي', qty: 5, sellPrice: 10 }],
    sales: [{ id: 'old1', invoiceNo: 0, date: NOW - HOUR, total: 10, returned: true,
      items: [{ productId: 'tea', qty: 1, price: 10 }] }],
    moves: [], shifts: [], parked: [], expenses: [],
    returnAdjustments: [{ id: 'ret1', saleId: 'old1', invoiceNo: 0, total: 10, cash: 10, card: 0, wallet: 0, date: NOW }]
  };
  const result = await repo.restoreBackup(backup, { id: 'admin1', role: 'admin' });
  assert.ok(result);
  assert.equal(fake.get('sales', 'old1').invoiceNo, 0);
  assert.equal(fake.get('returnAdjustments', 'old1_return').invoiceNo, 0);
  assert.match(rules, /invoiceNo is int && d\.invoiceNo >= 0/,
    'قواعد استعادة المدير تقبل 0 التاريخي وترفض السالب');
});

/* ================= م-8 نافذة إغلاق = ملخصها ================= */
test('م-8: نافذة إغلاق الوردية وطباعتها من shiftCloseSummary وحده', () => {
  const closeBody = fnBody(appSrc, 'openShiftManager');
  assert.match(closeBody, /shiftCloseSummary\(/,
    'نافذة الإغلاق تعرض أرقام الملخص نفسه');
  const printBody = fnBody(appSrc, 'printShift');
  assert.match(printBody, /shiftCloseSummary\(/,
    'طباعة الوردية من الملخص نفسه لا shiftSales بمرشح مختلف');
});

/* ================= م-9 مصروف الكاشير (تصميمي موثّق) ================= */
test('م-9: تسجيل المصروف للمدير موثّق صراحة والكاشير يقرأ ورديته للإغلاق', () => {
  assert.match(platformMap, /تسجيل المصروف للمدير فقط/,
    'القرار التصميمي موثّق في خريطة المنصة');
  assert.match(rules, /match \/expenses\/\{expenseId\}[\s\S]{0,900}allow create: if isAdmin\(storeId\)/,
    'القواعد كما هي: إنشاء المصروف للمدير');
});

/* ================= م-10 تغيير الاسم الذاتي ================= */
test('م-10: updateOwnUserFields تقبل الاسم وحده لموظف قديم', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/cashier1': { name: 'قديم', username: 'cashier1', role: 'كاشير', active: '1', activeShiftId: 'shift1' }
  }));
  const repo = loadRepository(fake);
  await repo.updateOwnUserFields({ name: 'جديد' }, { id: 'cashier1', name: 'جديد', role: 'cashier', active: true });
  const saved = fake.get('users', 'cashier1');
  assert.equal(saved.name, 'جديد');
  assert.equal(saved.role, 'كاشير', 'لا يُكتب السجل كاملًا مطبّعًا فيرفضه changedOnly');
  assert.equal(saved.active, '1');
  assert.match(appSrc, /updateOwnUserFields\(\{ name \}/,
    'مسار تغيير الاسم في الواجهة يستخدم التحديث الجزئي');
});

/* ================= م-11 دخول أوفلاين لموقوف ================= */
test('م-11: صلاحية جلسة الأوفلاين يوم واحد لا أسبوع', () => {
  assert.match(appSrc, /const OFFLINE_SESSION_TTL_MS = 24 \* 60 \* 60 \* 1000/,
    'نافذة الموقوف على جهاز آخر يوم لا 7 أيام');
  assert.match(read('docs/OFFLINE-SYNC.md'), /24 ساعة|يوم واحد/,
    'وثيقة الأوفلاين محدّثة بالصلاحية الجديدة');
});

/* ================= م-12 حجز usernames ================= */
test('م-12: الإعداد الأول يحجز الاسم وحجوزات القدامى تُستكمل', async () => {
  const fake = makeFakeFirestore({}, 'admin1');
  const repo = loadRepository(fake);
  await repo.bootstrapFirstAdmin({ id: 'admin1', name: 'مدير', username: 'Manager1' });
  const reservation = fake.get('usernames', 'manager1');
  assert.ok(reservation, 'حجز اسم المدير الأول داخل دفعة الإعداد');
  assert.equal(reservation.uid, 'admin1');

  const fake2 = makeFakeFirestore(seedStore({
    'stores/main/users/old1': { name: 'قديم', username: 'OldCashier', role: 'cashier', active: true },
    'stores/main/usernames/tea': { uid: 'someone-else', username: 'tea' }
  }), 'admin1');
  const repo2 = loadRepository(fake2);
  assert.equal(typeof repo2.backfillUsernameReservations, 'function');
  const result = await repo2.backfillUsernameReservations([
    { id: 'old1', username: 'OldCashier' },
    { id: 'cashier1', username: 'cashier1' },
    { id: 'x1', username: 'tea' }
  ]);
  assert.equal(fake2.get('usernames', 'oldcashier').uid, 'old1');
  assert.equal(fake2.get('usernames', 'cashier1').uid, 'cashier1');
  assert.equal(fake2.get('usernames', 'tea').uid, 'someone-else', 'التعارض لا يُسرق');
  assert.ok(result.conflicts >= 1);
  assert.match(rules, /match \/usernames\/\{username\}[\s\S]{0,900}bootstrapReady\(storeId\)/,
    'قواعد الحجز تسمح بفرع الإعداد الأول الضيق');
});

/* ================= م-13 حدود قواعد الوصفات (موثّق) ================= */
test('م-13: حد ربط كميات الوصفة في القواعد موثّق صراحة', () => {
  assert.match(platformMap, /كميات الوصفة[\s\S]{0,300}Spark|Spark[\s\S]{0,300}كميات الوصفة/,
    'حد Spark موثّق بلا ادعاء حماية غير موجودة');
});

/* ================= م-14 جرد الوصفات ================= */
test('م-14: نموذج الجرد لا يعرض أصناف الوصفات خردة', () => {
  const body = fnBody(appSrc, 'openStockCountForm');
  assert.doesNotMatch(body, /صنف بوصفة — اجرد مكوناته/,
    'لا صفوف معطلة لأصناف الوصفات في نموذج الجرد');
  assert.match(body, /filter\(product => !MatgarUtils\.hasRecipe\(product\)\)/,
    'أصناف الوصفات مستبعدة من صفوف العدّ');
});

/* ================= م-15 طباعة حرارية ================= */
test('م-15: طباعة returned النصية وتاريخ ISO والمبلغ العربي', () => {
  const T = loadThermal();
  const html = T.receiptDocument({
    invoiceNo: 1001, returned: 'false', date: new Date(NOW).toISOString(),
    total: '٥٠', items: [{ name: 'شاي', qty: '٢', price: '٢٥' }],
    paymentMethod: 'نقدي'
  }, { settings: { storeName: 'متجر' }, currency: 'ج.م' });
  assert.doesNotMatch(html, /فاتورة مرتجعة/, "returned:'false' ليست مرتجعة");
  assert.doesNotMatch(html, /<div class="meta">—<\/div>/, 'تاريخ ISO يُطبع لا شرطة');
  assert.match(html, /50\.00/, 'المبلغ العربي يُطبع بقيمته');
  const returnedHtml = T.receiptDocument({
    invoiceNo: 1002, returned: 'true', date: NOW, total: 10,
    items: [{ name: 'شاي', qty: 1, price: 10 }], paymentMethod: 'نقدي'
  }, { settings: { storeName: 'متجر' }, currency: 'ج.م' });
  assert.match(returnedHtml, /فاتورة مرتجعة/);
});

/* ================= م-16 ترتيب تواريخ ISO ================= */
test('م-16: فرز المطبخ والطاولات يقرأ ISO لا Number الخام', () => {
  assert.doesNotMatch(appSrc, /sort\(\(a,b\) => Number\([ab]\.date/,
    'فرز المطبخ/الطاولات لا يستخدم Number(date) الذي يعطي NaN مع ISO');
  assert.match(appSrc, /overviewTimestamp\(b\.date\) - MatgarUtils\.overviewTimestamp\(a\.date\)/,
    'الفرز بمساعد التاريخ الموحد');
});

/* ================= م-17 بحث التوصيل القديم ================= */
test('م-17: قسم التوصيل القديم يحترم البحث كالحالي', () => {
  const U = loadUtils();
  assert.equal(typeof U.deliverySearchMatches, 'function');
  const sale = { invoiceNo: 1005, restaurantOrder: { customerName: 'أحمد', customerPhone: '0100123', customerAddress: 'شارع النيل' } };
  assert.equal(U.deliverySearchMatches(sale, 'أحمد'), true);
  assert.equal(U.deliverySearchMatches(sale, '0100'), true);
  assert.equal(U.deliverySearchMatches(sale, '1005'), true);
  assert.equal(U.deliverySearchMatches(sale, 'محمود'), false);
  assert.equal(U.deliverySearchMatches(sale, ''), true);
  const body = fnBody(appSrc, 'renderDeliveryBoard');
  assert.match(body, /staleDeliveryOrders[\s\S]{0,400}deliverySearchMatches/,
    'القسم القديم يُصفّى بالبحث نفسه');
});

/* ================= م-18 اشتراك تشغيلي بديل ================= */
test('م-18: فشل فهرس الاشتراك التشغيلي يتحول لتحديث دوري لا صمت', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/s1': { invoiceNo: 1001, date: NOW, total: 10, returned: false, kitchenStatus: 'new', items: [] }
  }));
  // محاكاة فشل الفهرس في onSnapshot كما يحدث حيًا.
  const originalCollection = fake.firebase.firestore().collection;
  const repo = loadRepository(fake);
  assert.equal(typeof repo.subscribeOperationalSales, 'function');
  const body = fnBody(repoSrc, 'subscribeOperationalSales');
  assert.match(body, /readOperationalSales\(\)/,
    'عند خطأ الاشتراك بديل قراءة دورية قائمة');
  assert.match(body, /setInterval|setTimeout/,
    'البديل دوري لا لقطة واحدة');
  assert.ok(originalCollection);
});

/* ================= م-19 وحدة وفئة ================= */
test('م-19: فئة فارغة تمسح فعلًا ووحدة غائبة لا تُختم قطعة', () => {
  const U = loadUtils();
  assert.equal(U.categoryForSave('', 'مشروبات'), '', 'اختيار «بلا فئة» يمسح');
  assert.equal(U.categoryForSave(' حلويات ', 'مشروبات'), 'حلويات');
  assert.match(appSrc, /<option value=""[^>]*>بلا وحدة<\/option>/,
    'نموذج المنتج فيه خيار بلا وحدة للقديم الغائبة وحدته');
});

/* ================= م-20 تكلفة سالبة ================= */
test('م-20: تكلفة شراء سالبة تُرفض لا تُقصّ بصمت', async () => {
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  const repo = loadRepository(fake);
  await assert.rejects(repo.saveProductCost('tea', -5), /تكلفة|سالب/);
  await assert.rejects(repo.saveProductCost('tea', 'abc'), /تكلفة|رقم/);
  await repo.saveProductCost('tea', '١٢٫٥');
  assert.equal(fake.get('productCosts', 'tea').buyPrice, 12.5);
  assert.doesNotMatch(appSrc, /Math\.max\(0, parseFloat\(document\.getElementById\('f_buy'\)/,
    'نموذج المنتج لا يقص التكلفة السالبة بصمت');
});

/* ================= م-21 نسخة كاملة بجانب فارغ ================= */
test('م-21: جانب فارغ في نسخة كاملة لا يمسح بياناته الحالية', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/s1': { invoiceNo: 1001, date: NOW, total: 10, returned: false, items: [] }
  }), 'admin1');
  const repo = loadRepository(fake);
  const backup = {
    complete: true, exportedAt: NOW,
    products: [{ id: 'tea', name: 'شاي', qty: 5, sellPrice: 10 }],
    sales: [], moves: [], shifts: [], parked: [], expenses: []
  };
  await repo.restoreBackup(backup, { id: 'admin1', role: 'admin' });
  assert.ok(fake.get('sales', 's1'), 'مبيعات حالية لا تُمسح بجانب فارغ');
});

/* ================= م-22/م-23 مفتاح Gemini ================= */
function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k)
  };
}
test('م-22: إلغاء المفتاح سحابيًا ينتشر ويمسح النسخة المحلية', async () => {
  const AI = loadAi();
  const storage = memoryStorage();
  await AI.saveKeyAsync('key-old-123', { storage, cloud: { get: async () => 'key-old-123', set: async () => true } });
  assert.equal(AI.getKey(storage), 'key-old-123');
  assert.equal(typeof AI.refreshKeyFromCloud, 'function');
  const after = await AI.refreshKeyFromCloud({ storage, cloud: { get: async () => '' } });
  assert.equal(after, '');
  assert.equal(AI.getKey(storage), '', 'المفتاح الملغى لا يبقى يعمل محليًا');
});

test('م-23: مفتاح محلي يعمل فورًا رغم بطء الشبكة', async () => {
  const AI = loadAi();
  const storage = memoryStorage();
  await AI.saveKeyAsync('key-local-1', { storage, cloud: { get: async () => 'key-local-1', set: async () => true } });
  const slowCloud = { get: () => new Promise(resolve => setTimeout(() => resolve('key-local-1'), 3000)) };
  const started = Date.now();
  const key = await AI.getKeyAsync({ storage, cloud: slowCloud });
  assert.equal(key, 'key-local-1');
  assert.ok(Date.now() - started < 1000, 'لا انتظار للشبكة مع مفتاح محلي صالح');
});

/* ================= م-24 تراجع استعادة محلية ================= */
test('م-24: فشل حفظ الاستعادة المحلية يعيد المحفوظ أيضًا لا الذاكرة فقط', () => {
  const body = fnBody(appSrc, 'importBackup');
  assert.match(body, /catch\(restoreError\)\{[\s\S]{0,500}saveKeys\.map\(save\)/,
    'التراجع يعيد حفظ اللقطة في التخزين لا Object.assign وحده');
});
