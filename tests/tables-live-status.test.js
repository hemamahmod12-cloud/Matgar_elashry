/* حالة الطاولة الحية بألوان واضحة + فتح طلبها بلمسة (2026-12-21):
   فاضية (أخضر) / مشغولة (برتقالي) / بتنتظر الحساب (أحمر فاتح)
   من بيانات الطلبات الفعلية فقط — فاتورة صالة في المطبخ = مشغولة،
   فاتورة معلّقة غير مدفوعة = بتنتظر الحساب، والمسلَّمة مدفوعة
   فطاولتها متاحة. بلا حالة «محجوزة»: لا بيانات حجوزات في المنصة
   أصلًا، فلا حالة مخترعة. مختبر على بيانات قديمة ناقصة/نصية. */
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
const app = read('src/app.js');
const cashier = read('src/cashier.js');
const css = read('style.css');
const now = Date.now();

const dineIn = (ref, extra = {}) => ({
  invoiceNo: 1001, date: now, returned: false, kitchenStatus: 'new',
  items: [{ productId: 'p1', name: 'شاي', price: 15, qty: 2 }],
  restaurantOrder: { orderType: 'dine_in', reference: ref }, ...extra
});
const parked = (ref, extra = {}) => ({
  id: 'pk1', date: now, deleted: false, name: 'طاولة 5',
  items: [{ productId: 'p1', name: 'شاي', price: 15, qty: 1 }],
  restaurantOrder: { orderType: 'dine_in', reference: ref }, ...extra
});

test('الحالات الثلاث من بيانات فعلية، مع عدد الأصناف والإجمالي', () => {
  assert.deepEqual(Object.keys(U.TABLE_STATUS), ['free', 'busy', 'awaiting_payment']);
  assert.equal(U.TABLE_STATUS.free.label, 'متاحة');
  assert.equal(U.TABLE_STATUS.busy.label, 'مشغولة');
  assert.equal(U.TABLE_STATUS.awaiting_payment.label, 'بتنتظر الحساب');
  const options = U.tablePickerOptions(
    [dineIn('طاولة 1', { id: 's1', invoiceNo: 101, kitchenStatus: 'preparing' })],
    [parked('طاولة 2', { id: 'pk2' })]
  );
  const byName = Object.fromEntries(options.map(t => [t.name, t]));
  assert.equal(byName['طاولة 1'].status, 'busy');
  assert.equal(byName['طاولة 1'].busy, true);
  assert.equal(byName['طاولة 1'].invoiceNo, 101);
  assert.equal(byName['طاولة 1'].kitchenStatus, 'preparing');
  assert.equal(byName['طاولة 1'].itemCount, 2);
  assert.equal(byName['طاولة 1'].total, 30);
  assert.equal(byName['طاولة 1'].saleId, 's1');
  assert.equal(byName['طاولة 2'].status, 'awaiting_payment');
  assert.equal(byName['طاولة 2'].busy, false);
  assert.equal(byName['طاولة 2'].itemCount, 1);
  assert.equal(byName['طاولة 2'].total, 15);
  assert.equal(byName['طاولة 2'].parkedId, 'pk2');
  assert.ok(options.every(t => t.status !== 'reserved'), 'لا حالة محجوزة مخترعة');
});

test('الأولوية: مشغولة تغلب بتنتظر الحساب على نفس الطاولة، والمسلَّمة تُحررها', () => {
  const options = U.tablePickerOptions(
    [dineIn('طاولة 3', { invoiceNo: 102, kitchenStatus: 'ready' }),
     dineIn('طاولة 3', { invoiceNo: 103, date: now + 1000, kitchenStatus: 'served' })],
    [parked('طاولة 3', { id: 'pk3' })]
  );
  const t = options.find(o => o.name === 'طاولة 3');
  assert.equal(t.status, 'busy', 'طلب المطبخ الجاري هو الحاكم');
  assert.equal(t.invoiceNo, 102);
  const freed = U.tablePickerOptions(
    [dineIn('طاولة 4', { invoiceNo: 104, kitchenStatus: 'served' })], []);
  assert.equal(freed.find(o => o.name === 'طاولة 4').status, 'free');
});

