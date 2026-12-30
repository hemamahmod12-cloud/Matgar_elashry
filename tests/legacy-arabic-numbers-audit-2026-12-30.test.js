/* بقايا Number() على أرقام عربية قديمة (فحص 2026-12-30):
   سعر/تكلفة/كمية عربية نصية كانت تُقرأ صفرًا أو NaN في مسارات
   لم يصلها إصلاح الأرقام العربية، بينما التسعير الحي يقرؤها. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = v => JSON.parse(JSON.stringify(v));

function loadUtils() {
  const context = { console, setTimeout, clearTimeout };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.MatgarUtils;
}

test('رسوم توصيل عربية: تُقرأ ويظهر انحرافها عن المنطقة', () => {
  const u = loadUtils();
  const r = u.deliveryFeeCheck('٣٠', 20);
  assert.equal(r.fee, 30);
  assert.equal(r.deviates, true);
  assert.equal(u.deliveryFeeCheck('٢٠', '٢٠').deviates, false);
});

test('ترتيب الأكثر مبيعًا يقرأ كمية عربية', () => {
  const u = loadUtils();
  const ranked = u.rankProductsBySales(
    [{ id: 'b', name: 'ب' }, { id: 'a', name: 'أ' }],
    [{ items: [{ productId: 'a', qty: '٥' }, { productId: 'b', qty: 3 }] }], 1);
  assert.equal(ranked.sorted[0].id, 'a');
  assert.deepEqual(plain(ranked.topIds), ['a']);
});

test('سطر معلّقة بسعر عربي مخزّن لا يُرفض كسعر صفر', () => {
  const u = loadUtils();
  const product = { id: 'p1', name: 'عصير', sellPrice: 50, sizes: [] };
  const bad = u.findZeroPriceSaleLines(
    [{ productId: 'p1', size: 'كبير', price: '٨٠', qty: 1 }],
    id => (String(id) === 'p1' ? product : null));
  assert.deepEqual(plain(bad), []);
});

test('وردية بلا تاريخ لا تبتلع فواتير كل التاريخ في تحذير الإغلاق', () => {
  const u = loadUtils();
  const r = u.shiftCashSummary({ id: 's1', openingCash: 0 }, [
    { total: 50, paymentMethod: 'نقدي', date: 1700000000000 },
    { total: 70, paymentMethod: 'نقدي', date: 1710000000000 }
  ], []);
  assert.equal(r.unassignedCount, 0);
  assert.equal(r.unassignedTotal, 0);
});

test('استعادة محلية: تكلفة عربية قديمة لا تُصفَّر', () => {
  const u = loadUtils();
  const r = u.mergeLocalBackupRestore(
    { products: [], productCosts: [] },
    { products: [{ id: 'p1', name: 'عصير', buyPrice: '٥٠' }] }, false);
  assert.equal(r.productCosts.find(c => String(c.id) === 'p1').buyPrice, 50);
});

test('أمر شراء قديم بكميات عربية: مجاميع واستلام صحيحان', () => {
  const u = loadUtils();
  const order = { items: [{ productId: 'p1', qty: '١٠', receivedQty: '٤', unitCost: '٥٠' }] };
  assert.deepEqual(plain(u.validatePurchaseLines(order.items, () => 'عصير')), []);
  const totals = u.purchaseOrderTotals(order);
  assert.equal(totals.orderedQty, 10);
  assert.equal(totals.receivedQty, 4);
  assert.equal(totals.remainingQty, 6);
  assert.equal(totals.totalCost, 500);
  const applied = u.applyPurchaseReceipt(order, { p1: 6 });
  assert.equal(applied.ok ?? applied.success ?? true, true);
  assert.equal(u.purchaseOrderTotals({ items: applied.lines || applied.items || applied.order.items }).remainingQty, 0);
});

test('الكاشير: أسعار الحجم والإضافة والمعامل بأرقام عربية تُقرأ', () => {
  const cashier = read('src/cashier.js');
  assert.doesNotMatch(cashier, /price: Math\.max\(0, Number\(item\.price\)/);
  assert.doesNotMatch(cashier, /const rawPrice = Number\(size\?\.price/);
  assert.match(cashier, /parseArabicNumber\(item\.price\)/);
  const app = read('src/app.js');
  assert.doesNotMatch(app, /buyPrice: Math\.max\(0, Number\(product\.buyPrice\)/);
});
