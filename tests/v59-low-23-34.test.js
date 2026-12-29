/* اختبارات v59 — العيوب المنخفضة 23–34:
   23 تدقيق الكاشير لحسابه الشخصي مرفوض بالقواعد ويُبتلع بصمت.
   24 جلسة أوفلاين بهاش simpleHash الضعيف وصلاحية 7 أيام.
   25 معالج تنقل SW يعرض رد HTTP غير ناجح كما هو.
   26 مطابِق الجرد لا يطبّع حقل diff.
   27 normalizeSaleItems لا يطبّع lineDiscount/discount.
   28 مرآة السيرفر validatePayment بلا تقسيم دفع — حُذفت مع مجلد
      functions/ 2026-12-21 (دوال لم تُنشر قط)؛ التحقق من التقسيم
      باقٍ في قواعد validSale وفي مسار البيع في العميل.
   29 مسار البيع القديم storeData يستخدم (p.qty||0) خامًا — حُذف
      الفرع كله 2026-12-21 (كود ميت غير حي: العلم true دائمًا).
   30 lowStockProducts يعامل active='false' النصية كنشطة.
   31 عدّ غير رقمي في الجرد يصبح صفرًا بصمت.
   32 طاولة تظهر متاحة رغم فاتورة أقدم معلقة عليها.
   33 فاتورة قديمة بلا kitchenStatus: نية/سلوك متناقضان في المطبخ.
   34 عدّادات (مزامنة/معلقة) وxlsx كسول بلا precache وتاريخ UTC لملخص اليوم
      (xlsx خرج من التخزين المسبق 2026-12-21: 882KB عند أول استيراد فقط).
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
const utilsSrc = read('src/shared-utils.js');
const swSrc = read('sw.js');
const schemaSrc = read('src/data-schema.js');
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
  // دفعة C م-11: صلاحية واحدة 24 ساعة لكل الجلسات، بلا ثابت مكرر.
  assert.match(appSrc, /OFFLINE_SESSION_TTL_MS = 24 \* 60 \* 60 \* 1000/);
  assert.ok(appSrc.includes('Math.min(') && appSrc.includes('legacyCap'),
    'readOfflineSession يقصّر expiresAt المخزّن الأطول لليوم الواحد');
  // خطوة 7 (بند 22): simpleHash حُذفت نهائيًا — لا جلسة بهاش ضعيف.
  assert.doesNotMatch(appSrc, /function simpleHash/,
    'simpleHash محذوفة لا موثقة فقط');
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

/* ---------- العيب 28: مرآة السيرفر حُذفت مع functions/ ---------- */

test('عيب 28: مجلد functions محذوف، والتحقق من التقسيم باقٍ في القواعد', () => {
  assert.ok(!fs.existsSync(path.join(root, 'functions')),
    'دوال سحابية لم تُنشر قط حُذفت — لا مرآة سيرفر بعد اليوم');
  assert.match(rulesSrc, /function validPaymentParts\(data\)/,
    'القواعد ما زالت تفحص أجزاء الدفع ومجموعها');
  assert.match(rulesSrc, /parts\[0\]\.amount \+ parts\[1\]\.amount/,
    'مجموع الأجزاء يساوي الإجمالي في القواعد');
});

/* ---------- العيب 29: مسار البيع القديم ---------- */

test('عيب 29: مسار البيع القديم storeData محذوف كله (كود ميت)', () => {
  assert.doesNotMatch(cashierSrc, /db\.runTransaction/,
    'لا معاملة storeData في البيع بعد اليوم');
  assert.doesNotMatch(cashierSrc, /collection\('storeData'\)/,
    'لا قراءة/كتابة storeData في الكاشير');
  assert.doesNotMatch(appSrc, /collection\('storeData'\)\.doc\('(products|sales|moves)'\)/,
    'لا معاملة استرجاع storeData في app.js');
  assert.match(cashierSrc, /if\(COLLECTIONS_BACKEND_ENABLED\)\{/,
    'البيع يمر بمسار المجموعات، والفرع المحلي فقط بعده');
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
  // دفعة C م-5: الفحص بـ parseArabicNumber (عربي/لاتيني) وnull
  // لغير المقروء — نفس رفض العيب 31 بلا تصفير.
  assert.ok(appSrc.includes('if(value === null || value < 0)'),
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
  // دفعة ب (1): الشرط الصريح انتقل من renderKitchen إلى
  // isKitchenBoardSale (نفس القائمة الصريحة + استبعاد التوصيل)
  // حتى لا يتكرر في موضعين؛ النية كما هي: حالات صريحة لا !== served.
  assert.ok(appSrc.includes('MatgarUtils.isKitchenBoardSale(s)'),
    'renderKitchen يصفّي ببطاقة المطبخ وحدها');
  assert.ok(utilsSrc.includes("['new', 'preparing', 'ready'].includes(s.kitchenStatus)")
    && utilsSrc.includes('function isKitchenBoardSale'),
    'isKitchenBoardSale يصفّي بحالات مطبخ صريحة لا بـ !== served');
  assert.match(repoSrc, /where\('kitchenStatus', 'in', \['new', 'preparing', 'ready'\]\)/);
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

test('عيب 34 (تحديث 2026-12-21): xlsx خارج التخزين المسبق — يُحمَّل كسولًا ويُخزَّن وقتها', () => {
  const precache = swSrc.slice(0, swSrc.indexOf('const THIRD_PARTY_SHELL'));
  assert.ok(!precache.includes('xlsx.full.min.js'),
    'xlsx.full.min.js ليس في CORE_SHELL ولا SAME_ORIGIN_SHELL — لا يدفع التثبيت ثمن 882KB');
  assert.ok(swSrc.includes('cache.put(request, response.clone())'),
    'معالج fetch يخزّن ملفات التطبيق وقت استخدامها — أول استيراد أونلاين يخزّن xlsx للمرة التالية أوفلاين');
});

test('عيب 34: اسم ملف ملخص اليوم بتاريخ القاهرة لا UTC ولا تاريخ الجهاز (المرحلة 3-1)', () => {
  const fnBlock = appSrc.slice(appSrc.indexOf('function buildDailySummaryXlsx'));
  assert.ok(!fnBlock.slice(0, 1500).includes('toISOString'),
    'لا toISOString (UTC) في بناء اسم ملف ملخص اليوم');
  assert.match(fnBlock, /MatgarUtils\.cairoDateKey\(start\)/,
    'تاريخ الملف مفتاح يوم القاهرة — لا تاريخ جهاز في أمريكا ولا UTC');
});
