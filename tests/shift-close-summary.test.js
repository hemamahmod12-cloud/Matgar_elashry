/* ملخص إغلاق الوردية + تنبيه الفرق قبل التأكيد (2026-12-21):
   ملخص واحد من مصدر واحد (عدد الفواتير، الإجمالي، نقدي/بطاقة/
   محفظة، المتوقع، الفعلي، الفرق) يُعرض في تأكيد قبل الإغلاق،
   وفرق بلا سبب مختصر لا يُغلق. وردية بلا فواتير = ملخص أصفار،
   ومبالغ نصية/ناقصة تُعامل كصفر ولا تعطل الإغلاق. */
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
const repoJs = read('src/collections-repository.js');
const now = Date.now();
const minute = 60 * 1000;

const shift = { id: 's1', openingCash: 100, openedAt: now - 60 * minute };
const sales = [
  { id: 'a', shiftId: 's1', total: 200, paymentMethod: 'نقدي', date: now - 30 * minute },
  { id: 'b', shiftId: 's1', total: 150, paymentMethod: 'بطاقة', date: now - 20 * minute },
  // مقسّمة: النقدي منها فقط يدخل الدرج، لا كامل إجماليها.
  { id: 'c', shiftId: 's1', total: 100, paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }], date: now - 10 * minute },
  { id: 'd', shiftId: 's1', total: 50, paymentMethod: 'محفظة', date: now - 5 * minute },
  { id: 'r', shiftId: 's1', total: 999, paymentMethod: 'نقدي', returned: true, date: now - 5 * minute },
  { id: 'o', shiftId: 's2', total: 777, paymentMethod: 'نقدي', date: now - 5 * minute },
];
const expenses = [{ amount: 10, date: now - 40 * minute }];

test('الملخص: أرقام كاملة من مصدر واحد، والمقسّمة بنقديها فقط', () => {
  const s = U.shiftCloseSummary(shift, sales, expenses, 350);
  assert.equal(s.invoiceCount, 4, 'المرتجعة ووردية أخرى لا تُحسب');
  assert.equal(s.salesTotal, 500);
  assert.equal(s.cashSales, 260, '200 نقدي + 60 من المقسّمة');
  assert.equal(s.cardSales, 190, '150 + 40 من المقسّمة');
  assert.equal(s.walletSales, 50);
  assert.equal(s.openingCash, 100);
  assert.equal(s.shiftExpenses, 10);
  // المتوقع = 100 افتتاحي + 260 نقدي − 10 مصروفات = 350.
  assert.equal(s.expectedCash, 350);
  assert.equal(s.actualCash, 350);
  assert.equal(s.cashDifference, 0);
  assert.equal(s.hasDifference, false);
});

test('الفرق: موجب وسالب، وتسامح نصف قرش', () => {
  const over = U.shiftCloseSummary(shift, sales, expenses, 360);
  assert.equal(over.cashDifference, 10);
  assert.equal(over.hasDifference, true);
  const under = U.shiftCloseSummary(shift, sales, expenses, 320.5);
  assert.equal(under.cashDifference, -29.5);
  assert.equal(under.hasDifference, true);
  const dust = U.shiftCloseSummary(shift, sales, expenses, 350.004);
  assert.equal(dust.hasDifference, false, 'أقل من نصف قرش ليس فرقًا');
});

test('بيانات قديمة: وردية بلا فواتير أصفار، ونصية تُعامل كصفر', () => {
  const empty = U.shiftCloseSummary({ id: 's9', openedAt: now - 60 * minute }, [], [], 0);
  assert.equal(empty.invoiceCount, 0);
  assert.equal(empty.salesTotal, 0);
  assert.equal(empty.expectedCash, 0);
  assert.equal(empty.hasDifference, false);
  const legacy = U.shiftCloseSummary(
    { id: 's1', openingCash: 'مئة', openedAt: 'ليس تاريخًا' },
    [{ id: 'x', shiftId: 's1', total: 'نص', paymentMethod: 'نقدي' },
     { id: 'y', shiftId: 's1', total: -50, paymentMethod: 'بطاقة' }],
    [{ amount: 'نص' }],
    'نص');
  assert.equal(legacy.salesTotal, -50, 'الإجمالي النصي صفر، والسالب كما هو');
  assert.equal(legacy.cashSales, 0);
  assert.equal(legacy.cardSales, -50);
  assert.equal(legacy.expectedCash, 0);
  assert.equal(legacy.actualCash, 0);
  assert.equal(legacy.hasDifference, false);
});

test('الواجهة: تأكيد بالملخص قبل الإغلاق، وسبب إجباري عند الفرق', () => {
  assert.match(appJs, /تأكيد إغلاق الوردية #\$\{shift\.shiftNo\}/, 'تأكيد بملخص عند بلا فرق');
  assert.match(appJs, /فارق في الدرج — راجع قبل الإغلاق/, 'تنبيه فرق قبل التأكيد');
  assert.match(appJs, /لا يُغلق الفرق بصمت/, 'الرسالة تمنع الإغلاق الصامت');
  assert.match(appJs, /سبب الفارق \(مختصر، إجباري\)/, 'حقل سبب إجباري');
  assert.match(appJs, /اكتب سبب الفرق المختصر أولًا — لا يُغلق الفرق بلا سبب/, 'سبب فارغ يوقف الإغلاق');
  assert.match(appJs, /shiftCloseSummary\(shift, state\.sales, state\.expenses, closingCash, Date\.now\(\), state\.shifts, state\.returnAdjustments, state\.returnAdjustmentsTruncated\)/, 'الملخص من الدالة النقية');
  assert.match(appJs, /cashDifferenceNote = String\(reason \|\| ''\)\.trim\(\)\.slice\(0, 200\)/, 'السبب يُقصّ ويُحفظ');
  assert.match(appJs, /cashDifferenceNote \? \{ cashDifferenceNote \} : \{\}/, 'السبب يُمرَّر لمعاملة الإغلاق');
  assert.match(appJs, /سبب الفارق<\/span><b>\$\{esc\(shift\.cashDifferenceNote\)\}<\/b>/, 'السبب يُطبع في ملخص الوردية');
  assert.match(appJs, /إغلاق وردية كاشير آخر[\s\S]{0,600}عدد الفواتير: \$\{otherSummary\.invoiceCount\}/, 'إغلاق وردية الغير بملخص أيضًا');
});

test('المستودع: سبب الفارق يُكتب في معاملة الإغلاق — القواعد تسمح به', () => {
  assert.match(repoJs, /سمحت القواعد بالحقل في قائمة حقول الإغلاق/, 'التعليل موثّق في الكود');
  assert.match(repoJs, /cashDifferenceNote: String\(patch\.cashDifferenceNote\)\.slice\(0, 200\)/, 'السبب يُكتب مقصوصًا في المعاملة');
  const closeBlock = repoJs.slice(repoJs.indexOf('async function closeShift'));
  assert.match(closeBlock.slice(0, 5000), /cashDifferenceNote:/, 'كتابة الحقل في المعاملة');
});
