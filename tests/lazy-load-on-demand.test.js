/* تحميل عند الطلب لتخفيف الفتح البارد (2026-12-23، شكوى «المنصه تقيله»):
   المشكلة المقاسة: كل فتح بارد كان يفسّر 1,062,652 بايت كود محلي في
   12 ملفًا (app.js وحده ~491KB) قبل أي تفاعل، رغم أن 3 ملفات
   (طباعة 16KB + تجريبي 21KB + مساعد 29KB = 66,906 بايت) لا تُستخدم
   إلا عند الطباعة/التجريبي/المساعد. الإصلاح: loadScriptOnce في
   MatgarUtils (وعد واحد لكل مسار + مهلة + إعادة محاولة بعد الفشل)،
   والملفات الثلاثة تُحمَّل عند أول استخدام. ملاحظة صريحة: السلك
   مضغوط أصلًا (gzip — app.js 491KB تصبح 128KB)، فالتوفير هنا في
   التحليل والتنفيذ لا في النقل؛ والضغط الكامل (minify ‎-47% مقاسًا
   في /tmp) يحتاج خطوة بناء وتحققًا حيًا من المتصفح ولم يُطبَّق هنا.
   اختبارات محلية فقط — لا تحقق حي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const indexSrc = read('index.html');
const sharedSrc = read('src/shared-utils.js');

function loadUtils() {
  const context = { console, setTimeout, clearTimeout };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(sharedSrc, context);
  return context.window.MatgarUtils;
}

// مستند وهمي: إنشاء وسم سكربت، والاختبار يتحكم في onload/onerror.
function fakeDocument() {
  const scripts = [];
  const head = {
    children: [],
    appendChild(script) { this.children.push(script); scripts.push(script); return script; }
  };
  return {
    scripts, head,
    createElement(tag) {
      assert.equal(tag, 'script');
      const el = { tag, src: '', removed: false, onload: null, onerror: null, remove() { this.removed = true; } };
      return el;
    }
  };
}

/* ---------- loadScriptOnce: سلوك المحمّل ---------- */

test('المحمّل: تحميل ناجح يعيد true ويستخدم وسمًا واحدًا', async () => {
  const U = loadUtils();
  const doc = fakeDocument();
  const promise = U.loadScriptOnce('src/demo-store.js', doc, 1000);
  assert.equal(doc.scripts.length, 1);
  assert.equal(doc.scripts[0].src, 'src/demo-store.js');
  doc.scripts[0].onload();
  assert.equal(await promise, true);
});

test('المحمّل: استدعاء ثانٍ أثناء التحميل يعيد نفس الوعد بلا وسم جديد', async () => {
  const U = loadUtils();
  const doc = fakeDocument();
  const first = U.loadScriptOnce('src/ai-assistant.js', doc, 1000);
  const second = U.loadScriptOnce('src/ai-assistant.js', doc, 1000);
  assert.strictEqual(second, first, 'وعد واحد لكل مسار');
  assert.equal(doc.scripts.length, 1, 'وسم واحد فقط');
  doc.scripts[0].onload();
  assert.equal(await first, true);
  // بعد النجاح: استدعاء ثالث يعيد الوعد المحلول نفسه بلا وسم جديد.
  assert.strictEqual(U.loadScriptOnce('src/ai-assistant.js', doc, 1000), first);
  assert.equal(doc.scripts.length, 1);
});

test('المحمّل: خطأ تحميل يزيل الوسم ويسمح بإعادة المحاولة', async () => {
  const U = loadUtils();
  const doc = fakeDocument();
  const failing = U.loadScriptOnce('src/thermal-print.js', doc, 1000);
  const el = doc.scripts[0];
  el.onerror();
  await assert.rejects(() => failing, /تعذر تحميل السكربت/);
  assert.equal(el.removed, true, 'الوسم الفاشل يُزال');
  const retry = U.loadScriptOnce('src/thermal-print.js', doc, 1000);
  assert.notStrictEqual(retry, failing, 'إعادة المحاولة وعد جديد');
  assert.equal(doc.scripts.length, 2, 'وسم جديد للمحاولة');
  doc.scripts[1].onload();
  assert.equal(await retry, true);
});

test('المحمّل: مهلة قصيرة ترفض وتزيل الوسم وتسمح بإعادة المحاولة', async () => {
  const U = loadUtils();
  const doc = fakeDocument();
  const slow = U.loadScriptOnce('src/x.js', doc, 15);
  await assert.rejects(() => slow, /انتهت مهلة تحميل السكربت/);
  assert.equal(doc.scripts[0].removed, true);
  const retry = U.loadScriptOnce('src/x.js', doc, 1000);
  assert.equal(doc.scripts.length, 2);
  doc.scripts[1].onload();
  assert.equal(await retry, true);
});

test('المحمّل: بلا مستند يرفض فورًا بلا وسم', async () => {
  const U = loadUtils();
  await assert.rejects(() => U.loadScriptOnce('src/x.js', null, 1000), /script-load-no-document/);
  await assert.rejects(() => U.loadScriptOnce('src/x.js', {}, 1000), /script-load-no-document/);
});

