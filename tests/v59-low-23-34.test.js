/* اختبارات v59 — العيوب المنخفضة 23–34:
   23 تدقيق الكاشير لحسابه الشخصي مرفوض بالقواعد ويُبتلع بصمت.
   24 جلسة أوفلاين بهاش simpleHash الضعيف وصلاحية 7 أيام.
   25 معالج تنقل SW يعرض رد HTTP غير ناجح كما هو.
   26 مطابِق الجرد لا يطبّع حقل diff.
   27 normalizeSaleItems لا يطبّع lineDiscount/discount.
   28 مرآة السيرفر validatePayment بلا تقسيم دفع.
   29 مسار البيع القديم storeData يستخدم (p.qty||0) خامًا.
   30 lowStockProducts يعامل active='false' النصية كنشطة.
   31 عدّ غير رقمي في الجرد يصبح صفرًا بصمت.
   32 طاولة تظهر متاحة رغم فاتورة أقدم معلقة عليها.
   33 فاتورة قديمة بلا kitchenStatus: نية/سلوك متناقضان في المطبخ.
   34 عدّادات (مزامنة/معلقة) وprecache للـxlsx وتاريخ UTC لملخص اليوم.
   ملاحظة: عيب 30 كان قد عولج في الشجرة نفسها بمساعد isActiveFlag
   (يستبعد 'false' النصية) قبل هذا الملف — الاختبار يثبت السلوك الحالي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
vm.runInContext(read('src/data-schema.js'), context);
const { MatgarUtils, MatgarSchema } = context.window;

const rulesSrc = read('firestore.rules');
const appSrc = read('src/app.js');
const swSrc = read('sw.js');
const schemaSrc = read('src/data-schema.js');
const functionsSrc = read('functions/src/index.js');
const cashierSrc = read('src/cashier.js');
const queueSrc = read('src/offline-queue.js');
const indexSrc = read('index.html');
const repoSrc = read('src/collections-repository.js');

/* ---------- العيب 23: تدقيق تعديل الحساب الشخصي ---------- */

test('عيب 23: قواعد التدقيق تسمح للكاشير بفعل «تعديل حساب شخصي»', () => {
  assert.match(rulesSrc, /'تعديل حساب شخصي'/);
  const auditBlock = rulesSrc.slice(rulesSrc.indexOf('match /auditLog/'));
  assert.ok(auditBlock.includes('تعديل حساب شخصي'),
    'الفعل يجب أن يكون ضمن أفعال الكاشير المسموحة في auditLog');
});

