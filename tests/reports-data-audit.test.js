/* المسار 2 — التقارير والبيانات: محاكاة بأرقام معروفة للتقارير
   والاستيراد/التصدير وخصم النقاط التاريخي والشراء والجرد وحذف المنيو والمتابعة
   والتجريبي، وفحص مصدري لقواعد الحقول الغائبة (لا محاكي قواعد هنا). */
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
vm.runInContext(read('src/sale-calculator.js'), context);
const U = context.window.MatgarUtils;
const Sales = context.window.MatgarSales;

/* ---------- تقرير يطابق مجموعًا يدويًا، والشيت نفس الأرقام ---------- */
test('تقرير 7 أيام: مجموع يدوي والشيت مطابق والتكلفة غير المعروفة معلَّمة', () => {
  const startMs = new Date(2026, 11, 11).getTime();
  const endMs = new Date(2026, 11, 18).getTime();
  const at = day => new Date(2026, 11, day, 12).getTime();
  const report = U.storePeriodReport({
    sales: [
      { id: 's1', date: at(12), total: 130.3, paymentMethod: 'نقدي', shiftId: 'sh1', returned: false,
        items: [
          { productId: 'a', name: 'كابتشينو', qty: 2, price: 50 },
          { productId: 'b', name: 'كيك', qty: 1, price: 30.3 }
        ] },
      { id: 's2', date: at(13), total: 50, paymentMethod: 'نقدي', returned: true,
        items: [{ productId: 'a', name: 'كابتشينو', qty: 1, price: 50 }] }
    ],
    expenses: [
      { id: 'e1', date: at(12), amount: 0.1, category: 'صيانة' },
      { id: 'e2', date: at(12), amount: 0.2, category: 'صيانة' }
    ],
    shifts: [{ id: 'sh1', shiftNo: 1, status: 'open', openedAt: at(12), openedByName: 'أحمد', openingCash: 0.1 }],
    products: [
      { id: 'a', name: 'كابتشينو', category: 'مشروبات', active: true },
      { id: 'b', name: 'كيك', category: 'حلويات', active: true }
    ],
    deletedProducts: [],
    productCosts: { a: { buyPrice: 20 } }, // كيك بلا تكلفة معروفة
    startMs, endMs
  });
  // يدوي: إيراد 130.3، مصاريف 0.3، صافي 130، هامش (100-40)+(30.3-0)=90.3
  assert.equal(report.totals.revenue, 130.3);
  assert.equal(report.totals.expenses, 0.3);
  assert.equal(report.totals.net, 130);
  assert.equal(report.totals.margin, 90.3);
  assert.equal(report.totals.unknownCostItems, 1);
  assert.deepEqual(plain(report.expenses.map(e => e.amount).sort()), [0.1, 0.2]);
  assert.equal(report.shifts[0].shiftExpenses, 0.3);
  assert.equal(report.shifts[0].expectedCash, 130.1); // 0.1 افتتاح + 130.3 نقدي - 0.3 مصاريف
  const rows = U.periodReportCsvRows(report, { partial: false });
  const flat = rows.map(row => row.join('|'));
  assert.ok(flat.includes('إجمالي الإيرادات|130.3'));
  assert.ok(flat.includes('أسطر بلا تكلفة معروفة (الهامش تقديري)|1'));
  const sheets = U.periodReportXlsxSheets(report, {});
  const summaryText = JSON.stringify(sheets[0].rows);
  assert.ok(summaryText.includes('130.3'));
  assert.ok(summaryText.includes('أسطر بلا تكلفة معروفة'));
});

