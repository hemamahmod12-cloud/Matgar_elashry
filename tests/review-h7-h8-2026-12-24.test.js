/* ح-7 وح-8 — نسخة جزئية تُستعاد كأنها كاملة، وسجلات بلا تاريخ تختفي بصمت:
   ح-7: نسخة جزئية (أو قديمة بلا وسم اكتمال) تُستعاد دمجًا بلا حذف؛
   الكاملة وحدها تستبدل. النسخة الجزئية موسومة في حمولتها وملفها وواجهتها.
   ح-8: تاريخ نصي ISO يُحسب في التقارير، وبلا تاريخ يظهر في قسم «بلا تاريخ»
   مع شارة «بيانات جزئية» بدل السقوط الصامت.
   اختبارات سلوكية على بيانات قديمة (كاشير حقيقي) + Firestore وهمي
   يفهم where/orderBy — محلية فقط، لا تحقق حي. */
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

const utilsContext = { window: {}, console };
vm.createContext(utilsContext);
vm.runInContext(sharedSrc, utilsContext);
const utils = utilsContext.window.MatgarUtils;

/* ---------- Firestore وهمي يفهم الاستعلامات (ترتيب أنواع Firestore:
   null < منطقي < رقم < Timestamp < نص) ---------- */
function makeFakeFirestore(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.parse(JSON.stringify(value))]));
  let uid = 'admin1';
  const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const millisOf = value => {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return value;
    if (typeof value === 'object') {
      if (typeof value.toMillis === 'function') return value.toMillis();
      if (typeof value.seconds === 'number') return value.seconds * 1000 + Math.floor((value.nanoseconds || 0) / 1e6);
    }
    return null;
  };
  const rankOf = value => {
    if (value === null || value === undefined) return 0;
    if (typeof value === 'boolean') return 1;
    if (typeof value === 'number') return 2;
    if (typeof value === 'object' && (typeof value.toMillis === 'function' || typeof value.seconds === 'number')) return 3;
    if (typeof value === 'string') return 4;
    return 5;
  };
  const cmpValues = (a, b) => {
    const ra = rankOf(a), rb = rankOf(b);
    if (ra !== rb) return ra - rb;
    if (ra === 2) return a - b;
    if (ra === 3) return millisOf(a) - millisOf(b);
    if (ra === 4) return a < b ? -1 : a > b ? 1 : 0;
    if (ra === 1) return a === b ? 0 : a ? 1 : -1;
    return 0;
  };
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options && options.merge ? (docs.get(ref.path) || {}) : {};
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
    // استعلامات Firestore غير قابلة للتغيير: where/orderBy يعيدان
    // استعلامًا جديدًا؛ إعادة نفس الكائن كانت تخلط شرطي createdAt
    // وdate في استعلام واحد فيُسقط كل الفواتير.
    const makeQuery = (conditions = [], orderBys = [], limitN = null, limitLastN = null) => {
      const query = {
        where(field, op, value) { return makeQuery([...conditions, { field, op, value }], orderBys, limitN, limitLastN); },
        orderBy(field, dir) { return makeQuery(conditions, [...orderBys, { field, dir: dir || 'asc' }], limitN, limitLastN); },
        limit(n) { return makeQuery(conditions, orderBys, n, limitLastN); },
        limitToLast(n) { return makeQuery(conditions, orderBys, limitN, n); },
        count() {
          return { async get() { const snap = await query.get(); return { data: () => ({ count: snap.size }) }; } };
        },
        async get() {
          const prefix = `${pathName}/`;
          let found = [...docs.entries()]
            .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
            .map(([key, data]) => ({ id: key.split('/').at(-1), ref: refFor(key), exists: true, data: () => clone(data) }));
          for (const { field, op, value } of conditions) {
            found = found.filter(doc => {
              const data = doc.data();
              const has = data && Object.prototype.hasOwnProperty.call(data, field)
                && data[field] !== undefined && data[field] !== null;
              if (op === '==') return has && cmpValues(data[field], value) === 0;
              if (op === 'in') return has && Array.isArray(value) && value.some(v => cmpValues(data[field], v) === 0);
              if (!has) return false; // استعلام نطاق لا يرجع مستندًا بلا الحقل أصلًا
              if (op === '>=') return cmpValues(data[field], value) >= 0;
              if (op === '<') return cmpValues(data[field], value) < 0;
              if (op === '<=') return cmpValues(data[field], value) <= 0;
              return false;
            });
          }
          for (const { field, dir } of orderBys) {
            found = found.filter(doc => {
              const data = doc.data();
              return data && data[field] !== undefined && data[field] !== null;
            });
            found.sort((a, b) => (dir === 'desc' ? -1 : 1) * cmpValues(a.data()[field], b.data()[field]));
          }
          if (limitLastN !== null) found = found.slice(-limitLastN);
          else if (limitN !== null) found = found.slice(0, limitN);
          return { docs: found, size: found.length, empty: found.length === 0 };
        },
        onSnapshot() { return () => {}; }
      };
      return query;
    };
    return {
      ...makeQuery(),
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
          for (const op of ops) {
            if (op.kind === 'set') applySet(op.ref, op.data, op.options);
            else if (op.kind === 'update') applySet(op.ref, op.data, { merge: true });
            else docs.delete(op.ref.path);
          }
        }
      };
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

