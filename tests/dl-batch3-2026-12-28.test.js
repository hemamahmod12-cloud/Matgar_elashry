/* دفعة 3 «صلح باقي الأخطاء» 2026-12-28 — سلوكي على بيانات قديمة.
   كل اختبار يفشل قبل الإصلاح وينجح بعده (ما لم يُذكر أنه إسقاط موثّق).
   البنود: 1-7، 9-33 (8 ساقط موثّق في التقرير: == null يطابق الحقل
   الغائب في Firestore، والقواعد تسمح بقراءة اليتيمة). */
process.env.TZ = 'America/Los_Angeles'; // أيام الجهاز في الاختبارات = توقيت أبو لا UTC
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');
const Schema = require(path.join(__dirname, '..', 'src/data-schema.js'));
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const rulesSrc = read('firestore.rules');

function loadUtils() {
  // setTimeout/clearTimeout كالمتصفح — withTimeout يعتمد عليهما.
  const context = { window: {}, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}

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
function stubElement(id) {
  const listeners = {};
  return {
    id, value: '', textContent: '', innerHTML: '', disabled: false, hidden: false,
    style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, getAttribute: () => null, addEventListener(t, f) { listeners[t] = f; },
    click() { if (listeners.click) return listeners.click({ target: this, preventDefault() {} }); },
    focus() {}, select() {}, querySelector: () => null, querySelectorAll: () => [],
    _listeners: listeners
  };
}
function stubDocument() {
  const elements = new Map();
  return {
    _elements: elements,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, stubElement(id));
      return elements.get(id);
    },
    querySelector: () => null, querySelectorAll: () => [], createElement: () => stubElement('x'),
    body: { appendChild() {} },
    addEventListener() {}
  };
}

/* ——— Firestore وهمي للمستودع: update على غائب يرمي not-found (كالحقيقي)،
   وعدّاد استعلامات، ورفض صلاحية اختياري على قوائم مجموعة ——— */
function makeFakeFirestore(seed, uid = 'cashier1', opts = {}) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  const queries = [];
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
      async update(data) {
        if (!docs.has(pathName)) {
          const e = new Error('NOT_FOUND: ' + pathName); e.code = 'not-found'; throw e;
        }
        applySet(ref, data, { merge: true });
      },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName) {
    let filters = [];
    let limitCount = Infinity;
    const query = {
      where(field, op, value) { filters.push([field, op, value]); return query; },
      orderBy() { return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast() { return query; },
      async get() {
        queries.push({ path: pathName, filters: filters.map(f => [f[0], f[2]]) });
        if (opts.failList && opts.failList.has(pathName)) {
          const e = new Error('PERMISSION_DENIED'); e.code = 'permission-denied'; throw e;
        }
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, op, value]) => {
            const toMs = x => (x && typeof x.toMillis === 'function') ? x.toMillis()
              : (x && typeof x === 'object' && typeof x.seconds === 'number') ? x.seconds * 1000 : x;
            const v = item.data[field];
            if (op === '==') return value === null ? (v === null || v === undefined) : v === value;
            if (op === 'in') return Array.isArray(value) && value.includes(v);
            // دفعة 3 (31): قيم Timestamp تُحوَّل لملي ثانية قبل
            // المقارنة — وإلا فشلت كل نوافذ التاريخ في المحاكاة.
            if (op === '>=') return (toMs(v) || 0) >= toMs(value);
            if (op === '<') return (toMs(v) || 0) < toMs(value);
            return true;
          }))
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
        update(ref, data) { ops.push(() => { if (!docs.has(ref.path)) throw Object.assign(new Error('NOT_FOUND'), { code: 'not-found' }); applySet(ref, data, { merge: true }); }); },
        delete(ref) { ops.push(() => docs.delete(ref.path)); },
        async commit() { ops.forEach(op => op()); }
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const tx = {
        async get(ref) { return snapshot(ref); },
        set(ref, data, options) { writes.push(() => applySet(ref, data, options)); },
        update(ref, data) { writes.push(() => { if (!docs.has(ref.path)) throw Object.assign(new Error('NOT_FOUND'), { code: 'not-found' }); applySet(ref, data, { merge: true }); }); },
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
    firebase, queries,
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
function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/users/cashier2': { name: 'كاشير2', username: 'cashier2', role: 'cashier', active: true, activeShiftId: 'shift2' },
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 2, lastShiftId: 'shift1' },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/products/tea': { name: 'شاي', qty: 50, sellPrice: 10, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/productCosts/cake': { buyPrice: 12 },
    'stores/main/productCosts/tea': { buyPrice: 4 },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0, deliveryFees: 0 },
    'stores/main/shifts/shift2': { shiftNo: 2, status: 'open', openedAt: 1, openedById: 'cashier2', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0, deliveryFees: 0 },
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

/* ——— 1: الدخول بالبريد المكتوب ——— */
test('1: كتابة بريد السجل (authEmail) بدل اسم المستخدم تُقبل لا «username-changed»', () => {
  const U = loadUtils();
  const record = { username: 'manager1', authEmail: 'manager1@matgar-elashry.app', role: 'admin', active: true };
  assert.equal(U.loginRecordDecision(record, 'manager1@matgar-elashry.app'), 'ok');
  assert.equal(U.loginRecordDecision(record, 'manager1'), 'ok');
  assert.equal(U.loginRecordDecision(record, 'other@x.com'), 'username-changed');
  assert.equal(U.loginRecordDecision({ ...record, authEmail: 'Manager1@Matgar-Elashry.App' }, 'manager1@matgar-elashry.app'), 'ok');
});
test('1: findStoreUser يجد المستخدم ببريده لا باسمه فقط', () => {
  const ctx = { state: { users: [{ id: 'u1', username: 'manager1', authEmail: 'm@x.com', role: 'admin' }] } };
  vm.createContext(ctx);
  vm.runInContext(`${extractAppFunction('normalizeUsername')}\n${extractAppFunction('findStoreUser')}`, ctx);
  assert.equal(ctx.findStoreUser('m@x.com')?.id, 'u1');
  assert.equal(ctx.findStoreUser('manager1')?.id, 'u1');
  assert.equal(ctx.findStoreUser('nobody'), undefined);
});

