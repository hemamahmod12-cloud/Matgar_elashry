/* أمان الاسترجاع — نسخة أمان تلقائية قبل أي استرجاع + تأكيد صريح:
   1) importBackup يبني نسخة أمان كاملة من البيانات الحالية وينزّلها
      JSON قبل أي تأكيد، وفشل إنشائها يلغي الاستعادة قبل أي كتابة.
   2) التأكيد الصريح يعرض اسم النسخة وتاريخها وعدد سجلاتها من
      backupRestoreSummary (نسخة قديمة بلا تاريخ = «بلا تاريخ»).
   3) النسخة الفاضية مرفوضة قبل أي كتابة سلوكيًا (لا مصدرًا فقط):
      restoreBackup يرمي والمتجر يبقى كما هو.
   اختبارات محلية فقط (node:test + Firestore وهمي) — لا تحقق حي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const repoSrc = read('src/collections-repository.js');
const sharedSrc = read('src/shared-utils.js');

global.window = global;
require('../src/shared-utils.js');
const U = global.MatgarUtils;

// منطق الملخص النقي: تحميل shared-utils في سياق vm كما يفعل
// weekly-backup.test.js، حتى تُختبر الدالة كما تُصدَّر فعلًا.
const utilsContext = { window: {}, console };
vm.createContext(utilsContext);
vm.runInContext(sharedSrc, utilsContext);
const utils = utilsContext.window.MatgarUtils;

test('ملخص الاستعادة: اسم الملف وتاريخه وعدد سجلاته', () => {
  const summary = utils.backupRestoreSummary({
    exportedAt: Date.UTC(2026, 11, 20, 10, 30),
    products: [{}, {}], sales: [{}, {}, {}], moves: [{}], shifts: [{}, {}]
  }, 'نسخة-استعادة-2026-12-20.json');
  assert.equal(summary.name, 'نسخة-استعادة-2026-12-20.json');
  // ar-EG يعرض الأرقام عربية مشرقية: ٢٠٢٦ لا 2026.
  assert.match(summary.dateText, /٢٠٢٦/);
  assert.notEqual(summary.dateText, 'بلا تاريخ');
  assert.equal(summary.countsText, '2 منتج، 3 فاتورة، 1 حركة مخزون، 2 وردية');
});

test('ملخص الاستعادة: نسخة قديمة بلا تاريخ = «بلا تاريخ» وحقول ناقصة = صفر بلا كسر', () => {
  const summary = utils.backupRestoreSummary({ products: [{}], sales: [] }, 'قديمة.json');
  assert.equal(summary.dateText, 'بلا تاريخ');
  assert.equal(summary.countsText, '1 منتج، 0 فاتورة');
  // بلا بيانات أصلًا وبلا اسم ملف: لا رمية، واسم افتراضي.
  const empty = utils.backupRestoreSummary(null, '');
  assert.equal(empty.name, 'نسخة احتياطية');
  assert.equal(empty.dateText, 'بلا تاريخ');
  assert.equal(empty.countsText, '0 منتج، 0 فاتورة');
  // حقل غير مصفوفة (نص بدل قائمة) يُعدّ صفرًا لا يكسر الملخص.
  const bad = utils.backupRestoreSummary({ exportedAt: 'not-a-date', products: 'x', sales: [{ }] }, 'x.json');
  assert.equal(bad.dateText, 'بلا تاريخ');
  assert.equal(bad.countsText, '0 منتج، 1 فاتورة');
});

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


/* ---------- النسخة الفاضية تُرفض سلوكيًا قبل أي كتابة ---------- */
test('الاستعادة: نسخة فاضية (بلا منتجات ولا مبيعات) تُرفض والمتجر يبقى كما هو', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const before = JSON.stringify([...fake.docs.entries()].sort());
  await assert.rejects(
    repo.restoreBackup({ schemaVersion: 2, products: [], sales: [] }, { id: 'admin1', role: 'admin' }),
    /النسخة فارغة: لا منتجات ولا مبيعات فيها — لن تُستعاد/);
  assert.equal(JSON.stringify([...fake.docs.entries()].sort()), before, 'لا كتابة تمت قبل الرفض');
  assert.equal(fake.get('products', 'p1').name, 'قهوة');
});

test('الاستعادة: نسخة بمنتجات بلا مبيعات ليست «فارغة» — تُستعاد ولا تُرفض', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const result = await repo.restoreBackup({
    schemaVersion: 2,
    // ح-7: نيّة هذا الاختبار استعادة كاملة تستبدل — وسم صريح.
    complete: true,
    products: [{ id: 'p9', name: 'شاي', qty: 3, sellPrice: 15, deleted: false, active: true }],
    sales: []
  }, { id: 'admin1', role: 'admin' });
  assert.equal(result.counts.products, 1);
  assert.equal(fake.get('products', 'p9').name, 'شاي');
});

