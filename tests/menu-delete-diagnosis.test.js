/* تشخيص حذف صنف المنيو: محاكاة حذف صنف قديم ناقص الحقول ثم إعادة
   تحميل، بمرآة دقيقة لفرع الحذف في firestore.rules — الحذف الناعم
   (تغيير deleted/deletedAt فقط) يمر حتى لمستند قديم ناقص حقول
   validProduct، والحذف النهائي يُتحقق منه بإعادة القراءة.
   لا محاكي قواعد متاح: القواعد تُحاكى بمرايا شروطها على حمولات
   العميل الحقيقية، والمستودع يعمل على Firestore وهمي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const utilsContext = { window: {} };
vm.createContext(utilsContext);
vm.runInContext(read('src/shared-utils.js'), utilsContext);
const { MatgarUtils } = utilsContext.window;

/* ---------- مرآة فرع تحديث المنتجات في firestore.rules (للمدير) ---------- */
const money = v => typeof v === 'number' && v >= 0 && v <= 100000000;
function validProductUpdate(data) {
  return ['name', 'qty', 'sellPrice'].every(k => k in data)
    && typeof data.name === 'string' && data.name.length > 0 && data.name.length <= 200
    && typeof data.qty === 'number' && data.qty >= 0 && data.qty <= 1000000
    && money(data.sellPrice)
    && (!('deleted' in data) || typeof data.deleted === 'boolean')
    && (!('active' in data) || typeof data.active === 'boolean')
    && (!('category' in data) || typeof data.category === 'string')
    && (!('barcode' in data) || typeof data.barcode === 'string')
    && (!('sizes' in data) || Array.isArray(data.sizes))
    && (!('modifiers' in data) || Array.isArray(data.modifiers))
    && (!('recipe' in data) || (Array.isArray(data.recipe) && data.recipe.length <= 50));
}

/* ---------- Firestore وهمي بقواعد منتجات مفعّلة في الـbatch ---------- */
function makeFakeFirestore(seed = {}, { denyProductCostsDelete = false } = {}) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = value => (value === undefined || value === null || typeof value !== 'object'
    ? value : JSON.parse(JSON.stringify(value)));
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    docs.set(ref.path, { ...clone(previous), ...clone(data) });
  }
  // مرآة products allow update: تغيير deleted/deletedAt وحده يمر حتى
  // لمستند قديم ناقص حقول validProduct؛ غيره يحتاج validProductUpdate.
  function productsUpdateAllowed(ref, data, options) {
    const old = docs.get(ref.path) || {};
    const merged = options?.merge ? { ...clone(old), ...clone(data) } : clone(data);
    const diff = Object.keys(merged).filter(k => JSON.stringify(merged[k]) !== JSON.stringify(old[k]));
    if (diff.length === 0) return true;
    if (diff.every(k => ['deleted', 'deletedAt'].includes(k)) && typeof merged.deleted === 'boolean') return true;
    return validProductUpdate(merged);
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
    const query = {
      where() { return query; },
      orderBy() { return query; },
      limit() { return query; },
      async get() {
        const prefix = `${pathName}/`;
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: refFor(key).id, ref: refFor(key), exists: true, data: () => clone(data) }));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return { ...query, doc(id) { return refFor(`${pathName}/${id || `auto-${docs.size + 1}`}`); } };
  }
  const db = {
    collection(name) { return collectionFor(name); },
    batch() {
      const ops = [];
      return {
        set(ref, data, options) { ops.push({ kind: 'set', ref, data, options }); },
        update(ref, data) { ops.push({ kind: 'set', ref, data, options: { merge: true } }); },
        delete(ref) { ops.push({ kind: 'delete', ref }); },
        async commit() {
          // ذري: أي عملية مرفوضة بالقواعد تُسقط الدفعة كلها قبل التطبيق.
          for (const op of ops) {
            if (op.kind === 'set' && op.ref.path.startsWith('stores/main/products/')) {
              if (!productsUpdateAllowed(op.ref, op.data, op.options)) {
                throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
              }
            }
            if (op.kind === 'delete' && denyProductCostsDelete && op.ref.path.startsWith('stores/main/productCosts/')) {
              throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
            }
          }
          ops.forEach(op => {
            if (op.kind === 'set') applySet(op.ref, op.data, op.options);
            else docs.delete(op.ref.path);
          });
        }
      };
    },
    async runTransaction() { throw new Error('not-used-here'); }
  };
  const firebase = {
    firestore: Object.assign(() => db, {
      FieldValue: { serverTimestamp: () => ({ __serverTimestamp: true }), delete: () => ({ __delete: true }) },
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid: 'admin1' } })
  };
  return {
    docs, firebase,
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); }
  };
}

