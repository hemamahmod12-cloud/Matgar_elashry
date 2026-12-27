/* المرحلة 2(ب) — إصلاحات صغيرة (2026-12-27):
   1) جرد بفرق العد الأصلي: التسوية على الفرق بين العدّ الأصلي
      والكمية وقتها (بيع بين العدّ والتأكيد لا يُمحى) — موجود
      مسبقًا في المسارين (سحابة/محلي)، والاختبار هنا إثبات
      انحدار لا إصلاح جديد.
   2) عدّ درج أعمى: الكاشير يعدّ الفلوس دون رؤية المتوقع.
   3) أرقام عربية في التقارير والمخزون: رقم عربي قديم يُحسب
      صح لا يُصفَّر.
   4) تكرار مورّد عند حفظ صنف: منع التكرار.
   5) رجوع هاتف: زر الرجوع يرجع صفحة داخل المنصة لا يخرج منها.
   6) رفض صريح بدل صفر صامت: مال وردية/رسوم توصيل/كمية
      افتتاحية تُدخل الآن فتُرفض عند عدم قراءتها، والقديم
      المخزّن يُعلَن في invalidAmounts بدل تصفيره بصمت.
   الاختبارات السلوكية تستدعي الدوال النقية الحقيقية؛ وفحص
   الربط (واجهة) موسوم كربط لا إثبات سلوك (الدرس 5). */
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
const U = context.window.MatgarUtils;
const appJs = read('src/app.js');
const cashierJs = read('src/cashier.js');
const repoJs = read('src/collections-repository.js');
const utilsJs = read('src/shared-utils.js');
const now = Date.now();
const minute = 60 * 1000;

/* ---------- 1) جرد بفرق العدّ الأصلي ---------- */

test('1) التسوية المحلية: بيع بين العدّ والتأكيد لا يُمحى', () => {
  // مسودة عُدّت 50 حين كان النظام 50 (فرق 0 لحظتها)، ثم بيع
  // 6 قبل التأكيد فصار النظام 44 — التسوية فرق +6 لا صفر،
  // والكمية النهائية هي العدّ الأصلي 50 لا 44 ولا 56.
  const settlement = U.prepareStockCountSettlement(
    { lines: [{ productId: 'p1', name: 'قهوة', countedQty: 50, systemQty: 50, diff: 0, unitCost: 10 }] },
    [{ id: 'p1', name: 'قهوة', qty: 44 }]);
  assert.equal(settlement.lines[0].systemQty, 44, 'النظام لحظة التأكيد لا لحظة العدّ');
  assert.equal(settlement.lines[0].countedQty, 50, 'العدّ الأصلي محفوظ');
  assert.equal(settlement.lines[0].diff, 6, 'الفرق = عدّ أصلي − نظام لحظة التأكيد');
  assert.equal(settlement.moves.length, 1);
  assert.equal(settlement.moves[0].qty, 6);
  assert.equal(settlement.moves[0].type, 'in');
  assert.equal(settlement.moves[0].newQty, 50);
});

test('1) التسوية المحلية: توريد بين العدّ والتأكيد يقلّص الفرق', () => {
  const settlement = U.prepareStockCountSettlement(
    { lines: [{ productId: 'p1', name: 'قهوة', countedQty: 50, systemQty: 50, diff: 0, unitCost: 10 }] },
    [{ id: 'p1', name: 'قهوة', qty: 60 }]);
  assert.equal(settlement.lines[0].diff, -10);
  assert.equal(settlement.moves[0].type, 'out');
  assert.equal(settlement.moves[0].qty, 10);
  assert.equal(settlement.moves[0].newQty, 50);
});

test('1) تأكيد السحابة يقرأ كمية النظام داخل المعاملة لحظة التأكيد', () => {
  const fn = repoJs.slice(repoJs.indexOf('async function confirmStockCount'));
  assert.match(fn, /tx\.get\(collection\('products'\)\.doc\(String\(line\.productId\)\)\)/,
    'قراءة المنتج داخل المعاملة لا من المسودة');
  assert.match(fn, /const systemQty = roundQty\(snap\.data\(\)\.qty\)/,
    'كمية النظام من لقطة التأكيد');
  assert.match(fn, /const diff = roundQty\(countedQty - systemQty\)/,
    'الفرق من العدّ الأصلي والنظام الحالي');
});

/* ---------- 3) أرقام عربية في التقارير والمخزون ---------- */

