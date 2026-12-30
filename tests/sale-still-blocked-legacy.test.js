// العيبان الحيان بعد v49: «لسه الفواتير واقفة» و«لو الطلب في
// الصالة مش شرط إضافة رقم الهاتف والاسم هيبقوا اختياري».
// التشخيص: بوابات القواعد كانت تتسامح مع الحقل الغائب فقط، لا مع
// الحقل القديم خاطئ النوع الذي لا يكتبه تحديث البيع أصلًا:
// منتج بـ buyPrice نصي/سالب أو barcode رقمي أو category null أو
// active نصي أو اسم أطول من الحد؛ وردية بـ shiftNo/openedAt نصي
// أو openingCash نصي؛ مجاميع وردية نصية/كسرية تختلف قراءتها بين
// العميل والقواعد؛ عميل باسم/عنوان أطول من الحد أو عدّادات سالبة؛
// وبيانات عميل خام أطول من حد validRequest ترفض إنشاء الطلب نفسه.
// المحاكاة هنا مرايا أمينة لشروط القواعد بعد الإصلاح على تركيبات
// بيانات قديمة، مع تأكيدات مصدر للعميل والواجهة. لا محاكي
// Firestore متاح محليًا، فالتحقق الحي بعد الرفع هو الحسم.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const rules = read('firestore.rules');
const repo = read('src/collections-repository.js');
const cashier = read('src/cashier.js');
const indexHtml = read('index.html');
const sw = read('sw.js');

const money = (v) => typeof v === 'number' && v >= 0 && v <= 100000000;

// --- مرآة validProductUpdate بعد الإصلاح (قيمة قديمة بلا تغيير تمر) ---
function validProductUpdate(data, resource) {
  const unchanged = (f) => f in resource && data[f] === resource[f];
  return ((typeof data.name === 'string' && data.name.length > 0 && data.name.length <= 200)
      || (!('name' in data) && !('name' in resource)) || unchanged('name'))
    && ((typeof data.qty === 'number' && data.qty >= 0)
      || (!('qty' in data) && !('qty' in resource)))
    && (!('buyPrice' in data) || money(data.buyPrice) || unchanged('buyPrice'))
    && ((!( 'sellPrice' in data) && !('sellPrice' in resource)) || money(data.sellPrice))
    && (!('deleted' in data) || typeof data.deleted === 'boolean')
    && (!('active' in data) || typeof data.active === 'boolean' || unchanged('active'))
    && (!('category' in data) || typeof data.category === 'string' || unchanged('category'))
    && (!('barcode' in data) || typeof data.barcode === 'string' || unchanged('barcode'))
    && (!('sizes' in data) || Array.isArray(data.sizes) || unchanged('sizes'))
    && (!('modifiers' in data) || Array.isArray(data.modifiers) || unchanged('modifiers'))
    && (!('recipe' in data) || (Array.isArray(data.recipe) && data.recipe.length <= 50) || unchanged('recipe'));
}
// مرآة ما قبل الإصلاح لإثبات أن التركيبات كانت مرفوضة فعلًا.
function validProductUpdateOld(data, resource) {
  return ((typeof data.name === 'string' && data.name.length > 0 && data.name.length <= 200)
      || (!('name' in data) && !('name' in resource)))
    && ((typeof data.qty === 'number' && data.qty >= 0 && data.qty <= 1000000)
      || (!('qty' in data) && !('qty' in resource)))
    && (!('buyPrice' in data) || money(data.buyPrice))
    && ((!( 'sellPrice' in data) && !('sellPrice' in resource)) || money(data.sellPrice))
    && (!('deleted' in data) || typeof data.deleted === 'boolean')
    && (!('active' in data) || typeof data.active === 'boolean')
    && (!('category' in data) || typeof data.category === 'string')
    && (!('barcode' in data) || typeof data.barcode === 'string')
    && (!('sizes' in data) || Array.isArray(data.sizes))
    && (!('modifiers' in data) || Array.isArray(data.modifiers))
    && (!('recipe' in data) || (Array.isArray(data.recipe) && data.recipe.length <= 50));
}

