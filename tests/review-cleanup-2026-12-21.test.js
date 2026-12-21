/* مراجعة وتنظيف 2026-12-21 (فرع review-cleanup-2026-12-21، بلا رفع):
   1) زر الدخول كان لا يُعطَّل أثناء المحاولة — نقر مزدوج = محاولتان.
   2) مسارات البيع/الاسترجاع/النسخ السحابي/حفظ الإعدادات كانت تنتظر
      Firestore بلا مهلة — شبكة معلّقة تجمّد العملية بلا رسالة
      (نفس فئة «المنصة بتقف» v63/v64). إعادة المحاولة آمنة بالمعرّفات
      الثابتة، ورسالة المهلة ليست خطأ مزامنة دائمًا فلا تموت فاتورة
      أوفلاين قديمة بسببها.
   3) كود ميت محذوف بعد التحقق من غياب أي مرجع: fetchOlderHistory
      وfetchMovesBetween وcanRetry وIMMUTABLE_COLLECTIONS وreset.
      wipeTestData حُذفت 2026-12-21 بقرار صاحب المنصة — المسح عند
      الحاجة من Firebase Console فقط، لا من المتصفح. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('دخول: الزر يُعطَّل أثناء المحاولة ويُستعاد في finally', () => {
  const app = read('src/app.js');
  assert.match(app, /async function handleLoginSubmit\(event\)/);
  const wrapper = app.slice(app.indexOf("document.getElementById('loginForm').addEventListener('submit'"));
  assert.match(wrapper, /if\(btn\.disabled\) return;/);
  assert.match(wrapper, /btn\.disabled = true;/);
  assert.match(wrapper, /btn\.textContent = 'جاري الدخول\.\.\.';/);
  assert.match(wrapper, /\}finally\{\s*\n\s*btn\.disabled = false;\s*\n\s*btn\.textContent = originalText;/);
});

test('بيع واسترجاع: إنشاء الطلب وتنفيذه بمهلة صريحة', () => {
  const cashier = read('src/cashier.js');
  assert.match(cashier, /MatgarUtils\.withTimeout\(MatgarCollections\.createSaleRequest\(/);
  assert.match(cashier, /MatgarUtils\.withTimeout\(MatgarCollections\.processSaleRequest\(requestId\)/);
  const app = read('src/app.js');
  assert.match(app, /MatgarUtils\.withTimeout\(MatgarCollections\.createReturnRequest\(/);
  assert.match(app, /MatgarUtils\.withTimeout\(MatgarCollections\.processReturnRequest\(requestId\)/);
});

test('نسخ سحابي وحفظ إعدادات: لا انتظار بلا مهلة', () => {
  const app = read('src/app.js');
  assert.match(app, /MatgarUtils\.withTimeout\(backupsCollection\(\)\.add\(backup\), 30000,/);
  const repo = read('src/collections-repository.js');
  assert.match(repo, /const snap = await withTimeout\(ref\.get\(\), 30000,/);
  assert.doesNotMatch(repo, /await ref\.set\(data, \{ merge: true \}\);/);
});

test('مهلة معلّقة ترفض برسالة عربية وليست خطأ مزامنة دائمًا', async () => {
  const timers = [];
  const context = {
    console,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    window: {}
  };
  context.window.setTimeout = context.setTimeout;
  context.window.clearTimeout = context.clearTimeout;
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  const utils = context.window.MatgarUtils;
  const hung = new Promise(() => {}); // شبكة معلّقة: لا نجاح ولا فشل
  const pending = utils.withTimeout(hung, 20000,
    'انتهت مهلة حفظ الفاتورة — تحقق من الاتصال وحاول مرة أخرى، لن يتكرر البيع');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 20000);
  timers[0].fn();
  await assert.rejects(pending, /انتهت مهلة حفظ الفاتورة/);
  // فاتورة أوفلاين قديمة لا تموت نهائيًا بسبب مهلة شبكة.
  assert.equal(utils.isPermanentSyncError(
    'انتهت مهلة حفظ الفاتورة — تحقق من الاتصال وحاول مرة أخرى، لن يتكرر البيع'), false);
  assert.equal(utils.isPermanentSyncError(
    'انتهت مهلة إنشاء طلب البيع — تحقق من الاتصال وحاول مرة أخرى'), false);
});

test('كود ميت محذوف، وwipeTestData محذوفة (قرار صاحب المنصة)', () => {
  const repo = read('src/collections-repository.js');
  assert.doesNotMatch(repo, /fetchOlderHistory|fetchMovesBetween/);
  assert.doesNotMatch(repo, /wipeTestData/);
  assert.doesNotMatch(repo, /مسح بيانات التجربة للمدير فقط/);
  assert.doesNotMatch(read('src/offline-queue.js'), /canRetry/);
  assert.doesNotMatch(read('src/data-schema.js'), /IMMUTABLE_COLLECTIONS/);
  assert.doesNotMatch(read('src/performance-metrics.js'), /function reset/);
  assert.doesNotMatch(read('index.html'), /application-version/);
});
