// v62: أزرار «تسليم القديم» وإغلاق ورديات الغير ومسح سجل الأخطاء
// كانت تستخدم حوار المتصفح الأصلي confirm الذي لا يظهر لبعض
// المتصفحات/الأدوات فيبدو الزر معطّلًا (ثبت حيًا 2026-12-20 على
// v61: ضغطات المتصفح لم تُظهر تأكيدًا). الآن تأكيد داخل المنصة.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const app = read('src/app.js');

function fnBody(name){
  const start = app.indexOf(`async function ${name}`);
  assert.ok(start >= 0, name);
  const next = app.indexOf('\nasync function ', start + 10);
  const nextFn = app.indexOf('\nfunction ', start + 10);
  const ends = [next, nextFn].filter(i => i > start);
  return app.slice(start, ends.length ? Math.min(...ends) : undefined);
}

test('تسليم القديم: تأكيد داخل المنصة لا confirm أصلي', () => {
  const body = fnBody('serveStaleKitchenOrders');
  assert.match(body, /await confirmInApp\('تسليم طلبات المطبخ القديمة'/);
  assert.doesNotMatch(body, /(?<!InApp\()confirm\(/);
  // بيانات قديمة: فاتورة بلا invoiceNo تظهر «—» لا تنهار
  assert.match(body, /invoiceNo \?\? '—'/);
});

test('إغلاق وردية الغير: تأكيد داخل المنصة والإلغاء يعيد اللوحة', () => {
  const body = fnBody('closeOtherCashierShift');
  assert.match(body, /await confirmInApp\('إغلاق وردية كاشير آخر'/);
  assert.doesNotMatch(body, /(?<!InApp\()confirm\(/);
  assert.match(body, /afterClose\(\)/);
  // وردية قديمة بلا openedByName لا تنهار
  assert.match(body, /openedByName \|\| ''/);
});

test('مسح سجل الأخطاء: تأكيد داخل المنصة', () => {
  const i = app.indexOf("getElementById('healthClearErrorsBtn')");
  const seg = app.slice(i, i + 600);
  assert.match(seg, /await confirmInApp\('مسح سجل الأخطاء'/);
  assert.doesNotMatch(seg, /(?<!InApp\()confirm\(/);
});

test('الكاش v62', () => {
  assert.match(read('sw.js'), /matgar-elashry-shell-v103/);
});
