/* اختبارات الوصفات والتكلفة + أوامر الشراء + الجرد + التكلفة السرية:
   وصفة تخصم مكونين مجمعة عبر الأسطر والأحجام، نقص مكون يرفض بلا
   خصم جزئي، استرجاع يعيد المكونات المجمدة، أوفلاين بلقطة مجمدة،
   استلام شراء يزيد ويكلّف، جرد بفرق وتسوية، ترحيل تكلفة بلا فقد،
   هامش مدير من المجموعة السرية، وكاشير لا يقرأ التكلفة (مصدر قواعد).
   لا محاكي قواعد Firestore متاح: المعاملات محاكاة بمستودع وهمي
   والقواعد فحص مصدري فقط. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const { MatgarUtils } = context.window;

/* ---------- مستودع وهمي (نفس نمط اختبارات التوصيل) ---------- */

function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    const next = { ...clone(previous) };
    Object.entries(clone(data) || {}).forEach(([key, value]) => {
      if (value && value.__del) delete next[key];
      else next[key] = value;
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
  function collectionFor(pathName) {
    let filters = [];
    let limitCount = Infinity;
    const query = {
      where(field, op, value) { filters.push([field, value]); return query; },
      orderBy() { return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, value]) => item.data[field] === value))
          .slice(0, limitCount)
          .map(item => ({ id: item.id, exists: true, data: () => clone(item.data) }));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return { ...query, doc(id) { return refFor(`${pathName}/${id}`); } };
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
      return [...docs.entries()]
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map(([key, data]) => ({ id: key.slice(prefix.length), ...clone(data) }));
    }
  };
}

function loadRepository(fake) {
  const ctx = {
    console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.MatgarCollections;
}

/* قهوة بوصفة: 0.02 كيلو بن + 0.1 لتر حليب لكل كوب، وحجم كبير ×1.5.
   البن والحليب خامات (الحليب مخفي عن البيع)، والتكلفة سرية فقط. */
function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/products/coffee': {
      name: 'قهوة', qty: 0, sellPrice: 50, deleted: false, active: true,
      sizes: [{ id: 's1', name: 'عادي', price: 50 }, { id: 's2', name: 'كبير', price: 70, factor: 1.5 }],
      modifiers: [],
      recipe: [{ productId: 'beans', qty: 0.02 }, { productId: 'milk', qty: 0.1 }]
    },
    'stores/main/products/beans': { name: 'بن', qty: 1, sellPrice: 0, deleted: false, active: true, unit: 'كيلو', sizes: [], modifiers: [] },
    'stores/main/products/milk': { name: 'حليب', qty: 5, sellPrice: 0, deleted: false, active: false, unit: 'لتر', sizes: [], modifiers: [] },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/productCosts/beans': { buyPrice: 400 },
    'stores/main/productCosts/milk': { buyPrice: 30 },
    'stores/main/productCosts/cake': { buyPrice: 12 },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}

function saleRequest(items, total, extra = {}) {
  return {
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items, subtotal: total, discount: 0, tax: 0, total,
    paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: total }],
    cashReceived: total, received: total, walletBalance: 0,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
    ...extra
  };
}

test('وصفة تخصم مكونين مجمعة عبر سطرين وحجم، وكمية الصنف لا تتغير، وفاتورة بلا تكلفة', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  // 2 عادي + 1 كبير (×1.5) = 3.5 وحدة وصفة: بن 0.07، حليب 0.35.
  await repo.createSaleRequest(saleRequest([
    { productId: 'coffee', qty: 2, size: 'عادي', modifiers: [], lineDiscount: 0 },
    { productId: 'coffee', qty: 1, size: 'كبير', modifiers: [], lineDiscount: 0 }
  ], 170), 'op-recipe');
  const result = await repo.processSaleRequest('op-recipe');
  assert.equal(fake.get('products', 'beans').qty, 0.93);
  assert.equal(fake.get('products', 'milk').qty, 4.65);
  assert.equal(fake.get('products', 'coffee').qty, 0);
  const sale = fake.get('sales', result.saleId);
  assert.equal(sale.items.length, 2);
  sale.items.forEach(item => {
    assert.equal('buyPrice' in item, false);
    assert.ok(Array.isArray(item.recipe) && item.recipe.length === 2);
  });
  // سطر الكبير مجمد بمعامل الحجم: بن 0.03 لكل وحدة.
  assert.equal(sale.items[1].recipe.find(entry => entry.productId === 'beans').qty, 0.03);
  const moves = fake.all('stockMoves').filter(move => move.source === 'sale');
  assert.equal(moves.length, 2);
  assert.deepEqual(plain(moves.map(move => [move.productId, move.qty]).sort()),
    [['beans', 0.07], ['milk', 0.35]]);
});