/* ——— 4: استعادة الجلسة تتخطى قرار الدور ——— */
test('4: استعادة جلسة لسجل بلا دور تُرفض (تسجيل خروج) لا دخول صامت', async () => {
  const src = extractAppFunction('tryRestoreAuthSession');
  const signOuts = [];
  const ctx = {
    console, setTimeout: (f) => { f(); return 1; },
    auth: {
      currentUser: { uid: 'u1', metadata: { lastSignInTime: new Date().toISOString() } },
      onAuthStateChanged(cb) { cb({ uid: 'u1', metadata: { lastSignInTime: new Date().toISOString() } }); return () => {}; },
      async signOut() { signOuts.push(1); }
    },
    state: { users: [] }, currentUser: null, currentUserFromOfflineSession: false,
    MatgarUtils: loadUtils(),
    MatgarCollections: { collection: () => ({ doc: () => ({ async get() { return { exists: true, id: 'u1', data: () => ({ username: 'x', active: true }) }; } }) }) },
    loadAll: async () => {},
    showApp: () => { ctx._shown = true; },
    isActiveUser: r => r && r.active !== false,
    withNormalizedRole: r => r,
    lastOnlineUseMs: () => Date.now(),
    OFFLINE_SESSION_TTL_MS: 7 * 24 * 3600 * 1000
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  assert.equal(await ctx.tryRestoreAuthSession(), false, 'سجل بلا role لا يُستعاد');
  assert.equal(signOuts.length, 1);
  assert.equal(ctx._shown, undefined);
});

/* ——— 5: قفل المحاولات يحسب أعطال البنية ——— */
test('5: خطأ شبكة/مهلة/no-auth/too-many-requests ليس محاولة فاشلة تُقفل', () => {
  const U = loadUtils();
  for (const code of ['auth/network-request-failed', 'no-auth', 'auth/too-many-requests']) {
    assert.equal(U.isInfraLoginError({ code }), true, code);
  }
  assert.equal(U.isInfraLoginError({ message: 'انتهت مهلة تحميل بيانات المحل' }), true);
  assert.equal(U.isInfraLoginError({ code: 'auth/wrong-password' }), false);
  assert.equal(U.isInfraLoginError({ code: 'auth/user-not-found' }), false);
  // ومسار الدخول يستخدمه فعلًا لا قائمة الأكواد المستثناة وحدها.
  assert.match(appSrc, /isInfraLoginError\(/);
});

/* ——— 7: وردية بلا تاريخ تبتلع التاريخ ——— */
test('7: وردية بلا openedAt لا تبتلع مردودات/مصروفات كل التاريخ', () => {
  const U = loadUtils();
  const dateless = { id: 's0', status: 'open' };
  const dated = { id: 's1', status: 'open', openedAt: 1000, closedAt: 2000 };
  const adj = { id: 'a1', originalShiftId: 'sX', cash: 50, createdAt: 500000 };
  const summary = U.shiftCashSummary(dateless, [], [], 600000, [dateless, dated], [adj], false);
  assert.equal(summary.cashReturnsOtherShift, 0, 'قيد قديم لا يُخصم من وردية بلا تاريخ');
  const expense = { id: 'e1', amount: 30, date: 500000 };
  assert.equal(U.expenseBelongsToShift(expense, dateless, [dateless, dated], 600000), false,
    'مصروف بلا ربط لا ينتمي لوردية بلا تاريخ');
  assert.equal(U.expenseBelongsToShift(expense, dated, [dateless, dated], 600000), false,
    'المصروف خارج نافذة الوردية المؤرخة أيضًا');
});

/* ——— 9: آخر قطعة أوفلاين تُباع مرتين إن كانت الكمية نصية ——— */
test('9: حجز طابور أوفلاين يُطرح حتى لو كانت كمية الصنف نصية عربية', () => {
  const ctx = {
    state: {
      products: [{ id: 'cake', name: 'كيك', qty: '١', sellPrice: 30 }],
      deletedProducts: []
    },
    offlineReservedCache: null,
    MatgarUtils: loadUtils(),
    refreshOfflineReservations: () => { ctx.offlineReservedCache = new Map([['cake', 1]]); }
  };
  vm.createContext(ctx);
  vm.runInContext(extractAppFunction('availableServingsFor'), ctx);
  assert.equal(ctx.availableServingsFor(ctx.state.products[0]), 0,
    'قطعة واحدة محجوزة أوفلاين من رصيد «١» = صفر متاح لا قطعة تُباع مرتين');
});

/* ——— 12/13: مصروف وردية خطأ / مصروف مدير على درج الكاشير ——— */
test('12: مصروف مربوط بوردية لكن تاريخه خارج نافذتها لا يُخصم منها', () => {
  const U = loadUtils();
  const shift = { id: 's1', status: 'open', openedAt: 1000, closedAt: 2000 };
  const out = { id: 'e1', shiftId: 's1', amount: 40, date: 99999 };
  assert.equal(U.expenseBelongsToShift(out, shift, [shift], 3000), false);
  const inside = { id: 'e2', shiftId: 's1', amount: 40, date: 1500 };
  assert.equal(U.expenseBelongsToShift(inside, shift, [shift], 3000), true);
});
test('12: مصروف بلا ربط من كاشير آخر لا ينتمي لوردية كاشير مختلف', () => {
  const U = loadUtils();
  const shift = { id: 's1', status: 'open', openedAt: 1000, closedAt: 2000, openedById: 'cashier1' };
  const other = { id: 'e1', amount: 40, date: 1500, byUserId: 'cashier2' };
  assert.equal(U.expenseBelongsToShift(other, shift, [shift], 3000), false);
  const legacy = { id: 'e2', amount: 40, date: 1500 };
  assert.equal(U.expenseBelongsToShift(legacy, shift, [shift], 3000), true, 'قديم بلا منشئ يبقى كما كان');
});
test('13: مصروف مدير بلا وردية لا يُربط بالوردية المفتوحة الوحيدة (درج الكاشير)', () => {
  const U = loadUtils();
  const shifts = [{ id: 's1', status: 'open', openedById: 'cashier1' }];
  assert.equal(U.expenseShiftIdFor(shifts, 'admin1', 'admin'), '');
  assert.equal(U.expenseShiftIdFor(shifts, 'cashier1', 'cashier'), 's1', 'كاشير على ورديته كما كان');
  assert.equal(U.expenseShiftIdFor(shifts, 'cashier2', 'cashier'), '', 'كاشير بلا وردية لا يأخذ وردية زميله');
});

/* ——— 14: قيود مردود فاسدة تُخصم بلا تحقق ——— */
test('14: قيد محذوف/سالب/فوق الإجمالي/مكرر لا يُخصم من متوقع الدرج', () => {
  const U = loadUtils();
  const shift = { id: 's1', status: 'open', openedAt: 1000, closedAt: 9000 };
  const adjs = [
    { id: 'a1', saleId: 'sale1', originalShiftId: 's0', cash: 20, total: 20, createdAt: 2000 },
    { id: 'a2', saleId: 'sale1', originalShiftId: 's0', cash: 20, total: 20, createdAt: 2000 },
    { id: 'a3', saleId: 'sale2', originalShiftId: 's0', cash: 30, total: 30, createdAt: 2000, deleted: true },
    { id: 'a4', saleId: 'sale3', originalShiftId: 's0', cash: -5, total: 10, createdAt: 2000 },
    { id: 'a5', saleId: 'sale4', originalShiftId: 's0', cash: 99, total: 10, createdAt: 2000 },
    { id: 'a6', saleId: 'sale5', originalShiftId: 's1', cash: 7, total: 7, createdAt: 2000 }
  ];
  const summary = U.shiftCashSummary(shift, [], [], 9000, [shift], adjs, false);
  assert.equal(summary.cashReturnsOtherShift, 20, 'صحيح واحد فقط (20) يُخصم');
});
test('14: التقرير الدوري يتجاهل القيود الفاسدة في عدّها وإجماليها', () => {
  const U = loadUtils();
  const data = {
    sales: [], expenses: [], shifts: [], products: [], productCosts: [],
    returnAdjustments: [
      { id: 'a1', saleId: 'sale1', originalShiftId: 's0', cash: 20, total: 20, createdAt: 2000 },
      { id: 'a2', saleId: 'sale1', originalShiftId: 's0', cash: 20, total: 20, createdAt: 2000 },
      { id: 'a3', saleId: 'sale2', originalShiftId: 's0', cash: -5, total: 10, createdAt: 2000 },
      { id: 'a4', saleId: 'sale3', originalShiftId: 's0', cash: 30, total: 30, createdAt: 2000, deleted: 'true' }
    ],
    returnAdjustmentsTruncated: false,
    startMs: 0, endMs: 9000
  };
  const report = U.storePeriodReport(data);
  assert.equal(report.returnAdjustments.count, 1);
  assert.equal(report.returnAdjustments.cash, 20);
});

/* ——— 16: هامش ربح خطأ عند بيع نفس الصنف بحجمين ——— */
test('16: لقطة تكلفة بفهرس السطر: حجمان لنفس الصنف بتكلفتين مختلفتين', () => {
  const U = loadUtils();
  const data = {
    sales: [{
      id: 'sale1', date: 1000, total: 100, discount: 0, tax: 0, deliveryFee: 0,
      items: [
        { productId: 'cake', price: 40, qty: 1 },
        { productId: 'cake', price: 60, qty: 1 }
      ]
    }],
    expenses: [], shifts: [], products: [{ id: 'cake', name: 'كيك' }], productCosts: [],
    saleCosts: [{ saleId: 'sale1', lines: [
      { productId: 'cake', unitCost: 10 },
      { productId: 'cake', unitCost: 50 }
    ] }],
    startMs: 0, endMs: 9000
  };
  const report = U.storePeriodReport(data);
  assert.equal(report.totals.margin, 40, 'هامش = (40-10)+(60-50)');
});

/* ——— 17: كاش التقرير الدوري لا يرى saleCosts ——— */
test('17: وصول لقطة تكلفة بعد البيع يغيّر بصمة التقرير', () => {
  const U = loadUtils();
  const base = {
    sales: [{ id: 's1', date: 1000, total: 50, items: [{ productId: 'cake', price: 50, qty: 1 }] }],
    expenses: [], shifts: [], products: [], productCosts: []
  };
  const before = U.periodReportFingerprint({ ...base, saleCosts: [] });
  const after = U.periodReportFingerprint({
    ...base, saleCosts: [{ saleId: 's1', lines: [{ productId: 'cake', unitCost: 12 }] }]
  });
  assert.notEqual(before, after);
});

/* ——— 19: كميات/تكاليف عربية تُصفَّر ——— */
test('19: تكلفة عربية «١٢» تُقرأ لا تُصفَّر في العرض والهامش', () => {
  const U = loadUtils();
  assert.equal(U.costValueOf([{ id: 'cake', buyPrice: '١٢' }], 'cake'), 12);
  assert.equal(U.saleItemUnitCost({ productId: 'cake', buyPrice: '١٢' }, []), 12);
  assert.equal(U.saleItemUnitCost({ productId: 'cake', buyPrice: '12.5' }, []), 12.5);
});
test('19: كمية استرجاع عربية «١.٥» تُجمع لا تُصفَّر', () => {
  const ctx = { MatgarUtils: loadUtils(), findProduct: () => null, saleItemName: i => i.name || '' };
  vm.createContext(ctx);
  vm.runInContext(extractAppFunction('returnGroupsOf'), ctx);
  const groups = ctx.returnGroupsOf([{ productId: 'cake', qty: '١.٥', name: 'كيك' }]);
  assert.equal(groups.get('cake').qty, 1.5);
});

/* ——— 23: هوية طرف الدفتر بالاسم الحر فقط ——— */
test('23: مورّدان بنفس الاسم بمعرّفين مختلفين لا يندمجان؛ وإعادة التسمية لا تقسم', () => {
  const U = loadUtils();
  const moves = [
    { kind: 'supplier-debt', partyId: 'sup-a', partyName: 'مورد', amount: 100 },
    { kind: 'supplier-debt', partyId: 'sup-b', partyName: 'مورد', amount: 50 },
    { kind: 'supplier-payment', partyId: 'sup-a', partyName: 'مورد جديد', amount: 40 }
  ];
  const b = U.ledgerBalances(moves);
  assert.equal(Object.keys(b.suppliers).length, 2, 'طرفان منفصلان رغم تطابق الاسم');
  assert.equal(b.totalSupplierDebt, 110);
  const renamed = U.ledgerBalances([
    { kind: 'supplier-debt', partyId: 'sup-a', partyName: 'قديم', amount: 100 },
    { kind: 'supplier-debt', partyId: 'sup-a', partyName: 'جديد', amount: 50 }
  ]);
  assert.equal(Object.keys(renamed.suppliers).length, 1, 'نفس المعرّف باسمين = طرف واحد');
});

/* ——— 26: تنبيه الصلاحية: خامات مخفية + يوم الجهاز ——— */
test('26: daysToExpiry بيوم القاهرة لا الجهاز (01:00 لوس أنجلوس 29 = 11:00 القاهرة 29)', () => {
  const U = loadUtils();
  const now = new Date('2026-12-29T01:00:00-08:00');
  assert.equal(U.daysToExpiry('2026-12-29', now), 0, 'في القاهرة اليوم هو 29 فالصلاحية اليوم لا أمس');
  assert.equal(U.daysToExpiry('2026-12-30', now), 1);
  assert.equal(U.daysToExpiry('نص فاسد', now), null);
});
test('26: تنبيه الصلاحية يشمل خامة مخفية مكوّن وصفة', () => {
  const U = loadUtils();
  const products = [
    { id: 'flour', name: 'دقيق', active: 'false', qty: 5, expiryDate: '2026-12-30' },
    { id: 'cake', name: 'كيك', active: true, qty: 5, recipe: [{ productId: 'flour', qty: 1 }] }
  ];
  const alerts = U.expiryAlertProducts(products, new Date('2026-12-28T12:00:00+02:00'));
  assert.ok(alerts.some(p => p.id === 'flour'), 'خامة مخفية في وصفة تُنبَّه');
});

/* ——— 30: active:' 0 ' يُبعث نشطًا ويُكتب true ——— */
test('30: isFalseFlag تقصّ « 0 » و« false » معًا', () => {
  const U = loadUtils();
  assert.equal(U.isFalseFlag(' 0 '), true);
  assert.equal(U.isFalseFlag(' false '), true);
  assert.equal(U.isFalseFlag('0'), true);
  assert.equal(U.isFalseFlag('1'), false);
  assert.equal(U.isFalseFlag(' 1 '), false);
});

/* ——— 6: مرتجع أمس قد لا يظهر لكاشير اليوم ——— */
test('6: قيد مردود بائع الأمس الذي استرجعه كاشير اليوم يظهر له عند الدخول', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/returnAdjustments/adj1': {
      saleId: 'sale1', invoiceNo: 1001, originalShiftId: 'shift1',
      cashierId: 'cashier1', returnedBy: 'cashier2', cash: 30, total: 30, createdAt: 2000
    },
    'stores/main/returnAdjustments/adj2': {
      saleId: 'sale2', invoiceNo: 1002, originalShiftId: 'shift1',
      cashierId: 'cashier1', returnedBy: 'cashier1', cash: 10, total: 10, createdAt: 2000
    }
  }), 'cashier2');
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'cashier2', role: 'cashier' });
  const ids = (state.returnAdjustments || []).map(a => a.id);
  assert.ok(ids.includes('adj1'), 'قيد استرجعه أنا يظهر لي وإن كان البائع غيري');
  assert.ok(!ids.includes('adj2'), 'قيد غيري لا يظهر لي');
});