test('3) roundQty: رقم عربي قديم يُحسب بقيمته لا يُصفَّر', () => {
  assert.equal(U.roundQty('٥٠'), 50);
  assert.equal(U.roundQty('٥٫٥'), 5.5);
  assert.equal(U.roundQty('10'), 10);
  assert.equal(U.roundQty(7.25), 7.25);
  assert.equal(U.roundQty('abc'), 0, 'غير المقروء يبقى صفرًا كما قبل');
  assert.equal(U.roundQty(null), 0);
  assert.equal(U.roundQty(undefined), 0);
});

test('3) سطور الجرد: كمية نظام عربية وعدّ عربي يُحسبان صح', () => {
  const lines = U.stockCountLines(
    [{ id: 'p1', name: 'قهوة', qty: '٥٠', unit: 'كجم' }],
    { p1: '٤٥' }, []);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].systemQty, 50, 'كمية النظام «٥٠» = 50 لا صفرًا');
  assert.equal(lines[0].countedQty, 45, 'العدّ «٤٥» = 45 لا رفضًا');
  assert.equal(lines[0].diff, -5);
});

test('3) سطور الجرد: عدّ عربي مفرد يُقبل لا يُرفض كغير رقمي', () => {
  const lines = U.stockCountLines(
    [{ id: 'p1', name: 'قهوة', qty: 10, unit: 'كجم' }],
    { p1: '٥' }, []);
  assert.equal(lines[0].countedQty, 5);
  assert.equal(lines[0].diff, -5);
});

test('3) تقرير الفترة: حقول وردية عربية قديمة تُجمع بقيمتها', () => {
  // النموذج الحقيقي: الوردية تخزّن expectedCash/closingCash/
  // cashDifference، أما salesTotal/invoiceCount فيُحسبان من
  // فواتيرها المحمّلة (لا من حقل مخزّن).
  const report = U.storePeriodReport({
    sales: [{ id: 'a', shiftId: 's1', total: '٨٠٠', paymentMethod: 'نقدي', date: now - 30 * minute }],
    expenses: [],
    shifts: [{
      id: 's1', status: 'closed', shiftNo: 1,
      openedAt: now - 60 * minute, closedAt: now,
      expectedCash: '٨٠٠', closingCash: '٨٠٠', cashDifference: '٠'
    }],
    products: [], deletedProducts: [],
    startMs: now - 2 * 60 * minute, endMs: now
  });
  assert.equal(report.shiftTotals.salesTotal, 800, 'إجمالي فاتورة «٨٠٠» في الوردية');
  assert.equal(report.shiftTotals.invoiceCount, 1);
  assert.equal(report.shiftTotals.closedInvoiceCount, 1);
  assert.equal(report.shiftTotals.expectedCash, 800, 'متوقع مخزّن «٨٠٠» يُقرأ لا يُتجاهل');
  assert.equal(report.shiftTotals.actualCash, 800, 'فعلي مخزّن «٨٠٠» يُقرأ');
  assert.equal(report.shiftTotals.cashDifference, 0);
});

test('3) تقرير الفترة: هامش بنود عربية يُحسب لا يُصفَّر', () => {
  const report = U.storePeriodReport({
    sales: [{
      id: 'a', date: now - 30 * minute, total: '٥٠',
      paymentMethod: 'نقدي', discount: 0, loyaltyDiscount: 0, deliveryFee: 0,
      items: [{ productId: 'p1', name: 'قهوة', price: '٢٥', qty: '٢', discount: 0 }]
    }],
    expenses: [],
    shifts: [], products: [{ id: 'p1', name: 'قهوة', qty: 10 }],
    deletedProducts: [],
    startMs: now - 2 * 60 * minute, endMs: now
  });
  assert.equal(report.totals.revenue, 50, 'إيراد «٥٠» بقيمته');
  assert.equal(report.totals.margin, 50, 'هامش بنود «٢٥×٢» = 50 لا صفرًا');
});

test('3) المستودع: عدّ الجرد يُفحص بتحويل عربي لا Number', () => {
  const fn = repoJs.slice(repoJs.indexOf('async function createStockCount'));
  assert.doesNotMatch(fn, /(?<![A-Za-z])Number\(counted\[id\]\)/,
    'فحص العدّ بـ Number يصفّر/يرفض العربي — استُبدل');
  assert.match(fn, /parseArabicNumber\(counted\[id\]\)/,
    'فحص العدّ بتحويل عربي');
});

