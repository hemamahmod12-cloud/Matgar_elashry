/* اختبارات الطابعة الحرارية 58/80مم والمتجر التجريبي:
   تنسيق الإيصال والتذكرة بعرض الورق ومحتوى كامل، إعدادات الطباعة،
   اتساق البيانات التجريبية وتقاريرها، وعزل التجريبي عن Firestore
   بمحاكاة مستودع وهمي يسجّل أي لمس لـ Firebase، وخروج نظيف وشارة. */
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
vm.runInContext(read('src/demo-store.js'), context);
const { MatgarUtils, MatgarPrint, MatgarDemo } = context.window;

const app = read('src/app.js');
const cashier = read('src/cashier.js');
const index = read('index.html');
const style = read('style.css');
const sw = read('sw.js');

/* ---------- إعدادات الطباعة ---------- */

test('إعدادات الطباعة: افتراضي 80 بلا تلقائي، و58 صريحة، وقيم فاسدة تعود للافتراضي', () => {
  assert.deepEqual({ ...MatgarPrint.normalizeSettings(null) },
    { printPaperWidth: 80, printAutoReceipt: false, printAutoKitchen: false });
  assert.deepEqual({ ...MatgarPrint.normalizeSettings({ printPaperWidth: 58, printAutoReceipt: true, printAutoKitchen: true }) },
    { printPaperWidth: 58, printAutoReceipt: true, printAutoKitchen: true });
  assert.equal(MatgarPrint.normalizeSettings({ printPaperWidth: 70 }).printPaperWidth, 80);
  assert.equal(MatgarPrint.normalizeSettings({ printPaperWidth: '58' }).printPaperWidth, 58);
  assert.equal(MatgarPrint.normalizeSettings({ printAutoReceipt: 'yes' }).printAutoReceipt, false);
  assert.equal(MatgarPrint.printableWidthMm(58), 48);
  assert.equal(MatgarPrint.printableWidthMm(80), 72);
});

/* ---------- إيصال العميل ---------- */

const richSale = {
  invoiceNo: 1234, date: Date.now(), cashierName: 'سارة',
  items: [
    { name: 'برجر لحم كلاسيك · دبل', qty: 2, price: 195, discount: 0 },
    { name: 'لاتيه <script>alert(1)</script>', qty: 1, price: 65, discount: 5 }
  ],
  subtotal: 455, discount: 20, loyaltyDiscount: 10, tax: 15,
  deliveryFee: 20, total: 460,
  paymentMethod: 'تقسيم',
  paymentParts: [{ method: 'نقدي', amount: 260 }, { method: 'بطاقة', amount: 200 }],
  cashReceived: 300, received: 500, change: 40,
  restaurantOrder: { orderType: 'delivery', reference: '', note: 'بدون بصل' },
  deliveryStatus: 'on_way',
  customerId: '01012345678', customerName: 'أحمد <b>محمود</b>',
  customerPhone: '01012345678', customerAddress: 'شارع الجمهورية، عمارة 12',
  loyaltyPointsRedeemed: 10, loyaltyPointsEarned: 42, loyaltyBalanceAfter: 57
};

