// مراجعة شاملة v57: أخطاء ظهرت حيًا في Firebase + مراجعة rules
// وكود صفحة صفحة. اختبارات على بيانات قديمة/ناقصة/خاطئة النوع.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const rules = read('firestore.rules');
const repo = read('src/collections-repository.js');
const app = read('src/app.js');
const cashier = read('src/cashier.js');
global.window = global;
require('../src/shared-utils.js');
const U = global.MatgarUtils;

test('دخول: دور مدير قديم وboolean نصي', () => {
  assert.equal(U.loginRecordDecision(
    { username: 'manager1', role: 'manager', active: true }, 'manager1'), 'ok');
  assert.equal(U.loginRecordDecision(
    { username: 'manager1', role: ' Admin ' }, 'manager1'), 'ok');
  assert.equal(U.loginRecordDecision(
    { username: 'c1', role: 'cashier', active: 'false' }, 'c1'), 'inactive');
  assert.equal(U.loginRecordDecision(
    { username: 'c1', role: 'cashier', deleted: 'true' }, 'c1'), 'deleted');
  assert.match(rules, /'manager', 'مدير', 'cashier', 'كاشير'/);
});

test('سجل التطبيع: قيد واحد details خريطة، والواجهة لا تكتب ثانيًا', () => {
  assert.match(repo, /details: \{\s*\n\s*totalDocs: report\.totalDocs,/);
  assert.doesNotMatch(repo, /details: `سجلات مفحوصة/);
  assert.doesNotMatch(app, /logAudit\('تنظيف وتطبيع السجلات'/);
  assert.match(rules, /request\.resource\.data\.details is map/);
});

test('عدّاد الفواتير: مصدر واحد، لا بعث، لا حذف بلا قراءة ناجحة', () => {
  assert.match(repo, /legacySettingsCounter/);
  assert.match(repo, /if \(settingsReadOk\) \{\s*\n\s*schemaStamp\.invoiceCounter/);
  assert.match(repo, /counterFloorSafe/);
  assert.doesNotMatch(repo, /settings'\)\.doc\('main'\)\.set\(\{ invoiceCounter: 1000 \}/);
  assert.match(rules, /let oldNext = resource == null \? 0 : oldNum\(resource\.data, 'nextInvoiceNo'\)/); // م-2: كسري/نصي يُقرأ oldNum مرة واحدة
  assert.match(rules, /sale\.invoiceNo >= oldNext/);
});

test('بيع بلا shiftId يُنسب لوردية البائع المفتوحة فقط', () => {
  assert.match(repo, /effectiveShiftId/);
  assert.match(repo, /shiftOwnerId\(ownSnap\.data\(\)\) === uid/);
  assert.match(repo, /shiftId: effectiveShiftId,/);
});

test('قواعد: معادلة إجمالي دائمة وخصم للمدير ولا تكرار أثر', () => {
  assert.match(rules, /data\.discount == 0 \|\| isAdmin\(storeId\)/);
  assert.match(rules, /math\.abs\(data\.total - \(data\.subtotal - data\.discount/);
  assert.match(rules, /lastReturnSaleId/);
  assert.match(repo, /lastReturnSaleId: saleRef\.id,/);
});

test('قواعد: حركة مخزون حتمية ووردية جديدة صفرية المجاميع', () => {
  assert.match(rules, /moveId == d\.saleId \+ '_' \+ d\.productId/);
  assert.match(rules, /moveId == d\.saleId \+ '_return_' \+ d\.productId/);
  assert.match(rules, /request\.resource\.data\.totalSales == 0/);
  assert.match(rules, /cashDifference[\s\S]{0,300}closingCash/);
});

test('استعادة: حركات تُحذف قبل كتابتها ولا حذف لما غاب من النسخة', () => {
  assert.match(repo, /const hasMoves = Array\.isArray\(data\.moves\);/);
  assert.match(repo, /if \(hasMoves\) \{[\s\S]{0,300}moveDeletes/);
  assert.match(repo, /const deleteAllowed = name => \{/);
  assert.match(repo, /settingsPatch\.invoiceCounter = global\.firebase\.firestore\.FieldValue\.delete\(\)/);
  assert.match(repo, /nextShiftNo = Math\.max\(1, currentNextShift, maxShiftNo \+ 1\)/);
});

test('مسح التجربة محذوف: لا دالة مسح في المتصفح (المسح من Firebase Console)', () => {
  assert.doesNotMatch(repo, /wipeTestData/);
  assert.doesNotMatch(repo, /مسح بيانات التجربة للمدير فقط/);
  assert.doesNotMatch(repo, /wipe-test-data/);
});

test('كاشير: فئة فارغة/مسافات، إعادة مزامنة، سعر NaN', () => {
  assert.match(cashier, /MatgarUtils\.normalizeMenuCategory\(p\.category\) === posFilterCat/);
  assert.match(cashier, /saleAlreadyPresent = true;/);
  assert.match(cashier, /if\(!Number\.isFinite\(rawPrice\)\)/);
});

test('تأكيد داخل المنصة يحسم عند الإغلاق، وحركات الاستلام لا تتكرر', () => {
  assert.match(app, /e\.key === 'Escape'[^}]*finish\(withInput \? null : false\)/);
  assert.match(app, /if\(!state\.moves\.some\(existing => String\(existing\.id\) === String\(move\.id\)\)\)/);
});

test('بيانات قديمة: بند null، جرد نصي، وصفة فاسدة، إيراد مرتجع', () => {
  const totals = U.stockCountTotals([
    null, { diff: 1, diffValue: '10' }, { diff: 1, diffValue: 5 }
  ]);
  assert.equal(totals.netDiffValue, 15);
  assert.equal(U.hasRecipe({ id: 'x', recipe: [{ productId: 'x', qty: 1 }] }), false);
  assert.equal(U.availableServings(
    { id: 'x', qty: 10, recipe: [{ productId: 'x', qty: 1 }] }, []), 10);
  const sheets = U.backupXlsxSheets({
    products: [], moves: [], shifts: [], expenses: [], customers: [],
    sales: [
      { invoiceNo: 1000, total: 100, items: [null] },
      { invoiceNo: 1001, total: 40, returned: true, items: [] }
    ]
  }, {});
  const flat = JSON.stringify(sheets);
  assert.match(flat, /1000/);
  assert.doesNotMatch(flat, /"v":140/);
});