/* ——— 10: منتج active:'false' يُباع ——— */
test('10: بيع منتج active نصي «false» يُرفض في المعاملة', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: 'false', sizes: [], modifiers: [] }
  }), 'cashier1');
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }], 30), 'op-inactive');
  await assert.rejects(repo.processSaleRequest('op-inactive'), /غير متاح للبيع/);
  assert.equal(fake.get('products', 'cake').qty, 10, 'المخزون لم يُخصم');
});
test('10: بيع منتج active نصي «0» يُرفض أيضًا', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: '0', sizes: [], modifiers: [] }
  }), 'cashier1');
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }], 30), 'op-inactive0');
  await assert.rejects(repo.processSaleRequest('op-inactive0'), /غير متاح للبيع/);
});

/* ——— 11: مرتجع عربي/كسري يفشل بلا سبب ——— */
test('11: استرجاع فاتورة مباعة بكمية عربية «١.٥» ينجح ويعيد المخزون', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/saleRequests/op-ar': {
      cashierId: 'cashier1', status: 'pending', shiftId: 'shift1',
      items: [{ productId: 'tea', qty: '١.٥', size: '', modifiers: [], lineDiscount: 0 }],
      subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي',
      received: 15, cashReceived: 15,
      restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
      customer: { name: '', phone: '', address: '' }
    }
  }), 'cashier1');
  const repo = loadRepository(fake);
  const result = await repo.processSaleRequest('op-ar');
  assert.equal(fake.get('products', 'tea').qty, 48.5, 'بيع 1.5 من 50');
  const requestId = await repo.createReturnRequest({
    cashierId: 'cashier1', saleId: result.saleId,
    items: [{ productId: 'tea', qty: '١.٥' }]
  }, 'return_ar');
  const processed = await repo.processReturnRequest(requestId);
  assert.equal(processed.status, 'completed', 'الاسترجاع العربي الكسري يكتمل');
  assert.equal(fake.get('products', 'tea').qty, 50, 'المخزون عاد كاملًا');
});
test('11: فشل استرجاع يُظهر السبب المحدد لا «تأكد من الاتصال» وحدها', () => {
  // المسار المستودعي أعلاه ينجح أصلًا (أُصلح في دفعة 2)؛ الباقي رسالة الواجهة.
  const start = appSrc.indexOf("toast('تعذر استرجاع الفاتورة");
  assert.ok(start >= 0, 'رسالة الفشل موجودة');
  const block = appSrc.slice(Math.max(0, start - 600), start + 200);
  assert.match(block, /describeFirestoreError|e\.message/, 'السبب المحدد يظهر مع الرسالة العامة');
});

