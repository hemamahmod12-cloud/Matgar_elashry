/* المرحلة 1 (v103) 2026-12-29 — لوحة صحة النظام (أ–هـ) + ما تبقى محليًا.
   كل اختبار يفشل قبل الإصلاح وينجح بعده، على بيانات قديمة (أرقام
   عربية، حقول نصية، تواريخ ISO). بلا Firestore حي وبلا رفع. */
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
const sharedSrc = read('src/shared-utils.js');

function loadUtils() {
  const context = { window: {}, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(sharedSrc, context);
  return context.window.MatgarUtils;
}
const Utils = loadUtils();
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
const arDigits = value => String(value).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[Number(d)]);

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
function runAppFunction(name, extra = {}) {
  const context = { window: {}, setTimeout, clearTimeout, console, MatgarUtils: Utils, ...extra };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(extractFunction(appSrc, name), context);
  return context;
}

const healthyInput = {
  nowMs: now, isAdmin: true, currentUserId: 'admin1',
  online: true, cloud: true, storageMode: 'firebase', dataLoadFailed: false,
  lastSyncAt: now - 60000, lastSyncLatencyMs: 120,
  queueItems: [],
  backup: { lastSuccessAt: now - DAY, lastFailureAt: 0 },
  shifts: [{ id: 's1', shiftNo: 3, status: 'open', openedAt: now - 2 * 3600000, openedById: 'admin1' }],
  sales: [{ id: '1', invoiceNo: 1001, date: now - 600000, kitchenStatus: 'preparing', cashierId: 'admin1' }],
  products: [{ id: 'p1', name: 'قهوة', qty: 20, minQty: 5, active: true }],
  sw: { supported: true, active: true, waiting: false, cacheVersion: 'v27' },
  localBytes: 1024 * 1024, quotaBytes: 100 * 1024 * 1024,
  perfDurations: { loadAll: { lastMs: 400, samples: 3 } },
  errorLog: []
};
const check = (health, id) => health.checks.find(item => item.id === id);

/* ——— هـ: عمر أقدم عملية في الطابور بأرقام عربية ——— */
test('هـ: createdAt عربي في الطابور يُقرأ عمره ولا يسقط بصمت', () => {
  const health = Utils.systemHealthChecks({
    ...healthyInput,
    queueItems: [
      { status: 'pending', createdAt: arDigits(now - 3600000) },
      { status: 'pending', createdAt: now - 600000 }
    ]
  });
  const queue = check(health, 'queue');
  assert.equal(queue.status, 'warn');
  assert.match(queue.detail, /أقدمها منذ 1 ساعة/);
});
test('هـ: createdAt عربي غير مقروء لا يكسر العمر (يُتجاهل لا يصفّر)', () => {
  const health = Utils.systemHealthChecks({
    ...healthyInput,
    queueItems: [{ status: 'pending', createdAt: 'تاريخ مبعوج' }]
  });
  assert.doesNotMatch(check(health, 'queue').detail, /أقدمها غير معروف/);
});

/* ——— ب: فشل النسخة مرئي + النسخ السحابية تُفحص ——— */
test('ب: فشل نسخة أحدث من نجاحها تحذير لا معلومة', () => {
  const failed = Utils.systemHealthChecks({
    ...healthyInput, backup: { lastSuccessAt: now - 8 * DAY, lastFailureAt: now - 3600000 }
  });
  assert.equal(check(failed, 'backup').status, 'warn');
  assert.match(check(failed, 'backup').detail, /فشل/);
  const ok = Utils.systemHealthChecks({
    ...healthyInput, backup: { lastSuccessAt: now - 3600000, lastFailureAt: now - 8 * DAY }
  });
  assert.equal(check(ok, 'backup').status, 'info');
  const neverOk = Utils.systemHealthChecks({
    ...healthyInput, backup: { lastSuccessAt: 0, lastFailureAt: now - 3600000 }
  });
  assert.equal(check(neverOk, 'backup').status, 'warn');
});
test('ب: النسخة السحابية فحص مستقل — فشلها تحذير وغيابها معلومة', () => {
  const failed = Utils.systemHealthChecks({
    ...healthyInput,
    cloudBackup: { lastSuccessAt: now - 8 * DAY, lastFailureAt: now - 3600000 }
  });
  assert.equal(check(failed, 'cloudBackup').status, 'warn');
  assert.match(check(failed, 'cloudBackup').detail, /فشل/);
  const ok = Utils.systemHealthChecks({
    ...healthyInput,
    cloudBackup: { lastSuccessAt: now - DAY, lastFailureAt: 0 }
  });
  assert.equal(check(ok, 'cloudBackup').status, 'info');
  const never = Utils.systemHealthChecks({
    ...healthyInput, cloudBackup: { lastSuccessAt: 0, lastFailureAt: 0 }
  });
  assert.equal(check(never, 'cloudBackup').status, 'info');
  assert.match(check(never, 'cloudBackup').detail, /لا توجد نسخة سحابية بعد/);
  const absent = Utils.systemHealthChecks(healthyInput);
  assert.equal(check(absent, 'cloudBackup'), undefined);
});

