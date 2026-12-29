/* خطوة 7 — باقي بنود عميل/تشغيل تقرير المرحلتين A/B
   (14/17/19/22/24/25 + تقارير كشف 1/3/4/13).
   سلوكي حيث أمكن (shared-utils نقية)، وفحص ربط واجهة معلن
   حيث الدالة داخل app.js غير مصدّرة. بيانات قديمة: جلسة
   PBKDF2 بـ120k، فاتورة بلا shiftId، حركة بيع بلا فاتورة. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const indexSrc = read('index.html');
const swSrc = read('sw.js');

function loadUtils() {
  const context = {
    console, TextEncoder, TextDecoder,
    window: {
      btoa: s => Buffer.from(s, 'binary').toString('base64'),
      atob: b64 => Buffer.from(b64, 'base64').toString('binary'),
      crypto: crypto.webcrypto
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}
const Utils = loadUtils();

test('22: PBKDF2 الجديد 600k، وجلسة قديمة 120k تتحقق، وتكرارات مزوّرة ضخمة تُرفض', async () => {
  const verifier = await Utils.createPasswordVerifier('secret-123');
  assert.ok(verifier.iterations >= 600000, 'تكرارات جديدة أقوى: ' + verifier.iterations);
  assert.equal(await Utils.verifyPasswordVerifier('secret-123', verifier), true);
  // محقّق قديم كما كان يُكتب قبل الخطوة (120k)
  const salt = crypto.randomBytes(16);
  const hash = crypto.pbkdf2Sync('secret-123', salt, 120000, 32, 'sha256');
  const legacy = { algo: 'PBKDF2-SHA256', iterations: 120000,
    salt: salt.toString('base64'), hash: hash.toString('base64') };
  assert.equal(await Utils.verifyPasswordVerifier('secret-123', legacy), true,
    'جلسة قديمة لا تنكسر');
  assert.equal(await Utils.verifyPasswordVerifier('wrong', legacy), false);
  // عبث devtools بتكرارات ضخمة لا يعلّق الجهاز (سقف تحقق)
  const started = Date.now();
  assert.equal(await Utils.verifyPasswordVerifier('secret-123',
    { ...legacy, iterations: 99999999 }), false);
  assert.ok(Date.now() - started < 5000, 'رفض سريع لا اشتقاق ضخم');
  const sig = await Utils.createSessionSignature('secret-123',
    { username: 'c1', userId: 'u1', role: 'cashier', expiresAt: 1 });
  assert.ok(sig.iterations >= 600000);
});

test('22: جلسة أوفلاين غير موقّعة أو بهاش قديم تُرفض وتُمسح (ربط واجهة)', () => {
  assert.doesNotMatch(appSrc, /needsUpgrade:\s*!session\.verifier/,
    'لا قبول مرة واحدة لغير الموقّعة بعد الآن');
  assert.match(appSrc, /!session\.verifier \|\| !session\.sig/,
    'غياب المحقّق أو التوقيع رفض صريح');
  assert.doesNotMatch(appSrc, /passwordHash: simpleHash\(password\)/,
    'لا تُحفظ جلسة بهاش ضعيف عند غياب WebCrypto');
});

test('22: تجربة مرشحي الدخول تتوقف عند خنق Firebase لا تضاعفه', async () => {
  let calls = 0;
  const hooks = {
    signIn: async () => { calls += 1;
      throw Object.assign(new Error('throttled'), { code: 'auth/too-many-requests' }); },
    fetchRecord: async () => null, signOut: async () => {}
  };
  await assert.rejects(
    Utils.attemptLoginCandidates(['a@x.app', 'b@x.app', 'c@x.app'], 'manager1', hooks),
    /throttled/);
  assert.equal(calls, 1, 'محاولة واحدة ثم توقف عند الخنق');
});

test('14: قفل الدخول يتصاعد مع تكرار القفل ويُصفَّر بالنجاح (دالة نقية)', () => {
  assert.equal(typeof Utils.loginLockoutDurationMs, 'function');
  assert.equal(Utils.loginLockoutDurationMs(1), 5 * 60 * 1000);
  assert.equal(Utils.loginLockoutDurationMs(2), 10 * 60 * 1000);
  assert.equal(Utils.loginLockoutDurationMs(3), 20 * 60 * 1000);
  assert.ok(Utils.loginLockoutDurationMs(99) <= 60 * 60 * 1000, 'سقف ساعة');
  assert.match(appSrc, /loginLockoutDurationMs\(/, 'app يستخدم التصاعد');
  assert.match(appSrc, /lockCount/, 'عدّاد أقفال محفوظ محليًا');
});

test('17: لا سكربت مضمّن في index وCSP بلا unsafe-inline للسكربتات', () => {
  const inlineScripts = indexSrc.match(/<script(?![^>]*\bsrc=)[^>]*>/g) || [];
  assert.deepEqual(inlineScripts, [], 'كل السكربتات ملفات خارجية');
  const csp = indexSrc.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  const scriptSrc = csp.split(';').map(s => s.trim()).find(s => s.startsWith('script-src'));
  assert.doesNotMatch(scriptSrc, /unsafe-inline/);
  assert.match(indexSrc, /src\/boot\.min\.js/, 'boot خارجي قبل التطبيق');
  assert.ok(indexSrc.indexOf('src/boot.min.js') < indexSrc.indexOf('src/app.min.js'));
  assert.match(swSrc, /boot\.min\.js/, 'boot في قشرة SW');
  assert.match(swSrc, /splash-logo\.min\.js/, 'شعار البداية في قشرة SW');
});

test('17: مستند الطباعة بلا سكربت مضمّن والطباعة من النافذة الفاتحة', () => {
  const printSrc = read('src/thermal-print.js');
  assert.doesNotMatch(printSrc, /<script>window\.onload/,
    'لا سكربت داخل مستند الطباعة (يرث CSP فيُحجب)');
  assert.match(cashierSrc, /popup\.onload/, 'openPrintDocument يطبع من الفاتح');
  assert.doesNotMatch(appSrc, /<script>onload=/, 'ملخص الوردية بلا سكربت مضمّن');
});

test('19: تنبيه سياق Gemini داخل نافذة المساعد نفسها لا الإعدادات فقط', () => {
  const start = appSrc.indexOf('async function openAiAssistant');
  const section = appSrc.slice(start, start + 6000);
  assert.match(section, /قد تستخدم محتواها لتحسين منتجاتها/,
    'تحذير الخطة المجانية ظاهر عند السؤال');
  assert.match(section, /بلا بيانات عملاء|لا تُرسل بيانات عملاء/,
    'حدود ما يُرسل مذكورة في النافذة');
});

test('25: تنقية سجل الصحة تخفي الهواتف وتبقي أرقام الفواتير', () => {
  const out = Utils.sanitizeHealthMessage(
    'فشل حفظ عميل 01012345678 و +20 101 234 5678 فاتورة #1234 بمبلغ 500');
  assert.doesNotMatch(out, /01012345678|101 234 5678/);
  assert.match(out, /\[هاتف مخفي\]/);
  assert.match(out, /#1234/);
  assert.match(out, /500/);
});

test('25: رسالة خطأ خام إنجليزية لا تصل للمستخدم، والعربية الخاصة تبقى', () => {
  const raw = Utils.describeFirestoreError(
    { code: 'failed-precondition', message: 'The query requires an index: https://console.firebase.google.com/x' });
  assert.doesNotMatch(raw, /requires an index|console\.firebase/);
  assert.match(raw, /failed-precondition/, 'الكود وحده للتشخيص');
  assert.equal(Utils.describeFirestoreError(new Error('الكمية أكبر من المتاح')),
    'الكمية أكبر من المتاح', 'رسالة المنصة العربية كما هي');
  assert.doesNotMatch(Utils.describeFirestoreError(new Error('NetworkError when attempting to fetch resource')),
    /NetworkError/);
});

test('3/4: تقرير الكشف يعلّم حركة يتيمة وفاتورة ناقصة المعاملة', () => {
  const startMs = Date.UTC(2026, 11, 1, 10);
  const sale = { id: 's1', invoiceNo: 101, date: startMs + 1000, shiftId: 'sh1',
    items: [{ productId: 'p1', price: 10, qty: 1 }] };
  const noShift = { id: 's2', invoiceNo: 102, date: startMs + 2000,
    items: [{ productId: 'p1', price: 10, qty: 1 }] }; // قديمة بلا shiftId
  const audit = Utils.buildSalesAudit({
    startMs, endMs: startMs + 86400000,
    products: [{ id: 'p1', name: 'شاي', price: 10 }],
    sales: [sale, noShift],
    movesLoaded: true, salesHistoryCompleteFromMs: startMs,
    moves: [
      { id: 'm1', source: 'sale', type: 'out', saleId: 's1', productId: 'p1', qty: 1, createdAt: startMs + 1000 },
      { id: 'm2', source: 'sale', type: 'out', saleId: 'ghost', productId: 'p1', qty: 3, createdAt: startMs + 3000 },
      { id: 'm3', source: 'sale', type: 'in', saleId: 's2', productId: 'p1', qty: 1, createdAt: startMs + 2000 }
    ],
    shifts: [{ id: 'sh1', status: 'closed' }]
  });
  assert.ok(Array.isArray(audit.orphanMoves), 'قائمة حركات يتيمة/شاذة');
  assert.ok(audit.orphanMoves.some(m => m.moveId === 'm2'), 'حركة بلا فاتورة معلّمة');
  assert.ok(audit.orphanMoves.some(m => m.moveId === 'm3'), 'اتجاه معاكس معلّم');
  assert.ok(!audit.orphanMoves.some(m => m.moveId === 'm1'), 'السليمة لا تُعلَّم');
  assert.ok(Array.isArray(audit.incompleteSales));
  assert.ok(audit.incompleteSales.some(s => s.invoiceNo === 102), 'بلا وردية معلّمة');
  assert.ok(!audit.incompleteSales.some(s => s.invoiceNo === 101));
  assert.ok(audit.total >= audit.orphanMoves.length + audit.incompleteSales.length);
  // تاريخ مبيعات غير مكتمل: غياب الفاتورة قد يكون نقص تحميل لا يتيمة
  const partial = Utils.buildSalesAudit({
    startMs, endMs: startMs + 86400000, products: [], sales: [sale],
    movesLoaded: true, salesHistoryCompleteFromMs: startMs + 999999,
    moves: [{ id: 'm2', source: 'sale', type: 'out', saleId: 'ghost', productId: 'p1', qty: 3, createdAt: startMs + 3000 }],
    shifts: []
  });
  assert.ok(!partial.orphanMoves.some(m => m.moveId === 'm2'),
    'لا إدانة يتيمة عند تاريخ جزئي');
});

test('24: Actions مثبّتة بـ SHA وصلاحية نشر Pages للقراءة وlockfile محفوظ', () => {
  const wfDir = path.join(root, '.github/workflows');
  for (const file of fs.readdirSync(wfDir)) {
    const text = fs.readFileSync(path.join(wfDir, file), 'utf8');
    for (const m of text.matchAll(/uses:\s*(\S+)/g)) {
      assert.match(m[1], /@[0-9a-f]{40}$/, file + ': ' + m[1] + ' مثبّت بـ SHA');
    }
  }
  const pages = read('.github/workflows/deploy-pages.yml');
  assert.match(pages, /contents: read/);
  assert.doesNotMatch(pages, /contents: write/);
  assert.ok(fs.existsSync(path.join(root, 'package-lock.json')));
  assert.doesNotMatch(read('.gitignore'), /^package-lock\.json$/m,
    'lockfile لا يُتجاهل بعد الآن');
});

test('25: تحذيرات تصدير غير مشفر وواتساب وحذف Auth يتيم ظاهرة (ربط واجهة)', () => {
  assert.match(appSrc, /غير مشفّرة|غير مشفرة/, 'تحذير ملفات النسخ');
  assert.match(appSrc, /رابط واتساب|في رابط/, 'تنبيه ملخص واتساب في الرابط');
  assert.match(appSrc, /حساب الدخول \(Auth\) يبقى في Firebase Console/,
    'تأكيد الحذف يسمّي بقاء حساب Auth');
});