/* ——— 15: تأكيد رصيد المحفظة غير مفروض (خادميًا) ——— */
test('15: معاملة البيع ترفض جزء محفظة بلا walletBalanceVerified', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/saleRequests/op-wallet': {
      cashierId: 'cashier1', status: 'pending', shiftId: 'shift1',
      items: [{ productId: 'tea', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'محفظة',
      paymentParts: [{ method: 'محفظة', amount: 10 }],
      received: 10, cashReceived: 0, walletBalance: 50,
      restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
      customer: { name: '', phone: '', address: '' }
    }
  }), 'cashier1');
  const repo = loadRepository(fake);
  await assert.rejects(repo.processSaleRequest('op-wallet'), /unverified-wallet-balance|غير موثَّق/);
  assert.equal(fake.get('products', 'tea').qty, 50, 'لم يُبع شيء');
});
test('15: جزء محفظة موثَّق يمر، ولقطة أوفلاين قديمة بلا الحقل تُزامَن', async () => {
  const base = {
    cashierId: 'cashier1', status: 'pending', shiftId: 'shift1',
    items: [{ productId: 'tea', qty: 1, size: '', modifiers: [], lineDiscount: 0 }],
    subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'محفظة',
    paymentParts: [{ method: 'محفظة', amount: 10 }],
    received: 10, cashReceived: 0, walletBalance: 50,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
    customer: { name: '', phone: '', address: '' }
  };
  const fake = makeFakeFirestore(seedStore({
    'stores/main/saleRequests/op-wallet-ok': { ...base, walletBalanceVerified: true }
  }), 'cashier1');
  const repo = loadRepository(fake);
  const result = await repo.processSaleRequest('op-wallet-ok');
  assert.equal(result.status, 'completed');
  const fake2 = makeFakeFirestore(seedStore({
    // لقطة أوفلاين قديمة: سطورها مسعّرة (unitPrice) كما في الإنتاج.
    'stores/main/saleRequests/op-wallet-old': { ...base, offlineSnapshot: { items: [{ productId: 'tea', qty: 1, size: '', modifiers: [], lineDiscount: 0, unitPrice: 10 }], taxRate: 0, soldAtMs: Date.now() } }
  }), 'cashier1');
  const repo2 = loadRepository(fake2);
  const result2 = await repo2.processSaleRequest('op-wallet-old');
  assert.equal(result2.status, 'completed', 'لقطة أوفلاين قديمة مدفوعة لا تُقتل');
});

