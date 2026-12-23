/* ت-8: سجلات طابور فاسدة النوع (حالة مجهولة، attempts/nextAttemptAt
   نصيان فاسدان) كانت تُحسب «منتظرة» ولا تدخل pending() أبدًا —
   عالقة بصمت. التطبيع عند القراءة: المجهولة تظهر فاشلة، والنصي
   الرقمي يُقرأ بقيمته، والفاسد يُصفَّر فتُزامَن أو تُراجَع يدويًا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const QUEUE_SOURCE = fs.readFileSync(path.join(root, 'src/offline-queue.js'), 'utf8');

function createFastIndexedDB() {
  const records = new Map();
  const later = fn => queueMicrotask(fn);
  const transaction = () => {
    const tx = { oncomplete: null, onerror: null, error: null };
    const store = {
      get(key) {
        const request = { result: records.get(key), onsuccess: null, onerror: null, error: null };
        later(() => request.onsuccess?.());
        return request;
      },
      getAll() {
        const request = { result: [...records.values()], onsuccess: null, onerror: null, error: null };
        later(() => { request.onsuccess?.(); tx.oncomplete?.(); });
        return request;
      },
      put(value) {
        records.set(value.clientOperationId, value);
        later(() => tx.oncomplete?.());
        return { result: undefined, onsuccess: null, onerror: null, error: null };
      },
      delete(key) {
        records.delete(key);
        later(() => tx.oncomplete?.());
        return { result: undefined, onsuccess: null, onerror: null, error: null };
      },
      createIndex() {}
    };
    tx.objectStore = () => store;
    return tx;
  };
  return {
    open() {
      const request = {
        result: { objectStoreNames: { contains: () => true }, transaction },
        onsuccess: null, onerror: null, onupgradeneeded: null, error: null
      };
      later(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
      return request;
    },
    records
  };
}

function queueContext() {
  const indexedDB = createFastIndexedDB();
  const context = { window: { indexedDB }, navigator: { onLine: true } };
  vm.createContext(context);
  vm.runInContext(QUEUE_SOURCE, context);
  return { queue: context.window.MatgarOfflineQueue, records: indexedDB.records };
}

const rec = (id, extra) => ({
  clientOperationId: id, type: 'SALE', createdAt: 1000,
  payload: { items: [{ productId: 'p1', qty: 1 }], total: 10 }, ...extra
});

test('ت-8: حالة مجهولة تظهر فاشلة ولا تُحسب منتظرة ولا عالقة', async () => {
  const { queue, records } = queueContext();
  records.set('u1', rec('u1', { status: 'weird', attempts: 0, nextAttemptAt: 0 }));
  records.set('u2', rec('u2', { status: 123, attempts: 0, nextAttemptAt: 0 }));
  records.set('u3', rec('u3', { status: {}, attempts: 0, nextAttemptAt: 0 }));
  records.set('ok', rec('ok', { status: 'pending', attempts: 0, nextAttemptAt: 0 }));

  const list = await queue.list();
  const byId = Object.fromEntries(list.map(item => [item.clientOperationId, item]));
  assert.equal(byId.u1.status, 'failed');
  assert.equal(byId.u2.status, 'failed');
  assert.equal(byId.u3.status, 'failed');
  assert.ok(byId.u1.lastError, 'سبب الفشل ظاهر للمراجعة لا صامت');
  assert.equal(queue.isWaitingStatus('weird'), false);
  assert.equal(queue.isWaitingStatus(123), false);
  assert.equal(await queue.count(), 1, 'المنتظر هو السليم فقط');
  assert.deepEqual((await queue.pending()).map(item => item.clientOperationId), ['ok']);
});

test('ت-8: attempts/nextAttemptAt نصيان يُطبَّعان فلا تعلق الفاتورة', async () => {
  const { queue, records } = queueContext();
  const past = Date.now() - 60000;
  records.set('t1', rec('t1', { status: 'pending', attempts: '2', nextAttemptAt: String(past) }));
  records.set('t2', rec('t2', { status: 'pending', attempts: 'abc', nextAttemptAt: 'غدًا' }));
  records.set('t3', rec('t3', { status: 'pending', attempts: null, nextAttemptAt: NaN }));
  records.set('t4', rec('t4', { status: 'pending', attempts: -3, nextAttemptAt: -5 }));
  records.set('t5', rec('t5', { status: ' Pending ', attempts: '2.9', nextAttemptAt: '0' }));
  records.set('future', rec('future', { status: 'pending', attempts: 1, nextAttemptAt: String(Date.now() + 60000) }));

  const byId = Object.fromEntries((await queue.list()).map(item => [item.clientOperationId, item]));
  assert.equal(byId.t1.attempts, 2);
  assert.equal(byId.t1.nextAttemptAt, past);
  assert.equal(byId.t2.attempts, 0, 'attempts فاسد يُصفَّر لا يعلق');
  assert.equal(byId.t2.nextAttemptAt, 0, 'nextAttemptAt فاسد يُصفَّر فيستحق الآن');
  assert.equal(byId.t3.attempts, 0);
  assert.equal(byId.t3.nextAttemptAt, 0);
  assert.equal(byId.t4.attempts, 0);
  assert.equal(byId.t4.nextAttemptAt, 0);
  assert.equal(byId.t5.status, 'pending', 'حالة نصية بمسافات/حروف كبيرة تُطبَّع');
  assert.equal(byId.t5.attempts, 2);

  const pendingIds = (await queue.pending()).map(item => item.clientOperationId).sort();
  assert.deepEqual(pendingIds, ['t1', 't2', 't3', 't4', 't5'],
    'كل المستحقة تدخل المزامنة، والمستقبلية وحدها تنتظر وقتها');
});

test('ت-8: بلا حالة يبقى منتظرًا، والتحديث يثبّت التطبيع', async () => {
  const { queue, records } = queueContext();
  records.set('legacy', rec('legacy', { attempts: '1', nextAttemptAt: '0' })); // بلا status
  records.set('bad', rec('bad', { status: '???', attempts: 'x', nextAttemptAt: 'y' }));

  assert.equal(queue.isWaitingStatus(undefined), true);
  assert.equal(queue.isWaitingStatus(''), true);
  assert.deepEqual((await queue.pending()).map(item => item.clientOperationId), ['legacy']);

  // إعادة المحاولة اليدوية على الفاشلة المطبَّعة تعمل وتُحفظ نظيفة.
  await queue.update('bad', { status: 'pending', attempts: 0, lastError: null, nextAttemptAt: 0 });
  const stored = records.get('bad');
  assert.equal(stored.status, 'pending');
  assert.equal(stored.attempts, 0);
  assert.deepEqual((await queue.pending()).map(item => item.clientOperationId).sort(), ['bad', 'legacy']);
});

test('ت-8: حجز المخزون المحلي للمنتظر فقط لا للمجهول/الفاشل', () => {
  const context = { window: {}, console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8'), context);
  const reserved = context.window.MatgarUtils.queuedReservedQuantities;
  const line = qty => [{ productId: 'p1', qty }];
  const totals = reserved([
    { status: 'pending', payload: { items: line(2) } },
    { payload: { items: line(1) } }, // بلا حالة = منتظر قديم
    { status: 'weird', payload: { items: line(10) } },
    { status: 'failed', payload: { items: line(10) } },
    { status: 123, payload: { items: line(10) } }
  ]);
  assert.equal(totals.get('p1'), 3);
});