/* ——— ج: مؤشر الاتصال لا يكتفي بوجود كائن db ——— */
test('ج: سحابة بلا مزامنة ناجحة قريبة تحذير لا «متصل»', () => {
  const never = Utils.systemHealthChecks({ ...healthyInput, lastSyncAt: 0 });
  assert.equal(check(never, 'connection').status, 'warn');
  assert.match(check(never, 'connection').action, /فحص الاتصال/);
  const stale = Utils.systemHealthChecks({ ...healthyInput, lastSyncAt: now - 25 * 3600000 });
  assert.equal(check(stale, 'connection').status, 'warn');
  const fresh = Utils.systemHealthChecks({ ...healthyInput, lastSyncAt: now - 60000 });
  assert.equal(check(fresh, 'connection').status, 'ok');
});

/* ——— د: عمى نافذة التحميل ——— */
test('د: نافذة مقتطعة (ورديات/مبيعات) تحذير في فحص البيانات بأسمائها', () => {
  const health = Utils.systemHealthChecks({
    ...healthyInput,
    history: { windowStartMs: now - 90 * DAY, truncated: ['الورديات', 'المبيعات'] }
  });
  const data = check(health, 'data');
  assert.equal(data.status, 'warn');
  assert.match(data.detail, /الورديات/);
  assert.match(data.detail, /المبيعات/);
  assert.match(data.detail, /نافذة جزئية/);
  const full = Utils.systemHealthChecks(healthyInput);
  assert.equal(check(full, 'data').status, 'ok');
});

/* ——— أ: تصنيف حداثة الخطأ بخريطة نجاح كل عملية ——— */
test('أ: خطأ عمليته نجحت بعده قديم، وخطأ مصدر بلا نجاح موثّق حديث', () => {
  const log = [
    { source: 'حفظ البيانات (settings)', message: 'permission-denied', at: now - 3600000, lastAt: now - 3600000, count: 1 },
    { source: 'تحميل بيانات المحل', message: 'boom', at: now - 3600000, lastAt: now - 3600000, count: 1 }
  ];
  const onlySettings = Utils.healthErrorFreshness(log, now - 1000, { 'حفظ البيانات (settings)': now - 1000 });
  assert.equal(onlySettings.stale.length, 1);
  assert.equal(onlySettings.fresh.length, 1);
  assert.equal(onlySettings.fresh[0].source, 'تحميل بيانات المحل');
  const both = Utils.healthErrorFreshness(log, now - 1000, {
    'حفظ البيانات (settings)': now - 1000, 'تحميل بيانات المحل': now - 1000
  });
  assert.equal(both.fresh.length, 0);
  assert.equal(both.stale.length, 2);
});

/* ——— L5: عدّاد التوصيل لا يعدّ أي deliveryStatus صادق ——— */
test('L5: isDeliverySale يقبل الحالات المعروفة فقط لا أي نص صادق', () => {
  assert.equal(Utils.isDeliverySale({ deliveryStatus: 'new' }), true);
  assert.equal(Utils.isDeliverySale({ deliveryStatus: 'on_way' }), true);
  assert.equal(Utils.isDeliverySale({ deliveryStatus: 'delivered' }), true);
  assert.equal(Utils.isDeliverySale({ restaurantOrder: { orderType: 'delivery' } }), true);
  assert.equal(Utils.isDeliverySale({ deliveryStatus: 'yes' }), false);
  assert.equal(Utils.isDeliverySale({ deliveryStatus: 'true' }), false);
  assert.equal(Utils.isDeliverySale({ deliveryStatus: 'قديم' }), false);
  assert.equal(Utils.isDeliverySale({}), false);
  assert.equal(Utils.isDeliverySale({ deliveryStatus: '' }), false);
});

