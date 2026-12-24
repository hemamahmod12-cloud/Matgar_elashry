/* v59 — عيوب الأنواع النصية/التواريخ/الدور (5–7، 9، 10، 13، 14):
   كل إصلاح مثبت هنا على بيانات قديمة/ناقصة/خاطئة النوع، بلا محاكي
   قواعد Firestore محليًا: القواعد تُحاكى بمرايا دقيقة لشروطها على
   حمولات العميل الحقيقية (نمط legacy-missing-fields.test.js)،
   والعميل يُختبر بمستودع وهمي. محاكي GitHub هو الحكم التنفيذي
   للقواعد لاحقًا.
   5) returned نصي: 'false' ليست مرتجعة و'true' مرتجعة في كل مكان.
   6) deleted/active نصيان: محذوف نصيًا لا يدخل المصروفات/المنيو،
      وموقوف active:'false' لا يمر من accountActive/isActiveUser.
   7) تواريخ Timestamp في حساب الوردية + قراءة الورديات/المصروفات
      بـ withDate في readState.
   9) entryFor: deleted:'true' يبقى محذوفًا وactive:'false' يبقى
      مخفيًا بدل قلبهما.
   10) فحص الدور في العميل + إغلاق مدير لوردية مالكها بلا role.
   13) عدّاد ورديات نصي قديم يمنع فتح الوردية.
   14) حفظ عميل قديم بعدّاد كسري يرفضه فرع تعديل الملف في القواعد. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');
const repoSrc = read('src/collections-repository.js');
const appSrc = read('src/app.js');
const utilsSrc = read('src/shared-utils.js');
const plain = value => JSON.parse(JSON.stringify(value));

// Timestamp قديم كما يصل من Firestore (seconds فقط بعد نسخ المستند).
const ts = ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms });
const NOW = Date.now();
const at = (month, day, hour = 12) => new Date(2026, month - 1, day, hour).getTime();

/* ---------- تحميل shared-utils وحدها ---------- */
function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}

/* ---------- مستودع وهمي (نمط legacy-missing-fields مع where يدعم
   المقارنات والـ Timestamp، وخطاف رفض كتابة لمحاكاة permission-denied) ---------- */
function toMs(value) {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
  }
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}
function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const denyPaths = new Set();
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    if (denyPaths.has(ref.path)) {
      throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
    }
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
  function matches(fieldValue, op, value) {
    if (op === 'in') return Array.isArray(value) && value.includes(fieldValue);
    if (op === '==') return fieldValue === value || (toMs(fieldValue) === toMs(value)
      && Number.isFinite(toMs(fieldValue)) && Number.isFinite(toMs(value)));
    const a = toMs(fieldValue);
    const b = toMs(value);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
    if (op === '>=') return a >= b;
    if (op === '<=') return a <= b;
    if (op === '>') return a > b;
    if (op === '<') return a < b;
    return fieldValue === value;
  }
  function collectionFor(pathName) {
    let filters = [];
    let orderField = null;
    let limitCount = Infinity;
    const query = {
      where(field, op, value) { filters.push([field, op, value]); return query; },
      orderBy(field) { orderField = field; return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, op, value]) => matches(item.data[field], op, value)))
          .filter(item => orderField === null || item.data[orderField] !== undefined)
          .sort((a, b) => {
            if (orderField === null) return 0;
            return toMs(b.data[orderField]) - toMs(a.data[orderField]);
          })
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
    denyPaths,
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
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.MatgarCollections;
}

function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 5, lastShiftId: 'shift1', lastCashierId: 'cashier1' },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/productCosts/cake': { buyPrice: 12 },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}

