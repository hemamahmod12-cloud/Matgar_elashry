/* اختبارات v59 — الطباعة الحرارية والأوفلاين:
   1. إيصال إعادة الطباعة يقرأ lineDiscount من فواتير الخادم
      (unitPrice/lineDiscount لا price/discount) وتجمع سطوره للإجمالي.
   2. الإيصال وتذكرة المطبخ يعرضان الحجم والإضافات المحفوظة في السطر.
   3. مبيعات الأوفلاين تُزامن بحالة مطبخ new فتظهر في KDS، مع طباعة
      التذكرة عند المزامنة.
   4. بيع أوفلاين بفحص مخزون محلي لحظة البيع، ورسائل نفاد مخزون
      الخادم دائمة في المزامنة فلا تُعاد 5 مرات.
   بيانات قديمة/ناقصة في كل مجموعة: سطور خادم بلا name/price،
   منتجات بلا qty، مكونات بلا qty، إضافات نصية قديمة، صنف محذوف
   أو غير متاح، وسطور بلا حجم/إضافات. */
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
vm.runInContext(read('src/thermal-print.js'), context);
const { MatgarUtils, MatgarPrint } = context.window;

const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');
const thermalSrc = read('src/thermal-print.js');
const appSrc = read('src/app.js');

// فاتورة خادم: سطور nameSnapshot/unitPrice/lineDiscount/size/modifiers.
const serverSale = {
  invoiceNo: 1042, date: Date.now(), cashierName: 'سارة',
  items: [
    { nameSnapshot: 'كابتشينو', qty: 2, unitPrice: 100, lineDiscount: 10,
      size: 'كبير', modifiers: [{ name: 'إضافة جبنة' }, { name: 'صوص حار' }] },
    { nameSnapshot: 'لاتيه', qty: 1, unitPrice: 60, lineDiscount: 15,
      size: 'وسط', modifiers: [] },
    { nameSnapshot: 'شاي', qty: 3, unitPrice: 20, lineDiscount: 0 }
  ],
  // السطور: (2×100−10) + (1×60−15) + (3×20) = 190 + 45 + 60 = 295.
  subtotal: 295, discount: 0, tax: 0, total: 295,
  paymentMethod: 'نقدي', received: 295, change: 0,
  restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
};

function receiptMoneyCells(html) {
  const cells = [...html.matchAll(/<td class="n">([\d.]+) ج\.م<\/td>/g)]
    .map(m => Number(m[1]));
  // كل سطر: سعر الوحدة ثم إجمالي السطر.
  return { prices: cells.filter((_, i) => i % 2 === 0), totals: cells.filter((_, i) => i % 2 === 1) };
}

/* ---------- العيب 1: خصم السطر في إعادة الطباعة ---------- */

test('عيب 1: إيصال إعادة الطباعة يخصم lineDiscount من فواتير الخادم', () => {
  const html = MatgarPrint.receiptDocument(serverSale, { paperWidth: 80 });
  const { prices, totals } = receiptMoneyCells(html);
  assert.deepEqual(prices, [100, 60, 20]);
  assert.deepEqual(totals, [190, 45, 60]);
});

test('عيب 1: سطور الإيصال تجمع للإجمالي الفرعي المطبوع', () => {
  const html = MatgarPrint.receiptDocument(serverSale, { paperWidth: 80 });
  const { totals } = receiptMoneyCells(html);
  const sum = totals.reduce((acc, value) => acc + value, 0);
  assert.equal(sum, serverSale.subtotal);
  assert.match(html, /الإجمالي الفرعي<\/span><span class="num">295\.00 ج\.م<\/span>/);
});

test('عيب 1: سطر قديم بصيغة price/discount المحلية ما زال يعمل', () => {
  const legacySale = {
    ...serverSale,
    items: [{ name: 'برجر', qty: 2, price: 195, discount: 5 }],
    subtotal: 385, total: 385
  };
  const { totals } = receiptMoneyCells(MatgarPrint.receiptDocument(legacySale, {}));
  assert.deepEqual(totals, [385]);
});

