/* م-16: خصم سطر لا يتجاوز قيمة السطر بعد إنقاص الكمية —
   changeCartQty يعيد قصّ الخصم على السعر × الكمية الجديدة. */
const assert = require('node:assert/strict');
const test = require('node:test');
const { createCashier } = require('./offline-audit-harness.cjs');

function setup(cart) {
  const { api } = createCashier({
    extract: ['cartLineKey', 'changeCartQty', 'setLineDiscount', 'lineTotal'],
    currentUser: { id: 'admin-1', name: 'مدير', role: 'admin' }
  });
  api.cart = cart;
  return api;
}

test('م-16: إنقاص الكمية يقصّ الخصم لقيمة السطر الجديدة', () => {
  const api = setup([{ productId: 'p1', name: 'قهوة', price: 50, qty: 3, discount: 120 }]);
  api.changeCartQty('p1', -1); // 3→2: القيمة 100 والخصم 120
  assert.equal(api.cart[0].qty, 2);
  assert.equal(api.cart[0].discount, 100);
  assert.equal(api.lineTotal(api.cart[0]), 0);
  api.changeCartQty('p1', -1); // 2→1: القيمة 50
  assert.equal(api.cart[0].discount, 50);
});

test('م-16: خصم داخل القيمة لا يُمسّ، والزيادة لا ترفع الخصم', () => {
  const api = setup([{ productId: 'p1', name: 'قهوة', price: 50, qty: 3, discount: 30 }]);
  api.changeCartQty('p1', -1);
  assert.equal(api.cart[0].discount, 30);
  api.changeCartQty('p1', 2);
  assert.equal(api.cart[0].qty, 4);
  assert.equal(api.cart[0].discount, 30);
});

test('م-16: قيم قديمة نصية/فاسدة لا تنتج خصمًا سالبًا أو NaN', () => {
  const api = setup([
    { productId: 'p1', name: 'قهوة', price: '50', qty: 2, discount: '80' },
    { productId: 'p2', name: 'كيك', price: 40, qty: 2, discount: 'فاسد' }
  ]);
  api.changeCartQty('p1', -1);
  assert.equal(api.cart[0].discount, 50);
  api.changeCartQty('p2', -1);
  assert.equal(api.cart[1].discount, 0);
});
