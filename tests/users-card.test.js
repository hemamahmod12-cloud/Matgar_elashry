/* بطاقة إدارة المستخدمين (2026-12-21):
   سطر واحد لكل مستخدم — الاسم، الدور، الحالة (نشط/موقوف)، وآخر دخول
   إن وُجد — مع زر إيقاف/تفعيل بلمسة واحدة وتأكيد صريح. الدوران مدير
   وكاشير فقط (لا دور «مدير كاشير»). مستخدم قديم بلا دور يظهر «بلا دور»
   وبلا آخر دخول يُعرض بلا تاريخ، ولا يعطّل البطاقة. مختبر على بيانات
   قديمة ناقصة الحقول. */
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
const now = Date.now();

test('الدور: مدير/كاشير، وبلا دور لأي قيمة مفقودة أو غير معروفة', () => {
  assert.equal(U.userRoleLabel('admin'), 'مدير');
  assert.equal(U.userRoleLabel('cashier'), 'كاشير');
  assert.equal(U.userRoleLabel(undefined), 'بلا دور');
  assert.equal(U.userRoleLabel(null), 'بلا دور');
  assert.equal(U.userRoleLabel(''), 'بلا دور');
  assert.equal(U.userRoleLabel('manager'), 'بلا دور');
});

test('الحالة: نشط افتراضيًا للقديم بلا حقل، موقوف صريحًا فقط', () => {
  assert.equal(U.userStatusLabel({ active: true }), 'نشط');
  assert.equal(U.userStatusLabel({}), 'نشط');
  assert.equal(U.userStatusLabel({ active: undefined }), 'نشط');
  assert.equal(U.userStatusLabel({ active: false }), 'موقوف');
  assert.equal(U.userStatusLabel({ active: false, deleted: false }), 'موقوف');
  assert.equal(U.userStatusLabel({ active: true, deleted: true }), 'موقوف');
  assert.equal(U.userStatusLabel(null), 'موقوف');
});

test('آخر دخول: رقم وISO وطابع Firestore تُقبل، والفاسد/المفقود بلا نص', () => {
  assert.equal(U.userLastLoginMs(now), now);
  assert.equal(U.userLastLoginMs(String(now)), now);
  assert.equal(U.userLastLoginMs(new Date(now).toISOString()), now);
  assert.equal(U.userLastLoginMs({ seconds: Math.floor(now / 1000) }), Math.floor(now / 1000) * 1000);
  assert.equal(U.userLastLoginMs({ toMillis: () => now }), now);
  assert.equal(U.userLastLoginMs(undefined), 0);
  assert.equal(U.userLastLoginMs('abc'), 0);
  assert.equal(U.userLastLoginMs(-5), 0);
  assert.ok(U.userLastLoginText(now).startsWith('آخر دخول: '), 'نص آخر دخول يبدأ بالتسمية');
  assert.equal(U.userLastLoginText(undefined), '');
  assert.equal(U.userLastLoginText('abc'), '');
});

test('البطاقة في الكود: شارة نشط/موقوف، آخر دخول، وزر إيقاف/تفعيل', () => {
  assert.ok(appSrc.includes('data-toggleuser'), 'زر إيقاف/تفعيل في كل سطر');
  assert.ok(appSrc.includes('userRoleLabel(u.role)'), 'الدور من الدالة النقية (بلا دور للمفقود)');
  assert.ok(appSrc.includes('userLastLoginText(u.lastLoginAt)'), 'آخر دخول يُعرض إن وُجد');
  assert.ok(appSrc.includes('pill pill-ok">نشط'), 'شارة نشط صريحة');
  assert.ok(appSrc.includes('pill pill-bad">موقوف'), 'شارة موقوف صريحة');
  assert.ok(appSrc.includes("confirmInApp(stopping ? 'إيقاف مستخدم' : 'تفعيل مستخدم'"),
    'تأكيد صريح قبل الإيقاف/التفعيل');
  assert.ok(appSrc.includes('clearOfflineSession(u.username)'), 'إيقاف المستخدم يمسح جلسته الأوفلاين');
  assert.ok(appSrc.includes("logAudit(stopping ? 'إيقاف مستخدم' : 'تفعيل مستخدم'"),
    'الإيقاف/التفعيل يُسجَّل في سجل المراجعة');
  assert.ok(!appSrc.includes('مدير كاشير'), 'لا دور وسيط «مدير كاشير»');
});

test('تسجيل آخر دخول: عند نجاح الدخول أونلاين وأوفلاين، بلا حظر على فشل الحفظ', () => {
  assert.ok(appSrc.includes('function recordLastLogin(user)'), 'دالة التسجيل موجودة');
  assert.equal((appSrc.match(/recordLastLogin\(currentUser\)/g) || []).length, 2,
    'تُستدعى في مساري الدخول (أونلاين + أوفلاين)');
  assert.ok(appSrc.includes("save('users').catch(() => {})"), 'فشل الحفظ لا يمنع الدخول');
  assert.ok(appSrc.includes('record.lastLoginAt = Date.now()'), 'يُسجَّل وقت الدخول الحالي');
});
