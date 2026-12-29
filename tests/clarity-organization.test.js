/* دفعة التنظيم والوضوح (v54 محليًا): مبيعات الوردية حيًا لا من عدّادات
   مخزنة، إيراد الأكثر طلبًا، وحراس واجهة — كلها على بيانات قديمة
   ناقصة/خاطئة النوع أولًا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync('src/shared-utils.js', 'utf8'), context);
const { MatgarUtils } = context.window;
const app = fs.readFileSync('src/app.js', 'utf8');
const css = fs.readFileSync('style.css', 'utf8');

const nowMs = new Date(2026, 11, 18, 12).getTime();
const at = hour => new Date(2026, 11, 18, hour).getTime();

test('متابعة المحل: مبيعات الوردية حيًا رغم عدّادات مخزنة صفرية/نصية', () => {
  const summary = MatgarUtils.storeOverviewSummary({
    sales: [
      // إجمالي نصي قديم، ومرتجعة، وبلا وردية، ووردية أخرى
      { id: 'a', date: at(10), cashierId: 'c1', shiftId: 'sh1', total: '150.50', paymentMethod: 'نقدي', items: [{ name: 'قهوة', qty: 2, price: '40' }, { name: 'شاي', qty: 1 }] },
      { id: 'b', date: at(11), cashierId: 'c1', shiftId: 'sh1', total: 999, returned: true, paymentMethod: 'نقدي', items: [] },
      { id: 'c', date: at(11), cashierId: 'c1', shiftId: null, total: 500, paymentMethod: 'نقدي', items: [] },
      { id: 'd', date: at(11), cashierId: 'c2', shiftId: 'sh2', total: 700, paymentMethod: 'بطاقة', items: [] },
      { id: 'e', date: at(11), cashierId: 'c1', shiftId: 'sh1', total: null, paymentMethod: 'نقدي', items: [{ name: 'قهوة', qty: '1', unitPrice: 40, lineDiscount: '5' }] }
    ],
    products: [],
    shifts: [{ id: 'sh1', shiftNo: 3, status: 'open', openedAt: at(8), openedById: 'c1', openingCash: '100', totalSales: 0, salesCount: '0' }],
    expenses: [{ date: at(9), amount: '20' }],
    currentUser: { id: 'admin', role: 'admin' },
    nowMs
  });
  assert.equal(summary.shift.salesCount, 2);
  assert.equal(summary.shift.salesTotal, 150.5);
  assert.equal(summary.shift.expectedCash, 100 + 150.5 - 20);
  const coffee = summary.topItems.find(item => item.name === 'قهوة');
  assert.equal(coffee.qty, 3);
  assert.equal(coffee.revenue, 115); // 2×40 نصي + 1×40 − خصم سطر 5
});

test('الواجهة: شارة الوردية ورديتي وورديات الغير وملخص التقارير حي لا عدّادات مخزنة', () => {
  assert.match(app, /badge\.textContent = \(shift/);  // + ورديات الغير للمدير (مراجعة 2026-12-20)
  assert.doesNotMatch(app, /money\(shift\.totalSales/);
  assert.doesNotMatch(app, /currentShift\.salesCount/);
  assert.match(app, /currentShiftSales\.length/);
});

test('فتح الوردية: حارس أوفلاين ومهلة ونص تقدم مثل الإغلاق', () => {
  // دفعة ب (4): الرسالة القديمة («افتح الوردية بعد عودة الاتصال»
  // بلا سبب) استُبدلت برسالة صريحة: سبب المنع + المسار الآمن
  // (offlineShiftMessage) — الفتح/الإغلاق الأوفلاين مرفوضان
  // عمدًا لأن رقم الوردية يُحجز من الخادم والإغلاق يحتاج
  // مبيعات الخادم لحظة الإغلاق.
  assert.match(app, /MatgarUtils\.offlineShiftMessage\('open'\)/);
  assert.match(app, /withTimeout\(MatgarCollections\.openShift\(draft\)/);
  assert.match(app, /جارٍ فتح الوردية…/);
});

test('نافذة الوردية: تجميع ورصيد افتتاحي وفارق حي وتوصيل ضمن الإجمالي', () => {
  assert.match(app, /<div class="rgroup">المبيعات<\/div>/);
  // المرحلة 2ب (2): عدّ درج أعمى — مجموعة «الدرج» (افتتاحي +
  // نقدي − مصروفات = المتوقع) والفارق الحي أُزيلا من نافذة
  // العدّ؛ المتوقع والفارق يظهران في تأكيد الإغلاق بعد العدّ.
  assert.doesNotMatch(app, /<div class="rgroup">الدرج<\/div>/);
  assert.doesNotMatch(app, /closingCashInput\.addEventListener\('input', updateCashDiff\)/);
  assert.match(app, /عدّ الدرج أعمى/);
  assert.match(app, /ضمن الإجمالي/);
  assert.match(css, /\.rgroup\{/);
});

test('التقارير: الاتجاه آخر 7 أيام دائمًا وقيم فوق الأعمدة وشرح الحصة', () => {
  // الاتجاه آخر 7 أيام دائمًا — حدود الأيام بتوقيت القاهرة
  // (المرحلة 3-1) لا بتوقيت الجهاز: dayStart بداية يوم القاهرة.
  assert.match(app, /\(state\.sales \|\| \[\]\)\.filter\(s => !MatgarUtils\.isReturned\(s\.returned\) && MatgarUtils\.overviewTimestamp\(s\.date \|\| s\.createdAt\) >= dayStart/);
  assert.match(app, /<b class="num">\$\{Math\.round\(day\.total\)\}<\/b>/);
  assert.match(css, /\.trend-bar b\{/);
  assert.match(app, /حصة = كمية المكونات تكفي لعمل صنف واحد/);
  assert.match(app, /اضغط شريحة الفترة بالأعلى لجلب باقي الفترة/);
});

test('الصحة: المشاكل أولًا وشارة معلومة محايدة وعنوان بلا مصطلح تقني', () => {
  assert.match(app, /healthRank = \{ bad: 0, warn: 1, info: 2, ok: 3 \}/);
  assert.match(app, /pill:'pill-info'/);
  assert.match(css, /\.pill-info\{/);
  const utils = fs.readFileSync('src/shared-utils.js', 'utf8');
  assert.doesNotMatch(utils, /نسخة التطبيق \(Service Worker\)/);
  assert.match(utils, /نسخة التطبيق والتحديثات/);
  assert.match(app, /مشكلة صلاحية — حسابك لا يملك إذن هذه العملية/);
});

test('المتابعة: مبيعات اليوم قبل البانرات وبطاقة الوردية فيها المبيعات والعدد', () => {
  const heroAt = app.indexOf('overview-hero card');
  const bannerAt = app.indexOf('${monthlySummaryBannerHtml()}', heroAt);
  assert.ok(heroAt > -1 && bannerAt > heroAt, 'البانرات بعد hero مبيعات اليوم');
  assert.match(app, /مبيعات الوردية<\/span><strong class="num">\$\{money\(shift\.salesTotal\)\}/);
  assert.match(app, /عدد فواتير الوردية/);
});

test('تطبيع آمن: فاصلة عشرية وقيم مجهولة وحالات مجهولة على بيانات قديمة', () => {
  const Schema = require('../src/data-schema.js');
  assert.equal(Schema.num('12,5'), 12.5);
  assert.equal(Schema.num('1,000.50'), 1000.5);
  assert.equal(Schema.num('0x10'), null);
  const product = Schema.normalizeRecord('products', 'p1',
    { name: 'قهوة', qty: '10', sellPrice: -5, deleted: 'yes', active: 'no' });
  assert.equal(product.patch.deleted, true);
  assert.equal(product.patch.active, false);
  assert.equal(product.patch.needsPrice, true, 'سعر سالب لا يُباع مجانًا');
  assert.ok(product.unfixable.length >= 2);
  const shift = Schema.normalizeRecord('shifts', 's1', { shiftNo: 3.9, status: 'done' });
  assert.equal(shift.patch.status, 'closed');
  assert.ok(!('shiftNo' in shift.patch), 'رقم كسري لا يُقتطع لرقم مكرر');
  const sale = Schema.normalizeRecord('sales', 'a1',
    { invoiceNo: 1000.9, items: [{ name: 'قهوة', qty: 1, price: 10 }], total: 10, returned: 'yes' });
  assert.equal(sale.patch.returned, true, 'مرتجع مجهول لا يُسترجع ثانية');
  assert.ok(!('invoiceNo' in sale.patch));
});

test('حاسبة البيع: جزء وحيد مخالف يُرفض وسطر فارغ لا يكسر وضريبة بسقف', () => {
  const calcContext = { window: {} };
  vm.createContext(calcContext);
  vm.runInContext(fs.readFileSync('src/sale-calculator.js', 'utf8'), calcContext);
  const calc = calcContext.window.MatgarSales;
  assert.throws(() => calc.validatePayment({
    total: 100, paymentMethod: 'نقدي', received: 100,
    paymentParts: [{ method: 'محفظة', amount: 1 }]
  }), /invalid-payment-parts/);
  const result = calc.calculateSale({ lines: [null, { price: 50, qty: 2 }], taxRate: 500 });
  assert.equal(result.subtotal, 100);
  assert.equal(result.tax, 100, 'ضريبة فوق 100٪ تُقص للسقف');
});

test('صحة النظام: طابور مجهول/غير مقروء لا يقول سليم ومخزون الوصفة بالحصص', () => {
  const base = {
    nowMs, isAdmin: true, currentUserId: 'admin', online: true, cloud: true,
    storageMode: 'firebase', lastSyncAt: nowMs, shifts: [], sales: [],
    sw: { supported: true, active: true, waiting: false, cacheVersion: 'v54' },
    products: [
      { id: 'beans', name: 'بن', qty: 10, minQty: 1, active: true },
      { id: 'coffee', name: 'قهوة', qty: 0, minQty: 1, active: true, recipe: [{ productId: 'beans', qty: 1 }] }
    ]
  };
  const unknown = MatgarUtils.systemHealthChecks({ ...base, queueItems: [{ status: 'queued', createdAt: nowMs }] });
  assert.equal(unknown.checks.find(c => c.id === 'queue').status, 'warn');
  const unreadable = MatgarUtils.systemHealthChecks({ ...base, queueItems: [], queueReadFailed: true });
  assert.equal(unreadable.checks.find(c => c.id === 'queue').status, 'warn');
  assert.equal(unknown.checks.find(c => c.id === 'stock').status, 'ok',
    'صنف بوصفة مكوناته متوفرة لا يظهر نافدًا');
});

test('بحث الكاشير لا يبيع المخفي والإدارة تراه بشارة', () => {
  const appSource = fs.readFileSync('src/app.js', 'utf8');
  const cashier = fs.readFileSync('src/cashier.js', 'utf8');
  assert.match(appSource, /includeHidden/);
  assert.match(appSource, /مخفي عن البيع/);
  assert.match(cashier, /هذا الصنف مخفي عن البيع أو محذوف/);
  assert.match(cashier, /capturePayDraft/);
  const sw = fs.readFileSync('sw.js', 'utf8');
  assert.match(sw, /matgar-elashry-shell-v104/);
  assert.match(sw, /status: 504/);
});
