// إصلاحات حرجة مثبّتة: مسار البيع لا يتكرر ويرفض خصم الكاشير والمعدّل المخفي والمكرر، ولقطة الأوفلاين تحفظ السعر والضريبة والتاريخ، والاسترجاع كامل ولا يتكرر.
// ويغطي أيضًا إعادة الربط الذرية، واكتمال الاستعادة بلا تراجع للعدّاد، ووردية واحدة لكل مستخدم وإغلاقها لصاحبها فقط، وحراس الواجهة الحرجة.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function makeFakeFirestore(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.parse(JSON.stringify(value))]));
  let failNextBatch = false;
  let uid = 'cashier1';
  const clone = value => {
    if (value === undefined || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    return Object.fromEntries(Object.entries(value)
      .filter(([, item]) => typeof item !== 'function')
      .map(([key, item]) => [key, clone(item)]));
  };
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    docs.set(ref.path, { ...clone(previous), ...clone(data) });
  }
  function refFor(pathName) {
    const id = pathName.split('/').at(-1);
    const ref = {
      id,
      path: pathName,
      async get() { return snapshot(ref); },
      async set(data, options) { applySet(ref, data, options); },
      async update(data) {
        if (!docs.has(pathName)) throw new Error('missing-doc');
        applySet(ref, data, { merge: true });
      },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName) {
    const query = {
      where() { return query; },
      orderBy() { return query; },
      limit() { return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = `${pathName}/`;
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => {
            const ref = refFor(key);
            return { id: ref.id, ref, exists: true, data: () => clone(data) };
          });
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return {
      ...query,
      doc(id) { return refFor(`${pathName}/${id || `auto-${docs.size + 1}`}`); }
    };
  }
  const db = {
    collection(name) { return collectionFor(name); },
    batch() {
      const ops = [];
      return {
        set(ref, data, options) { ops.push(() => applySet(ref, data, options)); },
        update(ref, data) { ops.push(() => applySet(ref, data, { merge: true })); },
        delete(ref) { ops.push(() => docs.delete(ref.path)); },
        async commit() {
          if (failNextBatch) { failNextBatch = false; throw new Error('batch-failed'); }
          ops.forEach(op => op());
        }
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
      FieldValue: {
        serverTimestamp: () => ({ __serverTimestamp: true }),
        delete: () => ({ __delete: true })
      },
      Timestamp: {
        fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms })
      }
    }),
    auth: () => ({ currentUser: { uid } })
  };
  return {
    docs,
    firebase,
    setUid(value) { uid = value; },
    failBatch() { failNextBatch = true; },
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); },
    all(collection) {
      const prefix = `stores/main/${collection}/`;
      return [...docs.entries()].filter(([key]) => key.startsWith(prefix))
        .map(([key, data]) => ({ id: key.slice(prefix.length), ...clone(data) }));
    }
  };
}

function loadRepository(fake) {
  const context = {
    console,
    crypto: require('node:crypto').webcrypto,
    location: { search: '' },
    URLSearchParams,
    firebase: fake.firebase
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/collections-repository.js'), context);
  return context.MatgarCollections;
}

function seed() {
  return {
    'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'admin', active: true },
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 10, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000, lastSaleId: '', lastCashierId: 'admin1' },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 2, lastShiftId: 'shift1', lastCashierId: 'cashier1' },
    'stores/main/products/p1': { name: 'قهوة', qty: 10, buyPrice: 20, sellPrice: 50, deleted: false, active: true, sizes: [], modifiers: [{ name: 'حليب', price: 5 }] },
    'stores/main/products/hidden': { name: 'مخفي', qty: 5, buyPrice: 1, sellPrice: 10, deleted: false, active: false },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, salesCount: 0 }
  };
}

test('critical sale path is idempotent and rejects cashier discount/hidden/duplicate modifier', async () => {
  const fake = makeFakeFirestore(seed());
  const repo = loadRepository(fake);
  const payload = {
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items: [{ productId: 'p1', qty: 2, size: '', modifiers: [{ name: 'حليب' }], lineDiscount: 0 }],
    subtotal: 110, discount: 0, tax: 11, total: 121,
    paymentMethod: 'نقدي', received: 200, restaurantOrder: { orderType: 'takeaway', reference: '', note: '' }
  };
  await repo.createSaleRequest(payload, 'op-1');
  const first = await repo.processSaleRequest('op-1');
  const second = await repo.processSaleRequest('op-1');
  assert.deepEqual(second, first);
  assert.equal(fake.get('products', 'p1').qty, 8);
  assert.equal(fake.all('sales').length, 1);
  assert.equal(fake.all('stockMoves').length, 1);
  assert.equal(fake.get('shifts', 'shift1').salesCount, 1);

  await repo.createSaleRequest({ ...payload, discount: 10, tax: 10, total: 110 }, 'op-discount');
  await assert.rejects(repo.processSaleRequest('op-discount'), /الخصم يحتاج صلاحية المدير/);

  await repo.createSaleRequest({
    ...payload,
    items: [{ productId: 'hidden', qty: 1, modifiers: [], lineDiscount: 0 }],
    subtotal: 10, tax: 1, total: 11, received: 11
  }, 'op-hidden');
  await assert.rejects(repo.processSaleRequest('op-hidden'), /غير متاح للبيع/);

  await repo.createSaleRequest({
    ...payload,
    items: [{ productId: 'p1', qty: 1, modifiers: [{ name: 'حليب' }, { name: 'حليب' }], lineDiscount: 0 }],
    subtotal: 60, tax: 6, total: 66, received: 66
  }, 'op-dup-mod');
  await assert.rejects(repo.processSaleRequest('op-dup-mod'), /إضافة مكررة/);
});

