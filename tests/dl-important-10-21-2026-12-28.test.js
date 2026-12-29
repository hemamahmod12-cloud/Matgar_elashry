/* بنود dl.new المهمة 10-21 (ورديات/نسخ/دفتر/عدّادات) 2026-12-28 — سلوكي، بيانات قديمة.
   القواعد تُفحص بنيويًا هنا وتنفيذيًا في محاكي CI (firestore-rules-emulator). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');
const repoSrc = read('src/collections-repository.js');

/* ——— قواعد 10-13 (بنيوي؛ الحكم التنفيذي للمحاكي) ——— */
test('10: إغلاق الوردية بمعادلة متوقع كاملة (افتتاحي + نقدي − مصروفات − مردود سابق)', () => {
  // ق1: كود الإغلاق صار دالة shiftCloseOk مشتركة مالك/مدير.
  const close = rules.slice(rules.indexOf('function shiftCloseOk'), rules.indexOf('function shiftSaleTotalsOk'));
  assert.match(close, /'expensesTotal', 'cashReturnsOtherShift'/);
  assert.match(close, /oldNum\(resource\.data, 'openingCash'\)/);
  assert.match(close, /oldNum\(resource\.data, 'cashSales'\)/);
  assert.match(close, /oldNum\(request\.resource\.data, 'expensesTotal'\)/);
  assert.match(close, /oldNum\(request\.resource\.data, 'cashReturnsOtherShift'\)/);
  assert.doesNotMatch(close, /expectedCash\s*\n?\s*<=/);
});
test('11: مسح/ضبط activeShiftId مربوط بحالة الوردية القديمة والجديدة', () => {
  assert.match(rules, /function activeShiftPointerOk\(storeId, userId\)/);
  assert.match(rules, /activeShiftPointerOk\(storeId, userId\)/);
  const fn = rules.slice(rules.indexOf('function activeShiftPointerOk'), rules.indexOf('function changedOnly'));
  assert.match(fn, /oldShift\.get\('status', ''\) == 'closed'/);
  assert.match(fn, /newShift\.get\('status', ''\) == 'open'/);
});
test('12: openingCash/shiftNo/openedById مساواة أو شفاء قديم غير صالح فقط', () => {
  const fn = rules.slice(rules.indexOf('function validShiftUpdate'), rules.indexOf('function validRequestCustomer'));
  // shiftNo صالح لا يتغير، وغير الصالح يُشفى لصحيح موجب
  assert.match(fn, /data\.get\('shiftNo', null\) == o\.shiftNo/);
  // openingCash رقمي لا يتغير، والنصي يُشفى لقيمته الرقمية نفسها
  assert.match(fn, /data\.get\('openingCash', null\) == o\.openingCash/);
  assert.match(fn, /money\(data\.openingCash\)/);
  // openedById غير فارغ لا يُستبدل بغيره
  assert.match(fn, /data\.get\('openedById', ''\) == o\.openedById/);
});
test('13: deltaEq يرفض حذف مجموع موجود (وغيابه أصلًا من قديمة يمر)', () => {
  const fn = rules.slice(rules.indexOf('function deltaEq'), rules.indexOf('function bootstrapReady'));
  assert.match(fn, /!\(key in old\) && !\(key in data\)/);
  assert.match(fn, /key in data && data\[key\] is number/);
});