/* ---------- نسخة الأمان والتأكيد في importBackup ---------- */
test('importBackup: نسخة أمان كاملة قبل التأكيد، وفشلها يلغي الاستعادة', () => {
  const fn = appSrc.slice(appSrc.indexOf('function importBackup'));
  const safetyAt = fn.indexOf('buildFullBackupPayload()');
  const confirmAt = fn.indexOf("confirmInApp('استعادة النسخة الاحتياطية'");
  assert.ok(safetyAt > 0, 'يبني نسخة أمان قبل الاستعادة');
  assert.ok(confirmAt > safetyAt, 'نسخة الأمان قبل التأكيد الصريح');
  assert.match(fn, /if\(!safetyBackup\)\{ toast\('تعذّر إنشاء نسخة أمان من بياناتك الحالية — لم تتم الاستعادة'\); return; \}/);
  assert.match(fn, /downloadBackupJsonFile\(safetyBackup, 'نسخة-أمان-قبل-الاستعادة-' \+ new Date\(\)\.toISOString\(\)\.slice\(0,10\) \+ '\.json'\)/);
  assert.match(fn, /تعذّر تنزيل نسخة الأمان — لم تتم الاستعادة/);
  assert.match(fn, /const summary = MatgarUtils\.backupRestoreSummary\(data, file\.name\);/);
  assert.match(fn, /النسخة: \$\{summary\.name\}\\nتاريخها: \$\{summary\.dateText\}\\nمحتواها: \$\{summary\.countsText\}/);
  assert.match(fn, /نُزّلت نسخة أمان من بياناتك الحالية قبل الاستعادة/);
  // لا استعادة قبل التأكيد: الاستدعاء بعد التأكيد فقط.
  assert.ok(fn.indexOf('MatgarCollections.restoreBackup(data, currentUser)') > confirmAt);
});

test('downloadBackupJsonFile يقبل اسم ملف صريحًا لنسخة الأمان', () => {
  assert.match(appSrc, /function downloadBackupJsonFile\(backup, fileName\)\{/);
  assert.match(appSrc, /a\.download = fileName \|\| \('نسخة-استعادة-' \+ \(backup\.partial \? 'جزئية-' : ''\) \+ new Date\(\)\.toISOString\(\)\.slice\(0,10\) \+ '\.json'\);/);
});

/* ---------- ق1: استعادة فوق حالة أحدث (مرتجعة/مجاميع) حذفٌ ثم إنشاء ---------- */
test('ق1 الاستعادة: فاتورة مرتجعة بعد النسخة ووردية بمجاميع أحدث تُستبدلان بقيم النسخة', async () => {
  const seed = restoreSeed();
  seed['stores/main/sales/s1'] = {
    invoiceNo: 1500, cashierId: 'admin1', items: [{ productId: 'p1', qty: 1, price: 15 }],
    subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي',
    received: 15, returned: true, date: 10
  };
  seed['stores/main/shifts/shift1'].totalSales = 999;
  seed['stores/main/shifts/shift1'].cashSales = 999;
  const fake = makeFakeFirestore(seed);
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const result = await repo.restoreBackup({
    schemaVersion: 2, complete: true, shiftsComplete: true,
    products: [{ id: 'p1', name: 'قهوة', qty: 10, sellPrice: 15, deleted: false, active: true }],
    sales: [{ id: 's1', invoiceNo: 1500, cashierId: 'admin1', items: [{ productId: 'p1', qty: 1, price: 15 }], subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي', received: 15, returned: false, date: 10 }],
    moves: [], categories: [],
    shifts: [{ id: 'shift1', shiftNo: 1, status: 'closed', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 15, cashSales: 15, cardSales: 0, walletSales: 0, salesCount: 1 }],
    settings: { storeName: 'مستعاد', taxRate: 0 }
  }, { id: 'admin1', role: 'admin' });
  assert.equal(result.counts.sales, 1);
  assert.equal(fake.get('sales', 's1').returned, false, 'قيمة النسخة لا الحالة الأحدث');
  assert.equal(fake.get('shifts', 'shift1').totalSales, 15);
  assert.equal(fake.get('shifts', 'shift1').status, 'closed');
});

test('ق1 الاستعادة: فاتورة فوق 200 صنف تُرفض قبل أي حذف والموجودة تبقى', async () => {
  const seed = restoreSeed();
  seed['stores/main/sales/s1'] = {
    invoiceNo: 1500, cashierId: 'admin1', items: [{ productId: 'p1', qty: 1, price: 15 }],
    subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي',
    received: 15, returned: true, date: 10
  };
  const fake = makeFakeFirestore(seed);
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  await assert.rejects(
    repo.restoreBackup({
      schemaVersion: 2, complete: true,
      products: [{ id: 'p1', name: 'قهوة', qty: 10, sellPrice: 15, deleted: false, active: true }],
      sales: [{ id: 's1', invoiceNo: 1500, cashierId: 'admin1',
        items: Array.from({ length: 201 }, () => ({ productId: 'p1', qty: 1, price: 0 })),
        subtotal: 0, discount: 0, tax: 0, total: 0, paymentMethod: 'نقدي', received: 0, returned: false, date: 10 }],
      moves: [], categories: [], settings: { storeName: 'مستعاد', taxRate: 0 }
    }, { id: 'admin1', role: 'admin' }),
    /خارج شكل الاستعادة/);
  assert.equal(fake.get('sales', 's1').returned, true, 'لا حذف قبل فحص الشكل');
});
