// لماذا لا يرسل ملخص واتساب اليومي ملف Excel؟
// السبب: زر الواتساب كان يفتح رابط wa.me بنص فقط — ورابط wa.me
// لا يحمل مرفقًا أبدًا (لا معامل ملف فيه ولا API مجاني يرسل ملفًا)،
// بينما زر تنزيل Excel منفصل عنه. الإصلاح: زر واحد واضح — يبني
// ملف Excel بملخص اليوم، فإن دعم المتصفح مشاركة الملفات (Web Share
// API مع canShare) شارك الملف + النص مباشرة؛ وإلا نزّل الملف ثم
// فتح واتساب بالنص مع رسالة صريحة تطلب إرفاق الملف يدويًا.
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

test('رابط wa.me نص فقط: لا معامل ملف ولا مرفق فيه أبدًا', () => {
  const now = Date.now();
  const result = utils.whatsappDailyLink({
    ownerWhatsapp: '01000000000',
    storeName: 'مطعم وكافيه العشري',
    currency: 'ج.م',
    sales: [{ total: 145, date: now, items: [{ name: 'كابتشينو', qty: 1 }] }],
    expenses: [], products: [], shifts: [], nowMs: now
  });
  assert.equal(result.ok, true);
  assert.match(result.href, /^https:\/\/wa\.me\/201000000000\?text=/);
  assert.ok(!/[?&](file|attachment|document)=/.test(result.href), 'الرابط يحمل معامل ملف؟');
  assert.match(result.message, /المبيعات: 145/);
});

test('خطة المشاركة: مشاركة ملفات حيث يدعمها المتصفح، وتنزيل ثم واتساب حيث لا يدعمها', () => {
  assert.equal(utils.whatsappExcelSharePlan({ canShareFiles: true }).mode, 'share-file');
  assert.match(utils.whatsappExcelSharePlan({ canShareFiles: true }).note, /اختر واتساب/);
  assert.equal(utils.whatsappExcelSharePlan({ canShareFiles: false }).mode, 'download-then-whatsapp');
  assert.equal(utils.whatsappExcelSharePlan({}).mode, 'download-then-whatsapp');
  assert.match(utils.whatsappExcelSharePlan({}).note, /لا يحمل ملفًا/);
  assert.match(utils.whatsappExcelSharePlan({}).note, /أرفق الملف من المحادثة/);
});

// --- محاكاة التدفق الكامل كما في openWhatsappDailySummary ---
async function simulatedSend({ canShareFiles, shareBehavior }) {
  const actions = [];
  const file = { name: 'ملخص-اليوم-2026-12-18.xlsx' };
  const plan = utils.whatsappExcelSharePlan({ canShareFiles });
  if (plan.mode === 'share-file') {
    try {
      if (shareBehavior === 'abort') { const e = new Error('ألغى المستخدم'); e.name = 'AbortError'; throw e; }
      if (shareBehavior === 'fail') throw new Error('مشاركة غير مدعومة فعليًا');
      actions.push('share:' + file.name);
      return actions; // نجحت المشاركة: لا تنزيل ولا فتح واتساب منفصل
    } catch (e) {
      if (e && e.name === 'AbortError') return actions; // إلغاء المستخدم: لا شيء
      // فشل آخر يسقط للمسار الاحتياطي
    }
  }
  actions.push('download:' + file.name);
  actions.push('open:wa.me');
  return actions;
}

test('التدفق: مشاركة مدعومة وناجحة = مشاركة فقط بلا تنزيل منفصل', async () => {
  assert.deepEqual(await simulatedSend({ canShareFiles: true, shareBehavior: 'ok' }), ['share:ملخص-اليوم-2026-12-18.xlsx']);
});

test('التدفق: بلا دعم مشاركة = تنزيل Excel أولًا ثم فتح واتساب بالنص', async () => {
  assert.deepEqual(await simulatedSend({ canShareFiles: false }), ['download:ملخص-اليوم-2026-12-18.xlsx', 'open:wa.me']);
});

test('التدفق: إلغاء نافذة المشاركة = لا شيء (لا تنزيل قسري ولا واتساب)', async () => {
  assert.deepEqual(await simulatedSend({ canShareFiles: true, shareBehavior: 'abort' }), []);
});

test('التدفق: فشل المشاركة بعد canShare = سقوط للتنزيل ثم واتساب', async () => {
  assert.deepEqual(await simulatedSend({ canShareFiles: true, shareBehavior: 'fail' }), ['download:ملخص-اليوم-2026-12-18.xlsx', 'open:wa.me']);
});

test('ربط الواجهة: الزر يبني Excel ويشارك أو ينزّل ثم يفتح واتساب', () => {
  const fn = app.slice(app.indexOf('async function openWhatsappDailySummary'));
  assert.match(fn, /buildDailySummaryXlsx\(\)/);
  assert.match(fn, /navigator\.share\(\{ files:\[file\], text: result\.message/);
  assert.match(fn, /AbortError/);
  assert.match(fn, /downloadXlsxFile\(bytes, filename\)/);
  assert.match(fn, /window\.open\(result\.href, '_blank', 'noopener'\)/);
  assert.match(fn, /plan\.note/);
});

test('تسمية الزر والتلميح يشرحان أن الملف لا يُرسل تلقائيًا', () => {
  assert.match(html, /ملخص اليوم واتساب \+ Excel/);
  assert.match(html, /رابط واتساب نص فقط ولا يحمل ملفًا/);
  assert.match(html, /أرفق الملف من المحادثة/);
  assert.match(app, /ملخص اليوم واتساب \+ Excel/);
});

test('ملف Excel اليومي المُبنى فعلًا: أرقام اليوم وبداية ZIP صالحة', () => {
  const now = Date.now();
  const start = new Date(now); start.setHours(0, 0, 0, 0);
  const end = new Date(start); end.setDate(end.getDate() + 1);
  const prev = new Date(start); prev.setDate(prev.getDate() - 1);
  const report = utils.storePeriodReport({
    sales: [
      { total: 145, date: start.getTime() + 3600000, items: [{ name: 'كابتشينو', qty: 1, price: 145 }], paymentMethod: 'نقدي' },
      { total: 60, date: start.getTime() + 7200000, items: [{ name: 'شاي', qty: 2, price: 30 }], paymentMethod: 'بطاقة' }
    ],
    expenses: [{ amount: 20, date: start.getTime() + 3600000 }],
    shifts: [], products: [], deletedProducts: [], productCosts: {},
    startMs: start.getTime(), endMs: end.getTime(),
    previousStartMs: prev.getTime(), previousEndMs: start.getTime()
  });
  assert.equal(report.totals.revenue, 205);
  assert.equal(report.totals.invoiceCount, 2);
  const sheets = utils.periodReportXlsxSheets(report, {
    title: 'ملخص اليوم', storeName: 'مطعم وكافيه العشري',
    periodLabel: 'اليوم', generatedLabel: 'اليوم', partial: false, comparisonPartial: false
  });
  const bytes = utils.buildStyledXlsx(sheets);
  assert.ok(bytes && bytes.length > 1000, 'ملف Excel فارغ أو صغير جدًا');
  assert.equal(bytes[0], 0x50); // 'P'
  assert.equal(bytes[1], 0x4b); // 'K' — توقيع ZIP لملف xlsx
});
