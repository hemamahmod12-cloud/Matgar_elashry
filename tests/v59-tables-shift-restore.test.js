/* دفعة v59 — عيوب 8 و11 و12 فقط:
   8) منتقي الطاولات يقبل كتابة طاولة جديدة (normalizeTableReference
      + خانة وزر في openTablePicker) بلا كسر للسلوك الحالي.
   11) المدير يغلق وردية كاشير آخر من لوحة الصحة (otherOpenShifts
      + قسم للمدير فقط + closeOtherCashierShift بتأكيد)؛ المستودع
      كان يدعمها أصلًا (closeShift يقبل المدير).
   12) الاستعادة تستعيد لقطة حركات المخزون إن فشلت كتابة البديل
      بعد حذفها، وتوثّق ما بقي غير ذري.
   اختبارات محلية فقط (node:test + Firestore وهمي) — لا تحقق حي. */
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

global.window = global;
require('../src/shared-utils.js');
const U = global.MatgarUtils;

/* ---------- Firestore وهمي صغير (مقتبس من critical-fixes مع خطاف
   failBatchIf لعيب 12: فشل دفعة كتابة محددة دون غيرها) ---------- */
function makeFakeFirestore(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.parse(JSON.stringify(value))]));
  let uid = 'cashier1';
  let failBatchIf = null;
  const clone = value => {
    if (value === undefined || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    return Object.fromEntries(Object.entries(value)
      .filter(([, item]) => typeof item !== 'function')
      .map(([key, item]) => [key, clone(item)]));
  };
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    docs.set(ref.path, { ...clone(previous), ...clone(data) });
  }
  function refFor(pathName) {
    const id = pathName.split('/').at(-1);
    const ref = {
      id,
      path: pathName,
      async get() { return snapshot(ref); },
      async set(data, options) { applySet(ref, data, options); },
      async update(data) {
        if (!docs.has(pathName)) throw new Error('missing-doc');
        applySet(ref, data, { merge: true });
      },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName) {
    const query = {
      where() { return query; },
      orderBy() { return query; },
      limit() { return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = `${pathName}/`;
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => {
            const ref = refFor(key);
            return { id: ref.id, ref, exists: true, data: () => clone(data) };
          });
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return {
      ...query,
      doc(id) { return refFor(`${pathName}/${id || `auto-${docs.size + 1}`}`); }
    };
  }
  const db = {
    collection(name) { return collectionFor(name); },
    batch() {
      const ops = [];
      return {
        set(ref, data, options) { ops.push({ kind: 'set', ref, data, options }); },
        update(ref, data) { ops.push({ kind: 'update', ref, data }); },
        delete(ref) { ops.push({ kind: 'delete', ref }); },
        async commit() {
          if (failBatchIf && failBatchIf(ops)) throw new Error('batch-write-failed');
          for (const op of ops) {
            if (op.kind === 'set') applySet(op.ref, op.data, op.options);
            else if (op.kind === 'update') applySet(op.ref, op.data, { merge: true });
            else docs.delete(op.ref.path);
          }
        }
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
      FieldValue: {
        serverTimestamp: () => ({ __serverTimestamp: true }),
        delete: () => ({ __delete: true })
      },
      Timestamp: {
        fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms })
      }
    }),
    auth: () => ({ currentUser: { uid } })
  };
  return {
    docs,
    firebase,
    setUid(value) { uid = value; },
    setFailBatchIf(fn) { failBatchIf = fn; },
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); },
    all(collection) {
      const prefix = `stores/main/${collection}/`;
      return [...docs.entries()].filter(([key]) => key.startsWith(prefix))
        .map(([key, data]) => ({ id: key.slice(prefix.length), ...clone(data) }));
    }
  };
}

