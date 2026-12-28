/* اختبارات تقسيم الدفع وملخص واتساب اليومي:
   مجموع الأجزاء صارم، الباقي من النقدي فقط، الوردية تأخذ النقدي
   الفعلي، التقارير تنسب كل جزء لطريقته، الفاتورة القديمة الأحادية
   تعمل كما كانت، ومعاملة البيع/الاسترجاع محاكاة بمستودع وهمي. */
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
const { MatgarUtils, MatgarSales } = context.window;

/* ---------- حاسبة البيع ---------- */

test('تقسيم 100 = 60 نقدي + 40 بطاقة: باقٍ صحيح من النقدي فقط', () => {
  const lines = [{ price: 100, qty: 1 }];
  const exact = MatgarSales.calculateSale({
    lines, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }],
    cashReceived: 60
  });
  assert.equal(exact.total, 100);
  assert.equal(exact.paymentMethod, 'تقسيم');
  assert.equal(exact.partsRemaining, 0);
  assert.equal(exact.change, 0);
  assert.equal(exact.received, 100);
  assert.equal(MatgarSales.validatePayment(exact), true);

  // العميل سلّم 100 نقدًا: الباقي 40 (من النقدي فقط، لا من البطاقة).
  const overpaid = MatgarSales.calculateSale({
    lines, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }],
    cashReceived: 100
  });
  assert.equal(overpaid.change, 40);
  assert.equal(overpaid.received, 140);
  assert.equal(MatgarSales.validatePayment(overpaid), true);
});

test('مجموع أجزاء ناقص أو زائد مرفوض، ولو بقرش', () => {
  const lines = [{ price: 100, qty: 1 }];
  const short = MatgarSales.calculateSale({
    lines, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 30 }],
    cashReceived: 60
  });
  assert.equal(short.partsRemaining, 10);
  assert.throws(() => MatgarSales.validatePayment(short), /payment-parts-mismatch/);
  const over = MatgarSales.calculateSale({
    lines, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40.01 }],
    cashReceived: 60
  });
  assert.throws(() => MatgarSales.validatePayment(over), /payment-parts-mismatch/);
  assert.throws(() => MatgarSales.validatePayment({
    total: 100, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 100 }], cashReceived: 100
  }), /invalid-payment-parts/);
});

test('نقدي مسلَّم أقل من جزء النقدي، ورصيد محفظة أقل من جزئها: مرفوضان', () => {
  assert.throws(() => MatgarSales.validatePayment({
    total: 100, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }],
    cashReceived: 50
  }), /insufficient-payment/);
  assert.throws(() => MatgarSales.validatePayment({
    total: 100, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'بطاقة', amount: 70 }, { method: 'محفظة', amount: 30 }],
    cashReceived: 0, walletBalance: 20
  }), /insufficient-wallet-balance/);
  // دفعة ب (3): رصيد كافٍ بلا تأكيد يُرفض — البيع الصحيح
  // هنا بيع موثَّق الرصيد (تأكيد الكاشير)، لا رقم مكتوب فقط.
  assert.equal(MatgarSales.validatePayment({
    total: 100, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'بطاقة', amount: 70 }, { method: 'محفظة', amount: 30 }],
    cashReceived: 0, walletBalance: 30, walletBalanceVerified: true
  }), true);
});

/* ---------- الوردية والتقارير والتوافق الرجعي ---------- */

const splitSale = {
  id: 'split1', invoiceNo: 1001, date: new Date(2026, 11, 17, 12).getTime(),
  total: 100, paymentMethod: 'تقسيم', shiftId: 'sh1', returned: false,
  paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }],
  cashReceived: 100, received: 140, change: 40,
  items: [{ productId: 'a', name: 'قهوة', qty: 1, price: 100, buyPrice: 40 }]
};
const legacySale = {
  id: 'old1', invoiceNo: 900, date: new Date(2026, 11, 17, 13).getTime(),
  total: 50, paymentMethod: 'نقدي', shiftId: 'sh1', returned: false,
  received: 50, change: 0,
  items: [{ productId: 'a', name: 'قهوة', qty: 1, price: 50, buyPrice: 20 }]
};

test('الوردية تحسب النقدي الفعلي فقط من المقسّمة، والقديمة كاملة', () => {
  const shift = { id: 'sh1', openingCash: 200, openedAt: new Date(2026, 11, 17, 8).getTime() };
  const summary = MatgarUtils.shiftCashSummary(shift, [splitSale, legacySale], [], Date.now());
  assert.equal(summary.cashSales, 110); // 60 من المقسّمة + 50 قديمة، لا 150
  assert.equal(summary.expectedCash, 310);
});

test('تقرير طرق الدفع ينسب كل جزء لطريقته', () => {
  const report = MatgarUtils.storePeriodReport({
    sales: [splitSale, legacySale], expenses: [], shifts: [], products: [],
    startMs: new Date(2026, 11, 17).getTime(),
    endMs: new Date(2026, 11, 18).getTime()
  });
  assert.deepEqual(plain(report.payments.map(p => [p.method, p.count, p.total])),
    [['نقدي', 2, 110], ['بطاقة', 1, 40]]);
  assert.equal(report.payments.reduce((sum, p) => sum + p.total, 0), report.totals.revenue);
});