test('عيب 23: فشل logAudit لا يُبتلع بصمت — يُسجَّل تحذير', () => {
  assert.match(appSrc, /console\.warn\('تعذر تسجيل قيد المراجعة:'/,
    'catch في logAudit يجب أن يحذّر بدل الابتلاع الصامت');
});

/* ---------- العيب 24: جلسة أوفلاين بالهاش القديم ---------- */

test('عيب 24: صلاحية جلسة الهاش القديم 24 ساعة لا 7 أيام', () => {
  assert.match(appSrc, /OFFLINE_LEGACY_HASH_TTL_MS = 24 \* 60 \* 60 \* 1000/);
  assert.ok(appSrc.includes('Math.min(') && appSrc.includes('legacyCap'),
    'readOfflineSession يجب أن يقصّر expiresAt للجلسات بلا verifier');
  assert.match(appSrc, /simpleHash تجزئة 32-bit غير مشفّرة/,
    'خطر simpleHash موثّق في موضعه');
});

/* ---------- العيب 25: تنقل SW ورد HTTP غير ناجح ---------- */

test('عيب 25: معالج التنقل يرفض رد HTTP غير الناجح فيُعرض الكاش', () => {
  const navBlock = swSrc.slice(swSrc.indexOf("request.mode === 'navigate'"));
  assert.match(navBlock, /if \(!response\.ok\) throw new Error\(`navigation http/);
});

/* ---------- العيب 26: تطبيع diff في الجرد ---------- */

test('عيب 26: مطابِق stockCounts يطبّع diff النصي رقميًا', () => {
  const { patch } = MatgarSchema.normalizeRecord('stockCounts', 'c1', {
    status: 'draft',
    lines: [
      { productId: 'p1', name: 'شاي', systemQty: '10', countedQty: '7', diffQty: '-3', diff: '-3' },
      { productId: 'p2', name: 'قهوة', systemQty: 5, countedQty: 5, diffQty: 0, diff: '0' }
    ]
  });
  assert.equal(typeof patch.lines[0].diff, 'number');
  assert.equal(patch.lines[0].diff, -3);
  assert.equal(patch.lines[0].diffQty, -3);
  assert.equal(patch.lines[1].diff, 0);
});

/* ---------- العيب 27: تطبيع خصم السطر ---------- */

test('عيب 27: normalizeSaleItems يطبّع lineDiscount وdiscount النصيين', () => {
  const { patch } = MatgarSchema.normalizeRecord('sales', 's1', {
    invoiceNo: 1, total: 100,
    items: [
      { name: 'شاي', qty: '2', price: '50', lineDiscount: '5.5', discount: '10' },
      { name: 'قهوة', qty: 1, unitPrice: '30', lineDiscount: 0 }
    ]
  });
  assert.equal(typeof patch.items[0].lineDiscount, 'number');
  assert.equal(patch.items[0].lineDiscount, 5.5);
  assert.equal(patch.items[0].discount, 10);
  assert.equal(patch.items[0].price, 50);
  assert.equal(patch.items[1].unitPrice, 30);
});

/* ---------- العيب 28: مرآة السيرفر للتقسيم ---------- */

// validatePayment داخلية في functions: تُستخرج مع مساعداتها وتُنفَّذ
// كما هي مكتوبة، مع HttpsError بديلة — بلا Firebase حقيقي.
function loadServerPayment() {
  const sandbox = {
    HttpsError: class HttpsError extends Error {
      constructor(code, message) { super(message); this.code = code; }
    },
    console
  };
  vm.createContext(sandbox);
  const take = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
  const helpers = [
    take(functionsSrc, 'function numberOrZero', 'function roundCents'),
    take(functionsSrc, 'function roundCents', 'function assertRequestAuth'),
    take(functionsSrc, "const SPLIT_METHODS", 'function resolveSalePayment'),
    take(functionsSrc, 'function centsOf', 'function resolveSalePayment'),
    take(functionsSrc, 'function resolveSalePayment', 'function validatePayment'),
    take(functionsSrc, 'function validatePayment', 'exports.processSaleRequest')
  ].join('\n');
  // MONEY_EPSILON معرّف أعلى الملف.
  vm.runInContext('const MONEY_EPSILON = 0.01;\n' + helpers, sandbox);
  vm.runInContext('this.__validate = validatePayment;', sandbox);
  return sandbox.__validate;
}
const serverValidatePayment = loadServerPayment();

test('عيب 28: السيرفر يقبل تقسيمًا صحيحًا (نقدي+بطاقة = الإجمالي)', () => {
  const payment = serverValidatePayment(
    { paymentMethod: 'تقسيم', paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }], cashReceived: 60 },
    100);
  assert.equal(payment.paymentMethod, 'تقسيم');
  assert.equal(payment.change, 0);
  assert.equal(payment.received, 100);
  assert.equal(Array.from(payment.parts, p => p.method).join(','), 'نقدي,بطاقة');
});

test('عيب 28: السيرفر يرفض تقسيمًا مجموعه لا يساوي الإجمالي', () => {
  assert.throws(() => serverValidatePayment(
    { paymentMethod: 'تقسيم', paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 30 }], cashReceived: 60 },
    100), /مجموع أجزاء الدفع/);
});

test('عيب 28: السيرفر يرفض تقسيمًا نقديه المسلَّم أقل من جزء النقدي', () => {
  assert.throws(() => serverValidatePayment(
    { paymentMethod: 'تقسيم', paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }], cashReceived: 50 },
    100), /جزء النقدي/);
});

test('عيب 28: السيرفر يقبل الدفع الأحادي كما قبل (نقدي/بطاقة)', () => {
  const cash = serverValidatePayment({ paymentMethod: 'نقدي', received: 120, cashReceived: 120 }, 100);
  assert.equal(cash.change, 20);
  assert.equal(cash.received, 120);
  const card = serverValidatePayment({ paymentMethod: 'بطاقة', received: 100 }, 100);
  assert.equal(card.change, 0);
  assert.throws(() => serverValidatePayment({ paymentMethod: 'آجل', received: 100 }, 100),
    /طريقة الدفع غير صالحة/);
});

test('عيب 28: فاتورة السيرفر تحفظ paymentParts والباقي من التقسيم', () => {
  assert.ok(functionsSrc.includes('paymentParts: payment.parts'),
    'سجل البيع في processSaleRequest يجب أن يحفظ الأجزاء');
  assert.ok(functionsSrc.includes('change: payment.change'),
    'الباقي يجب أن يُحسب من التقسيم لا من نقدي فقط');
  assert.ok(functionsSrc.includes('validatePayment(saleRequest, total)'),
    'الاستدعاء يمرّر الطلب كاملًا لا الطريقة فقط');
});

/* ---------- العيب 29: مسار البيع القديم ---------- */

test('عيب 29: مسار storeData يطبّع الكمية بـ Number قبل الفحص والطرح', () => {
  assert.ok(cashierSrc.includes('const available = p ? (Number(p.qty) || 0) : 0;'));
  assert.ok(cashierSrc.includes('p.qty = Math.round(Math.max(0, (Number(p.qty) || 0) - group.qty)'));
  const codeOnly = cashierSrc.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  assert.ok(!codeOnly.includes('(p.qty||0)'), 'لا يبقى استخدام خام (p.qty||0) في الكود');
});

/* ---------- العيب 30: active نصية 'false' ---------- */

test("عيب 30: lowStockProducts يستبعد active='false' النصية", () => {
  const products = [
    { id: 'p1', name: 'شاي مخفي نصًا', qty: 0, minQty: 5, active: 'false' },
    { id: 'p2', name: 'قهوة موقوفة', qty: 0, minQty: 5, active: false },
    { id: 'p3', name: 'سكر ظاهر', qty: 0, minQty: 5, active: true },
    { id: 'p4', name: 'لبن قديم بلا active', qty: 0, minQty: 5 }
  ];
  const names = MatgarUtils.lowStockProducts(products).map(p => p.name);
  assert.ok(!names.includes('شاي مخفي نصًا'));
  assert.ok(!names.includes('قهوة موقوفة'));
  assert.ok(names.includes('سكر ظاهر'));
  assert.ok(names.includes('لبن قديم بلا active'));
});

/* ---------- العيب 31: عدّ غير رقمي في الجرد ---------- */

test('عيب 31: الواجهة ترفض العدّ غير الرقمي برسالة بدل تصفيره', () => {
  assert.match(appSrc, /العدّ غير صحيح لـ:/);
  assert.ok(appSrc.includes('if(!Number.isFinite(value) || value < 0)'),
    'قيمة العدّ تُفحص رقميًا قبل الحفظ');
  assert.ok(!/counted\[input\.getAttribute\('data-product'\)\] = parseFloat\(input\.value\) \|\| 0/.test(appSrc),
    'لم يعد parseFloat || 0 يصفّر العدّ بصمت');
});

test('عيب 31: createStockCount يرفض العدّ غير الرقمي دفاعيًا أيضًا', () => {
  assert.match(repoSrc, /العدّ الفعلي يجب أن يكون رقمًا/);
});

/* ---------- العيب 32: طاولة وفاتورة أقدم معلقة ---------- */

test('عيب 32: طاولة مشغولة بفاتورة أقدم معلقة رغم تسليم الأحدث', () => {
  const sales = [
    { invoiceNo: 102, date: 2000, returned: false, kitchenStatus: 'served',
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3' } },
    { invoiceNo: 101, date: 1000, returned: false, kitchenStatus: 'ready',
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3' } }
  ];
  const table = MatgarUtils.tablePickerOptions(sales).find(t => t.name === 'طاولة 3');
  assert.equal(table.busy, true);
  assert.equal(table.invoiceNo, 101, 'المعروض من أقدم فاتورة معلقة لا الأحدث المسلَّمة');
  assert.equal(table.kitchenStatus, 'ready');
});

test('عيب 32: طاولة كل فواتيرها مسلَّمة تظهر متاحة', () => {
  const sales = [
    { invoiceNo: 102, date: 2000, returned: false, kitchenStatus: 'served',
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 1' } }
  ];
  const table = MatgarUtils.tablePickerOptions(sales).find(t => t.name === 'طاولة 1');
  assert.equal(table.busy, false);
});

/* ---------- العيب 33: فاتورة بلا kitchenStatus ---------- */

test('عيب 33: عدّادات المطبخ تستبعد فاتورة بلا kitchenStatus (ليست «جديد» ضمنيًا)', () => {
  const now = Date.now();
  const summary = MatgarUtils.storeOverviewSummary({
    currentUser: { role: 'admin', id: 'u1' },
    nowMs: now,
    sales: [
      { id: 's1', invoiceNo: 1, date: now, total: 50, kitchenStatus: 'new' },
      { id: 's2', invoiceNo: 2, date: now, total: 30 },
      { id: 's3', invoiceNo: 3, date: now, total: 20, kitchenStatus: 'served' }
    ],
    products: [], shifts: [], expenses: []
  });
  assert.equal(summary.kitchen.total, 1);
  assert.equal(summary.kitchen.counts.new, 1);
});

test('عيب 33: renderKitchen وبديل readKitchenPending يستبعدان الغائبة صراحة', () => {
  assert.ok(appSrc.includes("['new','preparing','ready'].includes(s.kitchenStatus) && Array.isArray(s.items)"),
    'renderKitchen يصفّي بحالات مطبخ صريحة لا بـ !== served');
  assert.match(repoSrc, /\['new', 'preparing', 'ready'\]\.includes\(sale\.kitchenStatus\)/);
  assert.match(schemaSrc, /الغائبة\n      \/\/ تُستبعد من المطبخ صراحة/);
});

/* ---------- العيب 34: عدّادات وprecache وتاريخ محلي ---------- */

test('عيب 34: عدّاد المزامنة يحسب المعلّق فقط لا الفاشل', async () => {
  const records = [
    { clientOperationId: 'a', status: 'pending' },
    { clientOperationId: 'b', status: 'failed' },
    { clientOperationId: 'c', status: 'pending' }
  ];
  const fakeRequest = result => {
    const req = {};
    setTimeout(() => { req.result = result; if (req.onsuccess) req.onsuccess(); }, 0);
    return req;
  };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    transaction: () => ({ objectStore: () => ({ getAll: () => fakeRequest(records.slice()) }) }),
    close() {}
  };
  const queueContext = { window: { indexedDB: { open: () => fakeRequest(fakeDb) } } };
  vm.createContext(queueContext);
  vm.runInContext(queueSrc, queueContext);
  assert.equal(await queueContext.window.MatgarOfflineQueue.count(), 2);
  assert.equal((await queueContext.window.MatgarOfflineQueue.list()).length, 3,
    'list() يبقى كاملًا للعرض بما فيه الفاشل');
});

test('عيب 34: «فواتير معلقة» أعيدت تسميتها «طلبات معلقة» (parked لا فواتير)', () => {
  assert.ok(indexSrc.includes('طلبات معلقة'));
  assert.ok(!indexSrc.includes('فواتير معلقة'));
  assert.ok(appSrc.includes("'طلبات معلقة':'Parked orders'"));
});

test('عيب 34: xlsx مخزّن مسبقًا في SW فيعيش أول استيراد أوفلاين', () => {
  assert.ok(swSrc.includes("'./src/xlsx.full.min.js'"),
    'xlsx.full.min.js ضمن SAME_ORIGIN_SHELL');
});

test('عيب 34: اسم ملف ملخص اليوم بتاريخ محلي لا UTC', () => {
  const fnBlock = appSrc.slice(appSrc.indexOf('function buildDailySummaryXlsx'));
  assert.ok(!fnBlock.slice(0, 1500).includes('toISOString'),
    'لا toISOString (UTC) في بناء اسم ملف ملخص اليوم');
  assert.match(fnBlock, /start\.getFullYear\(\)/);
});
