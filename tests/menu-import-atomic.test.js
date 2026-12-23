/* استيراد المنيو ذري (2026-12-23، مراجعة الصفحات):
   المشكلة المجمّدة: الاستيراد السحابي كان يحفظ الفئات أولًا ثم
   الأصناف ثم التكاليف، ففشل الأصناف يترك فئات يتيمة بلا أصناف
   ورسائل الخطأ نفسها تعترف بذلك. الإصلاح: bulkSaveMany يكتب
   الفئات + الأصناف + التكاليف في استدعاء commitSets واحد — وحتى
   400 عملية تُنفذ ذريًا في batch واحد؛ فوقها تُقطّع على دفعات
   وإعادة نفس الاستيراد تُكملها (كتابة merge بنفس المعرّفات).
   اختبارات محلية فقط (Firestore وهمي) — لا تحقق حي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const repoSrc = read('src/collections-repository.js');

function makeFakeFirestore(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.parse(JSON.stringify(value))]));
  let failBatchIf = null;
  let commits = 0;
  const clone = value => {
    if (value === undefined || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    return Object.fromEntries(Object.entries(value)
      .filter(([, item]) => typeof item !== 'function')
      .map(([key, item]) => [key, clone(item)]));
  };
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    docs.set(ref.path, { ...clone(previous), ...clone(data) });
  }
  function refFor(pathName) {
    const id = pathName.split('/').at(-1);
    const ref = {
      id, path: pathName,
      async get() { return { exists: docs.has(pathName), id, ref, data: () => clone(docs.get(pathName)) }; },
      async set(data, options) { applySet(ref, data, options); },
      async update(data) { applySet(ref, data, { merge: true }); },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName) {
    return {
      where() { return this; },
      orderBy() { return this; },
      limit() { return this; },
      async get() { return { docs: [], size: 0, empty: true }; },
      onSnapshot() { return () => {}; },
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
          commits++;
          if (failBatchIf && failBatchIf(ops)) throw new Error('batch-write-failed');
          for (const op of ops) {
            if (op.kind === 'set') applySet(op.ref, op.data, op.options);
            else if (op.kind === 'update') applySet(op.ref, op.data, { merge: true });
            else docs.delete(op.ref.path);
          }
        }
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const tx = {
        async get(ref) { return { exists: docs.has(ref.path), id: ref.id, ref, data: () => clone(docs.get(ref.path)) }; },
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
      FieldValue: { serverTimestamp: () => ({ __serverTimestamp: true }), delete: () => ({ __delete: true }) },
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid: 'admin1' } })
  };
  return {
    docs, firebase,
    get commitCount() { return commits; },
    setFailBatchIf(fn) { failBatchIf = fn; },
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
    console, setTimeout, clearTimeout,
    crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams,
    firebase: fake.firebase
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(repoSrc, context);
  return context.MatgarCollections;
}

test('استيراد ذري: فئات + أصناف + تكاليف في commit واحد', async () => {
  const fake = makeFakeFirestore();
  const repo = loadRepository(fake);
  const ok = await repo.bulkSaveMany([
    { name: 'categories', items: ['مشروبات ساخنة', 'حلويات'] },
    { name: 'products', items: [
      { id: 'p1', name: 'شاي', category: 'مشروبات ساخنة', sellPrice: 15, qty: 60 },
      { id: 'p2', name: 'تشيز كيك', category: 'حلويات', sellPrice: 70, qty: 20 }
    ] },
    { name: 'productCosts', items: [{ id: 'p1', buyPrice: 3 }, { id: 'p2', buyPrice: 30 }] }
  ]);
  assert.equal(ok, true);
  assert.equal(fake.commitCount, 1, 'دفعة واحدة لا ثلاث دفعات متتالية');
  assert.equal(fake.all('categories').length, 2);
  assert.equal(fake.get('products', 'p1').name, 'شاي');
  assert.equal(fake.get('productCosts', 'p2').buyPrice, 30);
});

test('استيراد ذري: فشل الدفعة لا يكتب شيئًا في أي مجموعة', async () => {
  const fake = makeFakeFirestore();
  fake.setFailBatchIf(() => true);
  const repo = loadRepository(fake);
  await assert.rejects(() => repo.bulkSaveMany([
    { name: 'categories', items: ['فئة جديدة يتيمة'] },
    { name: 'products', items: [{ id: 'px', name: 'صنف', sellPrice: 10, qty: 1 }] }
  ]), /batch-write-failed/);
  assert.equal(fake.all('categories').length, 0, 'لا فئات يتيمة بعد الفشل');
  assert.equal(fake.all('products').length, 0, 'لا أصناف بعد الفشل');
  assert.equal(fake.commitCount, 1, 'محاولة واحدة فاشلة لا ثلاث محاولات');
});

test('استيراد ذري: بيانات قديمة — صنف بلا deleted ونص بدل رقم يُطبَّع', async () => {
  const fake = makeFakeFirestore();
  const repo = loadRepository(fake);
  await repo.bulkSaveMany([
    { name: 'products', items: [{ id: 'legacy1', name: 'قهوة قديمة', sellPrice: '25', qty: '50' }] }
  ]);
  const saved = fake.get('products', 'legacy1');
  assert.equal(saved.deleted, false, 'حقل deleted يُكمل بدل الغياب');
  assert.equal(saved.qty, 50, 'كمية نصية تُطبع رقمًا');
  assert.equal(saved.sellPrice, 25, 'سعر نصي يُطبع رقمًا');
  assert.equal(saved.buyPrice, undefined, 'التكلفة لا تُكتب على مستند المنتج أبدًا');
});

test('استيراد ذري: فوق 400 عملية تُقطّع على دفعتين ويُكتب الكل', async () => {
  const fake = makeFakeFirestore();
  const repo = loadRepository(fake);
  const items = Array.from({ length: 450 }, (_, i) => ({ id: `bulk-${i}`, name: `صنف ${i}`, sellPrice: 10, qty: 1 }));
  await repo.bulkSaveMany([{ name: 'products', items }]);
  assert.equal(fake.commitCount, 2, 'تقطيع كل 400 عملية');
  assert.equal(fake.all('products').length, 450, 'الكل يُكتب رغم التقطيع');
});

test('استيراد المنيو: مسار واحد bulkSaveMany بدل حفظ الفئات أولًا', () => {
  assert.match(appSrc, /await MatgarCollections\.bulkSaveMany\(\[/);
  assert.match(appSrc, /\{ name: 'categories', items: newCategories \}/);
  assert.match(appSrc, /\{ name: 'products', items: summary\.writes \}/);
  assert.match(appSrc, /\{ name: 'productCosts', items: importedCosts \}/);
  assert.doesNotMatch(appSrc, /await MatgarCollections\.bulkSave\('categories', newCategories\);/);
  assert.doesNotMatch(appSrc, /قد تكون الفئات الجديدة أُضيفت/);
  // حد الذرية معلن في الكود: حتى 400 عملية دفعة واحدة.
  assert.match(appSrc, /const importAtomic = importOpCount <= 400;/);
});