const DAY = 24 * 60 * 60 * 1000;
const isoDaysAgo = days => new Date(Date.now() - days * DAY).toISOString();
const tsDaysAgo = days => ({ seconds: Math.floor((Date.now() - days * DAY) / 1000), nanoseconds: 0 });

/* ================= ح-8: تحويل التاريخ النصي ISO ================= */
test('ح-8: overviewTimestamp يحوّل نص ISO إلى مللي ثانية بدل 0', () => {
  const iso = '2026-12-15T10:00:00.000Z';
  assert.equal(U.overviewTimestamp(iso), Date.parse(iso));
  assert.equal(U.overviewTimestamp('2026-12-15'), Date.parse('2026-12-15'));
  // الرقمي كما كان: رقم ونص رقمي وTimestamp.
  assert.equal(U.overviewTimestamp(1734652800000), 1734652800000);
  assert.equal(U.overviewTimestamp('1734652800000'), 1734652800000);
  assert.equal(U.overviewTimestamp({ seconds: 1734652800 }), 1734652800000);
  assert.equal(U.overviewTimestamp({ toMillis: () => 1734652800000 }), 1734652800000);
  // قمامة وغياب = 0 بلا رمية.
  assert.equal(U.overviewTimestamp('مش تاريخ'), 0);
  assert.equal(U.overviewTimestamp(null), 0);
  assert.equal(U.overviewTimestamp(undefined), 0);
});

test('ح-8: تقرير الفترة يحسب فاتورة بتاريخ ISO في إيراد فترتها', () => {
  const now = Date.now();
  const report = U.storePeriodReport({
    sales: [
      { id: 's-iso', invoiceNo: 101, date: isoDaysAgo(2), total: 100, items: [{ productId: 'p1', qty: 1, price: 100 }], returned: false },
      { id: 's-num', invoiceNo: 102, date: now - 2 * DAY, total: 50, items: [{ productId: 'p1', qty: 1, price: 50 }], returned: false }
    ],
    expenses: [{ id: 'e-iso', date: isoDaysAgo(2), amount: 30, category: 'أخرى' }],
    shifts: [], products: [{ id: 'p1', name: 'قهوة', active: true }],
    productCosts: [], returnAdjustments: [],
    startMs: now - 7 * DAY, endMs: now + DAY,
    previousStartMs: now - 14 * DAY, previousEndMs: now - 7 * DAY
  });
  assert.equal(report.totals.revenue, 150);
  assert.equal(report.totals.invoiceCount, 2);
  assert.equal(report.totals.expenses, 30);
  assert.equal(report.partial, false);
  assert.equal(report.undated.sales.count, 0);
});

