/* دفعة 5 (v101) 2026-12-29 — سلوكي على بيانات قديمة/فاسدة.
   كل اختبار يفشل قبل الإصلاح وينجح بعده. البنود: B2، B3، B5، B7، B8،
   C1، C4، C5، C6، C7، د-3 (مكدس التنقل)، ب-1 (سقف القراءات)،
   كشف التدقيق ح-1/ح-2/م-1، إغلاق الوردية #15 (إعادة + تشخيص). */
process.env.TZ = 'America/Los_Angeles';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const repoSrc = read('src/collections-repository.js');

function loadUtils() {
  const context = { window: {}, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}
const Utils = loadUtils();

/* استخراج دالة مستوى أعلى من src/app.js بمطابقة الأقواس (لا نص). */
function extractAppFunction(name) {
  const start = appSrc.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`function ${name} not found in app.js`);
  let i = appSrc.indexOf('{', start);
  let depth = 0;
  for (; i < appSrc.length; i += 1) {
    if (appSrc[i] === '{') depth += 1;
    else if (appSrc[i] === '}') { depth -= 1; if (!depth) return appSrc.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces in ${name}`);
}
function runAppFunction(name, extra = {}) {
  const context = { window: {}, setTimeout, clearTimeout, console,
    MatgarUtils: Utils, recordHealthSuccess: () => {}, ...extra };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(extractAppFunction(name), context);
  return context;
}

/* ——— B2: صنف قديم بـ active نصي 'false' يمر ثم تموت مزامنته ——— */
test('B2: checkLocalSaleStock يرفض active نصي false/0 ويقبل true والقديم بلا الحقل', () => {
  const lines = [{ productId: 'p1', qty: 1 }];
  for (const active of ['false', '0', false]) {
    const result = Utils.checkLocalSaleStock(lines, [{ id: 'p1', name: 'قهوة', active, qty: 10 }]);
    assert.equal(typeof result, 'string', `active=${active} يجب أن يُرفض`);
    assert.match(result, /غير متاح/);
  }
  assert.equal(Utils.checkLocalSaleStock(lines, [{ id: 'p1', name: 'قهوة', active: true, qty: 10 }]), null);
  // قديم بلا حقل active أصلًا: يُباع كما كان (لا حظر رجعي).
  assert.equal(Utils.checkLocalSaleStock(lines, [{ id: 'p1', name: 'قهوة', qty: 10 }]), null);
});

/* ——— B5: الاسترجاع المحلي لصنف بحجم ——— */
test('B5: returnGroupsOf يرجع الكمية الكاملة لصنف بحجم (وصفة وبلا وصفة)', () => {
  const ctx = runAppFunction('returnGroupsOf', {
    findProduct: () => ({ name: 'حليب' }),
    saleItemName: item => item.name || ''
  });
  // وصفة: كمية 2 × معامل 2 × 0.5 حليب = 2 لا 1.
  const recipeGroups = vm.runInContext(
    `returnGroupsOf([{ productId: 'drink', name: 'لاتيه', qty: 2, factor: 2, recipe: [{ productId: 'milk', qty: 0.5 }] }])`,
    ctx);
  assert.equal(recipeGroups.get('milk').qty, 2);
  // بلا وصفة: خصم البيع 2 × معامل 2 = 4، فالاسترجاع 4 لا 2.
  const plainGroups = vm.runInContext(
    `returnGroupsOf([{ productId: 'p', name: 'قهوة كبيرة', qty: 2, factor: 2 }])`,
    ctx);
  assert.equal(plainGroups.get('p').qty, 4);
  // عربي بلا معامل كما كان: «٢» = 2.
  const arabicGroups = vm.runInContext(
    `returnGroupsOf([{ productId: 'p', name: 'قهوة', qty: '٢' }])`,
    ctx);
  assert.equal(arabicGroups.get('p').qty, 2);
});

/* ——— C1: Excel النسخة بأرقام عربية وتواريخ ——— */
test('C1: backupXlsxSheets يقرأ إجماليًا عربيًا وتاريخ ISO بقيمتيهما', () => {
  const sheets = Utils.backupXlsxSheets({
    sales: [{ id: 's1', invoiceNo: 101, date: '2026-12-29T15:00:00.000Z', total: '٥٠٠', paymentMethod: 'نقدي', cashierName: 'أحمد', items: [{ name: 'قهوة' }] }],
    moves: [{ createdAt: '2026-12-29T15:00:00.000Z', productName: 'قهوة', type: 'out', qty: 1 }],
    ledgerMoves: [{ createdAt: '2026-12-29T15:00:00.000Z', kind: 'receipt', partyName: 'الخزينة', amount: '٢٠٠', note: '' }]
  }, {});
  const salesSheet = sheets.find(sheet => sheet.name === 'المبيعات');
  assert.ok(salesSheet, 'ورقة المبيعات موجودة');
  const row = salesSheet.rows[2];
  assert.equal(row[2].v, 500, 'الإجمالي العربي ٥٠٠ = 500 لا 0');
  assert.equal(typeof row[0].v, 'number', 'التاريخ رقم مللي ثانية لا نص فارغ');
  assert.ok(row[0].v > 0, 'التاريخ مقروء');
  const ledgerSheet = sheets.find(sheet => sheet.name && sheet.name.includes('الدفتر'));
  assert.ok(ledgerSheet, 'ورقة الدفتر موجودة');
  const ledgerRow = ledgerSheet.rows[2];
  assert.equal(ledgerRow[3].v, 200, 'مبلغ الدفتر العربي ٢٠٠ = 200');
  assert.equal(typeof ledgerRow[0].v, 'number', 'تاريخ الدفتر Timestamp/ISO مقروء');
});

/* ——— C4: تفاصيل الفاتورة بأسعار عربية ——— */
test('C4: saleItemPrice يقرأ سعرًا عربيًا، ونافذة التفاصيل تعرضه لا 0.00', () => {
  const ctx = runAppFunction('saleItemPrice');
  assert.equal(vm.runInContext(`saleItemPrice({ price: '٥٠٠' })`, ctx), 500);
  assert.equal(vm.runInContext(`saleItemPrice({ unitPrice: '١٢٫٥' })`, ctx), 12.5);
  assert.equal(vm.runInContext(`saleItemPrice({ price: 40 })`, ctx), 40);

  let modalHtml = '';
  const sale = { id: 's1', invoiceNo: 101, date: Date.now(), cashierName: 'أحمد',
    items: [{ name: 'قهوة', price: '٥٠٠', qty: '٢' }], subtotal: '١٠٠٠', total: 1000, received: 1000, change: 0 };
  const detailCtx = runAppFunction('openSaleDetail', {
    state: { sales: [sale], shifts: [] },
    openModal: html => { modalHtml = html; },
    document: { getElementById: () => ({ addEventListener() {}, disabled: false }) },
    esc: str => Utils.escapeHtml(str),
    fmtDateShort: ts => Utils.formatDateShort(ts),
    money: n => Utils.formatMoney(n, 'ج.م'),
    saleItemPrice: i => Utils.parseArabicNumber(i && (i.price ?? i.unitPrice)) ?? 0,
    saleItemLabel: i => Utils.saleItemLabel(i),
    receiptTotalsLines: () => '',
    receiptCustomerLines: () => ''
  });
  vm.runInContext(`openSaleDetail('s1')`, detailCtx);
  assert.ok(!modalHtml.includes('NaN'), 'لا NaN في التفاصيل');
  assert.match(modalHtml, /1000\.00/, 'سطر ٥٠٠ × ٢ وفرعي ١٠٠٠ يظهران 1000.00');
});

/* ——— C5: بصمة التقرير لا تتصادم على قيم عربية ——— */
test('C5: periodReportFingerprint واحدة للعربي واللاتيني، وتتغير عند تغير القيمة', () => {
  const arabic = { sales: [{ id: 's1', date: 1767000000000, total: '٥٠٠', items: [{ productId: 'p1', qty: '٢', price: '٥٠' }] }],
    expenses: [{ id: 'e1', date: 1767000000000, amount: '١٠٠', deleted: 'true' }],
    products: [{ id: 'p1', active: 'false' }] };
  const latin = { sales: [{ id: 's1', date: 1767000000000, total: 500, items: [{ productId: 'p1', qty: 2, price: 50 }] }],
    expenses: [{ id: 'e1', date: 1767000000000, amount: 100, deleted: true }],
    products: [{ id: 'p1', active: false }] };
  assert.equal(Utils.periodReportFingerprint(arabic), Utils.periodReportFingerprint(latin),
    'نفس البيانات عربي/لاتيني = نفس البصمة');
  const changed = JSON.parse(JSON.stringify(latin));
  changed.sales[0].total = 501;
  assert.notEqual(Utils.periodReportFingerprint(latin), Utils.periodReportFingerprint(changed),
    'تغير القيمة يغير البصمة');
});

/* ——— C6: تكلفة اللقطة العربية معروفة لا تقديرية ——— */
test('C6: لقطة تكلفة عربية ١٢ معروفة؛ وبصمة/تقرير لا يصفّرانها', () => {
  const map = Utils.buildSaleCostSnapshots([{ saleId: 's1', lines: [{ productId: 'p1', unitCost: '١٢' }] }]);
  assert.equal(map.get('s1')[0].unitCost, 12);
  const garbage = Utils.buildSaleCostSnapshots([{ saleId: 's2', lines: [{ productId: 'p1', unitCost: 'غير رقم' }] }]);
  assert.equal(garbage.get('s2').length, 0, 'بلا تكلفة رقمية يُسقط السطر فيُعلَّم تقديريًا');
  const report = Utils.storePeriodReport({
    startMs: 1767000000000, endMs: 1767086400000,
    sales: [{ id: 's1', date: 1767003600000, items: [{ productId: 'p1', qty: 1, price: 50 }], total: 50 }],
    saleCosts: [{ saleId: 's1', lines: [{ productId: 'p1', unitCost: '١٢' }] }],
    productCosts: [], products: [{ id: 'p1' }], expenses: [], shifts: []
  });
  assert.equal(report.totals.unknownCostItems, 0, 'تكلفة اللقطة العربية ١٢ معروفة');
  const noSnap = Utils.storePeriodReport({
    startMs: 1767000000000, endMs: 1767086400000,
    sales: [{ id: 's1', date: 1767003600000, items: [{ productId: 'p1', qty: 1, price: 50 }], total: 50 }],
    saleCosts: [], productCosts: [], products: [{ id: 'p1' }], expenses: [], shifts: []
  });
  assert.equal(noSnap.totals.unknownCostItems, 1, 'بلا لقطة ولا تكلفة يُعلَّم تقديريًا');
});

/* ——— C7: تسوية الجرد بتكلفة عربية ——— */
test('C7: prepareStockCountSettlement يقرأ unitCost عربي ١٢ لا 0', () => {
  const result = Utils.prepareStockCountSettlement(
    { lines: [{ productId: 'p1', name: 'قهوة', countedQty: 10, unitCost: '١٢' }] },
    [{ id: 'p1', name: 'قهوة', qty: 8 }]);
  assert.equal(result.lines[0].unitCost, 12);
  assert.equal(result.lines[0].diffValue, 24, 'فرق 2 × 12 = 24');
});

/* ——— B3: أجزاء دفع فاسدة تُعلَن قبل الإغلاق ——— */
test('B3: shiftCashSummary يعلن فاتورة بأجزاء دفع فاسدة في invalidAmounts', () => {
  const shift = { id: 'sh1', openingCash: 0 };
  const corruptSale = { id: 's1', shiftId: 'sh1', invoiceNo: 101, total: 100,
    paymentParts: [{ method: 'نقدي', amount: 'abc' }] };
  const summary = Utils.shiftCashSummary(shift, [corruptSale], [], Date.now(), [], [], false);
  assert.ok(Array.isArray(summary.invalidAmounts), 'invalidAmounts موجودة');
  const flagged = summary.invalidAmounts.find(entry => entry.field === 'paymentParts');
  assert.ok(flagged, 'الفاتورة الفاسدة معلنة');
  assert.equal(flagged.invoiceNo, 101);
  assert.equal(summary.expectedCash, 0, 'نقد الفاتورة الفاسدة 0 كما يحسبه الإغلاق');
  const cleanSale = { id: 's2', shiftId: 'sh1', invoiceNo: 102, total: 50, paymentMethod: 'نقدي' };
  const clean = Utils.shiftCashSummary(shift, [cleanSale], [], Date.now(), [], [], false);
  assert.equal(clean.invalidAmounts.length, 0, 'الفاتورة السليمة بلا إعلان');
  assert.equal(clean.expectedCash, 50);
});

/* ——— B7 + ب-1: Firestore وهمي يحترم limit وrunTransaction ——— */
function makeFakeFirestore(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v === undefined || v === null || typeof v !== 'object' ? v : JSON.parse(JSON.stringify(v)));
  function refFor(pathName) {
    const ref = { id: pathName.split('/').at(-1), path: pathName,
      collection(name) { return collectionFor(`${pathName}/${name}`); },
      async get() { const data = docs.get(pathName); return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) }; },
      async set(data, options) { const prev = options?.merge ? (docs.get(pathName) || {}) : {}; docs.set(pathName, { ...clone(prev), ...clone(data) }); },
      async update(data) { const prev = docs.get(pathName) || {}; docs.set(pathName, { ...clone(prev), ...clone(data) }); },
      async delete() { docs.delete(pathName); } };
    return ref;
  }
  function collectionFor(pathName) {
    const filters = [];
    let limitCount = null;
    const query = {
      where(field, op, value) { filters.push([field, op, value]); return query; },
      orderBy() { return query; },
      limit(n) { limitCount = n; return query; },
      doc(id) { return refFor(`${pathName}/${id || `auto-${docs.size + 1}`}`); },
      async get() {
        const prefix = `${pathName}/`;
        let found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: refFor(key).id, ref: refFor(key), exists: true, data: () => clone(data) }));
        for (const [field, op, value] of filters) {
          if (op === '==') found = found.filter(doc => String(doc.data()[field] ?? '') === String(value ?? ''));
        }
        if (limitCount !== null) found = found.slice(0, limitCount);
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return query;
  }
  const db = {
    collection(name) { return collectionFor(name); },
    batch() { return { set() {}, update() {}, delete() {}, async commit() {} }; },
    async runTransaction(updateFn) {
      const tx = { get: async ref => ref.get(), update: async (ref, data) => ref.update(data), set: async (ref, data, o) => ref.set(data, o) };
      return updateFn(tx);
    }
  };
  const firestoreFn = () => db;
  // ج-1: قيد تدقيق الاستيلاء داخل المعاملة يستدعي serverTimestamp.
  firestoreFn.FieldValue = { serverTimestamp: () => ({ __serverTimestamp: true }) };
  const firebase = { firestore: firestoreFn, auth: () => ({ currentUser: { uid: 'admin1' } }) };
  return { docs, firebase };
}
function loadRepository(fake) {
  const context = { console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(repoSrc, context);
  return context.MatgarCollections;
}

test('B7: المدير يسترجع معلّقة محجوزة لزميل، والكاشير الآخر يُرفض', async () => {
  const now = Date.now();
  const fake = makeFakeFirestore({
    'stores/main/parkedOrders/order1': { id: 'order1', resumedById: 'cashier2', resumedAtMs: now, resumedByName: 'زميل' }
  });
  const repo = loadRepository(fake);
  const claimed = await repo.claimParkedOrder('order1', 'admin1', 'المدير', true);
  assert.equal(claimed.resumedById, 'admin1', 'المدير استرجعها');
  assert.equal(fake.docs.get('stores/main/parkedOrders/order1').resumedById, 'admin1');
  const fake2 = makeFakeFirestore({
    'stores/main/parkedOrders/order1': { id: 'order1', resumedById: 'cashier2', resumedAtMs: now, resumedByName: 'زميل' }
  });
  const repo2 = loadRepository(fake2);
  await assert.rejects(
    () => repo2.claimParkedOrder('order1', 'cashier3', 'كاشير آخر', false),
    error => error.code === 'parked-claimed');
});

test('ب-1: readCollection/readFiltered يحترمان limit، وبلا حد يقرآن الكل (النسخ)', async () => {
  const fake = makeFakeFirestore({
    'stores/main/products/p1': { name: 'أ' }, 'stores/main/products/p2': { name: 'ب' },
    'stores/main/products/p3': { name: 'ج' }, 'stores/main/products/p4': { name: 'د' },
    'stores/main/products/p5': { name: 'هـ' },
    'stores/main/sales/s1': { cashierId: 'c1' }, 'stores/main/sales/s2': { cashierId: 'c1' },
    'stores/main/sales/s3': { cashierId: 'c1' }, 'stores/main/sales/s4': { cashierId: 'c2' }
  });
  const repo = loadRepository(fake);
  assert.equal((await repo.readCollection('products', 2)).length, 2, 'سقف 2');
  assert.equal((await repo.readCollection('products')).length, 5, 'بلا حد: الكل للنسخ');
  // readFiltered داخلية غير مصدَّرة — تُستخرج الدالة الحقيقية
  // وتُشغَّل على نفس الـFirestore الوهمي عبر collection العامة.
  const extractRepoFunction = name => {
    const start = repoSrc.search(new RegExp(`(?:async )?function ${name}\\(`));
    if (start < 0) throw new Error(`function ${name} not found in collections-repository.js`);
    let i = repoSrc.indexOf('{', start);
    let depth = 0;
    for (; i < repoSrc.length; i += 1) {
      if (repoSrc[i] === '{') depth += 1;
      else if (repoSrc[i] === '}') { depth -= 1; if (!depth) return repoSrc.slice(start, i + 1); }
    }
    throw new Error(`unbalanced braces in ${name}`);
  };
  const filterCtx = { window: {}, console,
    collection: name => fake.firebase.firestore().collection(`stores/main/${name}`) };
  filterCtx.window = filterCtx;
  vm.createContext(filterCtx);
  vm.runInContext(extractRepoFunction('docsFromSnapshot'), filterCtx);
  vm.runInContext(extractRepoFunction('readFiltered'), filterCtx);
  assert.equal((await vm.runInContext(`readFiltered('sales', 'cashierId', '==', 'c1', 2)`, filterCtx)).length, 2, 'فلتر + سقف 2');
  assert.equal((await vm.runInContext(`readFiltered('sales', 'cashierId', '==', 'c1')`, filterCtx)).length, 3, 'فلتر بلا حد: الكل');
});

/* ——— B8: خطأ نافذة 90 يومًا دائم لا يُعاد ——— */
test('B8: خطأ نافذة اللقطة 90 يومًا في قائمة الدائم', () => {
  assert.equal(Utils.isPermanentSyncError('تاريخ لقطة البيع دون اتصال خارج النافذة المقبولة'), true);
  assert.ok(repoSrc.includes("throw new Error('تاريخ لقطة البيع دون اتصال خارج النافذة المقبولة')"),
    'الرسالة المرمية نفسها في القائمة');
});

/* ——— د-3: سقف مكدس التنقل ——— */
test('د-3: createViewHistory يسقف المكدس عند 50 ويبقي الجذر وآخر التنقلات', () => {
  const history = Utils.createViewHistory('cashier');
  for (let i = 0; i < 60; i += 1) history.push(`view-${i}`);
  assert.equal(history.depth(), 50);
  assert.equal(history.current(), 'view-59');
  assert.equal(history.back(), 'view-58');
  assert.equal(history.depth(), 49);
});

/* ——— كشف التدقيق ح-1/ح-2/م-1 ——— */
const auditProducts = [
  { id: 'p1', name: 'قهوة', sellPrice: 100 },
  { id: 'p2', name: 'شاي كبير', sellPrice: 50, sizes: [{ name: 'كبير', price: 120 }] }
];
const auditRange = { startMs: 1767000000000, endMs: 1767086400000 };
test('ح-1: buildSalesAudit يعلم سعرًا دون المنيو، ويتجاهل المساوي/الأعلى والقديم بلا صنف', () => {
  const audit = Utils.buildSalesAudit({ ...auditRange, products: auditProducts,
    sales: [
      { id: 's1', invoiceNo: 101, date: 1767003600000, items: [{ productId: 'p1', price: 50, qty: 1 }] },
      { id: 's2', invoiceNo: 102, date: 1767003600000, items: [{ productId: 'p1', price: 100, qty: 1 }] },
      { id: 's3', invoiceNo: 103, date: 1767003600000, items: [{ productId: 'p1', price: '٥٠', qty: 1 }] },
      { id: 's4', invoiceNo: 104, date: 1767003600000, items: [{ productId: 'gone', price: 1, qty: 1 }] },
      { id: 's5', invoiceNo: 105, date: 1767003600000, items: [{ productId: 'p2', size: 'كبير', price: 100, qty: 1 }] },
      { id: 's6', invoiceNo: 106, date: 1767003600000, items: [{ productId: 'p2', size: 'كبير', price: 120, qty: 1 }] },
      { id: 's7', invoiceNo: 107, date: 1766900000000, items: [{ productId: 'p1', price: 1, qty: 1 }] },
      { id: 's8', invoiceNo: 108, date: 1767003600000, deleted: true, items: [{ productId: 'p1', price: 1, qty: 1 }] },
      { id: 's9', invoiceNo: 109, date: 1767003600000, returned: true, items: [{ productId: 'p1', price: 1, qty: 1 }] }
    ] });
  assert.equal(audit.priceDeviations.length, 3, 'فقط 101 (50) و103 (٥٠) و105 (حجم كبير 100 < 120)');
  assert.deepEqual(JSON.parse(JSON.stringify(audit.priceDeviations.map(f => f.invoiceNo).sort())), [101, 103, 105]);
  assert.equal(audit.priceDeviations.find(f => f.invoiceNo === 103).linePrice, 50, 'العربي بقيمته');
  assert.equal(audit.priceDeviations.find(f => f.invoiceNo === 105).menuPrice, 120, 'سعر الحجم من المنيو');
  assert.equal(audit.skippedNoMenu, 1, 'سطر بلا صنف يُحصى لا يُحكم عليه');
  assert.equal(audit.checkedSales, 6, 'خارج الفترة والمحذوف والمرتجع مستبعدة');
});
test('ح-2: buildSalesAudit يعلم سلة فوق 12 صنفًا بمجموع مخالف للفرعي', () => {
  const items13 = Array.from({ length: 13 }, (_, i) => ({ productId: 'p1', price: 10, qty: 1, name: `صنف ${i}` }));
  const audit = Utils.buildSalesAudit({ ...auditRange, products: auditProducts,
    sales: [
      { id: 's1', invoiceNo: 201, date: 1767003600000, subtotal: 100, items: items13 },
      { id: 's2', invoiceNo: 202, date: 1767003600000, subtotal: 130, items: items13 },
      { id: 's3', invoiceNo: 203, date: 1767003600000, subtotal: 120, items: items13.slice(0, 12) }
    ] });
  assert.equal(audit.overTwelve.length, 1, 'فقط 201 (مجموع 130 مقابل فرعي 100)');
  assert.equal(audit.overTwelve[0].invoiceNo, 201);
  assert.equal(audit.overTwelve[0].itemsSum, 130);
});
test('م-1: buildSalesAudit يقارن حركات مخزون البيع بأسطر فواتيرها', () => {
  const sale = { id: 's1', invoiceNo: 301, date: 1767003600000, items: [{ productId: 'p1', qty: 2 }] };
  const matched = Utils.buildSalesAudit({ ...auditRange, products: auditProducts, sales: [sale],
    movesLoaded: true, moves: [{ saleId: 's1', productId: 'p1', qty: 2, source: 'sale' }] });
  assert.equal(matched.stockMismatches.length, 0, 'حركة مطابقة = لا فرق');
  assert.equal(matched.movesChecked, true);
  const short = Utils.buildSalesAudit({ ...auditRange, products: auditProducts, sales: [sale],
    movesLoaded: true, moves: [{ saleId: 's1', productId: 'p1', qty: 1, source: 'sale' }] });
  assert.equal(short.stockMismatches.length, 1, 'خصم 1 مقابل متوقع 2');
  assert.equal(short.stockMismatches[0].expected, 2);
  assert.equal(short.stockMismatches[0].moved, 1);
  const unloaded = Utils.buildSalesAudit({ ...auditRange, products: auditProducts, sales: [sale],
    movesLoaded: false, moves: [] });
  assert.equal(unloaded.movesChecked, false, 'بلا حركات محمّلة: يُعلَن لا يُحكم');
  assert.equal(unloaded.stockMismatches.length, 0);
});

/* ——— L3: زر تحديث النسخة يفعّل المنتظر ولا يكذب ——— */
test('L3: refreshAppVersion يرسل SKIP_WAITING للمنتظر وينتظر التفعيل قبل إعادة التحميل', async () => {
  assert.ok(!appSrc.includes("toast('نسختك أحدث نسخة"), 'الرسالة الكاذبة أُزيلت من الكود');
  assert.ok(appSrc.includes('لم يظهر تحديث جديد خلال الفحص'), 'رسالة صادقة عند عدم حسم الفحص');
  let posted = null;
  let reloaded = false;
  let changeHandler = null;
  const waiting = { postMessage(msg) { posted = msg; setTimeout(() => { if (changeHandler) changeHandler(); }, 0); } };
  const registration = {
    waiting, installing: null,
    update: async () => {},
    addEventListener: () => {}
  };
  const ctx = runAppFunction('refreshAppVersion', {
    navigator: { serviceWorker: {
      getRegistration: async () => registration,
      addEventListener: (type, fn) => { if (type === 'controllerchange') changeHandler = fn; },
      removeEventListener: () => {}
    } },
    toast: () => {},
    window: { location: { reload() { reloaded = true; } } }
  });
  // window.location.reload داخل الدالة: location عامة لا window.location.
  ctx.location = { reload() { reloaded = true; } };
  await vm.runInContext('refreshAppVersion()', ctx);
  assert.equal(posted && posted.type, 'SKIP_WAITING', 'أُرسلت SKIP_WAITING للمنتظر');
  assert.equal(reloaded, true, 'أُعيد التحميل بعد التفعيل لا قبله');
});

/* ——— إغلاق الوردية #15: إعادة عابرة + تشخيص صريح ——— */
test('وردية #15: refreshShiftSales يعيد المحاولة مرة عند عطل عابر وينجح', async () => {
  let calls = 0;
  const health = [];
  const ctx = runAppFunction('refreshShiftSales', {
    COLLECTIONS_BACKEND_ENABLED: true,
    navigator: { onLine: true },
    state: { sales: [] },
    recordHealthError: (...args) => { health.push(args); },
    MatgarCollections: {
      readShiftSales: async () => {
        calls += 1;
        if (calls === 1) throw Object.assign(new Error('unavailable'), { code: 'unavailable' });
        return [{ id: 's1', shiftId: 'sh15', total: 785 }];
      }
    }
  });
  const result = await vm.runInContext(`refreshShiftSales({ id: 'sh15' })`, ctx);
  assert.equal(result.ok, true);
  assert.equal(calls, 2, 'محاولتان: فشل عابر ثم نجاح');
  assert.equal(ctx.state.sales.length, 1, 'مبيعات الوردية جُدّدت');
  assert.equal(health.length, 0, 'العطل العابر الذي نجحت إعادته لا يُسجَّل فشلًا');
});
test('وردية #15: رفض الصلاحية بلا إعادة، وانقطاع الاتصال بلا قراءة', async () => {
  let calls = 0;
  const deniedHealth = [];
  const deniedCtx = runAppFunction('refreshShiftSales', {
    COLLECTIONS_BACKEND_ENABLED: true,
    navigator: { onLine: true },
    state: { sales: [] },
    recordHealthError: (...args) => { deniedHealth.push(args); },
    MatgarCollections: { readShiftSales: async () => { calls += 1; throw Object.assign(new Error('denied'), { code: 'permission-denied' }); } }
  });
  const denied = await vm.runInContext(`refreshShiftSales({ id: 'sh15' })`, deniedCtx);
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'permission-denied');
  assert.equal(denied.code, 'permission-denied');
  assert.equal(calls, 1, 'رفض دائم: بلا إعادة بلا معنى');
  assert.equal(deniedHealth.length, 1, 'رفض الصلاحية يُسجَّل في سجل الصحة بالكود');
  assert.equal(deniedHealth[0][1].code, 'permission-denied');
  let readCalled = false;
  const offlineHealth = [];
  const offlineCtx = runAppFunction('refreshShiftSales', {
    COLLECTIONS_BACKEND_ENABLED: true,
    navigator: { onLine: false },
    state: { sales: [] },
    recordHealthError: (...args) => { offlineHealth.push(args); },
    MatgarCollections: { readShiftSales: async () => { readCalled = true; return []; } }
  });
  const offline = await vm.runInContext(`refreshShiftSales({ id: 'sh15' })`, offlineCtx);
  assert.equal(offline.ok, false);
  assert.equal(offline.reason, 'offline');
  assert.equal(readCalled, false, 'بلا اتصال: لا قراءة أصلًا');
  assert.equal(offlineHealth.length, 1, 'انقطاع الاتصال يُسجَّل أيضًا');
});