/* ---------- مرايا شروط القواعد المعدلة (عيبا 13 و14 و10) ---------- */
// فرع تحديث عدّاد shift: حارس النوع قبل + 1.
function counterShiftUpdateBranch(oldNext, requestNext) {
  if (!(typeof oldNext === 'number' && Number.isInteger(oldNext))) return false;
  return requestNext === oldNext + 1;
}
// فرع تعديل ملف العميل (القواعد): الجديد صالح + القديم إما مطابق
// أو غير صالح النوع فيُقبل تصحيحه.
function customerProfileBranch(old, req) {
  const newValid = Number.isInteger(req.ordersCount) && req.ordersCount >= 0
    && typeof req.totalSpent === 'number' && req.totalSpent >= 0 && req.totalSpent <= 100000000;
  if (!newValid) return false;
  const countOk = !('ordersCount' in old) || req.ordersCount === old.ordersCount
    || !(Number.isInteger(old.ordersCount) && old.ordersCount >= 0);
  const spentOk = !('totalSpent' in old) || req.totalSpent === old.totalSpent
    || !(typeof old.totalSpent === 'number' && old.totalSpent >= 0 && old.totalSpent <= 100000000);
  return countOk && spentOk;
}
// مرآة validUserUpdate في القواعد (الدور إلزامي في الجديد).
function validUserUpdateMirror(data, old) {
  const isStr = v => typeof v === 'string';
  const nameOk = (isStr(data.name) && data.name.length > 0 && data.name.length <= 100)
    || (!('name' in data) && !('name' in old));
  const usernameOk = (isStr(data.username) && data.username.length > 0 && data.username.length <= 100)
    || (!('username' in data) && !('username' in old));
  const activeOk = typeof data.active === 'boolean'
    || (!('active' in data) && !('active' in old));
  return ['role'].every(k => k in data)
    && ['admin', 'Admin', 'administrator', 'manager', 'مدير', 'cashier', 'كاشير'].includes(data.role)
    && nameOk && usernameOk && activeOk;
}

/* ---------- 5) returned النصي ---------- */
test('5) تقرير الفترة: returned نصي \'false\' إيراد، و\'true\' مرتجعة', () => {
  const U = loadUtils();
  const startMs = new Date(2026, 11, 11).getTime();
  const endMs = new Date(2026, 11, 18).getTime();
  const result = U.storePeriodReport({
    sales: [
      { id: 'a', date: at(12, 12, 10), total: 100, returned: 'false', paymentMethod: 'نقدي', items: [] },
      { id: 'b', date: at(12, 12, 11), total: 50, returned: 'true', paymentMethod: 'نقدي', items: [] },
      { id: 'c', date: at(12, 12, 12), total: 30, returned: false, paymentMethod: 'نقدي', items: [] }
    ],
    expenses: [], shifts: [], products: [], deletedProducts: [],
    startMs, endMs
  });
  assert.equal(result.totals.revenue, 130, 'نص false ليست مرتجعة فتدخل الإيراد');
  assert.equal(result.totals.returnsCount, 1);
  assert.equal(result.totals.returnsTotal, 50);
  assert.equal(result.totals.invoiceCount, 2);
});

test('5) ملخص Excel: returned نصي \'true\' خارج الإيراد و\'false\' داخله', () => {
  const U = loadUtils();
  const sheets = U.backupXlsxSheets({
    products: [], moves: [], shifts: [], expenses: [], customers: [],
    sales: [
      { invoiceNo: 1000, total: 100, returned: 'false', items: [] },
      { invoiceNo: 1001, total: 40, returned: 'true', items: [] }
    ]
  }, {});
  const flat = JSON.stringify(sheets);
  assert.match(flat, /100/);
  assert.doesNotMatch(flat, /"v":140/, 'ملخص Excel كان يحسب نص true إيرادًا (returned !== true)');
});

test('5) ملخص الوردية: returned نصي \'false\' نقد داخل، و\'true\' خارج', () => {
  const U = loadUtils();
  const shift = { id: 'sh1', openedAt: at(12, 12, 8), closedAt: at(12, 12, 20), openingCash: 0 };
  const sales = [
    { id: 'a', shiftId: 'sh1', total: 100, returned: 'false', paymentMethod: 'نقدي' },
    { id: 'b', shiftId: 'sh1', total: 40, returned: 'true', paymentMethod: 'نقدي' }
  ];
  const summary = U.shiftCashSummary(shift, sales, [], at(12, 12, 20));
  assert.equal(summary.cashSales, 100);
  assert.equal(summary.expectedCash, 100);
});