/* ——— 21: بحث كاشير عن عميل جديد يفشل بصلاحية بدل «عميل جديد» ——— */
test('21: رفض صلاحية على قراءة قائمة العملاء = عميل غير موجود لا خطأ', async () => {
  const fake = makeFakeFirestore(seedStore({}), 'cashier1',
    { failList: new Set(['stores/main/customers']) });
  const repo = loadRepository(fake);
  assert.equal(await repo.getCustomerByPhone('01001234567'), null);
});

/* ——— 22: أرشفة/استعادة عميل بمعرّف غير مطبَّع تفشل ——— */
test('22: أرشفة عميل بمعرّف خام (« 0100… ») تنجح رغم غياب المطبَّع', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/customers/ 01001234567 ': { name: 'عميل', phone: '01001234567', ordersCount: 1, totalSpent: 50 }
  }), 'admin1');
  const repo = loadRepository(fake);
  assert.equal(await repo.archiveCustomer(' 01001234567 '), true);
  assert.equal(fake.get('customers', ' 01001234567 ').deleted, true);
});
test('22: أرشفة عميل غير موجود أصلًا ترفض برسالة صريحة', async () => {
  const fake = makeFakeFirestore(seedStore({}), 'admin1');
  const repo = loadRepository(fake);
  await assert.rejects(repo.archiveCustomer('01009998877'), /غير موجود/);
});

