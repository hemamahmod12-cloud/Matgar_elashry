/* م-24: لوحة التوصيل لا تخلّد طلبات قديمة — تُغلق عند
   kitchenStatus=served أو بعد حد زمني، والأحدث أولًا. */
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
const now = new Date(2026, 11, 17, 12).getTime();
const hoursAgo = h => now - h * 3600 * 1000;
const delivery = extra => ({
  restaurantOrder: { orderType: 'delivery' }, returned: false, ...extra
});

test('م-24: served وdelivered ومرتجع وقديم بلا حالة خارج اللوحة', () => {
  const sales = [
    delivery({ id: 'fresh', date: hoursAgo(1), deliveryStatus: 'new' }),
    delivery({ id: 'served', date: hoursAgo(1), deliveryStatus: 'new', kitchenStatus: 'served' }),
    delivery({ id: 'delivered', date: hoursAgo(1), deliveryStatus: 'delivered' }),
    delivery({ id: 'returned', date: hoursAgo(1), deliveryStatus: 'new', returned: true }),
    delivery({ id: 'ancient', date: hoursAgo(72) }),
    delivery({ id: 'ancient-onway', date: hoursAgo(72), deliveryStatus: 'on_way' }),
    delivery({ id: 'no-date' }),
    { id: 'dine', date: hoursAgo(1), restaurantOrder: { orderType: 'dine_in' } }
  ];
  assert.deepEqual([...U.openDeliveryOrders(sales, now).map(s => s.id)], ['fresh']);
});

test('م-24: الأحدث أولًا وحد العرض بعد الترتيب لا قبله', () => {
  const sales = Array.from({ length: 70 }, (_, i) =>
    delivery({ id: 's' + i, date: hoursAgo(70 - i), deliveryStatus: 'new' }));
  // كلها داخل 48 ساعة؟ لا: الأقدم 70 ساعة يُغلق بالحد الزمني.
  const open = U.openDeliveryOrders(sales, now);
  assert.equal(open[0].id, 's69');
  assert.ok(open.every((s, i) => i === 0 || open[i - 1].date >= s.date));
  assert.ok(open.length <= 48);
  const many = Array.from({ length: 70 }, (_, i) =>
    delivery({ id: 'm' + i, date: now - i * 60000, deliveryStatus: 'new' }));
  const capped = U.openDeliveryOrders(many, now, 60);
  assert.equal(capped.length, 60);
  assert.equal(capped[0].id, 'm0');
  assert.equal(capped[59].id, 'm59');
});

test('م-24: تاريخ نصي رقمي يُقرأ، وفاسد بلا حالة يُغلق', () => {
  const sales = [
    delivery({ id: 'text-date', date: String(hoursAgo(2)), deliveryStatus: 'new' }),
    delivery({ id: 'bad-date', date: 'أمس', deliveryStatus: 'new' })
  ];
  assert.deepEqual([...U.openDeliveryOrders(sales, now).map(s => s.id)], ['text-date']);
  assert.equal(U.openDeliveryOrders(null, now).length, 0);
});

test('م-24: الواجهة تستخدم الدالة وتعرض الأحدث', () => {
  const app = read('src/app.js');
  // د-تحسين: السقف 60 يُطبَّق بعد البحث لا قبله — سقف داخل الدالة
  // كان يخفي الطلب المطلوب عن البحث نفسه.
  assert.match(app, /openDeliveryOrders\(operationalSalesList\(\), Date\.now\(\)\)/);
  assert.match(app, /slice\(0, 60\)/);
  assert.match(app, /يُعرض أحدث/);
});
