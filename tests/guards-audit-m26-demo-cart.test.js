/* م-26: دخول التجريبي لا يمسح سلة المدير الحقيقية. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/shared-utils.js'), ctx);
const U = ctx.window.MatgarUtils;

test('م-26: لقطة سلة/طلب عميقة لا تتأثر بتعديل التجريبي', () => {
  const cart = [{ productId: 7, name: 'شاي', qty: 2, modifiers: [{ name: 'سكر' }] }];
  const order = { orderType: 'delivery', reference: 'طاولة 4', note: 'بدون بصل',
    customerName: 'عميل', customerPhone: '0100', deliveryFee: 15 };
  const snap = U.cloneCartSnapshot(cart, order);
  cart[0].qty = 99; cart[0].modifiers[0].name = 'اتغير'; order.note = 'اتغير';
  assert.equal(snap.cart[0].qty, 2);
  assert.equal(snap.cart[0].modifiers[0].name, 'سكر');
  assert.equal(snap.order.note, 'بدون بصل');
  assert.equal(snap.order.customerPhone, '0100');
  // قديم/ناقص: لا كسر
  assert.deepEqual(JSON.parse(JSON.stringify(U.cloneCartSnapshot(null, null))),
    { cart: [], order: {} });
  assert.deepEqual(JSON.parse(JSON.stringify(U.cloneCartSnapshot('فاسد', 5))),
    { cart: [], order: {} });
});

test('م-26: الدخول يحفظ والخروج يستعيد السلة والطلب', () => {
  const app = read('src/app.js');
  const enter = app.slice(app.indexOf('async function enterDemoStore'),
    app.indexOf('function exitDemoStore'));
  const exit = app.slice(app.indexOf('function exitDemoStore'),
    app.indexOf('function showLoginScreen'));
  assert.match(enter, /cartSnapshot: MatgarUtils\.cloneCartSnapshot\(cart, getRestaurantOrderSnapshot\(\)\)/);
  assert.match(exit, /setCart\(snapshot\.cartSnapshot\.cart\)/);
  assert.match(exit, /restoreRestaurantOrder\(snapshot\.cartSnapshot\.order\)/);
  const cashier = read('src/cashier.js');
  assert.match(cashier, /export function getRestaurantOrderSnapshot/);
});