/* ——— L7: شارة حالة الصنف بـ active نصي ——— */
test('L7: صنف بـ active نصي false يظهر «مخفي»/«لا» لا «نشط»/«نعم»', () => {
  const report = Utils.storePeriodReport({
    products: [
      { id: 'p1', name: 'قهوة', active: 'false', qty: 10, sellPrice: 50 },
      { id: 'p2', name: 'شاي', active: 'true', qty: 10, sellPrice: 30 }
    ],
    sales: [], expenses: [], shifts: [], moves: [], returnAdjustments: []
  });
  const hidden = report.items.find(item => item.productId === 'p1');
  const shown = report.items.find(item => item.productId === 'p2');
  assert.equal(hidden.status, 'hidden');
  assert.equal(shown.status, 'active');
  const sheets = Utils.backupXlsxSheets({
    products: [
      { name: 'قهوة', active: 'false', qty: 10, sellPrice: 50 },
      { name: 'شاي', active: true, qty: 10, sellPrice: 30 }
    ], sales: [], moves: [], shifts: [], expenses: [], customers: [], ledgerMoves: []
  }, {});
  const productSheet = sheets.find(sheet => JSON.stringify(sheet).includes('ظاهر للبيع'));
  assert.ok(productSheet);
  const flat = JSON.stringify(productSheet);
  assert.match(flat, /قهوة[\s\S]{0,200}"v":"لا"/);
});

/* ——— #2: تجميع الدفتر بالمعرّف مع مطابقة الاسم للسداد بلا معرّف ——— */
test('#2: سداد يدوي بلا partyId يخفض دينًا بالاسم له معرّف وحيد، ولا يدمج اسمًا بمعرّفين', () => {
  const merged = Utils.ledgerBalances([
    { kind: 'supplier-debt', partyId: 'sup1', partyName: 'أحمد', amount: 500 },
    { kind: 'supplier-payment', partyId: '', partyName: 'أحمد', amount: 200 }
  ]);
  assert.equal(merged.suppliers.sup1, 300);
  assert.equal(merged.totalSupplierDebt, 300);
  const ambiguous = Utils.ledgerBalances([
    { kind: 'supplier-debt', partyId: 'sup1', partyName: 'أحمد', amount: 500 },
    { kind: 'supplier-debt', partyId: 'sup2', partyName: 'أحمد', amount: 100 },
    { kind: 'supplier-payment', partyId: '', partyName: 'أحمد', amount: 200 }
  ]);
  assert.equal(ambiguous.suppliers.sup1, 500);
  assert.equal(ambiguous.suppliers.sup2, 100);
  assert.equal(ambiguous.suppliers['أحمد'], -200, 'السداد الغامض يبقى مفتاحًا بذاته لا يخفض دينًا بعينه');
  assert.equal(ambiguous.totalSupplierDebt, 600);
  const reverse = Utils.ledgerBalances([
    { kind: 'supplier-debt', partyId: '', partyName: 'أحمد', amount: 500 },
    { kind: 'supplier-payment', partyId: 'sup1', partyName: 'أحمد', amount: 200 }
  ]);
  assert.equal(reverse.suppliers.sup1, 300);
});

/* ——— L4: «آخر 7/30 يومًا» بأيام القاهرة ——— */
test('L4: rangeStart للأسبوع/الشهر بداية يوم قاهرة لا طرح 24 ساعة', () => {
  for (const [range, days] of [['week', 6], ['month', 29]]) {
    const ctx = runAppFunction('rangeStart', { currentRange: range });
    const start = vm.runInContext('rangeStart()', ctx);
    assert.equal(Utils.cairoDayStartMs(start), start, `${range}: بداية يوم قاهرة`);
    const ageDays = (Date.now() - start) / DAY;
    assert.ok(ageDays >= days && ageDays < days + 1, `${range}: ${ageDays} يوم`);
  }
  const todayCtx = runAppFunction('rangeStart', { currentRange: 'today' });
  assert.equal(vm.runInContext('rangeStart()', todayCtx), Utils.cairoDayStartMs(Date.now()));
});

