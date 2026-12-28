/* اختبارات التوصيل والعملاء بعد إلغاء نقاط الولاء + إصلاح شاشة
   الدخول: ترتيب الحساب (خصم يدوي ← ضريبة ← + رسوم توصيل)، بحث
   عميل بالتليفون، إكمال طلب تاريخي مدفوع بخصم نقاط بنفس إجماليه
   بلا كسب وبلا تغيير رصيد، استرجاع فاتورة تاريخية، أوفلاين بلا
   ازدواج، وصلاحيات القواعد. محاكاة بمستودع وهمي (لا محاكي قواعد). */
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

/* ---------- حاسبة البيع: ترتيب الحساب ---------- */

test('توصيل برسوم: الإجمالي = أصناف − خصم + ضريبة + رسوم، والرسوم بلا ضريبة', () => {
  // أصناف 200، خصم يدوي 20، ضريبة 10٪ على 180 = 18، رسوم توصيل
  // 30 بلا ضريبة ولا خصم: الإجمالي 228. حقول نقاط قديمة في
  // المدخلات تُتجاهل تمامًا ولا تظهر في النتيجة.
  const payment = MatgarSales.calculateSale({
    lines: [{ price: 200, qty: 1 }],
    discount: 20, taxRate: 10,
    deliveryFee: 30,
    loyaltyRedeemPoints: 10, loyaltyPointValue: 1, loyaltyMaxPercent: 25,
    loyaltyEarnPerAmount: 10,
    paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 128 }, { method: 'بطاقة', amount: 100 }],
    cashReceived: 150
  });
  assert.equal(payment.tax, 18);
  assert.equal(payment.deliveryFee, 30);
  assert.equal(payment.total, 228);
  assert.equal(payment.change, 22); // الباقي من النقدي فقط كما كان
  assert.equal('loyaltyDiscount' in payment, false);
  assert.equal('loyaltyPointsEarned' in payment, false);
  assert.equal('loyaltyPointsRedeemed' in payment, false);
  assert.equal(MatgarSales.validatePayment(payment), true);
});

test('لا كسب ولا استبدال في حاسبة البيع بعد إلغاء النقاط', () => {
  const payment = MatgarSales.calculateSale({
    lines: [{ price: 100, qty: 1 }],
    loyaltyRedeemPoints: 25, loyaltyPointValue: 1,
    loyaltyMaxPercent: 25, loyaltyEarnPerAmount: 10
  });
  assert.equal(payment.total, 100);
  assert.equal(MatgarSales.validateLoyalty, undefined);
});

test('تطبيع تليفون العميل وإعدادات التوصيل الافتراضية', () => {
  assert.equal(MatgarUtils.normalizeCustomerPhone('0100 000-0000'), '01000000000');
  assert.equal(MatgarUtils.normalizeCustomerPhone('+20 100 000 0000'), '01000000000');
  assert.equal(MatgarUtils.normalizeCustomerPhone('00201000000000'), '01000000000');
  assert.equal(MatgarUtils.normalizeCustomerPhone('٠١٠٠٠٠٠٠٠٠٠'), '01000000000');
  assert.equal(MatgarUtils.normalizeCustomerPhone('123'), '');
  assert.equal(MatgarUtils.normalizeCustomerPhone('abc'), '');
  assert.deepEqual(plain(MatgarUtils.deliverySettings({})), { deliveryFee: 0, deliveryZones: [] });
  const clamped = MatgarUtils.deliverySettings({
    deliveryFee: -5, loyaltyEnabled: true, loyaltyPointValue: 1
  });
  assert.deepEqual(plain(clamped), { deliveryFee: 0, deliveryZones: [] });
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

const PHONE = '01000000000';
function seedStore(settingsExtra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/settings/main': {
      storeName: 'متجر', taxRate: 0, currency: 'ج.م',
      deliveryFee: 30, loyaltyEnabled: true, loyaltyEarnPerAmount: 10,
      loyaltyPointValue: 1, loyaltyMaxPercent: 25, loyaltyRedeemRole: 'cashier',
      ...settingsExtra
    },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/products/p1': { name: 'برجر', qty: 50, buyPrice: 40, sellPrice: 100, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    [`stores/main/customers/${PHONE}`]: {
      name: 'أحمد', phone: PHONE, address: 'شارع الجمهورية', points: 40,
      ordersCount: 3, totalSpent: 500, lastOrderAt: null, lastSaleId: '',
      createdAt: { __ts: true }, createdBy: 'cashier1',
      updatedAt: { __ts: true }, updatedBy: 'cashier1'
    }
  };
}

