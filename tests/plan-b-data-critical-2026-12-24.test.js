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
