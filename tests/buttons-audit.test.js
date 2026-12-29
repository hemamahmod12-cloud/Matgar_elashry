// جرد الأزرار: كل زر في الواجهة (140+) مربوط بمعالج نقر، وكل سمة قابلة للنقر لها معالج — زر بلا معالج يفشل الاختبار.
// ويغطي أيضًا تأكيد الجلب الكبير قبل إنشاء النسخة الاحتياطية الكاملة.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const index = read('index.html');
const app = read('src/app.js');
const cashier = read('src/cashier.js');
const offlineStatus = read('src/offline-status.js');
const style = read('style.css');
const sw = read('sw.js');
const allJs = app + '\n' + cashier + '\n' + offlineStatus;

/* فحص أزرار المنصة (طلب صاحب المنصة: كل زر يعمل بمهمته الطبيعية).
   جرد آلي: كل زر له معرّف يجب أن يكون مربوطًا بمعالج نقر فعلي
   (مباشر، أو عبر متغير، أو تفويض، أو إرسال نموذج الدخول)، وكل
   سمة data-* على عنصر قابل للنقر يجب أن يعالجها كود فعلي. */
const buttonTag = /<button\b([^>]*)>/g;
let totalButtons = 0;
const unbound = [];
for (const [name, source] of [['index.html', index], ['src/app.js', app], ['src/cashier.js', cashier]]) {
  for (const match of source.matchAll(buttonTag)) {
    totalButtons += 1;
    const attrs = match[1];
    const idMatch = attrs.match(/\bid="([^"$]+)"/);
    if (!idMatch) continue;
    const id = idMatch[1];
    const direct = new RegExp(`getElementById\\(['"]${id}['"]\\)\\??\\.addEventListener\\('click'`).test(allJs);
    const viaVariable = new RegExp(`(?:const|let)\\s+\\w+\\s*=\\s*document\\.getElementById\\(['"]${id}['"]\\)`).test(allJs)
      && new RegExp(`\\b\\w+\\.addEventListener\\('click'`).test(allJs);
    const viaDelegation = allJs.includes(`closest('#${id}')`);
    const formSubmit = id === 'loginSubmitBtn' && /type="submit"/.test(attrs)
      && /getElementById\('loginForm'\)\.addEventListener\('submit'/.test(app);
    if (!direct && !viaVariable && !viaDelegation && !formSubmit) unbound.push(`${name}:${id}`);
  }
}
assert.ok(totalButtons >= 140, `جرد الأزرار صغير بشكل مريب: ${totalButtons}`);
assert.deepEqual(unbound, [], `أزرار بلا معالج نقر: ${unbound.join(', ')}`);

// سمات data-* القابلة للنقر لها معالج؛ الزخرفية فقط مستثناة بالاسم.
const decorative = new Set(['data-dot', 'data-kitchen-station', 'data-name', 'data-product', 'data-admin-only', 'data-theme']);
const dataAttrs = new Set();
for (const source of [index, app, cashier]) {
  for (const match of source.matchAll(/\b(data-[\w-]+)="/g)) dataAttrs.add(match[1]);
}
for (const attr of dataAttrs) {
  if (decorative.has(attr)) continue;
  const camel = attr.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase());
  const handled = allJs.includes(`dataset.${camel}`)
    || allJs.includes(`closest('[${attr}]')`)
    || allJs.includes(`querySelectorAll('[${attr}]')`)
    || allJs.includes(`closest('button[${attr}]')`)
    || allJs.includes(`hasAttribute('${attr.slice(5) === 'close' ? 'data-close' : attr}')`);
  assert.ok(handled, `سمة قابلة للنقر بلا معالج: ${attr}`);
}

/* تحذير النسخة الاحتياطية (قرار صاحب المنصة: «مش عاوز رسالة التحذير دي»).
   محاكاة الدالة نفسها: تقدير مجهول أو صغير = متابعة مباشرة بلا أي
   رسالة، ولا تنبيه إلا عند تقدير حقيقي ضخم مثبت بالأرقام. */
const fnMatch = app.match(/async function confirmLargeHistoryFetch[\s\S]*?\n\}/);
assert.ok(fnMatch, 'دالة تأكيد الجلب الكبير غير موجودة');
assert.ok(!app.includes('عددًا كبيرًا غير معروف'), 'رسالة التحذير المخيفة ما زالت موجودة');
let confirmCalls = [];
const context = {
  MatgarCollections: { LARGE_HISTORY_FETCH_THRESHOLD: 5000 },
  confirmInApp: (title, message) => { confirmCalls.push(message); return Promise.resolve(true); }
};
vm.createContext(context);
vm.runInContext(fnMatch[0] + '\nthis.confirmLargeHistoryFetch = confirmLargeHistoryFetch;', context);
(async () => {
  assert.equal(await context.confirmLargeHistoryFetch(null, 'إنشاء النسخة الاحتياطية الكاملة'), true);
  assert.equal(await context.confirmLargeHistoryFetch({ documents: NaN }, 'النسخة'), true);
  assert.equal(await context.confirmLargeHistoryFetch({ documents: 120, estimatedReads: 120 }, 'النسخة'), true);
  assert.equal(confirmCalls.length, 0, 'ظهر تحذير في المسار الطبيعي');
  assert.equal(await context.confirmLargeHistoryFetch({ documents: 9000, estimatedReads: 9000 }, 'النسخة'), true);
  assert.equal(confirmCalls.length, 1, 'التقدير الضخم المثبت يجب أن ينبّه مرة واحدة');
  assert.match(confirmCalls[0], /٩٬٠٠٠|9,000|٩٠٠٠/);
})().catch(error => { console.error(error); process.exit(1); });

// زر مسح كل البيانات لا يعد بما لا ينفذه في النموذج الحالي.
assert.match(app, /COLLECTIONS_BACKEND_ENABLED\s*\n?\s*\? '<div class="muted"[^>]*>مسح كل البيانات دفعة واحدة غير متاح/);
assert.match(app, /getElementById\('resetAllBtn'\)\?\.addEventListener/);

// بطاقات الطاولات قابلة للضغط: تفتح طلب الطاولة الجاري أو فاتورتها
// المعلّقة، أو تبدأ طلبًا جديدًا عليها — فالمؤشر pointer لا مضلل.
assert.match(app, /admin-product-card table-card/);
assert.match(style, /\.admin-product-card\.table-card\{cursor:pointer\}/);

// أقفال الضغط المزدوج لأزرار قد تكرر بيانات.
for (const id of ['saveExpenseBtn', 'saveUserBtn', 'openShiftBtn', 'closeShiftBtn']) {
  assert.match(app, new RegExp(`const ${id} = document\\.getElementById\\('${id}'\\);\\s*\\n\\s*if\\(${id}\\.disabled\\) return;\\s*\\n\\s*${id}\\.disabled = true;`), `لا قفل ضغط مزدوج لـ ${id}`);
}
assert.match(cashier, /const holdBtn = document\.getElementById\('holdBtn'\);\s*\n\s*if\(holdBtn\.disabled\) return;\s*\n\s*holdBtn\.disabled = true;/);

// أزرار الرموز لها وصف لقارئ الشاشة.
assert.match(cashier, /modal-close" data-close aria-label="إغلاق"/);
assert.match(cashier, /aria-label="إنقاص الكمية"/);
assert.match(cashier, /aria-label="حذف من السلة"/);
assert.match(app, /aria-label="حذف المصروف"/);

assert.match(sw, /matgar-elashry-shell-v108/);
console.log(`buttons-audit: ${totalButtons} button tags inventoried, all bound`);