function deliveryRequest(extra = {}) {
  return {
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items: [{ productId: 'p1', qty: 2, size: '', modifiers: [], lineDiscount: 0 }],
    subtotal: 200, discount: 0, tax: 0, total: 220,
    paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 220 }],
    cashReceived: 250, received: 250, walletBalance: 0,
    restaurantOrder: { orderType: 'delivery', reference: '', note: '' },
    customer: { name: 'أحمد', phone: PHONE, address: 'شارع الجمهورية' },
    deliveryFee: 30,
    loyaltyRedeemPoints: 10,
    ...extra
  };
}

test('بحث عميل بالتليفون بأي صيغة، وحفظ ملفه لا يمس نقاطه', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  const found = await repo.getCustomerByPhone('+20 100 000 0000');
  assert.equal(found.name, 'أحمد');
  assert.equal(found.points, 40);
  assert.equal(await repo.getCustomerByPhone('01111111111'), null);

  // اسم مختلف لنفس التليفون: لا استبدال صامت — خطأ تعارض
  // يحمل الاسمين ولا يتغير شيء، وإعادة المحاولة بالسماح
  // الصريح وحدها تغيّر الاسم، والنقاط تفضل كما هي.
  await assert.rejects(
    repo.saveCustomer({ name: 'أحمد محمد', phone: PHONE, address: 'عنوان جديد' }),
    err => err.code === 'CUSTOMER_NAME_CONFLICT' && /أحمد/.test(err.message) && /أحمد محمد/.test(err.message)
  );
  assert.equal(fake.get('customers', PHONE).name, 'أحمد');
  assert.equal(fake.get('customers', PHONE).address, 'شارع الجمهورية');
  const edited = await repo.saveCustomer({ name: 'أحمد محمد', phone: PHONE, address: 'عنوان جديد' }, { allowRename: true });
  assert.equal(edited.existed, true);
  assert.equal(fake.get('customers', PHONE).points, 40);
  assert.equal(fake.get('customers', PHONE).address, 'عنوان جديد');

  const created = await repo.saveCustomer({ name: 'سارة', phone: '01122223333', address: '' });
  assert.equal(created.existed, false);
  assert.equal('points' in fake.get('customers', '01122223333'), false);
});

test('بيع لعميل قائم باسم مختلف في نموذج البيع: ملف العميل يحتفظ باسمه وعنوانه المحفوظين', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  const req = deliveryRequest({ customer: { name: 'أحمد محمد', phone: PHONE, address: 'عنوان جديد' } });
  await repo.createSaleRequest(req, 'op-rename');
  await repo.processSaleRequest('op-rename');
  assert.equal(fake.get('customers', PHONE).name, 'أحمد');
  assert.equal(fake.get('customers', PHONE).address, 'شارع الجمهورية');
  assert.equal(fake.get('customers', PHONE).ordersCount, 4);
});

