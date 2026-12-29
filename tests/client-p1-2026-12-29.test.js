/* إصلاحات العميل المتوسطة/المنخفضة (بنود 10–22) — 2026-12-29 — بلا رفع.
   البنود المغطاة سابقًا (10 في 0631f1e، و12/18/19/20/21/22 في 80f0ffc)
   لا تُعاد هنا؛ هذه الاختبارات لما بقي: 11 و13 و14 و15 و16 و17
   وبقية 22 في تصدير المنتجات. كل اختبار إصلاح يفشل قبل وينجح بعد،
   على بيانات قديمة (عربي/نصي/حقول غائبة). */
process.env.TZ = 'America/Los_Angeles';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');

function loadUtils() {
  const context = { window: {}, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}
const Utils = loadUtils();

function extractFunction(src, name) {
  const start = src.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`function ${name} not found`);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (!depth) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

/* ——— Firestore وهمي صغير (نمط fix-j1j2) ——— */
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
    let limitLast = null;
    const query = {
      where(field, op, value) { filters.push([field, op, value]); return query; },
      orderBy() { return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast(n) { limitLast = n; return query; },
      doc(id) { return refFor(`${pathName}/${id || `auto-${docs.size + 1}`}`); },
      async get() {
        const prefix = `${pathName}/`;
        let found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: refFor(key).id, ref: refFor(key), exists: true, data: () => clone(data) }));
        for (const [field, op, value] of filters) {
          if (op === '==') found = found.filter(doc => String(doc.data()[field] ?? '') === String(value ?? ''));
          else if (op === 'in') found = found.filter(doc => (value || []).map(String).includes(String(doc.data()[field] ?? '')));
        }
        if (limitCount !== null) found = found.slice(0, limitCount);
        if (limitLast !== null) found = found.slice(-limitLast);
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
  firestoreFn.FieldValue = { serverTimestamp: () => ({ __serverTimestamp: true }) };
  firestoreFn.Timestamp = { fromMillis: ms => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000) }) };
  const firebase = { firestore: firestoreFn, auth: () => ({ currentUser: { uid: 'cashier1' } }) };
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

/* ——— 11: استرجاع معلّقة أوفلاين يُمنع برسالة صريحة ——— */
function resumeCtx(onLine) {
  const toasts = [];
  const order = { id: 'park1', name: 'طاولة ٣', deleted: 'false',
    createdById: 'cashier1', createdByName: 'كاشير',
    items: [{ productId: 'p1', name: 'قهوة', qty: '٢', price: '٥٠' }] };
  const context = {
    console, setTimeout, clearTimeout,
    MatgarUtils: Utils,
    COLLECTIONS_BACKEND_ENABLED: true,
    navigator: { onLine },
    currentUser: { id: 'cashier1', name: 'كاشير', role: 'cashier' },
    state: { parked: [order], settings: {} },
    saleInProgress: false,
    resumedParkedId: null,
    cart: [],
    toast: msg => toasts.push(String(msg)),
    findProduct: id => (String(id) === 'p1'
      ? { id: 'p1', name: 'قهوة', sellPrice: 50, qty: 10, active: true } : null),
    cleanMenuOptions: () => [],
    availableServingsFor: p => Number(p.qty) || 0,
    restaurantOrder: {},
    money: n => String(n),
    confirmInApp: async () => true,
    restoreRestaurantOrder: () => {},
    releaseResumedParkedClaim: () => {},
    renderParkedSection: () => {},
    renderCart: () => {},
    CustomEvent: class { constructor(type) { this.type = type; } },
    MatgarCollections: { claimParkedOrder: async () => ({ id: 'park1' }) }
  };
  context.window = context;
  context.window.MatgarOfflineQueue = { list: async () => [] };
  context.window.dispatchEvent = () => {};
  vm.createContext(context);
  vm.runInContext(extractFunction(cashierSrc, 'resumeParkedInvoice'), context);
  return { context, toasts };
}
test('11: استرجاع معلّقة أوفلاين يُرفض صراحة ولا يمس السلة (لا تمييز جهاز موثق)', async () => {
  const { context, toasts } = resumeCtx(false);
  const result = await vm.runInContext(`resumeParkedInvoice('park1')`, context);
  assert.equal(result, false, 'أوفلاين: لا استرجاع');
  assert.equal(context.cart.length, 0, 'السلة لم تُمس');
  assert.equal(context.resumedParkedId, null, 'لا ارتباط بمعلّقة');
  assert.ok(toasts.some(t => /دون اتصال|بلا اتصال/.test(t) && /لا تُسترجع|لم تُسترجع|لا يمكن/.test(t)),
    `رسالة منع صريحة، وصل: ${toasts.join(' | ')}`);
});
test('11: استرجاع معلّقة أونلاين يمر كما كان (حارس)', async () => {
  const { context } = resumeCtx(true);
  const result = await vm.runInContext(`resumeParkedInvoice('park1')`, context);
  assert.equal(result, true, 'أونلاين مع حجز ناجح: استرجاع عادي');
  assert.equal(context.cart.length, 1);
});