/* ——— حاضنة مستودع (نفس dl-critical + حقن أخطاء/رفض قواعد) ——— */
function makeFakeFirestore(seed, uid = 'cashier1', opts = {}) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v);
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    const next = { ...clone(previous) };
    Object.entries(clone(data) || {}).forEach(([key, value]) => {
      if (value && value.__del) delete next[key]; else next[key] = value;
    });
    docs.set(ref.path, next);
  }
  function refFor(pathName) {
    const ref = {
      id: pathName.split('/').at(-1), path: pathName,
      async get() { return snapshot(ref); },
      async set(data, options) { applySet(ref, data, options); },
      async update(data) { applySet(ref, data, { merge: true }); },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName, filters = []) {
    const query = {
      where(field, op, value) { return collectionFor(pathName, [...filters, [field, op, value]]); },
      orderBy() { return query; },
      limit() { return query; },
      limitToLast() { return query; },
      async get() {
        if (opts.failOriginal && filters.some(([f]) => f === 'originalCashierId')) {
          throw Object.assign(new Error(opts.failOriginal.message || 'boom'),
            { code: opts.failOriginal.code || 'permission-denied' });
        }
        // محاكاة قواعد: مصروفات/حركات بلا فلتر للكاشير = permission-denied
        if (opts.denyUnfiltered && !filters.length
          && opts.denyUnfiltered.some(name => pathName.endsWith('/' + name))) {
          throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
        }
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, op, value]) => op === '>='
            ? item.data[field] >= value : op === '<' ? item.data[field] < value
            : item.data[field] === value))
          .map(item => ({ id: item.id, exists: true, data: () => clone(item.data) }));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return { ...query, doc(id) { return refFor(`${pathName}/${id}`); },
      async add(data) { const ref = refFor(`${pathName}/auto-${docs.size}`); applySet(ref, data); return ref; } };
  }
  const db = {
    collection(name) { return collectionFor(name); },
    batch() {
      const ops = [];
      return {
        set(ref, data, options) { ops.push(() => applySet(ref, data, options)); },
        update(ref, data) { ops.push(() => applySet(ref, data, { merge: true })); },
        delete(ref) { ops.push(() => docs.delete(ref.path)); },
        async commit() { ops.forEach(op => op()); }
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const tx = {
        async get(ref) { return snapshot(ref); },
        set(ref, data, options) { writes.push(() => applySet(ref, data, options)); },
        update(ref, data) { writes.push(() => applySet(ref, data, { merge: true })); },
        delete(ref) { writes.push(() => docs.delete(ref.path)); }
      };
      const result = await callback(tx);
      writes.forEach(write => write());
      return result;
    }
  };
  const firebase = {
    firestore: Object.assign(() => db, {
      FieldValue: { serverTimestamp: () => ({ __ts: true }), delete: () => ({ __del: true }) },
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid } })
  };
  return {
    firebase,
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); },
    all(collection) {
      const prefix = `stores/main/${collection}/`;
      return [...docs.entries()].filter(([k]) => k.startsWith(prefix))
        .map(([k, v]) => ({ id: k.slice(prefix.length), ...clone(v) }));
    }
  };
}
function loadRepository(fake) {
  const ctx = { console, crypto: require('node:crypto').webcrypto, location: { search: '' },
    URLSearchParams, firebase: fake.firebase, setTimeout, clearTimeout };
  ctx.window = ctx; ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(repoSrc, ctx);
  return ctx.MatgarCollections;
}
const adminUser = { name: 'مدير', username: 'manager1', role: 'admin', active: true };
const cashierUser = { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' };
function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { ...cashierUser },
    'stores/main/users/admin1': { ...adminUser },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1',
      openingCash: 500, deleted: false, totalSales: 100, cashSales: 100, cardSales: 0, walletSales: 0, salesCount: 1 },
    ...extra
  };
}

test('10-عميل: closeShift يكتب expensesTotal وcashReturnsOtherShift مع الإغلاق', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  await repo.closeShift('shift1', { closingCash: 530, expectedCash: 530,
    expensesTotal: 50, cashReturnsOtherShift: 20 });
  const shift = fake.get('shifts', 'shift1');
  assert.equal(shift.status, 'closed');
  assert.equal(shift.expensesTotal, 50);
  assert.equal(shift.cashReturnsOtherShift, 20);
  // 500 + 100 − 50 − 20 = 530
  assert.equal(shift.expectedCash, 530);
});

test('14: دين المورد عند الاستلام يحمل partyId = supplierId', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/purchaseOrders/po1': { supplierId: 'sup-9', supplierName: 'مورد تسعة',
      items: [{ productId: 'cake', name: 'كيك', qty: 2, receivedQty: 0, unitCost: 10 }],
      status: 'sent', totalCost: 20, deleted: false }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.receivePurchaseOrder('po1', { cake: 2 });
  const debts = fake.all('ledgerMoves').filter(m => m.kind === 'supplier-debt');
  assert.equal(debts.length, 1);
  assert.equal(debts[0].partyId, 'sup-9');
  assert.equal(debts[0].amount, 20);
});

test('15: تعديل أمر شراء مستلم لا يمسح lastReceivedAt', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/purchaseOrders/po1': { supplierId: 'sup-9', supplierName: 'مورد',
      items: [{ productId: 'cake', name: 'كيك', qty: 2, receivedQty: 2, unitCost: 10 }],
      status: 'received', totalCost: 20, deleted: false, lastReceivedAt: 1700000000000,
      createdAt: 1690000000000, createdBy: 'admin1' }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.savePurchaseOrder({ id: 'po1', supplierId: 'sup-9', supplierName: 'مورد',
    items: [{ productId: 'cake', qty: 3, unitCost: 10 }] });
  assert.equal(fake.get('purchaseOrders', 'po1').lastReceivedAt, 1700000000000);
});

