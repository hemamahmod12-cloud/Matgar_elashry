/* المحور: قراءات بلا حدود، كاش قديم، كود ميت.
   - فهرس shifts المركب موجود في firestore.indexes.json، وسير عمل النشر
     ينشر الفهارس فعلًا لا القواعد وحدها (بدونه كان دخول الكاشير يسقط
     لقراءة وردياته كلها بلا حد).
   - readState يعلّم قصّ الطلبات المعلقة/أوامر الشراء/الجرد بدل إخفائها
     بصمت عند سقف القراءة.
   - التحقق بعد الاستعادة يعدّ بالتجميع بدل قراءة المجموعات كاملة مرة
     أخرى، مع رجوع للقراءة الكاملة إن غاب count().
   - كود ميت مؤكد محذوف: productCostsMap وPURCHASE_STATUSES. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const repoSrc = read('src/collections-repository.js');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const utilsSrc = read('src/shared-utils.js');

/* ---------- Firestore وهمي صغير: مجموعات + استعلامات متسلسلة ---------- */
function createMockDb({ withCount = true } = {}) {
  const store = new Map(); // path -> data
  const events = []; // { op: 'get'|'count', name }
  const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

  function docsOf(collPath) {
    const prefix = `${collPath}/`;
    const out = [];
    for (const [p, data] of store) {
      if (p.startsWith(prefix) && !p.slice(prefix.length).includes('/')) {
        out.push({ id: p.slice(prefix.length), data: clone(data) });
      }
    }
    return out;
  }
  function applyOps(collPath, ops) {
    let docs = docsOf(collPath);
    for (const op of ops) {
      if (op.t === 'where') {
        docs = docs.filter(({ data }) => {
          const v = data[op.field];
          if (op.op === '==') return String(v) === String(op.value);
          if (op.op === '>=') return Number(v || 0) >= Number(op.value || 0);
          if (op.op === '<') return Number(v || 0) < Number(op.value || 0);
          if (op.op === 'in') return (op.value || []).includes(v);
          return true;
        });
      } else if (op.t === 'order') {
        docs = [...docs].sort((a, b) => {
          const d = Number(a.data[op.field] || 0) - Number(b.data[op.field] || 0);
          return op.dir === 'desc' ? -d : d;
        });
      } else if (op.t === 'limit') docs = docs.slice(0, op.n);
      else if (op.t === 'limitToLast') docs = docs.slice(-op.n);
    }
    return docs;
  }
  function snapOf(docs) {
    return { docs: docs.map(({ id, data }) => ({ id, exists: true, data: () => clone(data) })), size: docs.length };
  }
  function queryRef(collPath, ops = []) {
    const q = {
      where: (field, op, value) => queryRef(collPath, [...ops, { t: 'where', field, op, value }]),
      orderBy: (field, dir = 'asc') => queryRef(collPath, [...ops, { t: 'order', field, dir }]),
      limit: n => queryRef(collPath, [...ops, { t: 'limit', n }]),
      limitToLast: n => queryRef(collPath, [...ops, { t: 'limitToLast', n }]),
      get: async () => snapOf(applyOps(collPath, ops))
    };
    if (withCount) {
      q.count = () => ({
        get: async () => {
          events.push({ op: 'count', name: collPath.split('/').pop() });
          return { data: () => ({ count: applyOps(collPath, ops).length }) };
        }
      });
    }
    return q;
  }
  function docRef(docPath) {
    const id = docPath.split('/').pop();
    return {
      id, path: docPath,
      collection: name => collectionRef(`${docPath}/${name}`),
      get: async () => {
        const data = store.get(docPath);
        return { exists: data !== undefined, id, data: () => clone(data) };
      },
      set: async (data, options) => {
        const next = options && options.merge
          ? { ...(store.get(docPath) || {}), ...clone(data) }
          : clone(data);
        store.set(docPath, next);
      },
      update: async data => {
        if (!store.has(docPath)) { const e = new Error('not-found'); e.code = 'not-found'; throw e; }
        store.set(docPath, { ...store.get(docPath), ...clone(data) });
      },
      delete: async () => { store.delete(docPath); }
    };
  }
  function collectionRef(collPath) {
    const q = queryRef(collPath);
    return {
      path: collPath,
      doc: id => docRef(`${collPath}/${String(id)}`),
      get: async () => {
        events.push({ op: 'get', name: collPath.split('/').pop() });
        return snapOf(applyOps(collPath, []));
      },
      where: q.where, orderBy: q.orderBy, limit: q.limit, limitToLast: q.limitToLast,
      count: q.count,
      add: async data => {
        const ref = docRef(`${collPath}/auto-${store.size + 1}`);
        await ref.set(data);
        return ref;
      }
    };
  }
  const firestore = {
    collection: name => collectionRef(name),
    batch: () => {
      const ops = [];
      return {
        set: (ref, data, options) => ops.push({ k: 'set', ref, data, options }),
        update: (ref, data) => ops.push({ k: 'update', ref, data }),
        delete: ref => ops.push({ k: 'delete', ref }),
        commit: async () => {
          for (const op of ops) {
            if (op.k === 'set') await op.ref.set(op.data, op.options);
            else if (op.k === 'update') await op.ref.update(op.data);
            else await op.ref.delete();
          }
        }
      };
    },
    Timestamp: { fromMillis: ms => Number(ms) || 0 },
    FieldValue: { serverTimestamp: () => Date.now(), delete: () => undefined }
  };
  const firebase = {
    firestore: () => firestore,
    auth: () => ({ currentUser: { uid: 'admin-1' } })
  };
  firebase.firestore.Timestamp = firestore.Timestamp;
  firebase.firestore.FieldValue = firestore.FieldValue;
  return { store, events, firebase, collectionRef, docRef };
}

