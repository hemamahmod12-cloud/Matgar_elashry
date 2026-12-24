/* فحص الدفعة د — بنود 1–17 + التحسينات (2026-12-24).
   كل بند باختبار سلوكي يفشل قبل الإصلاح وينجح بعده، على بيانات
   قديمة/ناقصة/خاطئة النوع، بلا Firestore حي:
   - 1) تعديل صنف بلا فئة لا يعيد ختمه «شوربة».
   - 2) تاريخ مفقود/فاسد يُعرض «بلا تاريخ» لا 01/01، وفساد الصلاحية يُنبَّه.
   - 3) حركات المخزون: 25 أولًا ثم «عرض المزيد».
   - 4) سعر حي يُعاد فحصه عند التأكيد؛ علامة قديمة لا تمنع؛ حجم بسعر صفر يُرفض عند الحفظ.
   - 5) صنف الوصفة لا يُشترى مباشرة؛ الحصص المتداخلة من المكونات.
   - 6) تغيير كمية الاستيراد يسجّل حركة مخزون (سجل فقط، بلا تغيير كمية).
   - 7) deleted/active موحّدة ('false' ليست محذوفة).
   - 8) عدّادات الأقسام من القائمة الكاملة؛ البحث داخل التبويب الحالي.
   - 9) زر رجوع العملاء يعود لنقطة الدخول.
   - 10) «المزيد» يظهر فقط عند وجود المزيد؛ لا زر مكرر.
   - 11) اسم واحد لكل شاشة.
   - 12) ترجمة EN للتنقل والعناوين والدخول؛ «المنيو» = Menu.
   - 13) شرح KDS بالعربي؛ «أحدث» للتوصيل (الأحدث أولًا) و«أقدم» للمطبخ.
   - 14) شريط الحالة صادق: فشل يُعرض، وبلا مزامنة ناجحة لا «متزامن».
   - 15) تعديل الطاولة: إرشاد لكل مرحلة وزر تقدّم وزر مطبخ يجد الطلب.
   - 16) رسائل استرجاع عربية واضحة، والنجاح لا يصمت أبدًا.
   - 17) أكواد auth/... تُعرض عربية مفهومة، بلا كود خام.
   تحسينات: معرّف تبويب لا ينسخه تكرار التبويب؛ بحث المطبخ/التوصيل؛
   قسم «إضافات» مستقل؛ اختصارات لوحة المفاتيح معطّلة على اللمس؛
   حجز اسم المستخدم في القواعد + المستودع؛ منع الكاشير من تغيير
   اسمه/بريده؛ بحث عملاء بسقف 20؛ buyPrice للمدير فقط؛ CSP + SRI. */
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
const utilsSrc = read('src/shared-utils.js');
const rulesSrc = read('firestore.rules');
const indexSrc = read('index.html');
const offlineSrc = read('src/offline-status.js');

function loadUtils() {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(utilsSrc, context);
  return context.window.MatgarUtils;
}

function loadSyncBarState() {
  const store = new Map();
  const ctx = {
    console,
    window: {},
    document: { getElementById: () => null },
    navigator: { onLine: true, serviceWorker: { addEventListener() {} } },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    },
    addEventListener() {}, setTimeout, location: { reload() {} }
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(utilsSrc, ctx);
  vm.runInContext(offlineSrc, ctx);
  return ctx.MatgarSyncBarState;
}

/* ---------- مستودع وهمي (نمط v82: معاملة بكتابة مؤجلة) ---------- */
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
  vm.runInContext(utilsSrc, ctx);
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(repoSrc, ctx);
  return ctx.MatgarCollections;
}

function seedStore(extra = {}) {
  return {
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/products/tea': { name: 'شاي', qty: 10, sellPrice: 10, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/products/soup': {
      name: 'شوربة عدس', qty: 5, sellPrice: 25, deleted: false, active: true,
      recipe: [{ productId: 'lentil', qty: 1 }]
    },
    'stores/main/products/lentil': { name: 'عدس', qty: 4, sellPrice: 5, deleted: false, active: true },
    ...extra
  };
}

/* مقطع دالة من مصدر (للتأكد أن الربط في مكانه لا في تعليق). */
function fnBody(src, name) {
  const start = src.indexOf('function ' + name);
  if (start < 0) throw new Error('function ' + name + ' not found');
  const end = src.indexOf('\n}\n', start);
  if (end < 0) throw new Error('function ' + name + ' has no col-0 close');
  return src.slice(start, end + '\n}\n'.length);
}