test('بيانات قديمة ناقصة/نصية: لا تعطيل، والفاسد يُستبعد', () => {
  const options = U.tablePickerOptions(
    [null, undefined, 'x',
     dineIn('طاولة 5', { kitchenStatus: undefined, items: undefined }),
     dineIn('طاولة 6', { items: [{ productId: 'p1', price: '20', qty: '3', discount: '5' }] }),
     dineIn('', { invoiceNo: 105 }),
     dineIn('طاولة 7', { returned: 'true' }),
     { invoiceNo: 106, returned: false, kitchenStatus: 'new', restaurantOrder: { orderType: 'takeaway', reference: 'طاولة 8' } },
     { invoiceNo: 107, returned: false, kitchenStatus: 'new' }],
    [null, parked('طاولة 9', { deleted: true, id: 'pk9' }),
     parked('طاولة 10', { id: 'pk10', restaurantOrder: { orderType: 'delivery', reference: 'طاولة 10' } }),
     parked('', { id: 'pk11' }),
     { id: 'pk12', deleted: false }]);
  const byName = Object.fromEntries(options.map(t => [t.name, t]));
  assert.equal(byName['طاولة 5'].status, 'busy', 'بلا حالة مطبخ تُعامل كطلب مفتوح كما كان');
  assert.equal(byName['طاولة 5'].itemCount, 0);
  assert.equal(byName['طاولة 5'].total, 0);
  assert.equal(byName['طاولة 6'].itemCount, 3);
  assert.equal(byName['طاولة 6'].total, 55, 'أرقام نصية + خصم');
  assert.equal(byName['طاولة 7'], undefined, 'مرجع فارغ/مسترجع لا يحجز طاولة');
  assert.equal(byName['طاولة 8'], undefined, 'السفري ليس طاولة');
  assert.equal(byName['طاولة 9'], undefined, 'المعلّقة المحذوفة مستبعدة');
  assert.equal(byName['طاولة 10'], undefined, 'معلّقة التوصيل ليست طاولة');
  const empty = U.tablePickerOptions(null, null);
  assert.equal(empty.length, 3);
  assert.ok(empty.every(t => t.status === 'free'), 'مدخلات فارغة = 12 طاولة متاحة');
  const parkedOnly = U.tablePickerOptions([], [parked('طاولة VIP', { id: 'pk13' })]);
  assert.equal(parkedOnly.length, 1);
  assert.equal(parkedOnly[0].name, 'طاولة VIP');
  assert.equal(parkedOnly[0].status, 'awaiting_payment', 'طاولة من معلّقة فقط تظهر في القائمة');
});

test('الواجهة: شاشة الطاولات تمرر المبيعات والمعلّقات، والبطاقة تحمل الحالة وبيانات الفتح', () => {
  assert.match(app, /MatgarUtils\.tablePickerOptions\(operationalSalesList\(\), state\.parked \|\| \[\], state\.settings/);
  assert.match(app, /TABLE_STATUS\[table\.status\]/);
  assert.match(app, /data-table-name=/);
  assert.match(app, /data-table-status=/);
  // دفعة ب (10): data-table-sale حُذفت — كانت فاتورة واحدة
  // (الأقدم) فتخفي الأحدث؛ كل طلب في نافذة الاختيار له زر
  // بسمته الخاصة بدلًا منها.
  assert.match(app, /data-table-choose-sale=/);
  assert.match(app, /data-table-parked=/);
  assert.match(app, /pill-warn/);
  assert.match(app, /pill-bad/);
  assert.match(app, /pill-ok/);
  assert.match(app, /فاتورة معلّقة · /);
  assert.match(app, /function handleTableCard\(card\)/);
  assert.match(app, /function openTableOrderDetail\(sale\)/);
  assert.match(app, /resumeParkedInvoice\(parkedId\)/);
  assert.match(app, /restoreRestaurantOrder\(\{ orderType: 'dine_in', reference: name \}\)/);
  assert.match(app, /selectView\('cashier'\)/);
  assert.match(app, /printKitchenTicket\(sale\)/);
  assert.match(app, /import \{[^}]*resumeParkedInvoice[^}]*\} from '\.\/cashier\.js'/);
  assert.match(cashier, /async function resumeParkedInvoice\(id\)/);
  assert.match(cashier, /resumeParkedInvoice,/);
  assert.match(cashier, /بتنتظر الحساب \(فاتورة معلّقة\)/);
  assert.match(css, /\.admin-product-card\.table-card\{cursor:pointer\}/);
  assert.match(css, /\.admin-product-card\.table-card\.is-busy\{border-color:var\(--warn\)\}/);
  assert.match(css, /\.admin-product-card\.table-card\.is-awaiting\{border-color:var\(--bad\)\}/);
});