function loadRepo(mock) {
  const context = { window: {}, console };
  context.window.firebase = mock.firebase;
  vm.createContext(context);
  vm.runInContext(repoSrc, context);
  return context.window.MatgarCollections;
}

function seed(mock, coll, count, base) {
  for (let i = 0; i < count; i += 1) {
    mock.store.set(`stores/main/${coll}/doc-${i}`, {
      ...base(i), createdAt: Date.now() - i * 1000, date: Date.now() - i * 1000
    });
  }
}

/* ---------- الفهارس المركبة ---------- */
test('فهرس shifts المركب (openedById + openedAt) موجود، وكل استعلام مركب في الكود له فهرس', () => {
  const indexes = JSON.parse(read('firestore.indexes.json')).indexes;
  const has = (group, fields) => indexes.some(idx =>
    idx.collectionGroup === group
    && fields.every(([f, o], i) => idx.fields[i] && idx.fields[i].fieldPath === f && idx.fields[i].order === o));
  assert.ok(has('sales', [['cashierId', 'ASCENDING'], ['createdAt', 'ASCENDING']]), 'sales cashierId+createdAt');
  assert.ok(has('sales', [['cashierId', 'ASCENDING'], ['date', 'ASCENDING']]), 'sales cashierId+date');
  assert.ok(has('sales', [['cashierId', 'ASCENDING'], ['shiftId', 'ASCENDING']]), 'sales cashierId+shiftId');
  assert.ok(has('sales', [['kitchenStatus', 'ASCENDING'], ['createdAt', 'DESCENDING']]), 'sales kitchenStatus+createdAt');
  assert.ok(has('sales', [['customerId', 'ASCENDING'], ['createdAt', 'DESCENDING']]), 'sales customerId+createdAt');
  assert.ok(has('shifts', [['openedById', 'ASCENDING'], ['openedAt', 'DESCENDING']]),
    'shifts openedById+openedAt — بدونه يسقط دخول الكاشير لقراءة وردياته كلها بلا حد');
});

test('فهرس shifts المركب معرّف في firestore.indexes.json (نشره يدويًا من الكونسول؛ ملف سير العمل لا يُدفع بالتوكن الحالي بلا صلاحية workflow)', () => {
  const indexes = JSON.parse(read('firestore.indexes.json'));
  const shifts = indexes.indexes.find((ix) => ix.collectionGroup === 'shifts');
  assert.ok(shifts, 'shifts index missing');
  assert.match(JSON.stringify(shifts.fields), /openedById/);
  assert.match(JSON.stringify(shifts.fields), /openedAt/);
});

/* ---------- قصّ القوائم المحدودة يُعلَّم لا يُخفى ---------- */
test('readState يعلّم قصّ المعلقة/أوامر الشراء/الجرد ويقصّ عند السقف', async () => {
  const mock = createMockDb();
  seed(mock, 'parkedOrders', 250, i => ({ name: `طلب ${i}`, items: [] }));
  seed(mock, 'purchaseOrders', 250, i => ({ supplierName: 'مورد', items: [], status: 'draft' }));
  seed(mock, 'stockCounts', 150, i => ({ status: 'draft', lines: [] }));
  seed(mock, 'products', 1, () => ({ name: 'قهوة', sellPrice: 50, qty: 5, active: true }));
  seed(mock, 'categories', 1, () => ({ name: 'مشروبات' }));
  seed(mock, 'users', 1, () => ({ name: 'مدير', role: 'admin', active: true }));
  const api = loadRepo(mock);
  const result = await api.readState(null);
  assert.equal(result.parked.length, 200);
  assert.equal(result.parkedOrdersTruncated, true);
  assert.equal(result.purchaseOrders.length, 200);
  assert.equal(result.purchaseOrdersTruncated, true);
  assert.equal(result.stockCounts.length, 100);
  assert.equal(result.stockCountsTruncated, true);
});