test('عيب 1: خصم سطر أكبر من قيمة السطر يُصفَّر بدل السالب', () => {
  const sale = {
    ...serverSale,
    items: [{ nameSnapshot: 'عصير', qty: 1, unitPrice: 40, lineDiscount: 999 }],
    subtotal: 0, total: 0
  };
  const { totals } = receiptMoneyCells(MatgarPrint.receiptDocument(sale, {}));
  assert.deepEqual(totals, [0]);
});

/* ---------- العيب 2: الحجم والإضافات ---------- */

test('عيب 2: تسمية السطر تجمع الاسم والحجم والإضافات (كائنات ونصوص قديمة)', () => {
  assert.equal(
    MatgarUtils.saleItemLabel({ name: 'كابتشينو', size: 'كبير',
      modifiers: [{ name: 'إضافة جبنة' }, { name: 'صوص حار' }] }),
    'كابتشينو · كبير · إضافة جبنة + صوص حار');
  assert.equal(
    MatgarUtils.saleItemLabel({ nameSnapshot: 'لاتيه', size: 'وسط', modifiers: [] }),
    'لاتيه · وسط');
  assert.equal(
    MatgarUtils.saleItemLabel({ name: 'شاي', modifiers: ['نعناع', 'ليمون'] }),
    'شاي · نعناع + ليمون');
  assert.equal(MatgarUtils.saleItemLabel({ nameSnapshot: 'شاي' }), 'شاي');
  assert.equal(MatgarUtils.saleItemLabel(null), '');
  assert.equal(MatgarUtils.saleItemLabel({}), '');
});

test('عيب 2: الإيصال يعرض الحجم والإضافات من بيانات الخادم', () => {
  const html = MatgarPrint.receiptDocument(serverSale, { paperWidth: 80 });
  assert.match(html, /كابتشينو · كبير · إضافة جبنة \+ صوص حار/);
  assert.match(html, /لاتيه · وسط/);
  assert.match(html, /<td>شاي<\/td>/);
});

test('عيب 2: تذكرة المطبخ تعرض الحجم والإضافات، والسطر بلا تفاصيل يبقى اسمه', () => {
  const html = MatgarPrint.kitchenDocument(serverSale, { paperWidth: 58 });
  assert.match(html, /كابتشينو · كبير · إضافة جبنة \+ صوص حار/);
  assert.match(html, /لاتيه · وسط/);
  assert.match(html, /<span class="kqty">3 ×<\/span> شاي/);
});

test('عيب 2: مصدر واحد للتسمية — app.js يفوّض لـ MatgarUtils وthermal-print يستخدمها', () => {
  assert.match(appSrc, /function saleItemLabel\(i\)\{[^}]*return MatgarUtils\.saleItemLabel\(i\);/);
  assert.match(thermalSrc, /esc\(saleItemLabel\(item\)\)/);
  assert.equal((thermalSrc.match(/esc\(saleItemLabel\(item\)\)/g) || []).length, 2);
});

/* ---------- العيب 3: حالة المطبخ عند المزامنة ---------- */

test('عيب 3: فاتورة الأوفلاين تُزامن بحالة مطبخ new لا served', () => {
  assert.doesNotMatch(repoSrc, /kitchenStatus: offlineSnapshot \? 'served'/);
  assert.match(repoSrc, /kitchenStatus: 'new',/);
  // شاشة المطبخ تقرأ new/preparing/ready فقط — served كانت تُخفيها.
  assert.match(repoSrc, /\.where\('kitchenStatus', 'in', \['new', 'preparing', 'ready'\]\)/);
});

test('عيب 3: المزامنة تطبع تذكرة المطبخ بعد نجاحها إن كان الإعداد مفعّلًا', () => {
  const syncBlock = cashierSrc.slice(cashierSrc.indexOf('async function syncOfflineSales'));
  assert.match(syncBlock, /await window\.MatgarOfflineQueue\.remove\(operation\.clientOperationId\);/);
  const afterRemove = syncBlock.slice(syncBlock.indexOf('await window.MatgarOfflineQueue.remove'));
  // 2026-12-23 (تخفيف الفتح البارد): المكوّن يُحمَّل صامتًا أولًا،
  // ثم يُفحص الإعداد وتُطبع التذكرة — الفشل الصامت لا يكسر المزامنة.
  assert.match(afterRemove, /if\(\(await ensurePrintModule\(true\)\) && MatgarPrint\.normalizeSettings\(state\.settings\)\.printAutoKitchen\) printKitchenTicket\(sale\);/);
  assert.match(afterRemove, /catch\(_printError\)\{\}/);
});

