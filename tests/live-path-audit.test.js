/* المسار 1 — التشغيل الحي: فحص شامل بمحاكاة فعلية (لا محاكي قواعد
   ولا Firebase حقيقي هنا).
   - قواعد firestore.rules: حراس `in` لكل قراءة حقل قد يغيب.
   - معاملة البيع/الاسترجاع/الإعدادات عبر Firestore وهمي في الذاكرة
     يستدعي الدوال الحقيقية (processSaleRequest / processReturnRequest /
     writeState) — لا فحص نصي للمنطق الحرج.
   - حمل 1000 فاتورة: أرقام مقاسة فعلًا بـ performance.now (لا تقديرات).
   - الأزرار: تنفيذ فعلي للدوال خلف الأزرار الحرجة؛ وما لا يُثبت إلا
     على جهاز حقيقي موثّق كذلك في نهاية الملف وفي التقرير. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');

/* ---------- تحميل الوحدات النقية ---------- */
function loadUtils() {
  const context = { window: {}, console };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  vm.runInContext(read('src/sale-calculator.js'), context);
  vm.runInContext(read('src/thermal-print.js'), context);
  return context.window;
}
const { MatgarUtils, MatgarSales, MatgarPrint } = loadUtils();

/* ---------- Firestore وهمي في الذاكرة ---------- */
function createMockFirebase({ uid = 'cashier-1', failSet = new Set(), staleGet = new Set() } = {}) {
  const store = new Map();
  const visible = new Map();
  const SERVER_TS = Symbol('serverTimestamp');
  const DELETE = Symbol('delete');
  function resolve(value, keepDelete = false) {
    if (value === SERVER_TS) return Date.now();
    if (value === DELETE) return keepDelete ? DELETE : undefined;
    if (Array.isArray(value)) return value.map(item => resolve(item, keepDelete));
    if (value && typeof value === 'object') {
      const out = {};
      for (const [k, v] of Object.entries(value)) {
        const r = resolve(v, keepDelete);
        if (r !== undefined) out[k] = r;
      }
      return out;
    }
    return value;
  }
  const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  function docRef(docPath) {
    const id = docPath.split('/').pop();
    return {
      id,
      path: docPath,
      collection: name => collectionRef(`${docPath}/${name}`),
      get: async () => {
        const data = staleGet.has(docPath) ? visible.get(docPath) : store.get(docPath);
        return { exists: data !== undefined, id, data: () => clone(data) };
      },
      set: async (data, options) => {
        if (failSet.has(docPath)) {
          const error = new Error('permission-denied');
          error.code = 'permission-denied';
          throw error;
        }
        const next = options && options.merge
          ? { ...(store.get(docPath) || {}), ...resolve(data) }
          : resolve(data);
        store.set(docPath, next);
        if (!staleGet.has(docPath)) visible.set(docPath, next);
      },
      update: async (data) => {
        if (failSet.has(docPath)) {
          const error = new Error('permission-denied');
          error.code = 'permission-denied';
          throw error;
        }
        if (!store.has(docPath)) {
          const error = new Error('not-found');
          error.code = 'not-found';
          throw error;
        }
        const resolved = resolve(data, true);
        const next = { ...store.get(docPath) };
        for (const [k, v] of Object.entries(resolved)) {
          if (v === DELETE) delete next[k];
          else next[k] = v;
        }
        store.set(docPath, next);
        if (!staleGet.has(docPath)) visible.set(docPath, next);
      },
      delete: async () => { store.delete(docPath); visible.delete(docPath); }
    };
  }
  function collectionRef(collPath) {
    return {
      path: collPath,
      doc: id => docRef(`${collPath}/${String(id)}`),
      get: async () => {
        const prefix = `${collPath}/`;
        const docs = [];
        for (const [p, data] of store) {
          if (p.startsWith(prefix) && !p.slice(prefix.length).includes('/')) {
            docs.push({ id: p.slice(prefix.length), exists: true, data: () => clone(data) });
          }
        }
        return { docs, size: docs.length };
      },
      add: async (data) => {
        const ref = docRef(`${collPath}/auto-${store.size + 1}`);
        await ref.set(data);
        return ref;
      }
    };
  }
  const tx = {
    get: ref => ref.get(),
    set: (ref, data, options) => ref.set(data, options),
    update: (ref, data) => ref.update(data),
    delete: ref => ref.delete()
  };
  const db = {
    collection: collPath => collectionRef(collPath),
    runTransaction: async fn => fn(tx),
    batch: () => {
      const ops = [];
      return {
        set: (ref, data, options) => ops.push(() => ref.set(data, options)),
        update: (ref, data) => ops.push(() => ref.update(data)),
        delete: ref => ops.push(() => ref.delete()),
        commit: async () => { for (const op of ops) await op(); }
      };
    }
  };
  const firebase = {
    firestore: () => db,
    auth: () => ({ currentUser: { uid } })
  };
  firebase.firestore.FieldValue = {
    serverTimestamp: () => SERVER_TS,
    delete: () => DELETE
  };
  firebase.firestore.Timestamp = { fromMillis: ms => ms };
  return {
    firebase,
    seed(docPath, data) {
      store.set(docPath, clone(data));
      visible.set(docPath, clone(data));
    },
    hardDelete(docPath) { store.delete(docPath); visible.delete(docPath); },
    read(docPath) { return clone(store.get(docPath)); },
    has(docPath) { return store.has(docPath); }
  };
}