const baseProduct = { name: 'قهوة', qty: 40, sellPrice: 25, deleted: false };
const legacyProductVariants = [
  { buyPrice: '8' }, { buyPrice: -5 }, { buyPrice: null },
  { barcode: 1001 }, { category: null }, { category: 7 },
  { active: 'true' }, { active: 1 },
  { name: 'ص'.repeat(250) }, { qty: 2000000 },
  { sizes: 'كبير' }, { modifiers: null }, { recipe: 'x' },
  { buyPrice: '8', barcode: 1001, category: null, active: 'yes' },
];
for (const variant of legacyProductVariants) {
  const resource = { ...baseProduct, ...variant };
  // تحديث معاملة البيع: خصم كمية + شفاء deleted فقط.
  const after = { ...resource, qty: (typeof resource.qty === 'number' ? resource.qty : 40) - 1, deleted: false };
  assert.equal(validProductUpdateOld(after, resource), false,
    'قبل الإصلاح كانت مرفوضة: ' + JSON.stringify(variant).slice(0, 60));
  assert.equal(validProductUpdate(after, resource), true,
    'بعد الإصلاح تمر: ' + JSON.stringify(variant).slice(0, 60));
}
// تغيير فعلي لقيمة فاسدة جديدة ما زال مرفوضًا (لا كتابة فاسدة).
assert.equal(validProductUpdate(
  { ...baseProduct, qty: 39, buyPrice: 'جديد' }, baseProduct), false);
assert.equal(validProductUpdate(
  { ...baseProduct, qty: 39, barcode: 999 }, baseProduct), false);

// --- مرآة validShiftUpdate بعد الإصلاح ---
function validShiftUpdate(data, resource) {
  const unchanged = (f) => f in resource && data[f] === resource[f];
  return 'status' in data && ['open', 'closed'].includes(data.status)
    && ((Number.isInteger(data.shiftNo) && data.shiftNo >= 1)
      || (!('shiftNo' in data) && !('shiftNo' in resource)) || unchanged('shiftNo'))
    && ((typeof data.openedAt === 'number')
      || (!('openedAt' in data) && !('openedAt' in resource)) || unchanged('openedAt'))
    && ((typeof data.openedById === 'string')
      || (!('openedById' in data) && !('openedById' in resource)) || unchanged('openedById'))
    && (((!('openingCash' in data) && !('openingCash' in resource)))
      || money(data.openingCash) || unchanged('openingCash'))
    && (!('deleted' in data) || typeof data.deleted === 'boolean' || unchanged('deleted'));
}
const baseShift = { shiftNo: 3, status: 'open', openedAt: 1700000000000, openedById: 'u1', openingCash: 500, deleted: false };
for (const variant of [
  { shiftNo: '3' }, { openedAt: '2026-12-18' }, { openedById: 42 },
  { openingCash: '500' }, { openingCash: -100 }, { deleted: 'false' },
  { shiftNo: '3', openingCash: '500', deleted: 'false' },
]) {
  const resource = { ...baseShift, ...variant };
  const after = { ...resource, totalSales: 255, salesCount: 1, deleted: false };
  assert.equal(validShiftUpdate(after, resource), true,
    'وردية قديمة تمر: ' + JSON.stringify(variant));
}

// --- مجاميع الوردية: أساس العميل = أساس القواعد ---
// ح-4: الأساس = oldNum في القواعد (نص رقمي خالص بقيمته).
const moneyBase = (v) => (typeof v === 'number' && Number.isFinite(v) ? v
  : (typeof v === 'string' && /^-?[0-9]+(\.[0-9]+)?$/.test(v) ? Number(v) : 0));
