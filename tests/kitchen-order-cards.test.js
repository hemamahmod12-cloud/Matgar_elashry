/* بطاقات المطبخ: بطاقة واحدة لكل طلب (2026-12-23، بأمر صاحب المنصة):
   العيب المجمّد: شاشة المطبخ كانت تعرض بطاقة لكل صنف، وضغطة أي
   بطاقة تقدّم الطلب كاملًا — فالطابخ يرى الطلب 3 مرات ولا يعرف أن
   الزر يقدّم الكل. الإصلاح: تجميع نقي بطاقة/طلب في
   MatgarUtils.kitchenOrderGroups، والبطاقة تعرض كل أصناف الطلب
   مع محطة كل صنف، والزر يقدّم ذلك الطلب فقط. يبقى: شارة المتأخر،
   شارة العمر، وتسليم القديم الجماعي (أقدم من 12 ساعة، مدير فقط). */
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
const { MatgarUtils } = context.window;
const app = read('src/app.js');

/* ---------- التجميع النقي: بطاقة لكل طلب ---------- */

test('تجميع المطبخ: طلب واحد بثلاثة أصناف = مجموعة واحدة بثلاثة أصناف', () => {
  const sale = {
    id: 's1', invoiceNo: 100, kitchenStatus: 'new',
    items: [
      { productId: 'p1', name: 'شاي', qty: 2 },
      { productId: 'p2', name: 'قهوة', qty: 1 },
      { productId: 'p3', name: 'تشيز كيك', qty: 1 }
    ]
  };
  const groups = MatgarUtils.kitchenOrderGroups([sale], () => ({ kitchenStation: 'main' }));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].sale, sale);
  assert.equal(groups[0].items.length, 3);
  assert.equal(groups[0].items[0].item.name, 'شاي');
});

test('تجميع المطبخ: محطة كل صنف من منتجه، والغائب = المطبخ', () => {
  const sale = {
    id: 's1', invoiceNo: 101, kitchenStatus: 'preparing',
    items: [
      { productId: 'p-grill', name: 'برجر', qty: 1 },
      { productId: 'p-missing', name: 'صنف محذوف', qty: 1 },
      { name: 'بلا معرّف منتج', qty: 1 }
    ]
  };
  const findProduct = id => (id === 'p-grill' ? { kitchenStation: 'grill' } : undefined);
  const groups = MatgarUtils.kitchenOrderGroups([sale], findProduct);
  assert.deepEqual(plain(groups[0].items.map(entry => entry.station)), ['grill', 'main', 'main']);
});

test('تجميع المطبخ: بيانات قديمة — بلا أصناف، أصناف ليست مصفوفة، بلا معرّف طلب', () => {
  const groups = MatgarUtils.kitchenOrderGroups([
    null,
    undefined,
    { id: 's1', invoiceNo: 102, items: null },
    { id: 's2', invoiceNo: 103, items: 'ليست مصفوفة' },
    { invoiceNo: 104, items: [{ name: 'شاي', qty: 1 }] }, // بلا id: لا زر يقدّمه
    { id: '', invoiceNo: 105, items: [{ name: 'قهوة', qty: 1 }] }
  ], () => ({ kitchenStation: 'bar' }));
  assert.equal(groups.length, 2);
  assert.deepEqual(plain(groups.map(g => g.sale.id)), ['s1', 's2']);
  assert.deepEqual(plain(groups.map(g => g.items)), [[], []]);
});

test('تجميع المطبخ: تكرار نفس الطلب مرتين يندمج في بطاقة واحدة', () => {
  const first = { id: 's1', invoiceNo: 106, items: [{ name: 'شاي', qty: 1 }] };
  const second = { id: 's1', invoiceNo: 106, items: [{ name: 'قهوة', qty: 2 }] };
  const groups = MatgarUtils.kitchenOrderGroups([first, second], () => ({}));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items.length, 2);
});

test('تجميع المطبخ: محلل منتجات يرمي خطأ لا يكسر التجميع', () => {
  const groups = MatgarUtils.kitchenOrderGroups([
    { id: 's1', invoiceNo: 107, items: [{ productId: 'p1', name: 'شاي', qty: 1 }] }
  ], () => { throw new Error('boom'); });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].items[0].station, 'main');
});

test('تجميع المطبخ: مدخل ليس مصفوفة = بلا مجموعات', () => {
  for (const bad of [null, undefined, {}, 'نص']) {
    assert.deepEqual(plain(MatgarUtils.kitchenOrderGroups(bad)), []);
  }
});

/* ---------- الشاشة: بطاقة/طلب، والزر يقدّم طلبه فقط ---------- */

test('renderKitchen ترسم بطاقة لكل طلب من المجموعات، لا بطاقة لكل صنف', () => {
  assert.match(app, /MatgarUtils\.kitchenOrderGroups\s*\(/);
  assert.doesNotMatch(app, /\(groups\[station\] \|\|= \[\]\)\.push\(\{sale:s,item\}\)/);
  const fnAt = app.indexOf('function renderKitchen()');
  assert.ok(fnAt >= 0, 'renderKitchen غير موجودة');
  const fn = app.slice(fnAt, app.indexOf('const kitchenAdvancing', fnAt));
  // بطاقة واحدة لكل مجموعة: حلقة على المجموعات لا على الأصناف.
  assert.match(fn, /groups\.map\(/);
  // أصناف الطلب تُعرض داخل بطاقته.
  assert.match(fn, /group\.items\.map|items\.map\(\(\{item|sale\.items/);
  // زر التقدم وزر التذكرة على مستوى الطلب (معرّف البيع لا الصنف).
  assert.match(fn, /data-kitchen-next="\$\{esc\(group\.sale\.id\)\}"/);
  assert.match(fn, /data-kitchen-print="\$\{esc\(group\.sale\.id\)\}"/);
});

test('renderKitchen تبقي شارة المتأخر والعمر وتسليم القديم الجماعي', () => {
  const fnAt = app.indexOf('function renderKitchen()');
  const fn = app.slice(fnAt, app.indexOf('const kitchenAdvancing', fnAt));
  assert.match(fn, /متأخر/);
  assert.match(fn, /ageBySaleId|kitchenOrderAge/);
  assert.match(fn, /data-kitchen-bulk-serve/);
  assert.match(fn, /staleKitchenOrders/);
  assert.match(fn, /لا توجد طلبات معلقة في المطبخ الآن/);
});