/* ——— 13: مقارنة أرصدة مخزنة إضافية عند حضورها ——— */
const SUMMARY = { cashSales: 200, salesTotal: 350, invoiceCount: 3,
  cardSales: 100, walletSales: 50, shiftExpenses: 20, cashReturnsOtherShift: 5 };
const STORED_CORE = { cashSales: 200, totalSales: 350, salesCount: 3 };
test('13: expensesTotal/card/wallet/cashReturnsOtherShift المخزنة تخالف المحلي فتمنع', () => {
  // cardSales المخزنة = كل غير النقدي (بطاقة+محفظة=150) كما تكتبها معاملة البيع.
  const ok = Utils.shiftStoredBalancesMatch(
    { ...STORED_CORE, cardSales: '١٥٠', walletSales: 50, expensesTotal: 20, cashReturnsOtherShift: '٥' },
    SUMMARY);
  assert.equal(ok.match, true, `قيم عربية مطابقة تمر: ${JSON.stringify(ok.mismatches)}`);
  for (const [field, value] of [['cardSales', 999], ['walletSales', 999],
      ['expensesTotal', 999], ['cashReturnsOtherShift', 999]]) {
    const check = Utils.shiftStoredBalancesMatch({ ...STORED_CORE, [field]: value }, SUMMARY);
    assert.equal(check.match, false, `${field} مخزنة مخالفة تمنع`);
    assert.ok(check.mismatches.some(m => m.field === field), `الاختلاف يسمي ${field}`);
  }
});
test('13: حقول إضافية غائبة/غير مقروءة (وردية قديمة مفتوحة) لا تمنع (حارس)', () => {
  assert.equal(Utils.shiftStoredBalancesMatch({ ...STORED_CORE }, SUMMARY).match, true,
    'غائبة: تُتخطى كما قبل (expensesTotal يُكتب عند الإغلاق فقط)');
  assert.equal(Utils.shiftStoredBalancesMatch(
    { ...STORED_CORE, cardSales: 'abc', expensesTotal: null }, SUMMARY).match, true,
    'غير مقروءة: تُتخطى لا تُصفَّر فتمنع بلا سبب');
});

/* ——— 15: resumedAtMs مستقبلية بأكثر من دقائق لا تحبس المعلّقة ——— */
test('15: حجز مستقبلي بأكثر من 5 دقائق حر، وداخل السماح يبقى حجزًا', () => {
  const now = 1800000000000;
  const future = { resumedById: 'other', resumedByName: 'زميل', resumedAtMs: now + 60 * 60000 };
  assert.equal(Utils.parkedClaimStatus(future, 'me', now).state, 'free',
    'ساعة جهاز متقدمة ساعة لا تحبس المعلّقة حتى تلحقها الساعات');
  const slight = { ...future, resumedAtMs: now + 2 * 60000 };
  assert.equal(Utils.parkedClaimStatus(slight, 'me', now).state, 'theirs',
    'انحراف دقيقتين سماح ساعة عادي');
  // قديم: resumedAtMs أرقام عربية نصية تُقرأ بقيمتها.
  const arabic = { resumedById: 'other', resumedByName: 'زميل',
    resumedAtMs: String(now - 60000).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[d]) };
  assert.equal(Utils.parkedClaimStatus(arabic, 'me', now).state, 'theirs',
    'حجز عربي حديث حجز فعلي لا حر بصمت');
});
test('15: claimParkedOrder يتجاوز حجزًا مستقبليًا بعيدًا لزميل (مستودع)', async () => {
  const fake = makeFakeFirestore({
    'stores/main/parkedOrders/order1': { id: 'order1', resumedById: 'cashier2',
      resumedByName: 'زميل', resumedAtMs: Date.now() + 60 * 60000 }
  });
  const repo = loadRepository(fake);
  const claimed = await repo.claimParkedOrder('order1', 'cashier1', 'كاشير', false);
  assert.equal(claimed.resumedById, 'cashier1', 'الحجز المستقبلي لا يمنع الكاشير');
});

