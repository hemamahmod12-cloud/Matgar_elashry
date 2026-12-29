/* خطوة 3 (بند 16): سقف صفوف/أعمدة/خلايا استيراد Excel وCSV بعد الفك
   وقبل المعالجة، ورفض كامل بلا استيراد جزئي + تحديث SheetJS من
   0.18.5 إلى 0.20.3 من المصدر الرسمي cdn.sheetjs.com (ثغرتا
   CVE-2023-30533 وCVE-2024-22363). الاستخدام الشرعي الموثق: منيو
   15 عمودًا؛ السقوف فوقه بكثير: 5000 صف، 64 عمودًا، 150000 خلية،
   10000 حرف للخلية. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8'), context);
const { MatgarUtils } = context.window;
const appSrc = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');
const XLSX = require(path.join(root, 'src/xlsx.full.min.js'));

test('SheetJS محدّثة: 0.20.3 لا 0.18.5', () => {
  assert.equal(XLSX.version, '0.20.3');
});

test('السقوف معلنة وفوق الاستخدام الشرعي (15 عمودًا)', () => {
  assert.equal(MatgarUtils.IMPORT_MAX_ROWS, 5000);
  assert.equal(MatgarUtils.IMPORT_MAX_COLS, 64);
  assert.equal(MatgarUtils.IMPORT_MAX_CELLS, 150000);
  assert.equal(MatgarUtils.IMPORT_MAX_CELL_CHARS, 10000);
  // ملف شرعي ممتلئ: 5000 صف × 15 عمودًا يمر.
  assert.equal(MatgarUtils.importLimitProblem(5000, 15, 75000, 500), null);
});

test('فوق أي سقف: رفض عربي صريح يقول لم يُستورد شيء', () => {
  for (const args of [[5001, 15, 75015, 10], [10, 65, 650, 10], [5000, 64, 320000, 10], [10, 15, 150, 10001]]) {
    const problem = MatgarUtils.importLimitProblem(...args);
    assert.ok(problem && problem.includes('لم يُستورد شيء'), JSON.stringify(args) + ' -> ' + problem);
  }
});

test('CSV: صفوف أو أعمدة فوق السقف تُرفض قبل الفك، والشرعي بأرقام عربية يمر', () => {
  const big = 'اسم الصنف,سعر البيع\n' + 'صنف,10\n'.repeat(6000);
  assert.ok(MatgarUtils.importTextLimitProblem(big).includes('لم يُستورد شيء'));
  const wide = Array.from({ length: 100 }, (_, i) => 'عمود' + i).join(',') + '\nقيمة\n';
  assert.ok(MatgarUtils.importTextLimitProblem(wide).includes('لم يُستورد شيء'));
  const legit = 'اسم الصنف,الباركود,سعر البيع,الكمية\nقهوة,00123,١٢٫٥,٢٫٥\nشاي,,٥,10\n';
  assert.equal(MatgarUtils.importTextLimitProblem(legit), null);
  const rows = MatgarUtils.parseCSVWithMeta(legit).rows;
  const summary = MatgarUtils.prepareMenuImport(rows, [
    // صنف قديم بحقول ناقصة/نصية كما في البيانات الحية.
    { id: 'old-1', name: 'قهوة', barcode: '00123', sellPrice: '10', qty: '3', deleted: 'false' }
  ], () => 'new-1');
  assert.equal(summary.updated, 1);
  assert.equal(summary.added, 1);
  const coffee = summary.merged.find(p => p.id === 'old-1');
  assert.equal(coffee.sellPrice, 12.5, 'رقم عربي بفاصلة عشرية كما كان');
  assert.equal(coffee.qty, 2.5);
});

test('Excel فوق السقف: الفك نفسه محدود بالصفوف والورقة الأولى، والرفض قبل sheet_to_json', () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(
    [['اسم الصنف', 'سعر البيع'], ...Array.from({ length: 6000 }, (_, i) => ['صنف' + i, 10])]), 'المنيو');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['x']]), 'أخرى');
  const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  const book = XLSX.read(bytes, {
    type: 'array', cellDates: false,
    sheetRows: MatgarUtils.IMPORT_MAX_ROWS + 1, sheets: 0,
    cellFormula: false, cellHTML: false, cellStyles: false
  });
  assert.equal(book.SheetNames.length, 2, 'أسماء الورق باقية لتحذير الورق المتعددة');
  assert.deepEqual(Object.keys(book.Sheets), ['المنيو'], 'الورقة الأولى فقط تُفك');
  const sheet = book.Sheets[book.SheetNames[0]];
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const rows = range.e.r - range.s.r + 1;
  const cols = range.e.c - range.s.c + 1;
  assert.equal(rows, 5001, 'الفك توقف عند السقف+1 لا 6001 صف');
  assert.ok(MatgarUtils.importLimitProblem(rows, cols, rows * cols, 10).includes('لم يُستورد شيء'));
});

test('Excel شرعي بأرقام عربية وباركود بأصفار بادئة يمر كما كان', () => {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([
    ['اسم الصنف', 'الباركود', 'سعر البيع', 'الكمية'],
    ['قهوة', 123, '١٢٫٥', '٢٫٥'],
    ['شاي', '00456', 5, 10]
  ]);
  ws.B2.z = '000000';
  XLSX.utils.book_append_sheet(wb, ws, 'المنيو');
  const bytes = new Uint8Array(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }));
  const book = XLSX.read(bytes, {
    type: 'array', cellDates: false,
    sheetRows: MatgarUtils.IMPORT_MAX_ROWS + 1, sheets: 0,
    cellFormula: false, cellHTML: false, cellStyles: false
  });
  const sheet = book.Sheets[book.SheetNames[0]];
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const rows = range.e.r - range.s.r + 1;
  const cols = range.e.c - range.s.c + 1;
  assert.equal(MatgarUtils.importLimitProblem(rows, cols, rows * cols, 10), null);
  const raw = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  assert.equal(sheet[XLSX.utils.encode_cell({ r: 1, c: 1 })].w, '000123', 'الأصفار البادئة من w كما كانت');
  const entries = raw.slice(1).map((cells, i) => ({
    rowNumber: i + 2,
    values: { name: cells[0], barcode: i === 0 ? '000123' : cells[1], sellPrice: cells[2], qty: cells[3] },
    presentFields: ['name', 'barcode', 'sellPrice', 'qty']
  }));
  const summary = MatgarUtils.prepareMenuImport(entries, [], (() => { let n = 0; return () => 'new-' + (++n); })());
  assert.equal(summary.added, 2);
  assert.equal(summary.merged[0].sellPrice, 12.5);
  assert.equal(summary.merged[0].qty, 2.5);
});

test('app.js: السقف قبل المعالجة في المسارين، ورفض كامل بلا جزئي', () => {
  const block = appSrc.slice(appSrc.indexOf('async function importProductsCsv'));
  const body = block.slice(0, block.indexOf('/* ================= RENDER: PRODUCTS MANAGEMENT'));
  assert.ok(body.includes('sheetRows: MatgarUtils.IMPORT_MAX_ROWS + 1'), 'الفك محدود الصفوف');
  assert.ok(body.includes('sheets: 0'), 'الورقة الأولى فقط تُفك');
  assert.ok(body.indexOf('importLimitProblem') < body.indexOf('XLSX.utils.sheet_to_json'),
    'فحص السقف قبل sheet_to_json');
  assert.ok(body.indexOf('importTextLimitProblem') < body.indexOf('parseCSVWithMeta(text)'),
    'فحص سقف CSV قبل الفك');
  assert.ok(body.indexOf('importLimitProblem') < body.indexOf('prepareMenuImport'),
    'الرفض قبل أي معالجة/كتابة');
});
