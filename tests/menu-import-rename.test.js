/* إعادة تسمية صنف عند استيراد المنيو: الباركود هو الهوية الثابتة،
   وبلا باركود يُعلن التحذير صراحة بدل إنشاء مكرر بصمت. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(fs.readFileSync('src/shared-utils.js', 'utf8'), context);
const { MatgarUtils } = context.window;

let seq = 0;
const createId = () => 'new-' + (++seq);
const entry = (rowNumber, values, presentFields) => ({
  rowNumber, values, presentFields: presentFields || Object.keys(values)
});
const juice = {
  id: 'p-juice', name: 'عصير برتقال طازج', barcode: '01004', category: 'مشروبات باردة',
  buyPrice: 15, sellPrice: 40, qty: 30, minQty: 5, unit: 'كوب', active: true, deleted: false
};

test('تعديل الاسم بالباركود يحدّث نفس الصنف ولا يكرره', () => {
  const summary = MatgarUtils.prepareMenuImport([
    entry(2, { name: 'عصير برتقال طبيعي', barcode: '01004', sellPrice: '45' })
  ], [{ ...juice }], createId);
  assert.equal(summary.added, 0);
  assert.equal(summary.updated, 1);
  assert.equal(summary.merged.length, 1);
  assert.equal(summary.merged[0].id, 'p-juice');
  assert.equal(summary.merged[0].name, 'عصير برتقال طبيعي');
  assert.equal(summary.merged[0].sellPrice, 45);
  // غياب عمود الكمية/الظهور: لا تصفير ولا إظهار/إخفاء.
  assert.equal(summary.merged[0].qty, 30);
  assert.equal(summary.merged[0].active, true);
  assert.equal(summary.accepted[0].matchedBy, 'barcode');
  assert.equal(summary.accepted[0].previousName, 'عصير برتقال طازج');
  assert.equal(summary.warnings.length, 0);
});

test('تعديل الاسم بلا باركود يضيف جديدًا مع تحذير واضح', () => {
  const noBarcode = { ...juice, barcode: '' };
  const summary = MatgarUtils.prepareMenuImport([
    entry(2, { name: 'عصير برتقال طبيعي', sellPrice: '45' }, ['name', 'sellPrice'])
  ], [noBarcode], createId);
  assert.equal(summary.added, 1);
  assert.equal(summary.updated, 0);
  assert.equal(summary.merged.length, 2);
  assert.equal(summary.missingBarcodeCount, 1);
  assert.equal(summary.warnings.length, 1);
  assert.match(summary.warnings[0], /بلا باركود/);
  assert.match(summary.warnings[0], /يبقي القديم/);
  assert.match(summary.warnings[0], /باركودًا ثابتًا/);
  assert.equal(summary.accepted[0].hasBarcode, false);
});

test('تعارض الاسم والباركود يُرفض بسبب واضح', () => {
  const tea = { id: 'p-tea', name: 'شاي', barcode: '01003', qty: 60, active: true, deleted: false };
  const summary = MatgarUtils.prepareMenuImport([
    entry(2, { name: 'شاي', barcode: '01004' })
  ], [{ ...juice }, tea], createId);
  assert.equal(summary.added, 0);
  assert.equal(summary.updated, 0);
  assert.equal(summary.rejected.length, 1);
  assert.match(summary.rejected[0].reason, /تعارض/);
  assert.match(summary.rejected[0].reason, /عصير برتقال طازج/);
  assert.match(summary.rejected[0].reason, /شاي/);
});

test('نفس الاسم بلا باركود يحدّث الموجود ولا يحذّر من تكرار', () => {
  const summary = MatgarUtils.prepareMenuImport([
    entry(2, { name: 'عصير برتقال طازج', sellPrice: '42' }, ['name', 'sellPrice'])
  ], [{ ...juice, barcode: '' }], createId);
  assert.equal(summary.added, 0);
  assert.equal(summary.updated, 1);
  assert.equal(summary.accepted[0].matchedBy, 'name');
  assert.equal(summary.accepted[0].previousName, '');
});

test('إضافة باركود لصنف موجود بالاسم تثبّت هويته للتعديلات القادمة', () => {
  const first = MatgarUtils.prepareMenuImport([
    entry(2, { name: 'عصير برتقال طازج', barcode: '01004' })
  ], [{ ...juice, barcode: '' }], createId);
  assert.equal(first.updated, 1);
  assert.equal(first.merged[0].barcode, '01004');
  const second = MatgarUtils.prepareMenuImport([
    entry(2, { name: 'عصير برتقال طبيعي', barcode: '01004' })
  ], first.merged, createId);
  assert.equal(second.added, 0);
  assert.equal(second.updated, 1);
  assert.equal(second.merged.length, 1);
  assert.equal(second.merged[0].name, 'عصير برتقال طبيعي');
});

test('واجهة الاستيراد تفرّق بالأسماء وتُظهر التحذير قبل التنفيذ وبعده', () => {
  const app = fs.readFileSync('src/app.js', 'utf8');
  assert.match(app, /أصناف جديدة ستُضاف/);
  assert.match(app, /أصناف موجودة ستُحدّث/);
  assert.match(app, /أصناف جديدة أُضيفت/);
  assert.match(app, /أصناف موجودة حُدّثت/);
  assert.match(app, /summary\.warnings/);
  assert.match(app, /previousName/);
});
