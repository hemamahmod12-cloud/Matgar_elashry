/* دفعة A — تقارير/عملاء/مستخدمون/نسخ/Excel/إعدادات (2026-12-24).
   كل بند باختبار سلوكي يفشل قبل الإصلاح وينجح بعده، على بيانات
   قديمة/ناقصة/خاطئة النوع وبكاشير حقيقي، بلا Firestore حي:
   - 1) فاتورة محذوفة ناعمًا لا تُحسب إيرادًا في أي تقرير.
   - 2) مصروف بأرقام عربية يُحسب، وسالب يُستبعد ويُبلَّغ، وفئة
      بفراغات تُدمج مع نفس الفئة بلا فراغات.
   - 3) قيود مردود بلا createdAt تصل، والقصّ عند 500 يُعلَن
      (truncated + totalKnown) في readState والتقرير.
   - 4) «بلا تاريخ» لا «Invalid Date» أبدًا، وبطاقة التقرير
      تُفتح تلقائيًا عند وجود ما يستحق الانتباه.
   - 5) عميل بمعرّف غير مطبَّع: التعديل يرحّل بلا تكرار،
      والحذف يحذف المستند الخام، والقراءة تجده.
   - 6) مستخدم بلا دور لا يُختم «كاشير»؛ ومحذوف شارة «محذوف»
      لا زر تفعيل كاذب.
   - 7) مرتجعة بصيغة قديمة تبقى مرتجعة بعد الاستعادة؛ واستعادة
      محلية بلا مصروفات/ورديات/معلّقات تحفظ الحالية لا تمسحها.
   - 8) استيراد Excel متعدد الورقات يحذّر؛ قواعد الإعدادات
      ترفض ضريبة خارج 0–100 ورسومًا سالبة؛ ضريبة عربية لا تُصفَّر.
   ملاحظة: أجزاء واجهة app.js البحتة (قائمة النسخ السحابية،
   فتح البطاقة، نصوص الأزرار) تُفحص بمقطع مصدر كما تفعل
   اختبارات القواعد — لا DOM حي هنا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const rules = read('firestore.rules');
const Schema = require(path.join(root, 'src/data-schema.js'));

const NOW = Date.now();
const DAY = 86400000;
const ts = ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms });

function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}

/* ---------- Firestore وهمي (نمط v82: orderBy يستبعد بلا حقل) ---------- */
function toMs(value) {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (value.seconds === 'number') return value.seconds * 1000;
  }
  if (typeof value === 'string') {
    const n = Number(value);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}
function makeFakeFirestore(seed, uid = 'admin1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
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
    let orderDir = 'desc';
    let limitCount = Infinity;
    const query = {
      where(field, op, value) { filters.push([field, op, value]); return query; },
      orderBy(field, dir) { orderField = field; orderDir = dir || 'desc'; return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast() { return query; },
      select() { return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, op, value]) => matches(item.data[field], op, value)))
          .filter(item => orderField === null || item.data[orderField] !== undefined)
          .sort((a, b) => {
            if (orderField === null) return 0;
            const d = toMs(a.data[orderField]) - toMs(b.data[orderField]);
            return orderDir === 'asc' ? d : -d;
          })
          .slice(0, limitCount)
          .map(item => ({ id: item.id, exists: true, ref: refFor(`${pathName}/${item.id}`), data: () => clone(item.data) }));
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
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/invoiceCounters/shift': { nextShiftNo: 5, lastShiftId: 'shift1', lastCashierId: 'cashier1' },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/productCosts/cake': { buyPrice: 12 },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}
const plain = v => JSON.parse(JSON.stringify(v));

