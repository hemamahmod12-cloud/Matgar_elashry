/* ت-6: تقريب نصف القرش عشريًا بأمان (1.005→1.01 لا 1.00)،
   وأرقام عربية مشرقية/فارسية تُقرأ عند الإدخال لا صفرًا صامتًا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/shared-utils.js'), ctx);
vm.runInContext(read('src/sale-calculator.js'), ctx);
const U = ctx.window.MatgarUtils;
const Sales = ctx.window.MatgarSales;

test('ت-6: نصف القرش يُقرَّب لأعلى عشريًا لا بفاصلة عائمة', () => {
  assert.equal(U.roundMoney(1.005), 1.01);
  assert.equal(U.roundMoney(2.675), 2.68);
  assert.equal(U.roundMoney(0.125), 0.13);
  assert.equal(U.roundMoney(1.004), 1);
  assert.equal(U.roundMoney(-1.005), -1.01);
  assert.equal(U.roundMoney('1.005'), 1.01);
  assert.equal(U.roundMoney('فاسد'), 0);
  assert.equal(U.roundMoney(100), 100);
});

test('ت-6: حاسبة البيع بنفس التقريب في الإجمالي والأجزاء', () => {
  const sale = Sales.calculateSale({
    lines: [{ price: 1.005, qty: 1 }], paymentMethod: 'نقدي', received: 2
  });
  assert.equal(sale.total, 1.01);
  const split = Sales.calculateSale({
    lines: [{ price: 100, qty: 1 }], paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60.005 }, { method: 'بطاقة', amount: 39.995 }],
    cashReceived: 100
  });
  assert.equal(split.paymentParts[0].amount, 60.01);
  assert.equal(split.paymentParts[1].amount, 40);
});

test('ت-6: خصم «١٠» عربي يُقرأ 10 لا صفرًا (الإجمالي 90 لا 100)', () => {
  const sale = Sales.calculateSale({
    lines: [{ price: 100, qty: 1 }], discount: '١٠',
    paymentMethod: 'نقدي', received: '١٠٠'
  });
  assert.equal(sale.discount, 10);
  assert.equal(sale.total, 90);
  assert.equal(Sales.validatePayment(sale), true);
  const persian = Sales.calculateSale({
    lines: [{ price: '۵۰', qty: '۲' }], paymentMethod: 'بطاقة'
  });
  assert.equal(persian.total, 100);
  const decimal = Sales.calculateSale({
    lines: [{ price: 100, qty: 1 }], discount: '١٠٫٥',
    paymentMethod: 'نقدي', received: 100
  });
  assert.equal(decimal.discount, 10.5);
});

test('ت-6: importNumber يقرأ الفارسية أيضًا، والكاشير يستخدمه في حقول الدفع', () => {
  assert.equal(U.importNumber('۱۲۳'), 123);
  assert.equal(U.importNumber('١٢٫٥'), 12.5);
  const cashier = read('src/cashier.js');
  assert.match(cashier, /importNumber\(document\.getElementById\(id\)\?\.value\)/);
  assert.match(cashier, /importNumber\(document\.getElementById\('cashReceived'\)\?\.value\)/);
});