test('ح-8: سجل بلا تاريخ لا يدخل أرقام الفترة ويظهر في «بلا تاريخ» مع شارة جزئية', () => {
  const now = Date.now();
  const report = U.storePeriodReport({
    sales: [
      { id: 's-ok', invoiceNo: 101, date: now - 2 * DAY, total: 100, items: [{ productId: 'p1', qty: 1, price: 100 }], returned: false },
      { id: 's-nodate', invoiceNo: 102, total: 250, items: [{ productId: 'p1', qty: 2, price: 125 }], returned: false },
      { id: 's-ret-nodate', invoiceNo: 103, total: 40, items: [{ productId: 'p1', qty: 1, price: 40 }], returned: true }
    ],
    expenses: [
      { id: 'e-ok', date: now - 2 * DAY, amount: 10, category: 'أخرى' },
      { id: 'e-nodate', amount: 40, category: 'كهرباء', note: 'فاتورة قديمة' }
    ],
    shifts: [
      { id: 'sh-ok', shiftNo: 5, status: 'closed', openedAt: now - 2 * DAY, closedAt: now - 2 * DAY + 3600000, openedByName: 'كاشير' },
      { id: 'sh-nodate', shiftNo: 6, status: 'closed', openedByName: 'كاشير' }
    ],
    products: [{ id: 'p1', name: 'قهوة', active: true }],
    productCosts: [], returnAdjustments: [],
    startMs: now - 7 * DAY, endMs: now + DAY,
    previousStartMs: now - 14 * DAY, previousEndMs: now - 7 * DAY
  });
  // بلا تاريخ لا يضخّم الإيراد ولا المصروف.
  assert.equal(report.totals.revenue, 100);
  assert.equal(report.totals.invoiceCount, 1);
  assert.equal(report.totals.expenses, 10);
  // لكنه لا يختفي: قسم «بلا تاريخ» بقائمة.
  assert.equal(report.partial, true);
  assert.equal(report.undated.sales.count, 2);
  assert.equal(report.undated.sales.total, 250);
  assert.equal(report.undated.sales.returnsCount, 1);
  assert.deepEqual(report.undated.sales.items.map(item => item.invoiceNo), [102, 103]);
  assert.equal(report.undated.expenses.count, 1);
  assert.equal(report.undated.expenses.total, 40);
  assert.equal(report.undated.expenses.items[0].category, 'كهرباء');
  assert.equal(report.undated.shifts.count, 1);
  assert.equal(report.undated.shifts.items[0].shiftNo, 6);
  assert.equal(report.shifts.length, 1, 'وردية بلا تاريخ لا تظهر بتاريخ 1970 في قائمة الورديات');
  assert.equal(report.undated.totalCount, 4);
});

test('ح-8: ملخص اليوم يحسب مبيعة ISO اليوم ويُعلّم بلا تاريخ جزئيًا', () => {
  const now = Date.now();
  const summary = U.storeOverviewSummary({
    sales: [
      { id: 's-iso', invoiceNo: 201, date: new Date(now).toISOString(), total: 80, cashierId: 'admin1', items: [] },
      { id: 's-nodate', invoiceNo: 202, total: 60, cashierId: 'admin1', items: [] }
    ],
    expenses: [{ id: 'e-nodate', amount: 25 }],
    products: [], shifts: [],
    currentUser: { id: 'admin1', role: 'admin' }, nowMs: now
  });
  assert.equal(summary.today.total, 80);
  assert.equal(summary.today.count, 1);
  assert.equal(summary.undated.salesCount, 1);
  assert.equal(summary.undated.salesTotal, 60);
  assert.equal(summary.undated.expensesCount, 1);
  assert.equal(summary.partial, true);
});

