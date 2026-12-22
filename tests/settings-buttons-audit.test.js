// مراجعة شاشة الإعدادات زر زر (2026-12-18):
// كل زر مربوط بمعالج، وينفذ مهمته كاملة بلا فشل صامت، برسائل عربية
// واضحة، وصلاحية الدور صحيحة. تثبّت إصلاحات المراجعة:
// 1) تعديل الاسم الذاتي (بلا تغيير دخول) كان يتجاهل نتيجة الحفظ.
// 2) تنزيل نسخة سحابية كان يلغي رابط الـ blob فور الضغطة.
// 3) تحديث النسخة كان يزعم «أحدث نسخة» بعد تثبيت عامل جديد بلا متحكم.
// 4) زرّا تنزيل النسخة (Excel/JSON) بلا حارس مدير داخل الدالتين.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('src/app.js');
const cashier = read('src/cashier.js');

const settingsFn = app.slice(app.indexOf('function openSettings(){'));
const modal = settingsFn.slice(settingsFn.indexOf('openModal(`'), settingsFn.indexOf('`);'));
const adminStarts = [...modal.matchAll(/\$\{isAdmin \? `/g)].map(m => m.index);
// نهاية كل منطقة مدير: أول إغلاق ` : '' بعد بدايتها.
const adminEnds = adminStarts.map(start => modal.indexOf('` : ', start));
const inAnyAdminRegion = pos => adminStarts.some((start, i) =>
  pos > start && (adminEnds[i] === -1 || pos < adminEnds[i]));

// قالب الإعدادات: ثلاث مناطق مدير (بطاقة التجريبي + الكتلة الرئيسية
// حتى حقول مفتاح المساعد + كتلة المسح) — وبين المنطقة الثانية
// والثالثة زر فتح المساعد المشترك، وبينهما وبعدهما عناصر مشتركة
// (تثبيت/صحة/مظهر/خروج/مزامنة). التقسيم متعمد 2026-12-22 لفتح
// المساعد للكاشير مع بقاء المفتاح والمسح للمدير فقط.
test('قالب الإعدادات يحوي ثلاث مناطق مدير', () => {
  assert.equal(adminStarts.length, 3);
});

// أزرار المدير فقط — لا تظهر في القالب إلا داخل منطقة مدير.
const ADMIN_ONLY_IDS = [
  'demoEnterSettingsBtn', 'demoExitSettingsBtn',
  's_name', 'saveSettingsBtn', 'saveLogoBtn', 'removeLogoBtn', 'cancelLogoBtn',
  'refreshAppVersionBtn', 'addUserBtn', 'openCustomersSettingsBtn',
  'exportBtn', 'exportBackupJsonBtn', 'weeklyAutoBackupEnabled', 'weeklyBackupNowBtn', 'importFile',
  'createCloudBackupBtn', 'viewBackupsBtn', 'auditLogBtn', 'resetAllBtn'
];
test('أزرار المدير فقط داخل منطقة مدير في قالب الإعدادات', () => {
  for (const id of ADMIN_ONLY_IDS) {
    const pos = modal.indexOf(`id="${id}"`);
    assert.ok(pos !== -1, `الزر ${id} غائب من قالب الإعدادات`);
    assert.ok(inAnyAdminRegion(pos), `الزر ${id} ظاهر لغير المدير`);
  }
});

// أزرار كل الأدوار — تظهر في القالب خارج مناطق المدير.
const SHARED_IDS = ['logoutBtn', 'syncOfflineDirectBtn', 'offlineSalesBtn', 'systemHealthBtn', 'aiOpenAssistantBtn'];
test('أزرار المزامنة والصحة والخروج وفتح المساعد ظاهرة لكل الأدوار', () => {
  for (const id of SHARED_IDS) {
    const pos = modal.indexOf(`id="${id}"`);
    assert.ok(pos !== -1, `الزر ${id} غائب من قالب الإعدادات`);
    assert.ok(!inAnyAdminRegion(pos), `الزر ${id} محجوب عن الكاشير`);
  }
});

// كل زر في القالب مربوط بمعالج نقر (مباشر أو عبر data-theme-choice).
test('كل زر في قالب الإعدادات مربوط بمعالج', () => {
  const ids = [...modal.matchAll(/id="([A-Za-z]+)"/g)].map(m => m[1]);
  const unique = [...new Set(ids)];
  assert.ok(unique.length >= 20, `أزرار قليلة جدًا في القالب: ${unique.length}`);
  for (const id of unique) {
    if (id === 'logoPreviewBox' || id === 'logoPreviewImg' || id === 'logoUpload'
      || id === 'importFile' || id === 'offlineSettingsCount'
      || id === 'settingsProofCard' || id === 'settingsVersionPill'
      || id === 'settingsLastSaveText' || id === 'weeklyBackupStatus' || id === 'usersList') continue;
    assert.ok(
      new RegExp(`getElementById\\(['"]${id}['"]\\)`).test(app + cashier),
      `الزر ${id} بلا معالج`
    );
  }
});

// الإصلاح 1: تعديل الاسم الذاتي يفحص نتيجة الحفظ ويستعيد الاسم عند الفشل.
test('تعديل الاسم الذاتي يفحص الحفظ ويستعيده عند الفشل', () => {
  const handler = settingsFn.slice(
    settingsFn.indexOf("if(!usernameChanged && !newPassword){"),
    settingsFn.indexOf("if(!currentPw){")
  );
  assert.match(handler, /const savedName = await save\('users'\);/);
  assert.match(handler, /if\(!savedName\)\{\s* u\.name = previousName;/);
  assert.match(handler, /تعذر حفظ تعديل الاسم/);
  assert.match(handler, /toast\('تم حفظ التعديلات'\)/);
  assert.match(handler, /logAudit\('تعديل مستخدم'/);
  assert.doesNotMatch(handler, /await save\('users'\);\s*\n\s*closeModal\(\);/);
});

// الإصلاح 2: تنزيل نسخة سحابية — لا إلغاء فوري للرابط، ومهلة ثانية.
test('تنزيل نسخة سحابية يؤجل إلغاء رابط الـ blob', () => {
  const viewer = app.slice(app.indexOf('async function openAutoBackupsViewer(){'));
  const download = viewer.slice(viewer.indexOf("data-dlbackup"), viewer.indexOf("}\n  });", viewer.indexOf("data-dlbackup")));
  assert.match(download, /document\.body\.appendChild\(a\);/);
  assert.match(download, /setTimeout\(\(\) => URL\.revokeObjectURL\(url\), 1000\);/);
  assert.doesNotMatch(download, /URL\.revokeObjectURL\(a\.href\);/);
});

// الإصلاح 3: تحديث النسخة — عامل مثبَّت يعيد التحميل بلا اشتراط متحكم.
test('تحديث النسخة يعيد التحميل عند تثبيت عامل جديد', () => {
  const fn = app.slice(app.indexOf('async function refreshAppVersion(){'));
  const handler = fn.slice(0, fn.indexOf('\n}\n'));
  assert.doesNotMatch(handler, /installing\.state === 'installed' && navigator\.serviceWorker\.controller/);
  assert.match(handler, /if\(installing\.state === 'installed'\)\{\s*clearTimeout\(timer\); resolve\(true\);/);
});

// الإصلاح 4: زرّا تنزيل النسخة بحارس مدير داخل الدالتين.
test('تنزيل النسخة (Excel وJSON) للمدير فقط داخل الدالتين', () => {
  for (const [name, label] of [['exportBackup', 'تنزيل النسخة الاحتياطية للمدير فقط'], ['exportBackupJson', 'تنزيل نسخة الاستعادة للمدير فقط']]) {
    const fn = app.slice(app.indexOf(`async function ${name}(){`));
    const head = fn.slice(0, fn.indexOf('let backup;'));
    assert.match(head, /if\(!currentUser \|\| currentUser\.role !== 'admin'\)/);
    assert.ok(head.includes(label), `${name} بلا رسالة صلاحية عربية`);
  }
});

// حراس صلاحية/تجريبي في بقية مسارات الإعدادات الحساسة.
test('مسارات الإعدادات الحساسة تحمل حارس مدير أو تجريبي', () => {
  assert.match(app, /async function createCloudBackup\(\)\{[\s\S]*?if\(!db \|\| !currentUser \|\| currentUser\.role !== 'admin'\)/);
  assert.match(app, /async function downloadWeeklyBackupNow\(\)\{[\s\S]*?if\(!currentUser \|\| currentUser\.role !== 'admin'\) return;/);
  assert.match(app, /async function pingCloudConnection\(\)\{[\s\S]*?if\(!currentUser \|\| currentUser\.role !== 'admin'\) return;/);
  assert.match(app, /async function enterDemoStore\(\)\{[\s\S]*?if\(!currentUser \|\| currentUser\.role !== 'admin'\)/);
});

// أزرار الصحة: فحص الاتصال ومسح السجل للمدير فقط، وإعادة الفحص للجميع.
test('لوحة الصحة: فحص الاتصال ومسح السجل للمدير فقط', () => {
  const panel = app.slice(app.indexOf('async function openSystemHealth(){'));
  assert.match(panel, /\$\{h\.isAdmin \? '<button class="btn btn-outline btn-block" id="healthPingBtn"/);
  assert.match(panel, /id="healthRefreshBtn"/);
  assert.match(panel, /h\.isAdmin \? `<div class="card">\s*<div class="row between"[^]*healthClearErrorsBtn/s);
});

// المظهر: اختيار اللون يعمل بتفويض عام ويحفظ تلقائيًا.
test('أزرار المظهر مربوطة بتفويض عام وتحفظ في localStorage', () => {
  assert.match(app, /document\.addEventListener\('click', event => \{\s*const button = event\.target\.closest\?\.\('\[data-theme-choice\]'\);/);
  assert.match(app, /localStorage\.setItem\('matgar-theme-v1', chosen\)/);
  assert.match(app, /toast\(`تم تفعيل سمة \$\{THEME_LABELS\[mode\]\}`\)/);
});

// بطاقة إثبات الحفظ: تُسجَّل عند نجاح الحفظ فقط وتُعرض عند فتح الإعدادات.
test('بطاقة إثبات آخر حفظ تُقرأ عند فتح الإعدادات', () => {
  assert.match(settingsFn, /lastSaveEl\.textContent = lastSettingsSaveText\(\);/);
  assert.match(app, /function recordLastSettingsSave\(\)\{[^}]*localStorage\.setItem\(LAST_SETTINGS_SAVE_KEY/s);
});

// تثبيت التطبيق: الزر يظهر فقط عند توفر حدث التثبيت، والمعالج يطلب الإذن.
test('زر تثبيت التطبيق يظهر فقط مع حدث التثبيت ويطلب الإذن', () => {
  assert.match(app, /canPrompt\s*\?\s*'<button class="btn btn-primary btn-block" id="installAppBtn"/);
  assert.match(settingsFn, /if\(!deferredInstallPrompt\) return;/);
  assert.match(settingsFn, /await promptEvent\.prompt\(\);/);
});