function loadRepository(fake) {
  const context = {
    console,
    crypto: require('node:crypto').webcrypto,
    location: { search: '' },
    URLSearchParams,
    firebase: fake.firebase
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(repoSrc, context);
  return context.MatgarCollections;
}

const restoreSeed = () => ({
  'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'admin', active: true },
  'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
  'stores/main/users/cashier2': { name: 'كاشير 2', username: 'cashier2', role: 'cashier', active: true },
  'stores/main/settings/main': { storeName: 'متجر', taxRate: 10, currency: 'ج.م' },
  'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
  'stores/main/invoiceCounters/shift': { nextShiftNo: 2 },
  'stores/main/products/p1': { name: 'قهوة', qty: 10, sellPrice: 50, deleted: false, active: true, sizes: [], modifiers: [] },
  'stores/main/stockMoves/m-old-1': { productId: 'p1', productName: 'قهوة', type: 'out', qty: 2, source: 'sale', saleId: 's-old', byUserId: 'cashier1', date: 1000 },
  'stores/main/stockMoves/m-old-2': { productId: 'p1', productName: 'قهوة', type: 'in', qty: 5, source: 'purchase', saleId: '', byUserId: 'admin1', date: 2000 },
  'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openedByName: 'كاشير', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, salesCount: 0 }
});

const backupWithMoves = () => ({
  schemaVersion: 2,
  products: [{ id: 'p9', name: 'شاي', qty: 3, sellPrice: 15, deleted: false, active: true }],
  sales: [{ id: 's9', invoiceNo: 1500, cashierId: 'admin1', items: [{ productId: 'p9', qty: 1 }], subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي', received: 15, returned: false, date: 10 }],
  moves: [{ id: 'm9', productId: 'p9', productName: 'شاي', type: 'out', qty: 1, saleId: 's9', source: 'sale', byUserId: 'admin1', date: 10 }],
  categories: ['مشروبات'],
  settings: { storeName: 'مستعاد', taxRate: 0 }
});

/* ---------- عيب 8: طاولة جديدة من المنتقي ---------- */
test('عيب 8: مرجع طاولة جديد صالح يُقبل ويُنظَّف (VIP، رقم، فراغات)', () => {
  assert.deepEqual(U.normalizeTableReference('طاولة VIP'), { ok: true, name: 'طاولة VIP', error: '' });
  assert.deepEqual(U.normalizeTableReference('طاولة 13'), { ok: true, name: 'طاولة 13', error: '' });
  assert.deepEqual(U.normalizeTableReference('13'), { ok: true, name: '13', error: '' });
  assert.deepEqual(U.normalizeTableReference('  طاولة   VIP  '), { ok: true, name: 'طاولة VIP', error: '' });
  assert.equal(U.normalizeTableReference('طاولة 1').name, 'طاولة 1');
});

test('عيب 8: مرجع طاولة فارغ أو طويل جدًا أو برموز كاسرة يُرفض برسالة', () => {
  for (const bad of ['', '   ', null, undefined]) {
    const r = U.normalizeTableReference(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.match(r.error, /اكتب اسم الطاولة/);
  }
  assert.equal(U.normalizeTableReference('ط'.repeat(41)).ok, false);
  assert.equal(U.normalizeTableReference('ط'.repeat(40)).ok, true);
  for (const bad of ['طاولة <A>', 'طاولة "VIP"', "طاولة 'x'", 'طاولة/1', 'طاولة\\1']) {
    assert.equal(U.normalizeTableReference(bad).ok, false, bad);
  }
});

test('عيب 8: tablePickerOptions كما هو — 12 افتراضية بلا مبيعات، ومشغول من آخر فاتورة صالة', () => {
  const defaults = U.tablePickerOptions([]);
  assert.equal(defaults.length, 12);
  assert.equal(defaults[0].name, 'طاولة 1');
  assert.equal(defaults[11].name, 'طاولة 12');
  assert.ok(defaults.every(o => o.busy === false));
  const sales = [
    { returned: false, date: 100, invoiceNo: 5, kitchenStatus: 'served', restaurantOrder: { orderType: 'dine_in', reference: 'طاولة VIP' } },
    { returned: false, date: 200, invoiceNo: 6, kitchenStatus: 'new', restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 13' } },
    { returned: true, date: 300, invoiceNo: 7, kitchenStatus: 'new', restaurantOrder: { orderType: 'dine_in', reference: 'طاولة مرتجعة' } }
  ];
  const options = U.tablePickerOptions(sales);
  const names = options.map(o => o.name);
  assert.ok(names.includes('طاولة VIP'));
  assert.ok(names.includes('طاولة 13'));
  assert.ok(!names.includes('طاولة مرتجعة'));
  assert.equal(options.find(o => o.name === 'طاولة 13').busy, true);
  assert.equal(options.find(o => o.name === 'طاولة VIP').busy, false);
});

test('عيب 8: المنتقي في الكاشير فيه خانة طاولة جديدة وزر إضافة يستخدم التحقق، والقائمة القديمة باقية', () => {
  assert.match(cashierSrc, /id="tablePickerNewName"/);
  assert.match(cashierSrc, /id="tablePickAddBtn"/);
  assert.match(cashierSrc, /MatgarUtils\.normalizeTableReference\(input \? input\.value : ''\)/);
  assert.match(cashierSrc, /applyTableChoice\(prefix, checked\.name\)/);
  assert.match(cashierSrc, /data-table-pick/);
  assert.match(cashierSrc, /id="tablePickNoneBtn"/);
  assert.match(cashierSrc, /id="tablePickCancelBtn"/);
});

/* ---------- عيب 11: مدير يغلق وردية كاشير آخر ---------- */
test('عيب 11: otherOpenShifts يعرض المفتوحة للغير مرتبة، ويستثني ورديتي والمغلقة', () => {
  const shifts = [
    { id: 'a', status: 'open', openedById: 'cashier1', openedAt: 300 },
    { id: 'b', status: 'open', openedById: 'admin1', openedAt: 100 },
    { id: 'c', status: 'closed', openedById: 'cashier1', openedAt: 50 },
    { id: 'd', status: 'open', openedById: 'cashier2', openedAt: 200 },
    { id: 'e', status: 'open', openedAt: 150 }
  ];
  assert.deepEqual(
    U.otherOpenShifts(shifts, 'admin1').map(s => s.id),
    ['e', 'd', 'a']);
  assert.deepEqual(U.otherOpenShifts(null, 'admin1'), []);
  assert.deepEqual(U.otherOpenShifts([], 'admin1'), []);
  assert.deepEqual(U.otherOpenShifts(shifts, 'cashier1').map(s => s.id), ['b', 'e', 'd']);
});

test('عيب 11: لوحة الصحة فيها قسم مدير فقط لورديات الغير مع زر إغلاق وتأكيد', () => {
  assert.match(appSrc, /otherShifts = h\.isAdmin \? MatgarUtils\.otherOpenShifts\(state\.shifts, currentUser\?\.id\)/);
  assert.match(appSrc, /ورديات مفتوحة لكاشير آخر/);
  assert.match(appSrc, /data-close-other-shift="\$\{esc\(shift\.id\)\}"/);
  assert.match(appSrc, /closeOtherCashierShift\(btn\.getAttribute\('data-close-other-shift'\)\)/);
  assert.match(appSrc, /function closeOtherCashierShift\(shiftId, afterClose\)/);
  assert.match(appSrc, /currentUser\.role !== 'admin'\)\{ toast\('إغلاق وردية كاشير آخر للمدير فقط'\)/);
  assert.match(appSrc, /confirmInApp\('إغلاق وردية كاشير آخر', `إغلاق وردية #\$\{shift\.shiftNo\}/);
  assert.match(appSrc, /MatgarCollections\.closeShift\(shift\.id, \{\s*closedAt: Date\.now\(\), closingCash: expectedCash, expectedCash/);
  assert.match(appSrc, /هذه ورديتك — أغلقها من شارة الوردية/);
});

test('عيب 11: المستودع — مدير يغلق وردية كاشير آخر ويخلي activeShiftId للمالك', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const closed = await repo.closeShift('shift1', { closingCash: 10, expectedCash: 0 });
  assert.equal(closed.status, 'closed');
  assert.equal(closed.cashDifference, 10);
  assert.equal(fake.get('shifts', 'shift1').status, 'closed');
  assert.equal(fake.get('users', 'cashier1').activeShiftId, null);
});

test('عيب 11: المستودع — كاشير آخر (ليس المالك ولا مديرًا) يُرفض إغلاقه', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('cashier2');
  const repo = loadRepository(fake);
  await assert.rejects(
    repo.closeShift('shift1', { closingCash: 0, expectedCash: 0 }),
    /لا يمكنك إغلاق وردية مستخدم آخر/);
  assert.equal(fake.get('shifts', 'shift1').status, 'open');
});

/* ---------- عيب 12: الاستعادة لا تضيّع حركات المخزون ---------- */
test('عيب 12: فشل كتابة البديل بعد حذف الحركات يستعيد اللقطة القديمة ويرمي الخطأ الأصلي', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  // تفشل دفعة الكتابة وحدها (set على منتج من النسخة)؛ دفعة الحذف
  // ودفعة استعادة اللقطة تمرّان — هذا هو الفشل الذي كان يضيّع السجل.
  fake.setFailBatchIf(ops => ops.some(op => op.kind === 'set' && op.ref.path.includes('/products/')));
  const repo = loadRepository(fake);
  await assert.rejects(repo.restoreBackup(backupWithMoves(), { id: 'admin1', role: 'admin' }), /batch-write-failed/);
  assert.deepEqual(fake.get('stockMoves', 'm-old-1'), restoreSeed()['stores/main/stockMoves/m-old-1']);
  assert.deepEqual(fake.get('stockMoves', 'm-old-2'), restoreSeed()['stores/main/stockMoves/m-old-2']);
  assert.equal(fake.get('stockMoves', 'm9'), undefined);
  assert.equal(fake.get('products', 'p9'), undefined);
});

test('عيب 12: الاستعادة الناجحة تستبدل الحركات القديمة بحركات النسخة كالسابق', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const result = await repo.restoreBackup(backupWithMoves(), { id: 'admin1', role: 'admin' });
  assert.equal(result.counts.stockMoves, 1);
  assert.equal(fake.get('stockMoves', 'm-old-1'), undefined);
  assert.equal(fake.get('stockMoves', 'm-old-2'), undefined);
  assert.equal(fake.get('stockMoves', 'm9').productId, 'p9');
  assert.equal(fake.get('products', 'p9').name, 'شاي');
});

test('عيب 12: نسخة بلا moves لا تمس الحركات الحالية أصلًا', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const backup = backupWithMoves();
  delete backup.moves;
  const result = await repo.restoreBackup(backup, { id: 'admin1', role: 'admin' });
  assert.equal(result.counts.stockMoves, 2);
  assert.equal(fake.get('stockMoves', 'm-old-1').qty, 2);
  assert.equal(fake.get('stockMoves', 'm-old-2').qty, 5);
});

test('عيب 12: المستودع يلتقط لقطة الحركات قبل الحذف ويوثّق ما بقي غير ذري', () => {
  assert.match(repoSrc, /existingStockMoves = snap\.docs\.map\(doc => \(\{\s*id: doc\.id, data: doc\.data\(\) \}\)\)/);
  assert.match(repoSrc, /restoreStockMovesSnapshot/);
  assert.match(repoSrc, /catch \(restoreError\) \{\s*await restoreStockMovesSnapshot\(\)\.catch\(\(\) => \{\}\);/);
  assert.match(repoSrc, /ما بقي غير ذري/);
  assert.match(repoSrc, /الدفعات 400 عملية لكل دفعة/);
});
