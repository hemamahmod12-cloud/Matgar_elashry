/* م-21: أرقام نصية قديمة لا تسمّم مجاميع التوصيل/الخصم/التصدير
   بـ NaN — (Number(x)||0) في كل مسارات المال والتقارير. */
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
const U = ctx.window.MatgarUtils;

test('م-21: مجموع حقل مالي مع نصي/فاسد/غائب لا NaN', () => {
  const sales = [
    { deliveryFee: 20, loyaltyDiscount: 5 },
    { deliveryFee: '15.50', loyaltyDiscount: 'خصم' },
    { deliveryFee: 'رسوم', loyaltyDiscount: null },
    {},
    null
  ];
  assert.equal(U.sumMoneyField(sales, 'deliveryFee'), 35.5);
  assert.equal(U.sumMoneyField(sales, 'loyaltyDiscount'), 5);
  assert.ok(Number.isFinite(U.sumMoneyField(sales, 'deliveryFee')));
  assert.equal(U.sumMoneyField(null, 'deliveryFee'), 0);
  assert.equal(U.sumMoneyField([{ total: '100' }, { total: 'فاسد' }], 'total'), 100);
});

test('م-21: مسارات تقرير/تصدير/وردية في app بلا Number(x||0) المسمّم', () => {
  const app = read('src/app.js');
  for (const bad of [
    'Number(s.deliveryFee||0)', 'Number(s.loyaltyDiscount||0)',
    'Number(s.total||0)', 'Number(i.qty||0)',
    'Number(e.amount || 0)', 'Number(c.totalSpent || 0)'
  ]) assert.ok(!app.includes(bad), bad);
  assert.match(app, /sumMoneyField\(activeSales, 'deliveryFee'\)/);
  assert.match(app, /sumMoneyField\(activeSales, 'loyaltyDiscount'\)/);
});
