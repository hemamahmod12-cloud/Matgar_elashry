/* الكاشير — بيع بلمسة واحدة + الأكثر مبيعًا أولًا، والفواتير المعلّقة
   (2026-12-21، بأمر صاحب المنصة):
   - ترتيب أصناف الكاشير من فواتير المحل الفعلية: المباع أكثر أولًا،
     وبلا مبيعات يبقى ترتيب المنيو العادي. الضغطة الواحدة على البلاطة
     تضيف للسلة فورًا (معالج data-add موجود أصلًا).
   - الفواتير المعلّقة كانت مبنية أصلًا (تعليق/استرجاع/حذف بتأكيد/
     عدّاد/حفظ أوفلاين عبر Firestore persistence) — هنا تثبيت وجودها
     كاملة كما يطلب التقرير المعتمد، بلا إعادة بناء مكررة. */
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
const { MatgarUtils } = context.window;
const arr = a => [...a];

const menu = [
  { id: 'p1', name: 'برجر لحم', category: 'وجبات', sellPrice: 120 },
  { id: 'p2', name: 'بطاطس', category: 'وجبات', sellPrice: 40 },
  { id: 'p3', name: 'شاورما', category: 'وجبات', sellPrice: 90 },
  { id: 'p4', name: 'شاي', category: 'مشروبات ساخنة', sellPrice: 15 }
];

test('المباع أكثر يظهر أولًا، وبلا مبيعات يبقى الترتيب الأصلي', () => {
  const sales = [
    { items: [{ productId: 'p2', name: 'بطاطس', qty: 3 }, { productId: 'p1', name: 'برجر لحم', qty: 1 }] },
    { items: [{ productId: 'p2', name: 'بطاطس', qty: 2 }] }
  ];
  const { sorted, topIds } = MatgarUtils.rankProductsBySales(menu, sales, 5);
  assert.deepEqual(arr(sorted.map(p => p.id)), ['p2', 'p1', 'p3', 'p4']);
  assert.deepEqual(arr(topIds), ['p2', 'p1']);
  // بلا مبيعات: الترتيب الأصلي كما هو، ولا شارة لأحد.
  const empty = MatgarUtils.rankProductsBySales(menu, [], 5);
  assert.deepEqual(arr(empty.sorted.map(p => p.id)), ['p1', 'p2', 'p3', 'p4']);
  assert.deepEqual(arr(empty.topIds), []);
});

test('بيانات قديمة: مرتجعة ومحذوفة تُستبعد، كميات نصية تُحسب، بلا productId يُطابَق بالاسم', () => {
  const sales = [
    // فاتورة مرتجعة لا تُحسب رغم كميتها الكبيرة.
    { returned: true, items: [{ productId: 'p4', name: 'شاي', qty: 99 }] },
    { deleted: true, items: [{ productId: 'p4', name: 'شاي', qty: 99 }] },
    // فاتورة بلا أصناف، وسطر بلا معرّف وبلا اسم، وكمية صفر/سالب.
    { items: null },
    { items: [{ qty: 5 }, { productId: 'p3', name: 'شاورما', qty: 0 }, { productId: 'p3', name: 'شاورما', qty: -2 }] },
    // كمية نصية تُحسب، وصنف قديم بلا productId يُطابَق باسمه.
    { items: [{ productId: 'p1', name: 'برجر لحم', qty: '2' }, { name: 'شاورما', qty: '3' }] },
    { items: [{ productId: 'p2', name: 'بطاطس', qty: 1 }] }
  ];
  const { sorted, topIds } = MatgarUtils.rankProductsBySales(menu, sales, 5);
  assert.deepEqual(arr(sorted.map(p => p.id)), ['p3', 'p1', 'p2', 'p4']);
  assert.deepEqual(arr(topIds), ['p3', 'p1', 'p2']);
});

test('التعادل يحفظ الترتيب الأصلي، وtopIds يقتصر على أول N بمبيعات فعلية', () => {
  const sales = [{ items: [
    { productId: 'p1', name: 'برجر لحم', qty: 2 },
    { productId: 'p2', name: 'بطاطس', qty: 2 },
    { productId: 'p3', name: 'شاورما', qty: 2 },
    { productId: 'p4', name: 'شاي', qty: 2 }
  ] }];
  const { sorted, topIds } = MatgarUtils.rankProductsBySales(menu, sales, 2);
  assert.deepEqual(arr(sorted.map(p => p.id)), ['p1', 'p2', 'p3', 'p4']);
  assert.deepEqual(arr(topIds), ['p1', 'p2']);
  // مدخلات غير مصفوفات لا ترمي.
  assert.deepEqual(arr(MatgarUtils.rankProductsBySales(null, null, 5).sorted), []);
  assert.deepEqual(arr(MatgarUtils.rankProductsBySales(menu, 'not-array', 5).sorted.map(p => p.id)), ['p1', 'p2', 'p3', 'p4']);
});

test('ربط الكاشير: renderPosList يرتب بفواتير المحل، والبلاطة تحمل شارة الأكثر مبيعًا', () => {
  const cashier = read('src/cashier.js');
  assert.match(cashier, /rankProductsBySales\(list, state\.sales, 5\)/);
  assert.match(cashier, /bestSellerTopIds = new Set\(ranked\.topIds\)/);
  assert.match(cashier, /bestSellerTopIds\.has\(String\(p\.id\)\)/);
  assert.match(cashier, /الأكثر مبيعًا/);
  // الضغطة الواحدة على البلاطة تضيف للسلة فورًا (موجود أصلًا).
  assert.match(cashier, /closest\('\[data-add\]'\)/);
  assert.match(cashier, /addToCart\(p\)/);
});

test('الفواتير المعلّقة كاملة كما يطلب التقرير: تعليق واسترجاع وحذف بتأكيد وعدّاد', () => {
  const cashier = read('src/cashier.js');
  // تعليق: زر + سلة + نوع الطلب/مرجع/عميل عبر readRestaurantOrder + قفل ضد الضغط المزدوج.
  assert.match(cashier, /document\.getElementById\('holdBtn'\)\.addEventListener\('click'/);
  assert.match(cashier, /restaurantOrder: readRestaurantOrder\(\)/);
  assert.match(cashier, /if\(holdBtn\.disabled\) return;/);
  // استرجاع بلمسة: يرجّع السلة وبيانات الطلب، ويفحص المخزون قبل الدفع.
  assert.match(cashier, /data-resume=/);
  assert.match(cashier, /restoreRestaurantOrder\(MatgarUtils\.parkedOrderMeta\(order\)\)/);
  assert.match(cashier, /availableServingsFor\(p\) < group\.qty/);
  // حذف بتأكيد صريح، والعدّاد ظاهر في عنوان القسم.
  assert.match(cashier, /confirmInApp\('حذف فاتورة معلّقة'/);
  assert.match(cashier, /فواتير معلّقة \(\$\{parkedList\.length\}\)/);
  // الحفظ عبر save('parked') — نفس مسار الحفظ الذي يعمل أوفلاين عبر
  // Firestore persistence (مفعّلة في app.js) فيُحفظ محليًا ويُزامَن لاحقًا.
  assert.match(cashier, /await save\('parked'\)/);
  assert.match(read('src/app.js'), /db\.enablePersistence\(\{ synchronizeTabs: true \}\)/);
});