/* ——— 24: تعديل أمر شراء بعد استلام جزئي بلا أثر دفتري ——— */
test('24: رفع سعر سطر مستلم جزئيًا يسجّل حركة تصحيح دين مورد بالفرق', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/purchaseOrders/po1': {
      supplierId: 'sup1', supplierName: 'مورد', status: 'partial',
      items: [{ productId: 'tea', name: 'شاي', qty: 10, unitCost: 4, receivedQty: 4 }],
      totalCost: 40, createdBy: 'admin1'
    },
    'stores/main/suppliers/sup1': { name: 'مورد' },
    'stores/main/ledgerMoves/m1': { kind: 'supplier-debt', partyId: 'sup1', partyName: 'مورد', amount: 16, relatedId: 'po1', createdBy: 'admin1', createdAt: 1 }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.savePurchaseOrder({
    id: 'po1', supplierId: 'sup1', supplierName: 'مورد',
    items: [{ productId: 'tea', qty: 10, unitCost: 6 }]
  });
  const moves = fake.all('ledgerMoves');
  const fix = moves.find(m => m.relatedType === 'purchase-price-correction' && m.relatedId === 'po1');
  assert.ok(fix, 'حركة تصحيح موجودة');
  assert.equal(fix.kind, 'supplier-debt');
  assert.equal(fix.amount, 8, '4 مستلمة × فرق 2');
});

/* ——— 31: قراءات دخول المدير عند السقوف وازدواج استعلامات ——— */
test('31: دخول المدير لا يطلق استعلامات تشغيلية (مطبخ/توصيل/قديم) — من المبيعات المحمّلة', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/sale1': {
      invoiceNo: 1001, cashierId: 'cashier1', cashierName: 'كاشير',
      items: [{ productId: 'tea', qty: 1, price: 10 }], total: 10, paymentMethod: 'نقدي',
      received: 10, shiftId: 'shift1', date: Date.now(), createdAt: Date.now(),
      kitchenStatus: 'new', restaurantOrder: { orderType: 'dine_in' }
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'admin1', role: 'admin' });
  const operationalQueries = fake.queries.filter(q =>
    q.path === 'stores/main/sales' && q.filters.some(([f]) =>
      f === 'returned' || f === 'deliveryStatus' || f === 'restaurantOrder.orderType'));
  assert.equal(operationalQueries.length, 0, 'لا استعلام تشغيلي منفصل للمدير');
  assert.ok((state.operationalSales || []).some(s => s.id === 'sale1'),
    'طلب المطبخ المفتوح يصل من مبيعات النافذة نفسها');
});
test('31: استعلام فواتير صاحبها الأصلي لا يتكرر عند جلب مبيعات وردية مفتوحة', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/shifts/shift1': {
      shiftNo: 1, status: 'open', openedAt: Date.now() - 100000, openedById: 'cashier1',
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0,
      walletSales: 0, salesCount: 5, deliveryFees: 0
    }
  }), 'cashier1');
  const repo = loadRepository(fake);
  await repo.readState({ id: 'cashier1', role: 'cashier' });
  const originalQueries = fake.queries.filter(q =>
    q.path === 'stores/main/sales' && q.filters.some(([f, v]) => f === 'originalCashierId' && v === 'cashier1'));
  assert.ok(originalQueries.length <= 1, `استعلام واحد فقط لا ${originalQueries.length}`);
});

/* ——— 32: إجمالي نصي بفواصل يُمحى عند أول بيع ——— */
test('32: إجمالي وردية نصي «1,000» لا يُصفَّر عند أول بيع', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/shifts/shift1': {
      shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0,
      deleted: false, totalSales: '1,000', cashSales: '1,000', cardSales: 0, walletSales: 0,
      salesCount: 0, deliveryFees: 0
    }
  }), 'cashier1');
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 1, size: '', modifiers: [], lineDiscount: 0 }], 30), 'op-comma');
  await repo.processSaleRequest('op-comma');
  assert.equal(fake.get('shifts', 'shift1').totalSales, 1030, '1000 القديمة + 30 الجديدة');
});
test('32: قواعد oldNumString تقرأ «1,000» و«١٬٠٠٠» كما يقرؤها العميل', () => {
  assert.match(rulesSrc, /replace\(',', ''\)/);
  assert.match(rulesSrc, /replace\('٬', ''\)/);
});

/* ——— 18: تقرير الشاشة العلوي بيوم الجهاز وبلا لقطة وNumber() ——— */
test('18: «اليوم» في التقرير بيوم القاهرة لا منتصف ليل الجهاز', () => {
  const ctx = { currentRange: 'today', MatgarUtils: loadUtils() };
  vm.createContext(ctx);
  vm.runInContext(extractAppFunction('rangeStart'), ctx);
  const now = Date.now();
  const got = ctx.rangeStart();
  const cairoStart = ctx.MatgarUtils.cairoDayStartMs(now);
  assert.ok(Math.abs(got - cairoStart) < 2000, 'بداية اليوم = بداية يوم القاهرة');
});
test('18: ملخص اليوم (storeOverviewSummary) يمرّر قيود المردود لمحاسبة الدرج', () => {
  const U = loadUtils();
  const nowMs = Date.parse('2026-12-28T12:00:00+02:00');
  const data = {
    sales: [{ id: 's1', cashierId: 'admin1', date: nowMs, total: 100, paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: 100 }], shiftId: 'sh1' }],
    expenses: [], currentUser: { id: 'admin1', role: 'admin' }, nowMs,
    shifts: [{ id: 'sh1', status: 'open', openedAt: nowMs - 3600000, openedById: 'admin1', openingCash: 0 }],
    returnAdjustments: [{ id: 'a1', saleId: 'old', originalShiftId: 'sh0', cash: 40, total: 40, createdAt: nowMs - 1000 }]
  };
  const summary = U.storeOverviewSummary(data);
  assert.ok(summary.shift, 'يوجد ملخص وردية');
  assert.equal(summary.shift.cashReturnsOtherShift, 40, 'مردود أمس يُخصم من متوقع الدرج في الملخص');
});

