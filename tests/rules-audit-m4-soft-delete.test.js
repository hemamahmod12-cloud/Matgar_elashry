/* م-4: حذف ناعم لمعلّقة حُذفت فعليًا من جهاز آخر كان يكسر الحفظ
   كله — الدمج {deleted:true} على مستند غائب يتحول إنشاءً ترفضه
   القواعد لافتقاده createdById/items فيفشل الـ batch كله.
   سلوكي: writeState الحقيقي بمحاكاة Firestore في الذاكرة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const CASHIER = 'cashier-uid-001';

function makeRepo() {
  const docs = new Map();
  const writes = [];
  const snap = (p) => ({
    exists: docs.has(p), id: p.split('/').pop(),
    data: () => ({ ...docs.get(p) })
  });
  const applySet = (p, data, opts) => {
    writes.push({ path: p, data: { ...data } });
    docs.set(p, opts && opts.merge ? { ...(docs.get(p) || {}), ...data } : { ...data });
  };
  const ref = (p) => ({
    id: p.split('/').pop(), path: p,
    get: async () => snap(p),
    set: async (data, opts) => applySet(p, data, opts),
    update: async (data) => applySet(p, data, { merge: true }),
    collection: (name) => collection(`${p}/${name}`)
  });
  const collection = (p) => ({ doc: (id) => ref(`${p}/${id}`) });
  const db = {
    collection: (name) => collection(name),
    batch: () => {
      const ops = [];
      return {
        set: (r, data, opts) => ops.push(() => applySet(r.path, data, opts)),
        delete: (r) => ops.push(() => docs.delete(r.path)),
        commit: async () => ops.forEach(op => op())
      };
    },
    runTransaction: async (fn) => fn({
      get: async (r) => snap(r.path),
      set: (r, data, opts) => applySet(r.path, data, opts),
      update: (r, data) => applySet(r.path, data, { merge: true })
    })
  };
  const window = {
    firebase: {
      firestore: Object.assign(() => db, {
        FieldValue: { serverTimestamp: () => 1700000000000, delete: () => '__delete__' },
        Timestamp: { fromMillis: (ms) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000) }) }
      }),
      auth: () => ({ currentUser: { uid: CASHIER } })
    }
  };
  const context = { window, console, URLSearchParams, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/collections-repository.js'), 'utf8'), context);
  return { repo: window.MatgarCollections, docs, writes };
}

const parked = (id) => ({ id, createdById: CASHIER, items: [{ productId: 'p1', qty: 1 }], deleted: false });

test('م-4: معلّقة حُذفت من جهاز آخر — الحفظ ينجح ولا يُبعث مستندها', async () => {
  const { repo, docs, writes } = makeRepo();
  await repo.writeState('parked', [parked('park-1'), parked('park-2')]);
  assert.ok(docs.has('stores/main/parkedOrders/park-2'));
  docs.delete('stores/main/parkedOrders/park-2'); // حذف فعلي من جهاز آخر
  writes.length = 0;
  const ok = await repo.writeState('parked', [parked('park-1')]);
  assert.equal(ok, true);
  assert.equal(docs.has('stores/main/parkedOrders/park-2'), false,
    'لا إنشاء {deleted:true} على مستند غائب');
  assert.equal(writes.some(w => w.path.endsWith('parkedOrders/park-2')), false);
});

test('م-4: معلّقة موجودة تُحذف ناعمًا كالمعتاد', async () => {
  const { repo, docs } = makeRepo();
  await repo.writeState('parked', [parked('park-1'), parked('park-2')]);
  await repo.writeState('parked', [parked('park-1')]);
  assert.equal(docs.get('stores/main/parkedOrders/park-2').deleted, true);
});

test('م-4: نفس الحماية لبقية مجموعات الحذف الناعم (منتجات)', async () => {
  const { repo, docs, writes } = makeRepo();
  const product = (id) => ({ id, name: 'صنف', qty: 5, sellPrice: 10, deleted: false });
  await repo.writeState('products', [product('p1'), product('p2')]);
  docs.delete('stores/main/products/p2');
  writes.length = 0;
  await repo.writeState('products', [product('p1')]);
  assert.equal(docs.has('stores/main/products/p2'), false);
  assert.equal(writes.some(w => w.path.endsWith('products/p2')), false);
});