/* ---------- 4) تكرار مورّد عند حفظ صنف ---------- */

test('4) تطبيع اسم المورّد: قصّ ودمج مسافات', () => {
  assert.equal(U.normalizeSupplierName('  المورد   التجاري '), 'المورد التجاري');
  assert.equal(U.normalizeSupplierName('المورد'), 'المورد');
  assert.equal(U.normalizeSupplierName(null), '');
  assert.equal(U.normalizeSupplierName('   '), '');
});

test('4) وجود المورّد: نص أو كائن، بمسافات أو حالة أحرف', () => {
  const list = [{ name: 'المورد التجاري' }, 'مورد آخر', { name: 'ABC Supplies' }];
  assert.equal(U.hasSupplierName(list, ' المورد   التجاري '), true, 'مسافات زائدة لا تصنع مكررًا');
  assert.equal(U.hasSupplierName(list, 'مورد آخر'), true, 'عنصر نصي يُطابَق');
  assert.equal(U.hasSupplierName(list, 'abc supplies'), true, 'حالة الأحرف لا تصنع مكررًا');
  assert.equal(U.hasSupplierName(list, 'مورد جديد'), false);
  assert.equal(U.hasSupplierName([], 'x'), false);
});

test('4) الربط: حفظ الصنف وأمر الشراء يستخدمان الفحص المطبَّع', () => {
  assert.match(appJs, /hasSupplierName\(state\.suppliers, data\.supplier\)/,
    'حفظ الصنف يفحص بالقائمة المطبَّعة لا includes نصًا');
  assert.doesNotMatch(appJs, /!state\.suppliers\.includes\(data\.supplier\)/,
    'فحص includes الصارم زال من حفظ الصنف');
  assert.match(appJs, /hasSupplierName\(state\.suppliers, supplierName\)/,
    'حفظ أمر الشراء يفحص بالقائمة المطبَّعة');
});

/* ---------- 2) عدّ درج أعمى ---------- */

test('2) الربط: نافذة الإغلاق لا تعرض المتوقع ولا تملأ العدّ به', () => {
  const modalStart = appJs.indexOf('الوردية #${shift.shiftNo}');
  const modalEnd = appJs.indexOf('bindOtherShiftButtons()', modalStart);
  assert.ok(modalStart > 0 && modalEnd > modalStart, 'نافذة الإغلاق موجودة');
  const modal = appJs.slice(modalStart, modalEnd);
  assert.doesNotMatch(modal, /النقد المتوقع/, 'لا سطر «النقد المتوقع» في نافذة العدّ');
  assert.doesNotMatch(modal, /shiftCashDiff/, 'لا سطر فارق حي يكشف المتوقع أثناء العدّ');
  assert.doesNotMatch(modal, /id="shiftClosingCash"[^>]*value=/,
    'خانة العدّ فارغة لا مملوءة بالمتوقع');
  assert.match(modal, /id="shiftClosingCash"/, 'خانة العدّ نفسها باقية');
  assert.match(modal, /placeholder/, 'خانة العدّ لها تلميح بدل قيمة');
});

test('2) المتوقع يظهر بعد العدّ فقط — في تأكيد الإغلاق', () => {
  assert.match(appJs, /النقد المتوقع في الدرج: \$\{money\(summary\.expectedCash\)\}/,
    'ملخص التأكيد بعد إدخال العدّ يعرض المتوقع والفعلي والفارق');
});

/* ---------- 6) رفض صريح بدل صفر صامت ---------- */

