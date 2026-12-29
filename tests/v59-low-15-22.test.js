/* إصلاحات v59 المنخفضة 15–22 — كل عيب باختبار على بيانات قديمة/ناقصة.
   الوحدات النقية تُنفَّذ فعلًا (shared-utils، data-schema، المستودع
   بمستودع وهمي)؛ ومسارات app.js المتصلة بالـDOM تُختبر باستخراج
   الدالة الحقيقية وتنفيذها (التقليم) أو بفحص مصدري دقيق حيث لا
   يمكن التنفيذ بلا متصفح (مصروفات اللوحة، الاستعادة المحلية،
   إعادة حساب المتوقع عند الإغلاق). */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('src/app.js');
const repoSrc = read('src/collections-repository.js');
const sharedSrc = read('src/shared-utils.js');
const Schema = require(path.join(root, 'src/data-schema.js'));

const HOUR = 3600000;
const NOW = new Date(2026, 11, 19, 12).getTime();
const TODAY = new Date(2026, 11, 19, 10).getTime();
const YESTERDAY = new Date(2026, 11, 18, 10).getTime();

/* ---------- تحميل shared-utils ---------- */
const utilsCtx = { window: {}, console };
vm.createContext(utilsCtx);
vm.runInContext(sharedSrc, utilsCtx);
const U = utilsCtx.window.MatgarUtils;

/* ================= 15) ملخص واتساب والطابور ================= */
test('15: فواتير الأوفلاين المعلقة تُذكر في الملخص كجزئية ولا تدخل في المبيعات', () => {
  const summary = U.dailyWhatsappSummary({
    sales: [{ date: TODAY, total: 100, returned: false, items: [] }],
    expenses: [], products: [], shifts: [],
    queueItems: [
      // فاتورة معلقة اليوم في الطابور (لقطة الأوفلاين الحقيقية)
      { type: 'SALE', status: 'pending', createdAt: TODAY,
        payload: { total: 60, soldAtMs: TODAY, items: [] } },
      // قيد المزامنة الآن تُحسب أيضًا
      { type: 'SALE', status: 'syncing', createdAt: TODAY,
        payload: { total: 40, soldAtMs: TODAY, items: [] } },
      // أمس لا تدخل في ملخص اليوم
      { type: 'SALE', status: 'pending', createdAt: YESTERDAY,
        payload: { total: 999, soldAtMs: YESTERDAY, items: [] } },
      // مكتملة/محذوفة من الطابور لا تُحسب
      { type: 'SALE', status: 'done', createdAt: TODAY,
        payload: { total: 500, soldAtMs: TODAY, items: [] } },
      // عنصر بلا payload (سجل تالف) لا يكسر الملخص
      { type: 'SALE', status: 'pending', createdAt: TODAY }
    ],
    nowMs: NOW
  });
  assert.equal(summary.salesTotal, 100, 'المبيعات المزامَنة وحدها');
  assert.equal(summary.invoiceCount, 1);
  assert.equal(summary.pendingCount, 2);
  assert.equal(summary.pendingTotal, 100);
  assert.match(summary.message, /فواتير معلقة في طابور الأوفلاين \(جزئية حتى المزامنة\): 2 فاتورة/);
  assert.match(summary.message, /غير محسوبة في المبيعات أعلاه/);
});

test('15: بلا طابور يذكر الملخص صراحة أنه لا يوجد معلق، وفاتورة مرتجعة معلقة لا تُحسب', () => {
  const summary = U.dailyWhatsappSummary({
    sales: [], expenses: [], products: [], shifts: [],
    queueItems: [
      { type: 'SALE', status: 'pending', createdAt: TODAY,
        payload: { total: 70, soldAtMs: TODAY, returned: true, items: [] } }
    ],
    nowMs: NOW
  });
  assert.equal(summary.pendingCount, 0);
  assert.equal(summary.pendingTotal, 0);
  assert.match(summary.message, /فواتير معلقة في طابور الأوفلاين: لا يوجد/);
  // الواجهة تمرر الطابور فعلًا للملخص
  assert.match(app, /queueItems: \(window\.MatgarOfflineQueue\)/);
  assert.match(app, /MatgarOfflineQueue\.list\(\)\.catch\(\(\) => \[\]\)/);
});