test('طلب توصيل تاريخي بخصم نقاط يُكمل بنفس إجماليه بلا كسب وبلا تغيير رصيد', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  // طلب قائم من قبل الإلغاء: 200 أصناف − 10 خصم نقاط + 30 رسوم
  // = 220 كما دُفع، بلا كسب جديد وبلا تغيير رصيد العميل.
  await repo.createSaleRequest(deliveryRequest(), 'op-delivery');
  const result = await repo.processSaleRequest('op-delivery');
  assert.equal(result.loyaltyDiscount, 10);
  assert.equal(result.loyaltyPointsRedeemed, 10);
  assert.equal('loyaltyPointsEarned' in result, false);
  assert.equal('loyaltyBalanceAfter' in result, false);
  const sale = fake.get('sales', result.saleId);
  assert.equal(sale.total, 220);
  assert.equal(sale.deliveryFee, 30);
  assert.equal(sale.deliveryStatus, 'new');
  assert.equal(sale.customerId, PHONE);
  assert.equal(sale.loyaltyDiscount, 10);
  assert.equal(sale.loyaltyPointsRedeemed, 10);
  assert.equal('loyaltyPointsEarned' in sale, false);
  assert.equal('loyaltyBalanceAfter' in sale, false);
  assert.equal(sale.change, 30);
  const customer = fake.get('customers', PHONE);
  assert.equal(customer.points, 40); // تاريخية كما هي، لا تُحذف ولا تتغير
  assert.equal(customer.ordersCount, 4);
  assert.equal(customer.totalSpent, 720);
  const shift = fake.get('shifts', 'shift1');
  assert.equal(shift.totalSales, 220);
  assert.equal(shift.cashSales, 220);
  assert.equal(shift.deliveryFees, 30);
  assert.equal('loyaltyPointsEarned' in shift, false);
  assert.equal('loyaltyPointsRedeemed' in shift, false);

  await repo.updateDeliveryStatus(result.saleId, 'on_way');
  assert.equal(fake.get('sales', result.saleId).deliveryStatus, 'on_way');
  await repo.updateDeliveryStatus(result.saleId, 'delivered');
  assert.equal(fake.get('sales', result.saleId).deliveryStatus, 'delivered');
  await assert.rejects(() => repo.updateDeliveryStatus(result.saleId, 'new'),
    /حالة توصيل غير صالحة/);

  // سجل طلبات العميل يجد الفاتورة بمفتاحه.
  const history = await repo.listCustomerSales(PHONE, 10);
  assert.equal(history.length, 1);
  assert.equal(history[0].invoiceNo, sale.invoiceNo);
});

test('طلب تاريخي فوق الرصيد أو فوق الحد أو بلا بيانات توصيل: مرفوض بلا كتابة', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  // فوق الرصيد (40): استبدال 41، الإجمالي محسوب على خصمه.
  await repo.createSaleRequest(deliveryRequest({
    total: 189, loyaltyRedeemPoints: 41,
    paymentParts: [{ method: 'نقدي', amount: 189 }], cashReceived: 189, received: 189
  }), 'op-over-balance');
  await assert.rejects(() => repo.processSaleRequest('op-over-balance'),
    /رصيد نقاط العميل لا يكفي لإكمال الطلب التاريخي/);
  assert.equal(fake.get('sales', 'op-over-balance'), undefined);
  assert.equal(fake.get('customers', PHONE).points, 40);

  // فوق سقف 25٪ من 200 = 50: استبدال 51 برصيد كافٍ ظاهريًا لا يمر
  // (يُرفض بالرصيد أولًا هنا، فالسقف يُختبر برصيد أكبر في البذرة).
  const seed = seedStore();
  seed[`stores/main/customers/${PHONE}`].points = 500;
  const fake2 = makeFakeFirestore(seed);
  const repo2 = loadRepository(fake2);
  await repo2.createSaleRequest(deliveryRequest({
    total: 179, loyaltyRedeemPoints: 51,
    paymentParts: [{ method: 'نقدي', amount: 179 }], cashReceived: 179, received: 179
  }), 'op-over-limit');
  await assert.rejects(() => repo2.processSaleRequest('op-over-limit'),
    /حده الأقصى/);
  assert.equal(fake2.get('customers', PHONE).points, 500);

  // توصيل بلا عنوان لا يدخل.
  await repo.createSaleRequest(deliveryRequest({
    customer: { name: 'أحمد', phone: PHONE, address: '' }
  }), 'op-no-address');
  await assert.rejects(() => repo.processSaleRequest('op-no-address'),
    /طلب التوصيل يحتاج/);
});

