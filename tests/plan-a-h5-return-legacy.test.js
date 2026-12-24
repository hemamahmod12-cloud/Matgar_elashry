/* ح-5 (دفعة A): إعادة استرجاع فاتورة status:returned أو returnedAt بلا علم returned تضاعف المخزون — زر الاسترجاع وcreateReturnRequest/processReturnRequest يفحصون returned فقط، بينما normalizeReturnedFlag يعتبرها مرتجعة. اختبار سلوكي بكاشير حقيقي وبيانات قديمة؛ المخزون لا يتغير والخطأ already-returned. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');

/* ---------- Firestore وهمي واعٍ بالاستعلامات ---------- */
function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  const fieldOf = (data, field) => String(field).split('.')
    .reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), data);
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
      async update(data) {
        if (!docs.has(pathName)) throw new Error('missing-doc');
        applySet(ref, data, { merge: true });
      },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName, state = {}) {
    // استعلامات Firestore غير قابلة للتعديل: كل where/orderBy
    // يرجع استعلامًا جديدًا — مشاركة الحالة كانت تخفي مبيعات
    // الكاشير في الوهمي فقط لا في الحقيقي.
    const wheres = state.wheres || [];
    const order = state.order || null;
    const limitN = state.limitN ?? null;
    const limitLastN = state.limitLastN ?? null;
    function runQuery() {
      const prefix = `${pathName}/`;
      let found = [...docs.entries()]
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }));
      for (const [field, op, value] of wheres) {
        found = found.filter(item => {
          const actual = fieldOf(item.data, field);
          if (actual === undefined) return false; // غائب لا يطابق أي where
          if (op === '==') return actual === value;
          if (op === 'in') return Array.isArray(value) && value.includes(actual);
          if (op === '>=') return actual >= value;
          if (op === '<') return actual < value;
          if (op === '!=') return actual !== value;
          return false;
        });
      }
      if (order) {
        const [field, dir] = order;
        found = found.filter(item => fieldOf(item.data, field) !== undefined);
        found.sort((a, b) => {
          const av = fieldOf(a.data, field);
          const bv = fieldOf(b.data, field);
          const cmp = av < bv ? -1 : av > bv ? 1 : 0;
          return dir === 'desc' ? -cmp : cmp;
        });
      }
      if (limitLastN !== null) found = found.slice(-limitLastN);
      if (limitN !== null) found = found.slice(0, limitN);
      return found.map(item => {
        const ref = refFor(`${prefix}${item.id}`);
        return { id: item.id, ref, exists: true, data: () => clone(item.data) };
      });
    }
    const query = {
      where(field, op, value) {
        return collectionFor(pathName, { ...state, wheres: [...wheres, [field, op, value]] });
      },
      orderBy(field, dir) {
        return collectionFor(pathName, { ...state, order: [field, dir || 'asc'] });
      },
      limit(n) { return collectionFor(pathName, { ...state, limitN: n }); },
      limitToLast(n) { return collectionFor(pathName, { ...state, limitLastN: n }); },
      async get() {
        const found = runQuery();
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot(onNext) {
        const found = runQuery();
        onNext({ docs: found, size: found.length, empty: found.length === 0 });
        return () => {};
      }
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
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid } })
  };
  return {
    firebase,
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); }
  };
}

function loadAll(fake) {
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
  return { repo: ctx.MatgarCollections, utils: ctx.MatgarUtils };
}

const NOW = Date.now();

function seed(saleOverrides) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
    'stores/main/products/tea': { name: 'شاي', qty: 10, sellPrice: 10, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/sales/sale-legacy': {
      invoiceNo: 1300, cashierId: 'cashier1', cashierName: 'كاشير',
      items: [{ productId: 'tea', nameSnapshot: 'شاي', qty: 2, unitPrice: 10, lineDiscount: 0 }],
      subtotal: 20, discount: 0, tax: 0, total: 20, paymentMethod: 'نقدي',
      received: 20, change: 0, date: NOW - 86400000, createdAt: NOW - 86400000,
      ...saleOverrides
    },
    'stores/main/returnRequests/return_sale-legacy': {
      cashierId: 'cashier1', saleId: 'sale-legacy', status: 'pending',
      items: [{ productId: 'tea', qty: 2 }]
    }
  };
}

for (const [label, overrides] of [
  ["status:'returned' بلا علم returned", { status: 'returned' }],
  ['returnedAt بلا علم returned', { returnedAt: NOW - 3600000 }],
  ["status:' Returned ' بمسافات وحالة أحرف", { status: ' Returned ' }]
]) {
  test('ح-5: استرجاع ثانٍ لفاتورة ' + label + ' مرفوض والمخزون ثابت', async () => {
    const fake = makeFakeFirestore(seed(overrides));
    const { repo } = loadAll(fake);
    await assert.rejects(
      repo.processReturnRequest('return_sale-legacy'),
      err => err && err.code === 'already-returned');
    assert.equal(fake.get('products', 'tea').qty, 10, 'المخزون تضاعف باسترجاع ثانٍ');
    assert.equal(fake.get('sales', 'sale-legacy').returned, undefined);
  });

  test('ح-5: createReturnRequest يرفض فاتورة ' + label + ' قبل إنشاء طلب', async () => {
    const data = seed(overrides);
    delete data['stores/main/returnRequests/return_sale-legacy'];
    const fake = makeFakeFirestore(data);
    const { repo } = loadAll(fake);
    await assert.rejects(
      repo.createReturnRequest(
        { cashierId: 'cashier1', saleId: 'sale-legacy', items: [{ productId: 'tea', qty: 2 }] },
        'return_sale-legacy'),
      err => err && err.code === 'already-returned');
    assert.equal(fake.get('returnRequests', 'return_sale-legacy'), undefined);
    assert.equal(fake.get('products', 'tea').qty, 10);
  });
}

test('ح-5 شاهد: فاتورة طبيعية غير مرتجعة تُسترجع مرة واحدة كالمعتاد', async () => {
  const fake = makeFakeFirestore(seed({ returned: false }));
  const { repo } = loadAll(fake);
  const result = await repo.processReturnRequest('return_sale-legacy');
  assert.equal(result.status, 'completed');
  assert.equal(fake.get('products', 'tea').qty, 12);
  assert.equal(fake.get('sales', 'sale-legacy').returned, true);
});

test('ح-5: زر الاسترجاع في نافذة الفاتورة يفحص normalizeReturnedFlag لا العلم وحده', () => {
  const app = read('src/app.js');
  const modal = app.slice(app.indexOf('function openSaleDetail'), app.indexOf('function openSaleDetail') + 4000);
  assert.match(modal, /normalizeReturnedFlag\(s\)/, 'نافذة الفاتورة ما زالت تفحص returned وحده');
  assert.doesNotMatch(modal, /isReturned\(s\.returned\)/, 'فحص العلم وحده باقٍ في نافذة الفاتورة');
  const rules = read('firestore.rules');
  assert.match(rules, /function returnedLegacy\(data\)/, 'القواعد بلا تعريف مرتجعة قديمة');
  assert.match(rules, /!returnedLegacy\(resource\.data\)/, 'فرع استرجاع القواعد لا يستعمل التعريف');
});