function loadRepository(fake) {
  const context = {
    console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/collections-repository.js'), context);
  return context.MatgarCollections;
}

// صنف قديم ناقص الحقول: بلا qty ولا category ولا type ولا deleted.
const legacyJuice = { id: 'p-old', name: 'عصير برتقال طازج', sellPrice: 40 };
const freshJuice = { id: 'p-fresh', name: 'عصير برتقال فريش', sellPrice: 70, qty: 30, category: 'مشروبات باردة', deleted: false };
function seedDocs() {
  return {
    'stores/main/products/p-old': { ...legacyJuice },
    'stores/main/products/p-fresh': { ...freshJuice },
    'stores/main/productCosts/p-old': { buyPrice: 15 },
    'stores/main/productCosts/p-fresh': { buyPrice: 50 }
  };
}
async function seededRepo(fake) {
  const repo = loadRepository(fake);
  // أول حفظ يثبّت لقطة lastWritten كما يفعل التحميل الحي.
  await repo.writeState('products', [legacyJuice, freshJuice]);
  return repo;
}

test('حذف صنف قديم ناقص الحقول ينجح: فرع deleted وحده يمر بالقواعد', async () => {
  const fake = makeFakeFirestore(seedDocs());
  const repo = await seededRepo(fake);
  await repo.writeState('products', [
    { ...legacyJuice, deleted: true, deletedAt: 123 },
    freshJuice
  ]);
  const stored = await repo.getProduct('p-old');
  assert.equal(stored.deleted, true);
});

test('بعد الحذف وإعادة التحميل: الصنف في سلة المحذوفات لا في المنيو', async () => {
  const fake = makeFakeFirestore(seedDocs());
  const repo = await seededRepo(fake);
  await repo.writeState('products', [
    { ...legacyJuice, deleted: true, deletedAt: 123 },
    freshJuice
  ]);
  // إعادة تحميل = قراءة جديدة من الخادم الوهمي، بلا حالة محلية.
  const reloaded = await repo.readCollection('products');
  const menu = reloaded.filter(p => p.deleted !== true).map(p => p.name);
  const trash = reloaded.filter(p => p.deleted === true).map(p => p.name);
  assert.deepEqual(menu, ['عصير برتقال فريش']);
  assert.deepEqual(trash, ['عصير برتقال طازج']);
});

test('الحذف النهائي يحذف المستند وتكلفته، وإعادة القراءة تؤكد الغياب', async () => {
  const fake = makeFakeFirestore(seedDocs());
  const repo = await seededRepo(fake);
  await repo.deleteProduct('p-old');
  assert.equal(await repo.getProduct('p-old'), null);
  assert.equal(fake.get('productCosts', 'p-old'), undefined);
  assert.equal(fake.get('products', 'p-fresh').name, 'عصير برتقال فريش');
});

test('رفض حذف التكلفة في الدفعة يُسقط الحذف النهائي كله والصنف يبقى', async () => {
  const fake = makeFakeFirestore(seedDocs(), { denyProductCostsDelete: true });
  const repo = await seededRepo(fake);
  await assert.rejects(repo.deleteProduct('p-old'), err => err.code === 'permission-denied');
  assert.equal(fake.get('products', 'p-old').name, 'عصير برتقال طازج');
  assert.equal(fake.get('productCosts', 'p-old').buyPrice, 15);
});

test('سبب فشل الحذف صريح بالعربية بدل رسالة عامة', () => {
  const reason = MatgarUtils.describeFirestoreError({ code: 'permission-denied' });
  assert.match(reason, /قواعد|مدير/);
  assert.match(MatgarUtils.describeFirestoreError({ code: 'unavailable' }), /الاتصال|الخادم/);
  assert.match(MatgarUtils.describeFirestoreError({ code: 'not-found' }), /غير موجود|جهاز آخر/);
  assert.match(MatgarUtils.describeFirestoreError(new Error('purge-not-verified')), /ما زال موجودًا/);
  assert.match(MatgarUtils.describeFirestoreError(new Error('delete-not-verified')), /غير محذوف/);
  assert.match(MatgarUtils.describeFirestoreError(null), /غير معروف/);
  assert.match(MatgarUtils.describeFirestoreError({ code: 'weird-code' }), /weird-code/);
});