test('5) اللوحة تستعمل الفحص الصارم نفسه (مصدر app.js)', () => {
  assert.match(appSrc, /!MatgarUtils\.isReturned\(s\.returned\)/);
  assert.doesNotMatch(appSrc, /!\(s\.returned === true \|\| s\.returned === 'true'/);
  // حارس الاسترجاع المزدوج يعيش في المسار الحي لا في فرع storeData
  // المحذوف: processReturnRequest يرفض فاتورة مرتجعة أصلًا.
  // الكود موحّد 'already-returned' (بند 10) مع الرسالة العربية نفسها.
  assert.match(repoSrc, /if \(isTrueFlag\(sale\.returned\)\) throw Object\.assign\(\s*new Error\('الفاتورة مرتجعة بالفعل'\), \{ code: 'already-returned' \}\)/);
});

/* ---------- 6) deleted/active النصيان ---------- */
test('6) تقرير الفترة: مصروف محذوف نصيًا خارج الإجمالي، و\'false\' داخله', () => {
  const U = loadUtils();
  const startMs = new Date(2026, 11, 11).getTime();
  const endMs = new Date(2026, 11, 18).getTime();
  const result = U.storePeriodReport({
    sales: [],
    expenses: [
      { id: 'e1', date: at(12, 12, 10), amount: 20, deleted: 'true' },
      { id: 'e2', date: at(12, 12, 11), amount: 5, deleted: 'false' }
    ],
    shifts: [], products: [], deletedProducts: [],
    startMs, endMs
  });
  assert.equal(result.totals.expenses, 5, 'محذوف نصي لا يدخل إجمالي المصروفات');
});

test('6) تنبيهات المخزون: صنف محذوف نصيًا ومخفي active:\'false\' لا يظهران', () => {
  const U = loadUtils();
  const low = U.lowStockProducts([
    { id: 'a', name: 'شاي', qty: 0, minQty: 5, deleted: false, active: true },
    { id: 'b', name: 'عصير محذوف', qty: 0, minQty: 5, deleted: 'true', active: true },
    { id: 'c', name: 'كيك مخفي', qty: 0, minQty: 5, deleted: false, active: 'false' }
  ]);
  assert.deepEqual(low.map(p => p.id), ['a']);
});

test('6) readState: نصوص قديمة تُقرأ صراحةً (منيو/مستخدمون/مصروفات/ورديات)', async () => {
  const recent = NOW - 1000;
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/user2': { name: 'موقوف', username: 'suspended', role: 'cashier', active: 'false' },
    'stores/main/users/user3': { name: 'محذوف', username: 'gone', role: 'cashier', deleted: 'true' },
    'stores/main/products/p1': { name: 'شاي', qty: 10, sellPrice: 15, deleted: false, active: true },
    'stores/main/products/p2': { name: 'عصير قديم', qty: 5, sellPrice: 40, deleted: 'true', active: 'false' },
    'stores/main/categories/c1': { name: 'مشروبات', deleted: false },
    'stores/main/categories/c2': { name: 'قديمة', deleted: 'true' },
    'stores/main/expenses/e1': { amount: 30, date: ts(recent), deleted: false },
    'stores/main/expenses/e2': { amount: 999, date: recent, deleted: 'true' },
    'stores/main/shifts/sh9': { shiftNo: 9, status: 'open', openedAt: ts(recent), openedById: 'admin1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    'stores/main/shifts/sh8': { shiftNo: 8, status: 'closed', openedAt: recent, deleted: 'true' }
  }), 'admin1');
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'admin1', role: 'admin' });
  assert.deepEqual(state.products.map(p => p.id).sort(), ['cake', 'p1'], 'محذوف نصيًا يبقى خارج المنيو');
  assert.deepEqual(state.categories, ['مشروبات']);
  const suspended = state.users.find(u => u.id === 'user2');
  assert.equal(suspended.active, false, "active:'false' النصي موقوف لا نشط");
  assert.equal(state.users.some(u => u.id === 'user3'), false);
  assert.equal(state.expenses.length, 1);
  assert.equal(typeof state.expenses[0].date, 'number', 'تاريخ مصروف Timestamp يُطبَّع رقمًا');
  assert.equal(state.shifts.length, 2, 'وردية sh1 المفتوحة + sh9؛ المحذوفة نصيًا خارجًا');
  const sh9 = state.shifts.find(s => s.id === 'sh9');
  assert.equal(typeof sh9.openedAt, 'number', 'openedAt بصيغة Timestamp يُطبَّع رقمًا');
});