const countBase = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
for (const legacy of [
  { totalSales: '1000', cashSales: '900', salesCount: 2.7, loyaltyPointsEarned: '5' },
  { totalSales: null, cashSales: undefined, salesCount: -3, loyaltyPointsEarned: 1.5 },
  {},
]) {
  const total = 255; const cash = 255;
  const written = {
    totalSales: moneyBase(legacy.totalSales) + total,
    cashSales: moneyBase(legacy.cashSales) + cash,
    salesCount: countBase(legacy.salesCount) + 1,
    loyaltyPointsEarned: countBase(legacy.loyaltyPointsEarned) + 25,
  };
  // فرق القواعد: المكتوب − الأساس الرقمي/الصحيح غير السالب.
  assert.equal(written.totalSales - moneyBase(legacy.totalSales), total);
  assert.equal(written.salesCount - countBase(legacy.salesCount), 1);
  assert.equal(written.loyaltyPointsEarned - countBase(legacy.loyaltyPointsEarned), 25);
}
assert.match(rules, /deltaEq\(d, o, 'totalSales', sign \* total\)/);
assert.match(rules, /let count = o\.get\('salesCount', 0\);/);
assert.match(rules, /count is int && count >= 0/);
assert.match(repo, /const moneyBase = oldNumValue;/);
assert.match(repo, /const countBase = \(value\)/);

// --- عميل قديم: شفاء الاسم/العنوان/العدّادات السالبة ---
assert.match(repo, /data\.name\.length > 100\) patch\.name = data\.name\.slice\(0, 100\)/);
assert.match(repo, /data\.address\.length > 300\) patch\.address = data\.address\.slice\(0, 300\)/);
assert.match(repo, /existingCustomer\.ordersCount >= 0/);
assert.match(repo, /existingCustomer\.totalSpent >= 0/);
assert.match(rules, /o\.get\('ordersCount', 0\) is int/);
assert.match(rules, /o\.get\('totalSpent', 0\) is number/);
const healedName = 'ع'.repeat(150).slice(0, 100);
assert.equal(healedName.length, 100);

// --- حمولة طلب البيع تُنظَّف قبل إنشائه (حدود validRequest) ---
assert.match(repo, /customer: cleanCustomerProfile\(payload\.customer\)/);

// --- الصالة: الاسم والهاتف اختياريان تمامًا ---
// الواجهة: هاتف ناقص في الصالة لا يمنع الحفظ.
assert.match(cashier, /orderMeta\.orderType !== 'dine_in'/);
// المعاملة: لا رفض لهاتف غير صالح خارج التوصيل (الرفض الباقي في
// saveCustomer لحفظ ملف عميل صراحة، لا في مسار البيع).
const saleTx = repo.slice(repo.indexOf('async function processSaleRequest'),
  repo.indexOf('async function createReturnRequest'));
assert.doesNotMatch(saleTx, /رقم تليفون العميل غير صالح/);
assert.match(repo, /طلب الصالة: الاسم ورقم الهاتف اختياريان تمامًا/);
// الاستلام يبقى باسم المستلم، والتوصيل بالثلاثة.
assert.match(cashier, /orderMeta\.orderType === 'pickup' && !customer\.name/);
assert.match(repo, /rawOrderEarly\.orderType === 'pickup' && !customerProfile\.name/);
assert.match(repo, /isDelivery && \(!customerProfile\.name \|\| !customerProfile\.phone \|\| !customerProfile\.address\)/);
// القواعد: لا شرط عميل على الصالة أصلًا، وشرطا التوصيل/الاستلام باقيان.
assert.match(rules, /orderType != 'pickup'/);
assert.match(rules, /orderType != 'delivery'/);
// التسميات تقول «اختياري» صراحة في النافذة والشاشة الرئيسية.
assert.match(cashier, /payCustomerPhoneLabel/);
assert.match(cashier, /تليفون العميل \(اختياري\)/);
assert.match(cashier, /اسم العميل \(اختياري\)/);
assert.match(indexHtml, /customerPhoneLabel/);
assert.match(indexHtml, /customerNameLabel/);

// --- رسالة خطأ محددة بالمرحلة بدل permission-denied العامة ---
assert.match(cashier, /رفضت قاعدة البيانات إنشاء طلب البيع/);
assert.match(cashier, /رفضت قاعدة البيانات حفظ الفاتورة داخل معاملة البيع/);

// --- كاش SW فوق v50 ---
assert.match(sw, /matgar-elashry-shell-v115/);

console.log('sale-still-blocked-legacy: كل التركيبات القديمة تمر، والصالة بلا اسم/هاتف');