test('16: خطأ غير الفهرس في فواتير originalCashierId يُرمى لا يُبتلع', async () => {
  const fake = makeFakeFirestore(seedStore(), 'cashier1',
    { failOriginal: { code: 'permission-denied', message: 'denied' } });
  const repo = loadRepository(fake);
  await assert.rejects(
    repo.fetchSalesBetween({ id: 'cashier1', role: 'cashier' }, 0, Infinity),
    /denied/);
});
test('16: خطأ الفهرس وحده يُبتلع (لا فهرس = لا فواتير أصلية، الباقي يصل)', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/s1': { cashierId: 'cashier1', invoiceNo: 1000, total: 30, date: 5000 }
  }), 'cashier1', { failOriginal: { code: 'failed-precondition', message: 'requires an index' } });
  const repo = loadRepository(fake);
  const sales = await repo.fetchSalesBetween({ id: 'cashier1', role: 'cashier' }, 0, Infinity);
  assert.equal(sales.map(s => s.id).join(','), 's1');
});

test('17: مدير معطّل لا يرحّل التكاليف', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/admin1': { ...adminUser, active: false },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, buyPrice: 12 }
  }), 'admin1');
  const repo = loadRepository(fake);
  await assert.rejects(repo.migrateProductCosts(), /للمدير فقط/);
  assert.equal(fake.get('products', 'cake').buyPrice, 12);
});

test('18: نسخة الكاشير لا تفشل على المصروفات/الحركات وتشمل فواتير originalCashierId', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/s1': { cashierId: 'cashier1', invoiceNo: 1000, total: 30, date: 5000 },
    'stores/main/sales/s2': { cashierId: 'admin1', originalCashierId: 'cashier1',
      invoiceNo: 1001, total: 60, date: 6000 },
    'stores/main/expenses/e1': { amount: 50, date: 5000, deleted: false },
    'stores/main/stockMoves/m1': { productId: 'cake', type: 'out', qty: 1, date: 5000 }
  }), 'cashier1', { denyUnfiltered: ['expenses', 'stockMoves'] });
  const repo = loadRepository(fake);
  const history = await repo.fetchFullHistory({ id: 'cashier1', role: 'cashier' });
  assert.equal(history.sales.map(s => s.id).sort().join(','), 's1,s2');
  // لا قائمة فارغة تمسح حالة الجهاز عند بناء النسخة: الحقل غائب
  assert.equal(history.expenses, undefined);
  assert.equal(history.moves, undefined);
});

test('19: عدّاد كسري قديم 5000.7 يُرفع لـ 5001 عند حفظ الإعدادات (ceil لا floor)', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 5000.7 },
    'stores/main/settings/main': { storeName: 'متجر', invoiceCounter: 5000.7 }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.writeState('settings', { storeName: 'متجر', invoiceCounter: 5000.7 });
  assert.equal(fake.get('invoiceCounters', 'main').nextInvoiceNo, 5001);
  assert.equal(fake.get('settings', 'main').invoiceCounter, undefined);
});
test('19: استعادة بعدّاد كسري لا ترجع برقم فاتورة', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 5000.7 }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.restoreBackup({
    products: [{ id: 'cake', name: 'كيك', qty: 1, sellPrice: 30 }],
    sales: [{ id: 's1', invoiceNo: 4999, total: 30, subtotal: 30,
      items: [{ productId: 'cake', qty: 1, unitPrice: 30 }] }],
    settings: { invoiceCounter: 5000.7 }
  }, { id: 'admin1', role: 'admin' });
  assert.equal(fake.get('invoiceCounters', 'main').nextInvoiceNo, 5001);
});

test('20: استرجاع كسري 0.1+0.2 لفواتير مباعة 0.3 يمر (roundQty عند التجميع)', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false },
    'stores/main/sales/s1': { cashierId: 'cashier1', shiftId: 'shift1', invoiceNo: 1000,
      total: 9, paymentMethod: 'نقدي', returned: false, deleted: false,
      items: [{ productId: 'cake', qty: 0.3, unitPrice: 30 }] },
    'stores/main/returnRequests/r1': { cashierId: 'cashier1', status: 'pending', saleId: 's1',
      items: [{ productId: 'cake', qty: 0.1 }, { productId: 'cake', qty: 0.2 }] }
  }));
  const repo = loadRepository(fake);
  const result = await repo.processReturnRequest('r1');
  assert.equal(result.status, 'completed');
  assert.equal(fake.get('sales', 's1').returned, true);
});

test('21: طلب استرجاع بلا cashierId يُربط بالجلسة، والمزوّر يُستبدل بها', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/s1': { cashierId: 'cashier1', invoiceNo: 1000, total: 30,
      returned: false, deleted: false, items: [{ productId: 'cake', qty: 1 }] }
  }));
  const repo = loadRepository(fake);
  const id1 = await repo.createReturnRequest({ saleId: 's1', items: [{ productId: 'cake', qty: 1 }] });
  assert.equal(fake.get('returnRequests', id1).cashierId, 'cashier1');
  const id2 = await repo.createReturnRequest(
    { saleId: 's1', cashierId: 'someone-else', items: [{ productId: 'cake', qty: 1 }] });
  assert.equal(fake.get('returnRequests', id2).cashierId, 'cashier1');
});