/* ---------- ح-8: مسار التحميل — نافذة 90 يومًا ---------- */
test('ح-8: قراءة الدخول تعيد فاتورة ISO ومصروف ISO، وتسقط القديم رقميًا', async () => {
  const now = Date.now();
  const saleIso = isoDaysAgo(1);
  const expenseIso = isoDaysAgo(3);
  const fake = makeFakeFirestore({
    'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
    'stores/main/products/p1': { name: 'قهوة', qty: 10, sellPrice: 50, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/sales/s-iso': { invoiceNo: 101, date: saleIso, total: 100, cashierId: 'admin1', items: [], returned: false },
    'stores/main/sales/s-createdat': { invoiceNo: 102, createdAt: tsDaysAgo(2), total: 50, cashierId: 'admin1', items: [], returned: false },
    'stores/main/sales/s-old': { invoiceNo: 103, date: now - 100 * DAY, total: 999, cashierId: 'admin1', items: [], returned: false },
    'stores/main/expenses/e-iso': { date: expenseIso, amount: 30, category: 'أخرى', deleted: false },
    'stores/main/expenses/e-old': { date: now - 100 * DAY, amount: 5, category: 'أخرى', deleted: false }
  });
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'admin1', role: 'admin' });
  const saleIds = state.sales.map(sale => sale.id);
  assert.ok(saleIds.includes('s-iso'), 'فاتورة بتاريخ نصي ISO تدخل النافذة');
  assert.ok(saleIds.includes('s-createdat'), 'فاتورة بـ createdAt فقط تدخل النافذة');
  assert.ok(!saleIds.includes('s-old'), 'فاتورة أقدم من النافذة لا تدخل');
  const isoSale = state.sales.find(sale => sale.id === 's-iso');
  assert.equal(typeof isoSale.date, 'number');
  assert.equal(isoSale.date, Date.parse(saleIso));
  const expenseIds = state.expenses.map(expense => expense.id);
  assert.ok(expenseIds.includes('e-iso'), 'مصروف بتاريخ ISO يدخل');
  assert.ok(!expenseIds.includes('e-old'), 'مصروف أقدم من النافذة لا يدخل');
  const isoExpense = state.expenses.find(expense => expense.id === 'e-iso');
  assert.equal(typeof isoExpense.date, 'number');
});

test('ح-8: مصروف بلا حقل تاريخ لا يصل في قراءة النافذة، ويصل في التاريخ الكامل', async () => {
  const fake = makeFakeFirestore({
    'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
    'stores/main/products/p1': { name: 'قهوة', qty: 10, sellPrice: 50, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/expenses/e-nodate': { amount: 77, category: 'أخرى', note: 'بلا تاريخ', deleted: false }
  });
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'admin1', role: 'admin' });
  assert.ok(!state.expenses.some(expense => expense.id === 'e-nodate'),
    'استعلام where(date) لا يرجع مستندًا بلا الحقل أصلًا — قيد موثّق لا صمت');
  const full = await repo.fetchFullHistory({ id: 'admin1', role: 'admin' });
  assert.ok(full.expenses.some(expense => expense.id === 'e-nodate'),
    'التاريخ الكامل (بلا where) يصل للسجل بلا تاريخ فيظهر في قسم «بلا تاريخ»');
});

