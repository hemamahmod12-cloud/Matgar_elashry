/* التحميل الكسول لمكتبة Excel (2026-12-21، شكوى «المنصة تقيلة»):
   - xlsx.full.min.js (882KB) ليس في التحميل الأولي للصفحة (لا وسم script
     في index.html) ولا في التخزين المسبق للـ SW — يُحمَّل عند أول
     استيراد Excel فقط عبر ensureXlsx، ومعالج fetch يخزّنه وقتها.
   - التصدير أصلًا لا يحتاج المكتبة: يستخدم المولّد اليدوي buildStyledXlsx.
   - ensureXlsx: رحلة واحدة للاستدعاءات المتزامنة، مهلة 20 ثانية،
     ورسالة عربية عند الفشل، وإعادة المحاولة ممكنة بعد أي فشل. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const swSrc = read('sw.js');
const appSrc = read('src/app.js');
const indexSrc = read('index.html');

/* ---------- مصدر: لا تحميل أولي ---------- */

test('xlsx ليس في التحميل الأولي ولا في التخزين المسبق', () => {
  assert.ok(!indexSrc.includes('xlsx.full.min.js'),
    'index.html بلا وسم script لمكتبة xlsx');
  const precache = swSrc.slice(0, swSrc.indexOf('const THIRD_PARTY_SHELL'));
  assert.ok(!precache.includes('xlsx.full.min.js'),
    'xlsx.full.min.js ليس في CORE_SHELL ولا SAME_ORIGIN_SHELL');
  assert.ok(fs.existsSync(path.join(root, 'src/xlsx.full.min.js')),
    'الملف نفسه باقٍ على القرص للتحميل عند الطلب');
  assert.ok(fs.statSync(path.join(root, 'src/xlsx.full.min.js')).size > 800000,
    'الملف المحذوف من التثبيت هو فعلًا الثقيل (~882KB)');
});

test('معالج fetch يخزّن xlsx وقت أول استخدام — الاستيراد الثاني يعمل أوفلاين', () => {
  const fetchBlock = swSrc.slice(swSrc.indexOf("addEventListener('fetch'")); 
  assert.ok(fetchBlock.includes('cache.put(request, response.clone())'),
    'ملفات التطبيق نفس المصدر تُخزَّن عند أول جلب ناجح');
});

test('التصدير لا يحتاج المكتبة: buildStyledXlsx اليدوي، بلا ensureXlsx', () => {
  const exportBlock = appSrc.slice(appSrc.indexOf('async function exportProductsCsv'));
  const exportEnd = exportBlock.indexOf('async function importProductsCsv');
  const body = exportBlock.slice(0, exportEnd);
  assert.ok(body.includes('MatgarUtils.buildStyledXlsx'),
    'التصدير يستخدم المولّد اليدوي');
  assert.ok(!body.includes('ensureXlsx'),
    'التصدير لا يحمّل المكتبة الثقيلة');
});

test('الاستيراد: رسالة تقدّم قبل التحميل ورسالة فشل عربية بعده', () => {
  const importBlock = appSrc.slice(appSrc.indexOf('async function importProductsCsv'));
  assert.ok(importBlock.includes("toast('جاري تجهيز مكوّن Excel...')"),
    'رسالة «جاري تجهيز مكوّن Excel...» أثناء التحميل');
  assert.ok(importBlock.includes("toast('تعذر تحميل مكوّن Excel؛ استخدم CSV أو جرّب مرة أخرى')"),
    'رسالة فشل عربية واضحة لو تعذّر التحميل');
});

test('ensureXlsx: مهلة 20 ثانية ورحلة واحدة وإعادة ضبط عند الفشل', () => {
  assert.match(appSrc, /XLSX_LOAD_TIMEOUT_MS = 20000/);
  assert.ok(appSrc.includes('setTimeout(() => {'),
    'مهلة بمؤقّت صريح');
  assert.ok(appSrc.includes("reject(new Error('xlsx-load-timeout'))"),
    'رفض صريح عند انتهاء المهلة');
  assert.ok(appSrc.includes('xlsxLoadPromise = null; throw error'),
    'الفشل يعيد الضبط فتبقى إعادة المحاولة ممكنة');
  assert.ok(appSrc.includes("if(xlsxLoadPromise) return xlsxLoadPromise"),
    'الاستدعاءات المتزامنة تشترك في رحلة واحدة');
});

