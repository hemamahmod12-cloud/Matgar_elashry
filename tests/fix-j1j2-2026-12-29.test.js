/* إصلاحا فحص الأمان — المرحلة 2ب (ج-1/ج-2) — 2026-12-29 — بلا رفع.
   كل اختبار يفشل قبل الإصلاح وينجح بعده، على بيانات قديمة. */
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
function loadAppFunctions(names, extra = {}) {
  const context = { window: {}, setTimeout, clearTimeout, console,
    MatgarUtils: Utils, recordHealthSuccess: () => {}, recordHealthError: () => {},
    money: n => String(n), ...extra };
  context.window = context;
  vm.createContext(context);
  for (const name of names) vm.runInContext(extractAppFunction(name), context);
  return context;
}

/* ——— Firestore وهمي (من audit2-batch1) + FieldValue ——— */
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
function auditDocs(fake) {
  return [...fake.docs.entries()]
    .filter(([key]) => key.startsWith('stores/main/auditLog/'))
    .map(([, data]) => data);
}

/* ——— ج-1: استيلاء المدير على معلّقة محجوزة لزميل يُسجَّل تدقيقًا ——— */
test('ج-1: استيلاء مدير على معلّقة زميل يكتب قيد تدقيق واحدًا بصاحبها السابق', async () => {
  const now = Date.now();
  const fake = makeFakeFirestore({
    'stores/main/parkedOrders/order1': { id: 'order1', resumedById: 'cashier2', resumedAtMs: now, resumedByName: 'زميل' }
  });
  const repo = loadRepository(fake);
  const claimed = await repo.claimParkedOrder('order1', 'admin1', 'المدير', true);
  assert.equal(claimed.resumedById, 'admin1', 'المدير استرجعها');
  const entries = auditDocs(fake);
  assert.equal(entries.length, 1, 'قيد تدقيق واحد فقط');
  assert.equal(entries[0].action, 'استيلاء مدير على فاتورة معلّقة');
  assert.equal(entries[0].targetType, 'parkedOrders');
  assert.equal(entries[0].targetId, 'order1');
  assert.equal(entries[0].byUserId, 'admin1');
  assert.equal(entries[0].byUserName, 'المدير');
  assert.equal(entries[0].details.previousByName, 'زميل');
  assert.ok(entries[0].details.createdAt === undefined || entries[0].createdAt, 'للقيد وقت');
});
test('ج-1: استرجاع مدير لمعلّقة حرة بلا قيد تدقيق، ورفض الكاشير بلا قيد', async () => {
  const now = Date.now();
  const fakeFree = makeFakeFirestore({
    'stores/main/parkedOrders/order1': { id: 'order1', resumedById: '', resumedAtMs: 0, resumedByName: '' }
  });
  const repoFree = loadRepository(fakeFree);
  await repoFree.claimParkedOrder('order1', 'admin1', 'المدير', true);
  assert.equal(auditDocs(fakeFree).length, 0, 'معلّقة حرة: استرجاع عادي بلا قيد');
  const fakeBusy = makeFakeFirestore({
    'stores/main/parkedOrders/order1': { id: 'order1', resumedById: 'cashier2', resumedAtMs: now, resumedByName: 'زميل' }
  });
  const repoBusy = loadRepository(fakeBusy);
  await assert.rejects(
    () => repoBusy.claimParkedOrder('order1', 'cashier3', 'كاشير آخر', false),
    error => error.code === 'parked-claimed');
  assert.equal(auditDocs(fakeBusy).length, 0, 'رفض الكاشير: بلا قيد تدقيق');
});

