/* خطوة 5 (بند 15): مسح بيانات الجهاز عند الخروج.
   كاش Firestore/IndexedDB ومحادثة المساعد ونيات الطباعة كانت تبقى
   بعد الخروج على جهاز مشترك (بيانات مدير/عملاء من devtools).
   الآن: الخروج يمسح المحادثة (كل المستخدمين) والطباعة ومفتاح
   Gemini وآخر خطأ بيع، وزر «مسح بيانات الجهاز» في الإعدادات يمسح
   كاش Firestore وIndexedDB المحلي — بعد عدّ طابور الأوفلاين
   وتحذير صريح بالعدد، وفشل قراءة الطابور يمنع المسح.
   ما يبقى عمدًا: السمة/اللغة، قفل محاولات الدخول (مسحه يهزم
   القفل)، عدّاد استخدام المساعد (مسحه يصفّر الحد اليومي)، ربط
   اسم المستخدم ببريده (مسحه قد يعطّل الدخول)، كاش قشرة SW
   (كود فقط بلا بيانات)، وطابور الأوفلاين نفسه حتى تأكيد صريح. */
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
const appSrc = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');

// مفاتيح جهاز حقيقي قديم: محادثات أكثر من مستخدم، طباعة، مفتاح،
// وجلسة أوفلاين وسلة محفوظة وبقايا تشغيل يجب أن تبقى عند الخروج.
const LEGACY_KEYS = [
  'matgar-ai-chat-v1-manager1', 'matgar-ai-chat-v1-cashier2', 'matgar-ai-chat-v1-guest',
  'matgar-pending-print-v1', 'matgar-gemini-key-v1', 'matgar-gemini-key-meta-v1',
  'matgar-last-sale-error', 'matgar-offline-session-v2', 'matgar-stashed-cart-v1',
  'matgar-health-errors-v1', 'matgar-health-success-v1', 'matgar-last-settings-save-v1',
  'matgar-pending-online-sale-v1',
  'matgar-theme-v1', 'matgarWelcomeLanguage', 'loginAttempts_manager1',
  'matgar-gemini-usage-v1', 'matgar-auth-aliases-v1', 'matgar-auth-email:manager1',
  'matgar-last-online-use', 'matgar-last-cloud-sync-v1', 'matgar-weekly-backup-v1',
  'matgar-cloud-backup-v1', 'matgar-monthly-summary-seen-v1', 'matgar-tab-live-abc'
];

test('الخروج يمسح محادثة كل المستخدمين والطباعة والمفتاح وآخر خطأ بيع فقط', () => {
  const clear = MatgarUtils.localKeysToClearOnLogout(LEGACY_KEYS);
  assert.deepEqual([...clear].sort(), [
    'matgar-ai-chat-v1-cashier2', 'matgar-ai-chat-v1-guest', 'matgar-ai-chat-v1-manager1',
    'matgar-gemini-key-v1', 'matgar-last-sale-error', 'matgar-pending-print-v1'
  ].sort());
  // سلوك فعلي على مخزن قديم: الباقي لا يُمس (جلسة أوفلاين/سلة/قفل دخول).
  const store = new Map(LEGACY_KEYS.map(k => [k, 'x']));
  clear.forEach(k => store.delete(k));
  for (const kept of ['matgar-offline-session-v2', 'matgar-stashed-cart-v1',
    'loginAttempts_manager1', 'matgar-gemini-usage-v1', 'matgar-theme-v1']) {
    assert.ok(store.has(kept), kept + ' يجب أن يبقى عند الخروج');
  }
});

test('مسح الجهاز أوسع: جلسة أوفلاين وسلة وصحة وبصمة مفتاح، ويبقي ما يعطّل الدخول/القفل', () => {
  const clear = MatgarUtils.localKeysToClearOnDeviceWipe(LEGACY_KEYS);
  for (const gone of ['matgar-ai-chat-v1-manager1', 'matgar-pending-print-v1',
    'matgar-gemini-key-v1', 'matgar-gemini-key-meta-v1', 'matgar-last-sale-error',
    'matgar-offline-session-v2', 'matgar-stashed-cart-v1', 'matgar-health-errors-v1',
    'matgar-health-success-v1', 'matgar-last-settings-save-v1',
    'matgar-pending-online-sale-v1']) {
    assert.ok(clear.includes(gone), gone + ' يجب أن يُمسح بمسح الجهاز');
  }
  for (const kept of ['matgar-theme-v1', 'matgarWelcomeLanguage', 'loginAttempts_manager1',
    'matgar-gemini-usage-v1', 'matgar-auth-aliases-v1', 'matgar-auth-email:manager1',
    'matgar-last-online-use', 'matgar-weekly-backup-v1']) {
    assert.ok(!clear.includes(kept), kept + ' يبقى عمدًا وموثقًا');
  }
});

