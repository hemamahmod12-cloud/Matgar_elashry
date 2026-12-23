/* ت-10 سلوكيًا: كتابة storeData الكاملة بشرط نسخة (updatedAt) —
   كتابة مبنية على قراءة قديمة لا تدهس أحدث منها من جهاز آخر.
   يشمل legacy: updatedAt نصي رقمي، وغائب، ومستند غير موجود. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

function loadRepo(docs) {
  const context = { window: {}, console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('src/store-repository.js', 'utf8'), context);
  const ref = key => ({
    async get() {
      const data = docs.get(key);
      return { exists: data !== undefined, data: () => data };
    },
    async set(data) { docs.set(key, data); },
    onSnapshot() { return () => {}; }
  });
  const db = {
    collection: () => ({ doc: ref }),
    async runTransaction(fn) {
      return fn({ get: r => r.get(), set: (r, data) => r.set(data) });
    }
  };
  return context.window.MatgarStore.createStoreRepository(db);
}

test('ت-10: كتابة بشرط نسخة قديمة تُرفض ولا تدهس الأحدث', async () => {
  const docs = new Map([['products', { value: 'newer', updatedAt: 2000 }]]);
  const repo = loadRepo(docs);
  const result = await repo.set('products', 'stale', { expectedUpdatedAt: 1000 });
  assert.equal(result, false);
  assert.equal(docs.get('products').value, 'newer');
});

test('ت-10: كتابة بشرط النسخة الحالية تنجح وتعيد updatedAt الجديد', async () => {
  const docs = new Map([['products', { value: 'v1', updatedAt: 2000 }]]);
  const repo = loadRepo(docs);
  const result = await repo.set('products', 'v2', { expectedUpdatedAt: 2000 });
  assert.equal(typeof result, 'number');
  assert.ok(result >= 2000);
  assert.equal(docs.get('products').value, 'v2');
  assert.equal(docs.get('products').updatedAt, result);
});

test('ت-10: legacy — updatedAt نصي رقمي يُقارن رقميًا', async () => {
  const docs = new Map([['settings', { value: 'newer', updatedAt: '3000' }]]);
  const repo = loadRepo(docs);
  assert.equal(await repo.set('settings', 'stale', { expectedUpdatedAt: 2000 }), false);
  assert.equal(docs.get('settings').value, 'newer');
});

test('ت-10: مستند غائب — شرط الغياب (null) ينجح، وإن ظهر مستند يُرفض', async () => {
  const docs = new Map();
  const repo = loadRepo(docs);
  const created = await repo.set('users', 'v1', { expectedUpdatedAt: null });
  assert.equal(typeof created, 'number');
  assert.equal(await repo.set('users', 'stale', { expectedUpdatedAt: null }), false);
  assert.equal(docs.get('users').value, 'v1');
});

test('ت-10: بلا شرط نسخة تبقى الكتابة كما كانت (توافق خلفي)، وgetMeta يعرض النسخة', async () => {
  const docs = new Map([['products', { value: 'v1' }]]); // legacy بلا updatedAt
  const repo = loadRepo(docs);
  const meta = await repo.getMeta('products');
  assert.equal(meta.value, 'v1');
  assert.equal(meta.updatedAt, 0);
  const result = await repo.set('products', 'v2');
  assert.equal(typeof result, 'number');
  assert.equal(await repo.get('products'), 'v2');
  assert.equal((await repo.getMeta('missing')).exists, false);
});

test('ت-10: مسارات app.js تمرر شرط النسخة (قراءة/حفظ/مزامنة dirty بوقتها)', () => {
  const app = fs.readFileSync('src/app.js', 'utf8');
  assert.match(app, /expectedUpdatedAt/);
  assert.match(app, /getMeta/);
});

test('ت-10: مستند legacy بلا updatedAt قابل للكتابة بشرط نسخته 0 لا مقفل', async () => {
  const docs = new Map([['products', { value: 'legacy' }]]);
  const repo = loadRepo(docs);
  const meta = await repo.getMeta('products');
  assert.equal(meta.updatedAt, 0, 'موجود بلا نسخة = 0، والغائب وحده null');
  const result = await repo.set('products', 'v2', { expectedUpdatedAt: meta.updatedAt });
  assert.equal(typeof result, 'number');
  assert.equal(docs.get('products').value, 'v2');
});