test('ح-8: استعادة نسخة تطبّع تاريخ ISO إلى رقم ولا تختم بلا تاريخ بيومها', async () => {
  const iso = isoDaysAgo(4);
  const fake = makeFakeFirestore({
    'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 2 }
  });
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const result = await repo.restoreBackup({
    schemaVersion: 2,
    complete: true,
    products: [{ id: 'p9', name: 'شاي', qty: 3, sellPrice: 15, deleted: false, active: true }],
    sales: [{ id: 's-iso', invoiceNo: 1500, cashierId: 'admin1', items: [{ productId: 'p9', qty: 1, price: 15 }], subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي', received: 15, returned: false, date: iso }],
    moves: [{ id: 'm-iso', productId: 'p9', productName: 'شاي', type: 'out', qty: 1, saleId: 's-iso', source: 'sale', byUserId: 'admin1', date: iso }],
    expenses: [{ id: 'e-iso', date: iso, amount: 20, category: 'أخرى' }],
    shifts: [{ id: 'sh-iso', shiftNo: 1, status: 'closed', openedAt: iso, openedById: 'admin1', openingCash: 0 }],
    categories: [], settings: {}
  }, { id: 'admin1', role: 'admin' });
  assert.equal(result.undated.sales, 0);
  assert.equal(result.undated.shifts, 0);
  assert.equal(fake.get('sales', 's-iso').date, Date.parse(iso));
  assert.equal(fake.get('expenses', 'e-iso').date, Date.parse(iso));
  assert.equal(fake.get('shifts', 'sh-iso').openedAt, Date.parse(iso));
});

/* ================= ح-7: اكتمال النسخة ================= */
test('ح-7: وسم اكتمال النسخة — كاملة وجزئية وقديمة بلا وسم', () => {
  const complete = utils.backupCompleteness({ complete: true, partial: false, windowStartMs: 0 });
  assert.equal(complete.status, 'complete');
  assert.equal(complete.mergeOnly, false);
  const partial = utils.backupCompleteness({ complete: false, partial: true, windowStartMs: Date.now() - 90 * DAY });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.partial, true);
  assert.equal(partial.mergeOnly, true);
  assert.match(partial.label, /جزئية/);
  const legacy = utils.backupCompleteness({ schemaVersion: 2 });
  assert.equal(legacy.status, 'unknown');
  assert.equal(legacy.mergeOnly, true);
  assert.match(legacy.label, /غير معلن/);
});

test('ح-7: ملخص الاستعادة يصرّح بجزئية النسخة ودمجها بلا حذف', () => {
  const partial = utils.backupRestoreSummary({
    exportedAt: Date.now(), complete: false, partial: true, windowStartMs: Date.now() - 90 * DAY,
    products: [{}], sales: [{}, {}]
  }, 'نسخة-استعادة-جزئية.json');
  assert.equal(partial.mergeOnly, true);
  assert.match(partial.completenessText, /جزئية/);
  assert.equal(partial.countsText, '1 منتج، 2 فاتورة');
  const complete = utils.backupRestoreSummary({
    exportedAt: Date.now(), complete: true, products: [{}], sales: [{}]
  }, 'نسخة.json');
  assert.equal(complete.mergeOnly, false);
  assert.match(complete.completenessText, /كاملة/);
  const legacy = utils.backupRestoreSummary({ products: [{}], sales: [{}] }, 'قديمة.json');
  assert.equal(legacy.mergeOnly, true);
  assert.match(legacy.completenessText, /غير معلن/);
});

test('ح-7: ملف Excel للنسخة يحمل تحذير «جزئية» في ورقة الملخص', () => {
  const sheets = utils.backupXlsxSheets({
    schemaVersion: 2, exportedAt: Date.now(), complete: false, partial: true,
    windowStartMs: Date.now() - 90 * DAY,
    products: [], sales: [], moves: [], shifts: [], expenses: [], customers: [], settings: {}
  }, { storeName: 'متجر' });
  const summaryText = JSON.stringify(sheets[0].rows);
  assert.match(summaryText, /جزئية/);
  const full = utils.backupXlsxSheets({
    schemaVersion: 2, exportedAt: Date.now(), complete: true,
    products: [], sales: [], moves: [], shifts: [], expenses: [], customers: [], settings: {}
  }, { storeName: 'متجر' });
  assert.doesNotMatch(JSON.stringify(full[0].rows), /جزئية/);
});

test('ح-7: شيت التقرير يضيف ورقة «بلا تاريخ» ويعلّم حالته جزئية', () => {
  const now = Date.now();
  const report = U.storePeriodReport({
    sales: [{ id: 's-nodate', invoiceNo: 102, total: 250, items: [], returned: false }],
    expenses: [], shifts: [], products: [], productCosts: [], returnAdjustments: [],
    startMs: now - 7 * DAY, endMs: now + DAY,
    previousStartMs: now - 14 * DAY, previousEndMs: now - 7 * DAY
  });
  const sheets = utils.periodReportXlsxSheets(report, { title: 'تقرير', storeName: 'متجر', periodLabel: 'آخر 7 أيام', generatedLabel: 'اليوم' });
  const names = sheets.map(sheet => sheet.name);
  assert.ok(names.includes('بلا تاريخ'), 'ورقة بلا تاريخ موجودة');
  const summaryText = JSON.stringify(sheets[0].rows);
  assert.match(summaryText, /بلا تاريخ/);
});

/* ---------- ح-7: الاستعادة — دمج بلا حذف للجزئية والقديمة ---------- */
const restoreSeed = () => ({
  'stores/main/users/admin1': { name: 'مدير', username: 'manager1', role: 'admin', active: true },
  'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
  'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
  'stores/main/invoiceCounters/shift': { nextShiftNo: 2 },
  'stores/main/products/p-old': { name: 'قديم', qty: 1, sellPrice: 10, deleted: false, active: true, sizes: [], modifiers: [] },
  'stores/main/products/p-mid': { name: 'وسط النافذة', qty: 1, sellPrice: 10, deleted: false, active: true, sizes: [], modifiers: [] },
  'stores/main/sales/s-old': { invoiceNo: 900, cashierId: 'admin1', items: [{ productId: 'p-old', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي', received: 10, returned: false, date: 1000 },
  'stores/main/sales/s-mid': { invoiceNo: 901, cashierId: 'admin1', items: [{ productId: 'p-mid', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي', received: 10, returned: false, date: Date.now() - 10 * DAY },
  'stores/main/stockMoves/m-old': { productId: 'p-old', productName: 'قديم', type: 'out', qty: 1, saleId: 's-old', source: 'sale', byUserId: 'admin1', date: 1000 },
  'stores/main/expenses/e-old': { date: 1000, amount: 5, category: 'أخرى', deleted: false },
  'stores/main/shifts/shift-old': { shiftNo: 1, status: 'closed', openedAt: 1000, openedById: 'admin1', openedByName: 'مدير', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, salesCount: 0 },
  'stores/main/customers/01012345678': { name: 'عميل قديم', phone: '01012345678', ordersCount: 1, totalSpent: 10, createdAt: { seconds: 1 }, updatedAt: { seconds: 1 }, createdBy: 'admin1', updatedBy: 'admin1' }
});

const windowBackup = ({ complete, partial, windowStartMs }) => ({
  schemaVersion: 2,
  ...(complete !== undefined ? { complete } : {}),
  ...(partial !== undefined ? { partial } : {}),
  ...(windowStartMs !== undefined ? { windowStartMs } : {}),
  products: [{ id: 'p9', name: 'شاي', qty: 3, sellPrice: 15, deleted: false, active: true }],
  sales: [{ id: 's9', invoiceNo: 1500, cashierId: 'admin1', items: [{ productId: 'p9', qty: 1, price: 15 }], subtotal: 15, discount: 0, tax: 0, total: 15, paymentMethod: 'نقدي', received: 15, returned: false, date: Date.now() - DAY }],
  moves: [{ id: 'm9', productId: 'p9', productName: 'شاي', type: 'out', qty: 1, saleId: 's9', source: 'sale', byUserId: 'admin1', date: Date.now() - DAY }],
  categories: ['مشروبات'],
  suppliers: [],
  parked: [],
  expenses: [],
  shifts: [],
  customers: [{ id: '01099999999', name: 'عميل جديد', phone: '01099999999' }],
  settings: { storeName: 'مستعاد', taxRate: 0 },
  shiftsComplete: true,
  parkedComplete: true
});

test('ح-7: استعادة نسخة جزئية تدمج بلا حذف — الأقدم من النافذة باقٍ', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const result = await repo.restoreBackup(
    windowBackup({ complete: false, partial: true, windowStartMs: Date.now() - 90 * DAY }),
    { id: 'admin1', role: 'admin' });
  assert.equal(result.mergeOnly, true);
  assert.ok(result.keptOlderCount >= 5, `محفوظ قديم: ${result.keptOlderCount}`);
  assert.ok(fake.get('sales', 's-old'), 'فاتورة أقدم من النافذة باقية');
  assert.ok(fake.get('sales', 's-mid'), 'فاتورة داخل النافذة غير موجودة في النسخة باقية (دمج لا استبدال)');
  assert.ok(fake.get('products', 'p-old'), 'منتج قديم باقٍ');
  assert.ok(fake.get('stockMoves', 'm-old'), 'حركة مخزون قديمة باقية');
  assert.ok(fake.get('expenses', 'e-old'), 'مصروف قديم باقٍ');
  assert.ok(fake.get('shifts', 'shift-old'), 'وردية قديمة باقية');
  assert.ok(fake.get('customers', '01012345678'), 'عميل قديم باقٍ');
  assert.equal(fake.get('sales', 's9').invoiceNo, 1500, 'فاتورة النسخة دخلت');
  assert.equal(fake.get('products', 'p9').name, 'شاي');
  assert.equal(result.counts.sales, 3, 'العدّ بعد الاستعادة = نسخة + محفوظ');
});

test('ح-7: نسخة قديمة بلا وسم اكتمال تُستعاد دمجًا أيضًا — لا افتراض أنها كاملة', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const backup = windowBackup({});
  delete backup.shiftsComplete;
  delete backup.parkedComplete;
  const result = await repo.restoreBackup(backup, { id: 'admin1', role: 'admin' });
  assert.equal(result.mergeOnly, true);
  assert.ok(fake.get('sales', 's-old'), 'فاتورة قديمة باقية');
  assert.ok(fake.get('products', 'p-old'), 'منتج قديم باقٍ');
  assert.equal(fake.get('sales', 's9').invoiceNo, 1500);
});

test('ح-7: نسخة كاملة معلنة تستبدل كما قبل — الزائد يُحذف', async () => {
  const fake = makeFakeFirestore(restoreSeed());
  fake.setUid('admin1');
  const repo = loadRepository(fake);
  const result = await repo.restoreBackup(
    windowBackup({ complete: true, partial: false, windowStartMs: 0 }),
    { id: 'admin1', role: 'admin' });
  assert.equal(result.mergeOnly, false);
  assert.equal(result.keptOlderCount, 0);
  assert.equal(fake.get('sales', 's-old'), undefined, 'فاتورة قديمة حُذفت في الكاملة');
  assert.equal(fake.get('sales', 's-mid'), undefined);
  assert.equal(fake.get('products', 'p-old'), undefined);
  assert.equal(fake.get('stockMoves', 'm-old'), undefined);
  assert.equal(fake.get('expenses', 'e-old'), undefined);
  assert.equal(fake.get('shifts', 'shift-old'), undefined);
  assert.equal(fake.get('customers', '01012345678'), undefined);
  assert.equal(result.counts.sales, 1);
  assert.equal(result.counts.products, 1);
});

/* ---------- ح-7/ح-8: واجهة app.js ---------- */
test('ح-7: buildBackupPayload يوسم الكاملة والجزئية ونافذتها', () => {
  const fn = appSrc.slice(appSrc.indexOf('function buildBackupPayload'));
  assert.match(fn, /complete:\s*!cashierScoped\s*&&\s*\(fromFullHistory\s*\|\|\s*!windowed\)/);
  assert.match(fn, /partial:\s*cashierScoped\s*\|\|\s*\(windowed\s*&&\s*!fromFullHistory\)/);
  assert.match(fn, /windowStartMs/);
  // القصّ ليس مجرد تفعيل السحابة: حالة محلية كاملة بلا نافذة
  // مقروءة وبلا فشل سحابي تبقى كاملة (كحالة مزروعة في اختبار e2e)؛
  // المقصوصة فقط قراءة نافذة فعلية أو لقطة بعد فشل سحابي.
  assert.match(fn, /historyWindowStartMs > 0/);
  assert.match(fn, /storageMode === 'firebase-fallback'/);
  assert.doesNotMatch(fn, /const windowed = COLLECTIONS_BACKEND_ENABLED;/);
  const full = appSrc.slice(appSrc.indexOf('async function buildFullBackupPayload'));
  assert.match(full, /return buildBackupPayload\(\);/);
});

test('ح-7: التصدير يحذّر من الجزئية ولا يسجّلها نجاحًا أسبوعيًا، واسم ملفها موسوم', () => {
  const exportFn = appSrc.slice(appSrc.indexOf('async function exportBackup()'));
  assert.match(exportFn, /if\s*\(\s*backup\.partial\s*\)/);
  assert.match(exportFn, /نسخة جزئية/);
  assert.match(exportFn, /if\s*\(\s*!backup\.partial\s*\)\s*recordWeeklyBackupSuccess/);
  const jsonFn = appSrc.slice(appSrc.indexOf('async function exportBackupJson()'));
  assert.match(jsonFn, /if\s*\(\s*backup\.partial\s*\)/);
  assert.match(jsonFn, /نسخة استعادة جزئية/);
  assert.match(jsonFn, /if\s*\(\s*!backup\.partial\s*\)\s*recordWeeklyBackupSuccess/);
  assert.match(appSrc, /'نسخة-احتياطية-' \+ \(backup\.partial \? 'جزئية-' : ''\)/);
  assert.match(appSrc, /'نسخة-استعادة-' \+ \(backup\.partial \? 'جزئية-' : ''\)/);
  assert.match(appSrc, /'نسخة-استعادة-' \+ \(backup\.partial \? 'جزئية-' : ''\)/);
  const weekly = appSrc.slice(appSrc.indexOf('async function runWeeklyBackupDownload'));
  assert.match(weekly, /if\s*\(\s*backup\.partial\s*\)\s*return 'partial'/);
});

test('ح-7: تأكيد الاستعادة يصرّح بالدمج للجزئية، والمسار المحلي يدمج لا يستبدل', () => {
  const fn = appSrc.slice(appSrc.indexOf('function importBackup'));
  assert.match(fn, /summary\.completenessText/);
  assert.match(fn, /ستُدمج|دمجًا بلا حذف/);
  // ح-3: الدمج المحلي كله في دالة نقية مختبَرة سلوكيًا
  // (plan-b-data-critical) لا أسطر استبدال متفرقة.
  assert.match(fn, /mergeLocalBackupRestore\(state, data\)/);
  assert.match(fn, /mergeOnly/);
});

test('ح-8: تقارير app.js تحسب التاريخ ISO لا Number(التاريخ)، وشاشة الفترة تعرض «بلا تاريخ»', () => {
  const reports = appSrc.slice(appSrc.indexOf('function renderReports()'), appSrc.indexOf('async function exportReportsCsv()'));
  assert.doesNotMatch(reports, /Number\(s\.date\)/);
  assert.match(reports, /overviewTimestamp\(s\.date/);
  const csv = appSrc.slice(appSrc.indexOf('async function exportReportsCsv()'), appSrc.indexOf('document.getElementById(\'exportReportBtn\')'));
  assert.doesNotMatch(csv, /Number\(s\.date\)/);
  assert.match(csv, /overviewTimestamp\(s\.date/);
  const period = appSrc.slice(appSrc.indexOf('function renderPeriodReport()'));
  assert.match(period, /بلا تاريخ/);
  assert.match(period, /undated/);
  assert.match(appSrc, /undatedPartial/);
});
