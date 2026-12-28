/* فواتير محاكاة كاملة قبل الرفع — 11 سيناريو من البداية للنهاية على
   بيانات قديمة ناقصة الحقول (صنف/وردية/مستخدم/عميل بلا deleted/active
   وبلا مجاميع وردية)، عبر واجهات المنطق الفعلية:
   MatgarSales.calculateSale/validatePayment (حاسبة
   الكاشير) ← MatgarCollections.createSaleRequest/processSaleRequest/
   processReturnRequest/writeState/updateSaleKitchenStatus/
   updateDeliveryStatus (معاملة البيع على Firestore وهمي بنفس نمط
   اختبارات التوصيل/التقسيم) ← MatgarUtils.shiftCashSummary/
   storePeriodReport/orderLabelForSale/tablePickerOptions (الوردية
   والتقرير والمطبخ) ← MatgarPrint.receiptDocument/kitchenDocument
   (الإيصال وتذكرة المطبخ الحراريان) ← MatgarOfflineQueue (الأوفلاين).
   كل فاتورة تُتحقق في ستة أبعاد: الحساب بالقرش، المخزون، مجاميع
   الوردية، حالة المطبخ وتسميتها، تقرير الفترة، نص الإيصال.
   الفحوصات «ناعمة» (تُجمع ولا توقف) حتى تُستكمل الفواتير الـ11 كلها
   ويظهر أي عيب بأرقامه بدل إخفاء ما بعده؛ الاختبار يفشل في النهاية
   إن وُجد أي اختلاف — لا يُضعَف ليمر.
   لا محاكي قواعد Firestore ولا Firebase حي هنا: القواعد والمزامنة
   الحقيقية لا تُثبتان إلا حيًا (انظر تقرير التشغيل). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const cents = value => Math.round((Number(value) || 0) * 100);

/* ---------- مجمّع فحوصات: كل اختلاف يُسجَّل بأرقامه ---------- */
const failures = [];
const log = [];
function eq(label, actual, expected) {
  const same = (actual && expected && typeof actual === 'object' && typeof expected === 'object')
    ? JSON.stringify(plain(actual)) === JSON.stringify(plain(expected))
    : Object.is(actual, expected);
  if (!same) failures.push(`${label}: متوقع ${JSON.stringify(expected)} — فعلي ${JSON.stringify(actual)}`);
  return same;
}
function includes(label, text, needle) {
  if (!String(text).includes(needle)) failures.push(`${label}: النص لا يحتوي «${needle}»`);
}
function excludes(label, text, needle) {
  if (String(text).includes(needle)) failures.push(`${label}: النص يحتوي «${needle}» ولا يجب`);
}

