/* فئات المنيو الاحترافية المعتمدة وترتيبها، والبيانات القديمة
   («أكل»/«وجبات»/«عصائر») تُعرض بالاسم الجديد دون مسّ المخزّن. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8'), context);
vm.runInContext(fs.readFileSync(path.join(root, 'src/demo-store.js'), 'utf8'), context);
const { MatgarUtils, MatgarDemo } = context.window;
const arr = a => [...a];
const EXPECTED = ['شوربة', 'سلطات', 'مقبلات', 'ساندويتشات', 'أطباق رئيسية', 'مشويات', 'بيتزا وباستا', 'حلويات', 'مشروبات ساخنة', 'مشروبات باردة'];

test('الفئات المعتمدة بالترتيب، والعصائر داخل المشروبات الباردة لا فئة منفصلة', () => {
  assert.deepEqual(arr(MatgarUtils.MENU_CATEGORIES), EXPECTED);
  assert.equal(MatgarUtils.MENU_CATEGORIES.includes('عصائر'), false);
});

test('فئات قديمة تُطبَّع للعرض/التصدير: أكل ووجبات أطباق رئيسية، عصائر مشروبات باردة', () => {
  assert.equal(MatgarUtils.normalizeMenuCategory('أكل'), 'أطباق رئيسية');
  assert.equal(MatgarUtils.normalizeMenuCategory('وجبات'), 'أطباق رئيسية');
  assert.equal(MatgarUtils.normalizeMenuCategory('عصائر فريش'), 'مشروبات باردة');
  assert.equal(MatgarUtils.normalizeMenuCategory('مشروبات-باردة'), 'مشروبات باردة');
  assert.equal(MatgarUtils.normalizeMenuCategory(''), 'عام');
  assert.equal(MatgarUtils.normalizeMenuCategory(null), 'عام');
  assert.equal(MatgarUtils.normalizeMenuCategory('فئة مخصصة'), 'فئة مخصصة');
});

test('الترتيب بترتيب الفئات ثم الاسم، والمخلوط القديم يتجمع، والمدخلات لا تُمس', () => {
  const mixed = [
    { name: 'عصير برتقال', category: 'مشروبات باردة' },
    { name: 'شاي', category: 'مشروبات ساخنة' },
    { name: 'تشيز كيك', category: 'حلويات' },
    { name: 'شاورما فراخ', category: 'أكل' },
    { name: 'برجر لحم', category: 'وجبات' },
    { name: 'بطاطس مقلية', category: 'مقبلات' },
    { name: 'صنف غريب', category: 'فئة مخصصة' },
    { name: 'شوربة عدس', category: 'شوربة' }
  ];
  const before = JSON.stringify(mixed);
  const sorted = MatgarUtils.sortProductsByMenuCategory(mixed);
  assert.deepEqual(arr(sorted.map(p => p.name)), [
    'شوربة عدس', 'بطاطس مقلية', 'برجر لحم', 'شاورما فراخ',
    'تشيز كيك', 'شاي', 'عصير برتقال', 'صنف غريب'
  ]);
  assert.equal(JSON.stringify(mixed), before);
});

test('أقسام المنيو: الفئات الجديدة كلها أكل ما عدا الحلويات والمشروبات', () => {
  for (const category of ['شوربة', 'سلطات', 'مقبلات', 'ساندويتشات', 'أطباق رئيسية', 'مشويات', 'بيتزا وباستا']) {
    assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category }), 'food', category);
  }
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category: 'حلويات' }), 'desserts');
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category: 'مشروبات باردة' }), 'drinks');
});

test('المنيو التجريبي: فئات معتمدة، صنف بيع في كل فئة، مرتب بالفئة، بلا «أكل/وجبات»', () => {
  const demo = MatgarDemo.buildDemo(Date.now());
  assert.deepEqual(arr(demo.state.categories.slice(0, 10)), EXPECTED);
  const sellable = demo.state.products.filter(p => p.active !== false);
  for (const category of EXPECTED) {
    assert.ok(sellable.some(p => p.category === category), `لا صنف في ${category}`);
  }
  assert.equal(sellable.some(p => ['أكل', 'وجبات', 'إضافات', 'عصائر'].includes(p.category)), false);
  const orders = sellable.map(p => MatgarUtils.menuCategoryOrder(p.category));
  assert.deepEqual(arr(orders), arr([...orders].sort((a, b) => a - b)));
  for (const p of sellable) assert.ok(p.sellPrice > 0, p.name);
});

test('الافتراضيات في app.js والتصدير/النموذج يستخدمون الفئات والترتيب المعتمدين', () => {
  const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
  assert.equal(app.includes("['وجبات','مشروبات ساخنة'"), false);
  assert.ok((app.match(/\.\.\.MatgarUtils\.MENU_CATEGORIES/g) || []).length >= 3);
  assert.ok((app.match(/sortProductsByMenuCategory/g) || []).length >= 2);
  assert.ok((app.match(/normalizeMenuCategory\(p\.category\)/g) || []).length >= 3);
});