/* ——— م-3: كشف تدقيق مجاميع الورديات المغلقة ——— */
const auditRange = { startMs: 1767000000000, endMs: 1767086400000 };
const auditProducts = [{ id: 'p1', name: 'قهوة', sellPrice: 100 }];
function shiftAuditInput(overrides = {}) {
  const openedAt = 1767003600000;
  return {
    ...auditRange,
    products: auditProducts,
    sales: [
      { id: 's1', invoiceNo: 201, date: openedAt + 60000, shiftId: 'sh1', paymentMethod: 'نقدي', total: 135, items: [{ productId: 'p1', price: 100, qty: 1 }] },
      { id: 's2', invoiceNo: 202, date: openedAt + 120000, shiftId: 'sh1', paymentMethod: 'نقدي', total: 100, items: [{ productId: 'p1', price: 100, qty: 1 }] }
    ],
    shifts: [{
      id: 'sh1', shiftNo: 15, status: 'closed', openedAt, closedAt: openedAt + 3600000,
      openingCash: 0, cashSales: 235, totalSales: 235, salesCount: 2, expectedCash: 235
    }],
    expenses: [],
    returnAdjustments: [],
    salesHistoryCompleteFromMs: openedAt - 1000,
    expensesHistoryCompleteFromMs: openedAt - 1000,
    ...overrides
  };
}
test('م-3: وردية مغلقة بمجاميع مطابقة بلا فروق، والمزوَّرة تُعلَم بحقلها', () => {
  const clean = Utils.buildSalesAudit(shiftAuditInput());
  assert.equal(clean.shiftTotalMismatches.length, 0);
  const forged = Utils.buildSalesAudit(shiftAuditInput({
    shifts: [{ ...shiftAuditInput().shifts[0], cashSales: 335, expectedCash: 335 }]
  }));
  assert.equal(forged.shiftTotalMismatches.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(forged.shiftTotalMismatches.map(f => f.field).sort())), ['cashSales', 'expectedCash']);
  assert.equal(forged.shiftTotalMismatches.find(f => f.field === 'cashSales').stored, 335);
  assert.equal(forged.shiftTotalMismatches.find(f => f.field === 'cashSales').computed, 235);
  assert.ok(forged.total >= 2);
});
test('م-3: وردية قبل اكتمال النافذة أو مفتوحة لا يُحكم عليها (بلا إيجاب كاذب)', () => {
  const incomplete = Utils.buildSalesAudit(shiftAuditInput({
    salesHistoryCompleteFromMs: 1767003600000 + 1000,
    shifts: [{ ...shiftAuditInput().shifts[0], cashSales: 999 }]
  }));
  assert.equal(incomplete.shiftTotalMismatches.length, 0);
  const open = Utils.buildSalesAudit(shiftAuditInput({
    shifts: [{ ...shiftAuditInput().shifts[0], status: 'open', cashSales: 999 }]
  }));
  assert.equal(open.shiftTotalMismatches.length, 0);
});

/* ——— L1: بديل قراءة الدفتر بلا ترتيب ——— */
function makeFakeFirestore(seedDocs) {
  const docs = new Map(Object.entries(seedDocs || {}));
  const clone = value => JSON.parse(JSON.stringify(value));
  const indexError = () => Object.assign(new Error('The query requires an index'), { code: 'failed-precondition' });
  function collectionFor(pathName) {
    let limitCount = null;
    let ordered = false;
    const query = {
      where() { return query; },
      orderBy() { ordered = true; return query; },
      limit(n) { limitCount = n; return query; },
      doc(id) {
        const key = `${pathName}/${id}`;
        return {
          id,
          async get() {
            const data = docs.get(key);
            return data ? { exists: true, data: () => clone(data) } : { exists: false, data: () => null };
          },
          async set() {}, async update() {}, async delete() {},
          collection(sub) { return collectionFor(`${key}/${sub}`); }
        };
      },
      async get() {
        if (ordered) throw indexError();
        const prefix = `${pathName}/`;
        let found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), ref: {}, exists: true, data: () => clone(data) }));
        if (limitCount !== null) found = found.slice(0, limitCount);
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return query;
  }
  const db = {
    collection(name) {
      return { doc(id) { return { collection(sub) { return collectionFor(`stores/${id}/${sub}`); }, async get() { return { exists: false, data: () => null }; } }; } };
    },
    batch() { return { set() {}, update() {}, delete() {}, async commit() {} }; },
    async runTransaction(updateFn) {
      const tx = { get: async ref => ref.get(), update: async () => {}, set: async () => {} };
      return updateFn(tx);
    }
  };
  const firebase = { firestore: () => db, auth: () => ({ currentUser: { uid: 'admin1' } }) };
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
test('L1: بديل قراءة الدفتر يرتب الأحدث أولًا بدل ترتيب اعتباطي', async () => {
  const fake = makeFakeFirestore({
    'stores/main/users/admin1': { role: 'admin', active: true },
    'stores/main/ledgerMoves/m1': { kind: 'treasury-in', partyName: '', amount: 10, createdAt: 1767000000000 },
    'stores/main/ledgerMoves/m2': { kind: 'treasury-in', partyName: '', amount: 20, createdAt: 1767086400000 },
    'stores/main/ledgerMoves/m3': { kind: 'treasury-in', partyName: '', amount: 30, createdAt: 1767043200000 }
  });
  const repo = loadRepository(fake);
  const result = await repo.listLedgerMoves(500);
  assert.deepEqual(result.items.map(item => item.id), ['m2', 'm3', 'm1']);
});