/* ---------- 1) فاتورة محذوفة ناعمًا خارج كل الإيراد ---------- */
test('1) محذوفة ناعمًا (deleted نصي/منطقي) + مرتجعة نصية خارج إيراد التقرير الدوري والملخص والوردية', () => {
  const U = loadUtils();
  const sales = [
    { id: 'live', invoiceNo: 1, total: 100, date: NOW, shiftId: 'shift1', items: [{ productId: 'cake', qty: 1, price: 100 }], paymentMethod: 'cash' },
    { id: 'del-str', invoiceNo: 2, total: 200, date: NOW, shiftId: 'shift1', deleted: 'true', items: [], paymentMethod: 'cash' },
    { id: 'del-bool', invoiceNo: 3, total: 300, date: NOW, shiftId: 'shift1', deleted: true, items: [], paymentMethod: 'cash' },
    { id: 'ret-str', invoiceNo: 4, total: 400, date: NOW, shiftId: 'shift1', returned: 'true', items: [], paymentMethod: 'cash' },
    { id: 'ret-status', invoiceNo: 5, total: 500, date: NOW, shiftId: 'shift1', status: 'returned', items: [], paymentMethod: 'cash' }
  ];
  const report = U.storePeriodReport({
    sales, expenses: [], shifts: [], products: [], deletedProducts: [], productCosts: [],
    returnAdjustments: [], startMs: NOW - DAY, endMs: NOW + DAY,
    previousStartMs: NOW - 2 * DAY, previousEndMs: NOW - DAY
  });
  assert.equal(report.totals.revenue, 100, 'الإيراد فاتورة حية واحدة فقط');
  assert.equal(report.deletedSales.count, 2);
  assert.equal(report.deletedSales.total, 500);
  assert.equal(report.totals.invoiceCount, 1, 'فاتورة حية واحدة في الفترة');
  assert.equal(report.totals.returnsCount, 2, 'مرتجعتان بصيغتين مختلفتين');
  assert.equal(report.totals.returnsTotal, 900);

  const overview = U.storeOverviewSummary({
    sales, expenses: [], shifts: [], products: [], productCosts: [], returnAdjustments: [],
    startMs: NOW - DAY, endMs: NOW + DAY
  });
  assert.equal(overview.today.total, 100, 'إيراد اليوم فاتورة حية واحدة — بلا محذوفة ولا مرتجعة');
  assert.equal(overview.today.count, 1);
  // أحدث المبيعات تعرض المرتجعة معلَّمة (لا تُخفى) لكن المحذوفة
  // خارجها تمامًا؛ والمرتجعة بالحالة تُعلَّم مرتجعة أيضًا.
  assert.equal(overview.latestSales.length, 3, 'حية + مرتجعتان؛ المحذوفتان خارج القائمة');
  assert.deepEqual(plain(overview.latestSales.map(s => s.returned)), [false, true, true]);

  const shift = U.shiftCashSummary(
    { id: 'shift1', shiftNo: 1, openedAt: NOW - DAY, openingCash: 0 },
    sales, [], NOW, []
  );
  assert.equal(shift.cashSales, 100, 'نقدية الوردية بلا محذوفة ولا مرتجعة');

  const wa = U.dailyWhatsappSummary({ sales, expenses: [], shifts: [], nowMs: NOW });
  assert.equal(wa.salesTotal, 100, 'ملخص واتساب: مبيعات اليوم حية فقط');
  assert.equal(wa.invoiceCount, 1);

  const sheets = U.backupXlsxSheets({ sales, expenses: [], products: [], productCosts: [] });
  const summarySheet = sheets.find(s => s.name === 'الملخص');
  const revenueRow = (summarySheet.rows || []).find(r => Array.isArray(r) && r[0] && r[0].v === 'إجمالي الإيرادات');
  assert.equal(revenueRow && revenueRow[1] && revenueRow[1].v, 100, 'شيت النسخة: الإيراد حي فقط');
});