test('فاتورة قديمة أحادية سليمة في كل القراءات، وأجزاء فاسدة تُعلَّم ولا تُنسب', () => {
  assert.deepEqual(plain(MatgarUtils.paymentPartsOf(legacySale)),
    [{ method: 'نقدي', amount: 50 }]);
  assert.equal(MatgarUtils.paymentLabel(legacySale), 'نقدي');
  assert.equal(MatgarUtils.paymentCashAmount(legacySale), 50);
  assert.match(MatgarUtils.paymentLabel(splitSale), /تقسيم: نقدي 60\.00 \+ بطاقة 40\.00/);
  // م-10: الفاسدة تُعلَّم ولا تُعاد نسبتها نقديًا.
  const corrupt = { ...splitSale, paymentParts: [{ method: 'نقدي', amount: 10 }] };
  assert.deepEqual(plain(MatgarUtils.paymentPartsOf(corrupt)), []);
  assert.equal(MatgarUtils.paymentPartsCorrupt(corrupt), true);
  assert.equal(MatgarUtils.paymentCashAmount(corrupt), 0);
});

/* ---------- معاملة البيع والاسترجاع (محاكاة) ---------- */

function makeFakeFirestore(seed) {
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
    docs.set(ref.path, { ...clone(previous), ...clone(data) });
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
    const query = {
      where() { return query; }, orderBy() { return query; },
      limit() { return query; }, limitToLast() { return query; },
      async get() { return { docs: [], size: 0, empty: true }; },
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
    auth: () => ({ currentUser: { uid: 'cashier1' } })
  };
  return {
    firebase,
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); }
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

function seedStore() {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/products/p1': { name: 'قهوة', qty: 10, buyPrice: 40, sellPrice: 100, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 }
  };
}

test('معاملة بيع مقسّمة: فاتورة ووردية بالأجزاء، ومجموع ناقص يُرفض بلا كتابة', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  const base = {
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items: [{ productId: 'p1', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
    subtotal: 100, discount: 0, tax: 0, total: 100,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' }
  };
  await repo.createSaleRequest({
    ...base, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }],
    cashReceived: 100, received: 140, walletBalance: 0
  }, 'op-split');
  const result = await repo.processSaleRequest('op-split');
  const sale = fake.get('sales', result.saleId);
  assert.equal(sale.paymentMethod, 'تقسيم');
  assert.deepEqual(plain(sale.paymentParts),
    [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 40 }]);
  assert.equal(sale.cashReceived, 100);
  assert.equal(sale.change, 40);
  assert.equal(sale.received, 140);
  const shift = fake.get('shifts', 'shift1');
  assert.equal(shift.cashSales, 60);
  assert.equal(shift.cardSales, 40);
  assert.equal(shift.totalSales, 100);

  // مجموع ناقص: لا فاتورة ولا تغيير في الوردية.
  await repo.createSaleRequest({
    ...base, paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 60 }, { method: 'بطاقة', amount: 30 }],
    cashReceived: 60, received: 90, walletBalance: 0
  }, 'op-short');
  await assert.rejects(() => repo.processSaleRequest('op-short'), /مجموع أجزاء الدفع/);
  assert.equal(fake.get('sales', 'op-short'), undefined);
  assert.equal(fake.get('shifts', 'shift1').totalSales, 100);

  // استرجاع المقسّمة يخصم الأجزاء كما دخلت.
  await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: result.saleId,
    items: [{ productId: 'p1', qty: 1 }]
  }, 'ret-split');
  await repo.processReturnRequest('ret-split');
  const afterReturn = fake.get('shifts', 'shift1');
  assert.equal(afterReturn.cashSales, 0);
  assert.equal(afterReturn.cardSales, 0);
  assert.equal(afterReturn.totalSales, 0);
  assert.equal(fake.get('sales', result.saleId).returned, true);
});