test('6) ملخص الإغلاق: قيم قديمة غير مقروءة تُعلَن لا تُصفَّر بصمت', () => {
  const shift = { id: 's1', openingCash: 'مئة', openedAt: now - 60 * minute };
  const sales = [
    { id: 'x', invoiceNo: '101', shiftId: 's1', total: 'نص', deliveryFee: 'نص', paymentMethod: 'نقدي', date: now - 30 * minute },
    { id: 'y', invoiceNo: '102', shiftId: 's1', total: 100, deliveryFee: '٢٠', paymentMethod: 'نقدي', date: now - 20 * minute }
  ];
  const s = U.shiftCloseSummary(shift, sales, [], 'نص');
  // السلوك القديم باقٍ في الأرقام (تسامح قديم): غير المقروء صفر
  // في المجموع، لكنه الآن معلَن في invalidAmounts.
  assert.equal(s.salesTotal, 100, 'إجمالي المقروء فقط');
  assert.equal(s.deliveryFees, 20, 'رسوم «٢٠» عربية تُحسب');
  assert.equal(s.actualCash, 0, 'عدّ غير مقروء صفر في الرقم');
  assert.ok(Array.isArray(s.invalidAmounts), 'قائمة القيم غير المقروءة موجودة');
  const fields = s.invalidAmounts.map(item => item.field).sort();
  assert.ok(fields.includes('total'), 'إجمالي فاتورة غير مقروء معلَن');
  assert.ok(fields.includes('deliveryFee'), 'رسوم فاتورة غير مقروءة معلَنة');
  assert.ok(fields.includes('openingCash'), 'رصيد افتتاحي غير مقروء معلَن');
  assert.ok(fields.includes('closingCash'), 'عدّ إغلاق غير مقروء معلَن');
  const totalEntry = s.invalidAmounts.find(item => item.field === 'total');
  assert.equal(totalEntry.invoiceNo, '101', 'الفاتورة مسمّاة برقمها');
});

test('6) الربط: إدخال جديد غير رقمي يُرفض عند الإغلاق والفتح', () => {
  assert.match(appJs, /النقد الفعلي غير رقمي/, 'عدّ إغلاق غير رقمي مرفوض برسالة');
  assert.match(appJs, /اكتب النقد الفعلي بعد عدّ الدرج/, 'عدّ فارغ مرفوض برسالة');
  assert.match(appJs, /الرصيد الافتتاحي غير رقمي/, 'رصيد افتتاح غير رقمي مرفوض عند الفتح');
  assert.match(repoJs, /رصيد الافتتاح غير رقمي/, 'المستودع يرفض افتتاحيًا غير رقمي عند الفتح');
  assert.match(repoJs, /النقد الفعلي غير رقمي|closingCash غير رقمي/, 'المستودع يرفض عدّ إغلاق غير رقمي');
  assert.match(repoJs, /النقد المتوقع غير رقمي|expectedCash غير رقمي/, 'المستودع يرفض متوقعًا غير رقمي');
});

test('6) الربط: رسوم توصيل غير رقمية تُرفض عند تأكيد البيع وفي الخادم', () => {
  assert.match(cashierJs, /رسوم التوصيل غير رقمية/, 'تأكيد البيع يرفض رسومًا غير رقمية');
  assert.match(repoJs, /رسوم التوصيل غير رقمية/, 'معاملة البيع ترفض رسومًا غير رقمية');
});

test('6) الربط: كمية افتتاحية غير رقمية تُرفض عند إضافة صنف', () => {
  assert.match(appJs, /formNumber\('f_qty'\)/, 'كمية الصنف تمر بفحص الرقم نفسه');
  assert.match(appJs, /الكمية الافتتاحية غير صحيحة/, 'كمية افتتاحية غير رقمية مرفوضة برسالة');
});

/* ---------- 5) رجوع هاتف ---------- */

test('5) سجل الشاشات النقي: رجوع يمشي الصفحات ولا يخرج', () => {
  const h = U.createViewHistory('cashier');
  assert.equal(h.current(), 'cashier');
  assert.equal(h.canGoBack(), false);
  assert.equal(h.back(), null, 'في الجذر لا صفحة سابقة');
  h.push('reports');
  h.push('stock');
  assert.equal(h.current(), 'stock');
  assert.equal(h.canGoBack(), true);
  assert.equal(h.back(), 'reports');
  assert.equal(h.current(), 'reports');
  assert.equal(h.back(), 'cashier');
  assert.equal(h.back(), null, 'الرجوع يقف عند الجذر ولا يخرج');
  h.push('cashier');
  assert.equal(h.depth(), 1, 'دفع الشاشة الحالية لا يكررها');
  h.push('reports');
  h.push('reports');
  assert.equal(h.depth(), 2, 'دفع نفس الشاشة مرتين لا يكررها');
});

test('5) الربط: زر الرجوع مربوط بسجل الشاشات والنوافذ', () => {
  assert.match(appJs, /addEventListener\('popstate'/, 'مستمع popstate موجود');
  assert.match(appJs, /history\.pushState/, 'التنقل يدفع حالة في سجل المتصفح');
  assert.match(appJs, /createViewHistory/, 'سجل الشاشات النقي مستخدم في الواجهة');
  assert.match(appJs, /popstate[\s\S]{0,800}closeModal\(\)/,
    'رجوع بنافذة مفتوحة يغلق النافذة أولًا');
});