/* ---------- 2) مصروف: أرقام عربية تُحسب، سالب يُستبعد ويُبلَّغ ---------- */
test('2) مصروف «١٢٥» يُحسب 125، وسالب وفاسد يُستبعدان في invalidExpenses، وفئة بفراغات تُدمج', () => {
  const U = loadUtils();
  assert.equal(U.parseArabicNumber('١٢٥'), 125);
  assert.equal(U.parseArabicNumber('12,5'), 12.5);
  assert.equal(U.expenseAmount('١٢٥'), 125);
  assert.equal(U.expenseAmount(-50), null, 'سالب مرفوض');
  assert.equal(U.expenseAmount('فاسد'), null);
  assert.equal(U.expenseCategory('  إيجار  '), 'إيجار');

  const sales = [{ id: 'live', invoiceNo: 1, total: 1000, date: NOW, items: [], paymentMethod: 'cash' }];
  const expenses = [
    { id: 'ar', amount: '١٢٥', category: ' إيجار ', date: NOW, deleted: false },
    { id: 'ar2', amount: '٢٥', category: 'إيجار', date: NOW, deleted: false },
    { id: 'neg', amount: -50, category: 'إيجار', date: NOW, deleted: false },
    { id: 'bad', amount: 'فاسد', category: 'صيانة', date: NOW, deleted: false },
    { id: 'del', amount: 999, category: 'إيجار', date: NOW, deleted: true }
  ];
  const report = U.storePeriodReport({
    sales, expenses, shifts: [], products: [], deletedProducts: [], productCosts: [],
    returnAdjustments: [], startMs: NOW - DAY, endMs: NOW + DAY,
    previousStartMs: NOW - 2 * DAY, previousEndMs: NOW - DAY
  });
  assert.equal(report.totals.expenses, 150, '125 + 25 فقط');
  assert.equal(report.invalidExpenses.count, 2, 'سالب + فاسد');
  // plain() يعبر حدود سياق vm — بدونه يفشل deepEqual على المصفوفات
  // القادمة من السياق الآخر رغم تطابق القيم.
  assert.deepEqual(plain(report.invalidExpenses.items.map(e => e.id).sort()), ['bad', 'neg']);
  const rentCategory = (report.expensesByCategory || []).find(e => e.category === 'إيجار');
  assert.equal(rentCategory && rentCategory.total, 150, 'الفئتان بفراغات وبلاها مدموجتان');
  assert.equal((report.expensesByCategory || []).find(e => e.category === 'صيانة'), undefined, 'الفاسدة لا تظهر فئة');
});

/* ---------- 3) قيود مردود: بلا createdAt تصل، والقصّ يُعلَن ---------- */
test('3أ) قيد بلا createdAt يصل للمدير مع المؤرخة (لا يستبعده orderBy)', async () => {
  const seed = seedStore({
    'stores/main/returnAdjustments/a1': { saleId: 's1', total: 10, createdAt: ts(NOW - 1000) },
    'stores/main/returnAdjustments/a2': { saleId: 's2', total: 20, createdAt: ts(NOW - 2000) },
    'stores/main/returnAdjustments/nodate': { saleId: 's3', total: 30 }
  });
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'admin1', role: 'admin' });
  assert.deepEqual(plain(state.returnAdjustments.map(a => a.id).sort()), ['a1', 'a2', 'nodate']);
  assert.equal(state.returnAdjustmentsTruncated, false);
  assert.equal(state.returnAdjustmentsTotalKnown, 3);
});

test('3ب) أكثر من 500 قيد: 500 فقط + truncated=true + totalKnown حد أدنى معروف', async () => {
  const extra = {};
  for (let i = 0; i < 501; i++) {
    extra[`stores/main/returnAdjustments/adj${i}`] = { saleId: `s${i}`, total: 1, createdAt: ts(NOW - i * 1000) };
  }
  extra['stores/main/returnAdjustments/nodate'] = { saleId: 'sx', total: 1 };
  const fake = makeFakeFirestore(seedStore(extra));
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'admin1', role: 'admin' });
  assert.equal(state.returnAdjustments.length, 500);
  assert.equal(state.returnAdjustmentsTruncated, true, 'القصّ يُعلَن بدل عرض 500 كأنها الكل');
  // totalKnown حدّ أدنى معروف لا عدد دقيق: قيد بلا تاريخ قد يقع
  // خلف سقف القراءتين معًا، فالعدد الدقيق غير مضمون — والتحذير
  // هو الضمان لا الرقم.
  assert.ok(state.returnAdjustmentsTotalKnown >= 501);
});

test('3ب-2) 500 مؤرخة + 1 بلا تاريخ: البلا تاريخ يصل والعدد دقيق', async () => {
  const extra = {};
  for (let i = 0; i < 500; i++) {
    extra[`stores/main/returnAdjustments/adj${i}`] = { saleId: `s${i}`, total: 1, createdAt: ts(NOW - i * 1000) };
  }
  extra['stores/main/returnAdjustments/nodate'] = { saleId: 'sx', total: 1 };
  const fake = makeFakeFirestore(seedStore(extra));
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'admin1', role: 'admin' });
  assert.equal(state.returnAdjustments.length, 500);
  assert.equal(state.returnAdjustmentsTruncated, true);
  assert.equal(state.returnAdjustmentsTotalKnown, 501, 'البلا تاريخ معدود في المعروف حتى لو خرج من المعروض');
});