test('6) accountActive: موقوف/محذوف نصيًا مرفوض، و\'true\' النصي مقبول', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/cashier2': { name: 'موقوف نصيًا', username: 's1', role: 'cashier', active: 'false' },
    'stores/main/users/cashier3': { name: 'محذوف نصيًا', username: 's2', role: 'cashier', deleted: 'true' },
    'stores/main/users/cashier4': { name: 'نشط نصيًا', username: 's3', role: 'cashier', active: 'true' }
  }), 'cashier2');
  const repo = loadRepository(fake);
  await assert.rejects(repo.openShift({ openingCash: 0 }), /الحساب غير مفعّل/);
  const fake2 = makeFakeFirestore(seedStore({
    'stores/main/users/cashier3': { name: 'محذوف نصيًا', username: 's2', role: 'cashier', deleted: 'true' }
  }), 'cashier3');
  await assert.rejects(loadRepository(fake2).openShift({ openingCash: 0 }), /الحساب غير مفعّل/);
  const fake3 = makeFakeFirestore(seedStore({
    'stores/main/users/cashier4': { name: 'نشط نصيًا', username: 's3', role: 'cashier', active: 'true' }
  }), 'cashier4');
  const shift = await loadRepository(fake3).openShift({ openingCash: 0 });
  assert.equal(shift.status, 'open');
});

/* ---------- 7) تواريخ Timestamp في حساب الوردية ---------- */
test('7) shiftCashSummary مع Timestamp: لا NaN، والمصروف داخل الوردية يُحسب', () => {
  const U = loadUtils();
  const opened = at(12, 12, 8);
  const closed = at(12, 12, 20);
  const shift = { id: 'sh1', openedAt: ts(opened), closedAt: ts(closed), openingCash: 100 };
  const sales = [
    { id: 'a', shiftId: 'sh1', total: 200, returned: false, paymentMethod: 'نقدي', date: ts(at(12, 12, 10)) }
  ];
  const expenses = [
    { id: 'e1', amount: 30, date: ts(at(12, 12, 11)), deleted: false },
    { id: 'e2', amount: 999, date: ts(at(12, 11, 11)), deleted: false }
  ];
  const summary = U.shiftCashSummary(shift, sales, expenses, closed);
  assert.equal(summary.cashSales, 200);
  assert.equal(summary.shiftExpenses, 30, 'مصروف بتاريخ Timestamp داخل الوردية فقط');
  assert.equal(summary.expectedCash, 270);
  assert.ok(Number.isFinite(summary.expectedCash), 'لا NaN مع تواريخ Timestamp');
  // قبل الإصلاح: Number(Timestamp) = NaN فتصبح closedAt NaN
  // وتُستبعد كل المصروفات من المقارنة.
  const legacyNaN = Number({ seconds: 1 });
  assert.ok(Number.isNaN(legacyNaN), 'فرضية العيب: Number على Timestamp يعطي NaN');
});

/* ---------- 9) entryFor والاستعادة ---------- */
test('9) writeState منتجات: deleted:\'true\' يبقى محذوفًا وactive:\'false\' يبقى مخفيًا', async () => {
  const fake = makeFakeFirestore(seedStore(), 'admin1');
  const repo = loadRepository(fake);
  await repo.writeState('products', [
    { id: 'juice', name: 'عصير', qty: 5, sellPrice: 40, deleted: 'true', active: 'false' },
    { id: 'tea', name: 'شاي', qty: 10, sellPrice: 15, deleted: 'false', active: 'true' }
  ]);
  const juice = fake.get('products', 'juice');
  assert.equal(juice.deleted, true, 'نص true لا يُقلب false');
  assert.equal(juice.active, false, 'نص false لا يُقلب true');
  assert.equal(typeof juice.deleted, 'boolean');
  assert.equal(typeof juice.active, 'boolean');
  const tea = fake.get('products', 'tea');
  assert.equal(tea.deleted, false);
  assert.equal(tea.active, true);
});

test('9) entryFor لا يستعمل المقارنة القديمة (مصدر)', () => {
  assert.doesNotMatch(repoSrc, /data\.deleted = data\.deleted === true;/);
  assert.doesNotMatch(repoSrc, /data\.active = data\.active !== false;/);
  assert.doesNotMatch(repoSrc, /doc\.deleted = doc\.deleted === true;/);
  assert.doesNotMatch(repoSrc, /doc\.active = doc\.active !== false;/);
  assert.match(repoSrc, /data\.deleted = isTrueFlag\(data\.deleted\);/);
});

