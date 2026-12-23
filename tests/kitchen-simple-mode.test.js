/* وضع المطبخ المبسط (2026-12-23، بأمر صاحب المنصة «الصح»):
   الافتراضي المهني خطوات متتابعة (جديد ← قيد التحضير ← جاهز ←
   تم التسليم) كما هو. المدير وحده يقدر يفعّل «وضع المطبخ المبسط»
   من الإعدادات، فتظهر ضغطة واحدة «تم» تُنهي الطلب — لكنها تكتب
   نفس الانتقالات المتتابعة نفسها بالترتيب (قواعد Firestore لا
   تسمح بقفزة new ← served)، فلا تتغير الكتابات ولا التدقيق.
   إعدادات قديمة بلا الحقل = الوضع المهني. التجريبي لا يحفظ. */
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
const demoStore = read('src/demo-store.js');

/* ---------- الإعداد: قديم بلا حقل = مهني (مطفأ) ---------- */

test('وضع المطبخ المبسط: إعدادات قديمة بلا الحقل = مطفأ (المهني افتراضي)', () => {
  assert.equal(typeof MatgarUtils.kitchenSimpleModeSettings, 'function');
  for (const legacy of [null, undefined, {}, { storeName: 'x' },
    { kitchenSimpleMode: undefined }, { kitchenSimpleMode: null },
    { kitchenSimpleMode: false }, { kitchenSimpleMode: 'true' },
    { kitchenSimpleMode: '1' }, { kitchenSimpleMode: 1 }]) {
    assert.deepEqual(plain(MatgarUtils.kitchenSimpleModeSettings(legacy)),
      { kitchenSimpleMode: false }, JSON.stringify(legacy));
  }
  assert.deepEqual(plain(MatgarUtils.kitchenSimpleModeSettings({ kitchenSimpleMode: true })),
    { kitchenSimpleMode: true });
});

test('وضع المطبخ المبسط: القيمة الافتراضية في DEFAULT_SETTINGS مطفأة', () => {
  const m = app.match(/const DEFAULT_SETTINGS = Object\.freeze\(\{[^}]*\}\);/);
  assert.ok(m, 'DEFAULT_SETTINGS غير موجود');
  assert.match(m[0], /kitchenSimpleMode:false/);
});

/* ---------- خطة الانتقالات: نفس الكتابات في الوضعين ---------- */

test('خطة المطبخ المهنية (مطفأ): خطوة واحدة فقط كل ضغطة', () => {
  assert.equal(typeof MatgarUtils.kitchenAdvancePlan, 'function');
  assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan('new', false)), ['preparing']);
  assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan('preparing', false)), ['ready']);
  assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan('ready', false)), ['served']);
  assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan('served', false)), []);
  // قديم: بلا حالة أو حالة مجهولة يُعامل «جديد» كما في الشاشة والقواعد.
  for (const legacy of [undefined, null, '', 'حالة-قديمة']) {
    assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan(legacy, false)), ['preparing']);
  }
});

test('خطة المطبخ المبسطة (مفعّل): ضغطة واحدة تكتب كل الخطوات بالترتيب حتى التسليم', () => {
  assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan('new', true)),
    ['preparing', 'ready', 'served']);
  assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan('preparing', true)),
    ['ready', 'served']);
  assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan('ready', true)), ['served']);
  assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan('served', true)), []);
  for (const legacy of [undefined, null, '', 'حالة-قديمة']) {
    assert.deepEqual(plain(MatgarUtils.kitchenAdvancePlan(legacy, true)),
      ['preparing', 'ready', 'served']);
  }
});

test('خطة المطبخ: كل انتقال مكتوب صالح في قواعد Firestore (لا قفزات)', () => {
  // مرآة فرع المطبخ في firestore.rules: انتقال واحد للأمام فقط.
  const allowed = { new: 'preparing', preparing: 'ready', ready: 'served' };
  for (const simple of [false, true]) {
    for (const from of ['new', 'preparing', 'ready', 'served', undefined]) {
      let current = allowed[from] ? from : 'new';
      for (const step of MatgarUtils.kitchenAdvancePlan(from, simple)) {
        assert.equal(step, allowed[current],
          `${from} simple=${simple}: قفزة ${current} ← ${step} ترفضها القواعد`);
        current = step;
      }
      if (simple && from !== 'served') assert.equal(current, 'served');
    }
  }
});

/* ---------- الصلاحية: المدير فقط يغيّر الإعداد ---------- */

test('وضع المطبخ المبسط: الكاشير لا يقدر يغيّر الإعداد، المدير يقدر', () => {
  assert.equal(typeof MatgarUtils.canChangeKitchenSimpleMode, 'function');
  assert.equal(MatgarUtils.canChangeKitchenSimpleMode({ role: 'admin' }), true);
  assert.equal(MatgarUtils.canChangeKitchenSimpleMode({ role: 'manager' }), true);
  assert.equal(MatgarUtils.canChangeKitchenSimpleMode({ role: 'cashier' }), false);
  assert.equal(MatgarUtils.canChangeKitchenSimpleMode({ role: 'كاشير' }), false);
  assert.equal(MatgarUtils.canChangeKitchenSimpleMode({}), false);
  assert.equal(MatgarUtils.canChangeKitchenSimpleMode(null), false);
  assert.equal(MatgarUtils.canChangeKitchenSimpleMode(undefined), false);
});