test('3ج) الكاشير يرى قيوده هو فقط — وبلا createdAt منها يصل', async () => {
  const seed = seedStore({
    'stores/main/returnAdjustments/mine': { saleId: 's1', total: 10, cashierId: 'cashier1' },
    'stores/main/returnAdjustments/other': { saleId: 's2', total: 20, cashierId: 'admin1', createdAt: ts(NOW) }
  });
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  const state = await repo.readState({ id: 'cashier1', role: 'cashier' });
  assert.deepEqual(plain(state.returnAdjustments.map(a => a.id)), ['mine']);
  assert.equal(state.returnAdjustmentsTruncated, false);
});

test('3د) التقرير يمرّر truncated/totalKnown من readState', () => {
  const U = loadUtils();
  const report = U.storePeriodReport({
    sales: [], expenses: [], shifts: [], products: [], deletedProducts: [], productCosts: [],
    returnAdjustments: [{ id: 'a1', total: 10, createdAt: NOW }],
    returnAdjustmentsTruncated: true, returnAdjustmentsTotalKnown: 502,
    startMs: NOW - DAY, endMs: NOW + DAY,
    previousStartMs: NOW - 2 * DAY, previousEndMs: NOW - DAY
  });
  assert.equal(report.returnAdjustments.truncated, true);
  assert.equal(report.returnAdjustments.totalKnown, 502);
});

/* ---------- 4) «بلا تاريخ» لا «Invalid Date» ---------- */
test('4) formatDateShort لا يعرض «Invalid Date» أبدًا — بلا تاريخ بدلها', () => {
  const U = loadUtils();
  assert.equal(U.formatDateShort('garbage'), 'بلا تاريخ');
  assert.equal(U.formatDateShort(NaN), 'بلا تاريخ');
  assert.equal(U.formatDateShort(null), 'بلا تاريخ');
  assert.equal(U.formatDateShort(0), 'بلا تاريخ');
  assert.doesNotMatch(U.formatDateShort('not-a-date'), /Invalid Date/);
  assert.notEqual(U.formatDateShort(NOW), 'بلا تاريخ', 'تاريخ صالح يعرض تاريخًا');
});

/* ---------- 5) عميل بمعرّف غير مطبَّع ---------- */
test('5أ) تعديل عميل بمعرّف عربي الأرقام يرحّل المستند بلا تكرار ويحفظ العدّادات', async () => {
  const seed = seedStore({
    'stores/main/customers/٠١٠٠١٢٣٤٥٦٧': { name: 'قديم', phone: '٠١٠٠١٢٣٤٥٦٧', ordersCount: 3, totalSpent: 500, lastSaleId: 's9', createdAt: ts(NOW - DAY), createdBy: 'admin1' }
  });
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  const saved = await repo.saveCustomer(
    { name: 'قديم محدث', phone: '01001234567', address: 'شارع 1' },
    { existingId: '٠١٠٠١٢٣٤٥٦٧', allowRename: true });
  assert.equal(saved.docId, '01001234567');
  assert.equal(fake.get('customers', '٠١٠٠١٢٣٤٥٦٧'), undefined, 'المستند الخام القديم رُحّل لا بقي');
  assert.equal(fake.all('customers').length, 1, 'لا تكرار');
  const stored = fake.get('customers', '01001234567');
  assert.equal(stored.name, 'قديم محدث');
  assert.equal(stored.ordersCount, 3, 'العدّادات محمولة');
  assert.equal(stored.totalSpent, 500);
  assert.equal(stored.lastSaleId, 's9');
});

test('5ب) حذف عميل بمعرّف خام (+20 وفراغات) يحذف المستند فعلًا', async () => {
  const seed = seedStore({
    'stores/main/customers/+20 100 123 4567': { name: 'خام', phone: '+20 100 123 4567', ordersCount: 1, totalSpent: 50 }
  });
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  await repo.deleteCustomer('+20 100 123 4567');
  assert.equal(fake.all('customers').length, 0, 'المستند الخام حُذف لا بقي');
});

