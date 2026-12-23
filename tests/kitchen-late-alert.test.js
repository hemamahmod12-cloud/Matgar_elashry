/* تنبيه الطلب المتأخر في شاشة المطبخ (2026-12-21):
   طلب واقف في مرحلة أكتر من حد المدير (افتراضي 15 دقيقة) يظهر
   أحمر في أول الشاشة مع شارة «متأخر». الحد من الإعدادات (مدير
   فقط) ويُحفظ معها. طلب بلا أي وقت = بلا تنبيه ولا تعطيل.
   مختبر على بيانات قديمة ناقصة/نصية. */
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
const now = Date.now();
const minute = 60 * 1000;

test('الحد: افتراضي 15 دقيقة، نص رقمي يُقبل، وقيم فاسدة/خارجة تُقيد', () => {
  assert.equal(U.kitchenLateSettings().kitchenLateMinutes, 15);
  assert.equal(U.kitchenLateSettings({}).kitchenLateMinutes, 15);
  assert.equal(U.kitchenLateSettings({ kitchenLateMinutes: '30' }).kitchenLateMinutes, 30);
  assert.equal(U.kitchenLateSettings({ kitchenLateMinutes: 45.7 }).kitchenLateMinutes, 45);
  assert.equal(U.kitchenLateSettings({ kitchenLateMinutes: 'abc' }).kitchenLateMinutes, 15);
  assert.equal(U.kitchenLateSettings({ kitchenLateMinutes: 0 }).kitchenLateMinutes, 1);
  assert.equal(U.kitchenLateSettings({ kitchenLateMinutes: -5 }).kitchenLateMinutes, 1);
  assert.equal(U.kitchenLateSettings({ kitchenLateMinutes: 2000 }).kitchenLateMinutes, 1440);
});

test('التأخير: بلا وقت بلا تنبيه، وتحت الحد بلا تأخير، وفوقه متأخر', () => {
  assert.equal(U.kitchenOrderLate({ kitchenStatus: 'preparing' }, now, 15 * minute), null);
  assert.equal(U.kitchenOrderLate({ date: 'ليس تاريخًا' }, now, 15 * minute), null);
  const fresh = U.kitchenOrderLate({ kitchenStatus: 'preparing', date: now - 10 * minute }, now, 15 * minute);
  assert.equal(fresh.late, false);
  assert.match(fresh.label, /منذ 10 دقيقة/);
  const late = U.kitchenOrderLate({ kitchenStatus: 'preparing', date: now - 20 * minute }, now, 15 * minute);
  assert.equal(late.late, true);
  assert.match(late.label, /منذ 20 دقيقة/);
  const custom = U.kitchenOrderLate({ kitchenStatus: 'new', date: now - 20 * minute }, now, 30 * minute);
  assert.equal(custom.late, false, 'حد 30 دقيقة: 20 دقيقة ليست متأخرة');
  const noThreshold = U.kitchenOrderLate({ kitchenStatus: 'new', date: now - 20 * minute }, now);
  assert.equal(noThreshold.late, true, 'بلا حد: الافتراضي 15 دقيقة');
});

test('التأخير: الوقت في المرحلة الحالية، لا من إنشاء الطلب', () => {
  // أُنشئ من ساعة لكن بدأ التحضير من 5 دقائق — ليس متأخرًا.
  const moved = U.kitchenOrderLate({
    kitchenStatus: 'preparing',
    kitchenCreatedAt: now - 60 * minute,
    kitchenUpdatedAt: now - 5 * minute,
    date: now - 60 * minute
  }, now, 15 * minute);
  assert.equal(moved.late, false);
  assert.match(moved.label, /منذ 5 دقيقة/);
  // بدأ التحضير من 40 دقيقة — متأخر رغم أن الطلب نفسه أحدث.
  const stuck = U.kitchenOrderLate({
    kitchenStatus: 'preparing',
    kitchenCreatedAt: now - 45 * minute,
    kitchenUpdatedAt: now - 40 * minute,
    date: now - 45 * minute
  }, now, 15 * minute);
  assert.equal(stuck.late, true);
  // ختم Firestore ووقت نصي ISO يُقبلان.
  const stamp = U.kitchenOrderLate({
    kitchenStatus: 'ready',
    kitchenUpdatedAt: { toMillis: () => now - 16 * minute }
  }, now, 15 * minute);
  assert.equal(stamp.late, true);
  const iso = U.kitchenOrderLate({
    kitchenStatus: 'new',
    date: new Date(now - 16 * minute).toISOString()
  }, now, 15 * minute);
  assert.equal(iso.late, true);
});

test('القديم: عمر 4 ساعات القديم لم يتغير، وبلا تاريخ بلا شارة', () => {
  const hour = 60 * minute;
  const old = U.kitchenOrderAge({ date: String(now - 5 * hour) }, now);
  assert.equal(old.stale, true, 'تحذير القديم بعد 4 ساعات كما هو');
  assert.equal(U.kitchenOrderAge({ kitchenStatus: 'new' }, now), null);
});

test('الواجهة: شارة «متأخر» وحمراء وترتيب المتأخر أولًا وشريط تنبيه', () => {
  const app = read('src/app.js');
  assert.match(app, /kitchenOrderLate\(sale, nowMs, lateMs\)/, 'حساب التأخير لكل طلب');
  assert.match(app, /lateCount/, 'عدّ المتأخرين لشريط التنبيه');
  assert.match(app, /طلب متأخر/, 'شريط تنبيه أعلى الشاشة');
  assert.match(app, /متأخر — \$\{esc\(late\.label\)\}/, 'شارة متأخر على البطاقة');
  assert.match(app, /\(lb && lb\.late \? 1 : 0\) - \(la && la\.late \? 1 : 0\)/, 'المتأخر أولًا قبل حد الـ 40');
  // حد أحمر للمتأخر: بطاقة الطلب كاملة (2026-12-23، بدل الشريط
  // الجانبي القديم border-right) — المتأخر/القديم أحمر ومظلل.
  assert.match(app, /const alert = \(age && age\.stale\) \|\| isLate/, 'حساب التنبيه للبطاقة');
  assert.match(app, /border:1px solid \$\{alert \? 'var\(--danger\)'/, 'حد أحمر للمتأخر');
});

test('الإعدادات: حقل حد التأخير في منطقة المدير ويُحفظ مع الإعدادات', () => {
  const app = read('src/app.js');
  assert.match(app, /id="s_kitchenLateMinutes"/, 'حقل الحد في الإعدادات');
  assert.match(app, /kitchenLateSettings\(state\.settings\)\.kitchenLateMinutes/, 'قراءة الحد من الإعدادات');
  assert.match(app, /Object\.assign\(state\.settings, MatgarUtils\.kitchenLateSettings\(\{/, 'حفظ الحد مع الإعدادات');
  // الحقل داخل منطقة المدير فقط (قبل زر حفظ الإعدادات الذي هو داخل isAdmin).
  const settingsAt = app.indexOf('id="s_kitchenLateMinutes"');
  const saveAt = app.indexOf("id=\"saveSettingsBtn\"");
  const adminAt = app.lastIndexOf('isAdmin ? `', settingsAt);
  assert.ok(adminAt > 0 && adminAt < settingsAt && settingsAt < saveAt, 'الحقل داخل منطقة المدير');
  assert.match(read('src/shared-utils.js'), /kitchenOrderLate, kitchenStageStartMs, KITCHEN_LATE_DEFAULT_MINUTES/, 'الدوال الجديدة مصدّرة');
});