/* ---------- 10) فحص الدور في العميل ---------- */
test('10) فتح وردية لمستخدم بلا role يُرفض برسالة تحدد السبب', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/cashier9': { name: 'بلا دور', username: 'norole', active: true }
  }), 'cashier9');
  const repo = loadRepository(fake);
  await assert.rejects(repo.openShift({ openingCash: 0 }), /بلا دور/);
});

test('10) مدير يغلق وردية مالكها بلا role: الإغلاق ينجح ويُبلَّغ التخطي', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/cashier9': { name: 'بلا دور', username: 'norole', active: true, activeShiftId: 'shift9' },
    'stores/main/shifts/shift9': { shiftNo: 9, status: 'open', openedAt: NOW - 3600000, openedById: 'cashier9', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 }
  }), 'admin1');
  const repo = loadRepository(fake);
  const closed = await repo.closeShift('shift9', { closingCash: 0, expectedCash: 0 });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.ownerActiveShiftCleared, false, 'مؤشر مالك بلا دور لا يُخلى ولا يكسر الإغلاق');
  assert.equal(fake.get('users', 'cashier9').activeShiftId, 'shift9', 'المؤشر القديم يبقى ليراجعه المدير');
  // ومالك بدور صالح يُخلى مؤشره.
  const fake2 = makeFakeFirestore(seedStore({
    'stores/main/users/cashier9': { name: 'كاشير', username: 'c9', role: 'cashier', active: true, activeShiftId: 'shift9' },
    'stores/main/shifts/shift9': { shiftNo: 9, status: 'open', openedAt: NOW - 3600000, openedById: 'cashier9', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 }
  }), 'admin1');
  const closed2 = await loadRepository(fake2).closeShift('shift9', { closingCash: 0, expectedCash: 0 });
  assert.equal(closed2.ownerActiveShiftCleared, true);
  assert.equal(fake2.get('users', 'cashier9').activeShiftId, null);
});

test('10) مرآة validUserUpdate: تحديث بلا role مرفوض، ومع الدور مقبول', () => {
  const oldRoleless = { name: 'ك', username: 'k', active: true };
  // data هنا المستند بعد الدمج كما تراه القواعد (لا الرقعة وحدها).
  assert.equal(validUserUpdateMirror({ ...oldRoleless, activeShiftId: null }, oldRoleless), false,
    'إخلاء مؤشر مالك بلا role كان يرفض الإغلاق كله');
  assert.equal(validUserUpdateMirror({ ...oldRoleless, role: 'cashier', activeShiftId: null }, oldRoleless), true,
    'كتابة الدور الموجود صراحةً مع التحديث تمر');
  assert.match(rules, /function validUserUpdate\(data\)/);
  assert.match(rules, /data\.keys\(\)\.hasAll\(\['role'\]\)/);
});

/* ---------- 13) عدّاد ورديات نصي قديم ---------- */
test('13) فتح وردية بعدّاد نصي \'5\' كمدير: يُشفى رقميًا وتفتح الوردية #5', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/invoiceCounters/shift': { nextShiftNo: '5', lastShiftId: 'shift1', lastCashierId: 'cashier1' }
  }), 'admin1');
  const repo = loadRepository(fake);
  const shift = await repo.openShift({ openingCash: 50, openedByName: 'مدير' });
  assert.equal(shift.shiftNo, 5);
  const counter = fake.get('invoiceCounters', 'shift');
  assert.equal(counter.nextShiftNo, 6);
  assert.equal(typeof counter.nextShiftNo, 'number');
});

test('13) فتح وردية بعدّاد نصي ككاشير مع رفض الشفاء: رسالة واضحة بدل permission-denied عام', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/invoiceCounters/shift': { nextShiftNo: '5', lastShiftId: 'shift1', lastCashierId: 'cashier1' }
  }), 'cashier1');
  fake.denyPaths.add('stores/main/invoiceCounters/shift');
  const repo = loadRepository(fake);
  await assert.rejects(repo.openShift({ openingCash: 0 }), /عدّاد الورديات قديم بنوع خاطئ/);
});