test('5ج) قراءة عميل بمعرّف خام بالفراغات تجده بالمفتاح المطبَّع', async () => {
  const seed = seedStore({
    'stores/main/customers/0100 123 4567': { name: 'مفرّغ', phone: '0100 123 4567', ordersCount: 2, totalSpent: 80 }
  });
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  const found = await repo.getCustomerByPhone('01001234567');
  assert.ok(found, 'وُجد رغم الفراغات في المعرّف');
  assert.equal(found.name, 'مفرّغ');
  const sales = await repo.listCustomerSales('01001234567');
  assert.deepEqual(sales, []);
});

test('5د) سجل عميل فارغ: التعديل يملؤه في نفس المستند بلا مستند ثانٍ', async () => {
  const seed = seedStore({
    'stores/main/customers/01001234567': {}
  });
  const fake = makeFakeFirestore(seed);
  const repo = loadRepository(fake);
  await repo.saveCustomer({ name: 'مملوء', phone: '01001234567', address: 'شارع 2' }, { existingId: '01001234567' });
  assert.equal(fake.all('customers').length, 1);
  const stored = fake.get('customers', '01001234567');
  assert.equal(stored.name, 'مملوء');
  assert.equal(stored.ordersCount, 0);
});

/* ---------- 6) مستخدم بلا دور / محذوف ---------- */
test('6أ) مستخدم بلا دور لا يُختم «كاشير» — يُبلَّغ ليُحدَّد صراحةً', () => {
  // normalizeAll يرجع { report, patches } — لا سجلات مطبَّعة؛
  // غياب الدور يُثبت من غياب حقل role عن الـpatch ومن سجل unfixable.
  const result = Schema.normalizeAll({ users: [{ id: 'u9', name: 'قديم بلا دور' }] });
  const patch = result.patches.find(p => p.collection === 'users' && p.id === 'u9');
  assert.ok(patch, 'سجل u9 ظهر في التطبيع');
  assert.ok(!('role' in (patch.patch || {})), 'لا ختم «كاشير» صامت في الـpatch');
  const entry = result.report.collections.users.unfixable.find(u => u.id === 'u9');
  assert.ok(entry && /دور/.test(entry.reason), 'يُبلَّغ أن الدور غائب ويُحدَّد من شاشة المستخدمين');
});