/* ——— ربط لوحة الصحة (نص المصدر: المواضع لا تُختبَر بمتصفح حي هنا) ——— */
test('ربط أ: نجاح كل عملية يُسجَّل بمصدره ويُبنى منه خريطة اللوحة', () => {
  assert.match(appSrc, /function recordHealthSuccess\(source\)/);
  assert.match(appSrc, /function readHealthSuccessMap\(\)/);
  for (const site of [
    'recordHealthSuccess(`حفظ البيانات (${which})`)',
    "recordHealthSuccess('تحميل بيانات المحل')",
    "recordHealthSuccess('تجديد مبيعات الوردية')",
    "recordHealthSuccess('قراءة الوردية عند الإغلاق')",
    "recordHealthSuccess('فحص الاتصال بالسحابة')",
    "recordHealthSuccess('النسخة الاحتياطية السحابية')",
    "recordHealthSuccess('تحميل العملاء')",
    "recordHealthSuccess('moves-refresh')",
    "recordHealthSuccess('shifts-refresh')",
    "recordHealthSuccess('الاشتراك اللحظي (المنتجات)')",
    "recordHealthSuccess('الاشتراك اللحظي (المبيعات)')"
  ]) assert.ok(appSrc.includes(site), `مفقود: ${site}`);
  assert.ok(cashierSrc.includes("recordHealthSuccess('مزامنة فاتورة دون اتصال')"), 'مزامنة الطابور');
  assert.match(appSrc, /lastSuccessBySource = \{[^}]*\.\.\.readHealthSuccessMap\(\)/);
});
test('ربط ب: فشل النسخة يُسجَّل زمنه، والنسخة السحابية لها حالة تُمرَّر للفحص', () => {
  assert.match(appSrc, /saveWeeklyBackupState\(\{ lastFailureAt: Date\.now\(\) \}\)/);
  assert.match(appSrc, /function readCloudBackupState\(\)/);
  assert.match(appSrc, /function saveCloudBackupState\(patch\)/);
  assert.match(appSrc, /cloudBackup: \(isAdmin\) \? \{[^}]*lastCloudBackupAt/);
  assert.match(appSrc, /saveCloudBackupState\(\{ lastSuccessAt: Date\.now\(\)/);
  assert.match(appSrc, /saveCloudBackupState\(\{ lastFailureAt: Date\.now\(\) \}\)/);
});
test('ربط د: أعلام اقتطاع النافذة تُمرَّر لفحوص الصحة', () => {
  assert.match(appSrc, /history: \{[^}]*truncated/);
  assert.match(appSrc, /shiftsHistoryTruncated/);
});
test('ربط هـ: عمر الطابور بـ overviewTimestamp لا Number()', () => {
  assert.match(sharedSrc, /overviewTimestamp\(item\.createdAt\)/);
  assert.doesNotMatch(sharedSrc, /queueOldest = \[\.\.\.queuePending, \.\.\.queueFailed\]\s*\n\s*\.reduce\(\(oldest, item\) => Math\.min\(oldest, Number\(item\.createdAt\)/);
});
test('ربط L2: فشل جزء نسخة سحابية يحذف الأجزاء المكتوبة قبل البيان', () => {
  const chunkCatch = appSrc.slice(appSrc.indexOf('}catch(chunkError){'), appSrc.indexOf('}catch(chunkError){') + 600);
  assert.match(chunkCatch, /parts/);
  assert.match(chunkCatch, /delete\(\)/);
});
test('ربط #2: نموذجا الدفتر وأمر الشراء يرسلان partyId/supplierId بالمطابقة الاسمية', () => {
  assert.match(appSrc, /supplierId: [^,}]*\.id\s*\|\|/);
  assert.match(appSrc, /partyId: [^,}]*resolveLedgerPartyId|resolveLedgerPartyId\(/);
});
test('ربط: النسخة v103', () => {
  assert.match(fs.readFileSync(path.join(root, 'sw.js'), 'utf8'), /matgar-elashry-shell-v107/);
});