test('صنف بلا وصفة يخصم كميته كما كان', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest([
    { productId: 'cake', qty: 3, size: '', modifiers: [], lineDiscount: 0 }
  ], 90), 'op-plain');
  const result = await repo.processSaleRequest('op-plain');
  assert.equal(fake.get('products', 'cake').qty, 7);
  const sale = fake.get('sales', result.saleId);
  assert.equal('buyPrice' in sale.items[0], false);
  assert.deepEqual(plain(sale.items[0].recipe || []), []);
});

test('نقص مكون يرفض البيع كله برسالة واضحة وبلا خصم جزئي', async () => {
  const seed = seedStore();
  seed['stores/main/products/milk'].qty = 0.15; // يكفي كوبًا واحدًا لا كوبين
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest([
    { productId: 'coffee', qty: 2, size: 'عادي', modifiers: [], lineDiscount: 0 }
  ], 100), 'op-short');
  await assert.rejects(() => repo.processSaleRequest('op-short'), /حليب/);
  assert.equal(fake.get('sales', 'op-short'), undefined);
  assert.equal(fake.get('products', 'beans').qty, 1);
  assert.equal(fake.get('products', 'milk').qty, 0.15);
  assert.equal(fake.all('stockMoves').length, 0);
});

test('استرجاع يعيد المكونات المجمدة حتى بعد تغيير الوصفة', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest([
    { productId: 'coffee', qty: 2, size: 'عادي', modifiers: [], lineDiscount: 0 }
  ], 100), 'op-return');
  const result = await repo.processSaleRequest('op-return');
  assert.equal(fake.get('products', 'beans').qty, 0.96);
  // الوصفة تغيرت بعد البيع: الاسترجاع يعيد المجمدة في الفاتورة.
  const coffee = fake.get('products', 'coffee');
  coffee.recipe = [{ productId: 'beans', qty: 0.05 }];
  const adminFake = fake;
  await adminFake.firebase.firestore().collection('stores').doc('main')
    .collection('products').doc('coffee').set(coffee);
  await repo.createReturnRequest(
    { cashierId: 'cashier1', saleId: result.saleId, items: [{ productId: 'coffee', qty: 2 }] },
    'return_op-return');
  await repo.processReturnRequest('return_op-return');
  assert.equal(fake.get('products', 'beans').qty, 1);
  assert.equal(fake.get('products', 'milk').qty, 5);
  assert.equal(fake.get('products', 'coffee').qty, 0);
});

test('بيع أوفلاين بلقطة وصفة مجمدة: المزامنة تخصم المجمدة لا الحالية', async () => {
  const seed = seedStore();
  // الوصفة الحالية عند المزامنة مختلفة عن لحظة البيع الأوفلاين.
  seed['stores/main/products/coffee'].recipe = [{ productId: 'beans', qty: 0.05 }];
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest([
    { productId: 'coffee', qty: 2, size: 'عادي', modifiers: [], lineDiscount: 0 }
  ], 100, {
    offlineSnapshot: {
      soldAtMs: Date.now(), taxRate: 0, loyaltySettings: null,
      items: [{
        productId: 'coffee', qty: 2, unitPrice: 50, factor: 1,
        recipe: [{ productId: 'beans', qty: 0.02 }, { productId: 'milk', qty: 0.1 }]
      }]
    }
  }), 'op-offline');
  await repo.processSaleRequest('op-offline');
  assert.equal(fake.get('products', 'beans').qty, 0.96);
  assert.equal(fake.get('products', 'milk').qty, 4.8);
});

test('استلام أمر شراء: جزئي ثم كامل يزيد المخزون ويسجل التكلفة والحالة', async () => {
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  const repo = loadRepository(fake);
  const order = await repo.savePurchaseOrder({
    supplierName: 'مورد البن', status: 'sent',
    items: [{ productId: 'beans', qty: 10, unitCost: 380 }]
  });
  assert.equal(order.status, 'sent');
  assert.equal(order.totalCost, 3800);

  const partial = await repo.receivePurchaseOrder(order.id, { beans: 4 });
  assert.equal(partial.order.status, 'partial');
  assert.equal(fake.get('products', 'beans').qty, 5);
  assert.equal(fake.get('productCosts', 'beans').buyPrice, 380);
  const move = fake.all('stockMoves').find(item => item.source === 'purchase');
  assert.ok(move);
  assert.equal(move.qty, 4);
  assert.equal(move.unitCost, 380);
  assert.equal(move.purchaseOrderId, order.id);

  await assert.rejects(() => repo.receivePurchaseOrder(order.id, { beans: 7 }),
    /أكبر من المتبقي|المتبقي/);
  const full = await repo.receivePurchaseOrder(order.id, { beans: 6 });
  assert.equal(full.order.status, 'received');
  assert.equal(fake.get('products', 'beans').qty, 11);
});