/* ---------- العيب 4: فحص مخزون الأوفلاين محليًا ---------- */

const products = [
  { id: 'p1', name: 'كابتشينو', qty: 10 },
  { id: 'p2', name: 'لاتيه', qty: 3 },
  { id: 'p3', name: 'سكر', qty: 5 },
  { id: 'p4', name: 'بن', qty: 0.4 },
  // قديم بلا qty — الخادم يرفضه برسالة «كمية المخزون ناقصة».
  { id: 'p5', name: 'شاي قديم' },
  { id: 'p6', name: 'عصير محذوف', qty: 9, deleted: true },
  { id: 'p7', name: 'كيك موقوف', qty: 9, active: false }
];

test('عيب 4: فحص محلي يقبل بيعًا ضمن المتاح، ويجمع سطور المنتج نفسه', () => {
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 2 }], products), null);
  // سطران لحجمين مختلفين من المنتج نفسه: 2+2 من 3 متاح — مرفوض.
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p2', qty: 2 }, { productId: 'p2', qty: 2 }], products),
    'المخزون غير كافٍ للمنتج: لاتيه');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p2', qty: 3 }], products), null);
});

test('عيب 4: صنف بوصفة يُفحص مكوناته لا كميته هو', () => {
  const recipe = [{ productId: 'p3', qty: 0.2 }, { productId: 'p4', qty: 0.05 }];
  // 5 حصص تحتاج 1 سكر و0.25 بن — كافٍ.
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 5, recipe, factor: 1 }], products), null);
  // 9 حصص تحتاج 0.45 بن من 0.4 — مرفوض برسالة المكون.
  assert.match(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 9, recipe, factor: 1 }], products) || '',
    /^مخزون المكون غير كافٍ: بن \(لازم لصنف: كابتشينو، المتاح 0\.4 والمطلوب 0\.45\)$/);
});

test('عيب 4: بيانات قديمة ناقصة تُرفض برسالة تحدد السبب لا «غير كافٍ» مضللة', () => {
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p5', qty: 1 }], products),
    'كمية المخزون ناقصة لهذا الصنف: شاي قديم');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p6', qty: 1 }], products), 'أحد المنتجات محذوف');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p7', qty: 1 }], products), 'المنتج غير متاح للبيع: كيك موقوف');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'pX', qty: 1 }], products), 'أحد المنتجات غير موجود');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 1, recipe: [{ productId: 'pX', qty: 0.1 }] }], products),
    'مكون الوصفة غير موجود أو محذوف (لازم لصنف: كابتشينو)');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 1, recipe: [{ productId: 'p5', qty: 0.1 }] }], products),
    'كمية مخزون المكوّن ناقصة (لازم لصنف: كابتشينو)');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: '', qty: 1 }], products), 'معرف المنتج مطلوب');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 0 }], products), 'كمية المنتج غير صالحة');
});

test('عيب 4: كمية نصية قديمة (عربية/لاتينية) تُقبل أوفلاين كما يقبلها البيع الحي، والفاسدة تُرفض', () => {
  // البيع الحي يطبّع الكمية بـ parseArabicNumber (collections-repository.js):
  // «٢» و«٢٫٥» و«2» صالحة — الأوفلاين كان يرفضها (Number على العربية
  // NaN، وtypeof على مخزون نصي).
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: '٢' }], products), null);
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: '٢٫٥' }], products), null);
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: '2' }], products), null);
  // مخزون نصي قديم («١٠» عربية و'10' لاتينية) يُقرأ بقيمته لا يُرفض.
  const textStock = [
    { id: 'p1', name: 'كابتشينو', qty: '١٠' },
    { id: 'p2', name: 'لاتيه', qty: '10' }
  ];
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 2 }], textStock), null);
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p2', qty: 11 }], textStock), 'المخزون غير كافٍ للمنتج: لاتيه');
  // الفاسد فعلًا يُرفض كما قبل: نص غير رقمي، وصفر/سالب عربيين.
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 'abc' }], products), 'كمية المنتج غير صالحة');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: '٢x' }], products), 'كمية المنتج غير صالحة');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: '٠' }], products), 'كمية المنتج غير صالحة');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: '-٢' }], products), 'كمية المنتج غير صالحة');
  assert.equal(MatgarUtils.checkLocalSaleStock(
    [{ productId: 'p1', qty: 1 }],
    [{ id: 'p1', name: 'كابتشينو', qty: 'abc' }]),
    'كمية المخزون ناقصة لهذا الصنف: كابتشينو');
});

