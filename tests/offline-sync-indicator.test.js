/* مؤشر المزامنة + زر «زامن دلوقتي» 2026-12-21:
   1) الشريط في ثلاث حالات واضحة: متزامن (أخضر)، أوفلاين (رمادي)،
      عمليات معلّقة (برتقالي مع العدد).
   2) زر يدوي في الشريط يطلب المزامنة من وحدة الكاشير ويعرض نتيجتها،
      ويُعطَّل أثناءها فقط ولا يوقف البيع.
   3) سجل طابور قديم بلا حالة يُعامل كمعلّق: يُحسب في المؤشر ويُزامَن،
      ولا يكسر المؤشر؛ الفاشل وحده خارج المعلّق. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const QUEUE_SOURCE = read('src/offline-queue.js');
const STATUS_SOURCE = read('src/offline-status.js');

/* محاكاة IndexedDB سريعة (نفس نمط offline-sync-stress.test.js)،
   مع إتاحة خريطة السجلات لبذر سجلات قديمة مباشرة. */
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
  const context = { window: { indexedDB }, navigator: { onLine: false } };
  vm.createContext(context);
  vm.runInContext(QUEUE_SOURCE, context);
  return { queue: context.window.MatgarOfflineQueue, records: indexedDB.records };
}

function salePayload(id) {
  return {
    clientOperationId: id, type: 'SALE', createdAt: Date.now(), attempts: 0,
    payload: { items: [{ productId: 'p1', name: 'شاي', price: 15, qty: 1 }], total: 15 }
  };
}

test('الطابور: سجل بلا حالة يُعامل كمعلّق في العدّ والمزامنة', async () => {
  const { queue, records } = queueContext();
  await queue.enqueue(salePayload('q-pending'));
  records.set('q-legacy', salePayload('q-legacy')); // بلا status إطلاقًا
  records.set('q-syncing', { ...salePayload('q-syncing'), status: 'syncing' });
  records.set('q-failed', { ...salePayload('q-failed'), status: 'failed' });
  records.set('q-done', { ...salePayload('q-done'), status: 'done' });
  records.set('q-exhausted', { ...salePayload('q-exhausted'), status: 'pending', attempts: 5 });

  assert.equal(queue.isWaitingStatus(undefined), true, 'بلا حالة = منتظر');
  assert.equal(queue.isWaitingStatus(null), true);
  assert.equal(queue.isWaitingStatus('pending'), true);
  assert.equal(queue.isWaitingStatus('syncing'), true);
  assert.equal(queue.isWaitingStatus('failed'), false, 'الفاشل وحده خارج المنتظر');
  assert.equal(queue.isWaitingStatus('done'), false);

  // العدّاد: معلّق + بلا حالة + قيد إرسال؛ المستنفد (15) فاشل
  // نهائي يُحيى يدويًا لا منتظر عالق، والفاشل/المنتهي خارجان.
  assert.equal(await queue.count(), 3);
  assert.equal(await queue.failedCount(), 2);
  // المزامنة: معلّق + بلا حالة فقط (قيد الإرسال يعمل عليه تشغيل آخر،
  // والفاشل يحتاج إعادة يدوية، والمستنفد توقف بعد 5 محاولات).
  const ids = (await queue.pending()).map(item => item.clientOperationId).sort();
  assert.deepEqual(ids, ['q-legacy', 'q-pending']);
});

/* ---- شريط الحالة: محاكاة DOM ونافذة صغيرة ---- */
function stubEl(id) {
  const listeners = new Map();
  const classes = new Set();
  const el = {
    id, textContent: '', hidden: false, disabled: false, listeners,
    classList: {
      toggle: (c, force) => {
        if (force === undefined) { if (classes.has(c)) classes.delete(c); else classes.add(c); }
        else if (force) classes.add(c); else classes.delete(c);
      },
      contains: c => classes.has(c),
      add: c => classes.add(c),
      remove: c => classes.delete(c)
    },
    setAttribute: () => {},
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() { (listeners.get('click') || []).forEach(fn => fn.call(el)); },
    scrollIntoView: () => {}
  };
  return el;
}

