// بلاغ 2026-12-23: ملف Excel ينزل ويفتح فارغًا مع رسالة استرداد من Excel.
// السبب: ترتيب عناصر الورقة مخالف لترتيب ECMA (pageSetup قبل pageMargins)
// ومحتوى oddFooter كان عنصرًا ابنًا <C> بدل نص. هذا الاختبار يولّد ملفات
// حقيقية ببيانات قديمة/ناقصة/خاطئة النوع ويفكّ ZIP ويفحص البنية.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const context = { window: {}, console, TextEncoder };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8'), context);
const utils = context.window.MatgarUtils;

// فكّ ZIP المخزّن (stored) الذي ينتجه المولّد: قراءة السجلات المحلية.
function unzipStored(bytes) {
  const buf = Buffer.from(bytes);
  const files = {};
  let pos = 0;
  while (pos + 30 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const size = buf.readUInt32LE(pos + 18);
    const name = buf.toString('utf8', pos + 30, pos + 30 + nameLen);
    const start = pos + 30 + nameLen + extraLen;
    files[name] = buf.toString('utf8', start, start + size);
    pos = start + size;
  }
  return files;
}

function assertValidWorkbook(bytes, label) {
  const files = unzipStored(bytes);
  const names = Object.keys(files);
  assert.ok(names.includes('[Content_Types].xml'), label + ': content types');
  assert.ok(names.includes('xl/workbook.xml'), label + ': workbook');
  const sheetNames = names.filter((n) => n.startsWith('xl/worksheets/'));
  assert.ok(sheetNames.length >= 1, label + ': sheets exist');
  for (const name of sheetNames) {
    const xml = files[name];
    // ترتيب ECMA: sheetData ثم mergeCells ثم pageMargins ثم pageSetup ثم headerFooter
    const order = ['<sheetData>', '<pageMargins', '<pageSetup', '<headerFooter>']
      .map((tag) => xml.indexOf(tag));
    assert.ok(order.every((i) => i >= 0), label + ' ' + name + ': print elements present');
    assert.ok(order[0] < order[1] && order[1] < order[2] && order[2] < order[3],
      label + ' ' + name + ': ECMA element order pageMargins<pageSetup<headerFooter');
    // oddFooter نصّي لا عنصر ابن
    assert.match(xml, /<oddFooter>&amp;C&amp;P \/ &amp;N<\/oddFooter>/, label + ' ' + name + ': footer text form');
    assert.doesNotMatch(xml, /<oddFooter><C>/, label + ' ' + name + ': no <C> child in footer');
    // لا أحرف تحكم/غير صالحة في XML
    assert.doesNotMatch(xml, /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/,
      label + ' ' + name + ': no invalid XML chars');
    // خلايا حقيقية لا ورقة فارغة
    assert.match(xml, /<c r="[A-Z]+\d+"/, label + ' ' + name + ': has cells');
  }
  return files;
}

// تقرير دوري ببيانات قديمة: إجمالي نصي، عناصر تالفة، أسماء بأحرف خاصة وتحكم
const report = utils.storePeriodReport({
  sales: [
    { id: '1', date: Date.UTC(2026, 11, 10, 12), total: '300', paymentMethod: 'نقدي', cashierName: 'أحمد\u0007 & <ابن>', items: [{ productId: 'p1', name: 'كابتشينو "خاص"', qty: 2, price: 150 }] },
    { id: '2', total: null, items: 'bad' },
    { id: '3', date: 'not-a-date', total: '125.50 ج.م', items: [{ name: 'شاي\uFFFE', qty: 'x', price: null }] },
  ],
  expenses: [{ id: 'e1', date: '2026-12-10', amount: '80', category: 'خامات' }],
  shifts: [{ id: 's1', openedAt: Date.UTC(2026, 11, 10, 9), status: 'closed' }],
  products: [{ id: 'p1', name: 'كابتشينو', sellPrice: 150, qty: 10 }],
  startMs: Date.UTC(2026, 11, 10), endMs: Date.UTC(2026, 11, 12),
});
const reportFiles = assertValidWorkbook(
  utils.buildStyledXlsx(utils.periodReportXlsxSheets(report, {
    storeName: 'مطعم العشري', periodLabel: 'اختبار', generatedLabel: 'الآن',
  })), 'report');
assert.match(reportFiles['xl/worksheets/sheet1.xml'], /كابتشينو|إجمالي الإيرادات/, 'report content present');

// نسخة احتياطية ببيانات قديمة ناقصة
assertValidWorkbook(
  utils.buildStyledXlsx(utils.backupXlsxSheets({
    products: [{ id: 'p1', name: 'شاي & نعناع', sellPrice: '15', qty: null }],
    sales: [{ id: '1', total: '125.50 ج.م', date: Date.UTC(2026, 11, 1) }],
    customers: [{ id: '01', name: 'محمود\u0001', phone: '0127' }],
    settings: { storeName: 'العشري' },
  }, { generatedLabel: 'الآن' })), 'backup');

// ورقة يدوية بدمج وتجميد واتجاه أفقي (مسارات التصدير الأخرى في app.js)
assertValidWorkbook(utils.buildStyledXlsx([{
  name: 'ورقة/اختبار:1', freezeRows: 1, landscape: true, printTitleRows: 1,
  rows: [
    [{ v: 'عنوان', style: 'title', span: 3 }],
    [{ v: 'صنف', style: 'header' }, { v: 'سعر', style: 'header' }],
    [{ v: 'برجر & بطاطس', style: 'text' }, { v: 110, style: 'money' }],
  ],
}]), 'manual');

console.log('excel-export-valid: OK');