test('عدّ الطابور غير المزامن: القديم بلا حالة والفاشل يُحسبان، والمنتهي لا', () => {
  const records = [
    { clientOperationId: 'a' },                              // قديم بلا حالة
    { clientOperationId: 'b', status: 'pending' },
    { clientOperationId: 'c', status: 'syncing' },
    { clientOperationId: 'd', status: 'failed' },            // فاشل = لم يُزامن
    { clientOperationId: 'e', status: 'weird' },             // مجهول = يُحسب احتياطًا
    { clientOperationId: 'f', status: 'done' },
    { clientOperationId: 'g', status: 'synced' },
    { clientOperationId: 'h', status: 'completed' },
    null, 'نص'
  ];
  const unsynced = MatgarUtils.unsyncedQueueRecords(records);
  assert.deepEqual(unsynced.map(r => r.clientOperationId), ['a', 'b', 'c', 'd', 'e']);
  assert.equal(MatgarUtils.unsyncedQueueRecords(null).length, 0);
});

test('تحذير المسح: العدد صريح عند وجود طابور، وبلا طابور لا ادعاء فقد', () => {
  const withQueue = MatgarUtils.deviceWipeWarning(3, true);
  assert.ok(withQueue.includes('3'), 'العدد نفسه في التحذير');
  assert.ok(/تُفقد|ستُفقد|فقد/.test(withQueue), 'فقد صريح لا تلميح');
  const noQueue = MatgarUtils.deviceWipeWarning(0, true);
  assert.ok(!noQueue.includes('عملية غير مزامنة'), 'لا تحذير طابور بلا طابور');
  assert.ok(noQueue.includes('إنترنت'), 'الدخول التالي يحتاج إنترنت بعد المسح');
  assert.ok(MatgarUtils.deviceWipeWarning(0, false).includes('دون إنترنت'),
    'المسح دون اتصال يُعلن');
});

// ربط واجهة لا يمكن تشغيله في vm (درس 5): فحص ترتيب/وجود فقط،
// والسلوك نفسه مثبت بالدوال النقية أعلاه.
test('ربط: الخروج يستدعي المسح، والزر مربوط، والعدّ قبل التأكيد والمسح بعده', () => {
  const logoutAt = appSrc.indexOf('function logout(reason)');
  const logoutBody = appSrc.slice(logoutAt, appSrc.indexOf('\n}\n', logoutAt));
  assert.ok(logoutBody.includes('clearSensitiveLocalDataOnLogout()'),
    'logout يمسح المحادثة/الطباعة');
  assert.ok(appSrc.includes('id="wipeDeviceDataBtn"'), 'زر مسح بيانات الجهاز في الإعدادات');
  assert.ok(/getElementById\('wipeDeviceDataBtn'\)\?\.addEventListener\('click', wipeDeviceData\)/
    .test(appSrc), 'الزر مربوط بمعالج');
  const wipeAt = appSrc.indexOf('async function wipeDeviceData()');
  assert.ok(wipeAt > 0, 'دالة المسح موجودة');
  const wipeBody = appSrc.slice(wipeAt, appSrc.indexOf('\n}\n', wipeAt));
  const listAt = wipeBody.indexOf('MatgarOfflineQueue.list()');
  const confirmAt = wipeBody.indexOf('confirmInApp(');
  const clearAt = wipeBody.indexOf('clearPersistence()');
  assert.ok(listAt > 0 && confirmAt > listAt, 'عدّ الطابور قبل التأكيد');
  assert.ok(clearAt > confirmAt, 'مسح كاش Firestore بعد التأكيد فقط');
  assert.ok(/catch[\s\S]{0,200}لم يُمسح شيء/.test(wipeBody),
    'فشل قراءة الطابور يمنع المسح برسالة صريحة');
});
