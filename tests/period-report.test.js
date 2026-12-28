/* اختبارات تقرير المحل الدوري والملخص الشهري وتحليل المنيو:
   حساب نقي واحد للشاشة والشيت، فترات 7 و60 يومًا، فروق الورديات،
   ترتيب الأصناف شاملًا صفر المبيعات والمخفي والمحذوف. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync('src/shared-utils.js', 'utf8'), context);
const { MatgarUtils } = context.window;
const plain = value => JSON.parse(JSON.stringify(value));

// كل الأوقات هنا بتوقيت القاهرة (المرحلة 3-1): cairoAt ساعة
// حائطية بالقاهرة، وحدود الفترات بدايات أيام القاهرة لا الجهاز.
// noon-UTC يقع حتمًا في اليوم نفسه بالقاهرة (14:00/15:00).
const cairoAt = (month, day, hour = 12) =>
  MatgarUtils.cairoDayStartMs(Date.UTC(2026, month - 1, day, 12)) + hour * 3600000;
const at = cairoAt;
// فترة 7 أيام تنتهي اليوم 17 ديسمبر: من 11 إلى 18 ديسمبر (حصري).
const startMs = MatgarUtils.cairoDayStartMs(Date.UTC(2026, 11, 11, 12));
const endMs = MatgarUtils.cairoDayStartMs(Date.UTC(2026, 11, 18, 12));

const sales = [
  { id: 's1', invoiceNo: 1, date: at(12, 11, 10), total: 200, paymentMethod: 'نقدي', shiftId: 'sh1', returned: false,
    items: [
      { productId: 'a', name: 'كابتشينو', qty: 2, price: 60, buyPrice: 30 },
      { productId: 'b', name: 'برجر', qty: 1, price: 80, buyPrice: 40 }
    ] },
  { id: 's2', invoiceNo: 2, date: at(12, 12, 13), total: 300, paymentMethod: 'بطاقة', shiftId: 'sh1', returned: false,
    items: [
      { productId: 'a', name: 'كابتشينو', qty: 3, price: 60, buyPrice: 30 },
      { productId: 'c', name: 'تشيز كيك', qty: 2, price: 60, buyPrice: 20 }
    ] },
  { id: 's3', invoiceNo: 3, date: at(12, 13, 9), total: 50, paymentMethod: 'نقدي', shiftId: 'sh1', returned: true,
    items: [{ productId: 'a', name: 'كابتشينو', qty: 1, price: 50, buyPrice: 30 }] },
  { id: 's4', invoiceNo: 4, date: at(12, 17, 11), total: 100, paymentMethod: 'نقدي', shiftId: 'sh2', returned: false,
    items: [{ productId: 'b', name: 'برجر', qty: 1, price: 110, buyPrice: 50, discount: 10 }] },
  // الفترة السابقة المماثلة (4–10 ديسمبر)
  { id: 's0', invoiceNo: 0, date: at(12, 5, 12), total: 400, paymentMethod: 'نقدي', shiftId: 'old', returned: false,
    items: [{ productId: 'a', name: 'كابتشينو', qty: 4, price: 100, buyPrice: 30 }] }
];
const expenses = [
  { id: 'e1', date: at(12, 11, 10), amount: 50, category: 'إيجار', note: '', deleted: false },
  { id: 'e2', date: at(12, 16, 12), amount: 30, category: 'كهرباء ومياه', note: '', deleted: false },
  { id: 'e3', date: at(12, 6, 12), amount: 20, category: 'صيانة', note: '', deleted: false },
  { id: 'e4', date: at(12, 12, 12), amount: 999, category: 'محذوف', deleted: true }
];
const shifts = [
  { id: 'sh1', shiftNo: 1, status: 'closed', openedAt: at(12, 11, 8), closedAt: at(12, 12, 20),
    openedByName: 'أحمد', openingCash: 100, closingCash: 240, expectedCash: 250, cashDifference: -10 },
  { id: 'sh2', shiftNo: 2, status: 'open', openedAt: at(12, 17, 8), openedByName: 'سارة', openingCash: 200 }
];
const products = [
  { id: 'a', name: 'كابتشينو', category: 'مشروبات', active: true },
  { id: 'b', name: 'برجر', category: 'أكل', active: true },
  { id: 'c', name: 'تشيز كيك', category: 'حلويات', active: false },
  { id: 'd', name: 'عصير مانجو', category: 'مشروبات', active: true }
];

function report(overrides = {}) {
  return MatgarUtils.storePeriodReport({
    sales, expenses, shifts, products, deletedProducts: [], startMs, endMs, ...overrides
  });
}

test('فترة 7 أيام: إيرادات ومصاريف وصافي وفواتير ومرتجعات ومقارنة', () => {
  const result = report();
  assert.equal(result.days, 7);
  assert.equal(result.totals.revenue, 600);
  assert.equal(result.totals.expenses, 80);
  assert.equal(result.totals.net, 520);
  assert.equal(result.totals.margin, 320);
  assert.equal(result.totals.netProfit, 240);
  assert.equal(result.totals.invoiceCount, 3);
  assert.equal(result.totals.averageInvoice, 200);
  assert.equal(result.totals.returnsCount, 1);
  assert.equal(result.totals.returnsTotal, 50);
  assert.equal(result.comparison.previous.revenue, 400);
  assert.equal(result.comparison.revenueChangePercent, 50);
  assert.deepEqual(plain(result.payments.map(p => [p.method, p.count, p.total])),
    [['نقدي', 2, 300], ['بطاقة', 1, 300]]);
});

test('تفصيل كل يوم شاملًا الأيام الصفرية والمرتجعات', () => {
  const result = report();
  assert.equal(result.daily.length, 7);
  assert.deepEqual(plain(result.daily[0]), {
    dateMs: startMs, dateKey: '2026-12-11', revenue: 200, expenses: 50,
    net: 150, invoiceCount: 1, returnsCount: 0
  });
  assert.equal(result.daily[2].returnsCount, 1);
  assert.equal(result.daily[2].revenue, 0);
  assert.equal(result.daily[6].dateKey, '2026-12-17');
  assert.equal(result.daily.reduce((sum, day) => sum + day.revenue, 0), result.totals.revenue);
  assert.equal(result.daily.reduce((sum, day) => sum + day.expenses, 0), result.totals.expenses);
});

test('الورديات: متوقع وفعلي وفارق، والمفتوحة بلا فارق', () => {
  const result = report();
  assert.equal(result.shifts.length, 2);
  const closed = result.shifts[0];
  assert.equal(closed.invoiceCount, 2);
  assert.equal(closed.salesTotal, 500);
  assert.equal(closed.cashSales, 200);
  assert.equal(closed.shiftExpenses, 50);
  assert.equal(closed.expectedCash, 250);
  assert.equal(closed.actualCash, 240);
  assert.equal(closed.cashDifference, -10);
  const open = result.shifts[1];
  assert.equal(open.status, 'open');
  assert.equal(open.actualCash, null);
  assert.equal(open.cashDifference, null);
  assert.equal(open.expectedCash, 300);
  assert.deepEqual(plain(result.shiftTotals), {
    count: 2, closedCount: 1, openCount: 1,
    salesTotal: 600, invoiceCount: 3,
    closedSalesTotal: 500, closedInvoiceCount: 2,
    openSalesTotal: 100, openInvoiceCount: 1,
    expectedCash: 250, actualCash: 240, cashDifference: -10
  });
});

test('تحليل المنيو: الأعلى والأقل سحبًا وصفر المبيعات والمخفي معلَّم', () => {
  const result = report();
  assert.deepEqual(plain(result.items.map(item => [item.name, item.qty, item.revenue, item.status])), [
    ['كابتشينو', 5, 300, 'active'],
    ['برجر', 2, 180, 'active'],
    ['تشيز كيك', 2, 120, 'hidden'],
    ['عصير مانجو', 0, 0, 'active']
  ]);
  assert.equal(result.topItems[0].name, 'كابتشينو');
  assert.equal(result.slowItems[0].name, 'عصير مانجو');
  assert.equal(result.zeroSalesCount, 1);
  assert.equal(Math.round(result.items[0].qtyShare * 10) / 10, 55.6);
});

test('المحذوف المباع يظهر معلَّمًا محذوفًا والمحذوف صفر المبيعات لا يزحم الترتيب', () => {
  const result = report({
    sales: [...sales, {
      id: 's9', invoiceNo: 9, date: at(12, 14), total: 40, paymentMethod: 'نقدي', returned: false,
      items: [{ productId: 'gone', name: 'صنف قديم', qty: 1, price: 40, buyPrice: 10 }]
    }],
    deletedProducts: [
      { id: 'gone', name: 'صنف قديم', category: 'أكل', deleted: true },
      { id: 'never', name: 'محذوف لم يبع', category: 'أكل', deleted: true }
    ]
  });
  const gone = result.items.find(item => item.name === 'صنف قديم');
  assert.equal(gone.status, 'deleted');
  assert.equal(gone.qty, 1);
  assert.equal(result.items.some(item => item.name === 'محذوف لم يبع'), false);
});

test('فترة 60 يومًا: حدود شاملة وتفصيل 60 يومًا', () => {
  const end = MatgarUtils.cairoDayStartMs(Date.UTC(2026, 11, 18, 12));
  const start = MatgarUtils.cairoDayStartMs(Date.UTC(2026, 9, 19, 12)); // 19 أكتوبر: 60 يومًا حتى 17 ديسمبر
  const result = MatgarUtils.storePeriodReport({
    sales: [
      { id: 'in', date: cairoAt(10, 19, 9), total: 10, paymentMethod: 'نقدي', items: [] },
      { id: 'before', date: cairoAt(10, 18, 23), total: 99, paymentMethod: 'نقدي', items: [] }
    ],
    expenses: [], shifts: [], products: [], deletedProducts: [],
    startMs: start, endMs: end
  });
  assert.equal(result.days, 60);
  assert.equal(result.daily.length, 60);
  assert.equal(result.totals.revenue, 10);
  assert.equal(result.comparison.previous.revenue, 99);
});

test('الشيت من نفس كائن الشاشة: الأرقام متطابقة والجزئية معلَّمة', () => {
  const result = report();
  const sheets = MatgarUtils.periodReportXlsxSheets(result, {
    title: 'تقرير المحل الدوري', storeName: 'العشري', periodLabel: 'آخر 7 أيام',
    generatedLabel: '17 ديسمبر 2026', partial: true
  });
  const val = c => (c && typeof c === 'object' ? c.v : c);
  const summary = plain(sheets[0].rows.map(row => row.map(val)));
  assert.deepEqual(summary.find(row => row[0] === 'حالة البيانات'),
    ['حالة البيانات', 'بيانات جزئية — لم تُجلب كل فواتير الفترة']);
  assert.deepEqual(summary.find(row => row[0] === 'إجمالي الإيرادات'),
    ['إجمالي الإيرادات', result.totals.revenue]);
  assert.deepEqual(summary.find(row => row[0] === 'الصافي (إيرادات - مصاريف)'),
    ['الصافي (إيرادات - مصاريف)', result.totals.net]);
  const menu = sheets.find(s => s.name === 'تحليل المنيو');
  const itemRow = menu.rows.map(row => row.map(val)).find(row => row[0] === 'كابتشينو');
  const item = result.items.find(i => i.name === 'كابتشينو');
  assert.equal(itemRow[3], item.qty);
  assert.equal(itemRow[4], item.revenue);
  const daily = sheets.find(s => s.name === 'التفصيل اليومي');
  const dayRow = daily.rows.map(row => row.map(val)).find(row => row[0] === '2026-12-11');
  assert.deepEqual(plain(dayRow), ['2026-12-11', 200, 50, 150, 1, 0]);
});

test('نطاق الملخص الشهري: الشهر المنتهي كاملًا بمفتاحه وأيامه', () => {
  const jan = MatgarUtils.monthSummaryRange(Date.UTC(2027, 0, 15, 12), 1);
  assert.equal(jan.key, '2026-12');
  assert.equal(jan.days, 31);
  assert.equal(jan.startMs, MatgarUtils.cairoDayStartMs(Date.UTC(2026, 11, 1, 12)));
  assert.equal(jan.endMs, MatgarUtils.cairoDayStartMs(Date.UTC(2027, 0, 1, 12)));
  const nov = MatgarUtils.monthSummaryRange(Date.UTC(2027, 0, 15, 12), 2);
  assert.equal(nov.key, '2026-11');
  assert.equal(nov.days, 30);
});
