/* بيانات قديمة ناقصة حقول مقابل كل قاعدة — نفس فئة فخ `deleted`:
   مستند قديم بلا حقل كان يُبطل شرطًا في firestore.rules أو يكسر
   مسارًا في العميل، والتحديث نفسه لا يكتب الحقل فلا يُشفى أبدًا.
   الفجوات المثبتة هنا (كلها على مستند قديم ناقص الحقل فقط):
   1) مستخدم بلا active/name/username: فتح/إغلاق وردية يكتب
      activeShiftId فقط، وvalidUser كان يشترط الحقول في المستند
      بعد التحديث فيرفضها بـ permission-denied.
   2) أمر شراء قديم بلا deleted: الاستلام يحدّث الحالة والمجاميع
      بلا deleted، وvalidPurchaseOrder يشترطه فيرفض الاستلام.
   3) جلسة جرد قديمة بلا deleted: التأكيد يحدّث الحالة والسطور
      بلا deleted، وvalidStockCount يشترطه فيرفض التأكيد.
   4) فاتورة قديمة بلا returned: فرع الاسترجاع في القواعد كان
      يقرأ resource.data.returned بلا حارس فيرفض استرجاع
      الكاشير صاحبها (المدير كان يمر من فرع isAdmin).
   5) عميل قديم بلا updatedAt: orderBy('updatedAt') في
      listCustomers كان يستبعده من قائمة المدير بصمت.
   لا محاكي قواعد Firestore متاح: القواعد تُحاكى بمرايا دقيقة
   لشروطها على حمولات العميل الحقيقية، والعميل يُختبر بمستودع
   وهمي (orderBy فيه يطابق Firestore: يستبعد المستند بلا حقل
   الترتيب). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');
const repoSrc = read('src/collections-repository.js');
const plain = value => JSON.parse(JSON.stringify(value));

/* ---------- مرايا شروط القواعد (قديم/جديد) ---------- */
const hasAll = (data, keys) => keys.every(k => k in data);
const isStr = v => typeof v === 'string';

function validUserOld(data) {
  return hasAll(data, ['name', 'username', 'role', 'active'])
    && isStr(data.name) && data.name.length > 0 && data.name.length <= 100
    && isStr(data.username) && data.username.length > 0 && data.username.length <= 100
    && ['admin', 'cashier'].includes(data.role)
    && typeof data.active === 'boolean'
    && (!('authEmail' in data) || isStr(data.authEmail))
    && (!('activeShiftId' in data) || data.activeShiftId == null || isStr(data.activeShiftId));
}
// مرآة validUserUpdate الجديد في firestore.rules.
function validUserUpdateNew(data, old) {
  const nameOk = (isStr(data.name) && data.name.length > 0 && data.name.length <= 100)
    || (!('name' in data) && !('name' in old));
  const usernameOk = (isStr(data.username) && data.username.length > 0 && data.username.length <= 100)
    || (!('username' in data) && !('username' in old));
  const activeOk = typeof data.active === 'boolean'
    || (!('active' in data) && !('active' in old));
  return hasAll(data, ['role'])
    && ['admin', 'cashier'].includes(data.role)
    && nameOk && usernameOk && activeOk
    && (!('authEmail' in data) || isStr(data.authEmail))
    && (!('activeShiftId' in data) || data.activeShiftId == null || isStr(data.activeShiftId));
}
const money = v => typeof v === 'number' && v >= 0 && v <= 100000000;
function validPurchaseOrder(data) {
  return hasAll(data, ['supplierName', 'items', 'status', 'totalCost', 'deleted'])
    && isStr(data.supplierName) && data.supplierName.length > 0 && data.supplierName.length <= 200
    && Array.isArray(data.items) && data.items.length > 0 && data.items.length <= 200
    && ['draft', 'sent', 'partial', 'received'].includes(data.status)
    && money(data.totalCost) && typeof data.deleted === 'boolean';
}
function validStockCount(data) {
  return hasAll(data, ['status', 'lines', 'deleted'])
    && ['draft', 'confirmed'].includes(data.status)
    && Array.isArray(data.lines) && data.lines.length > 0 && data.lines.length <= 500
    && typeof data.deleted === 'boolean';
}
// فرع الاسترجاع في القواعد: القديم يقرأ الحقل بلا حارس فيرمي
// خطأ على فاتورة بلا returned؛ الجديد يعامل الغائب كغير مرتجعة.
function returnBranchOld(resource) {
  if (!('returned' in resource)) throw new Error('missing field: returned');
  return resource.returned === false;
}
function returnBranchNew(resource) {
  // بند 8 (v82): القواعد الآن !flagOn(resource.data.get('returned', false))
  // — غائب أو نصي «false» غير مرتجعة، وtrue/«true» مرتجعة فعلًا.
  const v = ('returned' in resource) ? resource.returned : false;
  return !(v === true || v === 1 || v === 'true' || v === '1');
}

