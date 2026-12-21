/* معاينة الفاتورة قبل الطباعة + إعادة طباعة آخر فاتورة (2026-12-21):
   قبل طباعة أي فاتورة تظهر معاينتها كما ستُطبع (أصناف وكميات
   وأسعار وإجمالي وتاريخ) مع زري «اطبع» و«إلغاء»؛ وزر «آخر فاتورة»
   في الكاشير يعيد طباعة آخر فاتورة ناجحة بلمسة واحدة من بيانات
   الجهاز (يعمل أوفلاين) وبلا إعادة بيع. فاتورة قديمة بلا أصناف
   وبلا إجمالي = معاينة «بلا بيانات» ولا تُطبع ولا تعطل الكاشير. */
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
const cashier = read('src/cashier.js');
const html = read('index.html');
const now = Date.now();

const sale = {
  id: 's1', invoiceNo: 1007, date: now, cashierName: 'أحمد',
  items: [
    { productId: 'p1', name: 'شاي', qty: 2, price: 15 },
    { productId: 'p2', name: 'بطاطس', qty: '1', price: '35', lineDiscount: 5 }
  ],
  subtotal: 60, discount: 0, tax: 0, total: 60,
  paymentMethod: 'نقدي', received: 100, change: 40
};

test('المعاينة: سطور وأرقام صحيحة من فاتورة عادية', () => {
  const p = U.receiptPreviewData(sale);
  assert.equal(p.empty, false);
  assert.equal(p.invoiceNo, 1007);
  assert.equal(p.cashierName, 'أحمد');
  assert.equal(p.dateMs, now);
  assert.equal(p.lines.length, 2);
  // كائنات من سياق vm لها نموذج أولي مختلف — المقارنة عبر JSON.
  assert.deepEqual(JSON.parse(JSON.stringify(p.lines[0])), { label: 'شاي', qty: 2, price: 15, lineTotal: 30 });
  assert.deepEqual(JSON.parse(JSON.stringify(p.lines[1])), { label: 'بطاطس', qty: 1, price: 35, lineTotal: 30 });
  assert.equal(p.total, 60);
  assert.equal(p.received, 100);
  assert.equal(p.change, 40);
});

test('المعاينة: بيانات قديمة ناقصة/نصية لا تعطل ولا تكذب', () => {
  // بلا أصناف وبلا إجمالي = بلا بيانات.
  assert.equal(U.receiptPreviewData({ id: 'old', invoiceNo: 999 }).empty, true);
  assert.equal(U.receiptPreviewData(null).empty, true);
  assert.equal(U.receiptPreviewData(undefined).empty, true);
  assert.equal(U.receiptPreviewData('فاتورة').empty, true);
  // إجمالي بلا سطور: ليست فارغة، والإجمالي يُعرض كما هو.
  assert.equal(U.receiptPreviewData({ total: '120' }).empty, false);
  assert.equal(U.receiptPreviewData({ total: '120' }).total, 120);
  // سطر بكمية نصية وخصم lineDiscount من فواتير الخادم.
  const p = U.receiptPreviewData({
    items: [{ name: 'قهوة', qty: '3', unitPrice: '10', lineDiscount: '5' }]
  });
  assert.equal(p.lines[0].lineTotal, 25);
  assert.equal(p.total, 25, 'بلا إجمالي محفوظ يُحسب من السطور');
  // سطر بلا كمية ولا سعر يُتخطى، وتاريخ فاسد يصفر بلا تعطيل.
  const q = U.receiptPreviewData({ items: [{ name: '؟' }], date: 'ليس تاريخًا' });
  assert.equal(q.empty, true);
  assert.equal(q.dateMs, 0);
});

test('آخر فاتورة: الأحدث الصالحة، وتُتخطى المحذوفة والفارغة', () => {
  const list = [
    { id: 'empty', items: [], total: 0 },
    { id: 'del', items: [{ name: 'شاي', qty: 1, price: 15 }], total: 15, deleted: true },
    { id: 'last', items: [{ name: 'شاي', qty: 1, price: 15 }], total: 15 },
    { id: 'older', items: [{ name: 'قهوة', qty: 1, price: 10 }], total: 10 }
  ];
  assert.equal(U.lastSuccessfulSale(list).id, 'last');
  assert.equal(U.lastSuccessfulSale([]), null);
  assert.equal(U.lastSuccessfulSale(null), null);
  assert.equal(U.lastSuccessfulSale([{ items: [], total: 0 }]), null);
  // المرتجعة فاتورة حقيقية: تبقى قابلة لإعادة الطباعة.
  assert.equal(U.lastSuccessfulSale([{ id: 'r', items: [{ name: 'شاي', qty: 1 }], total: 15, returned: true }]).id, 'r');
});

test('الربط: printSale تفتح معاينة بزرّي اطبع وإلغاء، والطباعة الفعلية خلف التأكيد فقط', () => {
  assert.match(cashier, /function printSale\(sale\)/);
  assert.match(cashier, /معاينة الفاتورة قبل الطباعة/);
  assert.match(cashier, /id="confirmPrintBtn"/);
  assert.match(cashier, /الفاتورة بلا بيانات/);
  assert.match(cashier, /function doPrintSale\(sale\)/);
  assert.match(cashier, /doPrintSale\(sale\); closeModal\(\)/);
  // الطباعة الفعلية لا تُستدعى إلا من زر التأكيد.
  assert.equal((cashier.match(/doPrintSale\(sale\); closeModal\(\)/g) || []).length, 1,
    'الطباعة الفعلية خلف زر «اطبع» فقط');
});

test('الربط: زر «آخر فاتورة» في الكاشير ومربوط بآخر فاتورة ناجحة', () => {
  assert.match(html, /id="reprintLastSaleBtn"/);
  assert.match(html, /إعادة طباعة آخر فاتورة/);
  assert.match(cashier, /getElementById\('reprintLastSaleBtn'\)\.addEventListener\('click'/);
  assert.match(cashier, /lastSuccessfulSale\(state\.sales\)/);
  assert.match(cashier, /لا توجد فاتورة سابقة لإعادة طباعتها/);
  // معاينة واحدة للفاتورة: نافذة نجاح البيع والمعاينة من نفس البطاقة.
  assert.match(cashier, /function receiptCardHtml\(sale\)/);
  assert.match(cashier, /receiptCardHtml\(sale\)/);
});