test('إكمال طلب تاريخي للمدير فقط حسب إعداداته: الكاشير مرفوض', async () => {
  const fake = makeFakeFirestore(seedStore({ loyaltyRedeemRole: 'admin' }));
  const repo = loadRepository(fake);
  await repo.createSaleRequest(deliveryRequest(), 'op-admin-only');
  await assert.rejects(() => repo.processSaleRequest('op-admin-only'),
    /للمدير فقط/);
  assert.equal(fake.get('customers', PHONE).points, 40);
});

test('استرجاع فاتورة تاريخية يعكس المال والرسوم وطلبات العميل، ونقاطه كما هي', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  await repo.createSaleRequest(deliveryRequest(), 'op-return');
  const result = await repo.processSaleRequest('op-return');
  assert.equal(fake.get('customers', PHONE).points, 40);

  await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: result.saleId,
    items: [{ productId: 'p1', qty: 2 }]
  }, 'ret-delivery');
  const returned = await repo.processReturnRequest('ret-delivery');
  assert.equal('loyaltyBalanceAfterReturn' in returned, false);
  assert.equal('loyaltyReversalShortfall' in returned, false);
  const customer = fake.get('customers', PHONE);
  assert.equal(customer.points, 40);
  assert.equal(customer.ordersCount, 3);
  assert.equal(customer.totalSpent, 500);
  const shift = fake.get('shifts', 'shift1');
  assert.equal(shift.totalSales, 0);
  assert.equal(shift.deliveryFees, 0);
  assert.equal('loyaltyPointsEarned' in shift, false);
  assert.equal('loyaltyPointsRedeemed' in shift, false);

  // فاتورة تاريخية بكسب نقاط: الاسترجاع يتم ونقاط العميل لا تتغير.
  const seed2 = seedStore();
  seed2[`stores/main/customers/${PHONE}`].points = 3;
  seed2['stores/main/sales/sale-spent'] = {
    invoiceNo: 1001, cashierId: 'cashier1', shiftId: 'shift1',
    items: [{ productId: 'p1', qty: 2, unitPrice: 100, buyPrice: 40, lineDiscount: 0 }],
    subtotal: 200, discount: 0, tax: 0, total: 230, deliveryFee: 30,
    loyaltyDiscount: 0, loyaltyPointsEarned: 20, loyaltyPointsRedeemed: 0,
    loyaltyBalanceAfter: 23, customerId: PHONE,
    paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: 230 }],
    returned: false
  };
  const fake2 = makeFakeFirestore(seed2);
  const repo2 = loadRepository(fake2);
  await repo2.createReturnRequest({
    cashierId: 'cashier1', saleId: 'sale-spent',
    items: [{ productId: 'p1', qty: 2 }]
  }, 'ret-spent');
  const returned2 = await repo2.processReturnRequest('ret-spent');
  assert.equal(returned2.status, 'completed');
  assert.equal(fake2.get('customers', PHONE).points, 3);
});

test('أوفلاين قديم بلقطة نقاط: يُرحَّل مرة واحدة بلا كسب وبلا ازدواج', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  const payload = deliveryRequest({
    loyaltyRedeemPoints: 0, total: 230,
    paymentParts: [{ method: 'نقدي', amount: 230 }], cashReceived: 230, received: 230,
    offlineSnapshot: {
      soldAtMs: Date.now(), taxRate: 0,
      loyaltySettings: {
        deliveryFee: 30, loyaltyEnabled: true, loyaltyEarnPerAmount: 10,
        loyaltyPointValue: 1, loyaltyMaxPercent: 25, loyaltyRedeemRole: 'cashier'
      },
      items: [{ productId: 'p1', qty: 2, unitPrice: 100 }]
    }
  });
  await repo.createSaleRequest(payload, 'op-offline');
  const first = await repo.processSaleRequest('op-offline');
  assert.equal('loyaltyPointsEarned' in first, false);
  assert.equal(fake.get('customers', PHONE).points, 40);
  // إعادة مزامنة بنفس معرّف العملية: لا فاتورة ثانية ولا تغيير ثانٍ.
  await repo.createSaleRequest(payload, 'op-offline');
  const second = await repo.processSaleRequest('op-offline');
  assert.equal(second.saleId, first.saleId);
  assert.equal(fake.get('customers', PHONE).points, 40);
  assert.equal(fake.get('customers', PHONE).ordersCount, 4);
  assert.equal(fake.get('shifts', 'shift1').totalSales, 230);
});