/* ---------- Firestore وهمي (نمط اختبارات التوصيل/البيانات القديمة) ---------- */
function makeFakeFirestore(seed, uid = 'owner1') {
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

/* تحميل وحدات المنطق الفعلية في سياق واحد كما في المتصفح. */
function loadLogic(fake) {
  const ctx = {
    console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase, TextEncoder
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  vm.runInContext(read('src/sale-calculator.js'), ctx);
  vm.runInContext(read('src/thermal-print.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return {
    utils: ctx.MatgarUtils, sales: ctx.MatgarSales,
    print: ctx.MatgarPrint, repo: ctx.MatgarCollections
  };
}

/* ---------- بذرة قديمة ناقصة الحقول ---------- */
const PHONE = '01000000000';
const PRICES = { burger: 95, fries: 50, coffee: 60, cake: 45.5, juice: 33.25 };
function seedStore() {
  return {
    // مستخدم قديم: بلا active وبلا deleted (المدير يبيع بنفسه).
    'stores/main/users/owner1': { name: 'صاحب المحل', username: 'owner', role: 'admin', activeShiftId: 'shift-legacy' },
    'stores/main/settings/main': {
      storeName: 'مطعم وكافيه العشري', taxRate: 0, currency: 'ج.م',
      deliveryFee: 25, loyaltyEnabled: true, loyaltyEarnPerAmount: 10,
      loyaltyPointValue: 1, loyaltyMaxPercent: 25, loyaltyRedeemRole: 'cashier',
      printPaperWidth: 80
    },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1001 },
    // أصناف قديمة: الاسم والكمية وسعر البيع فقط — بلا deleted/active/
    // sizes/modifiers/category.
    'stores/main/products/burger': { name: 'برجر', qty: 20, sellPrice: PRICES.burger },
    'stores/main/products/fries': { name: 'بطاطس', qty: 20, sellPrice: PRICES.fries },
    'stores/main/products/coffee': { name: 'قهوة', qty: 20, sellPrice: PRICES.coffee },
    'stores/main/products/cake': { name: 'تشيز كيك', qty: 20, sellPrice: PRICES.cake },
    'stores/main/products/juice': { name: 'عصير مانجو', qty: 20, sellPrice: PRICES.juice },
    // وردية قديمة مفتوحة: بلا deleted وبلا أي مجاميع مبيعات.
    'stores/main/shifts/shift-legacy': {
      shiftNo: 7, status: 'open', openedAt: Date.now() - 3600e3,
      openedById: 'owner1', openedByName: 'صاحب المحل', openingCash: 200
    },
    // عميل قديم: بلا updatedAt/ordersCount/totalSpent/createdAt،
    // ونقاطه التاريخية 40 تبقى كما هي بلا حذف أو تغيير.
    [`stores/main/customers/${PHONE}`]: {
      name: 'أحمد', phone: PHONE, address: 'شارع الجمهورية 12', points: 40
    }
  };
}

test('11 فاتورة محاكاة كاملة على بيانات قديمة ناقصة الحقول', async () => {
  const fake = makeFakeFirestore(seedStore());
  const { utils, sales: calc, print, repo } = loadLogic(fake);

  /* توقعات متراكمة يحسبها الاختبار مستقلًا عن كود المنصة. */
  const stock = { burger: 20, fries: 20, coffee: 20, cake: 20, juice: 20 };
  const shiftExp = {
    totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0,
    salesCount: 0, deliveryFees: 0
  };
  const reportExp = {
    revenue: 0, invoiceCount: 0, returnsCount: 0, returnsTotal: 0,
    taxTotal: 0, discountTotal: 0, deliveryFees: 0, deliveryCount: 0,
    loyaltyDiscountTotal: 0,
    payments: { 'نقدي': 0, 'بطاقة': 0, 'محفظة': 0 }
  };
  const soldSales = []; // مستندات الفواتير كما حُفظت (للتقرير/الوردية/الطاولات)
  let expectedInvoiceNo = 1001;

  const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
  const tomorrowStart = new Date(todayStart); tomorrowStart.setDate(tomorrowStart.getDate() + 1);

  function checkShiftAndReport(label) {
    const shift = fake.get('shifts', 'shift-legacy');
    for (const key of Object.keys(shiftExp)) {
      eq(`${label} وردية.${key}`, cents(shift[key]), cents(shiftExp[key]));
    }
    eq(`${label} وردية.deleted شُفي`, shift.deleted, false);
    eq(`${label} وردية بلا عدّاد نقاط مكتسبة`, shift.loyaltyPointsEarned, undefined);
    eq(`${label} وردية بلا عدّاد نقاط مستبدلة`, shift.loyaltyPointsRedeemed, undefined);
    const cash = utils.shiftCashSummary(
      { ...shift, id: 'shift-legacy' }, soldSales, [], Date.now());
    eq(`${label} نقد متوقع بالدرج (200 افتتاح + نقدي)`,
      cents(cash.expectedCash), cents(200 + shiftExp.cashSales));
    eq(`${label} ملخص وردية رسوم توصيل`, cents(cash.deliveryFees), cents(shiftExp.deliveryFees));

    const report = utils.storePeriodReport({
      sales: soldSales, expenses: [],
      shifts: [{ ...shift, id: 'shift-legacy' }],
      products: Object.keys(PRICES).map(id => ({ id, name: fake.get('products', id).name })),
      startMs: todayStart.getTime(), endMs: tomorrowStart.getTime()
    });
    eq(`${label} تقرير إيراد`, cents(report.totals.revenue), cents(reportExp.revenue));
    eq(`${label} تقرير عدد فواتير`, report.totals.invoiceCount, reportExp.invoiceCount);
    eq(`${label} تقرير مرتجعات`, report.totals.returnsCount, reportExp.returnsCount);
    eq(`${label} تقرير قيمة مرتجعات`, cents(report.totals.returnsTotal), cents(reportExp.returnsTotal));
    eq(`${label} تقرير ضريبة`, cents(report.totals.taxTotal), cents(reportExp.taxTotal));
    eq(`${label} تقرير خصومات`, cents(report.totals.discountTotal), cents(reportExp.discountTotal));
    eq(`${label} تقرير رسوم توصيل`, cents(report.totals.deliveryFees), cents(reportExp.deliveryFees));
    eq(`${label} تقرير عدد توصيل`, report.totals.deliveryCount, reportExp.deliveryCount);
    eq(`${label} تقرير بلا عدد نقاط مكتسبة`, report.totals.loyaltyEarned, undefined);
    eq(`${label} تقرير بلا عدد نقاط مستبدلة`, report.totals.loyaltyRedeemed, undefined);
    eq(`${label} تقرير خصم نقاط تاريخي`, cents(report.totals.loyaltyDiscountTotal),
      cents(reportExp.loyaltyDiscountTotal));
    for (const method of Object.keys(reportExp.payments)) {
      const row = report.payments.find(p => p.method === method);
      eq(`${label} تقرير دفع ${method}`, cents(row ? row.total : 0), cents(reportExp.payments[method]));
    }
    eq(`${label} تقرير وردية مبيعات`, cents(report.shifts[0]?.salesTotal), cents(shiftExp.totalSales));
    eq(`${label} تقرير وردية نقدي`, cents(report.shifts[0]?.cashSales), cents(shiftExp.cashSales));
    eq(`${label} تقرير وردية فواتير`, report.shifts[0]?.invoiceCount, shiftExp.salesCount);
    return report;
  }

  function checkStock(label) {
    for (const [id, qty] of Object.entries(stock)) {
      eq(`${label} مخزون ${id}`, fake.get('products', id).qty, qty);
    }
  }

  /* بيع كامل: حاسبة ← تحقق دفع ← طلب ← معاملة ← فحص الأبعاد الستة. */
  async function sell(label, spec) {
    const lines = spec.items.map(item => ({
      price: PRICES[item.productId], qty: item.qty, discount: item.lineDiscount || 0
    }));
    let payment = calc.calculateSale({
      lines,
      discount: spec.discount || 0,
      taxRate: spec.taxRate || 0,
      paymentMethod: spec.paymentMethod || 'نقدي',
      received: spec.received || 0,
      walletBalance: spec.walletBalance || 0,
      // دفعة ب (3): مبيعات المحاكاة مبيعات موثَّقة الرصيد
      // (تأكيد الكاشير) — رصيد مكتوب بلا تأكيد يُرفض.
      walletBalanceVerified: true,
      paymentParts: spec.paymentParts || null,
      cashReceived: spec.cashReceived ?? null,
      deliveryFee: spec.deliveryFee || 0
    });
    if (spec.legacyRedeem) {
      // طلب مدفوع قبل إلغاء النقاط: إجماليه التاريخي بعد خصم
      // النقاط كما دُفع، والحاسبة الجديدة لا تصنع الخصم بنفسها.
      const total = Math.round((payment.total - spec.legacyRedeem) * 100) / 100;
      payment = {
        ...payment, total,
        paymentParts: [{ method: 'نقدي', amount: total }],
        cashReceived: spec.received, received: spec.received,
        change: Math.round((spec.received - total) * 100) / 100,
        loyaltyDiscount: spec.legacyRedeem,
        loyaltyPointsRedeemed: spec.legacyRedeem
      };
    }
    eq(`${label} حساب إجمالي`, cents(payment.total), cents(spec.expectTotal));
    eq(`${label} حساب باقي`, cents(payment.change), cents(spec.expectChange || 0));
    eq(`${label} تحقق دفع`, calc.validatePayment(payment), true);
    if (!spec.legacyRedeem) {
      eq(`${label} حساب بلا خصم نقاط`, payment.loyaltyDiscount, undefined);
      eq(`${label} حساب بلا كسب نقاط`, payment.loyaltyPointsEarned, undefined);
    }

    const payload = {
      cashierId: 'owner1', cashierName: 'صاحب المحل', shiftId: 'shift-legacy',
      items: spec.items.map(item => ({
        productId: item.productId, qty: item.qty, size: '', modifiers: [],
        lineDiscount: item.lineDiscount || 0
      })),
      subtotal: payment.subtotal, discount: payment.discount, tax: payment.tax,
      total: payment.total, paymentMethod: payment.paymentMethod,
      paymentParts: payment.paymentParts, cashReceived: payment.cashReceived,
      received: payment.received, walletBalance: spec.walletBalance || 0,
      // دفعة 3 (15): الحاسبة وثّقت الرصيد — الطلب يحمل التأكيد
      // كما يرسله الكاشير فعلًا، وإلا رفضه الخادم.
      walletBalanceVerified: true,
      restaurantOrder: spec.order,
      customer: spec.customer || { name: '', phone: '', address: '' },
      deliveryFee: payment.deliveryFee,
      ...(spec.legacyRedeem ? { loyaltyRedeemPoints: spec.legacyRedeem } : {}),
      ...(spec.offlineSnapshot ? { offlineSnapshot: spec.offlineSnapshot } : {})
    };
    await repo.createSaleRequest(payload, spec.opId);
    const result = await repo.processSaleRequest(spec.opId);
    const sale = { ...fake.get('sales', result.saleId), id: result.saleId };

    // 1) الحساب بالقرش في المستند المحفوظ.
    eq(`${label} رقم فاتورة`, sale.invoiceNo, expectedInvoiceNo++);
    eq(`${label} مستند فرعي`, cents(sale.subtotal), cents(payment.subtotal));
    eq(`${label} مستند خصم`, cents(sale.discount), cents(payment.discount));
    eq(`${label} مستند ضريبة`, cents(sale.tax), cents(payment.tax));
    eq(`${label} مستند إجمالي`, cents(sale.total), cents(spec.expectTotal));
    eq(`${label} مستند مستلم`, cents(sale.received), cents(payment.received));
    eq(`${label} مستند باقي`, cents(sale.change), cents(spec.expectChange || 0));
    eq(`${label} مستند أجزاء دفع`, plain(sale.paymentParts), plain(payment.paymentParts));
    eq(`${label} مستند طريقة دفع`, sale.paymentMethod, payment.paymentMethod);
    eq(`${label} معادلة مستلم−إجمالي=باقي`,
      cents(sale.received - sale.total), cents(sale.change));
    if (spec.legacyRedeem) {
      eq(`${label} مستند خصم نقاط تاريخي`, cents(sale.loyaltyDiscount), cents(spec.legacyRedeem));
      eq(`${label} مستند نقاط مستبدلة تاريخية`, sale.loyaltyPointsRedeemed, spec.legacyRedeem);
    } else {
      eq(`${label} مستند بلا خصم نقاط`, sale.loyaltyDiscount, undefined);
      eq(`${label} مستند بلا نقاط مستبدلة`, sale.loyaltyPointsRedeemed, undefined);
    }
    eq(`${label} مستند بلا كسب نقاط`, sale.loyaltyPointsEarned, undefined);
    eq(`${label} مستند بلا رصيد نقاط`, sale.loyaltyBalanceAfter, undefined);

    // 2) المخزون.
    spec.items.forEach(item => { stock[item.productId] -= item.qty; });
    checkStock(label);
    spec.items.forEach(item => {
      eq(`${label} صنف ${item.productId} deleted شُفي`,
        fake.get('products', item.productId).deleted, false);
    });

    // 3) الوردية + 5) تقرير الفترة (تراكميًا).
    const partOf = method => (payment.paymentParts.find(p => p.method === method) || {}).amount || 0;
    shiftExp.totalSales += sale.total;
    shiftExp.cashSales += partOf('نقدي');
    shiftExp.cardSales += partOf('بطاقة') + partOf('محفظة');
    shiftExp.walletSales += partOf('محفظة');
    shiftExp.salesCount += 1;
    shiftExp.deliveryFees += sale.deliveryFee || 0;
    reportExp.revenue += sale.total;
    reportExp.invoiceCount += 1;
    reportExp.taxTotal += sale.tax || 0;
    reportExp.discountTotal += sale.discount || 0;
    reportExp.deliveryFees += sale.deliveryFee || 0;
    if (sale.restaurantOrder.orderType === 'delivery') reportExp.deliveryCount += 1;
    reportExp.loyaltyDiscountTotal += sale.loyaltyDiscount || 0;
    payment.paymentParts.forEach(part => { reportExp.payments[part.method] += part.amount; });
    soldSales.push(sale);
    checkShiftAndReport(label);

    // 4) المطبخ: الحالة والتسمية (شاشة المطبخ + التذكرة الحرارية).
    eq(`${label} حالة مطبخ`, sale.kitchenStatus, spec.expectKitchenStatus || 'new');
    eq(`${label} تسمية مطبخ`, utils.orderLabelForSale(sale), spec.expectKitchenLabel);
    const kitchen = print.kitchenDocument(sale, { settings: { printPaperWidth: 80 } });
    includes(`${label} تذكرة مطبخ رقم`, kitchen, `طلب #${sale.invoiceNo}`);
    (spec.kitchenIncludes || []).forEach(needle =>
      includes(`${label} تذكرة مطبخ`, kitchen, needle));

    // 6) الإيصال الحراري.
    const receipt = print.receiptDocument(sale, { settings: { printPaperWidth: 80 } });
    includes(`${label} إيصال رقم`, receipt, `فاتورة رقم #${sale.invoiceNo}`);
    includes(`${label} إيصال إجمالي`, receipt, `${sale.total.toFixed(2)} ج.م`);
    includes(`${label} إيصال باقي`, receipt, `${sale.change.toFixed(2)} ج.م`);
    sale.items.forEach(item => includes(`${label} إيصال صنف`, receipt, item.nameSnapshot));
    (spec.receiptIncludes || []).forEach(needle =>
      includes(`${label} إيصال`, receipt, needle));
    (spec.receiptExcludes || []).forEach(needle =>
      excludes(`${label} إيصال`, receipt, needle));

    log.push(`${label}: فاتورة #${sale.invoiceNo} إجمالي ${sale.total.toFixed(2)} ` +
      `باقي ${sale.change.toFixed(2)} دفع ${sale.paymentMethod} مطبخ «${utils.orderLabelForSale(sale)}»`);
    return { sale, payment, result, receipt, kitchen };
  }

  /* 1) بيع نقدي بباقي: 95 + 50 = 145، مستلم 150، باقي 5. */
  await sell('1 نقدي بباقي', {
    opId: 'op-e2e-01',
    items: [{ productId: 'burger', qty: 1 }, { productId: 'fries', qty: 1 }],
    received: 150, expectTotal: 145, expectChange: 5,
    order: { orderType: 'takeaway', reference: '', note: '' },
    expectKitchenLabel: 'سفري',
    kitchenIncludes: ['سفري', '1 ×', 'برجر'],
    receiptIncludes: ['طريقة الدفع', 'نقدي', '150.00 ج.م', '5.00 ج.م']
  });

  /* 2) تقسيم دفع: 60×2 + 45.50 = 165.50 = نقدي 65.50 + بطاقة 60 +
     محفظة 40؛ النقدي المسلَّم 100 فالباقي 34.50 من النقدي فقط. */
  await sell('2 تقسيم دفع', {
    opId: 'op-e2e-02',
    items: [{ productId: 'coffee', qty: 2 }, { productId: 'cake', qty: 1 }],
    paymentMethod: 'تقسيم',
    paymentParts: [
      { method: 'نقدي', amount: 65.5 }, { method: 'بطاقة', amount: 60 },
      { method: 'محفظة', amount: 40 }
    ],
    cashReceived: 100, walletBalance: 50,
    expectTotal: 165.5, expectChange: 34.5,
    order: { orderType: 'dine_in', reference: 'طاولة 2', note: '' },
    expectKitchenLabel: 'صالة · طاولة 2',
    kitchenIncludes: ['صالة · طاولة 2'],
    receiptIncludes: ['تقسيم', '65.50 ج.م', '60.00 ج.م', '40.00 ج.م',
      'النقدي المستلم', '100.00 ج.م', 'صالة', 'طاولة 2']
  });

  /* 3) توصيل برسوم وعنوان: 95×2 = 190 + رسوم 25 = 215، مستلم 250،
     باقي 35. نقاط العميل التاريخية 40 تبقى كما هي وتُشفى حقوله. */
  const delivery = await sell('3 توصيل', {
    opId: 'op-e2e-03',
    items: [{ productId: 'burger', qty: 2 }],
    received: 250, deliveryFee: 25, expectTotal: 215, expectChange: 35,
    order: { orderType: 'delivery', reference: '', note: 'بدون بصل' },
    customer: { name: 'أحمد', phone: PHONE, address: 'شارع الجمهورية 12' },
    expectKitchenLabel: 'توصيل',
    kitchenIncludes: ['توصيل', 'أحمد', 'شارع الجمهورية 12', 'ملاحظة: بدون بصل'],
    receiptIncludes: ['رسوم التوصيل', '25.00 ج.م', 'نوع الطلب', 'توصيل',
      'العنوان', 'شارع الجمهورية 12'],
    receiptExcludes: ['نقاط مكتسبة', 'رصيد نقاطك', 'خصم نقاط تاريخي']
  });
  eq('3 حالة توصيل ابتدائية', delivery.sale.deliveryStatus, 'new');
  eq('3 نقاط عميل تاريخية بلا تغيير', fake.get('customers', PHONE).points, 40);
  eq('3 طلبات عميل', fake.get('customers', PHONE).ordersCount, 1);
  eq('3 إجمالي إنفاق عميل', cents(fake.get('customers', PHONE).totalSpent), cents(215));
  await repo.updateDeliveryStatus(delivery.sale.id, 'on_way');
  eq('3 توصيل في الطريق', fake.get('sales', delivery.sale.id).deliveryStatus, 'on_way');
  await repo.updateDeliveryStatus(delivery.sale.id, 'delivered');
  eq('3 توصيل تم', fake.get('sales', delivery.sale.id).deliveryStatus, 'delivered');
  soldSales[soldSales.length - 1] = { ...fake.get('sales', delivery.sale.id), id: delivery.sale.id };

  /* 4) استلام باسم مستلم: 33.25×2 = 66.50 ببطاقة، بلا باقي. */
  await sell('4 استلام باسم', {
    opId: 'op-e2e-04',
    items: [{ productId: 'juice', qty: 2 }],
    paymentMethod: 'بطاقة', expectTotal: 66.5, expectChange: 0,
    order: { orderType: 'pickup', reference: '', note: '' },
    customer: { name: 'محمد سامي', phone: '', address: '' },
    expectKitchenLabel: 'استلام · محمد سامي',
    // اسم المستلم هو ما يفرّق الاستلام ويجب أن يظهر على تذكرة المطبخ
    // (تعليق src/cashier.js عند فحص الاستلام) — إن غاب فهو عيب.
    kitchenIncludes: ['استلام', 'محمد سامي'],
    receiptIncludes: ['العميل', 'محمد سامي', 'بطاقة', '66.50 ج.م']
  });

  /* 4ب) استلام بلا اسم يجب أن يُرفض — في متجر معزول حتى لا يلوّث
     التراكم إن قُبل خطأً. الواجهة ترفضه (cashier.js)؛ السؤال هنا:
     هل ترفضه معاملة البيع نفسها كما ترفض التوصيل بلا عنوان؟ */
  {
    const isolated = makeFakeFirestore(seedStore());
    const iso = loadLogic(isolated);
    const payment = iso.sales.calculateSale({
      lines: [{ price: PRICES.juice, qty: 1 }], paymentMethod: 'نقدي', received: 50
    });
    await iso.repo.createSaleRequest({
      cashierId: 'owner1', cashierName: 'صاحب المحل', shiftId: 'shift-legacy',
      items: [{ productId: 'juice', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
      subtotal: payment.subtotal, discount: 0, tax: 0, total: payment.total,
      paymentMethod: 'نقدي', paymentParts: payment.paymentParts,
      cashReceived: 50, received: 50, walletBalance: 0,
      restaurantOrder: { orderType: 'pickup', reference: '', note: '' },
      customer: { name: '', phone: '', address: '' },
      deliveryFee: 0, loyaltyRedeemPoints: 0
    }, 'op-e2e-pickup-noname');
    let rejected = false;
    try {
      await iso.repo.processSaleRequest('op-e2e-pickup-noname');
    } catch (_error) { rejected = true; }
    if (!rejected) {
      const badSale = isolated.get('sales', 'op-e2e-pickup-noname');
      failures.push(`4ب استلام بلا اسم: متوقع رفض معاملة البيع — فعلي قُبلت ` +
        `فاتورة #${badSale?.invoiceNo} بإجمالي ${badSale?.total} وتسمية مطبخ «استلام» بلا مستلم`);
    }
    includes('4ب حارس الواجهة موجود', read('src/cashier.js'),
      'طلب الاستلام يحتاج اسم العميل المستلم');
    log.push(`4ب استلام بلا اسم: معاملة البيع ${rejected ? 'رفضت' : 'قبلت (عيب)'}`);
  }

  /* 5أ) صالة بطاولة 4: 50×2 = 100 نقدي بالضبط؛ الطاولة مشغولة حتى
     تُقدَّم، ثم تتاح. */
  const dineTable = await sell('5أ صالة بطاولة', {
    opId: 'op-e2e-05a',
    items: [{ productId: 'fries', qty: 2 }],
    received: 100, expectTotal: 100, expectChange: 0,
    order: { orderType: 'dine_in', reference: 'طاولة 4', note: '' },
    expectKitchenLabel: 'صالة · طاولة 4',
    kitchenIncludes: ['صالة · طاولة 4'],
    receiptIncludes: ['صالة', 'طاولة 4', '100.00 ج.م']
  });
  let picker = utils.tablePickerOptions(soldSales);
  eq('5أ طاولة 4 مشغولة', picker.find(t => t.name === 'طاولة 4')?.busy, true);
  eq('5أ طاولة 4 بفاتورتها',
    picker.find(t => t.name === 'طاولة 4')?.invoiceNo, dineTable.sale.invoiceNo);
  for (const status of ['preparing', 'ready', 'served']) {
    await repo.updateSaleKitchenStatus(dineTable.sale.id, { kitchenStatus: status });
    eq(`5أ مطبخ ${status}`, fake.get('sales', dineTable.sale.id).kitchenStatus, status);
  }
  soldSales[soldSales.findIndex(s => s.id === dineTable.sale.id)] =
    { ...fake.get('sales', dineTable.sale.id), id: dineTable.sale.id };
  picker = utils.tablePickerOptions(soldSales);
  eq('5أ طاولة 4 متاحة بعد التقديم',
    picker.find(t => t.name === 'طاولة 4')?.busy, false);

  /* 5ب) صالة «بدون طاولة» صراحة: قهوة 60 نقدي. */
  await sell('5ب صالة بدون طاولة', {
    opId: 'op-e2e-05b',
    items: [{ productId: 'coffee', qty: 1 }],
    received: 60, expectTotal: 60, expectChange: 0,
    order: { orderType: 'dine_in', reference: '', note: '' },
    expectKitchenLabel: 'صالة — بدون طاولة',
    // التذكرة الحرارية يجب أن تحمل نفس تسمية شاشة المطبخ كاملة.
    kitchenIncludes: ['صالة — بدون طاولة'],
    receiptIncludes: ['60.00 ج.م']
  });

  /* 6) سفري ببطاقة: 45.50×2 = 91، المستلم = الإجمالي، بلا باقي.
     (هذه الفاتورة هي التي ستُسترجع كاملة في 9.) */
  const takeaway = await sell('6 سفري', {
    opId: 'op-e2e-06',
    items: [{ productId: 'cake', qty: 2 }],
    paymentMethod: 'بطاقة', expectTotal: 91, expectChange: 0,
    order: { orderType: 'takeaway', reference: '', note: '' },
    expectKitchenLabel: 'سفري',
    kitchenIncludes: ['سفري'],
    receiptIncludes: ['بطاقة', '91.00 ج.م', '0.00 ج.م']
  });

  /* 7) خصم + ضريبة: المدير يفعّل ضريبة 14٪ من الإعدادات، فاتورة
     145 − خصم 20 = 125 + ضريبة 17.50 = 142.50، مستلم 150 باقي 7.50،
     ثم تُطفأ الضريبة. */
  eq('7 حفظ إعدادات ضريبة', await repo.writeState('settings', {
    ...fake.get('settings', 'main'), taxRate: 14
  }), true);
  await sell('7 خصم وضريبة', {
    opId: 'op-e2e-07',
    items: [{ productId: 'burger', qty: 1 }, { productId: 'fries', qty: 1 }],
    discount: 20, taxRate: 14,
    received: 150, expectTotal: 142.5, expectChange: 7.5,
    order: { orderType: 'takeaway', reference: '', note: '' },
    expectKitchenLabel: 'سفري',
    kitchenIncludes: ['سفري'],
    receiptIncludes: ['الخصم', '-20.00 ج.م', 'الضريبة', '17.50 ج.م', '142.50 ج.م']
  });
  eq('7 إطفاء ضريبة', await repo.writeState('settings', {
    ...fake.get('settings', 'main'), taxRate: 0
  }), true);

  /* 8) طلب تاريخي مدفوع قبل إلغاء النقاط: قهوة 60×3 = 180، خصم
     نقاط 15 كما دُفع فيبقى الإجمالي 165، بلا كسب وبلا تغيير
     نقاط العميل التاريخية 40. */
  const loyalty = await sell('8 طلب تاريخي بخصم نقاط', {
    opId: 'op-e2e-08',
    items: [{ productId: 'coffee', qty: 3 }],
    received: 165, legacyRedeem: 15,
    expectTotal: 165, expectChange: 0,
    order: { orderType: 'takeaway', reference: '', note: '' },
    customer: { name: 'أحمد', phone: PHONE, address: 'شارع الجمهورية 12' },
    expectKitchenLabel: 'سفري',
    kitchenIncludes: ['سفري'],
    receiptIncludes: ['خصم نقاط تاريخي', '-15.00 ج.م', 'نقاط مستبدلة', '15 نقطة'],
    receiptExcludes: ['نقاط مكتسبة', 'رصيد نقاطك']
  });
  eq('8 خصم نقاط تاريخي مستند', cents(loyalty.sale.loyaltyDiscount), cents(15));
  eq('8 بلا رصيد نقاط بعد', loyalty.sale.loyaltyBalanceAfter, undefined);
  eq('8 نقاط عميل تاريخية بلا تغيير', fake.get('customers', PHONE).points, 40);
  eq('8 طلبات عميل', fake.get('customers', PHONE).ordersCount, 2);
  // حاسبة البيع الجديد تتجاهل أي حقول استبدال قديمة تمامًا.
  const ignored = calc.calculateSale({
    lines: [{ price: 180, qty: 1 }], loyaltyRedeemPoints: 46,
    loyaltyPointValue: 1, loyaltyMaxPercent: 25, loyaltyEarnPerAmount: 10
  });
  eq('8 حاسبة جديدة بلا خصم نقاط', ignored.total, 180);
  eq('8 لا دالة تحقق ولاء', calc.validateLoyalty, undefined);

  /* 9) استرجاع كامل لفاتورة 6 (سفري بطاقة 91): المخزون يرجع،
     الوردية والتقرير ينعكسان، وإعادة الاسترجاع مرفوضة. */
  {
    const label = '9 استرجاع كامل';
    await repo.createReturnRequest({
      cashierId: 'owner1', saleId: takeaway.sale.id,
      items: [{ productId: 'cake', qty: 2 }]
    }, 'ret-e2e-09');
    const returned = await repo.processReturnRequest('ret-e2e-09');
    eq(`${label} حالة`, returned.status, 'completed');
    const saleAfter = { ...fake.get('sales', takeaway.sale.id), id: takeaway.sale.id };
    eq(`${label} فاتورة مرتجعة`, saleAfter.returned, true);
    stock.cake += 2;
    checkStock(label);
    shiftExp.totalSales -= 91;
    shiftExp.cardSales -= 91;
    shiftExp.salesCount -= 1;
    reportExp.revenue -= 91;
    reportExp.invoiceCount -= 1;
    reportExp.returnsCount += 1;
    reportExp.returnsTotal += 91;
    reportExp.payments['بطاقة'] -= 91;
    soldSales[soldSales.findIndex(s => s.id === takeaway.sale.id)] = saleAfter;
    checkShiftAndReport(label);
    const receipt = print.receiptDocument(saleAfter, { settings: { printPaperWidth: 80 } });
    includes(`${label} إيصال حالة`, receipt, 'فاتورة مرتجعة');
    includes(`${label} إيصال إجمالي`, receipt, '91.00 ج.م');
    await assert.rejects(() => repo.createReturnRequest({
      cashierId: 'owner1', saleId: takeaway.sale.id,
      items: [{ productId: 'cake', qty: 2 }]
    }, 'ret-e2e-09b'), /مرتجعة بالفعل/); // ح-5: الرفض عند الإنشاء
    log.push(`${label}: فاتورة #${saleAfter.invoiceNo} أُرجعت 91.00، مخزون كيك رجع +2`);
  }

  /* 10) تعليق واستئناف: سلة عصير + كيك تُعلَّق (بلا بيع ولا خصم
     مخزون ولا وردية)، ثم تُستأنف وتُباع صالة طاولة 5:
     33.25 + 45.50 = 78.75، مستلم 100، باقي 21.25. */
  {
    const label = '10 تعليق واستئناف';
    const parkedOrder = {
      id: 'parked-e2e-10', date: Date.now(), name: 'طاولة 5',
      items: [
        { productId: 'juice', name: 'عصير مانجو', price: PRICES.juice, qty: 1 },
        { productId: 'cake', name: 'تشيز كيك', price: PRICES.cake, qty: 1 }
      ],
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 5', note: '', loyaltyRedeemPoints: 15 },
      deleted: false, createdById: 'owner1', createdByName: 'صاحب المحل'
    };
    const salesBefore = fake.all('sales').length;
    eq(`${label} حفظ معلقة`, await repo.writeState('parked', [parkedOrder]), true);
    const parkedDoc = fake.get('parkedOrders', 'parked-e2e-10');
    eq(`${label} معلقة محفوظة`, parkedDoc?.name, 'طاولة 5');
    eq(`${label} معلقة غير محذوفة`, parkedDoc?.deleted, false);
    eq(`${label} لا فاتورة أثناء التعليق`, fake.all('sales').length, salesBefore);
    checkStock(`${label} أثناء التعليق`);
    checkShiftAndReport(`${label} أثناء التعليق`);
    // الاستئناف كما في الكاشير: تُعلَّم محذوفة وتُحفظ، والسلة ترجع.
    eq(`${label} حفظ استئناف`,
      await repo.writeState('parked', [{ ...parkedOrder, deleted: true }]), true);
    eq(`${label} معلقة أُغلقت بعد الاستئناف`,
      fake.get('parkedOrders', 'parked-e2e-10')?.deleted, true);
    await sell(label, {
      opId: 'op-e2e-10',
      items: parkedOrder.items.map(item => ({ productId: item.productId, qty: item.qty })),
      received: 100, expectTotal: 78.75, expectChange: 21.25,
      order: { orderType: 'dine_in', reference: 'طاولة 5', note: '' },
      expectKitchenLabel: 'صالة · طاولة 5',
      kitchenIncludes: ['صالة · طاولة 5'],
      receiptIncludes: ['طاولة 5', '78.75 ج.م', '21.25 ج.م']
    });
  }

  /* 11) أوفلاين ومزامنة: عملية معلقة في طابور IndexedDB (إدخال مكرر
     بنفس المعرّف لا يزدوج)، ثم مزامنة بمعاملة البيع بلقطة مجمدة،
     وإعادة مزامنة بنفس المعرّف لا تصنع فاتورة ثانية ولا خصمًا ثانيًا.
     بطاطس 50 + قهوة 60 = 110 نقدي بالضبط، بيعت قبل 10 دقائق. */
  {
    const label = '11 أوفلاين ومزامنة';
    // بيعت قبل 10 دقائق داخل يوم التقرير نفسه: «قبل 10 دقائق» المجرد
    // يعبر منتصف الليل إن شُغّلت البوابة في أول 10 دقائق من اليوم،
    // فيصبح تاريخ البيع المجمّد في اليوم السابق فيسقط من تقرير
    // «اليوم» (إيراد 113825 بدل 124825 و9 فواتير بدل 10) رغم أن
    // الوردية تحسبها. التثبيت هنا داخل اليوم فقط لا في الكود الحي:
    // التقرير يجمّع بتاريخ البيع قصدًا، والبيع يخص يوم بيعه.
    const soldAtMs = Math.max(Date.now() - 10 * 60e3, todayStart.getTime());
    const payment = calc.calculateSale({
      lines: [{ price: PRICES.fries, qty: 1 }, { price: PRICES.coffee, qty: 1 }],
      paymentMethod: 'نقدي', received: 110
    });
    const payload = {
      clientOperationId: 'op-e2e-offline',
      cashierId: 'owner1', cashierName: 'صاحب المحل', shiftId: 'shift-legacy',
      items: [
        { productId: 'fries', qty: 1, size: '', modifiers: [], lineDiscount: 0 },
        { productId: 'coffee', qty: 1, size: '', modifiers: [], lineDiscount: 0 }
      ],
      subtotal: payment.subtotal, discount: 0, tax: 0, total: payment.total,
      paymentMethod: 'نقدي', paymentParts: payment.paymentParts,
      cashReceived: 110, received: 110, walletBalance: 0,
      restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
      customer: { name: '', phone: '', address: '' },
      deliveryFee: 0, loyaltyRedeemPoints: 0,
      offlineSnapshot: {
        soldAtMs, taxRate: 0,
        loyaltySettings: {
          deliveryFee: 25, loyaltyEnabled: true, loyaltyEarnPerAmount: 10,
          loyaltyPointValue: 1, loyaltyMaxPercent: 25, loyaltyRedeemRole: 'cashier'
        },
        items: [
          { productId: 'fries', qty: 1, unitPrice: PRICES.fries },
          { productId: 'coffee', qty: 1, unitPrice: PRICES.coffee }
        ]
      }
    };
    // طابور الأوفلاين الفعلي على IndexedDB وهمي (نمط اختبار الضغط).
    const records = new Map();
    const later = fn => queueMicrotask(fn);
    const indexedDB = {
      open() {
        const request = {
          result: {
            objectStoreNames: { contains: () => true },
            transaction() {
              const tx = { oncomplete: null, onerror: null, error: null };
              tx.objectStore = () => ({
                get(key) {
                  const req = { result: records.get(key), onsuccess: null, onerror: null };
                  later(() => req.onsuccess?.());
                  return req;
                },
                getAll() {
                  const req = { result: [...records.values()], onsuccess: null, onerror: null };
                  later(() => { req.onsuccess?.(); tx.oncomplete?.(); });
                  return req;
                },
                put(value) {
                  records.set(value.clientOperationId, value);
                  later(() => tx.oncomplete?.());
                  return { result: undefined, onsuccess: null, onerror: null };
                },
                delete(key) {
                  records.delete(key);
                  later(() => tx.oncomplete?.());
                  return { result: undefined, onsuccess: null, onerror: null };
                },
                createIndex() {}
              });
              return tx;
            }
          },
          onsuccess: null, onerror: null, onupgradeneeded: null, error: null
        };
        later(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
        return request;
      }
    };
    const queueCtx = { window: { indexedDB }, navigator: { onLine: false } };
    vm.createContext(queueCtx);
    vm.runInContext(read('src/offline-queue.js'), queueCtx);
    const queue = queueCtx.window.MatgarOfflineQueue;
    await queue.enqueue(payload);
    await queue.enqueue(payload); // ضغطة مكررة/إعادة إدخال بنفس المعرّف
    eq(`${label} طابور بلا ازدواج`, await queue.count(), 1);
    const pending = await queue.pending();
    eq(`${label} عملية معلقة واحدة`, pending.length, 1);
    eq(`${label} لا بيع قبل المزامنة`,
      fake.get('sales', 'op-e2e-offline'), undefined);
    checkStock(`${label} قبل المزامنة`);

    // عودة الاتصال: خطوات مزامنة الكاشير (طلب بنفس المعرّف ← معاملة
    // ← حذف من الطابور)، ثم إعادة مزامنة كاملة بنفس المعرّف.
    queueCtx.navigator.onLine = true;
    await queue.update('op-e2e-offline', { status: 'syncing', attempts: 1 });
    const first = await sell(label, {
      opId: 'op-e2e-offline',
      items: [{ productId: 'fries', qty: 1 }, { productId: 'coffee', qty: 1 }],
      received: 110, expectTotal: 110, expectChange: 0,
      order: { orderType: 'takeaway', reference: '', note: '' },
      offlineSnapshot: payload.offlineSnapshot,
      expectKitchenStatus: 'new', // أوفلاين v59: يظهر في المطبخ عند المزامنة
      expectKitchenLabel: 'سفري',
      kitchenIncludes: ['سفري'],
      receiptIncludes: ['نقدي', '110.00 ج.م']
    });
    eq(`${label} تاريخ البيع المجمد`, first.sale.date, soldAtMs);
    await queue.remove('op-e2e-offline');
    eq(`${label} طابور فرغ`, await queue.count(), 0);

    const salesCountBefore = fake.all('sales').length;
    await repo.createSaleRequest(payload, 'op-e2e-offline');
    const second = await repo.processSaleRequest('op-e2e-offline');
    eq(`${label} إعادة مزامنة نفس الفاتورة`, second.saleId, first.sale.id);
    eq(`${label} إعادة مزامنة نفس الرقم`, second.invoiceNo, first.sale.invoiceNo);
    eq(`${label} لا فاتورة ثانية`, fake.all('sales').length, salesCountBefore);
    checkStock(`${label} بعد إعادة المزامنة`);
    checkShiftAndReport(`${label} بعد إعادة المزامنة`);
  }

  /* شفاء البيانات القديمة وحالة نهائية. */
  eq('مستخدم قديم بلا active باع بنجاح', 'active' in fake.get('users', 'owner1'), false);
  eq('عدّاد فواتير نهائي', fake.get('invoiceCounters', 'main').nextInvoiceNo, expectedInvoiceNo);
  eq('عدد مستندات المبيعات', fake.all('sales').length, 11);
  eq('حركات مخزون (11 بيعًا + استرجاع، بسطور مجمعة)',
    fake.all('stockMoves').length,
    // 2+2+1+1+1+1+1+2+1+0(استرجاع سطر واحد)+2+2 = حركات بيع 16 + استرجاع 1
    17);
  const finalReport = checkShiftAndReport('نهائي');
  log.push(`نهائي: إيراد تقرير ${finalReport.totals.revenue.toFixed(2)} ` +
    `فواتير ${finalReport.totals.invoiceCount} مرتجعات ${finalReport.totals.returnsCount} ` +
    `وردية إجمالي ${shiftExp.totalSales.toFixed(2)} نقدي ${shiftExp.cashSales.toFixed(2)} ` +
    `بطاقة+محفظة ${shiftExp.cardSales.toFixed(2)} محفظة ${shiftExp.walletSales.toFixed(2)} ` +
    `مخزون ${JSON.stringify(stock)}`);

  console.log(log.join('\n'));
  assert.deepEqual(failures, [],
    `اختلافات فواتير المحاكاة (${failures.length}):\n- ${failures.join('\n- ')}`);
});