/* ——— 16: limit كسري لا ينتج limit(0) ——— */
test('16: readCollection/readFiltered بحد كسري أصغر من 1 يقرآن بلا سقف لا صفرًا', async () => {
  const fake = makeFakeFirestore({
    'stores/main/products/p1': { id: 'p1', cashierId: 'cashier1' },
    'stores/main/products/p2': { id: 'p2', cashierId: 'cashier1' },
    'stores/main/products/p3': { id: 'p3', cashierId: 'other' }
  });
  const repo = loadRepository(fake);
  assert.equal((await repo.readCollection('products', 0.5)).length, 3, '0.5 لا يصبح limit(0)');
  // readFiltered غير مصدّرة — نفس حارس cap في الموضعين.
  assert.equal((repoSrc.match(/const cap = Math\.floor\(Number\(limit\)\);/g) || []).length, 2,
    'readCollection وreadFiltered بنفس الحارس');
  assert.equal((await repo.readCollection('products', 2.9)).length, 2, 'كسري فوق 1 يُقرَّب لأسفل كما كان');
});

/* ——— 17: skippedUnpriceable يظهر في لوحة التدقيق ——— */
test('17: لوحة التدقيق تعرض عدّاد السطور بلا سعر قابل للحكم', () => {
  assert.match(appSrc, /salesAudit\.skippedUnpriceable/,
    'اللوحة تقرأ skippedUnpriceable لا skippedNoMenu وحده');
  assert.match(appSrc, /بلا سعر[^<]*لم يُحكم|سطر بلا سعر/,
    'النص يسمي الفجوة للمدير');
});

/* ——— 22 بقية: تصدير المنتجات بـ isActiveFlag ——— */
test('22: تصدير المنتجات لا يستخدم active === false (نصي false مخفي)', () => {
  assert.ok(!/\.active === false/.test(appSrc),
    'لا موضع === false باقيًا في app.js — صنف active:"false" يظهر «لا»');
});

/* ——— 14: أعلام قصّ عند بلوغ السقف (منتجات/قيود مردود الكاشير) ——— */
test('14: readState يعلن قصّ المنتجات عند 5000 وقيود مردود الكاشير فوق 500', async () => {
  const seed = {
    'stores/main/users/cashier1': { id: 'cashier1', name: 'كاشير', role: 'cashier', active: true },
    'stores/main/settings/main': { storeName: 'العشري' }
  };
  for (let i = 0; i < 5000; i += 1) {
    seed[`stores/main/products/p${i}`] = { id: `p${i}`, name: `صنف ${i}`, sellPrice: 10, qty: 1 };
  }
  for (let i = 0; i < 501; i += 1) {
    seed[`stores/main/returnAdjustments/r${i}`] = { id: `r${i}`, cashierId: 'cashier1',
      returnedBy: 'other', cash: 1, total: 1, createdAt: 1700000000000 + i };
  }
  const repo = loadRepository(makeFakeFirestore(seed));
  const state = await repo.readState({ id: 'cashier1', role: 'cashier' });
  assert.equal(state.productsTruncated, true, 'بلوغ سقف 5000 منتج يُعلَن مقصوصًا لا صامتًا');
  assert.equal(state.returnAdjustmentsTruncated, true,
    'قيود الكاشير فوق 500 تُعلَن مقصوصة (كانت false ثابتة)');
});
test('14: لوحة الصحة تمرر قصّ المنتجات/التكاليف لقائمة المقصوص', () => {
  assert.match(appSrc, /productsTruncated/, 'app.js يستلم علم قصّ المنتجات');
  assert.match(appSrc, /productCostsTruncated/, 'app.js يستلم علم قصّ التكاليف');
});