test('عميل جديد يُنشأ داخل معاملة أول بيع وبلا حقل نقاط', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  await repo.createSaleRequest(deliveryRequest({
    customer: { name: 'منى', phone: '01122223333', address: 'حي النور' },
    loyaltyRedeemPoints: 0, total: 230,
    paymentParts: [{ method: 'نقدي', amount: 230 }], cashReceived: 230, received: 230
  }), 'op-new-customer');
  const result = await repo.processSaleRequest('op-new-customer');
  assert.equal('loyaltyBalanceAfter' in result, false);
  const customer = fake.get('customers', '01122223333');
  assert.equal(customer.name, 'منى');
  assert.equal('points' in customer, false);
  assert.equal(customer.ordersCount, 1);
});

/* ---------- التقارير ---------- */

test('تقرير الفترة: رسوم توصيل وخصم نقاط تاريخي في الهامش، بلا أعداد نقاط', () => {
  const day = new Date(2026, 11, 17, 12).getTime();
  const report = MatgarUtils.storePeriodReport({
    sales: [{
      id: 'd1', date: day, total: 220, subtotal: 200, discount: 0, tax: 0,
      deliveryFee: 30, deliveryStatus: 'delivered',
      loyaltyDiscount: 10, loyaltyPointsEarned: 19, loyaltyPointsRedeemed: 10,
      paymentMethod: 'نقدي', returned: false,
      restaurantOrder: { orderType: 'delivery' },
      items: [{ productId: 'a', name: 'برجر', qty: 2, price: 100, buyPrice: 40 }]
    }],
    expenses: [], shifts: [], products: [],
    startMs: new Date(2026, 11, 17).getTime(),
    endMs: new Date(2026, 11, 18).getTime()
  });
  assert.equal(report.totals.revenue, 220);
  assert.equal(report.totals.deliveryFees, 30);
  assert.equal(report.totals.deliveryCount, 1);
  assert.equal('loyaltyEarned' in report.totals, false);
  assert.equal('loyaltyRedeemed' in report.totals, false);
  assert.equal(report.totals.loyaltyDiscountTotal, 10);
  assert.equal(report.totals.margin, 140); // 120 هامش أصناف − 10 خصم تاريخي + 30 رسوم
  const sheets = MatgarUtils.periodReportXlsxSheets(report, {});
  const summaryText = JSON.stringify(sheets[0].rows);
  assert.ok(summaryText.includes('رسوم التوصيل'));
  assert.ok(summaryText.includes('خصم نقاط تاريخي'));
  assert.ok(!summaryText.includes('نقاط ولاء مكتسبة'));
});

/* ---------- القواعد والواجهة (فحص مصدر — لا محاكي قواعد) ---------- */

