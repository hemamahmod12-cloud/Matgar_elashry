/* م-8: شريط «متصل — متزامن» الأخضر مع فواتير فاشلة = اطمئنان
   كاذب. حالة حمراء بعدد الفاشل تتقدم على الأخضر والبرتقالي،
   وتظهر حتى أوفلاين. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function stubEl(id) {
  const classes = new Set();
  return {
    id, textContent: '', hidden: false, disabled: false,
    classList: {
      toggle: (c, force) => { if (force) classes.add(c); else classes.delete(c); },
      contains: c => classes.has(c),
      add: c => classes.add(c),
      remove: c => classes.delete(c)
    },
    setAttribute: () => {},
    addEventListener: () => {},
    scrollIntoView: () => {}
  };
}

function statusContext({ online = true, queued = 0, failed = 0 } = {}) {
  const elements = {
    offlineStatusBar: stubEl('offlineStatusBar'),
    connectionText: stubEl('connectionText'),
    pendingInvoicesCount: stubEl('pendingInvoicesCount'),
    offlineSalesCount: stubEl('offlineSalesCount'),
    lastSyncText: stubEl('lastSyncText'),
    pendingInvoicesButton: stubEl('pendingInvoicesButton'),
    syncNowButton: stubEl('syncNowButton')
  };
  const win = {
    navigator: { onLine: online },
    MatgarAppState: { parked: [] },
    MatgarOfflineQueue: {
      count: async () => queued,
      failedCount: async () => failed
    },
    // د-14: ختم آخر مزامنة ناجحة — بلا مفتاح = لم تتم مزامنة بعد.
    localStorage: {
      _store: new Map(),
      getItem(k) { return this._store.has(k) ? this._store.get(k) : null; },
      setItem(k, v) { this._store.set(k, String(v)); },
      removeItem(k) { this._store.delete(k); }
    },
    addEventListener: () => {},
    dispatchEvent: () => true
  };
  const context = {
    window: win,
    navigator: win.navigator,
    document: {
      readyState: 'complete',
      getElementById: id => elements[id] || null,
      querySelector: () => null,
      addEventListener: () => {}
    },
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    setTimeout, clearTimeout
  };
  vm.createContext(context);
  vm.runInContext(read('src/offline-status.js'), context);
  return { win, elements };
}

test('م-8: حالة الشريط حمراء بعدد الفاشل وتتقدم على الأخضر/البرتقالي', () => {
  const { win } = statusContext();
  const state = win.MatgarSyncBarState;
  const check = (input, cls, text) => {
    const got = state(input);
    assert.equal(got.cls, cls, JSON.stringify(input));
    assert.equal(got.text, text, JSON.stringify(input));
  };
  check({ online: true, queued: 0, failed: 2 },
    'is-failed', 'متصل — 2 فاتورة فاشلة تحتاج مراجعة في مركز المزامنة');
  check({ online: true, queued: 3, failed: 1 },
    'is-failed', 'متصل — 1 فاتورة فاشلة تحتاج مراجعة و3 بانتظار المزامنة');
  check({ online: false, queued: 0, failed: 4 },
    'is-failed', 'بدون إنترنت — 4 فاتورة فاشلة تحتاج مراجعة في مركز المزامنة');
  // بلا فاشل تبقى الحالات القديمة كما هي، وقيم فاسدة لا تكسرها.
  check({ online: true, queued: 0, failed: 0 }, 'is-online', 'متصل — متزامن');
  check({ online: true, queued: 2 }, 'is-pending', 'متصل — 2 عمليات بانتظار المزامنة');
  check({ online: true, queued: 0, failed: 'x' }, 'is-online', 'متصل — متزامن');
});

test('م-8: تحديث الشريط يقرأ الفاشل من الطابور ويلوّن أحمر', async () => {
  const { win, elements } = statusContext({ online: true, queued: 0, failed: 2 });
  await win.refreshOfflineStatus();
  assert.equal(elements.offlineStatusBar.classList.contains('is-failed'), true);
  assert.equal(elements.offlineStatusBar.classList.contains('is-online'), false);
  assert.equal(elements.connectionText.textContent,
    'متصل — 2 فاتورة فاشلة تحتاج مراجعة في مركز المزامنة');
  assert.equal(elements.offlineSalesCount.hidden, false);
  assert.match(elements.offlineSalesCount.textContent, /فاشلة: 2/);

  win.MatgarOfflineQueue.failedCount = async () => 0;
  await win.refreshOfflineStatus();
  assert.equal(elements.offlineStatusBar.classList.contains('is-failed'), false);
  // د-14: بلا مزامنة ناجحة مسجلة، الشريط صادق (معلّق) لا «متزامن».
  assert.equal(elements.offlineStatusBar.classList.contains('is-pending'), true);
  assert.equal(elements.connectionText.textContent,
    'متصل — لم تتم مزامنة ناجحة بعد في هذه الجلسة');
  // بعد مزامنة ناجحة مسجلة، يعود «متصل — متزامن».
  win.localStorage.setItem('matgar-last-cloud-sync-v1', String(Date.now()));
  await win.refreshOfflineStatus();
  assert.equal(elements.offlineStatusBar.classList.contains('is-online'), true);
  assert.equal(elements.offlineStatusBar.classList.contains('is-pending'), false);
});

test('م-8: عدّاد الفاشل في الطابور يشمل المجهول المطبَّع فاشلًا', async () => {
  const records = new Map();
  const later = fn => queueMicrotask(fn);
  const transaction = () => {
    const tx = { oncomplete: null, onerror: null, error: null };
    const store = {
      get(key) {
        const r = { result: records.get(key), onsuccess: null, onerror: null, error: null };
        later(() => r.onsuccess?.()); return r;
      },
      getAll() {
        const r = { result: [...records.values()], onsuccess: null, onerror: null, error: null };
        later(() => { r.onsuccess?.(); tx.oncomplete?.(); }); return r;
      },
      put(v) { records.set(v.clientOperationId, v); later(() => tx.oncomplete?.()); return {}; },
      delete(key) { records.delete(key); later(() => tx.oncomplete?.()); return {}; },
      createIndex() {}
    };
    tx.objectStore = () => store;
    return tx;
  };
  const indexedDB = {
    open() {
      const r = {
        result: { objectStoreNames: { contains: () => true }, transaction },
        onsuccess: null, onerror: null, onupgradeneeded: null, error: null
      };
      later(() => { r.onupgradeneeded?.(); r.onsuccess?.(); });
      return r;
    }
  };
  const context = { window: { indexedDB }, navigator: { onLine: true } };
  vm.createContext(context);
  vm.runInContext(read('src/offline-queue.js'), context);
  const queue = context.window.MatgarOfflineQueue;
  const rec = (id, status) => ({ clientOperationId: id, status, attempts: 0, payload: { total: 1 } });
  records.set('a', rec('a', 'failed'));
  records.set('b', rec('b', 'weird')); // ت-8: تظهر فاشلة
  records.set('c', rec('c', 'pending'));
  records.set('d', rec('d', undefined));
  assert.equal(typeof queue.failedCount, 'function');
  assert.equal(await queue.failedCount(), 2);
  assert.equal(await queue.count(), 2);
});
