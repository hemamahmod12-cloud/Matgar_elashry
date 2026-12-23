/* م-11: إيصال حراري لفاتورة ناقصة الحقول لا يكذب — الفرعي يُشتق
   من السطور، والمستلم من الإجمالي لغير النقدي، والباقي من الفرق. */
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
const Thermal = context.window.MatgarPrint;

const line = (label, amount) =>
  new RegExp(label + '</span><span class="num">' + amount.replace('.', '\\.') + ' ج\\.م</span>');

test('م-11: بلا subtotal الفرعي من السطور فيجمع مع الخصم للإجمالي', () => {
  const html = Thermal.receiptDocument({
    invoiceNo: 5, date: Date.now(), total: 90, discount: 10,
    paymentMethod: 'نقدي', received: 100, change: 10,
    items: [{ name: 'قهوة', qty: 2, price: 50 }]
  }, {});
  assert.match(html, line('الإجمالي الفرعي', '100.00'));
  assert.match(html, line('الخصم', '-10.00'));
  assert.match(html, /الإجمالي<\/span><span class="num">90\.00 ج\.م<\/span>/);
});

test('م-11: خصم سطر قديم lineDiscount داخل اشتقاق الفرعي', () => {
  const html = Thermal.receiptDocument({
    invoiceNo: 6, date: Date.now(), total: 80,
    paymentMethod: 'بطاقة',
    items: [{ nameSnapshot: 'كيك', qty: 2, unitPrice: 50, lineDiscount: 20 }]
  }, {});
  assert.match(html, line('الإجمالي الفرعي', '80.00'));
});

test('م-11: بطاقة بلا received المستلم = الإجمالي لا صفر', () => {
  const html = Thermal.receiptDocument({
    invoiceNo: 7, date: Date.now(), total: 100, subtotal: 100,
    paymentMethod: 'بطاقة',
    items: [{ name: 'قهوة', qty: 1, price: 100 }]
  }, {});
  assert.match(html, line('المستلم', '100.00'));
  assert.match(html, line('الباقي', '0.00'));
  assert.doesNotMatch(html, line('المستلم', '0.00'));
});

test('م-11: نقدي بلا received/change لا صفر مضلل، ونصي فاسد كالغائب', () => {
  const html = Thermal.receiptDocument({
    invoiceNo: 8, date: Date.now(), total: '100', subtotal: 'غير رقمي',
    paymentMethod: 'نقدي', received: 'abc',
    items: [{ name: 'قهوة', qty: '1', price: '100' }]
  }, {});
  assert.match(html, line('الإجمالي الفرعي', '100.00'));
  assert.match(html, line('المستلم', '100.00'));
});

test('م-11: تقسيم بلا cashReceived النقدي المستلم = جزء النقدي', () => {
  const html = Thermal.receiptDocument({
    invoiceNo: 9, date: Date.now(), total: 100, subtotal: 100,
    paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }],
    items: [{ name: 'قهوة', qty: 1, price: 100 }]
  }, {});
  assert.match(html, line('النقدي المستلم', '60.00'));
  assert.match(html, line('الباقي', '0.00'));
});

test('م-11: حقول موجودة تُحترم كما هي (مستلم أكبر وباقيه)', () => {
  const html = Thermal.receiptDocument({
    invoiceNo: 10, date: Date.now(), total: 90, subtotal: 100, discount: 10,
    paymentMethod: 'نقدي', received: 200, change: 110,
    items: [{ name: 'قهوة', qty: 2, price: 50 }]
  }, {});
  assert.match(html, line('الإجمالي الفرعي', '100.00'));
  assert.match(html, line('المستلم', '200.00'));
  assert.match(html, line('الباقي', '110.00'));
});