/* ——— ج-2: مصروفات/مردودات طازجة لحظة الإغلاق ——— */
const SHIFT = { id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 };
const LOCAL_SALE = { id: 's1', shiftId: 'sh15', total: 785, paymentMethod: 'نقدي' };
const OPEN_SHIFT_DOC = { id: 'sh15', status: 'open', cashSales: 785, totalSales: 785, salesCount: 1 };
function moneyCtx(overrides = {}) {
  return loadAppFunctions(['refreshShiftMoney', 'refreshShiftSalesFallback'], {
    COLLECTIONS_BACKEND_ENABLED: true,
    currentUser: { id: 'cashier1', role: 'cashier' },
    state: {
      sales: [LOCAL_SALE], expenses: [], shifts: [SHIFT],
      returnAdjustments: [], returnAdjustmentsTruncated: false
    },
    MatgarCollections: {
      readShiftById: async () => OPEN_SHIFT_DOC,
      readShiftExpenses: async () => [],
      readReturnAdjustmentsFresh: async () => [],
      ...overrides.collections
    },
    ...overrides.extra
  });
}
test('ج-2: مصروف جديد من جهاز آخر بعد تحميل الصفحة يمنع بديل الإغلاق برسالة صريحة', async () => {
  const ctx = moneyCtx({ collections: {
    readShiftExpenses: async () => [{ id: 'e1', shiftId: 'sh15', date: Date.now() - 1000, amount: 50 }]
  } });
  const result = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'timeout', code: 'operation-timeout' })`, ctx);
  assert.equal(result.ok, false, 'مصروف طازج لم يره المحلي يمنع الإغلاق');
  assert.match(result.message, /تعذّر تجديد مبيعات الوردية/);
  assert.match(result.message, /المصروفات/);
  assert.match(result.message, /50/);
});
test('ج-2: مردود نقدي جديد من جهاز آخر يمنع بديل الإغلاق برسالة صريحة', async () => {
  const ctx = moneyCtx({ collections: {
    readReturnAdjustmentsFresh: async () => [{ id: 'r1', saleId: 'sx', originalShiftId: 'shOLD',
      cash: 30, total: 30, createdAt: Date.now() - 1000, status: 'recorded' }]
  } });
  const result = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'error', code: 'unavailable' })`, ctx);
  assert.equal(result.ok, false, 'مردود طازج لم يره المحلي يمنع الإغلاق');
  assert.match(result.message, /المردود/);
  assert.match(result.message, /30/);
});
test('ج-2: بديل الإغلاق يمر حين تطابق المصروفات والمردودات الطازجة المحلي', async () => {
  const ctx = moneyCtx();
  const result = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'timeout', code: 'operation-timeout' })`, ctx);
  assert.equal(result.ok, true);
  assert.equal(result.localFallback, true);
});
test('ج-2: تعذّر قراءة المصروفات/المردودات يمنع بديل الإغلاق بدل متوقع قديم', async () => {
  const ctx = moneyCtx({ collections: {
    readShiftExpenses: async () => { throw Object.assign(new Error('denied'), { code: 'permission-denied' }); }
  } });
  const result = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'timeout', code: 'operation-timeout' })`, ctx);
  assert.equal(result.ok, false);
  assert.match(result.message, /تعذّر تجديد مصروفات الوردية ومردوداتها/);
  assert.match(result.message, /رفضت قواعد/);
});
test('ج-2: refreshShiftMoney وحده يكشف مردودًا طازجًا في المسار العادي', async () => {
  const ctx = moneyCtx({ collections: {
    readReturnAdjustmentsFresh: async () => [{ id: 'r1', saleId: 'sx', originalShiftId: 'shOLD',
      cash: 30, total: 30, createdAt: Date.now() - 1000, status: 'recorded' }]
  } });
  const result = await vm.runInContext(`refreshShiftMoney({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 })`, ctx);
  assert.equal(result.ok, false);
  assert.match(result.message, /المردود/);
});
test('ج-2: قراءة قيود المردود الطازجة بنفس نطاق التحميل (الكاشير قيوده هو)', async () => {
  const fake = makeFakeFirestore({
    'stores/main/returnAdjustments/r1': { id: 'r1', cashierId: 'cashier1', returnedBy: 'cashier1', cash: 10, total: 10 },
    'stores/main/returnAdjustments/r2': { id: 'r2', cashierId: 'cashier2', returnedBy: 'cashier2', cash: 20, total: 20 }
  });
  const repo = loadRepository(fake);
  const own = await repo.readReturnAdjustmentsFresh({ id: 'cashier1', role: 'cashier' });
  // deepEqual عبر vm يفشل لاختلاف النماذج الأولية — تُقارن القيم نصًا.
  assert.equal(own.map(a => a.id).join(','), 'r1', 'الكاشير يرى قيوده هو فقط');
  const all = await repo.readReturnAdjustmentsFresh({ id: 'admin1', role: 'admin' });
  assert.equal(all.length, 2, 'المدير يرى الكل');
});