/* ---------- سلوك: ensureXlsx في vm بمستند ومؤقّتات مزيفة ---------- */

function makeFakeDoc() {
  const scripts = [];
  return {
    scripts,
    head: { appendChild(el) { scripts.push(el); } },
    createElement(tag) {
      return {
        tagName: String(tag).toUpperCase(), src: '', onload: null, onerror: null,
        removed: false, remove() { this.removed = true; }
      };
    }
  };
}

function makeFakeTimers() {
  let nextId = 1;
  const timers = new Map();
  return {
    timers,
    setTimeout(cb, ms) { const id = nextId++; timers.set(id, { cb, ms }); return id; },
    clearTimeout(id) { timers.delete(id); },
    fire(id) { const t = timers.get(id); if (t) { timers.delete(id); t.cb(); } }
  };
}

function loadEnsureXlsx({ withXlsx = false } = {}) {
  const doc = makeFakeDoc();
  const fakeTimers = makeFakeTimers();
  const start = appSrc.indexOf('let xlsxLoadPromise = null;');
  const end = appSrc.indexOf('async function exportProductsCsv');
  const code = appSrc.slice(start, end);
  const context = {
    document: doc,
    setTimeout: fakeTimers.setTimeout.bind(fakeTimers),
    clearTimeout: fakeTimers.clearTimeout.bind(fakeTimers)
  };
  if (withXlsx) context.XLSX = { version: 'fake-test' };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(code + '\nthis.__ensureXlsx = ensureXlsx;', context);
  return { ensureXlsx: context.__ensureXlsx, doc, fakeTimers, context };
}

test('XLSX موجود أصلًا: يُحلّ فورًا بلا حقن سكربت', async () => {
  const { ensureXlsx, doc } = loadEnsureXlsx({ withXlsx: true });
  const lib = await ensureXlsx();
  assert.equal(lib.version, 'fake-test');
  assert.equal(doc.scripts.length, 0, 'لا سكربت يُحقن عندما تكون المكتبة موجودة');
});

test('استدعاءان متزامنان: سكربت واحد، وكلا الوعدين يُحلّان عند التحميل', async () => {
  const { ensureXlsx, doc, context } = loadEnsureXlsx();
  const p1 = ensureXlsx();
  const p2 = ensureXlsx();
  assert.equal(doc.scripts.length, 1, 'رحلة تحميل واحدة فقط');
  assert.equal(doc.scripts[0].src, 'src/xlsx.full.min.js');
  context.XLSX = { version: 'fake-test' };
  doc.scripts[0].onload();
  assert.equal((await p1).version, 'fake-test');
  assert.equal((await p2).version, 'fake-test');
});

test('المهلة: رفض xlsx-load-timeout بعد 20 ثانية، وإعادة المحاولة تحقن سكربتًا جديدًا', async () => {
  const { ensureXlsx, doc, fakeTimers } = loadEnsureXlsx();
  const p = ensureXlsx();
  assert.equal(fakeTimers.timers.size, 1, 'مؤقّت مهلة واحد نشط');
  const timer = [...fakeTimers.timers.entries()][0];
  assert.equal(timer[1].ms, 20000, 'المهلة 20 ثانية');
  const assertion = assert.rejects(p, /xlsx-load-timeout/);
  fakeTimers.fire(timer[0]);
  await assertion;
  assert.equal(doc.scripts[0].removed, true, 'السكربت المعلّق يُزال عند المهلة');
  ensureXlsx();
  assert.equal(doc.scripts.length, 2, 'إعادة المحاولة بعد المهلة ممكنة');
});

test('فشل التحميل: رفض xlsx-load-failed، وإعادة المحاولة تحقن سكربتًا جديدًا', async () => {
  const { ensureXlsx, doc } = loadEnsureXlsx();
  const p = ensureXlsx();
  const assertion = assert.rejects(p, /xlsx-load-failed/);
  doc.scripts[0].onerror();
  await assertion;
  ensureXlsx();
  assert.equal(doc.scripts.length, 2, 'إعادة المحاولة بعد فشل التحميل ممكنة');
});

test('المكتبة تُحمَّل بلا XLSX عالمي: رفض xlsx-global-missing', async () => {
  const { ensureXlsx, doc } = loadEnsureXlsx();
  const p = ensureXlsx();
  const assertion = assert.rejects(p, /xlsx-global-missing/);
  doc.scripts[0].onload();
  await assertion;
});
