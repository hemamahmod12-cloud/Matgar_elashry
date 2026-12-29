/* اختبارات الطابعة الحرارية 58/80مم: تنسيق الإيصال والتذكرة
   بعرض الورق ومحتوى كامل، وإعدادات الطباعة. */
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


test('تحميل ملفي الطباعة والمساعد عند الطلب وكاش SW يشملهما', () => {
  assert.ok(!index.match(/<script[^>]*src="src\/thermal-print\.js"/), 'وسم الطباعة لا يُحمَّل عند الفتح');
  assert.ok(!index.match(/<script[^>]*src="src\/ai-assistant\.js"/), 'وسم المساعد لا يُحمَّل عند الفتح');
  assert.ok(app.includes("loadScriptOnce('src/ai-assistant.js')"), 'المساعد يُحمَّل عند الفتح');
  assert.ok(cashier.includes("loadScriptOnce('src/thermal-print.js')"), 'الطباعة تُحمَّل عند أول طباعة');
  assert.ok(sw.includes('matgar-elashry-shell-v108'));
  assert.ok(sw.includes('src/thermal-print.min.js'));
});
