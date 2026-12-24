/* فصل المنيو أكل/مشروبات: محاكاة منيو مخلوط حي (برجر وبطاطس وشاورما
   وتشيز كيك جنب عصير وشاي وقهوة) — كل قسم يعرض أصنافه فقط، بلا
   ترحيل بيانات ولا تغيير قيم الفئات المخزنة (المدخلات لا تُمس). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8'), context);
const { MatgarUtils } = context.window;
// نتائج vm-realm: نشر المصفوفات في مصفوفات عادية قبل deepEqual.
const arr = a => [...a];

// المنيو المخلوط من لقطة صاحب المنصة، بأصناف قديمة بلا type.
const mixedMenu = [
  { id: 'p1', name: 'برجر لحم', category: 'وجبات', type: 'food', sellPrice: 120 },
  { id: 'p2', name: 'بطاطس', category: 'وجبات', type: 'food', sellPrice: 40 },
  { id: 'p3', name: 'شاورما', category: 'وجبات', type: 'food', sellPrice: 90 },
  { id: 'p4', name: 'تشيز كيك', category: 'حلويات', type: 'dessert', sellPrice: 60 },
  { id: 'p5', name: 'عصير برتقال طازج', category: 'مشروبات باردة', sellPrice: 40 },
  { id: 'p6', name: 'عصير برتقال فريش', category: 'مشروبات باردة', sellPrice: 70 },
  { id: 'p7', name: 'شاي', category: 'مشروبات ساخنة', type: 'drink', sellPrice: 15 },
  { id: 'p8', name: 'قهوة', category: 'مشروبات ساخنة', type: 'drink', sellPrice: 25 }
];

test('المنيو المخلوط يتجمع في أكل ومشروبات وحلويات بالترتيب الثابت', () => {
  const groups = MatgarUtils.groupMenuBySection(mixedMenu);
  assert.deepEqual(arr(groups.map(g => g.key)), ['food', 'drinks', 'desserts']);
  const byKey = Object.fromEntries(groups.map(g => [g.key, g.items.map(p => p.name)]));
  assert.deepEqual(arr(byKey.food), ['برجر لحم', 'بطاطس', 'شاورما']);
  assert.deepEqual(arr(byKey.drinks), ['عصير برتقال طازج', 'عصير برتقال فريش', 'شاي', 'قهوة']);
  assert.deepEqual(arr(byKey.desserts), ['تشيز كيك']);
});

test('صنف قديم بلا type يُصنف من فئته: عصير بفئة مشروبات باردة مشروب', () => {
  assert.equal(MatgarUtils.menuSectionOf({ name: 'عصير برتقال طازج', category: 'مشروبات باردة' }), 'drinks');
  assert.equal(MatgarUtils.menuSectionOf({ name: 'كابتشينو', category: 'مشروبات ساخنة' }), 'drinks');
  assert.equal(MatgarUtils.menuSectionOf({ name: 'برجر', category: 'وجبات' }), 'food');
  assert.equal(MatgarUtils.menuSectionOf({ name: 'تشيز كيك', category: 'حلويات' }), 'desserts');
});

test('قاعدة غير متماثلة: drink/dessert الصريحان يتقدمان، وفئة مشروبات/حلويات تتقدم على ختم food الافتراضي', () => {
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category: 'وجبات', type: 'drink' }), 'drinks');
  // كان هذا الاختبار يكرّس العيب (المنيو كله «أكل»): type:'food'
  // ختم افتراضي من الاستيراد/النموذج، وفئة «مشروبات باردة» أصدق.
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category: 'مشروبات باردة', type: 'food' }), 'drinks');
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category: 'حلويات', type: 'food' }), 'desserts');
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category: 'مشروبات ساخنة', type: 'dessert' }), 'desserts');
  // فئة إضافات مع food تبقى أكلًا كما هي.
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category: 'إضافات', type: 'food' }), 'food');
});

test('غير المصنف يذهب لقسم «أخرى» الظاهر فقط عند وجود أصناف فيه', () => {
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x', category: 'عام' }), 'other');
  assert.equal(MatgarUtils.menuSectionOf({ name: 'x' }), 'other');
  assert.deepEqual(arr(MatgarUtils.groupMenuBySection(mixedMenu).map(g => g.key)), ['food', 'drinks', 'desserts']);
  const withOther = MatgarUtils.groupMenuBySection([
    ...mixedMenu,
    { id: 'p9', name: 'كاتشب إضافي', category: 'إضافات', type: 'addon', sellPrice: 5 }
  ]);
  // د-تحسين: نوع «إضافة» الصريح قسمه «إضافات» لا «أخرى».
  assert.deepEqual(arr(withOther.map(g => g.key)), ['food', 'drinks', 'desserts', 'addons']);
  assert.deepEqual(arr(withOther[3].items.map(p => p.name)), ['كاتشب إضافي']);
  const withUnclassified = MatgarUtils.groupMenuBySection([
    ...mixedMenu,
    { id: 'p10', name: 'صنف بلا تصنيف', category: 'عام', sellPrice: 5 }
  ]);
  assert.deepEqual(arr(withUnclassified.map(g => g.key)), ['food', 'drinks', 'desserts', 'other']);
});

test('التجميع لا يدمج المكرر ولا يغيّر أي قيمة مخزنة', () => {
  const before = JSON.stringify(mixedMenu);
  const groups = MatgarUtils.groupMenuBySection(mixedMenu);
  const drinks = groups.find(g => g.key === 'drinks').items;
  assert.equal(drinks.filter(p => p.name.startsWith('عصير برتقال')).length, 2);
  assert.equal(JSON.stringify(mixedMenu), before);
});

test('تسميات الأقسام ثابتة ومعروفة', () => {
  assert.equal(MatgarUtils.menuSectionLabel('food'), '🍽️ منيو الأكل');
  assert.equal(MatgarUtils.menuSectionLabel('drinks'), '🥤 منيو المشروبات');
  assert.equal(MatgarUtils.menuSectionLabel('desserts'), '🍰 الحلويات');
  // د-تحسين: قسم «إضافات» مستقل — كان يُعرض تحت «أخرى».
  assert.equal(MatgarUtils.menuSectionLabel('addons'), '➕ إضافات');
  assert.equal(MatgarUtils.MENU_SECTIONS.length, 5);
});

test('الواجهة مربوطة بالتجميع: تبويبات الكاشير وعناوين شاشة المنيو', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const cashier = fs.readFileSync(path.join(root, 'src/cashier.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');
  // حاوية تبويبات الأقسام قبل فئات الكاشير.
  assert.ok(html.indexOf('id="posSectionTabs"') !== -1
    && html.indexOf('id="posSectionTabs"') < html.indexOf('id="posChips"'));
  // الكاشير يرسم التبويبات ويفلتر بها، ويجمع «الكل» بعناوين أقسام.
  assert.ok(cashier.includes('renderPosSectionTabs'));
  assert.ok(cashier.includes("posMenuSection === 'all'"));
  assert.ok(cashier.includes('groupMenuBySection'));
  assert.ok(cashier.includes("data-section"));
  // شاشة إدارة المنيو تجمع بطاقاتها بالأقسام (سلة المحذوفات مسطحة).
  assert.ok(app.includes('groupMenuBySection'));
  assert.ok(app.includes('menu-section-title'));
  // تنسيق العناوين وصف شبكة الكاشير يحجز صفًا للتبويبات.
  assert.ok(css.includes('.menu-section-title'));
  assert.ok(css.includes('"sections cart"'));
});
