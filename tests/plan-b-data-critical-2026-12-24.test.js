/* دفعة B (حرج البيانات) — اختبارات سلوكية على بيانات قديمة، محلي فقط.
   ح-7: استيراد حجم بسعر صفر يُرفض كالنموذج اليدوي؛ إضافة بسعر صفر
   مشروعة (سكر زيادة مجانًا) وتبقى مقبولة. */
const assert = require('node:assert/strict');
const test = require('node:test');

global.window = global;
require('../src/shared-utils.js');
const U = global.MatgarUtils;

const row = values => [{ rowNumber: 2, values, presentFields: Object.keys(values) }];

test('ح-7: استيراد حجم بسعر صفر يُرفض مسمّيًا الحجم، ولا يدخل المنتج', () => {
  const result = U.prepareMenuImport(row({
    name: 'قهوة قديمة', sellPrice: '30',
    sizes: '[{"name":"وسط","price":30},{"name":"كبير","price":0}]'
  }), [], () => 'p1');
  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected.length, 1);
  assert.match(result.rejected[0].reason, /كبير/);
  assert.match(result.rejected[0].reason, /أكبر من صفر/);
});

test('ح-7: حجم بلا سعر أصلًا (بيانات قديمة) يُرفض أيضًا', () => {
  const result = U.prepareMenuImport(row({
    name: 'شاي', sellPrice: '15', sizes: '[{"name":"كوباية"}]'
  }), [], () => 'p2');
  assert.equal(result.accepted.length, 0);
  assert.equal(result.rejected.length, 1);
});

test('ح-7: إضافة بسعر صفر تبقى مقبولة وحجم موجب يمر بمعامله', () => {
  const result = U.prepareMenuImport(row({
    name: 'عصير', sellPrice: '40',
    sizes: '[{"name":"كبير","price":60,"factor":1.5}]',
    modifiers: '[{"name":"سكر زيادة","price":0},{"name":"حليب","price":10}]'
  }), [], () => 'p3');
  assert.equal(result.rejected.length, 0);
  assert.equal(result.accepted.length, 1);
  const product = result.writes[0].product || result.accepted[0].product || result.products?.[0];
  const saved = product || result.writes[0];
  assert.equal(saved.sizes[0].price, 60);
  assert.equal(saved.sizes[0].factor, 1.5);
  assert.equal(saved.modifiers[0].price, 0);
});

/* ح-6: تسوية الجرد المحلية بحراس المسار السحابي نفسها — سطر شبح
   (صنف مفقود/محذوف) ومكرر وعدّ غير رقمي لا تُسوّى بصمت. */
const settle = (lines, products) => U.prepareStockCountSettlement({ lines }, products);

test('ح-6: سطر شبح لصنف مفقود يُرفض مسمّيًا ولا يُسوّى على صفر', () => {
  assert.throws(() => settle(
    [{ productId: 'ghost', name: 'صنف اتحذف من زمان', countedQty: 5, unitCost: 10 }],
    [{ id: 'p1', name: 'قهوة', qty: 3 }]
  ), /صنف الجرد غير موجود: صنف اتحذف من زمان/);
});

test('ح-6: صنف محذوف بصيغة قديمة deleted نصية يُرفض كالسحابة', () => {
  assert.throws(() => settle(
    [{ productId: 'p1', name: 'قهوة', countedQty: 5, unitCost: 10 }],
    [{ id: 'p1', name: 'قهوة', qty: 3, deleted: 'true' }]
  ), /صنف الجرد غير موجود/);
});

test('ح-6: سطور مكررة لنفس الصنف — آخر عدّ واحد وحركة واحدة', () => {
  const result = settle([
    { productId: 'p1', name: 'قهوة', countedQty: 1, unitCost: 10 },
    { productId: 'p1', name: 'قهوة', countedQty: 7, unitCost: 10 }
  ], [{ id: 'p1', name: 'قهوة', qty: 3 }]);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].countedQty, 7);
  assert.equal(result.lines[0].diff, 4);
  assert.equal(result.moves.length, 1);
  assert.equal(result.moves[0].qty, 4);
  assert.equal(result.moves[0].newQty, 7);
});

test('ح-6: عدّ مفقود/نصي/سالب في مسودة قديمة يُرفض مسمّيًا', () => {
  const products = [{ id: 'p1', name: 'قهوة', qty: 3 }];
  for (const countedQty of [null, undefined, '5', -1, NaN]) {
    assert.throws(() => settle(
      [{ productId: 'p1', name: 'قهوة', countedQty, unitCost: 10 }], products
    ), /قهوة/, `countedQty=${String(countedQty)}`);
  }
});

test('ح-6: جلسة بلا سطور صالحة تُرفض، وسطر وصفة يُسقط وحده', () => {
  assert.throws(() => settle([], []), /بلا سطور/);
  assert.throws(() => settle([{ name: 'بلا صنف', countedQty: 1 }], []), /بلا سطور/);
  const result = settle([
    { productId: 'dish', name: 'طبق بوصفة', countedQty: 9, unitCost: 5 },
    { productId: 'p1', name: 'قهوة', countedQty: 2, unitCost: '10' }
  ], [
    { id: 'dish', name: 'طبق بوصفة', qty: 0, recipe: [{ productId: 'p1', qty: 1 }] },
    { id: 'p1', name: 'قهوة', qty: '2.5' }
  ]);
  assert.equal(result.lines.length, 1);
  assert.equal(result.lines[0].productId, 'p1');
  assert.equal(result.lines[0].diff, -0.5);
  assert.equal(result.moves[0].type, 'out');
});

test('ح-6: الفرع المحلي في app.js يستخدم الدالة المحروسة نفسها', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const appSrc = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  assert.match(appSrc, /prepareStockCountSettlement\(\s*count, \[\.\.\.state\.products/);
});