test('تطبيق إعداد المطبخ المبسط: كاشير = رفض بلا لمس الإعدادات، مدير = نسخة جديدة', () => {
  assert.equal(typeof MatgarUtils.applyKitchenSimpleModeSetting, 'function');
  const settings = { storeName: 'x', kitchenSimpleMode: false };
  assert.equal(
    MatgarUtils.applyKitchenSimpleModeSetting(settings, true, { role: 'cashier' }), null);
  assert.deepEqual(settings, { storeName: 'x', kitchenSimpleMode: false },
    'محاولة الكاشير عدّلت الإعدادات');
  const applied = MatgarUtils.applyKitchenSimpleModeSetting(settings, true, { role: 'admin' });
  assert.deepEqual(plain(applied), { storeName: 'x', kitchenSimpleMode: true });
  assert.equal(settings.kitchenSimpleMode, false, 'الأصل لا يُعدَّل في مكانه');
  // قيمة غير منطقية من الواجهة لا تُفعّل الوضع صدفة.
  assert.deepEqual(
    plain(MatgarUtils.applyKitchenSimpleModeSetting(settings, '1', { role: 'admin' })),
    { storeName: 'x', kitchenSimpleMode: false });
});

/* ---------- الشاشة والحفظ: التوصيل الفعلي ---------- */

test('شاشة المطبخ: مفعّل = زر «تم» واحد، مطفأ = أزرار الخطوات كما هي', () => {
  const fnAt = app.indexOf('function renderKitchen()');
  assert.ok(fnAt >= 0);
  const fn = app.slice(fnAt, app.indexOf('const kitchenAdvancing', fnAt));
  assert.match(fn, /MatgarUtils\.kitchenSimpleModeSettings\(state\.settings\)/);
  assert.match(fn, /kitchenSimpleMode \? 'تم' : meta\.nextLabel/);
  // زر واحد لكل طلب في الوضعين (نفس المعرّف، لا أزرار إضافية).
  assert.match(fn, /data-kitchen-next="\$\{esc\(group\.sale\.id\)\}"/);
});

test('تقديم الطلب: ينفّذ خطة الانتقالات كتابةً كتابةً بنفس updateSaleKitchenStatus', () => {
  const fnAt = app.indexOf('async function advanceKitchenOrder(');
  assert.ok(fnAt >= 0);
  const fn = app.slice(fnAt, app.indexOf('let kitchenBulkServing', fnAt));
  assert.match(fn, /MatgarUtils\.kitchenAdvancePlan\(/);
  assert.match(fn, /MatgarUtils\.kitchenSimpleModeSettings\(state\.settings\)/);
  // حلقة على خطوات الخطة: كل خطوة كتابة مستقلة بالترتيب.
  assert.match(fn, /for\(const stepStatus of plan\)/);
  assert.match(fn, /updateSaleKitchenStatus\(sale\.id, \{ kitchenStatus: stepStatus/);
  // فشل في المنتصف: الرجوع المحلي لآخر حالة مكتوبة فعلًا لا للأصل
  // (الخادم تقدّم بالفعل، والرجوع للأصل كذب على الشاشة).
  assert.match(fn, /lastWrittenStatus/);
  assert.match(fn, /sale\.kitchenStatus = lastWrittenStatus/);
});

test('الإعدادات: «وضع المطبخ المبسط» للمدير، والحفظ محروس بالدور في الكود', () => {
  assert.match(app, /وضع المطبخ المبسط/);
  assert.match(app, /id="s_kitchenSimpleMode"/);
  const handlerAt = app.indexOf("document.getElementById('saveSettingsBtn')");
  assert.ok(handlerAt >= 0);
  const handler = app.slice(handlerAt, app.indexOf('addUserBtn', handlerAt));
  // الحارس قبل أي تعديل على state.settings.
  const guardAt = handler.indexOf('canChangeKitchenSimpleMode(currentUser)');
  const mutateAt = handler.indexOf('state.settings = collected.settings');
  assert.ok(guardAt >= 0, 'لا حارس دور في معالج حفظ الإعدادات');
  assert.ok(guardAt < mutateAt, 'حارس الدور بعد تعديل الإعدادات');
  // التطبيق نفسه في collectSettingsForm المشتركة (م-27).
  assert.match(app, /applyKitchenSimpleModeSetting\(/);
  assert.match(app, /s_kitchenSimpleMode/);
  assert.match(handler, /collectSettingsForm\(\)/);
});

test('التجريبي: لا حفظ دائم لتغيير وضع المطبخ المبسط', () => {
  // save() في التجريبي ذاكرة فقط، وسجل آخر حفظ لا يُكتب تجريبيًا،
  // وإعدادات التجريبي تبدأ مطفأة (المهني) كالحقيقي.
  assert.match(app, /function save\(which\)\{\s*\n\s*if\(demoMode\)/);
  const handlerAt = app.indexOf("document.getElementById('saveSettingsBtn')");
  const handler = app.slice(handlerAt, app.indexOf('addUserBtn', handlerAt));
  assert.match(handler, /if\(!demoMode\) recordLastSettingsSave\(\);/);
  assert.match(demoStore, /kitchenSimpleMode: false/);
});
