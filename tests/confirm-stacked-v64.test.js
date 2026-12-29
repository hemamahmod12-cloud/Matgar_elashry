// v64: بقي 22 موضع confirm/prompt أصليًا بعد v62 (حذف صنف/عميل/
// مستخدم/مصروف، مرتجع، جرد، استيراد، استعادة، مسح كامل، فاتورة
// معلّقة...). الحوار الأصلي لا يظهر لبعض المتصفحات/الأدوات فيبدو
// الزر معطّلًا (ثبت حيًا v61). لم تُرحَّل قبلًا لأن confirmInApp كان
// يستبدل محتوى النافذة الوحيدة فيدمر نموذجًا مفتوحًا تحته (نموذج
// الصنف). الآن طبقة مكدّسة فوق أي نافذة بلا مساس بما تحتها.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const app = read('src/app.js');
const cashier = read('src/cashier.js');
const css = read('style.css');

test('لا confirm/prompt أصلي متبقٍ في app/cashier', () => {
  for (const [name, src] of [['app', app], ['cashier', cashier]]) {
    const hits = src.split('\n')
      .map((line, i) => [i + 1, line])
      .filter(([, line]) => /(?<![\w.])confirm\(|(?<![\w.])prompt\(/.test(line)
        && !/confirmInApp|promptInApp/.test(line));
    assert.deepEqual(hits, [], `${name}: ${JSON.stringify(hits)}`);
  }
});

test('confirmInApp طبقة مكدّسة لا تستبدل النافذة تحتها', () => {
  const start = app.indexOf('function confirmOverlay');
  assert.ok(start >= 0);
  const body = app.slice(start, app.indexOf('\nasync function normalizeRecordsFlow', start));
  assert.match(body, /confirmOverlay/);
  assert.doesNotMatch(body, /openModal\(/);
  assert.doesNotMatch(body, /closeModal\(\)/);
  // إغلاق بالخلفية/Escape يحسم كإلغاء حتى لا يعلق التدفق
  assert.match(body, /Escape/);
  // طبقة فوق النافذة (z-index النافذة 60)
  assert.match(css, /\.confirm-overlay\{[^}]*z-index:7\d/);
});

test('promptInApp موجود ومصدَّر للكاشير مع confirmInApp', () => {
  assert.match(app, /function promptInApp\(/);
  assert.match(app, /export \{[^}]*confirmInApp[^}]*promptInApp/);
  assert.match(cashier, /confirmInApp, promptInApp[^}]*\} from '\.\/app\.js'/);
});

test('مواضع خطرة رحّلت: مسح كامل بكلمة تأكيد، استعادة، حذف مستخدم', () => {
  assert.match(app, /await promptInApp\('مسح كل البيانات'/);
  assert.match(app, /await confirmInApp\('استعادة النسخة الاحتياطية'/);
  assert.match(app, /await confirmInApp\('حذف مستخدم'/);
  // نموذج الصنف: سعر صفر/خسارة وفئة جديدة بلا تدمير النموذج
  assert.match(app, /await confirmInApp\('سعر البيع صفر'/);
  assert.match(app, /await promptInApp\('فئة جديدة'/);
});

test('الكاش v64', () => {
  assert.match(read('sw.js'), /matgar-elashry-shell-v107/);
});

test('أساس: لا دفعة كتابة Firestore بلا مهلة (تعليق صامت)', () => {
  const repo = read('src/collections-repository.js');
  assert.doesNotMatch(repo, /await (?:settings)?[Bb]atch\.commit\(\);/);
  assert.match(repo, /function commitBatch\(batch\)/);
  assert.match(repo, /انتهت مهلة حفظ البيانات/);
});