test('جرد بفرق: مسودة بلا تسوية، تأكيد يسوّي بحركة جرد، وتأكيد ثانٍ مرفوض', async () => {
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  const repo = loadRepository(fake);
  const count = await repo.createStockCount({
    counted: { beans: 0.8, cake: 12 }, note: 'جرد اختبار'
  });
  assert.equal(count.status, 'draft');
  // المسودة لا تمس المخزون.
  assert.equal(fake.get('products', 'beans').qty, 1);
  assert.equal(fake.get('products', 'cake').qty, 10);
  const beansLine = count.lines.find(line => line.productId === 'beans');
  assert.equal(beansLine.diff, -0.2);
  assert.equal(beansLine.diffValue, -80); // 0.2 × تكلفة 400

  const result = await repo.confirmStockCount(count.id);
  assert.equal(result.count.status, 'confirmed');
  assert.equal(fake.get('products', 'beans').qty, 0.8);
  assert.equal(fake.get('products', 'cake').qty, 12);
  const moves = fake.all('stockMoves').filter(move => move.source === 'stocktake');
  assert.equal(moves.length, 2);
  moves.forEach(move => assert.match(move.reason, /جرد/));
  await assert.rejects(() => repo.confirmStockCount(count.id), /مؤكدة|مسوّاة|بالفعل/);

  // شيت فروق Excel يبنى من نفس المولّد الحالي.
  const sheets = MatgarUtils.stockCountXlsxSheets(result.count, {
    storeName: 'متجر', dateLabel: 'اليوم'
  });
  const bytes = MatgarUtils.buildStyledXlsx(sheets);
  assert.ok(bytes.length > 100);
});

test('ترحيل التكلفة بلا فقد: نسخ للسرية وحذف فعلي من المنتج، والتعارض يبقي السرية', async () => {
  const seed = seedStore();
  seed['stores/main/products/cake'].buyPrice = 12; // قديمة بلا سرية مختلفة
  seed['stores/main/products/beans'].buyPrice = 999; // تعارض مع سرية 400
  delete seed['stores/main/productCosts/cake'];
  const fake = makeFakeFirestore(seed, 'admin1');
  const repo = loadRepository(fake);
  const result = await repo.migrateProductCosts();
  assert.equal(fake.get('productCosts', 'cake').buyPrice, 12);
  assert.equal('buyPrice' in fake.get('products', 'cake'), false);
  assert.equal(fake.get('productCosts', 'beans').buyPrice, 400);
  assert.equal('buyPrice' in fake.get('products', 'beans'), false);
  assert.ok(JSON.stringify(result).includes('beans'));
});

test('هامش المدير مطابق: قديمة بلقطتها وجديدة بوصفة من التكلفة السرية', () => {
  const now = Date.now();
  const report = MatgarUtils.storePeriodReport({
    sales: [
      { id: 'old', date: now, total: 100, items: [{ productId: 'cake', name: 'كيك', qty: 2, price: 50, buyPrice: 20 }] },
      { id: 'new', date: now, total: 100, items: [{ productId: 'coffee', name: 'قهوة', qty: 2, price: 50, recipe: [{ productId: 'beans', qty: 0.02 }, { productId: 'milk', qty: 0.1 }] }] },
      { id: 'plain', date: now, total: 90, items: [{ productId: 'cake', name: 'كيك', qty: 3, price: 30 }] }
    ],
    expenses: [], shifts: [], products: [], deletedProducts: [],
    productCosts: [
      { id: 'beans', buyPrice: 400 }, { id: 'milk', buyPrice: 30 }, { id: 'cake', buyPrice: 12 }
    ],
    startMs: now - 86400000, endMs: now + 86400000,
    previousStartMs: now - 2 * 86400000, previousEndMs: now - 86400000
  });
  // قديمة: (50−20)×2=60. قهوة: تكلفة الكوب 0.02×400+0.1×30=11،
  // هامش (50−11)×2=78. كيك جديدة: (30−12)×3=54. المجموع 192.
  assert.equal(report.totals.margin, 192);
});

test('كاشير لا يقرأ التكلفة: قواعد المجموعات الثلاث للمدير فقط وبلا تكلفة في كود الكاشير', () => {
  const rules = read('firestore.rules');
  for (const collection of ['productCosts', 'purchaseOrders', 'stockCounts']) {
    const block = rules.split(`match /${collection}/`)[1].split('match /')[0];
    assert.match(block, /allow read: if isAdmin\(storeId\)/);
    assert.doesNotMatch(block, /isActiveUser/);
  }
  // المنتج لا يشترط تكلفة، والكاشير لا يكتبها في سلة أو فاتورة.
  assert.doesNotMatch(rules, /data\.buyPrice is number\s*\n\s*&& data\.sellPrice/);
  const cashier = read('src/cashier.js');
  assert.doesNotMatch(cashier, /buyPrice\s*:/);
  assert.doesNotMatch(cashier, /productCosts/);
});
