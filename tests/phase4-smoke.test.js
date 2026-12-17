/* اختبارات المرحلة الرابعة (مراجعة المنصة): أرقام الاستيراد، بناء CSV،
   منع تكرار الصنف، وملخص نقد الوردية — كلها دوال نقية في shared-utils. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync('src/shared-utils.js', 'utf8'), context);
const { MatgarUtils } = context.window;

test('importNumber: فواصل الآلاف لا تتحول إلى كسور', () => {
  assert.equal(MatgarUtils.importNumber('1,000'), 1000);
  assert.equal(MatgarUtils.importNumber('1,000,000'), 1000000);
  assert.equal(MatgarUtils.importNumber('1,000.50'), 1000.5);
  assert.equal(MatgarUtils.importNumber('12,5'), 12.5);
  assert.equal(MatgarUtils.importNumber('١٬٠٠٠'), 1000);
  assert.equal(MatgarUtils.importNumber('١٢٫٥'), 12.5);
  assert.equal(MatgarUtils.importNumber(' 45 '), 45);
  assert.equal(MatgarUtils.importNumber('abc', 0), 0);
});

test('toCsvRows: تهريب علامات التنصيص والفاصل', () => {
  const csv = MatgarUtils.toCsvRows([['الاسم', 'السعر'], ['أرز "فاخر"', 25]]);
  assert.equal(csv, '"الاسم";"السعر"\r\n"أرز ""فاخر""";"25"\r\n');
});

test('findDuplicateProduct: اسم وباركود ومحذوفات', () => {
  const products = [
    { id: '1', name: 'كابتشينو', barcode: '1001' },
    { id: '2', name: 'شاي', barcode: '1002' }
  ];
  assert.equal(MatgarUtils.findDuplicateProduct(products, { name: 'قهوة', barcode: '1003' }, null), null);
  assert.equal(MatgarUtils.findDuplicateProduct(products, { name: ' كابتشينو ', barcode: '' }, null).field, 'name');
  assert.equal(MatgarUtils.findDuplicateProduct(products, { name: 'قهوة', barcode: '1002' }, null).field, 'barcode');
  // تعديل الصنف نفسه ليس تكرارًا.
  assert.equal(MatgarUtils.findDuplicateProduct(products, { name: 'كابتشينو', barcode: '1001' }, '1'), null);
  // صنف في سلة المحذوفات يُبلَّغ عنه كمحذوف لا كمكرر نشط.
  const dup = MatgarUtils.findDuplicateProduct(products, { name: 'برجر', barcode: '2001' }, null, [{ id: '9', name: 'برجر', barcode: '2001' }]);
  assert.equal(dup.field, 'name:trash');
});

test('shiftCashSummary: النقد المتوقع يخصم مصروفات الوردية', () => {
  const shift = { id: 'sh1', openingCash: 500, openedAt: 1000, closedAt: 2000 };
  const sales = [
    { shiftId: 'sh1', paymentMethod: 'نقدي', total: 300, returned: false },
    { shiftId: 'sh1', paymentMethod: 'بطاقة', total: 400, returned: false },
    { shiftId: 'sh1', paymentMethod: 'نقدي', total: 100, returned: true },
    { shiftId: 'sh2', paymentMethod: 'نقدي', total: 999, returned: false }
  ];
  const expenses = [
    { date: 1500, amount: 120, deleted: false },
    { date: 500, amount: 50, deleted: false },
    { date: 1500, amount: 70, deleted: true },
    { date: 2500, amount: 60, deleted: false }
  ];
  const summary = MatgarUtils.shiftCashSummary(shift, sales, expenses);
  assert.equal(summary.cashSales, 300);
  assert.equal(summary.shiftExpenses, 120);
  assert.equal(summary.expectedCash, 680);
});