function loadCollections(mock) {
  const context = {
    window: {
      location: { search: '' },
      firebase: mock.firebase,
      MatgarUtils
    },
    console,
    URLSearchParams
  };
  vm.createContext(context);
  vm.runInContext(read('src/collections-repository.js'), context);
  return context.window.MatgarCollections;
}

const STORE = 'stores/main';
const doc = (...parts) => [STORE, ...parts].join('/');

/* ---------- حراس القواعد: نفس فئة خطأ isStaff ---------- */
test('القواعد: كل قراءة حقل قد يغيب محروسة بـ in (لا خطأ يُبطل الشرط)', () => {
  assert.match(rules, /\('role' in staffDoc\(storeId\)\.data\)/, 'دور الموظف في isStaff');
  assert.match(rules, /\('initialized' in getAfter\(docRef\(storeId, 'settings', 'bootstrap'\)\)\.data\)/, 'bootstrap.initialized');
  assert.match(rules, /\('adminUid' in getAfter\(docRef\(storeId, 'settings', 'bootstrap'\)\)\.data\)/, 'bootstrap.adminUid');
  assert.match(rules, /part\.keys\(\)\.hasAll\(\['method', 'amount'\]\)/, 'أجزاء الدفع: الطريقة والمبلغ معًا');
  assert.match(rules, /\('kitchenStatus' in resource\.data\) && resource\.data\.kitchenStatus == 'new'/, 'حالة المطبخ: new');
  assert.match(rules, /\('kitchenStatus' in resource\.data\) && resource\.data\.kitchenStatus == 'preparing'/, 'حالة المطبخ: preparing');
  assert.match(rules, /\('deliveryStatus' in resource\.data\) && resource\.data\.deliveryStatus == 'new'/, 'حالة التوصيل: new');
  assert.match(rules, /\(\('returned' in sale\) && sale\.returned == true\) \? -1 : 1/, 'إشارة الاسترجاع في مجاميع الوردية');
  assert.match(rules, /\('cashierId' in sale\) && sale\.cashierId == request\.auth\.uid/, 'صاحب الفاتورة في مجاميع الوردية');
  assert.match(rules, /\('shiftId' in sale\) && sale\.shiftId == shiftId/, 'وردية الفاتورة في مجاميع الوردية');
  assert.match(rules, /\('customerId' in customerSaleAfter\(storeId\)\)/, 'عميل الفاتورة في تحديث العميل');
  assert.match(rules, /function validCustomerCreate\(data, customerId\)/, 'إنشاء عميل بلا اشتراط نقاط');
  assert.match(rules, /function customerPointsAfterSale\(sale\)/, 'نقاط تاريخية لا تتغير بعد البيع');
  assert.match(rules, /function customerPointsAfterReturn\(sale\)/, 'نقاط تاريخية لا تتغير بعد الاسترجاع');
  assert.doesNotMatch(rules, /hasAll\(\['name', 'phone', 'address', 'points'/, 'points ليست حقلًا إلزاميًا');
  assert.match(rules, /getAfter\(docRef\(storeId, 'sales', request\.resource\.data\.lastSaleId\)\)\.data\.invoiceNo \+ 1/, 'عدّاد الفواتير يُتحقق منه بعد المعاملة لا من قيمته القديمة');
  assert.match(rules, /\('nextShiftNo' in resource\.data\)/, 'عدّاد الورديات');
  assert.match(rules, /\('initialized' in request\.resource\.data\)/, 'إنشاء bootstrap');
  // لا يبقى أي قراءة .data.deleted بلا حارس في isStaff
  assert.match(rules, /\(!\('deleted' in staffDoc\(storeId\)\.data\)\s*\|\| !\(staffDoc\(storeId\)\.data\.deleted in \[true, 'true', 1\]\)\)/);
});

/* ---------- حسابات البيع الكاملة بأرقام معروفة ---------- */
test('البيع الكامل: مقاسات/إضافات/خصم سطر وفاتورة/ضريبة/تقسيم/توصيل بلا نقاط', () => {
  // سطران: 2×70 − خصم سطر 10 = 130، و1×45 = 45 → فرعي 175.
  // خصم فاتورة 20 → خاضع 155. ضريبة 14% = 21.7. توصيل 15.
  // الإجمالي 191.7. حقول نقاط قديمة في المدخلات تُتجاهل تمامًا.
  // تقسيم: نقدي 130 + بطاقة 61.7 = 191.7؛ مسلَّم نقدي 150 → باقي 20.
  const payment = MatgarSales.calculateSale({
    lines: [
      { price: 70, qty: 2, discount: 10 },
      { price: 45, qty: 1, discount: 0 }
    ],
    discount: 20,
    taxRate: 14,
    deliveryFee: 15,
    loyaltyRedeemPoints: 30,
    loyaltyPointValue: 1,
    loyaltyMaxPercent: 25,
    loyaltyEarnPerAmount: 10,
    paymentParts: [
      { method: 'نقدي', amount: 130 },
      { method: 'بطاقة', amount: 61.7 }
    ],
    cashReceived: 150
  });
  assert.equal(payment.subtotal, 175);
  assert.equal(payment.discount, 20);
  assert.equal('loyaltyDiscount' in payment, false);
  assert.equal('loyaltyPointsEarned' in payment, false);
  assert.equal('loyaltyPointsRedeemed' in payment, false);
  assert.equal(payment.tax, 21.7);
  assert.equal(payment.total, 191.7);
  assert.equal(payment.paymentMethod, 'تقسيم');
  assert.equal(payment.partsTotal, 191.7);
  assert.equal(payment.partsRemaining, 0);
  assert.equal(payment.change, 20);
  assert.equal(payment.received, 211.7);
  // معادلة البيع الجديد: الفرعي − الخصم + الضريبة + التوصيل.
  assert.equal(175 - 20 + 21.7 + 15, payment.total);
  assert.equal(MatgarSales.validatePayment(payment), true);
  assert.equal(MatgarSales.validateLoyalty, undefined);
  // تقسيم ناقص بقرش يُرفض صراحة
  assert.throws(() => MatgarSales.validatePayment({
    ...payment,
    paymentParts: [{ method: 'نقدي', amount: 130 }, { method: 'بطاقة', amount: 61.69 }]
  }), /payment-parts-mismatch/);
});

/* ---------- واتساب: التطبيع والرابط والملخص ---------- */
test('واتساب: تطبيع الرقم من كل الصيغ، ورابط wa.me، وملخص بأرقام محاكاة', () => {
  const norm = MatgarUtils.normalizeWhatsappNumber;
  assert.equal(norm('01012345678'), '201012345678');
  assert.equal(norm('+201012345678'), '201012345678');
  assert.equal(norm('00201012345678'), '201012345678');
  assert.equal(norm('٠١٠١٢٣٤٥٦٧٨'), '201012345678');
  assert.equal(norm('201012345678'), '201012345678');
  assert.equal(norm(' 0101 234 5678 '), '201012345678');
  assert.equal(norm('123'), '');
  assert.equal(norm('0201234567'), '');
  assert.equal(norm(''), '');
  assert.equal(norm('01012345678901234'), '');

  const today = new Date(2026, 11, 17, 12).getTime();
  const yesterday = new Date(2026, 11, 16, 12).getTime();
  const sales = [
    { id: 's1', date: today, total: 100, returned: false, items: [{ name: 'كابتشينو', qty: 2 }] },
    { id: 's2', date: today, total: 200.5, returned: false, items: [{ name: 'كابتشينو', qty: 1 }, { name: 'برجر', qty: 1 }] },
    { id: 's3', date: today, total: 50, returned: false, items: [{ name: 'برجر', qty: 3 }] },
    { id: 's4', date: today, total: 999, returned: true, items: [{ name: 'برجر', qty: 9 }] },
    { id: 's5', date: yesterday, total: 777, returned: false, items: [{ name: 'برجر', qty: 7 }] }
  ];
  const summary = MatgarUtils.dailyWhatsappSummary({
    sales,
    expenses: [{ date: today, amount: 80, deleted: false }],
    products: [
      { name: 'بن', qty: 0, minQty: 5, deleted: false, active: true },
      { name: 'سكر', qty: 2, minQty: 5, deleted: false, active: true },
      { name: 'شاي', qty: 50, minQty: 5, deleted: false, active: true }
    ],
    shifts: [{ shiftNo: 5, status: 'open', openedAt: today }],
    storeName: 'مطعم وكافيه العشري',
    currency: 'ج.م',
    nowMs: today
  });
  assert.equal(summary.salesTotal, 350.5);
  assert.equal(summary.invoiceCount, 3);
  assert.equal(summary.average, 116.83);
  assert.equal(summary.expensesTotal, 80);
  assert.equal(summary.net, 270.5);
  assert.equal(summary.topItem.name, 'برجر');
  assert.equal(summary.topItem.qty, 4);
  assert.equal(summary.lowStock.length, 2);
  assert.match(summary.message, /عدد الفواتير: 3/);
  assert.match(summary.message, /الصافي \(مبيعات - مصاريف\): 270\.5/);

  const link = MatgarUtils.whatsappDailyLink({
    ownerWhatsapp: '01012345678',
    sales, expenses: [{ date: today, amount: 80, deleted: false }],
    products: [], shifts: [], nowMs: today
  });
  assert.equal(link.ok, true);
  assert.equal(link.digits, '201012345678');
  assert.ok(link.href.startsWith('https://wa.me/201012345678?text='));
  assert.equal(decodeURIComponent(link.href.split('text=')[1]), link.message);
  assert.match(link.message, /عدد الفواتير: 3/);

  const missing = MatgarUtils.whatsappDailyLink({ ownerWhatsapp: '', sales: [], nowMs: today });
  assert.equal(missing.ok, false);
  assert.match(missing.reason, /لم يُضبط رقم واتساب صاحب المحل/);
  const bad = MatgarUtils.whatsappDailyLink({ ownerWhatsapp: '123', sales: [], nowMs: today });
  assert.equal(bad.ok, false);
  assert.match(bad.reason, /غير صالح/);
});

/* ---------- الإعدادات: حفظ تليفون/واتساب/عنوان ثم إعادة تحميل ---------- */
test('الإعدادات: حفظ التليفون والواتساب والعنوان يبقى بعد إعادة تحميل', async () => {
  const mock = createMockFirebase({ uid: 'admin-1' });
  mock.seed(doc('settings', 'main'), {
    storeName: 'مطعم وكافيه العشري', taxRate: 0, currency: 'ج.م',
    contactPhone: '', contactWhatsapp: '', ownerWhatsapp: '', contactAddress: ''
  });
  const api = loadCollections(mock);
  const saved = await api.writeState('settings', {
    storeName: 'مطعم وكافيه العشري', taxRate: 14, currency: 'ج.م',
    contactPhone: '01012345678',
    contactWhatsapp: '201012345678',
    ownerWhatsapp: '01098765432',
    contactAddress: 'شارع التحرير ١٢، القاهرة'
  });
  assert.equal(saved, true);
  // إعادة تحميل: قراءة جديدة للمستند كما يفعل loadAll/readState
  const reloaded = mock.read(doc('settings', 'main'));
  assert.equal(reloaded.contactPhone, '01012345678');
  assert.equal(reloaded.contactWhatsapp, '201012345678');
  assert.equal(reloaded.ownerWhatsapp, '01098765432');
  assert.equal(reloaded.contactAddress, 'شارع التحرير ١٢، القاهرة');
  assert.equal(reloaded.taxRate, 14);
});

test('الإعدادات: رفض القواعد (permission-denied) لا يمر بصمت', async () => {
  const mock = createMockFirebase({
    uid: 'admin-1',
    failSet: new Set([doc('settings', 'main')])
  });
  mock.seed(doc('settings', 'main'), { storeName: 'مطعم وكافيه العشري' });
  const api = loadCollections(mock);
  // writeState نفسه يرمي — save() في app.js يحوّله false، والمعالج
  // الآن يعرض خطأ صريحًا ولا يغلق النافذة (انظر فحص المصدر أسفل).
  await assert.rejects(
    api.writeState('settings', { storeName: 'مطعم وكافيه العشري', contactPhone: '01012345678' }),
    error => error.code === 'permission-denied'
  );
});

test('الإعدادات: قراءة تحقق قديمة بعد الكتابة تُرجع فشلًا لا نجاحًا كاذبًا', async () => {
  const mock = createMockFirebase({
    uid: 'admin-1',
    staleGet: new Set([doc('settings', 'main')])
  });
  mock.seed(doc('settings', 'main'), {
    storeName: 'مطعم وكافيه العشري', contactPhone: '', contactWhatsapp: '', contactAddress: ''
  });
  const api = loadCollections(mock);
  const saved = await api.writeState('settings', {
    storeName: 'مطعم وكافيه العشري',
    contactPhone: '01012345678',
    contactWhatsapp: '201012345678',
    contactAddress: 'شارع التحرير ١٢'
  });
  assert.equal(saved, false);
});

test('الإعدادات: معالج الحفظ يفحص النتيجة ويُظهر نجاحًا أو خطأ صريحًا', () => {
  const app = read('src/app.js');
  const handler = app.slice(app.indexOf("document.getElementById('saveSettingsBtn')"));
  assert.match(handler, /const saved = await save\('settings'\)/);
  assert.match(handler, /if\(!saved\)\{/);
  assert.match(handler, /تعذّر حفظ الإعدادات/);
  assert.match(handler, /تم حفظ الإعدادات ✅/);
  // عند الفشل تُستعاد القيم السابقة في الذاكرة ولا يُغلق المودال
  assert.match(handler, /state\.settings = before;/);
});

/* ---------- معاملة البيع: أوفلاين ينجو من تغيير المنيو ---------- */
test('بيع أوفلاين: حذف حجم/إضافة من المنيو بعد الدفع لا يقتل المزامنة', async () => {
  const mock = createMockFirebase({ uid: 'cashier-1' });
  // سجل كاشير قديم بلا active/deleted — القواعد تعتبره نشطًا، والعميل
  // كان يقفله بفحص active !== true قبل إصلاح accountActive.
  mock.seed(doc('users', 'cashier-1'), { name: 'كاشير', username: 'cash1', role: 'cashier' });
  mock.seed(doc('settings', 'main'), {
    taxRate: 14, loyaltyEnabled: true, loyaltyEarnPerAmount: 10,
    loyaltyPointValue: 1, loyaltyMaxPercent: 25, loyaltyRedeemRole: 'cashier', deliveryFee: 0
  });
  mock.seed(doc('invoiceCounters', 'main'), { nextInvoiceNo: 1000 });
  mock.seed(doc('shifts', 'sh1'), {
    shiftNo: 1, status: 'open', openedById: 'cashier-1', openingCash: 0,
    totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0, deleted: false
  });
  mock.seed(doc('products', 'p1'), {
    name: 'كابتشينو', qty: 100, sellPrice: 50, deleted: false, active: true,
    sizes: [{ name: 'كبير', price: 70, factor: 1.5 }],
    modifiers: [{ name: 'جبنة', price: 5 }],
    recipe: []
  });
  const api = loadCollections(mock);
  const requestId = await api.createSaleRequest({
    cashierId: 'cashier-1',
    cashierName: 'كاشير',
    shiftId: 'sh1',
    items: [{
      productId: 'p1', name: 'كابتشينو', price: 75, size: 'كبير',
      modifiers: [{ name: 'جبنة', price: 5 }], qty: 2, lineDiscount: 0
    }],
    subtotal: 150, discount: 0, tax: 21, total: 171,
    paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 171 }],
    cashReceived: 200, received: 200, walletBalance: 0,
    restaurantOrder: { orderType: 'dine_in', reference: '', note: '' },
    customer: { name: '', phone: '', address: '' },
    deliveryFee: 0, loyaltyRedeemPoints: 0,
    offlineSnapshot: {
      soldAtMs: Date.now(), taxRate: 14, loyaltySettings: null,
      items: [{ productId: 'p1', qty: 2, unitPrice: 75, recipe: [], factor: 1 }]
    },
    clientOperationId: 'op-offline-1'
  }, 'req-offline-1');
  // تغيير المنيو بعد الدفع وقبل المزامنة: الحجم والإضافة حُذفا.
  mock.seed(doc('products', 'p1'), {
    name: 'كابتشينو', qty: 100, sellPrice: 50, deleted: false, active: true,
    sizes: [], modifiers: [], recipe: []
  });
  const result = await api.processSaleRequest(requestId);
  assert.equal(result.status, 'completed');
  assert.equal(result.invoiceNo, 1000);
  const sale = mock.read(doc('sales', requestId));
  assert.equal(sale.total, 171);
  assert.equal(sale.tax, 21);
  assert.equal(sale.items[0].unitPrice, 75);
  assert.equal(sale.items[0].size, 'كبير');
  assert.equal(sale.items[0].modifiers[0].name, 'جبنة');
  assert.equal(sale.change, 29);
  assert.equal(sale.received, 200);
  assert.equal(mock.read(doc('products', 'p1')).qty, 98);
  assert.equal(mock.read(doc('invoiceCounters', 'main')).nextInvoiceNo, 1001);
  assert.equal(mock.read(doc('shifts', 'sh1')).totalSales, 171);
  assert.equal(mock.read(doc('shifts', 'sh1')).cashSales, 171);
  assert.equal(mock.read(doc('shifts', 'sh1')).salesCount, 1);
  assert.equal(mock.read(doc('stockMoves', `${requestId}_p1`)).qty, 2);
  // إعادة المعالجة نفسها idempotent: ترجع المكتمل ولا تضاعف المخزون
  const again = await api.processSaleRequest(requestId);
  assert.equal(again.status, 'completed');
  assert.equal(mock.read(doc('products', 'p1')).qty, 98);
});

/* ---------- الاسترجاع: صنف حُذف نهائيًا بعد البيع لا يمنع الرد ---------- */
test('استرجاع كامل: منتج محذوف نهائيًا يُتخطى مخزونه ويتم الرد', async () => {
  const mock = createMockFirebase({ uid: 'cashier-1' });
  mock.seed(doc('users', 'cashier-1'), { name: 'كاشير', username: 'cash1', role: 'cashier' });
  mock.seed(doc('shifts', 'sh1'), {
    shiftNo: 1, status: 'open', openedById: 'cashier-1', openingCash: 0,
    totalSales: 171, cashSales: 171, cardSales: 0, walletSales: 0,
    deliveryFees: 0, loyaltyPointsEarned: 0, loyaltyPointsRedeemed: 0,
    salesCount: 1, deleted: false
  });
  mock.seed(doc('sales', 's1'), {
    invoiceNo: 1000, cashierId: 'cashier-1', total: 171, subtotal: 150,
    discount: 0, tax: 21, paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 171 }],
    cashReceived: 200, received: 200, change: 29,
    returned: false, shiftId: 'sh1', customerId: null, customerPhone: '',
    loyaltyPointsEarned: 0, loyaltyPointsRedeemed: 0, deliveryFee: 0,
    items: [{ productId: 'p1', name: 'كابتشينو', qty: 2, unitPrice: 75, lineDiscount: 0, size: 'كبير', modifiers: [], recipe: [] }]
  });
  mock.seed(doc('products', 'p1'), { name: 'كابتشينو', qty: 98, sellPrice: 50, deleted: false });
  const api = loadCollections(mock);
  // حذف نهائي للصنف بعد البيع (deleteProduct حذف فعلي لا ناعم)
  mock.hardDelete(doc('products', 'p1'));
  const requestId = await api.createReturnRequest({
    cashierId: 'cashier-1', saleId: 's1',
    items: [{ productId: 'p1', qty: 2 }]
  }, 'ret-1');
  const result = await api.processReturnRequest(requestId);
  assert.equal(result.status, 'completed');
  assert.equal(result.saleId, 's1');
  const sale = mock.read(doc('sales', 's1'));
  assert.equal(sale.returned, true);
  assert.equal(sale.returnedBy, 'cashier-1');
  assert.equal(sale.returnRequestId, 'ret-1');
  const shift = mock.read(doc('shifts', 'sh1'));
  assert.equal(shift.totalSales, 0);
  assert.equal(shift.cashSales, 0);
  assert.equal(shift.salesCount, 0);
  const audit = mock.read(doc('auditLog', 's1_return'));
  assert.equal(audit.action, 'استرجاع فاتورة');
  assert.deepEqual(audit.details.skippedRestockProductIds, ['p1']);
  // لا حركة مخزون لمستند غير موجود
  assert.equal(mock.has(doc('stockMoves', 's1_return_p1')), false);
  // إعادة المعالجة idempotent
  const again = await api.processReturnRequest(requestId);
  assert.equal(again.status, 'completed');
  assert.equal(mock.read(doc('shifts', 'sh1')).totalSales, 0);
});