test('طلب قديم بلا أجزاء (أوفلاين سابق) يمر بطريقته الواحدة', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  await repo.createSaleRequest({
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items: [{ productId: 'p1', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
    subtotal: 100, discount: 0, tax: 0, total: 100,
    paymentMethod: 'نقدي', received: 150,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' }
  }, 'op-legacy');
  const result = await repo.processSaleRequest('op-legacy');
  const sale = fake.get('sales', result.saleId);
  assert.equal(sale.paymentMethod, 'نقدي');
  assert.deepEqual(plain(sale.paymentParts), [{ method: 'نقدي', amount: 100 }]);
  assert.equal(sale.change, 50);
  assert.equal(fake.get('shifts', 'shift1').cashSales, 100);
});

/* ---------- ملخص واتساب اليومي ---------- */

test('رسالة واتساب بأرقام معروفة وترميز URL صحيح', () => {
  const nowMs = Date.UTC(2026, 11, 17, 18); // 20:00 بتوقيت القاهرة
  const at = hour => Date.UTC(2026, 11, 17, hour - 2); // الساعة بتوقيت القاهرة
  const result = MatgarUtils.whatsappDailyLink({
    ownerWhatsapp: '01000000000',
    storeName: 'مطعم وكافيه العشري',
    currency: 'ج.م',
    nowMs,
    sales: [
      { date: at(10), total: 300, returned: false, items: [{ name: 'قهوة', qty: 3 }] },
      { date: at(12), total: 100, returned: false, items: [{ name: 'قهوة', qty: 1 }, { name: 'برجر', qty: 1 }] },
      { date: at(13), total: 999, returned: true, items: [{ name: 'برجر', qty: 9 }] },
      { date: at(10) - 86400000, total: 500, returned: false, items: [] }
    ],
    expenses: [
      { date: at(11), amount: 50, deleted: false },
      { date: at(11), amount: 999, deleted: true }
    ],
    products: [
      { name: 'لبن', qty: 0, minQty: 2, unit: 'لتر', deleted: false, active: true },
      { name: 'سكر', qty: 10, minQty: 2, deleted: false, active: true }
    ],
    shifts: [{ shiftNo: 7, status: 'open', openedAt: at(8), deleted: false }]
  });
  assert.equal(result.ok, true);
  assert.equal(result.digits, '201000000000');
  assert.equal(result.summary.salesTotal, 400);
  assert.equal(result.summary.invoiceCount, 2);
  assert.equal(result.summary.average, 200);
  assert.equal(result.summary.expensesTotal, 50);
  assert.equal(result.summary.net, 350);
  assert.match(result.message, /المبيعات: 400\.00 ج\.م/);
  assert.match(result.message, /عدد الفواتير: 2/);
  assert.match(result.message, /متوسط الفاتورة: 200\.00 ج\.م/);
  assert.match(result.message, /الصافي \(مبيعات - مصاريف\): 350\.00 ج\.م/);
  assert.match(result.message, /أفضل صنف: قهوة \(4\)/);
  assert.match(result.message, /تنبيهات مخزون منخفض \(1\): لبن \(نافد\)/);
  assert.match(result.message, /الوردية: مفتوحة \(#7\)/);
  assert.ok(result.href.startsWith('https://wa.me/201000000000?text='));
  assert.equal(decodeURIComponent(result.href.split('?text=')[1]), result.message);
  assert.ok(result.href.includes('%0A'));
});

test('رقم واتساب: تطبيع الصيغ ورفض غير الصالح ورسالة عربية عند غيابه', () => {
  assert.equal(MatgarUtils.normalizeWhatsappNumber('+20 100-000-0000'), '201000000000');
  assert.equal(MatgarUtils.normalizeWhatsappNumber('00201000000000'), '201000000000');
  assert.equal(MatgarUtils.normalizeWhatsappNumber('01000000000'), '201000000000');
  assert.equal(MatgarUtils.normalizeWhatsappNumber('123'), '');
  assert.equal(MatgarUtils.normalizeWhatsappNumber('abc'), '');
  assert.equal(MatgarUtils.normalizeWhatsappNumber(''), '');
  const missing = MatgarUtils.whatsappDailyLink({ ownerWhatsapp: '', sales: [] });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /الإعدادات/);
  const invalid = MatgarUtils.whatsappDailyLink({ ownerWhatsapp: '123', sales: [] });
  assert.equal(invalid.ok, false);
  assert.match(invalid.reason, /غير صالح/);
});

/* ---------- القواعد والواجهة (فحص مصدر) ---------- */

test('قواعد Firestore تتحقق من الأجزاء ومجاميع الوردية', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /function validPaymentParts\(data\)/);
  assert.match(rules, /parts\[0\]\.amount \+ parts\[1\]\.amount/);
  assert.match(rules, /math\.abs\(parts\[0\]\.amount - data\.total\) <= 0\.011/);
  assert.match(rules, /data\.paymentMethod == 'تقسيم'/);
  assert.match(rules, /function shiftTotalsMatchSale\(storeId, shiftId\)/);
  assert.match(rules, /'walletSales'/);
});

test('الواجهة: حقول التقسيم ورقم صاحب المحل وزر الواتساب بتوضيح الإرسال اليدوي', () => {
  const cashier = read('src/cashier.js');
  const app = read('src/app.js');
  const index = read('index.html');
  assert.match(cashier, /id="splitCashAmount"/);
  assert.match(cashier, /id="splitCardAmount"/);
  assert.match(cashier, /id="splitWalletAmount"/);
  assert.match(cashier, /paymentParts: payment\.paymentParts/);
  assert.match(app, /id="s_ownerWhatsapp"/);
  assert.match(app, /data-whatsapp-daily/);
  assert.match(app, /لا إرسال تلقائيًا صامتًا/);
  assert.match(index, /id="whatsappDailyBtn"/);
});
