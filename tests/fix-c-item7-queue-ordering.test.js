/* إصلاح C — بند 7: ساعات الأجهزة تحكم الترتيب، بلا request.time.
   بعد الإصلاح: ترتيب طابور البيع برقم تسلسل محلي متزايد (seq)
   يُسند عند الإدراج — لا بساعة الجهاز؛ سجلات قديمة بلا seq
   تُرتَّب بتاريخ إنشائها ثم معرّف العملية. تاريخ البيع المعروض
   يبقى وقت جهاز الكاشير (يُقصّ بساعة الخادم عند المزامنة)،
   والفاتورة تحمل createdAt من الخادم للتدقيق — والحدود
   المتبقية موثّقة في docs/OFFLINE-SYNC.md.
   سجلات قديمة: بلا seq، وcreatedAt نصي/غائب، وseq فاسد. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const QUEUE_SOURCE = fs.readFileSync(path.join(root, 'src/offline-queue.js'), 'utf8');
const docs = fs.readFileSync(path.join(root, 'docs/OFFLINE-SYNC.md'), 'utf8');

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

test('بند 7: الإدراج يسند seq متزايدًا، والترتيب به لا بساعة الجهاز', async () => {
  const { queue, records } = queueContext();
  const a = await queue.enqueue({ clientOperationId: 'a', total: 10 });
  const b = await queue.enqueue({ clientOperationId: 'b', total: 20 });
  const c = await queue.enqueue({ clientOperationId: 'c', total: 30 });
  assert.ok(a.seq > 0 && b.seq > a.seq && c.seq > b.seq, 'seq متزايد صارم');
  // ساعة جهاز معكوسة بعد الإدراج: createdAt تُقلب عمدًا
  records.get('a').createdAt = Date.now() + 100000;
  records.get('b').createdAt = Date.now() - 100000;
  records.get('c').createdAt = Date.now();
  const pending = await queue.pending();
  assert.deepEqual(pending.map(item => item.clientOperationId), ['a', 'b', 'c'],
    'الترتيب بتسلسل الإدراج لا بساعة الجهاز المقلوبة');
});

test('بند 7: إدراج مكرر لا يغيّر seq ولا يعيد ترتيبًا', async () => {
  const { queue } = queueContext();
  const first = await queue.enqueue({ clientOperationId: 'x', total: 10 });
  const dup = await queue.enqueue({ clientOperationId: 'x', total: 99 });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.seq, first.seq, 'المكرر يعيد السجل نفسه');
  assert.equal((await queue.pending()).length, 1);
});

test('بند 7: سجلات قديمة بلا seq تُرتَّب بتاريخ إنشائها، وseq فاسد يُصفَّر', async () => {
  const { queue, records } = queueContext();
  records.set('old1', rec('old1', { status: 'pending', attempts: 0, nextAttemptAt: 0, createdAt: 1000 }));
  records.set('old2', rec('old2', { status: 'pending', attempts: 0, nextAttemptAt: 0, createdAt: 2000 }));
  records.set('badseq', rec('badseq', { status: 'pending', attempts: 0, nextAttemptAt: 0, createdAt: 1500, seq: 'فساد' }));
  const pending = await queue.pending();
  assert.deepEqual(pending.map(item => item.clientOperationId), ['old1', 'badseq', 'old2'],
    'القديمة بتاريخها؛ والفاسدة seq تُعامل كبلا seq');
  const byId = Object.fromEntries((await queue.list()).map(item => [item.clientOperationId, item]));
  assert.equal(byId.badseq.seq, 0, 'seq فاسد يُطبَّع صفرًا');
  // إدراج جديد بعد القديمة يأخذ seq فوق كل تواريخها
  const fresh = await queue.enqueue({ clientOperationId: 'fresh', total: 5 });
  assert.ok(fresh.seq > 2000, 'الجديد فوق كل القديم');
  assert.deepEqual((await queue.pending()).map(item => item.clientOperationId),
    ['old1', 'badseq', 'old2', 'fresh']);
});

test('بند 7: الحدود المتبقية موثّقة — ساعة الجهاز وتاريخ البيع وcreatedAt الخادم', () => {
  assert.match(docs, /seq/, 'الوثيقة تذكر التسلسل');
  assert.match(docs, /createdAt.*الخادم|وقت الخادم/, 'الوثيقة تذكر وقت الخادم');
  assert.match(docs, /ساعة الجهاز لا تحكم/, 'الوثيقة تنفي حكم ساعة الجهاز على الترتيب');
  assert.match(QUEUE_SOURCE, /ترتيب الطابور برقم تسلسل|seq/, 'تعليق الترتيب في الكود');
});
