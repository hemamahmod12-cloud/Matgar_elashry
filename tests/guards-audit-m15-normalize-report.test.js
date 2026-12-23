/* م-15: تطبيع لا يبتلع غيابًا جوهريًا ولا قصًّا بصمت. */
const assert = require('node:assert/strict');
const test = require('node:test');
const Schema = require('../src/data-schema.js');

test('م-15: فاتورة بلا طريقة دفع/إجمالي تُبلَّغ ولا تُخترع قيمها', () => {
  const r = Schema.normalizeRecord('sales', 's1', {
    invoiceNo: 5, cashierId: 'u1', date: 1000,
    items: [{ name: 'شاي', qty: 1, price: 10 }]
  });
  assert.ok(r.unfixable.some(x => x.includes('paymentMethod')), r.unfixable.join(' | '));
  assert.ok(r.unfixable.some(x => x.includes('total')), r.unfixable.join(' | '));
  assert.ok(!('paymentMethod' in r.patch));
  assert.ok(!('total' in r.patch));
  // أجزاء دفع موجودة: الطريقة تُشتق «تقسيم» لا تُخترع نقديًا.
  const split = Schema.normalizeRecord('sales', 's2', {
    invoiceNo: 6, cashierId: 'u1', date: 1000, total: '30',
    items: [{ name: 'شاي', qty: 1, price: 30 }],
    paymentParts: [{ method: 'نقدي', amount: 10 }, { method: 'بطاقة', amount: 20 }]
  });
  assert.equal(split.patch.paymentMethod, 'تقسيم');
  assert.ok(!split.unfixable.some(x => x.includes('paymentMethod')));
});

test('م-15: وردية قديمة بلا حالة لا تصبح مفتوحة بصمت؛ الجديدة مفتوحة', () => {
  const old = Schema.normalizeRecord('shifts', 'sh1', {
    shiftNo: 3, openedAt: 1000, openedById: 'u1', openingCash: 100
  });
  assert.equal(old.patch.status, 'closed');
  assert.ok(old.unfixable.some(x => x.includes('حالة وردية')), old.unfixable.join(' | '));
  const fresh = Schema.withDefaults('shifts', { id: 'new', openedById: 'u1', shiftNo: 4 });
  assert.equal(fresh.status, 'open');
});

test('م-15: كل قصّ قائمة يُبلَّغ بعدده (شراء/جرد/وصفة/أحجام/إضافات)', () => {
  const po = Schema.normalizeRecord('purchaseOrders', 'po1', {
    supplierName: 'م', status: 'draft', totalCost: 1, date: 1000,
    items: Array.from({ length: 205 }, (_, i) => ({ name: 'صنف' + i, qty: 1 }))
  });
  assert.equal(po.patch.items.length, 200);
  assert.ok(po.unfixable.some(x => x.includes('200') && x.includes('5')), po.unfixable.join(' | '));

  const sc = Schema.normalizeRecord('stockCounts', 'sc1', {
    status: 'draft', date: 1000,
    lines: Array.from({ length: 503 }, (_, i) => ({ name: 'صنف' + i, countedQty: 1 }))
  });
  assert.equal(sc.patch.lines.length, 500);
  assert.ok(sc.unfixable.some(x => x.includes('500') && x.includes('3')), sc.unfixable.join(' | '));

  const prod = Schema.normalizeRecord('products', 'p1', {
    name: 'صنف', qty: 1, sellPrice: 10,
    recipe: Array.from({ length: 55 }, (_, i) => ({ productId: 'ing' + i, qty: 1 })),
    sizes: Array.from({ length: 52 }, (_, i) => ({ name: 'حجم' + i, price: 1 })),
    modifiers: Array.from({ length: 51 }, (_, i) => ({ name: 'إضافة' + i, price: 1 }))
  });
  assert.equal(prod.patch.recipe.length, 50);
  assert.equal(prod.patch.sizes.length, 50);
  assert.equal(prod.patch.modifiers.length, 50);
  for (const label of ['وصفة', 'sizes', 'modifiers']) {
    assert.ok(prod.unfixable.some(x => x.includes(label)), label + ': ' + prod.unfixable.join(' | '));
  }
});
