/* ت-7: validatePayment يرفض إجمالي صفرًا وطريقة لا تطابق
   الأجزاء — لا بيع مجاني صامت ولا تقسيم باسم طريقة واحدة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/sale-calculator.js'), ctx);
const Sales = ctx.window.MatgarSales;

test('ت-7: إجمالي صفر/سالب/فاسد مرفوض بكل الطرق', () => {
  for (const payment of [
    { total: 0, paymentMethod: 'نقدي', received: 0 },
    { total: 0, paymentMethod: 'بطاقة' },
    { total: -5, paymentMethod: 'نقدي', received: 100 },
    { total: 'فاسد', paymentMethod: 'نقدي', received: 100 },
    { paymentMethod: 'نقدي', received: 100 },
    { total: 0, paymentMethod: 'تقسيم',
      paymentParts: [{ method: 'نقدي', amount: 0 }, { method: 'بطاقة', amount: 0 }],
      cashReceived: 0 }
  ]) assert.throws(() => Sales.validatePayment(payment), /invalid-total/,
    JSON.stringify(payment));
});

test('ت-7: أجزاء متعددة باسم طريقة واحدة مرفوضة', () => {
  const parts = [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }];
  for (const method of ['نقدي', 'بطاقة', 'محفظة', undefined, 'شيك']) {
    assert.throws(() => Sales.validatePayment({
      total: 100, paymentMethod: method, paymentParts: parts, cashReceived: 60
    }), /invalid-payment-parts/, String(method));
  }
  assert.equal(Sales.validatePayment({
    total: 100, paymentMethod: 'تقسيم', paymentParts: parts, cashReceived: 60
  }), true);
});

test('ت-7: جزء وحيد لا يطابق الطريقة أو تقسيم بلا أجزاء مرفوض', () => {
  assert.throws(() => Sales.validatePayment({
    total: 100, paymentMethod: 'نقدي',
    paymentParts: [{ method: 'بطاقة', amount: 100 }], received: 100
  }), /invalid-payment-parts/);
  assert.throws(() => Sales.validatePayment({
    total: 100, paymentMethod: 'تقسيم', paymentParts: [], cashReceived: 100
  }), /invalid-payment/);
  assert.throws(() => Sales.validatePayment({
    total: 100, paymentMethod: 'تقسيم', cashReceived: 100
  }), /invalid-payment/);
});

test('ت-7: السليم يمر كما كان — أحادية وتقسيم ونصي رقمي', () => {
  assert.equal(Sales.validatePayment(
    { total: 100, paymentMethod: 'نقدي', received: 100 }), true);
  assert.equal(Sales.validatePayment(
    { total: '100', paymentMethod: 'بطاقة' }), true);
  assert.equal(Sales.validatePayment({
    total: 100, paymentMethod: 'بطاقة',
    paymentParts: [{ method: 'بطاقة', amount: 100 }]
  }), true);
  const sale = Sales.calculateSale({
    lines: [{ price: 50, qty: 2 }], paymentMethod: 'نقدي', received: 100
  });
  assert.equal(Sales.validatePayment(sale), true);
});
