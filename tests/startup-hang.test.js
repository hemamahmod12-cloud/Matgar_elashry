// إصلاح بطء/تعليق الفتح («المنصة تقلت ومش عاوزة تفتح»):
// الفحص الحي رصد شاشة فارغة ~5 ثوانٍ قبل ظهور الدخول، والسبب مثبت
// من مسار التهيئة في src/app.js:
// 1) init() كان يخفي شاشة البداية ثم ينتظر tryRestoreAuthSession()
//    — أثناءه لا بداية ولا دخول ولا تطبيق: صفحة فارغة بعلامة مائية فقط.
// 2) tryRestoreAuthSession() كان ينتظر حدث Auth حتى 2.5 ثانية كاملة
//    لمستخدم غير مسجل (الوعد لا يُحل إلا عند مستخدم موجود)، ثم قراءة
//    سجل المستخدم وتحميل بيانات المحل كاملة بلا أي مهلة — أي تعليق
//    في الشبكة أو Firestore يبقي الصفحة فارغة للأبد.
// 3) قراءتا البداية (أسماء الدخول + المستخدمون المحليون) متتاليتان
//    بمهلة 900ms لكل منهما: حتى 1.8 ثانية قبل أي شاشة.
// الإصلاح: البداية تبقى حتى تظهر شاشة (دخول/تطبيق) مع سطر تحميل،
// والقراءتان بالتوازي، واستعادة الجلسة تُحل عند أول حدث Auth (لا
// شيء أو مستخدم)، وقراءة السجل وتحميل البيانات بمهلة 5/10 ثوانٍ.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const app = read('src/app.js');
const html = read('index.html');

const context = { window: {}, console, TextEncoder, setTimeout, clearTimeout };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const utils = context.window.MatgarUtils;

function initSource() {
  const start = app.indexOf('(async function init(){');
  assert.ok(start >= 0, 'init() غير موجود');
  return app.slice(start);
}

test('شاشة البداية لا تُخفى قبل ظهور شاشة دخول أو تطبيق', () => {
  const init = initSource();
  // لا إخفاء للبداية داخل init قبل الاستعادة
  assert.ok(!init.includes("getElementById('splash').style.display = 'none'"),
    'init ما زال يخفي البداية قبل الاستعادة');
  // الإخفاء عند عرض شاشة فعلية
  assert.match(app, /function showLoginScreen\(\)\{\s*\n\s*document\.getElementById\('splash'\)\.style\.display = 'none'/);
  assert.match(app, /function showApp\(\)\{\s*\n\s*document\.getElementById\('splash'\)\.style\.display = 'none'/);
});

test('شاشة البداية تحمل سطر تحميل واضحًا بدل فراغ', () => {
  assert.match(html, /id="splashLoading"/);
  assert.match(html, /جارٍ فتح المنصة/);
});

test('قراءتا البداية بالتوازي لا متتاليتين', () => {
  const init = initSource();
  assert.match(init, /Promise\.all\(\[/);
  assert.match(init, /loadAuthAliases\(\)/);
  assert.match(init, /loadLocalUsersForLogin\(\)/);
});

test('استعادة الجلسة تُحل عند أول حدث Auth (مستخدم أو لا شيء) لا بعد مهلة كاملة', () => {
  const fn = app.slice(app.indexOf('async function tryRestoreAuthSession'));
  // لا يوجد شرط if(u) يؤخر الحل لمستخدم غير مسجل
  assert.ok(!/onAuthStateChanged\(u => \{ if\(u\)/.test(fn),
    'الاستعادة ما زالت تنتظر مستخدمًا موجودًا');
  assert.match(fn, /onAuthStateChanged\(u => \{ try\{ unsub\(\); \}catch\(_e\)\{\} resolve\(u \|\| null\); \}\)/);
});

test('قراءة سجل المستخدم وتحميل بيانات المحل في الاستعادة بمهلة', () => {
  const fn = app.slice(app.indexOf('async function tryRestoreAuthSession'));
  assert.match(fn, /withTimeout\(\s*\n?\s*MatgarCollections\.collection\('users'\)\.doc\(String\(user\.uid\)\)\.get\(\),\s*\n?\s*5000/);
  assert.match(fn, /withTimeout\(loadAll\(\), 10000/);
});

test('مهلة الاستعادة: وعد معلّق يُرفض خلال المهلة بدل انتظار للأبد', async () => {
  const start = Date.now();
  await assert.rejects(
    utils.withTimeout(new Promise(() => {}), 30, 'انتهت مهلة قراءة سجل المستخدم'),
    (err) => err.code === 'operation-timeout'
  );
  assert.ok(Date.now() - start < 1000);
});

test('مهلة الاستعادة: تحميل بطيء لكنه يُكمل قبل المهلة يمر', async () => {
  const loaded = await utils.withTimeout(
    new Promise((resolve) => setTimeout(() => resolve(['p1']), 20)), 5000, 'مهلة'
  );
  assert.deepEqual(loaded, ['p1']);
});