/* ---------- مستودع وهمي (نمط اختبارات التوصيل/الوصفات) ---------- */
function makeFakeFirestore(seed, uid = 'cashier1') {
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
  function collectionFor(pathName) {
    let filters = [];
    let orderField = null;
    let limitCount = Infinity;
    const query = {
      where(field, op, value) { filters.push([field, value]); return query; },
      // مثل Firestore: المستند بلا حقل الترتيب مستبعد من النتيجة.
      orderBy(field) { orderField = field; return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, value]) => item.data[field] === value))
          .filter(item => orderField === null || item.data[orderField] !== undefined)
          .sort((a, b) => {
            if (orderField === null) return 0;
            const av = a.data[orderField];
            const bv = b.data[orderField];
            const an = av && typeof av === 'object' ? (av.seconds || 0) : Number(av || 0);
            const bn = bv && typeof bv === 'object' ? (bv.seconds || 0) : Number(bv || 0);
            return bn - an;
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

/* ---------- 1) مستخدم قديم بلا active ---------- */
test('مستخدم قديم بلا active: فتح وردية كان يرفضه validUser، وvalidUserUpdate الجديد يقبله', () => {
  const oldUser = { name: 'كاشير', username: 'cashier1', role: 'cashier' }; // بلا active
  const afterOpenShift = { ...oldUser, activeShiftId: 'shift9' }; // كل ما يكتبه فتح الوردية
  assert.equal(validUserOld(afterOpenShift), false, 'القديم يرفض: active غائب');
  assert.equal(validUserUpdateNew(afterOpenShift, oldUser), true, 'الجديد يقبل: غائب في المستندين');
  // بلا name أيضًا (سجل أقدم): فتح الوردية لا يكتب الاسم.
  const olderUser = { username: 'cashier1', role: 'cashier' };
  const afterOlder = { ...olderUser, activeShiftId: 'shift9' };
  assert.equal(validUserOld(afterOlder), false);
  assert.equal(validUserUpdateNew(afterOlder, olderUser), true);
});

test('validUserUpdate لا يفتح ثغرة: حذف active موجود مرفوض، ونوع خاطئ مرفوض، ودور مرفوض', () => {
  const suspended = { name: 'ك', username: 'k', role: 'cashier', active: false };
  // محاولة نزع active من موقوف (إعادة تفعيل صامتة) مرفوضة.
  assert.equal(validUserUpdateNew({ name: 'ك', username: 'k', role: 'cashier', activeShiftId: 's1' }, suspended), false);
  // active بنوع خاطئ مرفوض.
  assert.equal(validUserUpdateNew({ name: 'ك', username: 'k', role: 'cashier', active: 'yes' }, suspended), false);
  // دور خارج القائمة مرفوض، وغياب الدور مرفوض.
  assert.equal(validUserUpdateNew({ name: 'ك', username: 'k', role: 'owner', active: true }, suspended), false);
  assert.equal(validUserUpdateNew({ name: 'ك', username: 'k', active: true }, suspended), false);
  // تحديث شرعي لمستخدم كامل يمر، والإنشاء يبقى صارمًا.
  assert.equal(validUserUpdateNew({ name: 'ك', username: 'k', role: 'admin', active: true }, suspended), true);
  assert.equal(validUserOld({ name: 'ك', username: 'k', role: 'admin', active: true }), true);
});

test('القواعد: التحديث يستخدم validUserUpdate والإنشاء ما زال validUser', () => {
  assert.match(rules, /function validUserUpdate\(data\)/);
  assert.match(rules, /allow update: if validUserUpdate\(request\.resource\.data\)/);
  assert.match(rules, /allow create: if \(isAdmin\(storeId\) \|\| isBootstrapAdmin\(storeId, userId\)\)\s*\n?\s*&& validUser\(request\.resource\.data, userId\)/);
});

test('فتح وردية لمستخدم قديم بلا active ينجح في العميل ويكتب المؤشر', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/users/cashier2': { name: 'كاشير قديم', username: 'oldcashier', role: 'cashier' }
  }), 'cashier2');
  const repo = loadRepository(fake);
  const shift = await repo.openShift({ openingCash: 100, openedByName: 'كاشير قديم' });
  assert.equal(shift.status, 'open');
  assert.equal(fake.get('users', 'cashier2').activeShiftId, shift.id);
  assert.equal(fake.get('shifts', shift.id).deleted, false);
});

