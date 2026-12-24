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

/* ح-3: الاستعادة المحلية تدمج بلا حذف كالسحابة — فئات/مورّدون/
   تكاليف/عملاء/قيود مردود قديمة لا تختفي من نسخة جزئية. */
const currentStore = () => ({
  products: [{ id: 'p-old', name: 'صنف قديم' }, { id: 'p1', name: 'قهوة', qty: 1 }],
  sales: [{ id: 's-old', invoiceNo: 900 }],
  moves: [{ id: 'm-old', productId: 'p1', qty: 1 }],
  categories: ['مشروبات', 'حلويات قديمة'],
  suppliers: [{ id: 'sup-old', name: 'مورّد قديم' }, { id: 'sup1', name: 'مورّد' }],
  parked: [{ id: 'park-old', name: 'طاولة قديمة' }],
  expenses: [{ id: 'exp-old', amount: 50 }],
  shifts: [{ id: 'shift-old', shiftNo: 1 }],
  customers: [{ id: '01000000001', phone: '01000000001', name: 'عميل قديم' }],
  productCosts: [{ id: 'p-old', buyPrice: 7 }, { id: 'p1', buyPrice: 10 }],
  purchaseOrders: [{ id: 'po-old', supplierName: 'مورّد قديم' }],
  stockCounts: [{ id: 'sc-old', status: 'confirmed', lines: [] }],
  returnAdjustments: [{ id: 's-old_return', saleId: 's-old', invoiceNo: 900, total: 20 }]
});

test('ح-3: نسخة جزئية تدمج بلا حذف في كل المجموعات ومنها العملاء والقيود', () => {
  const result = U.mergeLocalBackupRestore(currentStore(), {
    partial: true,
    products: [{ id: 'p1', name: 'قهوة محدثة', qty: 5 }],
    sales: [{ id: 's1', invoiceNo: 1001 }],
    categories: ['مشروبات', 'فئة جديدة'],
    suppliers: ['مورّد نصي قديم', { id: 'sup1', name: 'مورّد محدث' }],
    productCosts: [{ id: 'p1', buyPrice: 12 }],
    customers: [{ id: 'legacy-id', phone: '01000000002', name: 'عميل جديد' }],
    returnAdjustments: [
      { id: 'غريب', saleId: 's1', invoiceNo: 1001, total: 30 },
      { id: 'مكرر', saleId: 's1', invoiceNo: 1001, total: 99 }
    ],
    purchaseOrders: [{ id: 'po1', supplierName: 'مورّد' }],
    stockCounts: [{ id: 'sc1', status: 'draft', lines: [] }]
  });
  assert.deepEqual(result.categories, ['مشروبات', 'حلويات قديمة', 'فئة جديدة']);
  assert.ok(result.suppliers.some(s => s.id === 'sup-old'));
  assert.equal(result.suppliers.find(s => s.id === 'sup1').name, 'مورّد محدث');
  assert.ok(result.suppliers.some(s => s.name === 'مورّد نصي قديم'));
  assert.equal(result.productCosts.find(c => c.id === 'p-old').buyPrice, 7);
  assert.equal(result.productCosts.find(c => c.id === 'p1').buyPrice, 12);
  assert.equal(result.customers.length, 2);
  assert.equal(result.customers.find(c => c.phone === '01000000002').id, '01000000002');
  assert.equal(result.returnAdjustments.length, 2);
  assert.equal(result.returnAdjustments.find(a => a.saleId === 's1').id, 's1_return');
  assert.equal(result.returnAdjustments.find(a => a.saleId === 's1').total, 30);
  assert.ok(result.products.some(p => p.id === 'p-old'));
  assert.ok(result.purchaseOrders.some(o => o.id === 'po-old'));
  assert.ok(result.stockCounts.some(c => c.id === 'sc-old'));
});

test('ح-3: كاملة معلنة تستبدل المعلن فقط — معلقة/ورديات/قيود بلا علم اكتمالها تدمج', () => {
  const result = U.mergeLocalBackupRestore(currentStore(), {
    complete: true,
    products: [{ id: 'p1', name: 'قهوة' }],
    sales: [{ id: 's1', invoiceNo: 1001 }],
    categories: ['مشروبات'],
    suppliers: [{ id: 'sup1', name: 'مورّد' }],
    productCosts: [{ id: 'p1', buyPrice: 12 }],
    parked: [{ id: 'park1', name: 'طاولة 1' }],
    shifts: [{ id: 'shift1', shiftNo: 2 }],
    returnAdjustments: [{ saleId: 's1', invoiceNo: 1001, total: 30 }]
    // لا customers ولا expenses: الغياب لا يمسح الحالي كالسحابة
  });
  assert.deepEqual(result.categories, ['مشروبات']);
  assert.equal(result.suppliers.length, 1);
  assert.equal(result.productCosts.length, 1);
  assert.ok(result.parked.some(p => p.id === 'park-old'));
  assert.ok(result.shifts.some(s => s.id === 'shift-old'));
  assert.ok(result.returnAdjustments.some(a => a.saleId === 's-old'));
  assert.equal(result.customers.length, 1);
  assert.equal(result.expenses.length, 1);
  assert.equal(result.moves.length, 1);
});

test('ح-3: تكلفة مستخرجة من buyPrice قديمة تدمج ولا تستبدل، وتُحذف من المنتج', () => {
  const result = U.mergeLocalBackupRestore(currentStore(), {
    products: [{ id: 'p1', name: 'قهوة', buyPrice: 11 }],
    sales: []
  });
  assert.equal(result.productCosts.find(c => c.id === 'p-old').buyPrice, 7);
  assert.equal(result.productCosts.find(c => c.id === 'p1').buyPrice, 11);
  assert.equal(result.products.find(p => p.id === 'p1').buyPrice, undefined);
});