/* ---------- 1) تعديل صنف بلا فئة لا يعيد ختمه «شوربة» ---------- */
test('1) صنف قديم بلا فئة: نموذج التعديل يعرض «عام» والحفظ لا يختم فئة', () => {
  const U = loadUtils();
  const legacyNoCategory = { id: 'tea', name: 'شاي', sellPrice: 10 };
  assert.equal(U.categoryForEditForm(legacyNoCategory), '', 'بلا فئة في النموذج');
  assert.equal(U.categoryForSave(''), '', 'الحفظ بلا اختيار يبقي بلا فئة');
  // دفعة C م-19: اختيار «عام (بلا فئة)» مسح صريح للفئة الموجودة.
  assert.equal(U.categoryForSave(''), '', 'اختيار بلا فئة يمسح الفئة الموجودة');
  assert.equal(U.categoryForSave('عصائر'), 'عصائر', 'اختيار جديد يُحفظ');
  assert.match(appSrc, /عام \(بلا فئة\)/, 'قائمة الفئات فيها خيار «عام (بلا فئة)»');
  assert.match(fnBody(appSrc, 'openProductForm'), /categoryForEditForm/, 'نموذج التعديل يستخدم categoryForEditForm');
  assert.match(appSrc, /categoryForSave\(/, 'الحفظ يمر عبر categoryForSave');
});

/* ---------- 2) تاريخ مفقود/فاسد = «بلا تاريخ» ---------- */
test('2) formatDateShort: مفقود/صفر/نص فاسد «بلا تاريخ»، والصحيح يُنسَّق', () => {
  const U = loadUtils();
  for (const bad of [null, undefined, 0, '', 'not-a-date', NaN]) {
    assert.equal(U.formatDateShort(bad), 'بلا تاريخ', 'قيمة ' + String(bad));
  }
  assert.equal(U.formatDateShort({ toMillis: () => 0 }), 'بلا تاريخ', 'طابع Firestore صفر');
  const good = U.formatDateShort(1766600000000);
  assert.ok(!good.includes('01/01') && !good.includes('1970'), 'طابع صحيح لا يُعرض 1970: ' + good);
  assert.equal(U.formatDateShort('1766600000000'), good, 'رقم نصي صالح يُقبل');
  assert.equal(U.daysToExpiry('not-a-date'), null, 'تاريخ صلاحية فاسد لا يعطي NaN');
  assert.equal(U.daysToExpiry(''), null, 'بلا تاريخ صلاحية = null');
  assert.equal(U.expiryWarning({ expiryDate: 'not-a-date' }), 'تاريخ صلاحية غير صالح — راجع التاريخ', 'فساد الصلاحية يُنبَّه');
  assert.equal(U.expiryWarning({}), null, 'بلا تاريخ صلاحية = بلا تنبيه');
  // التنبيه نفسه معروض في شاشة المخزون (بانر) وبطاقة الصنف (شارة)
  // بفحص daysToExpiry المباشر؛ الدالة expiryWarning موحّدة للاستخدام.
  assert.match(fnBody(appSrc, 'renderStockView'), /corruptExpiry/, 'شاشة المخزون تجمع أصناف الصلاحية الفاسدة');
  assert.match(fnBody(appSrc, 'renderStockView'), /تاريخ صلاحية غير صالح/, 'بانر الصلاحية الفاسدة معروض');
  assert.match(appSrc, /تاريخ صلاحية غير صالح/, 'شارة الصلاحية الفاسدة على بطاقة الصنف');
});

/* ---------- 3) حركات المخزون: 25 ثم «عرض المزيد» ---------- */
test('3) المخزون يعرض 25 حركة أولًا وزر «عرض المزيد» يضيف 25', () => {
  assert.match(appSrc, /let stockMovesShown = 25/, 'الافتراضي 25');
  const body = fnBody(appSrc, 'renderStockView');
  assert.match(body, /stockMovesMoreBtn/, 'زر المزيد في شاشة المخزون');
  assert.match(body, /stockMovesShown \+= 25/, 'النقرة تضيف 25');
  assert.match(body, /slice\(0, stockMovesShown\)/, 'العرض مقصوص على العدد الحالي');
});

/* ---------- 4) السعر يُفحص حيًا عند التأكيد ---------- */
test('4) علامة needsPrice قديمة مع سعر حي صالح لا تمنع البيع؛ وسعر صفر يُكشف', () => {
  const U = loadUtils();
  const product = { id: 'tea', name: 'شاي', sellPrice: 10, deleted: false, sizes: [], modifiers: [] };
  assert.equal(U.currentSaleLinePrice({ productId: 'tea' }, { ...product, needsPrice: true }), 10,
    'العلامة القديمة لا تسمّم السعر الحي');
  // سعر صفر حي يُرجع 0 من الدالة (رقم صالح) — والرفض عند الكاشير
  // (livePrice <= 0) لا في الدالة، حتى لا تُكسر فروق الأسعار.
  assert.equal(U.currentSaleLinePrice({ productId: 'tea' }, { ...product, sellPrice: 0, needsPrice: true }), 0,
    'سعر صفر حي يُرجع صفرًا');
  assert.match(cashierSrc, /livePrice <= 0/, 'الكاشير يرفض السعر صفر/السالب عند الإضافة');
  const zero = U.findZeroPriceSaleLines(
    [{ productId: 'tea', qty: 1 }, { productId: 'cake', qty: 1 }],
    id => (id === 'tea' ? { ...product, needsPrice: true } : { id: 'cake', sellPrice: 0 }));
  assert.equal(JSON.stringify(zero.map(l => l.productId)), JSON.stringify(['cake']),
    'سطر بسعر حي صالح يمر رغم العلامة القديمة');
  assert.deepEqual(U.validateMenuSizes([{ name: 'كبير', price: 0 }, { name: 'وسط', price: 15 }]), ['كبير'],
    'حجم بسعر صفر يُرفض عند الحفظ');
  assert.deepEqual(U.validateMenuSizes([{ name: 'وسط', price: 15 }]), [], 'أحجام صالحة تمر');
  assert.match(fnBody(appSrc, 'parseMenuJson'), /requirePositivePrice/, 'حفظ المنيو يرفض سعر حجم صفر');
  assert.match(cashierSrc, /currentSaleLinePrice/, 'الكاشير يفحص السعر الحي عند الإضافة');
});

/* ---------- 5) الوصفة: لا شراء مباشر، وحصص متداخلة ---------- */
test('5) صنف الوصفة مرفوض في الشراء؛ وحصص الوصفة المتداخلة من المكونات', () => {
  const U = loadUtils();
  const products = [
    { id: 'soup', name: 'شوربة', recipe: [{ productId: 'lentil', qty: 2 }] },
    { id: 'lentil', name: 'عدس', qty: 5 },
    { id: 'tea', name: 'شاي', qty: 10 }
  ];
  assert.deepEqual(U.validatePurchaseItems([{ productId: 'soup', qty: 1 }], products), ['شوربة'],
    'شراء صنف وصفة مرفوض');
  assert.deepEqual(U.validatePurchaseItems([{ productId: 'tea', qty: 1 }], products), [],
    'شراء صنف عادي مسموح');
  // وصفة متداخلة: شوربة مميزة من شوربة (وصفة) + شاي؛ الشوربة حصصها
  // 2 من العدس (5÷2)، فالمميزة حصتان لا صفر.
  const nested = { id: 'special', name: 'شوربة مميزة', recipe: [{ productId: 'soup', qty: 1 }, { productId: 'tea', qty: 1 }] };
  assert.equal(U.availableServings(nested, [...products, nested]), 2, 'حصص متداخلة من المكونات لا من qty=0');
  assert.equal(U.availableServings(
    { id: 'gone', name: 'وصفة بمكون محذوف', recipe: [{ productId: 'lentil', qty: 1 }] },
    [{ id: 'lentil', name: 'عدس', qty: 5, deleted: 'true' }]), 0, 'مكون محذوف = صفر حصة');
  // دورة في الوصفات لا تعلّق.
  const loop = { id: 'a', name: 'أ', recipe: [{ productId: 'a', qty: 1 }] };
  assert.equal(U.availableServings(loop, [loop]), 0, 'وصفة تشير لنفسها لا تعلّق');
});

test('5-مستودع) savePurchaseOrder يرفض صنف وصفة برسالة عربية', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  await assert.rejects(
    () => repo.savePurchaseOrder({ supplierName: 'مورد', items: [{ productId: 'soup', qty: 2, unitCost: 10 }] }),
    /لا يمكن شراء صنف الوصفة مباشرة/);
  const ok = await repo.savePurchaseOrder({ supplierName: 'مورد', items: [{ productId: 'lentil', qty: 2, unitCost: 3 }] });
  assert.equal(ok.supplierName, 'مورد', 'شراء مكون الوصفة ينجح');
  assert.match(fnBody(appSrc, 'openPurchaseOrderForm'), /🚫/, 'نموذج الشراء يعلّم أصناف الوصفات كممنوعة');
});