test('إيصال تاريخي 80مم: عرض صحيح ومحتوى كامل (خصم نقاط تاريخي/ضريبة/توصيل/تقسيم/باقي/عميل)', () => {
  const html = MatgarPrint.receiptDocument(richSale, {
    settings: { printPaperWidth: 80 }, storeName: 'مطعم وكافيه العشري',
    currency: 'ج.م', logoSrc: 'icon-192.png'
  });
  assert.match(html, /@page\{size:80mm auto/);
  assert.match(html, /\.ticket\{width:72mm/);
  assert.match(html, /data-paper-width="80"/);
  assert.match(html, /font-variant-numeric:tabular-nums/);
  for (const text of [
    'مطعم وكافيه العشري', 'فاتورة رقم #1234', 'الكاشير: سارة',
    'برجر لحم كلاسيك', '390.00 ج.م', 'الإجمالي الفرعي', '455.00 ج.م',
    'الخصم', 'خصم نقاط تاريخي', 'الضريبة', 'رسوم التوصيل',
    'الإجمالي', '460.00 ج.م', 'تقسيم', 'نقدي', '260.00 ج.م',
    'بطاقة', '200.00 ج.م', 'النقدي المستلم', '300.00 ج.م',
    'الباقي', '40.00 ج.م', 'طلب توصيل'.replace('طلب ', ''),
    '01012345678', 'شارع الجمهورية، عمارة 12',
    'نقاط مستبدلة', '10 نقطة', 'نقاط مكتسبة', '42 نقطة',
    'رصيد نقاطك', '57 نقطة', 'شكرًا لزيارتكم', 'print-logo'
  ]) assert.ok(html.includes(text), `ينقص الإيصال: ${text}`);
  // الأسماء عبر esc(): لا HTML خام من اسم صنف أو عميل.
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('أحمد <b>محمود</b>'));
});

test('إيصال 58مم: عرض الورق ومنطقة الطباعة وخط أصغر، ونفس المحتوى', () => {
  const html = MatgarPrint.receiptDocument(richSale, {
    settings: { printPaperWidth: 58 }, storeName: 'مطعم وكافيه العشري'
  });
  assert.match(html, /@page\{size:58mm auto/);
  assert.match(html, /\.ticket\{width:48mm/);
  assert.match(html, /data-paper-width="58"/);
  assert.match(html, /font-size:12px/);
  assert.ok(html.includes('460.00 ج.م'));
  assert.ok(html.includes('فاتورة رقم #1234'));
});

test('إيصال قديم أحادي بلا أجزاء ولا عميل: طريقة واحدة ومستلم وباقي، بلا سطور صفرية', () => {
  const html = MatgarPrint.receiptDocument({
    invoiceNo: 9, date: Date.now(), cashierName: '',
    items: [{ name: 'شاي', qty: 1, price: 35 }],
    subtotal: 35, discount: 0, tax: 0, total: 35,
    paymentMethod: 'نقدي', received: 50, change: 15,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' }
  }, { settings: { printPaperWidth: 80 } });
  assert.ok(html.includes('طريقة الدفع'));
  assert.ok(html.includes('المستلم'));
  assert.ok(html.includes('50.00 ج.م'));
  assert.ok(!html.includes('رسوم التوصيل'));
  assert.ok(!html.includes('نقاط مكتسبة'));
});

/* ---------- تذكرة المطبخ ---------- */

test('تذكرة مطبخ: رقم ووقت ونوع/طاولة وأصناف بخط كبير وملاحظة بارزة', () => {
  const html = MatgarPrint.kitchenDocument({
    invoiceNo: 77, date: Date.now(), kitchenCreatedAt: Date.now(),
    items: [{ name: 'برجر لحم كلاسيك', qty: 2 }, { name: 'بطاطس مقلية', qty: 1 }],
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 4', note: 'بدون بصل' }
  }, { settings: { printPaperWidth: 80 } });
  assert.match(html, /@page\{size:80mm auto/);
  for (const text of ['تذكرة مطبخ', 'طلب #77', 'الوقت:', 'صالة',
    'طاولة 4', 'برجر لحم كلاسيك', 'بطاطس مقلية', 'ملاحظة: بدون بصل']) {
    assert.ok(html.includes(text), `تنقص التذكرة: ${text}`);
  }
  assert.match(html, /\.kitem\{font-size:18px;font-weight:700/);
  assert.match(html, /\.knote\{[^}]*border:2px solid/);
});

test('تذكرة مطبخ توصيل 58مم: بيانات العميل وعرض صحيح', () => {
  const html = MatgarPrint.kitchenDocument(richSale, {
    settings: { printPaperWidth: 58 }
  });
  assert.match(html, /@page\{size:58mm auto/);
  assert.match(html, /\.ticket\{width:48mm/);
  assert.ok(html.includes('توصيل'));
  assert.ok(html.includes('01012345678'));
  assert.ok(html.includes('شارع الجمهورية، عمارة 12'));
  assert.ok(html.includes('ملاحظة: بدون بصل'));
});

/* ---------- واجهة الطباعة ---------- */

test('الواجهة: إعدادات مدير للورق والتلقائي مع حدود صريحة، وحفظها مع الإعدادات', () => {
  for (const id of ['s_printPaperWidth', 's_printAutoReceipt', 's_printAutoKitchen']) {
    assert.ok(app.includes(`id="${id}"`), id);
    assert.ok(app.includes(`getElementById('${id}')`), `حفظ ${id}`);
  }
  assert.ok(app.includes('الطابعة الحرارية'));
  assert.ok(app.includes('لا توجد طباعة صامتة مضمونة'));
  assert.ok(app.includes('حوار طباعة المتصفح'));
  assert.ok(app.includes('لا QR على الإيصال حاليًا'));
  // الحفظ يطبّع إعدادات الطباعة عبر المُغلّف الآمن (يفوّض للمكوّن
  // بعد تحميله، ويطبّق نفس التطبيع محليًا قبله).
  assert.ok(app.includes('normalizePrintSettings({'));
  assert.ok(app.includes('function normalizePrintSettings(input){'));
});

test('الواجهة: إعادة طباعة من السجل، تذكرة من المطبخ والإيصال، وطباعة تلقائية بعد البيع', () => {
  assert.ok(app.includes('id="reprintSaleBtn"'));
  assert.ok(app.includes('data-kitchen-print'));
  assert.ok(app.includes('printKitchenTicket(sale)'));
  assert.ok(cashier.includes('id="printKitchenBtn"'));
  assert.ok(cashier.includes('function autoPrintAfterSale(sale)'));
  assert.ok(cashier.includes('cfg.printAutoReceipt'));
  assert.ok(cashier.includes('cfg.printAutoKitchen'));
  assert.ok(cashier.includes('MatgarPrint.receiptDocument(sale, printOptions())'));
  assert.ok(cashier.includes('MatgarPrint.kitchenDocument(sale, printOptions())'));
  // طباعة A4/التقارير الحالية لا تُكسر: قاعدة @media print العامة باقية.
  assert.match(style, /@media print\{[^}]*nav\.tabbar/);
});

/* ---------- بيانات المتجر التجريبي ---------- */

test('بيانات تجريبية متسقة: فواتير وأجزاء وعملاء بلا نقاط ووردية ومطبخ وتوصيل', () => {
  const demo = MatgarDemo.buildDemo(Date.now());
  const { state, customers } = demo;
  assert.equal(demo.user.role, 'admin');
  assert.ok(state.products.filter(p => p.active).length >= 12, 'منيو بيع غني');
  assert.ok(state.products.some(p => p.recipe && p.recipe.length), 'وصفات');
  assert.ok(state.sales.length >= 12);
  for (const sale of state.sales) {
    const itemsTotal = sale.items.reduce((sum, i) => sum + i.qty * i.price, 0);
    assert.equal(Math.round(itemsTotal * 100), Math.round(sale.subtotal * 100),
      `فرعي فاتورة ${sale.invoiceNo}`);
    assert.equal('loyaltyDiscount' in sale, false, `خصم نقاط في فاتورة تجريبية ${sale.invoiceNo}`);
    assert.equal('loyaltyPointsEarned' in sale, false);
    assert.equal('loyaltyPointsRedeemed' in sale, false);
    assert.equal('loyaltyBalanceAfter' in sale, false);
    const expected = sale.subtotal - sale.discount + sale.tax + sale.deliveryFee;
    assert.equal(Math.round(expected * 100), Math.round(sale.total * 100),
      `إجمالي فاتورة ${sale.invoiceNo}`);
    const parts = sale.paymentParts.reduce((sum, p) => sum + p.amount, 0);
    assert.equal(Math.round(parts * 100), Math.round(sale.total * 100),
      `أجزاء فاتورة ${sale.invoiceNo}`);
  }
  for (const customer of customers) {
    const own = state.sales.filter(s => s.customerId === customer.id && !s.returned);
    assert.equal(customer.ordersCount, own.length, customer.name);
    assert.equal(Math.round(customer.totalSpent * 100),
      Math.round(own.reduce((sum, s) => sum + s.total, 0) * 100), customer.name);
    assert.equal('points' in customer, false, `حقل نقاط في عميل تجريبي ${customer.name}`);
  }
  const shift = state.shifts[0];
  assert.equal(shift.status, 'open');
  const shiftSales = state.sales.filter(s => s.shiftId === shift.id && !s.returned);
  assert.equal(shift.salesCount, shiftSales.length);
  assert.equal(Math.round(shift.totalSales * 100),
    Math.round(shiftSales.reduce((sum, s) => sum + s.total, 0) * 100));
  assert.ok(state.sales.some(s => s.kitchenStatus === 'new'), 'طلب مطبخ جديد');
  assert.ok(state.sales.some(s => s.kitchenStatus === 'preparing'), 'طلب قيد التحضير');
  assert.ok(state.sales.some(s => s.deliveryStatus === 'on_way'), 'توصيل في الطريق');
  assert.ok(state.expenses.length && state.purchaseOrders.length
    && state.stockCounts.length && state.parked.length);
  assert.equal(state.settings.invoiceCounter,
    Math.max(...state.sales.map(s => s.invoiceNo)) + 1);
});

test('تقرير التجريبي يخرج سليمًا بأرقام تطابق فواتيره', () => {
  const now = Date.now();
  const demo = MatgarDemo.buildDemo(now);
  const report = MatgarUtils.storePeriodReport({
    sales: demo.state.sales, expenses: demo.state.expenses,
    products: demo.state.products, shifts: demo.state.shifts,
    startMs: now - 7 * 24 * 3600 * 1000, endMs: now
  });
  const inRange = demo.state.sales
    .filter(s => !s.returned && s.date >= now - 7 * 24 * 3600 * 1000);
  assert.equal(report.totals.invoiceCount, inRange.length);
  assert.equal(Math.round(report.totals.revenue * 100),
    Math.round(inRange.reduce((sum, s) => sum + s.total, 0) * 100));
  assert.ok(report.topItems.length > 0);
  assert.ok(report.payments.length >= 2);
});

/* ---------- عزل التجريبي عن Firestore ---------- */

test('محاكاة: المستودع يرفض أي وصول Firestore في التجريبي ولا يلمس Firebase', async () => {
  let firestoreCalls = 0;
  const fakeWindow = {
    location: { search: '' },
    __MATGAR_DEMO_MODE__: true,
    firebase: {
      firestore() {
        firestoreCalls += 1;
        throw new Error('يجب ألا يُستدعى Firebase في التجريبي');
      }
    }
  };
  const ctx = { window: fakeWindow, console, URLSearchParams,
    crypto: require('node:crypto').webcrypto };
  vm.createContext(ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  const repo = fakeWindow.MatgarCollections;
  assert.ok(repo, 'المستودع محمّل');
  assert.throws(() => repo.collection('sales'), /demo-mode/);
  await assert.rejects(() => repo.writeState('settings', { storeName: 'x' }), /demo-mode/);
  await assert.rejects(() => repo.bulkSave('products', [{ id: 'p1', name: 'صنف' }]), /demo-mode/);
  await assert.rejects(() => repo.getCustomerByPhone('01012345678'), /demo-mode/);
  assert.equal(firestoreCalls, 0, 'Firebase لم يُلمس إطلاقًا');
});

test('حواجز مصدر: حفظ/تحميل/اشتراكات/تدقيق/مزامنة تتوقف في التجريبي', () => {
  assert.ok(app.includes('function save(which){\n  if(demoMode)'));
  assert.ok(app.includes('async function loadAll(){\n  if(demoMode) return;'));
  assert.ok(app.includes('function startRealtimeSync(){\n  if(demoMode'));
  assert.ok(app.includes('async function logAudit(action, targetType, details){\n  if(demoMode'));
  assert.ok(app.includes('async function syncDirtyLocalData(){\n  if(demoMode) return;'));
  assert.ok(cashier.includes('async function syncOfflineSales(manual = false){\n  if(isDemoMode()) return;'));
  assert.ok(app.includes("window.__MATGAR_DEMO_MODE__ = true"));
  assert.ok(app.includes("window.__MATGAR_DEMO_MODE__ = false"));
  assert.ok(read('src/collections-repository.js').includes('demo-mode: Firestore غير متاح'));
});

test('بيع تجريبي داخل الذاكرة: بلا مستودع ولا طابور ولا حفظ', () => {
  const start = cashier.indexOf('async function confirmDemoSale');
  const end = cashier.indexOf('async function confirmSale(options');
  assert.ok(start > 0 && end > start);
  const body = cashier.slice(start, end);
  assert.ok(!body.includes('MatgarCollections'), 'لا Firestore في البيع التجريبي');
  assert.ok(!body.includes('MatgarOfflineQueue'), 'لا طابور أوفلاين');
  assert.ok(!body.includes('await save('), 'لا حفظ');
  assert.ok(!body.includes('localStorage'), 'لا تخزين محلي');
  assert.ok(body.includes('state.sales.unshift(sale)'));
  assert.ok(cashier.includes('if(isDemoMode() && !fromOfflineQueue)'));
});

/* ---------- دخول وخروج وشارة ---------- */

test('المتجر التجريبي للمدير فقط: لا دخول من شاشة الدخول، ودخول الإعدادات محروس بالصلاحية', () => {
  // شاشة الدخول العامة بلا أي طريق للتجريبي.
  assert.ok(!index.includes('id="demoEnterBtn"'), 'لا زر تجريبي في شاشة الدخول');
  assert.ok(!index.includes('دخول المتجر التجريبي'), 'لا نص دخول تجريبي في شاشة الدخول');
  assert.ok(!app.includes("getElementById('demoEnterBtn')"), 'لا مستمع لزر دخول عام');
  assert.ok(index.includes('id="demoBadge"'));
  assert.ok(index.includes('وضع تجريبي'));
  assert.ok(index.includes('id="demoExitBtn"'));
  assert.match(style, /\.demo-badge\{position:sticky/);
  assert.ok(app.includes('id="demoEnterSettingsBtn"'));
  assert.ok(app.includes('id="demoExitSettingsBtn"'));
  // بطاقة الإعدادات للمدير فقط: الكاشير لا يراها أصلًا.
  assert.ok(app.includes("${isAdmin ? `<div class=\"card\" style=\"margin-bottom:14px;\">\n      <div class=\"row between\" style=\"margin-bottom:6px;\"><b>المتجر التجريبي</b>"),
    'بطاقة التجريبي داخل شرط isAdmin');
  assert.ok(app.includes('function updateDemoBadge()'));
  assert.ok(app.includes('badge.hidden = !demoMode'));
  // الدخول: لقطة ثم استبدال حالة، وإيقاف اشتراكات حقيقية.
  const enter = app.slice(app.indexOf('function enterDemoStore()'),
    app.indexOf('function exitDemoStore()'));
  // حارس الصلاحية داخل الدالة: كاشير أو زائر بلا حساب يُرفض قبل أي لقطة.
  assert.ok(enter.includes("currentUser.role !== 'admin'"), 'الدخول لمدير حقيقي فقط');
  assert.ok(enter.indexOf("currentUser.role !== 'admin'") < enter.indexOf('demoSnapshot = {'),
    'الرفض قبل حفظ اللقطة أو تبديل الحالة');
  assert.ok(enter.includes('stopRealtimeSync()'));
  assert.ok(enter.includes('demoSnapshot = {'));
  assert.ok(enter.includes('Object.assign(state, demo.state)'));
  assert.ok(enter.includes("storageMode = 'demo'"));
  // الخروج: رمي التجريبي واسترجاع اللقطة والعودة للدخول أو الجلسة.
  const exit = app.slice(app.indexOf('function exitDemoStore()'),
    app.indexOf('function showLoginScreen()'));
  assert.ok(exit.includes('demoCustomers = []'));
  assert.ok(exit.includes('Object.assign(state, snapshot.state)'));
  assert.ok(exit.includes('currentUser = snapshot.currentUser'));
  assert.ok(exit.includes('showLoginScreen()'));
  assert.ok(exit.includes('showApp()'));
  assert.ok(!exit.includes('clearOfflineSession'), 'لا مسح لجلسة حقيقية');
  assert.ok(!exit.includes('signOut'), 'لا خروج Auth حقيقي');
});

test('تحميل الملفين عند الطلب وكاش SW v69 ما زال يشملهما', () => {
  // 2026-12-23 (تخفيف الفتح البارد): الملفات الثلاثة (طباعة/تجريبي/
  // مساعد) لم تعد وسوم script عند الفتح — تُحمَّل عند أول استخدام
  // عبر loadScriptOnce، لكن SW ما زال يخزّنها مسبقًا فتعمل أوفلاين.
  assert.ok(!index.match(/<script[^>]*src="src\/thermal-print\.js"/), 'وسم الطباعة لا يُحمَّل عند الفتح');
  assert.ok(!index.match(/<script[^>]*src="src\/demo-store\.js"/), 'وسم التجريبي لا يُحمَّل عند الفتح');
  assert.ok(!index.match(/<script[^>]*src="src\/ai-assistant\.js"/), 'وسم المساعد لا يُحمَّل عند الفتح');
  assert.ok(app.includes("loadScriptOnce('src/demo-store.js')"), 'التجريبي يُحمَّل عند الدخول');
  assert.ok(app.includes("loadScriptOnce('src/ai-assistant.js')"), 'المساعد يُحمَّل عند الفتح');
  assert.ok(cashier.includes("loadScriptOnce('src/thermal-print.js')"), 'الطباعة تُحمَّل عند أول طباعة');
  assert.ok(sw.includes('matgar-elashry-shell-v74'));
  assert.ok(sw.includes('src/thermal-print.min.js'));
  assert.ok(sw.includes('src/demo-store.min.js'));
});
