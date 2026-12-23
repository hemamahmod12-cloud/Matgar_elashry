'use strict';
/* الدفعة الأخيرة: فجوات التحقق الكامل المتبقية — CSV مقتبس فارغ،
   خلايا استيراد فارغة لا تمسح، معامل الحجم، حماية صيغ Excel، تقريب
   الشيت، مقارنة جزئية معلنة، كاش تقارير، PWA/SW، تباين غامق. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

function loadUtils() {
  const sandbox = { console, TextEncoder, TextDecoder, Date, Math, JSON };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(read('src/shared-utils.js'), sandbox);
  return sandbox.MatgarUtils;
}
const U = loadUtils();

test('خلية CSV مقتبسة فارغة تبقى فارغة لا علامة تنصيص', () => {
  // JSON للمقارنة: كائنات VM realm لا تساوي deepStrictEqual
  const cells = (line, d) => JSON.stringify(U.csvCells(line, d));
  assert.equal(cells('قهوة,"",عام', ','), JSON.stringify(['قهوة', '', 'عام']));
  assert.equal(cells('"قهوة ""مختصة""",10', ','), JSON.stringify(['قهوة "مختصة"', '10']));
  assert.equal(cells('"أ, ب",5', ','), JSON.stringify(['أ, ب', '5']));
  const parsed = U.parseCSVWithMeta('اسم الصنف,الباركود,الوصف\nقهوة,"",""');
  assert.equal(parsed.rows[0].values.barcode, '');
  assert.equal(parsed.rows[0].values.description, '');
});

test('استيراد بخلايا فارغة لا يمسح باركود/وصف/أحجام صنف موجود', () => {
  const existing = [{
    id: 'p1', name: 'قهوة', barcode: '6221001', category: 'مشروبات',
    buyPrice: 10, sellPrice: 25, qty: 40, description: 'قهوة عربي',
    sizes: [{ name: 'كبير', price: 35, factor: 1.5 }],
    modifiers: [{ name: 'حليب', price: 5 }], active: true
  }];
  const rows = [{
    rowNumber: 2,
    presentFields: ['name', 'barcode', 'description', 'sizes', 'modifiers', 'sellPrice'],
    values: { name: 'قهوة', barcode: '', description: '', sizes: '', modifiers: '', sellPrice: '30' }
  }];
  const result = U.prepareMenuImport(rows, existing, () => 'new-id');
  assert.equal(result.updated, 1);
  const write = result.writes.find(w => w.id === 'p1');
  assert.equal(write.sellPrice, 30);
  assert.ok(!('barcode' in write), 'باركود فارغ لا يُكتب');
  assert.ok(!('description' in write), 'وصف فارغ لا يُكتب');
  assert.ok(!('sizes' in write), 'أحجام فارغة لا تُكتب');
  assert.ok(!('modifiers' in write), 'إضافات فارغة لا تُكتب');
  const merged = result.merged.find(p => p.id === 'p1');
  assert.equal(merged.barcode, '6221001');
  assert.equal(merged.description, 'قهوة عربي');
  assert.equal(merged.sizes[0].factor, 1.5);
});

test('معامل حجم الوصفة يبقى في الاستيراد', () => {
  const rows = [{
    rowNumber: 2,
    presentFields: ['name', 'sizes'],
    values: { name: 'عصير', sizes: '[{"name":"كبير","price":60,"factor":1.5},{"name":"صغير","price":40}]' }
  }];
  const result = U.prepareMenuImport(rows, [], () => 'p9');
  assert.equal(result.added, 1);
  assert.equal(JSON.stringify(result.merged[0].sizes),
    JSON.stringify([{ name: 'كبير', price: 60, factor: 1.5 }, { name: 'صغير', price: 40 }]));
});

test('حماية صيغ Excel في CSV: نص خطير يُعطَّل ورقم سالب يبقى رقمًا', () => {
  assert.equal(U.csvCell('=HYPERLINK("http://x")'), '"\'=HYPERLINK(""http://x"")"');
  assert.equal(U.csvCell('+201000000000'), '"\'+201000000000"');
  assert.equal(U.csvCell('@SUM(A1:A9)'), '"\'@SUM(A1:A9)"');
  assert.equal(U.csvCell('-5'), '"-5"');
  assert.equal(U.csvCell(-5.5), '"-5.5"');
  assert.equal(U.csvCell('قهوة'), '"قهوة"');
  assert.equal(U.csvCell(0.1 + 0.2), '"0.3"', 'لا غبار فاصلة عائمة');
});

test('تقريب التقرير والشيت: لا 0.30000000000000004 في أي رقم', () => {
  const now = Date.now();
  const day = 86400000;
  const report = U.storePeriodReport({
    sales: [
      { id: 's1', date: now - 1000, total: 0.1, items: [{ name: 'أ', price: 0.1, qty: 1 }] },
      { id: 's2', date: now - 2000, total: 0.2, items: [{ name: 'أ', price: 0.2, qty: 1 }] }
    ],
    expenses: [{ id: 'e1', date: now - 1000, amount: 0.1 + 0.2, category: 'أخرى' }],
    shifts: [], products: [], deletedProducts: [], productCosts: {},
    startMs: now - day, endMs: now + day,
    previousStartMs: now - 2 * day, previousEndMs: now - day
  });
  assert.equal(report.totals.revenue, 0.3);
  assert.equal(report.totals.expenses, 0.3);
  assert.equal(report.totals.net, 0);
  const sheets = U.periodReportXlsxSheets(report, { partial: false });
  const xml = Buffer.from(U.buildStyledXlsx(sheets)).toString('latin1');
  assert.ok(!xml.includes('0.30000000000000004'));
  const csv = U.toCsvRows(U.periodReportCsvRows(report, { partial: false }));
  assert.ok(!csv.includes('0.30000000000000004'));
});

test('شيت المقارنة الجزئية لا يقول «بيانات مكتملة» وحدها', () => {
  const now = Date.now();
  const day = 86400000;
  const report = U.storePeriodReport({
    sales: [], expenses: [], shifts: [], products: [], deletedProducts: [], productCosts: {},
    startMs: now - day, endMs: now, previousStartMs: now - 2 * day, previousEndMs: now - day
  });
  const sheets = U.periodReportXlsxSheets(report, { partial: false, comparisonPartial: true });
  const statusRow = sheets[0].rows.flat().map(c => (c && typeof c === 'object' ? c.v : c)).join(' ');
  assert.match(statusRow, /المقارنة بالفترة السابقة جزئية/);
  const csvRows = U.periodReportCsvRows(report, { partial: false, comparisonPartial: true });
  assert.match(csvRows.flat().join(' '), /المقارنة بالفترة السابقة جزئية/);
  const complete = U.periodReportCsvRows(report, { partial: false, comparisonPartial: false });
  assert.match(complete.flat().join(' '), /بيانات مكتملة/);
});

test('كاش التقارير: نفس المدخلات نفس الكائن وأي تغيّر يعيد الحساب', () => {
  const now = Date.now();
  const day = 86400000;
  const base = {
    sales: [{ id: 's1', date: now - 1000, total: 100, items: [{ productId: 'p1', name: 'قهوة', price: 100, qty: 1 }] }],
    expenses: [], shifts: [],
    products: [{ id: 'p1', name: 'قهوة', category: 'مشروبات', active: true }],
    deletedProducts: [], productCosts: { p1: { buyPrice: 40 } },
    startMs: now - day, endMs: now + day,
    previousStartMs: now - 2 * day, previousEndMs: now - day
  };
  const cache = new Map();
  const first = U.storePeriodReportCached(cache, base);
  const second = U.storePeriodReportCached(cache, base);
  assert.equal(first, second, 'بلا تغيّر لا إعادة حساب');
  assert.equal(first.totals.margin, 60);

  const returned = { ...base, sales: [{ ...base.sales[0], returned: true }] };
  const afterReturn = U.storePeriodReportCached(cache, returned);
  assert.notEqual(afterReturn, first);
  assert.equal(afterReturn.totals.revenue, 0);

  const renamed = { ...base, products: [{ ...base.products[0], name: 'قهوة مختصة' }] };
  assert.equal(U.storePeriodReportCached(cache, renamed).items[0].name, 'قهوة مختصة');

  const costChanged = { ...base, productCosts: { p1: { buyPrice: 70 } } };
  assert.equal(U.storePeriodReportCached(cache, costChanged).totals.margin, 30);
});

test('PWA: أيقونات maskable معتمة وSW v38 بنواة صريحة الفشل', () => {
  const manifest = JSON.parse(read('manifest.json'));
  const maskable = manifest.icons.filter(i => i.purpose === 'maskable');
  assert.equal(maskable.length, 2);
  for (const icon of maskable) {
    const bytes = fs.readFileSync(path.join(root, icon.src));
    // PNG IHDR color type: 2 = RGB بلا قناة شفافية
    assert.equal(bytes[25], 2, `${icon.src} يجب أن تكون معتمة`);
  }
  assert.ok(manifest.display_override.includes('standalone'));
  const sw = read('sw.js');
  assert.match(sw, /matgar-elashry-shell-v73/);
  assert.match(sw, /CORE_SHELL/);
  assert.match(sw, /allSettled/);
  assert.match(sw, /startsWith\(CACHE_PREFIX\)/, 'حذف كاشات المنصة فقط');
  assert.match(sw, /NAVIGATION_TIMEOUT_MS/);
  assert.match(sw, /firebasejs/, 'Firebase يُقدَّم من الكاش أوفلاين');
  assert.ok(sw.includes('icon-maskable-512.png'));
});

test('تباين --good في الوضع الغامق وزر التثبيت وإرشاد iOS', () => {
  const css = read('style.css');
  assert.match(css, /--good:#35b493/);
  const app = read('src/app.js');
  assert.match(app, /beforeinstallprompt/);
  assert.match(app, /إضافة إلى الشاشة الرئيسية/);
  assert.match(app, /getSystemHealthSnapshot\(false\)/, 'الشارة من لقطة اللوحة نفسها');
  assert.match(app, /comparisonPartial/, 'جزئية المقارنة تصل للشيت');
  const cashier = read('src/cashier.js');
  assert.match(cashier, /neededByProduct/, 'فحص المعلّقة مجمّع عبر السطور');
});