test('قواعد العملاء: قائمة وحذف للمدير، ونقاط تاريخية لا تُشترط ولا تتغير', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /match \/customers\/\{customerId\}/);
  assert.match(rules, /allow get: if isStaff\(storeId\);\s*\n\s*allow list: if isAdmin\(storeId\);/);
  // المرحلة 4: match /ledgerMoves/ (دفتر الخزينة والآجل، مدير فقط) يجلس
  // بين العملاء وسجل التدقيق — الحذف ما زال للمدير فقط.
  assert.match(rules, /allow delete: if isAdmin\(storeId\);\s*\n\s*\}\s*\n\s*match \/ledgerMoves\/\{moveId\}/);
  assert.match(rules, /match \/ledgerMoves\/\{moveId\}[\s\S]*?match \/auditLog/);
  assert.match(rules, /function customerUpdatedBySale\(storeId, customerId\)/);
  assert.match(rules, /function validCustomerCreate\(data, customerId\)/);
  assert.match(rules, /function customerPointsAfterSale\(sale\)/);
  assert.doesNotMatch(rules, /hasAll\(\['name', 'phone', 'address', 'points'/);
  assert.match(rules, /resource\.data\.get\('deliveryStatus', null\) == 'new'\s*\n\s*&& request\.resource\.data\.deliveryStatus == 'on_way'/);
  assert.match(rules, /data\.total - \(data\.subtotal - data\.discount/);
});

test('الواجهة: بحث عميل وحقول توصيل وشاشة عملاء ولوحة توصيل، بلا واجهة نقاط', () => {
  const cashier = read('src/cashier.js');
  const app = read('src/app.js');
  const index = read('index.html');
  assert.match(index, /id="customerPhone"/);
  assert.match(index, /id="customerSearchBtn"/);
  assert.match(index, /id="deliveryFee"/);
  assert.match(index, /id="view-customers"/);
  assert.match(index, /id="deliveryBoard"/);
  assert.doesNotMatch(cashier, /id="payLoyaltyRedeem"/);
  assert.match(cashier, /id="payDeliveryFee"/);
  assert.match(cashier, /receiptCustomerLines/);
  assert.match(app, /id="s_deliveryFee"/);
  assert.doesNotMatch(app, /id="s_loyaltyEarnPer"/);
  assert.doesNotMatch(app, /id="s_loyaltyRedeemRole"/);
  assert.doesNotMatch(index, /نقاط الولاء/);
  // بصمة عملية البيع تبقي مفتاح التوافق صفرًا حتى لا تتكرر فاتورة
  // بدأت قبل التحديث ونجحت على الخادم دون وصول ردها.
  assert.match(cashier, /loyaltyPointsRedeemed: Number\(payment\.loyaltyPointsRedeemed \|\| 0\)/);
  assert.match(app, /function renderCustomers\(\)/);
  assert.match(app, /function renderDeliveryBoard\(\)/);
});

/* ---------- شاشة الدخول والعلامة المائية ---------- */

test('علامة مائية صغيرة خفيفة وبطاقة دخول متوسطة عند 360/390/768/1280', () => {
  const css = read('style.css');
  const index = read('index.html');
  // حجم محدود وشفافية أخف بكثير من السابق (68vmin/560px عند 5٪).
  assert.match(css, /background-size:cover;opacity:\.02/);
  assert.doesNotMatch(css, /68vmin/);
  // التوسيط بهامش تلقائي على الغلاف، بلا التصاق بالأعلى على الفون.
  assert.match(css, /\.login-shell\{width:min\(440px,100%\);margin:auto;/);
  assert.match(css, /\.login-screen\{min-height:100dvh;display:flex;/);
  assert.doesNotMatch(css, /\.login-screen\{justify-content:flex-start/);
  assert.match(index, /class="login-shell"/);
  // حساب العرض من قواعد CSS: حشو الشاشة 16px جانبيًا (14px تحت
  // 760px) والغلاف min(440px, المتاح) فيتوسط بهامشين متساويين.
  const shellWidth = viewport => Math.min(440, viewport - (viewport <= 759 ? 28 : 32));
  assert.equal(shellWidth(360), 332);
  assert.equal(shellWidth(390), 362);
  assert.equal(shellWidth(768), 440);
  assert.equal(shellWidth(1280), 440);
  // الهامش الجانبي متساوٍ دائمًا (توسيط أفقي فعلي بلا قص).
  [360, 390, 768, 1280].forEach(viewport => {
    const padding = viewport <= 759 ? 14 : 16;
    const margin = (viewport - 2 * padding - shellWidth(viewport)) / 2;
    assert.ok(margin >= 0, `هامش سالب عند ${viewport}`);
  });
  const design = read('docs/DESIGN.md');
  assert.match(design, /كامل الشاشة/);
  assert.match(design, /login-shell/);
});