test('بصمة كاش التقرير: تبديل تكلفة/نقل تاريخ/فئة مصروف يعيد الحساب', () => {
  const day = 86400000;
  const now = new Date(2026, 11, 17, 12).getTime();
  const base = {
    sales: [{ id: 's1', date: now - 1000, total: 100, items: [
      { productId: 'a', name: 'A', qty: 1, price: 100 },
      { productId: 'b', name: 'B', qty: 1, price: 100 }
    ] }],
    expenses: [{ id: 'e1', date: now - 1000, amount: 10, category: 'إيجار' }],
    shifts: [],
    products: [{ id: 'a', name: 'A', active: true }, { id: 'b', name: 'B', active: true }],
    deletedProducts: [],
    productCosts: { a: { buyPrice: 10 }, b: { buyPrice: 90 } },
    startMs: now - day, endMs: now + day,
    previousStartMs: now - 2 * day, previousEndMs: now - day
  };
  const cache = new Map();
  const first = U.storePeriodReportCached(cache, base);
  assert.equal(first.totals.margin, 100); // (100-10)+(100-90)
  assert.equal(U.storePeriodReportCached(cache, base), first, 'بلا تغيير نفس الكائن');
  const swapped = { ...base, productCosts: { a: { buyPrice: 90 }, b: { buyPrice: 10 } } };
  const afterSwap = U.storePeriodReportCached(cache, swapped);
  assert.notEqual(afterSwap, first);
  const moved = { ...base, sales: [{ ...base.sales[0], date: now - 3 * day }] };
  assert.equal(U.storePeriodReportCached(cache, moved).totals.revenue, 0);
  const recategorized = { ...base, expenses: [{ ...base.expenses[0], category: 'رواتب' }] };
  assert.equal(U.storePeriodReportCached(cache, recategorized).expensesByCategory[0].category, 'رواتب');
  const recipeCostOnly = { ...base, productCosts: { a: { buyPrice: 10, recipeCost: 5 }, b: { buyPrice: 90 } } };
  assert.notEqual(U.storePeriodReportCached(cache, recipeCostOnly), first);
});

/* ---------- استيراد: إعادة تسمية بالباركود، فارغ لا يمسح، كسري ---------- */
test('استيراد: إعادة تسمية بالباركود بلا تكرار وخلية فارغة لا تمسح وكمية كسرية تبقى', () => {
  const existing = [
    { id: 'p1', name: 'بن قديم', barcode: '111', qty: 9, minQty: 2, sellPrice: 50, active: false, category: 'خامات' },
    { id: 'p2', name: 'حليب', barcode: '222', qty: 5, minQty: 1, sellPrice: 30, active: true }
  ];
  const summary = U.prepareMenuImport([
    { rowNumber: 2, values: { name: 'بن مختص', barcode: '111', qty: '2.5', minQty: '0.5', sellPrice: '55.999' } },
    { rowNumber: 3, values: { name: 'حليب', barcode: '222', qty: '', sellPrice: '' } }
  ], existing, () => 'new-id');
  assert.equal(summary.merged.length, 2, 'لا تكرار');
  assert.equal(summary.added, 0);
  const beans = summary.merged.find(item => item.id === 'p1');
  assert.equal(beans.name, 'بن مختص');
  assert.equal(beans.qty, 2.5);
  assert.equal(beans.minQty, 0.5);
  assert.equal(beans.sellPrice, 56);
  assert.equal(beans.active, false, 'المخفي يبقى مخفيًا بلا عمود ظهور');
  const milk = summary.merged.find(item => item.id === 'p2');
  assert.equal(milk.qty, 5, 'خلية فارغة لا تصفّر');
  assert.equal(milk.sellPrice, 30);
});

test('استيراد: محطة غير معروفة تُرفض، وصنف قديم بلا كمية/سعر يُكمَّل في الكتابة', () => {
  const bad = U.prepareMenuImport([
    { rowNumber: 2, values: { name: 'شاي', barcode: '333', sellPrice: '10', kitchenStation: 'roof' } }
  ], [], () => 'x1');
  assert.equal(bad.added, 0);
  assert.equal(bad.rejected.length, 1);
  const legacy = U.prepareMenuImport([
    { rowNumber: 2, values: { name: 'قهوة جديدة', barcode: '444' } }
  ], [{ id: 'old', name: 'قهوة', barcode: '444', active: true }], () => 'x2');
  const write = legacy.writes.find(item => item.id === 'old');
  assert.equal(write.qty, 0);
  assert.equal(write.sellPrice, 0);
});

test('شيت الجرد والمنيو: الكمية الكسرية بنمط qty لا عدد صحيح', () => {
  const sheets = U.stockCountXlsxSheets({
    status: 'draft',
    lines: [{ name: 'بن', unit: 'كيلو', systemQty: 4.6, countedQty: 4.5, diff: -0.1, unitCost: 400, diffValue: -40 }]
  }, {});
  const row = sheets[0].rows[3];
  assert.deepEqual(plain(row.slice(2, 5).map(cell => [cell.v, cell.style])),
    [[4.6, 'qty'], [4.5, 'qty'], [-0.1, 'qty']]);
  const bytes = U.buildStyledXlsx(sheets);
  assert.ok(Buffer.from(bytes).includes('4.6'));
  const app = read('src/app.js');
  assert.ok(app.includes("i === 5 || i === 6 ? 'qty'"), 'تصدير المنيو كمية كسرية');
  assert.ok(app.includes("!MatgarUtils.isDeletedFlag(product.deleted)"), 'التصدير يشمل المخفي ويستبعد السلة');
});

