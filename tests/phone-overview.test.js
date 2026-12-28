/* اختبارات شاشة متابعة المحل على الفون: حسابات اليوم/أمس، الوردية،
   عدّادات المطبخ، تنبيهات المخزون، وصلاحيات المدير مقابل الكاشير. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync('src/shared-utils.js', 'utf8'), context);
const { MatgarUtils } = context.window;
const plain = value => JSON.parse(JSON.stringify(value)); // كائنات VM لها prototypes مختلفة

/* التواريخ مثبتة على توقيت القاهرة (UTC+2 في ديسمبر، بلا DST):
   new Date(y,m,d,h) المحلي كان يزحزح اليوم حسب TZ الجهاز
   (في لوس أنجلوس يقع 17 ديسمبر 12:00 في 18 ديسمبر بالقاهرة)
   فيكسر حدود اليوم/أمس رغم صحة كود الإنتاج. */
const at = (day, hour, minute = 0) => Date.UTC(2026, 11, day, hour - 2, minute);
const nowMs = at(17, 12);
const sales = [
  { id: 's3', invoiceNo: 4, date: at(17, 11, 45), cashierId: 'cashier1', shiftId: 'sh2', total: 999, paymentMethod: 'نقدي', returned: true, kitchenStatus: 'ready', items: [{ name: 'مرتجع', qty: 99 }] },
  { id: 's1', invoiceNo: 3, date: at(17, 11, 30), cashierId: 'cashier1', shiftId: 'sh2', total: 100, paymentMethod: 'نقدي', returned: false, kitchenStatus: 'new', items: [{ name: 'كابتشينو', qty: 2 }, { nameSnapshot: 'شاي', qty: 1 }] },
  { id: 's2', invoiceNo: 2, date: at(17, 10), cashierId: 'cashier2', shiftId: 'sh1', total: 300, paymentMethod: 'بطاقة', returned: false, kitchenStatus: 'preparing', items: [{ name: 'كابتشينو', qty: 3 }, { name: 'برجر', qty: 5, revenue: 0 }] },
  { id: 's4', invoiceNo: 1, date: at(16, 18), cashierId: 'cashier1', shiftId: 'old', total: 200, paymentMethod: 'نقدي', returned: false, kitchenStatus: 'ready', items: [{ name: 'كابتشينو', qty: 10 }] },
  { id: 's5', invoiceNo: 0, date: at(15, 9), cashierId: 'cashier2', shiftId: 'old', total: 50, paymentMethod: 'محفظة', returned: false, kitchenStatus: 'ready', items: [{ name: 'عصير', qty: 1 }] }
];
const products = [
  { id: 'p1', name: 'بن', qty: 0, minQty: 2, unit: 'كجم', active: true },
  { id: 'p2', name: 'حليب', qty: 2, minQty: 5, unit: 'لتر', active: true },
  { id: 'p3', name: 'مخفي', qty: 0, minQty: 5, active: false },
  { id: 'p4', name: 'محذوف', qty: 0, minQty: 5, active: true, deleted: true },
  { id: 'p5', name: 'سكر', qty: 10, minQty: 2, active: true }
];
const shifts = [
  { id: 'sh1', shiftNo: 1, status: 'open', openedAt: at(17, 8), openedById: 'cashier2', openedByName: 'كاشير ٢', openingCash: 500 },
  { id: 'sh2', shiftNo: 2, status: 'open', openedAt: at(17, 9), openedById: 'cashier1', openedByName: 'كاشير ١', openingCash: 100 }
];
const expenses = [
  { date: at(17, 7), amount: 50, deleted: false },
  { date: at(17, 10), amount: 30, deleted: false },
  { date: at(17, 10, 30), amount: 20, deleted: true }
];

function summaryFor(currentUser) {
  return MatgarUtils.storeOverviewSummary({ sales, products, shifts, expenses, currentUser, nowMs });
}

test('المدير: مبيعات اليوم وأمس والأكثر طلبًا وآخر الفواتير', () => {
  const summary = summaryFor({ id: 'admin', role: 'admin' });
  assert.equal(summary.today.total, 400);
  assert.equal(summary.today.count, 2);
  assert.equal(summary.today.average, 200);
  assert.equal(summary.today.yesterdayTotal, 200);
  assert.equal(summary.today.changePercent, 100);
  assert.deepEqual(plain(summary.topItems), [
    { name: 'برجر', qty: 5, revenue: 0 },
    { name: 'كابتشينو', qty: 5, revenue: 0 },
    { name: 'شاي', qty: 1, revenue: 0 }
  ]);
  assert.deepEqual(plain(summary.latestSales.map(sale => sale.invoiceNo)), [4, 3, 2, 1, 0]);
  assert.equal(summary.latestSales[0].returned, true);
});

test('المدير: أحدث وردية مفتوحة ونقدها المتوقع وعدّادات المطبخ والمخزون', () => {
  const summary = summaryFor({ id: 'admin', role: 'admin' });
  assert.equal(summary.shift.id, 'sh2');
  assert.equal(summary.shift.openShiftCount, 2);
  assert.equal(summary.shift.expectedCash, 200); // م-18: المصروف القديم بلا ربط يُنسب مرة واحدة لأقدم وردية متداخلة (sh1) لا لوردية العرض أيضًا
  assert.deepEqual(plain(summary.kitchen.counts), { new: 1, preparing: 1, ready: 2 });
  assert.equal(summary.kitchen.total, 4);
  assert.equal(summary.kitchen.oldest.invoiceNo, 0);
  assert.equal(summary.kitchen.oldest.waitMinutes, 3060);
  assert.deepEqual(plain(summary.lowStock.map(product => product.name)), ['بن', 'حليب']);
});

test('الكاشير: لا يرى إلا مبيعاته وورديته ولا تنبيهات المخزون', () => {
  const summary = summaryFor({ id: 'cashier1', role: 'cashier' });
  assert.equal(summary.today.total, 100);
  assert.equal(summary.today.count, 1);
  assert.equal(summary.today.average, 100);
  assert.equal(summary.today.yesterdayTotal, 200);
  assert.equal(summary.today.changePercent, -50);
  assert.equal(summary.shift.id, 'sh2');
  assert.equal(summary.shift.openShiftCount, 1);
  assert.equal(summary.shift.expectedCash, 200); // م-18: المصروف القديم بلا ربط يُنسب مرة واحدة لأقدم وردية متداخلة (sh1) لا لوردية العرض أيضًا
  assert.deepEqual(plain(summary.kitchen.counts), { new: 1, preparing: 0, ready: 1 });
  assert.equal(summary.kitchen.oldest.invoiceNo, 1);
  assert.deepEqual(plain(summary.lowStock), []);
  assert.deepEqual(plain(summary.latestSales.map(sale => sale.invoiceNo)), [4, 3, 1]);
});

test('لا وردية مفتوحة ولا مبيعات أمس: قيم آمنة بلا قسمة على صفر', () => {
  const summary = MatgarUtils.storeOverviewSummary({
    sales: [], products: [], shifts: [], expenses: [],
    currentUser: { id: 'admin', role: 'admin' }, nowMs
  });
  assert.equal(summary.today.total, 0);
  assert.equal(summary.today.average, 0);
  assert.equal(summary.today.changePercent, null);
  assert.equal(summary.shift, null);
  assert.equal(summary.kitchen.total, 0);
  assert.equal(summary.kitchen.oldest, null);
});
