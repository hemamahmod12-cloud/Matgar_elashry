/* مناطق التوصيل بأسعار مختلفة (2026-12-23، اختيار صاحب المنصة
   «سعر مختلف لكل منطقة»): قائمة مناطق في الإعدادات (للمدير فقط)
   اسم + رسوم؛ الكاشير يختار المنطقة في التوصيل فتُطبَّق رسومها
   تلقائيًا في الإجمالي، ورسوم التوصيل الافتراضية تبقى احتياطيًا
   عند عدم اختيار منطقة. أسماء المناطق وأسعارها من صاحب المنصة —
   لا قيم مخترعة هنا: الاختبارات تستخدم أمثلة وهمية صريحة. */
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
const cashier = read('src/cashier.js');
const index = read('index.html');

/* ---------- تطبيع قائمة المناطق: بيانات قديمة تتحمل ---------- */

test('deliverySettings: بلا مناطق = مصفوفة فارغة، والرسوم الافتراضية كما هي', () => {
  assert.deepEqual(plain(MatgarUtils.deliverySettings({})), { deliveryFee: 0, deliveryZones: [] });
  assert.deepEqual(plain(MatgarUtils.deliverySettings(null)), { deliveryFee: 0, deliveryZones: [] });
  assert.deepEqual(plain(MatgarUtils.deliverySettings({ deliveryFee: '20' })), { deliveryFee: 20, deliveryZones: [] });
});

test('deliverySettings: مناطق صالحة تُقصّ أسماؤها وتُضبط رسومها', () => {
  assert.deepEqual(plain(MatgarUtils.deliverySettings({
    deliveryFee: 10,
    deliveryZones: [
      { name: '  وسط البلد  ', fee: '20' },
      { name: 'المعادي', fee: 35 }
    ]
  })), {
    deliveryFee: 10,
    deliveryZones: [{ name: 'وسط البلد', fee: 20 }, { name: 'المعادي', fee: 35 }]
  });
});

test('deliverySettings: مناطق قديمة فاسدة — اسم فارغ يُسقط، رسوم نصية/سالبة/مبالغ فيها تُضبط', () => {
  const out = MatgarUtils.deliverySettings({
    deliveryZones: [
      { name: '   ', fee: 10 },
      { name: 'أ', fee: -5 },
      { name: 'ب', fee: 'abc' },
      { name: 'ج', fee: 999999 },
      { name: 'د' },
      null,
      'نص ليست منطقة',
      { fee: 10 }
    ]
  });
  assert.deepEqual(plain(out), {
    deliveryFee: 0,
    deliveryZones: [
      { name: 'أ', fee: 0 },
      { name: 'ب', fee: 0 },
      { name: 'ج', fee: 100000 },
      { name: 'د', fee: 0 }
    ]
  });
});

test('deliverySettings: ليست مصفوفة = فارغة، وتكرار الاسم يبقي الأول، والسقف 30 منطقة', () => {
  assert.deepEqual(plain(MatgarUtils.deliverySettings({ deliveryZones: 'وسط البلد' }).deliveryZones), []);
  const many = Array.from({ length: 35 }, (_, i) => ({ name: 'م' + i, fee: i }));
  const out = MatgarUtils.deliverySettings({ deliveryZones: many });
  assert.equal(out.deliveryZones.length, 30);
  const dupes = MatgarUtils.deliverySettings({
    deliveryZones: [{ name: 'وسط البلد', fee: 20 }, { name: 'وسط البلد', fee: 99 }]
  });
  assert.deepEqual(plain(dupes.deliveryZones), [{ name: 'وسط البلد', fee: 20 }]);
});

/* ---------- رسوم المنطقة المختارة ---------- */

test('deliveryFeeForZone: منطقة معروفة = رسومها، ومجهولة/فارغة = الافتراضية', () => {
  const settings = { deliveryFee: 10, deliveryZones: [{ name: 'وسط البلد', fee: 20 }] };
  assert.equal(MatgarUtils.deliveryFeeForZone(settings, 'وسط البلد'), 20);
  assert.equal(MatgarUtils.deliveryFeeForZone(settings, 'حي غير موجود'), 10);
  assert.equal(MatgarUtils.deliveryFeeForZone(settings, ''), 10);
  assert.equal(MatgarUtils.deliveryFeeForZone(settings, null), 10);
  assert.equal(MatgarUtils.deliveryFeeForZone(null, 'وسط البلد'), 0);
  assert.equal(MatgarUtils.deliveryFeeForZone({}, 'وسط البلد'), 0);
});

/* ---------- الربط: الإعدادات والكاشير ونافذة الدفع ---------- */

test('الإعدادات: محرر مناطق (للمدير) تحت رسوم التوصيل الافتراضية', () => {
  const settingsAt = app.indexOf('s_deliveryFee');
  assert.ok(settingsAt >= 0, 'حقل رسوم التوصيل غير موجود في الإعدادات');
  const after = app.slice(settingsAt, settingsAt + 3000);
  assert.match(after, /deliveryZonesList/);
  assert.match(after, /addDeliveryZoneBtn/);
  // زر الحذف في صف المنطقة نفسه (deliveryZoneRowHtml) لا في قالب الإعدادات.
  assert.match(app, /data-zone-remove/);
});

test('حفظ الإعدادات يقرأ صفوف المناطق ويطبّعها قبل الحفظ', () => {
  assert.match(app, /deliveryZones/);
  assert.match(app, /getElementById\('addDeliveryZoneBtn'\)\?\.addEventListener\('click'/);
  assert.match(app, /closest\('\[data-zone-remove\]'\)/);
});

test('الكاشير ونافذة الدفع: قائمة مناطق تظهر للتوصيل وتطبّق رسومها', () => {
  assert.match(index, /id="deliveryZone"/);
  assert.match(cashier, /id="payDeliveryZone"/);
  // اختيار منطقة يملأ خانة الرسوم بقيمتها.
  assert.match(cashier, /deliveryZone/);
  assert.match(cashier, /deliveryFeeForZone/);
  // المزامنة تعرض قائمة المناطق مع خانة الرسوم للتوصيل فقط.
  assert.match(cashier, /syncDeliveryZoneSelect|deliveryZoneSelect/);
});