/* ================= 16) قائمة العملاء «أحدث 500» ================= */
function makeFakeFirestore(seed, opts = {}) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => JSON.parse(JSON.stringify(v));
  function collectionFor(pathName) {
    let orderField = null;
    let limitCount = Infinity;
    const query = {
      where() { return query; },
      orderBy(field) {
        if (opts.throwOnOrderBy) {
          throw Object.assign(new Error('FAILED_PRECONDITION: requires an index'), { code: 'failed-precondition' });
        }
        orderField = field; return query;
      },
      limit(n) { limitCount = n; return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          // مثل Firestore: المستند بلا حقل الترتيب مستبعد.
          .filter(item => orderField === null || item.data[orderField] !== undefined)
          .sort((a, b) => {
            if (orderField === null) return 0;
            const num = v => (v && typeof v === 'object' ? (v.seconds || 0) : Number(v || 0));
            return num(b.data[orderField]) - num(a.data[orderField]);
          })
          .slice(0, limitCount)
          .map(item => ({ id: item.id, exists: true, data: () => clone(item.data) }));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return { ...query, doc(id) { return { id, path: `${pathName}/${id}` }; } };
  }
  const db = {
    collection(name) {
      if (name === 'stores') {
        return { doc: () => ({ collection: n => collectionFor(`stores/main/${n}`) }) };
      }
      return collectionFor(name);
    }
  };
  const firebase = {
    firestore: Object.assign(() => db, {
      FieldValue: { serverTimestamp: () => ({ __ts: true }), delete: () => ({ __del: true }) },
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid: 'admin1' } })
  };
  return { firebase };
}
function loadRepository(fake) {
  const ctx = {
    console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(repoSrc, ctx);
  return ctx.MatgarCollections;
}
const customerSeed = {
  'stores/main/customers/01000000001': {
    name: 'قديم بلا updatedAt', phone: '01000000001', createdAt: { seconds: 1000 }
  },
  'stores/main/customers/01000000002': {
    name: 'وسط', phone: '01000000002',
    createdAt: { seconds: 2000 }, updatedAt: { seconds: 2000 }
  },
  'stores/main/customers/01000000003': {
    name: 'أحدث', phone: '01000000003',
    createdAt: { seconds: 3000 }, updatedAt: { seconds: 3000 }
  }
};

test('16: الترتيب خادميًا بأحدث updatedAt، والقديم بلا الحقل يُدمج لا يُخفى', async () => {
  const repo = loadRepository(makeFakeFirestore(customerSeed));
  const list = await repo.listCustomers(200);
  assert.deepEqual(Array.from(list, c => c.id),
    ['01000000003', '01000000002', '01000000001']);
});

test('16: عند امتلاء السقف يرجع أحدث N فعلًا (القديم خارج السقف لا يدخل)', async () => {
  const repo = loadRepository(makeFakeFirestore(customerSeed));
  const list = await repo.listCustomers(2);
  assert.deepEqual(Array.from(list, c => c.id), ['01000000003', '01000000002']);
});

test('16: فشل orderBy (بلا فهرس) يسقط للاستعلام القديم بدل كسر الشاشة', async () => {
  const repo = loadRepository(makeFakeFirestore(customerSeed, { throwOnOrderBy: true }));
  const list = await repo.listCustomers(200);
  assert.deepEqual(Array.from(list, c => c.id),
    ['01000000003', '01000000002', '01000000001']);
});

/* ================= 17) مصروفات اللوحة بلا حد أعلى ================= */
test('17: مصروفات اللوحة والتقرير الدوري محصورة في [start, الآن+5د] كالمبيعات', () => {
  const expenseFilters = [...app.matchAll(/const periodExpenses = \(state\.expenses\|\|\[\]\)\.filter\(ex => [^;]+;/g)]
    .map(m => m[0]);
  assert.equal(expenseFilters.length, 2, 'مرشحا مصروفات (لوحة + تصدير)');
  for (const filter of expenseFilters) {
    // ح-8: التاريخ عبر overviewTimestamp (يحسب ISO) مع حد أعلى كما كان.
    assert.match(filter, /MatgarUtils\.overviewTimestamp\(ex\.date\) >= start/);
    assert.match(filter, /MatgarUtils\.overviewTimestamp\(ex\.date\) <= Date\.now\(\) \+ 300000/,
      `مرشح بلا حد أعلى: ${filter}`);
  }
  // مصروف مستقبلي بعيد (تاريخ خاطئ/قديم مدخل خطأ) لا يدخل في مصروفات اليوم
  const start = new Date(2026, 11, 19).getTime();
  const inRange = ex => Number(ex.date || 0) >= start && Number(ex.date || 0) <= Date.now() + 300000;
  assert.equal(inRange({ date: TODAY, amount: 50 }), true);
  assert.equal(inRange({ date: Date.now() + 30 * 24 * 3600000, amount: 9999 }), false);
  assert.equal(inRange({ date: YESTERDAY, amount: 10 }), false);
});

/* ================= 18) مسار الاستعادة المحلي ================= */
test('18: نسخة قديمة بلا moves/suppliers تُقبل وتحفظ الحالية في المسار المحلي', () => {
  const fn = app.slice(app.indexOf('function importBackup'));
  const body = fn.slice(0, fn.indexOf('/* ================= INIT ================= */'));
  assert.match(body, /const requiredKeys = \['products','sales'\]/,
    'moves لم تعد مطلوبة');
  assert.doesNotMatch(body, /requiredKeys = \['products','sales','moves'\]/);
  // ح-3: غياب حقل يحفظ الحالي والجزئية تدمج — في دالة نقية
  // مختبَرة سلوكيًا (plan-b-data-critical)، لا استبدال متفرق.
  assert.match(body, /mergeLocalBackupRestore\(state, data\)/);
  assert.doesNotMatch(body, /state\.suppliers = Array\.isArray\(data\.suppliers\) \? data\.suppliers : \[\]/);
  // المستودع نفسه: غياب moves لا يمس الحركات الحالية
  assert.match(repoSrc, /if \(name === 'stockMoves'\) return hasMoves;/);
  assert.match(repoSrc, /if \(name === 'suppliers'\) return Array\.isArray\(data\.suppliers\);/);
});

/* ================= 19) التطبيع: مصروف بلا مبلغ، هاتف مولّد ================= */
// normalizeAll يرجع {report, patches}؛ السجلات المطبَّعة تُبنى بتطبيق الرقع.
const applyPatch = (doc, patch) => {
  const out = { ...doc };
  Object.entries(patch).forEach(([field, value]) => {
    if (value === Schema.DELETE_FIELD) delete out[field];
    else out[field] = value;
  });
  return out;
};
const normalizeLegacy = legacy => {
  const { report, patches } = Schema.normalizeAll(legacy, { now: NOW, adminUid: 'admin1' });
  const normalized = {};
  Object.entries(legacy).forEach(([name, list]) => {
    normalized[name] = list.map(doc => {
      const entry = patches.find(p => p.collection === name && p.id === String(doc.id));
      return entry ? applyPatch(doc, entry.patch) : doc;
    });
  });
  return { normalized, report, patches };
};
test('19: مصروف بلا مبلغ يُبلَّغ في unfixable ولا يُصفَّر بصمت', () => {
  const legacy = {
    products: [], categories: [], suppliers: [], productCosts: [],
    customers: [], users: [], shifts: [], sales: [],
    expenses: [
      { id: 'e1', title: 'غاز', date: 1700000000000 }, // بلا amount
      { id: 'e2', amount: 'abc', title: 'نص غير رقمي', date: 1700000000000 },
      { id: 'e3', amount: 0, title: 'صفر حقيقي', date: 1700000000000 },
      { id: 'e4', amount: '75.50', title: 'نص رقمي', date: 1700000000000 }
    ],
    parkedOrders: [], purchaseOrders: [], stockCounts: [], invoiceCounters: []
  };
  const { normalized, report, patches } = normalizeLegacy(legacy);
  const byId = id => normalized.expenses.find(e => e.id === id);
  assert.ok(!('amount' in byId('e1')), 'بلا مبلغ يبقى بلا مبلغ');
  // نص غير رقمي: الرقعة لا تمس amount إطلاقًا (تبقى القيمة الأصلية
  // كما هي، لا تُستبدل بصفر) ويُبلَّغ في unfixable
  const e2Patch = patches.find(p => p.collection === 'expenses' && p.id === 'e2');
  assert.ok(e2Patch && !('amount' in e2Patch.patch), 'لا رقعة مبلغ لمصروف غير مقروء');
  assert.equal(byId('e2').amount, 'abc', 'القيمة الأصلية غير المقروءة تُترك كما هي');
  assert.equal(byId('e3').amount, 0, 'صفر حقيقي يُحفظ');
  assert.equal(byId('e4').amount, 75.5, 'نص رقمي يُقرأ');
  assert.ok(report.collections.expenses.unfixable.some(u => u.id === 'e1'));
  assert.ok(report.collections.expenses.unfixable.some(u => u.id === 'e2'));
  assert.ok(!report.collections.expenses.unfixable.some(u => u.id === 'e3'));
  // إعادة التشغيل: صفر كتابة (الإبلاغ ليس رقعة)
  const second = normalizeLegacy(normalized);
  const expensePatches = second.patches.filter(p => p.collection === 'expenses');
  assert.equal(expensePatches.length, 0, 'لا كتابة في التشغيل الثاني');
});

test('19: معرّف عميل مولّد لا يُختم كهاتف، والهاتف الحقيقي يُحفظ', () => {
  const legacy = {
    products: [], categories: [], suppliers: [], productCosts: [],
    customers: [
      { id: 'cust-9f3a2b', name: 'عميل بمعرّف مولّد' },
      { id: '01001234567', name: 'عميل برقم', phone: 'wrong' },
      { id: '01009998877', name: 'عميل برقم صالح', phone: '01009998877' },
      { id: 'cust-77', name: 'مولّد لكن له هاتف', phone: '01001112233' }
    ],
    users: [], shifts: [], sales: [], expenses: [],
    parkedOrders: [], purchaseOrders: [], stockCounts: [], invoiceCounters: []
  };
  const { normalized, report } = normalizeLegacy(legacy);
  const byId = id => normalized.customers.find(c => c.id === id);
  assert.ok(!('phone' in byId('cust-9f3a2b')) || byId('cust-9f3a2b').phone === '',
    'معرّف مولّد لا يصبح هاتفًا');
  assert.ok(report.collections.customers.unfixable.some(u => u.id === 'cust-9f3a2b' && /تليفون/.test(u.reason)));
  assert.equal(byId('01001234567').phone, '01001234567', 'المعرّف الرقمي يُصحح الهاتف الخاطئ');
  assert.equal(byId('01009998877').phone, '01009998877');
  assert.equal(byId('cust-77').phone, '01001112233', 'هاتف حاضر صالح يُترك كما هو');
  assert.ok(!report.collections.customers.unfixable.some(u => u.id === 'cust-77' && /تليفون/.test(u.reason)));
});

/* ================= 20) المتوقع لحظة الإغلاق ================= */
test('20: معالج الإغلاق يعيد حساب المتوقع لحظة التأكيد لا لحظة فتح النافذة', () => {
  const fn = app.slice(app.indexOf("getElementById('closeShiftBtn').addEventListener"));
  const handler = fn.slice(0, fn.indexOf('async function closeOtherCashierShift'));
  assert.match(handler, /const summary = MatgarUtils\.shiftCloseSummary\(shift, state\.sales, state\.expenses, closingCash, Date\.now\(\), state\.shifts, state\.returnAdjustments, state\.returnAdjustmentsTruncated\);/);
  assert.match(handler, /const freshExpectedCash = summary\.expectedCash;/);
  assert.match(handler, /closeShift\(shift\.id, \{\s*closedAt: Date\.now\(\), closingCash, expectedCash: freshExpectedCash/);
  assert.match(handler, /shift\.expectedCash = freshExpectedCash; shift\.expensesTotal = summary\.shiftExpenses; shift\.cashReturnsOtherShift = summary\.cashReturnsOtherShift; shift\.cashDifference = closingCash - freshExpectedCash/);
  assert.match(handler, /أُعيد حساب النقد المتوقع لحظة الإغلاق/);
  // إثبات الفرق عدديًا: بيع وصل بعد فتح النافذة يغيّر المتوقع
  const shift = { id: 's1', openingCash: 100, openedAt: TODAY - HOUR };
  const before = U.shiftCashSummary(shift,
    [{ shiftId: 's1', date: TODAY, total: 50, paymentMethod: 'نقدي', returned: false }], []).expectedCash;
  const after = U.shiftCashSummary(shift,
    [{ shiftId: 's1', date: TODAY, total: 50, paymentMethod: 'نقدي', returned: false },
     { shiftId: 's1', date: TODAY, total: 30, paymentMethod: 'نقدي', returned: false }], []).expectedCash;
  assert.equal(before, 150);
  assert.equal(after, 180, 'بيع لاحق يرفع المتوقع — الحساب القديم كان يفوته');
});

/* ================= 21) تصنيف أخطاء الصحة بالعملية نفسها ================= */
test('21: خطأ حفظ إعدادات لا يُوسم قديمًا بمزامنة مبيعات غير ذات صلة', () => {
  const settingsError = [{ source: 'حفظ البيانات (settings)', message: 'permission-denied', at: NOW - 2 * HOUR, lastAt: NOW - 2 * HOUR, count: 3 }];
  const salesError = [{ source: 'حفظ البيانات (sales)', message: 'boom', at: NOW - 2 * HOUR, lastAt: NOW - 2 * HOUR, count: 1 }];
  // مزامنة عامة بعد الخطأ + نجاح موثّق لحفظ المبيعات فقط
  const perSource = { 'حفظ البيانات (sales)': NOW - HOUR };
  const f = U.healthErrorFreshness([...settingsError, ...salesError], NOW - HOUR, perSource);
  assert.equal(f.stale.length, 1, 'المبيعات وحدها قديمة بنجاح عمليتها');
  assert.equal(f.stale[0].source, 'حفظ البيانات (sales)');
  assert.equal(f.fresh.length, 1, 'الإعدادات تبقى حديثة بلا نجاح لعمليتها');
  assert.equal(f.fresh[0].source, 'حفظ البيانات (settings)');
  // نجاح حفظ إعدادات لاحق يُقدّم الخطأ فعلًا
  const f2 = U.healthErrorFreshness(settingsError, NOW - HOUR,
    { 'حفظ البيانات (settings)': NOW - 30 * 60000 });
  assert.equal(f2.stale.length, 1);
  assert.equal(f2.fresh.length, 0);
});

test('21: بلا خريطة نجاحات يبقى السلوك القديم (مزامنة عامة) — توافق خلفي', () => {
  const old = [{ source: 'حفظ البيانات (products)', message: 'permission-denied', at: NOW - 48 * HOUR, lastAt: NOW - 48 * HOUR, count: 7 }];
  const f = U.healthErrorFreshness(old, NOW - HOUR);
  assert.equal(f.stale.length, 1);
  assert.equal(f.fresh.length, 0);
  // systemHealthChecks يمرر الخريطة ويصنّف خطأ الإعدادات تحذيرًا رغم مزامنة لاحقة
  const h = U.systemHealthChecks({
    nowMs: NOW, isAdmin: true, currentUserId: 'admin1',
    online: true, cloud: true, storageMode: 'firebase', dataLoadFailed: false,
    lastSyncAt: NOW - HOUR, lastSyncLatencyMs: 120,
    lastSuccessBySource: { 'حفظ البيانات (sales)': NOW - 30 * 60000 },
    queueItems: [], backup: null, shifts: [], sales: [], products: [],
    sw: { supported: true, active: true, waiting: false, cacheVersion: 'v58' },
    localBytes: 1000, quotaBytes: 1000000, perfDurations: {},
    errorLog: [{ source: 'حفظ البيانات (settings)', message: 'permission-denied', at: NOW - 2 * HOUR, lastAt: NOW - 2 * HOUR, count: 1 }]
  });
  const errors = h.checks.find(c => c.id === 'errors');
  assert.equal(errors.status, 'warn', 'خطأ إعدادات بلا نجاح لعمليته يبقى تحذيرًا');
  assert.match(errors.detail, /لم ينجح بعده حفظ العملية نفسها/);
});

test('21: الواجهة تمرر نجاح حفظ الإعدادات الموثّق وتوثّق غياب فحص العدّاد الاستباقي', () => {
  // دفعة 7 (v103): الخريطة تُبنى من نجاحات كل عملية (readHealthSuccessMap)
  // وحفظ الإعدادات القديم يُدمج فيها بـ Math.max لا يستبدلها.
  assert.match(app, /lastSuccessBySource = \{ \.\.\.readHealthSuccessMap\(\) \}/);
  assert.match(app, /lastSuccessBySource\['حفظ البيانات \(settings\)'\] = Math\.max\(\s*Number\(lastSettingsSave\.at\)/);
  assert.match(app, /healthErrorFreshness\(h\.errorLog, h\.lastSyncAt, h\.lastSuccessBySource\)/);
  assert.match(sharedSrc, /لا فحص استباقي لكتابة العدّاد هنا/);
  assert.match(app, /لا فحص استباقي\s*\n?\s*\/\/ لكتابة العدّاد|لا فحص استباقي لكتابة العدّاد/);
});

/* ================= 22) تقليم النسخ السحابية ================= */
function loadPrune() {
  const src = app.slice(app.indexOf('async function pruneOldBackups'));
  const fnSrc = src.slice(0, src.indexOf('async function loadAutoBackups'));
  const deleted = [];
  function makeQuery(docs) {
    let startAfterDoc = null;
    let limitCount = Infinity;
    let whereNull = false;
    const query = {
      orderBy() { return query; },
      where(field, op, value) { if (field === 'exportedAt' && op === '==' && value === null) whereNull = true; return query; },
      limit(n) { limitCount = n; return query; },
      startAfter(doc) { startAfterDoc = doc; return query; },
      async get() {
        let rows = docs.filter(d => whereNull
          ? (d.data.exportedAt === undefined || d.data.exportedAt === null)
          : (d.data.exportedAt !== undefined && d.data.exportedAt !== null));
        if (!whereNull) rows = rows.sort((a, b) => b.data.exportedAt - a.data.exportedAt);
        if (startAfterDoc) {
          const idx = rows.findIndex(d => d.id === startAfterDoc.id);
          rows = idx >= 0 ? rows.slice(idx + 1) : [];
        }
        return { docs: rows.slice(0, limitCount).map(d => ({
          id: d.id, ref: { delete: async () => { deleted.push(d.id); } }
        })) };
      }
    };
    return query;
  }
  const ctx = {
    console,
    backupsCollection: () => makeQuery(seedBackups)
  };
  let seedBackups = [];
  ctx.__setSeed = docs => { seedBackups = docs; };
  ctx.__deleted = deleted;
  vm.createContext(ctx);
  vm.runInContext(`${fnSrc}\nthis.__prune = pruneOldBackups;`, ctx);
  return ctx;
}

test('22: التقليم يطال نسخًا بلا تاريخ ويتجاوز سقف الـ100', async () => {
  const ctx = loadPrune();
  const docs = [];
  for (let i = 0; i < 120; i += 1) docs.push({ id: `dated-${i}`, data: { exportedAt: 1000 + i } });
  for (let i = 0; i < 5; i += 1) docs.push({ id: `undated-${i}`, data: {} });
  ctx.__setSeed(docs);
  await ctx.__prune(30);
  const deleted = new Set(ctx.__deleted);
  // أحدث 30 مؤرخة تبقى؛ باقي المؤرخة (90) + كل بلا تاريخ (5) تُحذف
  assert.equal(ctx.__deleted.length, 95, `حُذف ${ctx.__deleted.length} بدل 95`);
  for (let i = 0; i < 5; i += 1) assert.ok(deleted.has(`undated-${i}`), `بلا تاريخ ${i} لم يُحذف`);
  for (let i = 90; i < 120; i += 1) assert.ok(!deleted.has(`dated-${i}`), `أحدث 30 يجب أن تبقى: dated-${i}`);
  assert.ok(deleted.has('dated-0'), 'أقدم مؤرخة تُحذف');
});

test('22: نسخ بلا تاريخ تُحفظ إن لم يمتلئ الـkeep من المؤرخة', async () => {
  const ctx = loadPrune();
  const docs = [];
  for (let i = 0; i < 10; i += 1) docs.push({ id: `dated-${i}`, data: { exportedAt: 1000 + i } });
  for (let i = 0; i < 5; i += 1) docs.push({ id: `undated-${i}`, data: {} });
  ctx.__setSeed(docs);
  await ctx.__prune(30);
  // 10 مؤرخة + 5 بلا تاريخ = 15 < 30: لا حذف إطلاقًا
  assert.equal(ctx.__deleted.length, 0, `حُذف ${ctx.__deleted} بلا داعٍ`);
});

test('22: حد أمان للحذف في التشغيل الواحد موثّق في المصدر', () => {
  assert.match(app, /MAX_DELETE_PER_RUN = 500/);
  assert.match(app, /where\('exportedAt', '==', null\)/);
  assert.match(app, /startAfter\(lastDoc\)/);
});