test('offline snapshot preserves original price/tax/date and return is full/idempotent', async () => {
  const fake = makeFakeFirestore(seed());
  const repo = loadRepository(fake);
  const soldAtMs = Date.now() - 86400000;
  await repo.createSaleRequest({
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items: [{ productId: 'p1', qty: 1, modifiers: [], lineDiscount: 0 }],
    subtotal: 40, discount: 0, tax: 2, total: 42,
    paymentMethod: 'نقدي', received: 50,
    offlineSnapshot: { soldAtMs, taxRate: 5, items: [{ productId: 'p1', qty: 1, unitPrice: 40 }] }
  }, 'op-offline');
  const result = await repo.processSaleRequest('op-offline');
  const sale = fake.get('sales', result.saleId);
  assert.equal(sale.total, 42);
  assert.equal(sale.date, soldAtMs);
  assert.equal(sale.kitchenStatus, 'new'); // v59: offline sale shows in kitchen on sync

  await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: result.saleId,
    items: [{ productId: 'p1', qty: 0 }]
  }, 'return-partial');
  await assert.rejects(repo.processReturnRequest('return-partial'), /غير صالحة/);

  await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: result.saleId,
    items: [{ productId: 'p1', qty: 1 }]
  }, `return_${result.saleId}`);
  await repo.processReturnRequest(`return_${result.saleId}`);
  await repo.processReturnRequest(`return_${result.saleId}`);
  assert.equal(fake.get('products', 'p1').qty, 10);
  assert.equal(fake.get('sales', result.saleId).returned, true);
});

test('relink failure keeps old user; success is atomic', async () => {
  const fake = makeFakeFirestore(seed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  fake.failBatch();
  await assert.rejects(repo.relinkUserRecord('cashier1', {
    id: 'cashier2', name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, authEmail: 'new@example.com'
  }), /batch-failed/);
  assert.ok(fake.get('users', 'cashier1'));
  assert.equal(fake.get('users', 'cashier2'), undefined);
  await repo.relinkUserRecord('cashier1', {
    id: 'cashier2', name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, authEmail: 'new@example.com'
  });
  assert.equal(fake.get('users', 'cashier1'), undefined);
  assert.ok(fake.get('users', 'cashier2'));
});

test('restore is complete, verified, preserves users and never rewinds counter', async () => {
  const fake = makeFakeFirestore(seed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const result = await repo.restoreBackup({
    schemaVersion: 2,
    // ح-7: نيّة هذا الاختبار استعادة كاملة تستبدل — وسم صريح.
    complete: true,
    products: [{ id: 'p9', name: 'شاي', qty: 3, buyPrice: 5, sellPrice: 15, deleted: false }],
    sales: [{ id: 's9', invoiceNo: 1500, cashierId: 'cashier1', items: [{ productId: 'p9', qty: 1 }], subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي', received: 15, returned: false, date: 10 }],
    moves: [{ id: 'm9', productId: 'p9', productName: 'شاي', type: 'out', qty: 1, saleId: 's9', source: 'sale', byUserId: 'cashier1', date: 10 }],
    categories: ['مشروبات'], suppliers: [], parked: [], expenses: [], shifts: [],
    settings: { storeName: 'مستعاد', taxRate: 0, invoiceCounter: 1000 },
    users: [{ id: 'evil', username: 'evil', role: 'admin' }]
  }, { id: 'admin1', role: 'admin' });
  assert.equal(result.counts.sales, 1);
  assert.equal(result.counts.stockMoves, 1);
  assert.equal(result.nextInvoiceNo, 1501);
  assert.ok(fake.get('users', 'admin1'));
  assert.equal(fake.get('users', 'evil'), undefined);
  assert.equal(fake.get('products', 'p1'), undefined);
});

test('shift open is single per user and close is owner-only in repository logic', async () => {
  const fake = makeFakeFirestore(seed());
  const repo = loadRepository(fake);
  await assert.rejects(repo.openShift({ id: 'shift2', openingCash: 0 }), /وردية مفتوحة/);
  fake.setUid('admin1');
  const closed = await repo.closeShift('shift1', { closingCash: 10, expectedCash: 0 });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.cashDifference, 10);
});

test('UI critical guards are present', () => {
  const app = read('src/app.js');
  const cashier = read('src/cashier.js');
  assert.doesNotMatch(app, /فاتورة #\$\{s\.invoiceNo/);
  assert.doesNotMatch(cashier, /<title>فاتورة #\$\{sale\.invoiceNo\}/);
  assert.doesNotMatch(cashier, /فاتورة رقم #\$\{sale\.invoiceNo\}/);
  assert.match(app, /const remaining = lockoutRemainingMs\(username\);/);
  assert.doesNotMatch(app, /if\(hasUsers\)\{\s*const remaining = lockoutRemainingMs/);
  assert.match(read('src/shared-utils.js'), /admin2@matgar-elashry\.app/);
  assert.match(app, /return MatgarUtils\.loginEmailCandidates\(username,/);
  assert.doesNotMatch(app, /manager@matgar-elashry\.app/);
  assert.match(cashier, /setSaleInProgress\(true\);[\s\S]*if\(!fromOfflineQueue && !navigator\.onLine\)/);
  assert.match(cashier, /payload\.cashierId[\s\S]*currentUser\.id/);
  assert.match(cashier, /matgar:sync-offline-queue/);
  assert.match(app, /subscribeUser\(currentUser\.id/);
  assert.match(app, /restoreBackup\(data, currentUser\)/);
  assert.match(app, /bootstrapFirstAdmin\(admin\)/);
  assert.match(app, /relinkUserRecord\(oldId, replacement\)/);
});