/* ---------- تنبيهات مخزون الوصفات ---------- */
test('تنبيه مخزون: صنف بوصفة بحصصه وخامة مخفية مكونة تدخل، والمخفي العادي لا', () => {
  const products = [
    { id: 'latte', name: 'لاتيه', qty: 0, minQty: 5, active: true, recipe: [{ productId: 'milk', qty: 0.2 }] },
    { id: 'milk', name: 'حليب', qty: 26, minQty: 5, unit: 'لتر', active: false },
    { id: 'hidden', name: 'مخفي عادي', qty: 0, minQty: 5, active: false }
  ];
  assert.deepEqual(plain(U.lowStockProducts(products)), [], '130 حصة متاحة فلا تنبيه');
  const low = U.lowStockProducts(products.map(p => p.id === 'milk' ? { ...p, qty: 0.6 } : p));
  assert.deepEqual(plain(low.map(p => [p.name, p.servings])), [['حليب', 0.6], ['لاتيه', 2]]);
  const summary = U.storeOverviewSummary({
    sales: [], products, shifts: [], expenses: [],
    currentUser: { id: 'admin', role: 'admin' }, nowMs: Date.now()
  });
  assert.deepEqual(plain(summary.lowStock), []);
});

/* ---------- إلغاء النقاط: بيع جديد بلا كسب/استبدال، وخصم تاريخي في الهامش ---------- */
test('بيع جديد يتجاهل حقول نقاط قديمة، وتقرير فاتورة تاريخية يخصم خصمها من الهامش', () => {
  const payment = Sales.calculateSale({
    lines: [{ qty: 1, price: 100 }], paymentMethod: 'نقدي', received: 100,
    loyaltyRedeemPoints: 25, loyaltyPointValue: 1, loyaltyMaxPercent: 25,
    loyaltyEarnPerAmount: 10
  });
  assert.equal(payment.total, 100);
  assert.equal('loyaltyDiscount' in payment, false);
  assert.equal('loyaltyPointsEarned' in payment, false);
  assert.equal('loyaltyPointsRedeemed' in payment, false);
  assert.equal(Sales.validateLoyalty, undefined);

  const day = new Date(2026, 11, 17, 12).getTime();
  const report = U.storePeriodReport({
    sales: [{
      id: 'legacy-loyalty', date: day, total: 90, subtotal: 100,
      discount: 0, tax: 0, deliveryFee: 0, loyaltyDiscount: 10,
      loyaltyPointsEarned: 9, loyaltyPointsRedeemed: 10,
      paymentMethod: 'نقدي', returned: false,
      items: [{ productId: 'a', name: 'قهوة', qty: 1, price: 100, buyPrice: 40 }]
    }],
    expenses: [], shifts: [], products: [],
    startMs: new Date(2026, 11, 17).getTime(),
    endMs: new Date(2026, 11, 18).getTime()
  });
  assert.equal(report.totals.loyaltyDiscountTotal, 10);
  assert.equal(report.totals.margin, 50); // هامش أصناف 60 − خصم نقاط تاريخي 10
  assert.equal('loyaltyEarned' in report.totals, false);
  assert.equal('loyaltyRedeemed' in report.totals, false);
  const rows = U.periodReportCsvRows(report, {});
  assert.ok(rows.some(row => row[0] === 'خصم نقاط تاريخي' && row[1] === 10));
  assert.ok(!rows.some(row => row[0] === 'نقاط ولاء مكتسبة' || row[0] === 'نقاط ولاء مستبدلة'));
});

/* ---------- شراء: استلام جزئي/كامل وسطور مكررة ---------- */
test('استلام شراء: جزئي ثم كامل، فوق المتبقي مرفوض، وسطر مكرر يُستهلك بالترتيب', () => {
  const order = { supplierName: 'مورد', items: [
    { productId: 'beans', name: 'بن', qty: 10, receivedQty: 0, unitCost: 400 }
  ] };
  const partial = U.applyPurchaseReceipt(order, { beans: 4 });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.receivedNow[0].qty, 4);
  const full = U.applyPurchaseReceipt(partial.order, { beans: 6 });
  assert.equal(full.status, 'received');
  assert.throws(() => U.applyPurchaseReceipt(full.order, { beans: 1 }), /أكبر من المتبقي/);
  const dup = U.applyPurchaseReceipt({ items: [
    { productId: 'a', name: 'A', qty: 5, receivedQty: 5, unitCost: 10 },
    { productId: 'a', name: 'A', qty: 5, receivedQty: 0, unitCost: 20 }
  ] }, { a: 3 });
  assert.equal(dup.receivedNow[0].unitCost, 20);
  assert.equal(dup.order.items[1].receivedQty, 3);
});

