/* لوحة تنبيه المخزون المنخفض + منع البيع عند النفاد (2026-12-21):
   لوحة كاملة في أول شاشة المخزون (اسم + متبقٍ + حد التنبيه،
   مرتبة بالأقل أولًا)، رسالة «الصنف خلص» عند محاولة بيع صنف
   نافد، وحد تنبيه افتراضي للأصناف الجديدة من الإعدادات (مدير
   فقط، افتراضي 5). منع البيع نفسه موجود أصلًا في addToCart —
   هنا نثبّته ونوضّح رسالته. مختبر على بيانات قديمة ناقصة/نصية. */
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
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');

test('حد التنبيه الافتراضي: 5 افتراضيًا، ويُقبل 0، ويُقيد 0–1000، والفاسد يرجع 5', () => {
  assert.equal(U.defaultMinQtySettings().defaultMinQty, 5);
  assert.equal(U.defaultMinQtySettings({}).defaultMinQty, 5);
  assert.equal(U.defaultMinQtySettings({ defaultMinQty: '12' }).defaultMinQty, 12);
  assert.equal(U.defaultMinQtySettings({ defaultMinQty: 0 }).defaultMinQty, 0);
  assert.equal(U.defaultMinQtySettings({ defaultMinQty: -3 }).defaultMinQty, 0);
  assert.equal(U.defaultMinQtySettings({ defaultMinQty: 2000 }).defaultMinQty, 1000);
  assert.equal(U.defaultMinQtySettings({ defaultMinQty: 'abc' }).defaultMinQty, 5);
  assert.equal(U.defaultMinQtySettings({ defaultMinQty: 7.8 }).defaultMinQty, 7);
});

test('بيانات قديمة: بلا كمية/حد بلا كسر، وبلا حد لا تنبيه إلا عند النفاد الفعلي', () => {
  // صنف بلا كمية وبلا حد: كميته صفر فيُعامل نافدًا (لا كسر ولا NaN).
  const noFields = U.lowStockProducts([{ id: 'a', name: 'صنف قديم' }]);
  assert.equal(noFields.length, 1);
  assert.equal(noFields[0].servings, 0);
  assert.equal(noFields[0].minQty, 0);
  // كمية 3 بلا حد: لا تنبيه (الحد صفر فلا منخفض).
  assert.equal(U.lowStockProducts([{ id: 'b', name: 'صنف', qty: 3 }]).length, 0);
  // كمية نصية فاسدة تُقرأ صفرًا فتُعامل نافدة لا أن تكسر الشاشة.
  const badQty = U.lowStockProducts([{ id: 'c', name: 'صنف', qty: 'abc', minQty: 5 }]);
  assert.equal(badQty.length, 1);
  assert.equal(badQty[0].servings, 0);
  // محذوف لا يدخل التنبيه.
  assert.equal(U.lowStockProducts([{ id: 'd', name: 'صنف', qty: 0, minQty: 5, deleted: true }]).length, 0);
});

test('الترتيب: النافد أولًا ثم الأصغر عجزًا، والوصفة تُقاس بحصص مكوناتها', () => {
  const list = U.lowStockProducts([
    { id: 'ok', name: 'متوفر', qty: 50, minQty: 5 },
    { id: 'low2', name: 'منخفض 2', qty: 2, minQty: 5 },
    { id: 'out', name: 'نافد', qty: 0, minQty: 5 },
    { id: 'low1', name: 'منخفض 1', qty: 1, minQty: 5 }
  ]);
  assert.deepEqual(list.map(p => p.id), ['out', 'low1', 'low2']);
  // صنف بوصفة: حصصه من مكونه (2 كيلو بن ÷ 0.018 = 111 حصة) فلا تنبيه.
  const recipeOk = U.lowStockProducts([
    { id: 'ing', name: 'بن', qty: 2, minQty: 1, unit: 'كجم' },
    { id: 'esp', name: 'إسبريسو', qty: 0, minQty: 5, recipe: [{ productId: 'ing', qty: 0.018 }] }
  ]);
  assert.equal(recipeOk.find(p => p.id === 'esp'), undefined);
  // نفس الصنف ومكونه نافد: يظهر نافدًا بحصص صفر.
  const recipeOut = U.lowStockProducts([
    { id: 'ing', name: 'بن', qty: 0, minQty: 1, unit: 'كجم' },
    { id: 'esp', name: 'إسبريسو', qty: 0, minQty: 5, recipe: [{ productId: 'ing', qty: 0.018 }] }
  ]);
  assert.equal(recipeOut.find(p => p.id === 'esp').servings, 0);
});

test('لوحة شاشة المخزون: كل صنف ناقص باسمه والمتبقي وحده — مصدر', () => {
  assert.match(appSrc, /المتبقي \$\{p\.servings\}/);
  assert.match(appSrc, /حد التنبيه \$\{p\.minQty\}/);
  assert.match(appSrc, /تنبيه المخزون/);
  assert.match(appSrc, /نافد<\/span>/);
  assert.match(appSrc, /منخفض<\/span>/);
});

test('حد التنبيه الافتراضي: حقل إعدادات للمدير + حفظ + حد أولي للصنف الجديد — مصدر', () => {
  assert.match(appSrc, /id="s_defaultMinQty"/);
  assert.match(appSrc, /defaultMinQtySettings\(\{\s*defaultMinQty: parseInt\(document\.getElementById\('s_defaultMinQty'\)/);
  assert.match(appSrc, /minQty: editing\?p\.minQty:MatgarUtils\.defaultMinQtySettings\(state\.settings\)\.defaultMinQty/);
  // الافتراضي 5 في مصدر واحد فقط (DEFAULT_SETTINGS) بعد توحيد
  // الإعدادات الافتراضية 2026-12-23 — كان مكررًا في 5 مواضع.
  const defaults = appSrc.match(/defaultMinQty:5/g) || [];
  assert.equal(defaults.length, 1, 'الافتراضي 5 في مصدر واحد فقط (DEFAULT_SETTINGS)');
  assert.match(appSrc, /const DEFAULT_SETTINGS = Object\.freeze\(\{[^}]*defaultMinQty:5/);
});

test('منع البيع عند النفاد: الحارس موجود ورسالته «خلص من المخزون» — مصدر', () => {
  assert.match(cashierSrc, /if\(availableServingsFor\(p\) <= 0\)\{ toast\('«' \+ \(p\.name \|\| 'الصنف'\) \+ '» خلص من المخزون'\); return; \}/);
  // زيادة الكمية في السلة مقيدة بالمتاح أيضًا فلا يبقى المخزون سالبًا.
  assert.match(cashierSrc, /otherQty \+ next \* lineFactor > availableServingsFor\(p\)/);
});
