/* م-10: أجزاء دفع فاسدة لا تُقرأ كلها نقديًا — تُعلَّم الفاتورة
   فاسدة ولا يدخل مبلغها الدرج ولا تقارير طرق الدفع. الفاتورة
   القديمة الأحادية السليمة تعمل كما كانت. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
vm.runInContext(read('src/thermal-print.js'), context);
const U = context.window.MatgarUtils;
const Thermal = context.window.MatgarPrint;

const base = { id: 's1', invoiceNo: 1, date: new Date(2026, 11, 17, 12).getTime(),
  total: 100, shiftId: 'sh1', returned: false,
  items: [{ productId: 'a', name: 'قهوة', qty: 1, price: 100 }] };

test('م-10: تقسيم 60+30 على إجمالي 100 فاسد لا نقدي 100', () => {
  const sale = { ...base, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 30 }] };
  assert.equal(U.paymentPartsCorrupt(sale), true);
  assert.deepEqual(plain(U.paymentPartsOf(sale)), []);
  assert.equal(U.paymentCashAmount(sale), 0);
  assert.equal(U.paymentAmountOf(sale, 'بطاقة'), 0);
  assert.match(U.paymentLabel(sale), /فاسد/);
});

test('م-10: طريقة مجهولة/مكررة/مبلغ نصي فاسد/أجزاء غير مصفوفة مع تقسيم = فاسد', () => {
  const cases = [
    { paymentMethod: 'تقسيم', paymentParts: [{ method: 'شيك', amount: 100 }] },
    { paymentMethod: 'تقسيم', paymentParts: [{ method: 'نقدي', amount: 50 }, { method: 'نقدي', amount: 50 }] },
    { paymentMethod: 'تقسيم', paymentParts: [{ method: 'نقدي', amount: 'ستين' }, { method: 'بطاقة', amount: 40 }] },
    { paymentMethod: 'تقسيم', paymentParts: 'نقدي60' },
    { paymentMethod: 'تقسيم' },
    { paymentMethod: 'نقدي', paymentParts: [{ method: 'بطاقة', amount: 10 }] }
  ];
  for (const extra of cases) {
    const sale = { ...base, ...extra };
    assert.equal(U.paymentPartsCorrupt(sale), true, JSON.stringify(extra));
    assert.equal(U.paymentCashAmount(sale), 0, JSON.stringify(extra));
  }
});

test('م-10: السليم لا يتغير — تقسيم صحيح وقديمة أحادية وبلا أجزاء', () => {
  const split = { ...base, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }] };
  assert.equal(U.paymentPartsCorrupt(split), false);
  assert.equal(U.paymentCashAmount(split), 60);
  const legacy = { ...base, total: 50, paymentMethod: 'بطاقة' };
  assert.equal(U.paymentPartsCorrupt(legacy), false);
  assert.deepEqual(plain(U.paymentPartsOf(legacy)), [{ method: 'بطاقة', amount: 50 }]);
  const noMethod = { ...base, total: 50 };
  delete noMethod.paymentMethod;
  assert.equal(U.paymentPartsCorrupt(noMethod), false);
  assert.equal(U.paymentCashAmount(noMethod), 50);
});

test('م-10: درج الوردية وتقرير الطرق لا يبتلعان الفاسدة نقديًا', () => {
  const corrupt = { ...base, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 30 }] };
  const shift = { id: 'sh1', openingCash: 200, openedAt: new Date(2026, 11, 17, 8).getTime() };
  const summary = U.shiftCashSummary(shift, [corrupt], [], Date.now());
  assert.equal(summary.cashSales, 0);
  assert.equal(summary.expectedCash, 200);
  const report = U.storePeriodReport({
    sales: [corrupt], expenses: [], shifts: [], products: [],
    startMs: new Date(2026, 11, 17).getTime(), endMs: new Date(2026, 11, 18).getTime()
  });
  assert.deepEqual(plain(report.payments), []);
});

test('م-10: الإيصال الحراري يعلّم الفاسدة ولا يطبعها نقديًا', () => {
  const corrupt = { ...base, paymentMethod: 'تقسيم', received: 100,
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 30 }] };
  const html = Thermal.receiptDocument(corrupt, {});
  assert.match(html, /فاسد/);
  assert.doesNotMatch(html, /طريقة الدفع<\/span><span class="num">نقدي</);
});