/* ---------- مستودع وهمي: حذف منيو/استرجاع/حذف نهائي وعميل قديم ---------- */
function makeFakeFirestore(seed, uid = 'admin1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  const valueOf = v => (v && typeof v.toMillis === 'function' ? v.toMillis() : v);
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
    let orderField = null;
    let orderDir = 'asc';
    const query = {
      where(field, op, value) { filters.push([field, op, value]); return query; },
      orderBy(field, dir) { orderField = field; orderDir = dir || 'asc'; return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast(n) { limitCount = n; return query; },
      async get() {
        const prefix = pathName + '/';
        let found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, op, value]) => {
            const actual = valueOf(item.data[field]);
            const expected = valueOf(value);
            if (op === '==') return actual === expected;
            if (op === '>=') return actual !== undefined && actual >= expected;
            if (op === '<') return actual !== undefined && actual < expected;
            if (op === 'in') return expected.includes(actual);
            return true;
          }));
        if (orderField) {
          found = found.filter(item => item.data[orderField] !== undefined)
            .sort((a, b) => {
              const diff = valueOf(a.data[orderField]) - valueOf(b.data[orderField]);
              return orderDir === 'desc' ? -diff : diff;
            });
        }
        const sliced = found.slice(0, limitCount);
        return {
          docs: sliced.map(item => ({ id: item.id, exists: true, data: () => clone(item.data) })),
          size: sliced.length, empty: sliced.length === 0
        };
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
  vm.runInContext(read('src/shared-utils.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.MatgarCollections;
}
function seedMenu() {
  return {
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر' },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true },
    'stores/main/products/tea': { name: 'شاي', qty: 5, sellPrice: 15, deleted: false, active: true },
    'stores/main/productCosts/cake': { buyPrice: 12 }
  };
}

test('حذف صنف من المنيو: يبقى محذوفًا بعد إعادة التحميل ثم يُسترجع ثم يُحذف نهائيًا', async () => {
  const fake = makeFakeFirestore(seedMenu());
  const repo = loadRepository(fake);
  const admin = { id: 'admin1', role: 'admin' };
  let state = await repo.readState(admin);
  assert.deepEqual(plain(state.products.map(p => p.id).sort()), ['cake', 'tea']);
  // نفس مسار الواجهة: تعليم الكائن الحالي محذوفًا ثم save('products').
  const cake = state.products.find(p => p.id === 'cake');
  cake.deleted = true;
  cake.deletedAt = Date.now();
  assert.equal(await repo.writeState('products', state.products), true);
  assert.equal(fake.get('products', 'cake').deleted, true);
  // إعادة تحميل كاملة: لا يعود للمنيو، ويظهر في السلة.
  state = await repo.readState(admin);
  assert.deepEqual(plain(state.products.map(p => p.id)), ['tea']);
  assert.deepEqual(plain(state.deletedProducts.map(p => p.id)), ['cake']);
  // استرجاع بنفس مسار الواجهة.
  const restored = { ...state.deletedProducts[0], deleted: false };
  delete restored.deletedAt;
  assert.equal(await repo.writeState('products', [...state.products, restored]), true);
  state = await repo.readState(admin);
  assert.deepEqual(plain(state.products.map(p => p.id).sort()), ['cake', 'tea']);
  assert.equal(state.deletedProducts.length, 0);
  // حذف نهائي: المستند وتكلفته، وحفظ لاحق لا يبعث شبحًا.
  await repo.deleteProduct('cake');
  assert.equal(fake.get('products', 'cake'), undefined);
  assert.equal(fake.get('productCosts', 'cake'), undefined);
  state = await repo.readState(admin);
  assert.equal(await repo.writeState('products', state.products), true);
  assert.equal(fake.get('products', 'cake'), undefined, 'لا شبح {deleted:true} بعد الحذف النهائي');
});

test('عميل قديم ناقص الحقول: تعديل ملفه يكمّل الغائب ولا يمس النقاط', async () => {
  const seed = seedMenu();
  seed['stores/main/customers/01001234567'] = { name: 'قديم', points: 40 };
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  const saved = await repo.saveCustomer({ name: 'قديم محدث', phone: '01001234567', address: 'شارع 1' }, { allowRename: true });
  assert.equal(saved.points, 40);
  const stored = fake.get('customers', '01001234567');
  assert.equal(stored.name, 'قديم محدث');
  assert.equal(stored.phone, '01001234567');
  assert.equal(stored.ordersCount, 0);
  assert.equal(stored.totalSpent, 0);
  assert.equal(stored.lastSaleId, '');
  assert.ok(stored.createdAt && stored.createdBy);
});

test('اكتمال المصاريف: نافذة الدخول معلَّمة وجلب فترة أقدم يعمل', async () => {
  const seed = seedMenu();
  const old = Date.now() - 120 * 86400000;
  seed['stores/main/expenses/old1'] = { amount: 500, category: 'إيجار', date: old, deleted: false };
  seed['stores/main/expenses/new1'] = { amount: 50, category: 'صيانة', date: Date.now(), deleted: false };
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'admin1', role: 'admin' });
  assert.deepEqual(plain(state.expenses.map(e => e.id)), ['new1']);
  assert.ok(state.expensesHistoryCompleteFromMs > old, 'القديم خارج الاكتمال فيُعلَّم جزئيًا');
  const fetched = await repo.fetchExpensesBetween(old - 1000, old + 1000);
  assert.deepEqual(plain(fetched.map(e => [e.id, e.amount])), [['old1', 500]]);
});