test('6ب) مستخدم محذوف: شارة «محذوف» لا «موقوف»، ولا زر تفعيل كاذب في الواجهة', () => {
  const U = loadUtils();
  assert.equal(U.userStatusLabel({ active: true, deleted: true }), 'محذوف');
  assert.equal(U.userStatusLabel({ active: true, deleted: 'true' }), 'محذوف', 'محذوف نصي أيضًا');
  assert.equal(U.userStatusLabel({ active: false, deleted: false }), 'موقوف');
  assert.equal(U.userStatusLabel({ active: true, deleted: false }), 'نشط');
  // الزر: المحذوف لا يظهر له زر تبديل أصلًا في renderUsersList.
  const usersSection = appSrc.slice(appSrc.indexOf('function renderUsersList()'));
  assert.match(usersSection, /!deleted \? `<button class="btn \$\{active \? 'btn-danger' : 'btn-outline'\} btn-sm" data-toggleuser=/,
    'زر التفعيل/الإيقاف مخفي عن المحذوف');
  assert.match(usersSection, /المستخدم محذوف — التفعيل لا يعيده/,
    'حارس في المعالج يرفض تفعيل محذوف حتى لو وصل الزر');
});

/* ---------- 7) استعادة: مرتجعة قديمة تبقى مرتجعة ---------- */
test('7) مرتجعة بصيغ قديمة (نص/1/حالة/returnedAt) تبقى مرتجعة بعد restoreBackup', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  const sale = (id, no, extra) => ({ id, invoiceNo: no, items: [{ productId: 'cake', qty: 1, price: 30 }], total: 30, date: NOW, paymentMethod: 'cash', ...extra });
  const data = {
    complete: true, schemaVersion: 2,
    products: [{ id: 'cake', name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true }],
    sales: [
      sale('s1', 1, { returned: 'true' }),
      sale('s2', 2, { status: 'returned' }),
      sale('s3', 3, { returnedAt: NOW }),
      sale('s4', 4, { returned: 1 }),
      sale('s5', 5, {})
    ],
    moves: [], categories: [], suppliers: [], parked: [], expenses: [], shifts: [], customers: [],
    productCosts: [], purchaseOrders: [], stockCounts: [], returnAdjustments: []
  };
  const result = await repo.restoreBackup(data, { id: 'admin1', role: 'admin' });
  assert.equal(result.counts.sales, 5);
  const restored = fake.all('sales');
  const byId = Object.fromEntries(restored.map(s => [s.id, s]));
  for (const id of ['s1', 's2', 's3', 's4']) {
    assert.equal(byId[id].returned, true, `${id} مرتجعة بعد الاستعادة`);
  }
  assert.equal(byId.s5.returned, false, 'الحية تبقى حية');
  const U = loadUtils();
  const report = U.storePeriodReport({
    sales: restored, expenses: [], shifts: [], products: [], deletedProducts: [], productCosts: [],
    returnAdjustments: [], startMs: NOW - DAY, endMs: NOW + DAY,
    previousStartMs: NOW - 2 * DAY, previousEndMs: NOW - DAY
  });
  assert.equal(report.totals.revenue, 30, 'فاتورة حية واحدة فقط تُحسب إيرادًا بعد الاستعادة');
});

/* ---------- 8) إعدادات وقواعد ووصفات ---------- */
test('8أ) ضريبة عربية «١٤» تُحفظ 14 لا صفرًا، وتحقق الإعدادات يرفض الخارج عن النطاق', () => {
  const U = loadUtils();
  const merged = U.mergeSettingsForm({ taxRate: 0 }, { taxRate: '١٤' });
  assert.equal(merged.settings.taxRate, 14, 'أرقام عربية في الضريبة لا تُصفَّر');
  assert.match(U.validateSettingsForm({ taxRate: 150 }), /نسبة الضريبة يجب أن تكون رقمًا بين 0 و 100/);
  assert.match(U.validateSettingsForm({ taxRate: 'فاسد' }), /نسبة الضريبة يجب أن تكون رقمًا بين 0 و 100/);
  assert.match(U.validateSettingsForm({ deliveryFee: -5 }), /رسوم التوصيل يجب أن تكون رقمًا لا يقل عن صفر/);
  assert.match(U.validateSettingsForm({ deliveryZones: [{ name: 'أ', fee: -1 }] }), /رسوم منطقة «أ» يجب أن تكون رقمًا لا يقل عن صفر/);
  assert.equal(U.validateSettingsForm({ taxRate: 14, deliveryFee: '٢٠', deliveryZones: [] }), '');
  assert.equal(U.validateSettingsForm({ taxRate: '', deliveryFee: '' }), '', 'فارغ يُتجاهل لا يُرفض');
});

test('8ب) سطور الوصفة: صنف بلا كمية وكمية بلا صنف مرفوضان، وكمية عربية «٢» صالحة', () => {
  const U = loadUtils();
  const bad = U.validateRecipeLines([
    { productId: 'flour', qty: '٢' },
    { productId: '', qty: 1 },
    { productId: 'sugar', qty: 0 },
    { productId: 'milk', qty: 'فاسد' }
  ]);
  assert.equal(bad.valid, false);
  assert.equal(bad.errors.length, 3);
  assert.equal(U.validateRecipeLines([{ productId: 'flour', qty: '٢' }]).valid, true);
  assert.equal(U.validateRecipeLines([{ productId: 'cake', qty: 1 }], 'cake').valid, false, 'صنف مكون في وصفته مرفوض');
  assert.equal(U.normalizeRecipe([{ productId: 'flour', qty: '٢' }], null)[0].qty, 2, 'كمية عربية لا تُسقط السطر');
});

test('8ج) قواعد Firestore: إعدادات ترفض ضريبة نصية/خارج 0–100 ورسومًا سالبة', () => {
  assert.match(rules, /function validSettings\(data\)/);
  assert.match(rules, /data\.taxRate is number && data\.taxRate >= 0 && data\.taxRate <= 100/);
  assert.match(rules, /data\.deliveryFee is number && data\.deliveryFee >= 0/);
  assert.match(rules, /allow update: if isAdmin\(storeId\) && docId == 'main'\s*\n\s*&& validSettings\(request\.resource\.data\)/,
    'تحديث الإعدادات يشترط validSettings');
  assert.match(rules, /allow create: if \(isAdmin\(storeId\) && docId == 'main'\s*\n\s*&& validSettings\(request\.resource\.data\)\)/,
    'إنشاء الإعدادات يشترط validSettings');
});

/* ---------- 9) واجهة: بطاقة التقرير والنسخ والاستيراد ---------- */
test('9أ) بطاقة التقرير تُفتح تلقائيًا عند قصّ/بلا تاريخ/مصروف فاسد، مع بانر القصّ', () => {
  const render = appSrc.slice(appSrc.indexOf('function renderPeriodReport()'));
  assert.match(render, /card\.open = true/, 'فتح تلقائي عند الحاجة');
  assert.match(render, /report\.returnAdjustments && report\.returnAdjustments\.truncated/,
    'شرط الفتح يشمل قصّ المردود');
  assert.match(render, /قيود المردود مقصوصة عند سقف القراءة \(500\)/,
    'بانر القصّ ظاهر في التقرير');
  assert.match(render, /مصروفات مستبعدة/, 'بانر المصروفات المستبعدة ظاهر');
  assert.match(render, /فواتير محذوفة مستبعدة/, 'بانر المحذوفة ظاهر');
});

test('9ب) استيراد Excel متعدد الورقات يحذّر في التأكيد والتقرير', () => {
  assert.match(appSrc, /book\.SheetNames\.length > 1/, 'يُكتشف تعدد الورقات');
  assert.match(appSrc, /قُرئت الورقة الأولى فقط/, 'نص التحذير يذكر الورقة الأولى فقط');
  assert.match(appSrc, /summary\.warnings = \[sheetWarning, \.\.\.\(summary\.warnings \|\| \[\]\)\]/,
    'التحذير يدخل warnings فيظهر في التأكيد والتقرير');
});

test('9ج) قائمة النسخ السحابية تُظهر بلا exportedAt بشارة «بلا تاريخ» لا تختفي', () => {
  const loadFn = appSrc.slice(appSrc.indexOf('async function loadAutoBackups('));
  assert.match(loadFn, /where\('exportedAt','==',null\)/, 'استعلام منفصل للبلا تاريخ');
  assert.match(loadFn, /undated: true/, 'تُعلَّم بلا تاريخ');
  const viewer = appSrc.slice(appSrc.indexOf('async function openAutoBackupsViewer()'));
  assert.match(viewer, /بلا تاريخ/, 'شارة «بلا تاريخ» في القائمة');
  assert.match(viewer, /بلا-تاريخ/, 'اسم ملف التنزيل لا يصبح undefined');
});

test('9د) استعادة محلية بلا مصروفات/ورديات/معلّقات تحفظ الحالية لا تمسحها', () => {
  const local = appSrc.slice(appSrc.indexOf('function importBackup('));
  assert.match(local, /state\.parked = Array\.isArray\(data\.parked\) \? .* : state\.parked;/,
    'معلّقات غائبة = الحالية');
  assert.match(local, /state\.expenses = Array\.isArray\(data\.expenses\) \? .* : state\.expenses;/,
    'مصروفات غائبة = الحالية');
  assert.match(local, /state\.shifts = Array\.isArray\(data\.shifts\) \? .* : state\.shifts;/,
    'ورديات غائبة = الحالية');
  assert.match(local, /returned: MatgarUtils\.normalizeReturnedFlag\(sale\)/,
    'مرتجعة قديمة تُطبَّع في المسار المحلي أيضًا');
});

test('9هـ) نص قسم النسخ في الإعدادات لا يعد «كاملة» بلا قيد، وكل زر بشرحه', () => {
  const settings = appSrc.slice(appSrc.indexOf('النسخ الاحتياطي'));
  assert.match(settings, /للقراءة والمراجعة فقط — لا تُستعاد\./, 'شرح زر Excel');
  assert.match(settings, /للاستعادة فقط — لا تفتحها للقراءة/, 'شرح زر JSON');
  assert.match(settings, /نفس ملف Excel للقراءة — تُنزَّل الآن يدويًا بدل انتظار موعدها الأسبوعي\./, 'شرح زر الأسبوعية');
  assert.match(settings, /إن ظهر وسم «جزئية» فالنسخة آخر 90 يومًا فقط وليست كاملة/, 'لا وعد كامل بلا قيد');
});