test('13) مرآة فرع تحديث العدّاد: نص قديم false نظيفًا، وصحيح +1 مقبول', () => {
  assert.equal(counterShiftUpdateBranch('5', 6), false, 'بلا حارس: \'5\' + 1 خطأ تنفيذي في القواعد');
  assert.equal(counterShiftUpdateBranch(5, 6), true);
  assert.equal(counterShiftUpdateBranch(5, 7), false, 'لا قفز فوق خطوة');
  assert.match(rules, /resource\.data\.nextShiftNo is int/);
});

/* ---------- 14) حفظ عميل قديم بعدّاد كسري ---------- */
test('14) saveCustomer: عميل بعدّاد كسري يُحفظ بعد تصحيحه (بلا ربط فاتورة)', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/customers/01000000001': {
      name: 'عميل قديم', phone: '01000000001', address: '',
      ordersCount: 2.5, totalSpent: 100.5, lastSaleId: '',
      createdAt: NOW - 86400000, createdBy: 'admin1'
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  const saved = await repo.saveCustomer({ name: 'عميل قديم', phone: '01000000001', address: 'العاشر' });
  assert.equal(saved.existed, true);
  const stored = fake.get('customers', '01000000001');
  assert.equal(stored.ordersCount, 2, 'كسري يُقرب لأسفل لا يُرفض');
  assert.equal(Number.isInteger(stored.ordersCount), true);
  assert.equal(stored.totalSpent, 100.5);
  assert.equal(stored.name, 'عميل قديم');
});

test('14) saveCustomer: عدّاد نصي \'3\' يصبح 3 صحيحًا', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/customers/01000000002': {
      name: 'عميل', phone: '01000000002', address: '',
      ordersCount: '3', totalSpent: '250', lastSaleId: '',
      createdAt: NOW - 86400000, createdBy: 'admin1'
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.saveCustomer({ name: 'عميل', phone: '01000000002', address: '' });
  const stored = fake.get('customers', '01000000002');
  assert.equal(stored.ordersCount, 3);
  assert.equal(stored.totalSpent, 250);
});

test('14) مرآة فرع تعديل الملف: تصحيح قديم خاطئ مقبول، وتغيير صحيح مرفوض', () => {
  const oldFractional = { ordersCount: 2.5, totalSpent: 100.5 };
  assert.equal(customerProfileBranch(oldFractional, { ordersCount: 2, totalSpent: 100.5 }), true,
    'تصحيح كسري إلى int يمر');
  const oldValid = { ordersCount: 2, totalSpent: 100 };
  assert.equal(customerProfileBranch(oldValid, { ordersCount: 3, totalSpent: 100 }), false,
    'تغيير عدّاد صحيح بلا فاتورة ما زال مرفوضًا');
  assert.equal(customerProfileBranch(oldValid, { ordersCount: 2, totalSpent: 100 }), true);
  assert.match(rules, /!\(resource\.data\.ordersCount is int && resource\.data\.ordersCount >= 0\)/);
  assert.match(rules, /!\(resource\.data\.totalSpent is number && resource\.data\.totalSpent >= 0/);
});

/* ---------- فحص مصدري عام: لا فحص فضفاض متبقٍ في المواضع المعدلة ---------- */
test('مصدر: لا !sale.returned ولا deleted !== true في shared-utils (عدا بصمة التقرير)', () => {
  assert.doesNotMatch(utilsSrc, /!sale\.returned/);
  assert.doesNotMatch(utilsSrc, /!s\.returned/);
  assert.doesNotMatch(utilsSrc, /sale\.returned !== true/);
  assert.doesNotMatch(utilsSrc, /expense\.deleted !== true/);
  assert.doesNotMatch(utilsSrc, /product\.deleted !== true/);
  assert.doesNotMatch(utilsSrc, /shift\.deleted !== true/);
  assert.match(utilsSrc, /function isReturned\(value\)/);
  assert.match(utilsSrc, /function isDeletedFlag\(value\)/);
  assert.match(utilsSrc, /function isActiveFlag\(value\)/);
  assert.match(utilsSrc, /isReturned, isDeletedFlag, isActiveFlag/);
});