test('م-25: جرد صنف بوصفة سحابيًا مرفوض — تُجرد مكوناته لا هو', async () => {
  const seed = seedMenu();
  seed['stores/main/products/latte'] = {
    name: 'لاتيه', qty: 0, sellPrice: 60, deleted: false, active: true,
    recipe: [{ productId: 'milk', qty: 0.2 }]
  };
  seed['stores/main/products/milk'] = { name: 'حليب', qty: 10, sellPrice: 0, deleted: false, active: false };
  seed['stores/main/productCosts/milk'] = { buyPrice: 30 };
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  await assert.rejects(repo.createStockCount({ counted: { latte: 2 }, note: '' }),
    /أصناف الوصفات تُجرد مكوناتها/);
  const count = await repo.createStockCount({ counted: { latte: 2, milk: 8 }, note: '' });
  assert.deepEqual(plain(count.lines.map(l => l.productId)), ['milk']);
  assert.equal(count.lines[0].diff, -2);
});

/* ---------- قواعد: حراس حقول غائبة (فحص مصدري، لا محاكي) ---------- */
test('قواعد: حراس الحقل الغائب وحذف ناعم للمدير واستعادة حركات', () => {
  const rules = read('firestore.rules');
  assert.ok(rules.includes("changedOnly(['deleted', 'deletedAt'])"), 'حذف منتج ناعم');
  assert.ok(rules.includes("('qty' in resource.data)"), 'qty غائبة في حركة كمية');
  assert.ok(rules.includes("o.get('ordersCount', 0)"), 'عميل قديم في معاملة بيع');
  assert.ok(rules.includes("!('phone' in resource.data)"), 'هاتف عميل غائب');
  assert.ok(rules.includes("cust.keys().hasAll(['name', 'phone', 'address'])"));
  assert.ok(rules.includes("product.get('lastStockMoveId', '')"), 'حركة مخزون محروسة');
  assert.ok(rules.includes('المدير في الاستعادة يعيد حركات تاريخية'));
  const app = read('src/app.js');
  assert.ok(app.includes('state.products.find(x => String(x.id) === String(p.id))'),
    'حذف الصنف على الكائن الحالي لا مرجع قديم');
  assert.ok(app.includes('periodReportCache.clear()'), 'مسح كاش التقارير حول التجريبي');
  assert.ok(app.includes('pendingSaves.values()'), 'انتظار الحفظ المعلّق قبل التجريبي');
  const indexes = JSON.parse(read('firestore.indexes.json'));
  assert.ok(indexes.indexes.some(index =>
    index.fields.some(f => f.fieldPath === 'customerId')
    && index.fields.some(f => f.fieldPath === 'createdAt')), 'فهرس سجل العميل');
});