/* ---------- التوصيل: الملفات الثلاثة عند الطلب فقط ---------- */

test('الفتح البارد: لا وسوم script حرصة للملفات الثلاثة في index.html', () => {
  for (const file of ['src/thermal-print.min.js', 'src/demo-store.min.js', 'src/ai-assistant.min.js']) {
    assert.doesNotMatch(indexSrc, new RegExp(`<script[^>]*src="${file.replace(/\//g, '\\/')}"`), `${file} ما زال يُحمَّل عند الفتح`);
  }
  // 8 وسوم محلية مؤجلة + app.js كوحدة = 9 ملفات حرصة بدل 12.
  const localScripts = indexSrc.match(/<script[^>]*src="src\/[^"]+\.js"/g) || [];
  assert.equal(localScripts.length, 9, `ملفات حرصة: ${localScripts.length} بدل 9`);
});

test('الفتح البارد: الحجم الحريص أقل من قبل التخفيف (سقف لا رقم ثابت)', () => {
  const eager = ['src/shared-utils.min.js', 'src/data-schema.min.js', 'src/performance-metrics.min.js',
    'src/sale-calculator.min.js', 'src/store-repository.min.js', 'src/collections-repository.min.js',
    'src/offline-queue.min.js', 'src/offline-status.min.js', 'src/app.min.js'];
  const total = eager.reduce((n, f) => n + fs.statSync(path.join(root, f)).size, 0);
  // كان 995,746 لحظة التخفيف وقبلها 1,062,652؛ الرقم الثابت كان
  // ينكسر مع أي إصلاح عميل، فالثابت الحقيقي: الحريص تحت سقف ما
  // قبل التخفيف، والمؤجل خارج الفتح البارد فعلًا.
  assert.ok(total < 700000, `الحجم الحريص: ${total} تجاوز سقف ما قبل التخفيف`);
  const lazy = ['src/thermal-print.js', 'src/demo-store.js', 'src/ai-assistant.js']
    .reduce((n, f) => n + fs.statSync(path.join(root, f)).size, 0);
  assert.ok(lazy > 0, 'الملفات المؤجلة موجودة وخارج الحريص');
  // كل وسم حرص في index.html من القائمة الحرصة فقط.
  for (const file of eager) assert.ok(indexSrc.includes(`src="${file}"`), `${file} غائب من الفتح البارد`);
});

test('التوصيل: التجريبي والمساعد يُحمَّلان عند الدخول لا عند الفتح', () => {
  assert.match(appSrc, /async function ensureDemoStore\(\)\{/);
  assert.match(appSrc, /loadScriptOnce\('src\/demo-store\.js'\)/);
  assert.match(appSrc, /if\(!\(await ensureDemoStore\(\)\)\) return;/);
  assert.match(appSrc, /async function ensureAiAssistant\(\)\{/);
  assert.match(appSrc, /loadScriptOnce\('src\/ai-assistant\.js'\)/);
  assert.match(appSrc, /if\(!\(await ensureAiAssistant\(\)\)\) return;/);
  // حارس الصلاحية قبل التحميل: كاشير لا يصل للتجريبي أصلًا.
  const enter = appSrc.slice(appSrc.indexOf('async function enterDemoStore()'), appSrc.indexOf('function exitDemoStore()'));
  assert.ok(enter.indexOf("currentUser.role !== 'admin'") < enter.indexOf('ensureDemoStore'), 'رفض الكاشير قبل التحميل');
});

test('التوصيل: الطباعة تُحمَّل عند أول طباعة، والإعدادات تقرأ بأمان قبلها', () => {
  assert.match(cashierSrc, /function ensurePrintModule\(silent\)\{/);
  assert.match(cashierSrc, /loadScriptOnce\('src\/thermal-print\.js'\)/);
  assert.match(cashierSrc, /if\(!window\.MatgarPrint\)\{ ensurePrintModule\(\)\.then\(ok => \{ if\(ok\) doPrintSale\(sale\); \}\); return; \}/);
  assert.match(cashierSrc, /if\(!window\.MatgarPrint\)\{ ensurePrintModule\(\)\.then\(ok => \{ if\(ok\) printKitchenTicket\(sale\); \}\); return; \}/);
  // الإعدادات لا تنكسر قبل تحميل المكوّن: بديل محلي بنفس التطبيع.
  assert.match(appSrc, /function normalizePrintSettings\(input\)\{/);
  assert.match(appSrc, /if\(window\.MatgarPrint\) return MatgarPrint\.normalizeSettings\(input\);/);
  assert.doesNotMatch(appSrc, /MatgarPrint\.normalizeSettings\(state\.settings\)/);
  assert.doesNotMatch(appSrc, /MatgarPrint\.normalizeSettings\(\{/);
});

test('التوصيل: التخزين المسبق في SW ما زال يشمل الملفات الثلاثة (أوفلاين)', () => {
  const sw = read('sw.js');
  for (const file of ['./src/thermal-print.min.js', './src/demo-store.min.js', './src/ai-assistant.min.js']) {
    assert.ok(sw.includes(`'${file}'`), `${file} غائب من تخزين SW المسبق`);
  }
  assert.match(sw, /matgar-elashry-shell-v75/);
});