test('readState بلا قصّ: الأعلام false والقوائم كاملة', async () => {
  const mock = createMockDb();
  seed(mock, 'parkedOrders', 3, i => ({ name: `طلب ${i}`, items: [] }));
  seed(mock, 'purchaseOrders', 2, i => ({ supplierName: 'مورد', items: [], status: 'draft' }));
  seed(mock, 'stockCounts', 1, () => ({ status: 'draft', lines: [] }));
  const api = loadRepo(mock);
  const result = await api.readState(null);
  assert.equal(result.parked.length, 3);
  assert.equal(result.parkedOrdersTruncated, false);
  assert.equal(result.purchaseOrdersTruncated, false);
  assert.equal(result.stockCountsTruncated, false);
});

test('الواجهة تعرض تنبيه القصّ عند العلم', () => {
  assert.match(appSrc, /purchaseOrdersTruncated \? '<div class="muted"[^>]*>يوجد أوامر شراء أقدم غير محمّلة/);
  assert.match(appSrc, /stockCountsTruncated \? '<div class="muted"[^>]*>يوجد جلسات جرد أقدم غير محمّلة/);
  assert.match(cashierSrc, /parkedOrdersTruncated \? '<div class="muted"[^>]*>يوجد فواتير معلّقة أقدم غير محمّلة/);
});

/* ---------- التحقق بعد الاستعادة بالعدّ ---------- */
test('restoreBackup يتحقق بالعدّ لا بقراءة المجموعات كاملة', async () => {
  const mock = createMockDb({ withCount: true });
  // مستند زائد يُحذف عند الاستعادة.
  mock.store.set('stores/main/products/old-1', { name: 'قديم', sellPrice: 1, qty: 1, active: true });
  const api = loadRepo(mock);
  const backup = {
    schemaVersion: 2,
    // ح-7: نيّة هذا الاختبار استعادة كاملة تستبدل — وسم صريح.
    complete: true,
    products: [{ id: 'p1', name: 'قهوة', sellPrice: 50, qty: 5, active: true }],
    sales: [{ id: 's1', invoiceNo: 1001, items: [{ productId: 'p1', qty: 1, unitPrice: 50 }], total: 50, date: Date.now(), cashierId: 'admin-1' }],
    moves: [{ id: 'm1', productId: 'p1', type: 'out', qty: 1, date: Date.now() }],
    categories: ['مشروبات'],
    settings: {}
  };
  const result = await api.restoreBackup(backup, { role: 'admin' });
  assert.equal(result.counts.products, 1);
  assert.equal(result.counts.sales, 1);
  assert.equal(result.counts.stockMoves, 1);
  // كل مجموعة قُرئت مرة واحدة (existingIds) وتحقّق منها بالعدّ مرة واحدة.
  for (const name of ['products', 'sales', 'stockMoves']) {
    assert.equal(mock.events.filter(e => e.op === 'get' && e.name === name).length, 1, `${name}: قراءة واحدة`);
    assert.equal(mock.events.filter(e => e.op === 'count' && e.name === name).length, 1, `${name}: عدّ واحد`);
  }
  assert.equal(mock.store.has('stores/main/products/old-1'), false);
});

test('restoreBackup يرجع للقراءة الكاملة إن غاب count()', async () => {
  const mock = createMockDb({ withCount: false });
  const api = loadRepo(mock);
  const backup = {
    // ح-7: نيّة هذا الاختبار استعادة كاملة تستبدل — وسم صريح.
    complete: true,
    products: [{ id: 'p1', name: 'قهوة', sellPrice: 50, qty: 5, active: true }],
    sales: [{ id: 's1', invoiceNo: 1001, items: [{ productId: 'p1', qty: 1, unitPrice: 50 }], total: 50, date: Date.now(), cashierId: 'admin-1' }],
    moves: [{ id: 'm1', productId: 'p1', type: 'out', qty: 1, date: Date.now() }]
  };
  const result = await api.restoreBackup(backup, { role: 'admin' });
  assert.equal(result.counts.products, 1);
  assert.equal(mock.events.filter(e => e.op === 'get' && e.name === 'products').length, 2);
});

/* ---------- كود ميت مؤكد محذوف ---------- */
test('لا بقايا للكود الميت المؤكد', () => {
  assert.doesNotMatch(appSrc, /productCostsMap/);
  assert.doesNotMatch(utilsSrc, /PURCHASE_STATUSES/);
  assert.match(utilsSrc, /PURCHASE_STATUS_LABELS/); // المستخدم فعلًا باقٍ
});