/* ---------- 2) أمر شراء قديم بلا deleted ---------- */
test('استلام أمر شراء قديم بلا deleted يشفي الحقل ويغيّر الحالة', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/purchaseOrders/po-old': {
      supplierName: 'مورد قديم',
      items: [{ productId: 'cake', name: 'كيك', qty: 5, receivedQty: 0, unitCost: 12 }],
      status: 'sent', totalCost: 60
      // بلا deleted: حمولة الاستلام القديمة كانت ترفضها validPurchaseOrder
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  const result = await repo.receivePurchaseOrder('po-old', { cake: 5 });
  assert.equal(result.status, 'received');
  const after = fake.get('purchaseOrders', 'po-old');
  assert.equal(after.deleted, false, 'الاستلام نفسه يكتب deleted:false فيشفى المستند');
  assert.equal(validPurchaseOrder(after), true, 'المستند بعد الاستلام يمر من validPurchaseOrder');
  assert.equal(fake.get('products', 'cake').qty, 15);
});

test('العميل يكتب deleted:false في تحديث الاستلام والتأكيد (فحص مصدري)', () => {
  assert.match(repoSrc, /tx\.update\(orderRef, \{[\s\S]*?deleted: false, \/\/ شفاء أمر قديم بلا deleted/);
  assert.match(repoSrc, /tx\.update\(countRef, \{[\s\S]*?deleted: false, \/\/ شفاء جلسة قديمة بلا deleted/);
});

/* ---------- 3) جلسة جرد قديمة بلا deleted ---------- */
test('تأكيد جلسة جرد قديمة بلا deleted يشفي الحقل ويسوّي الفرق', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/stockCounts/count-old': {
      status: 'draft',
      lines: [{ productId: 'cake', name: 'كيك', unit: '', systemQty: 10, countedQty: 12, diff: 2, unitCost: 12, diffValue: 24 }]
      // بلا deleted
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  const result = await repo.confirmStockCount('count-old');
  assert.equal(result.count.status, 'confirmed');
  const after = fake.get('stockCounts', 'count-old');
  assert.equal(after.deleted, false, 'التأكيد نفسه يكتب deleted:false فيشفى المستند');
  assert.equal(validStockCount(after), true, 'المستند بعد التأكيد يمر من validStockCount');
  assert.equal(fake.get('products', 'cake').qty, 12);
});

/* ---------- 4) فاتورة قديمة بلا returned ---------- */
test('استرجاع فاتورة قديمة بلا returned: الفرع القديم يرمي خطأ والجديد يقبله', () => {
  const legacySale = { invoiceNo: 1001, cashierId: 'cashier1', total: 30 }; // بلا returned
  assert.throws(() => returnBranchOld(legacySale), /missing field/);
  assert.equal(returnBranchNew(legacySale), true);
  assert.equal(returnBranchNew({ ...legacySale, returned: true }), false, 'مرتجعة فعلًا ترفض');
  assert.equal(returnBranchNew({ ...legacySale, returned: false }), true);
  assert.equal(returnBranchNew({ ...legacySale, returned: 'false' }), true, 'نصي «false» غير مرتجعة (بند 8)');
  assert.equal(returnBranchNew({ ...legacySale, returned: 'true' }), false, 'نصي «true» مرتجعة فعلًا');
  assert.match(rules, /!returnedLegacy\(resource\.data\)/); // ح-5: صيغ المرتجعة كلها
});

test('استرجاع فاتورة قديمة بلا returned يتم في العميل كاملًا (مخزون ووردية)', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/sales/sale-old': {
      invoiceNo: 1001, cashierId: 'cashier1', shiftId: 'shift1',
      items: [{ productId: 'cake', qty: 1, name: 'كيك' }],
      subtotal: 30, discount: 0, tax: 0, total: 30,
      paymentMethod: 'نقدي', received: 30, change: 0
      // بلا returned وبلا paymentParts: فاتورة ما قبل التقسيم
    },
    'stores/main/returnRequests/ret-old': {
      cashierId: 'cashier1', status: 'pending', saleId: 'sale-old',
      items: [{ productId: 'cake', qty: 1 }]
    }
  }));
  const repo = loadRepository(fake);
  const result = await repo.processReturnRequest('ret-old');
  assert.equal(result.status, 'completed');
  assert.equal(fake.get('sales', 'sale-old').returned, true);
  assert.equal(fake.get('products', 'cake').qty, 11);
});