/* ——— 20: حركة مخزون يدوية على رصيد «٥٠» تكتب 5 بدل 55 ——— */
test('20: حركة وارد 5 على رصيد نصي عربي «٥٠» = 55 لا 5 (المسار المحلي)', async () => {
  // استخراج مستمع زر فتح حركة المخزون كاملًا وتشغيله بواجهة وهمية.
  const start = appSrc.indexOf("document.getElementById('openMoveBtn').addEventListener('click'");
  assert.ok(start >= 0);
  let i = appSrc.indexOf('{', appSrc.indexOf('=>', start));
  let depth = 0;
  for (; i < appSrc.length; i += 1) {
    if (appSrc[i] === '{') depth += 1;
    else if (appSrc[i] === '}') { depth -= 1; if (!depth) break; }
  }
  const listenerSrc = appSrc.slice(start, i + 2); // +2: «)» بعد «}» السهم
  const doc = stubDocument();
  const product = { id: 'rice', name: 'أرز', qty: '٥٠', unit: 'كجم' };
  const ctx = {
    console, document: doc, MatgarUtils: loadUtils(),
    state: { products: [product], moves: [], settings: {} },
    currentUser: { id: 'admin1', role: 'admin' },
    COLLECTIONS_BACKEND_ENABLED: false,
    findProduct: () => product,
    openModal: (html) => { ctx._modal = html; },
    openBarcodeScanner: () => {},
    closeModal: () => {},
    logAudit: () => {},
    toast: () => {},
    requireCloudForSensitiveWrite: () => true,
    debounce: f => f, // البحث في المستمع يستخدم debounce
    save: async () => true,
    renderStockView: () => {}, renderPosList: () => {}, renderProdMgmt: () => {}, renderReports: () => {},
    uid: () => 'm1', esc: s => String(s ?? ''), fmtDateShort: () => '',
    firebase: { firestore: { FieldValue: { serverTimestamp: () => ({ __ts: true }) } } },
    db: null, MatgarCollections: null
  };
  vm.createContext(ctx);
  vm.runInContext(listenerSrc, ctx);
  doc.getElementById('openMoveBtn').click();
  doc.getElementById('m_prod_id').value = 'rice';
  doc.getElementById('m_type').value = 'in';
  doc.getElementById('m_qty').value = '5';
  doc.getElementById('m_reason').value = 'توريد';
  await doc.getElementById('saveMoveBtn').click();
  assert.equal(product.qty, 55, '٥٠ + 5 = 55');
});

/* ——— 25: النسخة الأسبوعية Excel لا تُستعاد ولا تحمل الدفتر ——— */
test('25: النسخة الأسبوعية تنزّل JSON القابل للاستعادة (لا Excel وحده)', async () => {
  const ctx = {
    console,
    buildFullBackupPayload: async () => ({ complete: true, partial: false, sales: [], ledgerMoves: [] }),
    downloadBackupFile: () => { ctx._xlsx = true; return 10; },
    downloadBackupJsonFile: (b) => { ctx._json = b; return 20; },
    recordWeeklyBackupSuccess: () => { ctx._recorded = true; },
    recordHealthError: () => {},
    recordHealthSuccess: () => {},
    saveWeeklyBackupState: () => {}
  };
  vm.createContext(ctx);
  vm.runInContext(extractAppFunction('runWeeklyBackupDownload'), ctx);
  assert.equal(await ctx.runWeeklyBackupDownload(), 'ok');
  assert.ok(ctx._json, 'ملف JSON للاستعادة نُزّل');
  assert.equal(ctx._xlsx, undefined, 'لا Excel وحده كنسخة أسبوعية');
  assert.ok(ctx._recorded, 'سُجّل النجاح بعد تنزيل القابل للاستعادة');
});
test('25: ملف Excel للمراجعة يحمل ورقة دفتر', () => {
  const U = loadUtils();
  const sheets = U.backupXlsxSheets({
    sales: [], products: [], moves: [], shifts: [], expenses: [], customers: [],
    ledgerMoves: [{ kind: 'supplier-debt', partyName: 'مورد', amount: 100, createdAt: 1 }]
  }, {});
  const names = sheets.map(s => s.title || s.name || '');
  assert.ok(names.some(n => String(n).includes('دفتر')), `ورقة دفتر ضمن: ${names.join('، ')}`);
});

/* ——— 27: حجب نافذة الطباعة يرمي ReferenceError ——— */
test('27: حجب نافذة الطباعة يُعيد true (نية محفوظة) لا ReferenceError', () => {
  const harness = createCashier({
    extract: ['queueBlockedPrint'],
    currentUser: { id: 'cashier-1', name: 'كاشير', role: 'cashier' },
    state: { products: [], deletedProducts: [], sales: [], moves: [], shifts: [], settings: { taxRate: 0 } },
    extra: [`
      window.MatgarPrint = { queuePrintIntent: () => ({ id: 'intent-1' }) };
      MatgarPrint = window.MatgarPrint; // المتصفح: window هي العامة
      function toast() {}
      function renderPendingPrintSection() {}
    `]
  });
  assert.equal(harness.api.queueBlockedPrint({ id: 'sale1' }, 'kitchen'), true);
});