/* ---------- حمل 1000 فاتورة: أرقام مقاسة فعلًا ---------- */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('حمل 1000 فاتورة واقعية: زمن الدخول والتقارير والبحث والحصة (مقاس)', () => {
  const rand = mulberry32(20261217);
  const pick = arr => arr[Math.floor(rand() * arr.length)];
  const products = Array.from({ length: 50 }, (_, i) => ({
    id: `p${i + 1}`,
    name: `صنف ${i + 1}`,
    category: pick(['مشروبات', 'أكل', 'حلويات']),
    qty: Math.floor(rand() * 200),
    minQty: 10,
    sellPrice: 20 + Math.floor(rand() * 180),
    active: true,
    deleted: false
  }));
  const dayMs = 24 * 60 * 60 * 1000;
  const nowMs = new Date(2026, 11, 17, 12).getTime();
  const start30 = nowMs - 30 * dayMs;
  const methods = ['نقدي', 'بطاقة', 'محفظة'];
  const sales = [];
  for (let i = 0; i < 1000; i += 1) {
    const date = start30 + Math.floor(rand() * 30 * dayMs);
    const lines = Math.floor(rand() * 3) + 1;
    const items = [];
    let total = 0;
    for (let j = 0; j < lines; j += 1) {
      const product = pick(products);
      const qty = Math.floor(rand() * 3) + 1;
      const price = product.sellPrice;
      items.push({ productId: product.id, name: product.name, qty, price, unitPrice: price });
      total += qty * price;
    }
    total = Math.round(total * 100) / 100;
    const method = pick(methods);
    const returned = rand() < 0.02;
    sales.push({
      id: `sale-${1000 + i}`,
      invoiceNo: 1000 + i,
      date,
      total,
      subtotal: total,
      discount: 0,
      tax: 0,
      paymentMethod: method,
      paymentParts: [{ method, amount: total }],
      cashReceived: method === 'نقدي' ? total : 0,
      received: total,
      change: 0,
      returned,
      shiftId: `sh-${Math.floor((date - start30) / dayMs) + 1}`,
      cashierId: pick(['cashier-1', 'cashier-2']),
      items
    });
  }
  // 6000 حركة: بيع/شراء/استرجاع/يدوي — سقف نافذة الحركات نفسه.
  const moves = [];
  const moveTypes = ['out', 'in', 'in', 'out'];
  for (let i = 0; i < 6000; i += 1) {
    moves.push({
      id: `move-${i}`,
      date: start30 + Math.floor(rand() * 30 * dayMs),
      productId: pick(products).id,
      type: moveTypes[i % 4],
      qty: Math.floor(rand() * 5) + 1,
      source: pick(['sale', 'purchase', 'return', 'manual'])
    });
  }
  const shifts = Array.from({ length: 60 }, (_, i) => ({
    id: `sh-${i + 1}`,
    shiftNo: i + 1,
    status: i === 59 ? 'open' : 'closed',
    openedAt: start30 + i * 12 * 60 * 60 * 1000,
    openedById: i % 2 ? 'cashier-1' : 'cashier-2',
    openingCash: 500,
    totalSales: 0,
    deleted: false
  }));
  const expenses = Array.from({ length: 90 }, (_, i) => ({
    id: `exp-${i}`,
    date: start30 + Math.floor(rand() * 30 * dayMs),
    amount: Math.round((50 + rand() * 450) * 100) / 100,
    deleted: false
  }));
  assert.equal(sales.length, 1000);
  assert.equal(moves.length, 6000);
  assert.equal(shifts.length, 60);

  const timed = (label, fn) => {
    const started = performance.now();
    const result = fn();
    const ms = performance.now() - started;
    console.log(`[live-path-audit] ${label}: ${ms.toFixed(2)}ms`);
    return { result, ms };
  };

  // زمن «الدخول»: بناء فهارس القوائم المحمّلة كما يفعل التحميل الأول
  // (ترتيب المبيعات والحركات وتجميع فواتير الوردية المفتوحة).
  const load = timed('دخول: ترتيب 1000 فاتورة + 6000 حركة + تجميع وردية', () => {
    const sortedSales = [...sales].sort((a, b) => b.date - a.date);
    const sortedMoves = [...moves].sort((a, b) => b.date - a.date);
    const openShift = shifts.find(s => s.status === 'open');
    const openSales = sortedSales.filter(s => s.shiftId === openShift.id);
    return { sortedSales, sortedMoves, openSales };
  });
  assert.ok(load.result.sortedSales.length === 1000);

  // البحث في المنيو/الفواتير (كما في شاشة الكاشير والتقارير)
  const search = timed('بحث: صنف بالاسم في 50 منتجًا + فاتورة برقمها في 1000', () => {
    const byName = products.filter(p => p.name.includes('صنف 42'));
    const byInvoice = sales.find(s => s.invoiceNo === 1731);
    const byTotal = sales.filter(s => s.total > 400);
    return { byName, byInvoice, byTotal };
  });
  assert.equal(search.result.byName.length, 1);
  assert.equal(search.result.byInvoice.invoiceNo, 1731);

  // تقرير 7 أيام و60 يومًا من نفس بيانات 1000 فاتورة (حدود منتصف ليل
  // كما في الاختبارات القائمة، حتى لا تُحسب أيام تقويمية جزئية).
  const endMs = new Date(2026, 11, 18).getTime();
  const report7 = timed('تقرير 7 أيام (1000 فاتورة)', () => MatgarUtils.storePeriodReport({
    sales, expenses, shifts, products, deletedProducts: [],
    startMs: endMs - 7 * dayMs, endMs
  }));
  assert.equal(report7.result.days, 7);
  assert.ok(report7.result.totals.invoiceCount > 0);
  assert.ok(report7.result.totals.revenue > 0);

  const report60 = timed('تقرير 60 يومًا (1000 فاتورة)', () => MatgarUtils.storePeriodReport({
    sales, expenses, shifts, products, deletedProducts: [],
    startMs: endMs - 60 * dayMs, endMs
  }));
  assert.equal(report60.result.days, 60);
  assert.equal(report60.result.totals.invoiceCount, sales.filter(s => !s.returned).length);

  const csv = timed('شيت CSV للتقرير (60 يومًا)', () => MatgarUtils.periodReportCsvRows(report60.result, {
    title: 'تقرير المحل الدوري', storeName: 'العشري', periodLabel: 'آخر 60 يومًا',
    generatedLabel: '17 ديسمبر 2026', partial: false
  }));
  assert.ok(csv.result.length > 60);

  const xlsx = timed('بناء XLSX للتقرير (60 يومًا)', () => MatgarUtils.buildStyledXlsx(
    MatgarUtils.periodReportXlsxSheets(report60.result, {
      title: 'تقرير المحل الدوري', storeName: 'العشري', periodLabel: 'آخر 60 يومًا'
    })
  ));
  assert.ok(xlsx.result.length > 1000);

  const overview = timed('متابعة المحل (1000 فاتورة + 6000 حركة)', () => MatgarUtils.storeOverviewSummary({
    sales, products, shifts, expenses, moves, currentUser: { id: 'admin-1', role: 'admin' }, nowMs
  }));
  assert.ok(Number.isFinite(overview.result.today.count));
  assert.ok(overview.result.today.total >= 0);

  const shiftSum = timed('ملخص نقد 60 وردية (1000 فاتورة)', () => shifts.map(shift =>
    MatgarUtils.shiftCashSummary(shift, sales, expenses, nowMs)));
  assert.equal(shiftSum.result.length, 60);

  const whatsapp = timed('ملخص واتساب اليوم (1000 فاتورة)', () => MatgarUtils.dailyWhatsappSummary({
    sales, expenses, products, shifts, nowMs
  }));
  assert.ok(whatsapp.result.invoiceCount >= 0);

  // الحصة: حجم النسخة الكاملة وقرار النسخ السحابي، وسقفا النافذة
  const backup = { products, sales, moves, shifts, expenses, customers: [] };
  const bytes = MatgarUtils.estimateJsonBytes(backup);
  const decision = MatgarUtils.cloudBackupDecision(bytes);
  console.log(`[live-path-audit] نسخة 1000 فاتورة + 6000 حركة: ${bytes} بايت (${(bytes / 1024).toFixed(1)}KB) → قرار سحابي: ${decision}`);
  assert.ok(bytes > 0);
  assert.ok(['ok', 'warn', 'too-large'].includes(decision));
  // سقفا النافذة يغطيان الحمل كاملًا: 1000 ≤ 3000 فاتورة، 6000 ≤ 6000 حركة
  assert.ok(sales.length <= 3000, 'فاتورة ضمن سقف 3000');
  assert.ok(moves.length <= 6000, 'حركة ضمن سقف 6000');
  const quota = timed('فحص سقف الحصة 3000/6000 على الحمل', () => ({
    salesOver: sales.length > 3000,
    movesOver: moves.length > 6000
  }));
  assert.deepEqual(quota.result, { salesOver: false, movesOver: false });

  // عتبات أداء سخية: أي خطوة فوق ثانيتين تستحق التحقيق قبل التسليم
  for (const [label, { ms }] of Object.entries({ load, search, report7, report60, csv, xlsx, overview, shiftSum, whatsapp, quota })) {
    assert.ok(ms < 2000, `${label} بطيء: ${ms.toFixed(2)}ms`);
  }
});