/* ---------- 5) عميل قديم بلا updatedAt ---------- */
// عيب 16 (v59): القائمة «أحدث 500» فعلًا بترتيب خادمي، لكن عميلًا
// قديمًا بلا updatedAt يستبعده orderBy بصمت — فتُدمج مستنداته
// بقراءة ثانية بلا ترتيب (إن لم يمتلئ السقف) بدل إخفائه.
test('عميل قديم بلا updatedAt يظهر في قائمة المدير رغم orderBy الخادمي', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/customers/01000000001': {
      name: 'عميل قديم', phone: '01000000001', address: '',
      points: 5, ordersCount: 2, totalSpent: 100, lastSaleId: '',
      createdAt: { seconds: 1000 }
      // بلا updatedAt: الاستعلام المرتب وحده كان يستبعده بصمت
    },
    'stores/main/customers/01000000002': {
      name: 'عميل جديد', phone: '01000000002', address: '',
      points: 0, ordersCount: 0, totalSpent: 0, lastSaleId: '',
      createdAt: { seconds: 3000 }, updatedAt: { seconds: 3000 },
      createdBy: 'admin1', updatedBy: 'admin1'
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  // الاستعلام المرتب وحده (للإثبات): orderBy يستبعد القديم.
  const oldQuery = await fake.firebase.firestore()
    .collection('stores').doc('main').collection('customers')
    .orderBy('updatedAt', 'desc').limit(500).get();
  assert.deepEqual(oldQuery.docs.map(d => d.id), ['01000000002']);
  // القائمة الجديدة ترجع الاثنين، الأحدث أولًا.
  const list = await repo.listCustomers(200);
  assert.deepEqual(Array.from(list, c => c.id), ['01000000002', '01000000001']);
});

test('قائمة العملاء تستخدم orderBy على updatedAt مع دمج القديم بلا الحقل (فحص مصدري)', () => {
  const fn = repoSrc.slice(repoSrc.indexOf('async function listCustomers'));
  const body = fn.slice(0, fn.indexOf('async function deleteCustomer'));
  assert.match(body, /orderBy\('updatedAt', 'desc'\)/);
  assert.match(body, /ordered\.length >= capped/);
  assert.match(body, /\.sort\(byTime\)/);
});