/* ——— 28: باركود سريع + Enter خلال 150ms قد لا يضيف الصنف ——— */
test('28: Enter يقرأ قيمة الحقل الحية لا posSearchTerm القديم', () => {
  const start = cashierSrc.indexOf("document.getElementById('posSearch').addEventListener('keydown'");
  assert.ok(start >= 0);
  let i = cashierSrc.indexOf('{', cashierSrc.indexOf('=>', start));
  let depth = 0;
  for (; i < cashierSrc.length; i += 1) {
    if (cashierSrc[i] === '{') depth += 1;
    else if (cashierSrc[i] === '}') { depth -= 1; if (!depth) break; }
  }
  const listenerSrc = cashierSrc.slice(start, i + 2); // +2: «)» بعد «}» السهم
  const doc = stubDocument();
  const added = [];
  const ctx = {
    console, document: doc, MatgarUtils: loadUtils(), window: {},
    posSearchTerm: 'قديم', posRenderLimit: 60,
    currentUser: { id: 'c1', role: 'cashier' },
    activeProducts: () => [{ id: 'tea', name: 'شاي', barcode: '6221001001001' }],
    addToCart: p => added.push(p.id),
    barcodeSuccessFeedback: () => {},
    renderPosList: () => {}
  };
  vm.createContext(ctx);
  vm.runInContext(listenerSrc, ctx);
  const field = doc.getElementById('posSearch');
  field.value = '6221001001001';
  field._listeners.keydown({ key: 'Enter', target: field });
  assert.deepEqual(added, ['tea'], 'الباركود المكتوب قبل 150ms يُضاف رغم قدم posSearchTerm');
});

/* ——— 29: التطبيع الشامل يحذف هاش مستخدم قديم وحيد بلا Auth ——— */
test('29: مستخدم قديم وحيد بلا Auth يحتفظ بهاشه مع ملاحظة؛ ومن له Auth يُحذف هاشه', () => {
  const NOW = 1766000000000;
  const users = [
    { id: 'legacy1', username: 'old', role: 'cashier', passwordHash: 'abc123', password: 'xyz' },
    { id: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaa', username: 'withauth', role: 'cashier', authEmail: 'w@x.com', passwordHash: 'dead' }
  ];
  const { report, patches } = Schema.normalizeAll({ users }, { now: NOW, adminUid: 'admin1' });
  // patches مصفوفة {collection, id, patch} — تُطبَّق على النسخة الأصلية.
  const byId = id => {
    const doc = users.find(u => u.id === id);
    const entry = patches.find(p => p.collection === 'users' && p.id === id);
    if (!entry) return { data: { ...doc } };
    const data = { ...doc };
    Object.entries(entry.patch).forEach(([f, v]) => {
      if (v === Schema.DELETE_FIELD) delete data[f]; else data[f] = v;
    });
    return { data };
  };
  assert.equal(byId('legacy1').data.passwordHash, 'abc123', 'بلا Auth: الهاش هو الاعتماد الوحيد فيُحفظ');
  assert.ok(!('passwordHash' in byId('aaaaaaaaaaaaaaaaaaaaaaaaaaaa').data), 'مع Auth: الهاش يُحذف');
  assert.ok((report.collections.users.unfixable || []).some(u => u.id === 'legacy1'),
    'الحالة تُبلَّغ كغير قابلة للإصلاح الصامت');
});

/* ——— 33: زر اللغة ميت للعربية + مخفي على الهاتف ——— */
test('33: اختيار «ar» المحلي يغلب إعداد ترحيب إنجليزي', () => {
  const store = new Map([['matgarWelcomeLanguage', 'ar']]);
  const ctx = {
    localStorage: { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, v) },
    state: { settings: { welcomeLanguage: 'en' } }
  };
  vm.createContext(ctx);
  vm.runInContext(extractAppFunction('getWelcomeLanguage'), ctx);
  assert.equal(ctx.getWelcomeLanguage(), 'ar');
  store.set('matgarWelcomeLanguage', 'en');
  assert.equal(ctx.getWelcomeLanguage(), 'en');
  store.delete('matgarWelcomeLanguage');
  assert.equal(ctx.getWelcomeLanguage(), 'en', 'بلا اختيار محلي يبقى إعداد المدير');
});
test('33: زر اللغة غير مخفي على الهاتف', () => {
  const css = read('style.css');
  assert.doesNotMatch(css, /#platformLangBtn\s*\{\s*display:\s*none/);
});

/* ——— 2: خريطة أسماء/بريد المستخدمين تُنشر في الصفحة العامة ——— */
// مُتخطَّى مؤقتًا: تغيير workflow لا يُدفع بتوكن OAuth بلا نطاق
// workflow (رفض GitHub «without workflow scope») — يُطبَّق عبر
// محرر الويب، ثم يُعاد test.skip إلى test. التغيير جاهز في
// الالتزام اللاحق المحلي (البندان 2-3).
test.skip('2: نشر الصفحات لا يولّد ولا يضمّن خريطة أسماء/بريد المستخدمين', () => {
  const workflow = read('.github/workflows/deploy-pages.yml');
  assert.doesNotMatch(workflow, /generate-auth-aliases/);
  assert.doesNotMatch(workflow, /__MATGAR_AUTH_ALIASES__/);
  assert.doesNotMatch(workflow, /auth-aliases\.json/);
  assert.doesNotMatch(workflow, /FIREBASE_SERVICE_ACCOUNT/);
});

/* ——— 3: نشر القواعد غير مربوط بنجاح المحاكي ——— */
// مُتخطَّى مؤقتًا لنفس سبب البند 2 (توكن بلا نطاق workflow).
test.skip('3: نشر القواعد ينتظر وظيفة محاكي خضراء', () => {
  const workflow = read('.github/workflows/deploy-firestore-rules.yml');
  assert.match(workflow, /needs:\s*\[?[^\n]*emulator/);
  assert.match(workflow, /firestore-rules-emulator|emulator/i);
  assert.match(workflow, /firebase emulators:exec/);
});