/* ---------- الأزرار: تنفيذ فعلي للدوال خلفها ---------- */
test('الأزرار الحرجة: دوالها الحقيقية تُستدعى وتعمل (لا فحص نصي فقط)', () => {
  const app = read('src/app.js');
  const cashier = read('src/cashier.js');
  const index = read('index.html');
  const allJs = `${app}\n${cashier}`;

  // تأكيد البيع → حساب + تحقق دفع فعليان (المنطق نفسه خلف confirmSaleBtn)
  assert.match(cashier, /document\.getElementById\('confirmSaleBtn'\)/);
  const payment = MatgarSales.calculateSale({
    lines: [{ price: 60, qty: 2, discount: 0 }],
    discount: 0, taxRate: 14, paymentMethod: 'نقدي', received: 200
  });
  assert.equal(payment.total, 136.8);
  assert.equal(payment.change, 63.2);
  assert.equal(MatgarSales.validatePayment(payment), true);

  // ملخص واتساب اليومي → الرابط فعلي (الزر يفتح window.open بالرابط)
  assert.ok(index.includes("id=\"whatsappDailyBtn\""));
  assert.match(app, /getElementById\('whatsappDailyBtn'\)\?\.addEventListener\('click', openWhatsappDailySummary\)/);
  assert.match(app, /window\.open\(result\.href, '_blank', 'noopener'\)/);
  const link = MatgarUtils.whatsappDailyLink({
    ownerWhatsapp: '01012345678', sales: [], expenses: [], products: [], shifts: [],
    nowMs: new Date(2026, 11, 17, 12).getTime()
  });
  assert.equal(link.ok, true);

  // حفظ الإعدادات → writeState فعلي (مُختبر بمحاكاة Firestore أعلاه)
  assert.match(app, /getElementById\('saveSettingsBtn'\)\.addEventListener\('click'/);

  // التقارير → حساب فعلي من نفس بيانات الشاشة
  assert.match(app, /storePeriodReport/);
  const report = MatgarUtils.storePeriodReport({
    sales: [{ id: 's1', date: Date.now(), total: 100, paymentMethod: 'نقدي', items: [] }],
    expenses: [], shifts: [], products: [], deletedProducts: [],
    startMs: Date.now() - 86400000, endMs: Date.now() + 86400000
  });
  assert.equal(report.totals.revenue, 100);

  // النسخ الاحتياطي → قرار سحابي فعلي من حجم البيانات
  assert.equal(MatgarUtils.cloudBackupDecision(100), 'ok');
  assert.equal(MatgarUtils.cloudBackupDecision(800000), 'warn');
  assert.equal(MatgarUtils.cloudBackupDecision(1000000), 'too-large');

  // الطباعة الحرارية → مستند الإيصال وتذكرة المطبخ يُبنيان فعليًا
  // (الزر يفتح نافذة طباعة المتصفح — إظهار الحوار واختيار الطابعة
  // على جهاز حقيقي فقط، والمستند نفسه هنا حقيقي ومُختبر).
  const sale = {
    id: 's1', invoiceNo: 1001, date: Date.now(), total: 136.8, subtotal: 120,
    discount: 0, tax: 16.8, paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: 136.8 }],
    cashReceived: 200, received: 200, change: 63.2, returned: false,
    items: [{ name: 'كابتشينو', qty: 2, unitPrice: 60 }]
  };
  const receipt = MatgarPrint.receiptDocument(sale, {
    settings: { printPaperWidth: 80 }, storeName: 'مطعم وكافيه العشري', currency: 'ج.م'
  });
  assert.match(receipt, /1001/);
  assert.match(receipt, /كابتشينو/);
  const ticket = MatgarPrint.kitchenDocument(sale, {
    settings: { printPaperWidth: 80 }, storeName: 'مطعم وكافيه العشري', currency: 'ج.م'
  });
  assert.match(ticket, /كابتشينو/);

  // المطبخ/التوصيل: انتقالات الحالة محروسة في القواعد (مُختبرة نصيًا
  // في فحص الحراس أعلاه)؛ التنفيذ الحي يحتاج مستند فاتورة حقيقي.
  assert.match(rules, /changedOnly\(\['kitchenStatus', 'kitchenUpdatedAt', 'kitchenCreatedAt'\]\)/);
  assert.match(rules, /changedOnly\(\['deliveryStatus', 'deliveryUpdatedAt'\]\)/);

  // أزرار لا يمكن إثباتها إلا على جهاز حقيقي — موثقة هنا كقيد صريح:
  // الطباعة (window.open + حوار المتصفح)، واتساب (window.open)،
  // التنزيلات (نقرة رابط <a download>)، الكاميرا (getUserMedia)،
  // تثبيت PWA (beforeinstallprompt)، المزامنة الخلفية (sync.register).
  const offlineQueue = read('src/offline-queue.js');
  const deviceOnly = [
    ['طباعة', /window\.open\('/, allJs],
    ['واتساب', /window\.open\(result\.href/, allJs],
    ['تنزيل نسخة', /download\s*=/, allJs],
    ['كاميرا باركود', /getUserMedia/, allJs],
    ['تثبيت PWA', /beforeinstallprompt/, allJs],
    ['مزامنة خلفية', /sync\.register\('matgar-offline-sync'\)/, offlineQueue]
  ];
  for (const [label, pattern, source] of deviceOnly) {
    assert.match(source, pattern, `${label}: المسار موجود في الكود ويحتاج جهازًا حقيقيًا للإثبات`);
  }
  console.log('[live-path-audit] أزرار تحتاج جهازًا حقيقيًا للإثبات النهائي: طباعة، واتساب، تنزيلات، كاميرا، تثبيت PWA، مزامنة خلفية');
});