function statusContext({ online = true, queued = 0 } = {}) {
  const listeners = new Map();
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
    listeners,
    navigator: { onLine: online },
    MatgarAppState: { parked: [] },
    MatgarOfflineQueue: { count: async () => queued },
    // د-14: ختم آخر مزامنة ناجحة — بلا مفتاح = لم تتم مزامنة بعد.
    localStorage: {
      _store: new Map(),
      getItem(k) { return this._store.has(k) ? this._store.get(k) : null; },
      setItem(k, v) { this._store.set(k, String(v)); },
      removeItem(k) { this._store.delete(k); }
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent: ev => {
      (listeners.get(ev.type) || []).forEach(fn => fn(ev));
      return true;
    }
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
  vm.runInContext(STATUS_SOURCE, context);
  return { win, elements, context };
}

test('حالة الشريط: متزامن أخضر، معلّق برتقالي مع العدد، أوفلاين رمادي', () => {
  const { win } = statusContext();
  const state = win.MatgarSyncBarState;
  assert.ok(state, 'دالة الحالة مكشوفة للاختبار');
  // مقارنة حقلًا حقلًا: كائن من داخل vm له نموذج أولي مختلف،
  // فـ deepStrictEqual ترفضه رغم تطابق القيم.
  const check = (input, cls, text) => {
    const got = state(input);
    assert.equal(got.cls, cls);
    assert.equal(got.text, text);
  };
  check({ online: true, queued: 0 }, 'is-online', 'متصل — متزامن');
  check({ online: true, queued: 3 }, 'is-pending', 'متصل — 3 عمليات بانتظار المزامنة');
  check({ online: false, queued: 5 }, 'is-offline', 'وضع العمل بدون إنترنت');
});

test('تحديث الشريط: الفئات والنص والعدّاد تتبع الطابور والاتصال', async () => {
  const { win, elements } = statusContext({ online: true, queued: 2 });
  const bar = elements.offlineStatusBar;
  await win.refreshOfflineStatus();
  assert.equal(bar.classList.contains('is-pending'), true);
  assert.equal(bar.classList.contains('is-online'), false);
  assert.equal(elements.connectionText.textContent, 'متصل — 2 عمليات بانتظار المزامنة');
  assert.equal(elements.offlineSalesCount.hidden, false);
  assert.equal(elements.offlineSalesCount.textContent, 'مبيعات تحتاج مزامنة: 2');

  win.MatgarOfflineQueue.count = async () => 0;
  await win.refreshOfflineStatus();
  // د-14: بلا مزامنة ناجحة بعد في الجلسة، الشريط لا يقول «متزامن» —
  // صادق: معلّق بانتظار أول مزامنة ناجحة.
  assert.equal(bar.classList.contains('is-pending'), true);
  assert.equal(bar.classList.contains('is-online'), false);
  assert.equal(elements.connectionText.textContent, 'متصل — لم تتم مزامنة ناجحة بعد في هذه الجلسة');
  assert.equal(elements.offlineSalesCount.hidden, true);

  // بعد مزامنة ناجحة مسجلة، يعود «متصل — متزامن».
  win.localStorage.setItem('matgar-last-cloud-sync-v1', String(Date.now()));
  await win.refreshOfflineStatus();
  assert.equal(bar.classList.contains('is-online'), true);
  assert.equal(bar.classList.contains('is-pending'), false);
  assert.equal(elements.connectionText.textContent, 'متصل — متزامن');
  assert.equal(elements.offlineSalesCount.hidden, true);

  win.navigator.onLine = false;
  win.MatgarOfflineQueue.count = async () => 4;
  await win.refreshOfflineStatus();
  assert.equal(bar.classList.contains('is-offline'), true);
  assert.equal(bar.classList.contains('is-pending'), false);
  assert.equal(elements.connectionText.textContent, 'وضع العمل بدون إنترنت');
});

test('زر «زامن دلوقتي»: يُعطَّل أثناء المزامنة ويُستعاد عند انتهائها', async () => {
  const { win, elements } = statusContext({ online: true, queued: 1 });
  const btn = elements.syncNowButton;
  const requested = [];
  win.addEventListener('matgar:manual-sync-request', () => requested.push(1));

  btn.click();
  assert.equal(btn.disabled, true, 'الزر يُعطَّل أثناء المزامنة');
  assert.equal(btn.textContent, 'جارٍ المزامنة...');
  assert.equal(requested.length, 1, 'الضغطة ترسل طلب مزامنة يدوية واحدة');
  btn.click();
  assert.equal(requested.length, 1, 'ضغطة ثانية أثناء المزامنة لا ترسل طلبًا آخر');

  win.dispatchEvent({ type: 'matgar:manual-sync-done' });
  assert.equal(btn.disabled, false);
  assert.equal(btn.textContent, '↻ زامن دلوقتي');
});

test('زر «زامن دلوقتي» أوفلاين: لا يرسل طلبًا ويشرح السبب', () => {
  const { win, elements } = statusContext({ online: false, queued: 2 });
  const btn = elements.syncNowButton;
  const requested = [];
  win.addEventListener('matgar:manual-sync-request', () => requested.push(1));
  btn.click();
  assert.equal(requested.length, 0);
  assert.equal(btn.disabled, false);
  assert.equal(elements.lastSyncText.textContent, 'لا يوجد اتصال بالإنترنت حاليًا');
});

test('الربط في المصدر: الزر في الشريط، والطلب اليدوي يصل الكاشير وينتهي بإشعار', () => {
  const html = read('index.html');
  assert.match(html, /id="syncNowButton"/);
  assert.match(html, /زامن دلوقتي/);
  const status = read('src/offline-status.js');
  assert.match(status, /matgar:manual-sync-request/);
  assert.match(status, /matgar:manual-sync-done/);
  assert.match(status, /syncBarState/);
  const cashier = read('src/cashier.js');
  assert.match(cashier, /addEventListener\('matgar:manual-sync-request'/);
  assert.match(cashier, /await retryOfflineQueue\(\)/);
  assert.match(cashier, /dispatchEvent\(new CustomEvent\('matgar:manual-sync-done'\)\)/);
  const css = read('style.css');
  assert.match(css, /\.offline-status-bar\.is-pending/);
  assert.match(css, /\.sync-now-btn/);
  assert.match(css, /\.offline-status-bar\.is-offline\{color:var\(--muted\)/);
  // فحص الصحة يحسب السجل بلا حالة معلّقًا مثل المؤشر، لا «غير معروف».
  const utils = read('src/shared-utils.js');
  assert.match(utils, /item\.status === 'pending' \|\| item\.status === 'syncing' \|\| !item\.status/);
});
