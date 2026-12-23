/* خصم النقاط التاريخي — مقصود لا عيب (2026-12-23، مراجعة الصفحات):
   المراجعة قالت «المعادلة ما زالت تطرح loyaltyDiscount رغم إلغاء
   النقاط». التحقق من الأدلة: لا مسار ينشئ خصم نقاط جديدًا — كل
   الكتابات السبع في الكود تمرير مشروط لقيمة موجودة أصلًا (طلب
   قديم/أوفلاين أو حمولة قديمة)، والتقارير تطرحه من الهامش وتظهره
   كـ«خصم نقاط تاريخي» فقط عند وجوده. حذفه كان سيُخطئ تقارير
   الفواتير التاريخية. هذا الاختبار يثبّت السلوك حتى لا يحذفه
   «تنظيف» مستقبلي بالخطأ. بلا تغيير كود. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const sharedSrc = read('src/shared-utils.js');

function loadUtils() {
  const context = { console, setTimeout, clearTimeout };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(sharedSrc, context);
  return context.window.MatgarUtils;
}

test('خصم تاريخي: تقرير فترة يطرح خصم النقاط القديم ويجمعه منفصلًا', () => {
  const U = loadUtils();
  const day = Date.UTC(2026, 11, 22, 12, 0);
  const legacyWithDiscount = { id: 's1', date: day, total: 200, discount: 0, tax: 0, deliveryFee: 0, loyaltyDiscount: 25, items: [{ productId: 'p1', qty: 1, price: 200, buyPrice: 150 }] };
  const newSale = { id: 's2', date: day + 1000, total: 100, discount: 0, tax: 0, deliveryFee: 0, items: [{ productId: 'p1', qty: 1, price: 100, buyPrice: 60 }] };
  const legacyTextDiscount = { id: 's3', date: day + 2000, total: 100, discount: 0, tax: 0, deliveryFee: 0, loyaltyDiscount: '10', items: [{ productId: 'p1', qty: 1, price: 100, buyPrice: 80 }] };
  const report = U.storePeriodReport({
    startMs: day - 1000, endMs: day + 10000, previousStartMs: day - 20000, previousEndMs: day - 1000,
    sales: [legacyWithDiscount, newSale, legacyTextDiscount], expenses: [], productCosts: []
  });
  assert.equal(report.totals.revenue, 400, 'الإيراد يشمل الفواتير الثلاث');
  assert.equal(report.totals.loyaltyDiscountTotal, 35, 'خصم تاريخي 25 + نصي 10 يُجمع');
  // الهامش: (200-150-25) + (100-60) + (100-80-10) = 25+40+10.
  assert.equal(report.totals.margin, 75, 'الهامش يُطرح منه الخصم التاريخي فقط');
  // التقرير لا ينشئ الحقل ولا يعدّل الفاتورة الجديدة.
  assert.equal('loyaltyDiscount' in newSale, false, 'فاتورة جديدة بلا خصم نقاط');
  assert.equal(legacyWithDiscount.loyaltyDiscount, 25, 'الفاتورة التاريخية لم تتغير');
});

test('خصم تاريخي: لا كتابة خصم جديد — كل الكتابات تمرير لقيمة موجودة', () => {
  const writes = [];
  for (const file of ['src/app.js', 'src/cashier.js', 'src/collections-repository.js']) {
    const src = read(file);
    src.split('\n').forEach((line, i) => {
      if (line.includes('loyaltyDiscount:') && !line.includes('loyaltyDiscountTotal')) {
        writes.push(`${file}:${i + 1}: ${line.trim()}`);
      }
    });
  }
  assert.ok(writes.length > 0, 'لا كتابات خصم أصلًا — فحص فارغ');
  for (const line of writes) {
    assert.match(line, /saleRequest\.loyaltyDiscount|legacyLoyaltyDiscount|result\?\.loyaltyDiscount|payment\.loyaltyDiscount|payload\.loyaltyDiscount/,
      `كتابة خصم ليست تمريرًا لقيمة موجودة: ${line}`);
  }
  // «نقاط مكتسبة» أيضًا عرض/تمرير تاريخي فقط — بلا حساب كسب جديد:
  // كل كتاباته تمرير مشروط لقيمة موجودة في حمولة قديمة.
  const earnedWrites = [];
  for (const file of ['src/cashier.js', 'src/collections-repository.js']) {
    read(file).split('\n').forEach((line, i) => {
      if (line.includes('loyaltyPointsEarned:')) earnedWrites.push(`${file}:${i + 1}: ${line.trim()}`);
    });
  }
  for (const line of earnedWrites) {
    assert.match(line, /result\?\.loyaltyPointsEarned|payment\.loyaltyPointsEarned|saleRequest\.loyaltyPointsEarned/,
      `كتابة نقاط مكتسبة ليست تمريرًا لقيمة موجودة: ${line}`);
  }
  // إعدادات النقاط تظهر في قوائم الحذف فقط (strip)، وفي التحقق من
  // حمولة قديمة — لا حساب كسب جديد من الإجمالي.
  assert.doesNotMatch(read('src/cashier.js'), /loyaltyEarnPerAmount|loyaltyPointValue/);
});