test('عيب 4: مسار الأوفلاين في confirmSale يفحص المخزون قبل إدراج الطابور', () => {
  const offlineBranch = cashierSrc.slice(
    cashierSrc.indexOf("if(!fromOfflineQueue && !navigator.onLine){"),
    cashierSrc.indexOf('const clientOperationId = createClientOperationId();'));
  assert.match(offlineBranch, /MatgarUtils\.checkLocalSaleStock\(/);
  // 23: المعامل من السطر لبلا وصفة، وواحد مع الوصفة المجمدة
  assert.match(offlineBranch, /factor: offlineLineFactor\(line, recipe\)/);
  assert.match(offlineBranch, /\[\.\.\.state\.products, \.\.\.\(state\.deletedProducts \|\| \[\]\)\]/);
  assert.match(offlineBranch, /if\(offlineStockError\)\{\s*toast\(offlineStockError\);\s*return null;\s*\}/);
  // الفحص قبل enqueue لا بعده.
  assert.ok(offlineBranch.indexOf('checkLocalSaleStock')
    < cashierSrc.indexOf('MatgarOfflineQueue.enqueue'));
});

test('عيب 4: رسائل نفاد مخزون الخادم دائمة في المزامنة — بلا إعادة 5 مرات', () => {
  const permanent = [
    'المخزون غير كافٍ للمنتج: لاتيه',
    'مخزون المكون غير كافٍ: بن (لازم لصنف: كابتشينو، المتاح 0.4 والمطلوب 0.45)',
    'كمية المخزون ناقصة لهذا الصنف: شاي قديم',
    'كمية مخزون المكوّن ناقصة (لازم لصنف: كابتشينو)',
    'مكون الوصفة غير موجود أو محذوف (لازم لصنف: كابتشينو)',
    'المنتج غير متاح للبيع: كيك موقوف',
    'وصفة الصنف ناقصة كمية مكون: كابتشينو',
    'بيانات الصنف ناقصة (بلا اسم): p9',
    'لقطة البيع دون اتصال غير متطابقة مع الطلب',
    'أحد المنتجات غير موجود',
    'أحد المنتجات محذوف',
    'insufficient-stock'
  ];
  for (const message of permanent) {
    assert.equal(MatgarUtils.isPermanentSyncError(message), true, message);
  }
  // رسائل قديمة دائمة ما زالت دائمة، والمؤقتة ليست دائمة.
  assert.equal(MatgarUtils.isPermanentSyncError('طلب التوصيل يحتاج اسم العميل وتليفونه وعنوانه'), true);
  assert.equal(MatgarUtils.isPermanentSyncError('offline-sale-not-completed'), false);
  assert.equal(MatgarUtils.isPermanentSyncError('تعذر حفظ الفاتورة'), false);
  assert.equal(MatgarUtils.isPermanentSyncError(''), false);
  assert.equal(MatgarUtils.isPermanentSyncError(null), false);
});

test('عيب 4: syncOfflineSales يستخدم المصنّف المشترك بدل القائمة الصريحة', () => {
  const syncBlock = cashierSrc.slice(cashierSrc.indexOf('async function syncOfflineSales'));
  assert.match(syncBlock, /const permanent = MatgarUtils\.isPermanentSyncError\(error && error\.message\);/);
  assert.doesNotMatch(syncBlock, /'طلب التوصيل يحتاج اسم العميل وتليفونه وعنوانه'/);
});
