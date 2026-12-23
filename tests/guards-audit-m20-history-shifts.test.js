/* م-20: وعد الجلب مفتاح بالفترة، والورديات الناقصة تُجلب فعلًا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

function loadUtils() {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  return ctx.window.MatgarUtils;
}

test('م-20: طلب أقدم أثناء جلب أضيق لا يرجع وعد الأضيق', async () => {
  const U = loadUtils();
  const loader = U.createKeyedHistoryLoader();
  const runs = [];
  let release;
  const narrow = loader.run(1000, async () => {
    runs.push('narrow');
    await new Promise(r => { release = r; });
    return 'narrow-done';
  });
  const wide = loader.run(0, async () => { runs.push('wide'); return 'wide-done'; });
  const sameOrNarrower = loader.run(2000, async () => { runs.push('extra'); return 'extra'; });
  release();
  assert.equal(await narrow, 'narrow-done');
  assert.equal(await wide, 'wide-done');
  assert.equal(await sameOrNarrower, 'wide-done'); // داخل فترة الجلب الأوسع الجاري
  assert.deepEqual(runs, ['narrow', 'wide']);
  // بعد الانتهاء طلب جديد يعمل من جديد.
  assert.equal(await loader.run(0, async () => 'again'), 'again');
});

function loadRepo(shifts) {
  const makeQuery = filters => ({
    where(field, op, value) { return makeQuery([...filters, [field, op, value]]); },
    orderBy() { return this; },
    async get() {
      const docs = shifts.filter(doc => filters.every(([f, op, v]) =>
        op === '>=' ? doc[f] >= v : op === '<' ? doc[f] < v : doc[f] === v));
      return { docs: docs.map(d => ({ id: d.id, data: () => ({ ...d }) })) };
    }
  });
  const ctx = { window: {
    location: { search: '' },
    firebase: { firestore: () => ({
      collection: () => ({ doc: () => ({ collection: () => makeQuery([]) }) })
    }) }
  }, console, URLSearchParams, setTimeout, clearTimeout };
  ctx.window.window = ctx.window;
  vm.createContext(ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.window.MatgarCollections;
}

test('م-20: fetchShiftsBetween يجلب فترة الورديات ويستبعد المحذوف وورديات الغير للكاشير', async () => {
  const repo = loadRepo([
    { id: 'a', openedAt: 500, openedById: 'u1', status: 'closed' },
    { id: 'b', openedAt: 1500, openedById: 'u1', status: 'closed' },
    { id: 'c', openedAt: 700, openedById: 'u2', status: 'closed' },
    { id: 'd', openedAt: 800, openedById: 'u1', status: 'closed', deleted: true },
    { id: 'e', openedAt: 900, openedById: 'u1', status: 'closed', deleted: 'true' }
  ]);
  assert.equal(typeof repo.fetchShiftsBetween, 'function');
  const admin = await repo.fetchShiftsBetween({ id: 'admin', role: 'admin' }, 0, 1000);
  assert.deepEqual([...admin.map(s => s.id)].sort(), ['a', 'c']);
  const cashier = await repo.fetchShiftsBetween({ id: 'u1', role: 'cashier' }, 0, 2000);
  assert.deepEqual([...cashier.map(s => s.id)].sort(), ['a', 'b']);
});

test('م-20: التطبيق يجلب الورديات ضمن اكتمال الفترة', () => {
  const app = read('src/app.js');
  assert.match(app, /fetchShiftsBetween\(currentUser, fromMs/);
  assert.match(app, /createKeyedHistoryLoader\(\)/);
  assert.match(app, /shiftsHistoryCompleteFromMs/);
});
