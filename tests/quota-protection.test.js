const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('src/app.js');
const cashier = read('src/cashier.js');
const repository = read('src/collections-repository.js');
const shared = read('src/shared-utils.js');

// سقف عددي فوق نافذة 90 يومًا في قراءة الدخول والاشتراكات معًا.
assert.match(repository, /SALES_HISTORY_LIMIT = 3000/);
assert.match(repository, /MOVES_HISTORY_LIMIT = 6000/);
assert.match(repository, /\.limitToLast\(limit\)/);
assert.match(repository, /subscribeWindowedCollection[\s\S]*limitedWindowQuery/);
assert.match(repository, /subscribeOwnSales[\s\S]*limitedWindowQuery\(ownSales/);
assert.match(repository, /salesHistoryCompleteFromMs/);
assert.match(repository, /estimateHistoryFetch/);
assert.match(repository, /fetchSalesBetween/);

// تحذير الحصة بالعربية قبل الجلب الضخم، ولا تصدير صامت لبيانات ناقصة.
assert.match(app, /confirmLargeHistoryFetch/);
assert.match(app, /حصة Firebase اليومية/);
assert.match(app, /بيانات جزئية/);
assert.match(app, /أُلغي تصدير التقرير لأن بيانات الفترة غير مكتملة/);
assert.match(app, /أُلغي تنزيل النسخة الاحتياطية/);

// لوحة الصحة تقرأ lastMs الحقيقي لا v.last غير الموجود.
assert.match(app, /v\.lastMs/);
assert.doesNotMatch(app, /v\.last \|\| 0/);
assert.match(app, /لا قياسات بعد في هذه الجلسة/);

// تصدير المنيو يشمل المخفي غير المحذوف، والباركود خلية نصية في
// Excel المنسّق (inlineStr عبر buildStyledXlsx) تحفظ الأصفار البادئة.
assert.match(app, /state\.products\.filter\(product => !MatgarUtils\.isDeletedFlag\(product\.deleted\)\)/);
assert.match(app, /buildStyledXlsx/);
assert.match(app, /cell\.w/);

// تطبيع الباركود: أصفار بادئة، صيغة علمية، أرقام عربية، ومطابقة مسح.
const context = { window: {}, console };
vm.createContext(context);
vm.runInContext(shared, context);
const utils = context.window.MatgarUtils;
assert.equal(utils.normalizeBarcode('001234'), '001234');
assert.equal(utils.normalizeBarcode(1234), '1234');
assert.equal(utils.normalizeBarcode('6.29123456789E+12'), '6291234567890');
assert.equal(utils.normalizeBarcode('٠٠١٢٣٤'), '001234');
assert.equal(utils.normalizeBarcode('6291 2345_67890'), '6291234567890');
assert.equal(utils.barcodeKey('001234'), utils.barcodeKey(1234));
assert.equal(utils.barcodeKey('ABC-001'), 'abc-001');

const existing = [{ id: 'p1', name: 'قهوة', barcode: '001234', sellPrice: 50, qty: 7, active: true }];
const imported = utils.prepareMenuImport(
  [{ rowNumber: 2, values: { name: 'قهوة', barcode: 1234, sellPrice: 55 } }],
  existing,
  () => 'new-id'
);
assert.equal(imported.updated, 1);
assert.equal(imported.merged[0].id, 'p1');
assert.equal(imported.merged[0].barcode, '001234');

const duplicate = utils.prepareMenuImport(
  [{ rowNumber: 2, values: { name: 'أ', barcode: '00123', sellPrice: 1 } }, { rowNumber: 3, values: { name: 'ب', barcode: 123, sellPrice: 2 } }],
  [],
  () => 'new-id'
);
assert.equal(duplicate.merged.length, 1);
assert.equal(duplicate.rejected.length, 1);

assert.match(cashier, /MatgarUtils\.barcodeKey\(p\.barcode\)/);
assert.match(app, /MatgarUtils\.barcodeKey\(p\.barcode\)/);

// التدقيق ليس مكررًا: كتابة واحدة في معاملة المستودع، وكتابة العميل
// مقيدة بغياب باك إند المجموعات، فلا تُحذف أي منهما.
assert.equal((repository.match(/collection\('auditLog'\)\.doc\(`\$\{saleRef\.id\}_(sale|return)`\)/g) || []).length, 2);
assert.match(cashier, /if\(!COLLECTIONS_BACKEND_ENABLED\) logAudit\('بيع فاتورة'/);

console.log('quota-protection: ok');