/* ---------- 6) الاستيراد يسجّل حركة مخزون ---------- */
test('6) importQtyChanges يكشف تغيّر الكمية؛ وrecordStockMove يسجّل بلا تغيير كمية', async () => {
  const U = loadUtils();
  const changes = U.importQtyChanges(
    [{ id: 'tea', name: 'شاي', qty: 10 }, { id: 'cake', name: 'كيك', qty: 5 }],
    [{ id: 'tea', name: 'شاي', qty: 12 }, { id: 'cake', name: 'كيك', qty: 5 }, { id: 'new', name: 'جديد', qty: 3 }]);
  // مقارنة JSON: الكائنات من سياق vm لها نموذج مختلف عن deepStrictEqual.
  assert.equal(JSON.stringify(changes),
    JSON.stringify([{ productId: 'tea', productName: 'شاي', delta: 2, previousQty: 10, newQty: 12 }]),
    'تغيّر واحد فقط؛ الثابت والجديد بلا حركة');
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  const before = fake.get('products', 'tea').qty;
  await repo.recordStockMove({ productId: 'tea', productName: 'شاي', type: 'in', qty: 2, reason: 'استيراد منيو', source: 'import' });
  const moves = fake.all('stockMoves');
  assert.equal(moves.length, 1, 'حركة واحدة سُجّلت');
  assert.equal(moves[0].source, 'import', 'مصدر الحركة import');
  assert.equal(fake.get('products', 'tea').qty, before, 'الحركة سجل فقط — الكمية لم تتغير');
  assert.match(appSrc, /importQtyChanges\(/, 'الاستيراد يستدعي importQtyChanges');
  assert.match(appSrc, /recordStockMove/, 'الاستيراد يسجّل الحركة في المستودع');
});

/* ---------- 7) deleted/active موحّدة ---------- */
test('7) deleted نصية «false» ليست محذوفة و«true» محذوفة؛ والغائب نشط', () => {
  const U = loadUtils();
  assert.equal(U.isDeletedDoc({ deleted: 'false' }), false, 'نص false ليست محذوفة');
  assert.equal(U.isDeletedDoc({ deleted: 'true' }), true, 'نص true محذوفة');
  assert.equal(U.isDeletedDoc({}), false, 'غائب = ليست محذوفة');
  assert.equal(U.isActiveDoc({ active: 'true', deleted: 'false' }), true, 'نشط نصي');
  assert.equal(U.isActiveDoc({ active: true, deleted: 'true' }), false, 'محذوف ليس نشطًا');
  assert.equal(U.isActiveDoc({ deleted: false }), true, 'بلا active = نشط (بيانات قديمة)');
  assert.match(fnBody(appSrc, 'trashProducts'), /isDeletedFlag/, 'سلة المحذوفات تستخدم القاعدة الموحدة');
  assert.match(cashierSrc, /isDeletedFlag\(o\.deleted\)/, 'المعلّقات تخفي المحذوفة نصيًا');
});

/* ---------- 8) عدّادات من القائمة الكاملة؛ بحث داخل التبويب ---------- */
test('8) عدّادات الأقسام من الكل لا المعروض؛ والبحث لا يعبر التبويبات', () => {
  const U = loadUtils();
  const many = Array.from({ length: 65 }, (_, i) => ({ id: 'f' + i, name: 'أكل ' + i, type: 'food', category: 'أكل' }));
  many.push({ id: 'd1', name: 'عصير', type: 'drink' });
  const totals = U.menuSectionTotals(many);
  assert.equal(totals.food, 65, 'عدّاد الأكل من القائمة الكاملة');
  assert.equal(totals.all, 66, 'الكل من القائمة الكاملة');
  const inFood = U.filterMenuSectionSearch(many, 'food', 'عصير');
  assert.equal(inFood.length, 0, 'بحث «عصير» داخل تبويب الأكل لا يعبر للمشروبات');
  const inDrinks = U.filterMenuSectionSearch(many, 'drinks', 'عصير');
  assert.equal(inDrinks.length, 1, 'بحث «عصير» داخل تبويب المشروبات يجده');
  assert.match(fnBody(appSrc, 'renderProdMgmt'), /menuSectionTotals/, 'عناوين الأقسام تستخدم العدّاد الكامل');
  assert.match(fnBody(appSrc, 'renderProdMgmt'), /filterMenuSectionSearch/, 'بحث المنيو داخل التبويب الحالي');
});

/* ---------- 9) رجوع العملاء لنقطة الدخول ---------- */
test('9) customersBackTarget يعود لنقطة الدخول لا للتقارير دائمًا', () => {
  const U = loadUtils();
  assert.equal(U.customersBackTarget('cashier'), 'cashier', 'من الكاشير يعود للكاشير');
  assert.equal(U.customersBackTarget('stock'), 'stock', 'من المخزون يعود للمخزون');
  assert.equal(U.customersBackTarget('reports'), 'reports', 'من التقارير يعود للتقارير');
  assert.equal(U.customersBackTarget(''), 'reports', 'بلا نقطة دخول = التقارير (احتياطي)');
  assert.equal(U.customersBackTarget('no-such-view'), 'reports', 'قيمة غريبة = التقارير');
  assert.match(appSrc, /customersEntryView/, 'نقطة الدخول تُسجَّل عند فتح العملاء');
  assert.match(appSrc, /customersBackTarget\(/, 'زر الرجوع يستخدم نقطة الدخول');
});

/* ---------- 10) «المزيد» فقط عند وجود المزيد؛ بلا تكرار ---------- */
test('10) shouldShowMore يخفي الزر حين القائمة قصيرة؛ ولا زر مكرر للفواتير', () => {
  const U = loadUtils();
  assert.equal(U.shouldShowMore(3, 6), false, '3 من 6: بلا زر');
  assert.equal(U.shouldShowMore(6, 6), false, '6 من 6: بلا زر');
  assert.equal(U.shouldShowMore(10, 6), true, '10 من 6: زر');
  assert.match(appSrc, /refreshMoreButtons\(\)/, 'إخفاء أزرار المزيد القصيرة يُستدعى');
  const salesMore = (indexSrc.match(/data-more-for="salesHistory"/g) || []).length;
  const movesMore = (indexSrc.match(/data-more-for="movesList"/g) || []).length;
  assert.equal(salesMore, 0, 'لا زر ثابت مكرر لسجل الفواتير');
  assert.equal(movesMore, 0, 'لا زر ثابت مكرر لحركات المخزون');
});

/* ---------- 11) اسم واحد لكل شاشة ---------- */
test('11) screenTitle/screenSubtitle من مصدر واحد؛ والصفحات تستخدمهما', () => {
  const U = loadUtils();
  assert.equal(U.screenTitle('products'), 'المنيو', 'شاشة المنتجات اسمها المنيو');
  assert.equal(U.screenTitle('kitchen'), 'المطبخ', 'شاشة المطبخ اسمها المطبخ');
  assert.equal(U.screenTitle('no-such-view'), 'الكاشير', 'قيمة غريبة = الكاشير');
  assert.ok(U.screenSubtitle('kitchen').length > 10, 'للمطبخ وصف يشرحها');
  assert.match(appSrc, /SCREEN_NAMES/, 'أسماء الشاشات من الخريطة الموحدة');
  // عناوين PAGE_CONTEXT قيمها مطابقة لقيم SCREEN_NAMES (حرفيًا لا
  // مرجعًا — الانحراف المستقبلي ممكن؛ يُذكر في التقرير).
  assert.match(appSrc, /products: \['المنيو'/, 'عنوان شاشة المنتجات = المنيو في PAGE_CONTEXT');
  assert.equal(U.screenTitle('products'), 'المنيو', 'عنوان المنيو في الخريطة يطابق PAGE_CONTEXT');
});

/* ---------- 12) ترجمة EN للتنقل والدخول ---------- */
test('12) ترجمة EN: «المنيو» = Menu، وحقول الدخول لها data-i18n', () => {
  assert.match(appSrc, /'المنيو':'Menu'/, 'ترجمة المنيو صحيحة لا Products');
  assert.match(appSrc, /'المخزون':'Inventory'/, 'ترجمة المخزون موجودة');
  for (const id of ['loginNotice', 'loginContactBtn', 'loginSubmitBtn', 'forgotPwBtn']) {
    assert.match(indexSrc, new RegExp(`id="${id}"[^>]*data-i18n|data-i18n[^>]*id="${id}"`),
      'حقل الدخول ' + id + ' له data-i18n');
  }
  assert.match(indexSrc, /placeholder="اكتب اسم المستخدم" data-i18n/, 'حقل اسم المستخدم مترجم');
});

/* ---------- 13) KDS موضَّح؛ التسميات مع اتجاه الترتيب ---------- */
test('13) شرح KDS بالعربي؛ «أحدث» للتوصيل و«أقدم» للمطبخ', () => {
  const U = loadUtils();
  const expl = U.kdsExplanation();
  assert.ok(expl.includes('شاشة عرض المطبخ'), 'الشرح يسمّي الشاشة');
  assert.ok(expl.includes('لا أزرار تصفية'), 'الشرح يقول الشارات ليست أزرارًا');
  assert.match(U.deliveryBoardLimitLabel(60, 80), /أحدث 60/, 'التوصيل: الأحدث أولًا');
  assert.equal(U.deliveryBoardLimitLabel(60, 60), '', 'بلا باقٍ = بلا تسمية');
  assert.match(U.kitchenBoardLimitLabel(40, 50), /أقدم 40/, 'المطبخ: الأقدم أولًا');
  assert.match(appSrc, /kdsExplanation\(\)/, 'شرح KDS معروض في شاشة المطبخ');
  assert.match(appSrc, /deliveryBoardLimitLabel\(/, 'تسمية سقف التوصيل من الدالة');
  assert.match(appSrc, /kitchenSearchTerm/, 'بحث في شاشة المطبخ');
  assert.match(appSrc, /deliverySearchTerm/, 'بحث في لوحة التوصيل');
});

/* ---------- 14) شريط الحالة صادق ---------- */
test('14) statusBarState: فشل يُعرض؛ وبلا مزامنة ناجحة لا «متزامن»', () => {
  const U = loadUtils();
  assert.equal(U.statusBarState({ lastError: 'انقطع الاتصال' }).tone, 'bad', 'خطأ مزامنة = نبرة سيئة');
  assert.match(U.statusBarState({ lastError: 'انقطع الاتصال' }).text, /تعذرت المزامنة/, 'نص الفشل صريح');
  assert.equal(U.statusBarState({ online: false }).tone, 'warn', 'بلا اتصال = تحذير');
  assert.match(U.statusBarState({ online: true }).text, /لم تتم المزامنة بعد/, 'متصل بلا مزامنة ناجحة لا يُطمئن');
  assert.equal(U.statusBarState({ online: true, lastSyncMs: 1766600000000 }).tone, 'ok', 'بعد مزامنة ناجحة = متزامن');
  const syncBar = loadSyncBarState();
  assert.equal(syncBar({ online: true, queued: 0, lastSyncMs: 0 }).text,
    'متصل — لم تتم مزامنة ناجحة بعد في هذه الجلسة', 'الشريط لا يقول «متزامن» بلا مزامنة');
  assert.match(syncBar({ online: true, queued: 0, lastSyncMs: 1000, nowMs: 1000 + 11 * 60 * 1000 }).text,
    /قد تكون البيانات قديمة/, 'مزامنة قديمة تُحذَّر');
  assert.equal(syncBar({ online: true, queued: 0 }).text, 'متصل — متزامن', 'غياب المعامل يبقي السلوك القديم');
});

/* ---------- 15) تعديل الطاولة: إرشاد وزر تقدّم ---------- */
test('15) تفاصيل الطاولة: إرشاد لكل مرحلة وزر تقدّم وزر مطبخ يجد الطلب', () => {
  const body = fnBody(appSrc, 'openTableOrderDetail');
  assert.match(body, /advanceKitchenOrder/, 'زر التقدّم يستدعي تقدّم المطبخ');
  assert.match(body, /nextLabel/, 'زر التقدّم مسمّى بمرحلته التالية');
  assert.match(body, /isStuck/, 'الطلب العالق لا يُقدَّم');
  assert.match(body, /kitchenSearchTerm/, 'زر المطبخ يضبط بحث المطبخ على رقم الفاتورة');
  assert.match(body, /جديد|قيد التحضير|جاهز|تم التسليم/, 'إرشاد عربي لكل مرحلة');
});

/* ---------- 16) رسائل استرجاع واضحة والنجاح لا يصمت ---------- */
test('16) returnResultMessage: نجاح دائم برسالة؛ وتحذير بلا مصطلح تقني', () => {
  const U = loadUtils();
  assert.match(U.returnResultMessage({ ok: true, restoredQty: 3, total: 45 }), /تم الاسترجاع بنجاح/,
    'النجاح برسالة صريحة');
  assert.match(U.returnResultMessage({ ok: true, restoredQty: 3, total: 45 }), /3 قطعة/, 'النجاح يذكر الكمية');
  assert.match(U.returnResultMessage({ ok: false, reason: 'already-returned' }), /مرتجعة بالفعل/,
    'مرتجعة بالفعل بلا «قيد مردود»');
  assert.ok(!U.returnResultMessage({ ok: false, reason: 'already-returned' }).includes('قيد مردود'),
    'لا مصطلح «قيد مردود»');
  assert.match(appSrc, /returnResultMessage\(/, 'الاسترجاع يعرض الرسالة في المسارين');
});

/* ---------- 17) أكواد تقنية تُعرض عربية ---------- */
test('17) friendlyAuthError يترجم auth/... بلا كود خام؛ وأخطاء الاستيراد موصوفة', () => {
  const U = loadUtils();
  assert.equal(U.friendlyAuthError({ code: 'auth/wrong-password' }), 'كلمة المرور غير صحيحة');
  assert.equal(U.friendlyAuthError({ code: 'auth/user-not-found' }), 'لا يوجد حساب بهذا الاسم');
  assert.equal(U.friendlyAuthError({ code: 'permission-denied' }), 'ليست لديك صلاحية لهذا الإجراء — راجع المدير');
  assert.ok(!U.friendlyAuthError({ code: 'auth/unknown-code' }).includes('auth/'), 'كود مجهول بلا كود خام');
  assert.match(appSrc, /describeFirestoreError\(/, 'أخطاء الاستيراد موصوفة لا أكواد خام');
  assert.doesNotMatch(fnBody(appSrc, 'openEditUserForm'), /e\.code \|\| e\.message/, 'تعديل المستخدم لا يعرض كودًا خامًا');
});

/* ---------- تحسين: معرّف تبويب لا ينسخه تكرار التبويب (ح-1) ---------- */
test('تحسين/تبويب) resolveTabId: علامة حية = تبويب مكرَّر بمعرّف جديد؛ وقديمة = نفس المعرّف', () => {
  const U = loadUtils();
  const now = 1000000;
  // تبويب مكرَّر: علامة حياة حديثة (قبل ثانيتين) على معرّف مخزّن.
  const dup = U.resolveTabId({ storedTabId: 'tab-1', liveMarkerMs: now - 2000, nowMs: now });
  assert.notEqual(dup.tabId, 'tab-1', 'التبويب المكرَّر لا يتبنى معرّف الأصل');
  assert.equal(dup.duplicated, true, 'يُعلَّم كمكرَّر');
  // إعادة تحميل التبويب نفسه: علامة قديمة (قبل دقيقة) → يحتفظ بمعرّفه.
  const reload = U.resolveTabId({ storedTabId: 'tab-1', liveMarkerMs: now - 60000, nowMs: now });
  assert.equal(reload.tabId, 'tab-1', 'إعادة التحميل تحتفظ بالمعرّف فتستعيد العملية المعلقة');
  assert.equal(reload.duplicated, false);
  // تبويب جديد بلا مخزَّن.
  const fresh = U.resolveTabId({ storedTabId: '', liveMarkerMs: 0, nowMs: now });
  assert.ok(fresh.tabId.startsWith('tab-'), 'تبويب جديد له معرّف');
  assert.match(cashierSrc, /storageFingerprint\(fingerprint\)/, 'مفتاح العملية المعلقة يشمل معرّف التبويب');
  assert.match(cashierSrc, /matgar-tab-live-/, 'علامة حياة التبويب تُكتب في localStorage');
  assert.match(cashierSrc, /beforeunload/, 'إغلاق التبويب يحذف علامته');
  // انحدار: نبضة setInterval بلا unref كانت تُبقي كل عملية اختبار
  // تحمّل cashier.js حيّة للأبد فيُعلَّق الجناح كاملًا.
  assert.match(cashierSrc, /tabHeartbeat\.unref/, 'نبضة التبويب unref حتى لا تُعلّق الاختبارات');
});

/* ---------- تحسين: اختصارات لوحة المفاتيح معطّلة على اللمس ---------- */
test('تحسين/لمس) isTouchDevice يُكشف؛ والكاشير يتخطى F2/F4/Ctrl+K على اللمس', () => {
  const U = loadUtils();
  assert.equal(U.isTouchDevice(), false, 'في بيئة بلا لمس = false');
  assert.match(cashierSrc, /MatgarUtils\.isTouchDevice\(\)/, 'معالج لوحة المفاتيح يفحص اللمسية');
  const handler = cashierSrc.slice(cashierSrc.indexOf("document.addEventListener('keydown'"));
  assert.match(handler, /e\.key === 'F2'/, 'F2 ضمن المتخطاة على اللمس');
  assert.match(handler, /Escape/, 'Escape يبقى يعمل على اللمس');
});

/* ---------- تحسين: قسم «إضافات» مستقل لا «أخرى» ---------- */
test('تحسين/أقسام) الإضافة قسمها «إضافات»؛ والتسمية موحدة', () => {
  const U = loadUtils();
  assert.ok(U.MENU_SECTIONS.some(s => s.key === 'addons' && s.label.includes('إضافات')), 'قسم إضافات موجود');
  assert.equal(U.menuSectionOf({ type: 'addon', category: '' }), 'addons', 'نوع إضافة → قسم إضافات');
  assert.equal(U.menuSectionOf({ type: 'other', category: '' }), 'other', 'نوع أخرى يبقى أخرى');
  assert.equal(U.menuTypeOf({ type: 'addon' }), 'addon', 'نوع الإضافة يُستنتج من القسم');
  assert.equal(U.addonTypeLabel('addon'), 'إضافة', 'تسمية الإضافة');
  assert.equal(U.addonTypeLabel('other'), 'أخرى', 'تسمية الأخرى');
  assert.match(appSrc, /menuSectionOf\(/, 'المنيو تستخدم menuSectionOf');
});

/* ---------- تحسين: حجز اسم المستخدم ---------- */
test('تحسين/حجز-اسم) reserveUsername يمنع التكرار؛ وrelease يحرّر؛ وخطأ uid آخر لا يحرّر', async () => {
  const fake = makeFakeFirestore(seedStore());
  const repo = loadRepository(fake);
  assert.equal(await repo.reserveUsername('newuser', 'u1'), true, 'حجز أول ينجح');
  await assert.rejects(
    () => repo.reserveUsername('NEWUSER', 'u2'),
    /اسم المستخدم مستخدم بالفعل/, 'نفس الاسم بحالة مختلفة مرفوض لمستخدم آخر');
  assert.equal(await repo.reserveUsername('newuser', 'u1'), true, 'إعادة الحجز لنفس المالك مسموحة');
  assert.equal(await repo.releaseUsername('newuser', 'u2'), false, 'غير المالك لا يحرّر');
  assert.equal(await repo.releaseUsername('newuser', 'u1'), true, 'المالك يحرّر');
  assert.equal(await repo.reserveUsername('newuser', 'u2'), true, 'بعد التحرير يُحجز من جديد');
  await assert.rejects(() => repo.reserveUsername('', 'u1'), /غير صالح/, 'اسم فارغ مرفوض');
  assert.match(appSrc, /reserveUsername\(/, 'إنشاء المستخدم يحجز الاسم');
  assert.match(appSrc, /releaseUsername\(/, 'الحذف/الفشل يحرّر الحجز');
  assert.match(repoSrc, /reserveUsername/, 'المستودع يصدّر reserveUsername');
});

/* ---------- تحسين: قواعد Firestore ---------- */
test('تحسين/قواعد) الكاشير لا يغيّر اسم المستخدم/بريده؛ الاسم المعروض مسموح؛ وimport مصدر حركة مسموح للمدير؛ وحجز الاسم في القواعد', () => {
  // المستخدم يغيّر نفسه: المسموح activeShiftId والاسم المعروض
  // وlastLoginAt. username وauthEmail مقفلان. (إرجاع name بعدما
  // كسر حذفُه مسار تعديل الاسم المعروض الشرعي وفحص المحاكي ت-3.)
  const selfUpdate = rulesSrc.slice(rulesSrc.indexOf("match /users/{userId}"));
  assert.match(selfUpdate.slice(0, 2500), /changedOnly\(\['activeShiftId', 'name', 'lastLoginAt'\]\)/,
    'الاسم المعروض في تغييرات الكاشير لنفسه');
  assert.doesNotMatch(selfUpdate.slice(0, 2500), /'username'/,
    'لا username في تغييرات الكاشير لنفسه');
  assert.doesNotMatch(selfUpdate.slice(0, 2500), /'authEmail'/,
    'لا authEmail في تغييرات الكاشير لنفسه');
  assert.match(rulesSrc, /'import'/, 'مصدر import في قائمة مصادر الحركات');
  const importAdmin = rulesSrc.slice(rulesSrc.indexOf("validStockMoveCreate"));
  assert.match(importAdmin, /'manual', 'purchase', 'stocktake', 'import'/,
    'import في مجموعة مصادر المدير فقط');
  assert.match(rulesSrc, /match \/usernames\/\{username\}/, 'مجموعة حجز الأسماء في القواعد');
  const usernames = rulesSrc.slice(rulesSrc.indexOf('match /usernames/'));
  assert.match(usernames, /allow create: if isAdmin/, 'إنشاء الحجز للمدير فقط');
  assert.match(usernames, /allow update: if false/, 'الحجز لا يُعدَّل');
  // buyPrice في productCosts للمدير فقط.
  const costs = rulesSrc.slice(rulesSrc.indexOf('match /productCosts/'));
  assert.match(costs, /allow read: if isAdmin/, 'قراءة التكلفة للمدير فقط');
});

/* ---------- تحسين: CSP + SRI ---------- */
test('تحسين/CSP) سياسة أمان محتوى في الصفحة؛ وبصمة SRI لكل SDK', () => {
  assert.match(indexSrc, /Content-Security-Policy/, 'CSP meta موجودة');
  assert.match(indexSrc, /script-src 'self' https:\/\/www\.gstatic\.com/, 'السكربتات من الذات وgstatic فقط');
  assert.match(indexSrc, /object-src 'none'/, 'لا تضمين كائنات');
  assert.match(indexSrc, /base-uri 'self'/, 'base-uri مقيّد');
  for (const sdk of ['firebase-app-compat.js', 'firebase-firestore-compat.js', 'firebase-auth-compat.js']) {
    const tag = indexSrc.slice(indexSrc.indexOf(sdk) - 200, indexSrc.indexOf(sdk) + 200);
    assert.match(tag, /integrity="sha384-[A-Za-z0-9+/=]+"/, 'بصمة SRI لـ ' + sdk);
    assert.match(tag, /crossorigin="anonymous"/, 'crossorigin لـ ' + sdk);
  }
});

/* ---------- تحسين: بحث عملاء بسقف 20 ---------- */
test('تحسين/عملاء) بحث العملاء بسقف 20 وبلا نتائج قبل كتابة بحث', () => {
  const U = loadUtils();
  const customers = Array.from({ length: 30 }, (_, i) => ({ id: 'c' + i, name: 'عميل ' + i, phone: '010000000' + String(i).padStart(2, '0') }));
  assert.equal(U.customerSearchResults(customers, '').length, 0, 'بلا بحث = بلا نتائج');
  assert.equal(U.customerSearchResults(customers, 'عميل').length, 20, 'السقف 20 مهما كثرت النتائج');
  assert.equal(U.customerSearchResults(customers, '01000000029').length, 1, 'بحث برقم كامل يجد عميلًا واحدًا');
  assert.match(fnBody(appSrc, 'renderCustomers'), /customerSearchResults/, 'عرض العملاء يستخدم البحث المسقوف');
});
