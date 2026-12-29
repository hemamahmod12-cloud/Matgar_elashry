/* دفعة 4 — تحديث تلقائي للنسخة ببانر: فحص دوري كل 30 دقيقة +
   عند عودة التبويب، بانر «فيه تحديث جديد» بزر «حدّث الآن»،
   والزر لا يفعّل التحديث وطابور أوفلاين معلّق (بيانات قديمة
   بلا حالة تُحسب معلّقة) — يحذّر ويطلب المزامنة أولًا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const SW_SOURCE = read('sw.js');
const QUEUE_SOURCE = read('src/offline-queue.js');
const STATUS_SOURCE = read('src/offline-status.js');
const ORIGIN = 'https://shop.example';
const abs = url => new URL(url, ORIGIN + '/').href;
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)); };

/* ---------- الـ SW نفسه في vm ---------- */
function fakeResponse(body, status = 200, type = 'basic') {
  return { body, status, type, ok: status >= 200 && status < 300,
    clone() { return fakeResponse(body, status, type); } };
}

function loadSw() {
  const handlers = {};
  let skipWaitingCalls = 0;
  const stores = new Map();
  const cacheFor = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async put(req, res) { map.set(abs(typeof req === 'string' ? req : req.url), res); },
      async match(req) { return map.get(abs(typeof req === 'string' ? req : req.url)); },
      async keys() { return [...map.keys()].map(url => ({ url })); }
    };
  };
  const context = {
    console, URL, Response,
    fetch: async () => fakeResponse('net'),
    setTimeout, clearTimeout,
    caches: {
      open: async name => cacheFor(name),
      keys: async () => [...stores.keys()],
      delete: async name => stores.delete(name)
    },
    self: {
      addEventListener: (type, fn) => { handlers[type] = fn; },
      skipWaiting: async () => { skipWaitingCalls += 1; },
      clients: { claim: async () => {}, matchAll: async () => [] },
      location: { origin: ORIGIN }
    }
  };
  vm.createContext(context);
  vm.runInContext(SW_SOURCE, context);
  return {
    handlers,
    get skipWaitingCalls() { return skipWaitingCalls; },
    async install() {
      let waited;
      handlers.install({ waitUntil(p) { waited = p; } });
      await waited;
    }
  };
}

test('دفعة 4: التثبيت لا يستدعي skipWaiting — النسخة الجديدة تنتظر زر «حدّث الآن»', async () => {
  const sw = loadSw();
  await sw.install();
  assert.equal(sw.skipWaitingCalls, 0);
});

test('دفعة 4: رسالة SKIP_WAITING وحدها تفعّل SW الجديد', async () => {
  const sw = loadSw();
  await sw.install();
  sw.handlers.message({ data: { type: 'SKIP_WAITING' } });
  await flush(2);
  assert.equal(sw.skipWaitingCalls, 1);
  sw.handlers.message({ data: { type: 'شيء آخر' } });
  await flush(2);
  assert.equal(sw.skipWaitingCalls, 1, 'رسالة أخرى لا تفعّل');
});

test('دفعة 4: اسم الكاش v100', () => {
  assert.match(SW_SOURCE, /CACHE_NAME = 'matgar-elashry-shell-v101'/);
});

/* ---------- الصفحة: طابور حقيقي + DOM ونافذة وهميان ---------- */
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
    records,
    open() {
      const request = {
        result: { objectStoreNames: { contains: () => true }, transaction },
        onsuccess: null, onerror: null, onupgradeneeded: null, error: null
      };
      later(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
      return request;
    }
  };
}

function fakeEl(id) {
  const listeners = new Map();
  const el = {
    id, textContent: '', disabled: false, hidden: false, style: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {},
    appendChild(child) { el.children.push(child); return child; },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() { (listeners.get('click') || []).forEach(fn => fn.call(el)); },
    _fire(type, arg) { (listeners.get(type) || []).forEach(fn => fn(arg)); }
  };
  return el;
}

function salePayload(id, extra = {}) {
  return { clientOperationId: id, type: 'SALE', createdAt: Date.now(), attempts: 0,
    payload: { items: [], total: 15 }, ...extra };
}

function loadPage({ cartCount = 0, modalOpen = false, waitingAtLoad = null } = {}) {
  const indexedDB = createFastIndexedDB();
  const state = { cartCount, modalOpen };
  const timers = [];
  const intervals = [];
  const winListeners = new Map();
  const docListeners = new Map();
  const dispatched = [];
  let reloads = 0;
  let controllerChange = null;
  let updateCalls = 0;
  const waiting = waitingAtLoad || null;
  const installing = {
    state: 'installing',
    _listeners: new Map(),
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    },
    fireState(next) {
      this.state = next;
      (this._listeners.get('statechange') || []).forEach(fn => fn());
    }
  };
  const registration = {
    update: async () => { updateCalls += 1; },
    waiting,
    installing,
    _listeners: new Map(),
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, []);
      this._listeners.get(type).push(fn);
    },
    fire(type) { (this._listeners.get(type) || []).forEach(fn => fn()); }
  };
  const body = fakeEl('body');
  const documentElement = fakeEl('html');
  const windowStub = {
    indexedDB,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(event) { dispatched.push(event); return true; },
    location: { reload() { reloads += 1; } },
    __matgarCartCount: () => state.cartCount
  };
  const context = {
    console,
    window: windowStub,
    navigator: {
      onLine: true,
      serviceWorker: {
        controller: {},
        register: async () => registration,
        addEventListener(type, fn) { if (type === 'controllerchange') controllerChange = fn; }
      }
    },
    document: {
      readyState: 'loading',
      visibilityState: 'visible',
      body,
      documentElement,
      addEventListener(type, fn) {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
      getElementById(id) {
        if (id === 'modalBack') return { classList: { contains: c => c === 'open' && state.modalOpen } };
        return null;
      },
      querySelector: () => null,
      createElement: tag => fakeEl(tag)
    },
    sessionStorage: (() => { const m = new Map();
      return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }; })(),
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {},
    setInterval(fn) { intervals.push(fn); return intervals.length; },
    CustomEvent: class { constructor(type) { this.type = type; } }
  };
  windowStub.navigator = context.navigator;
  vm.createContext(context);
  vm.runInContext(QUEUE_SOURCE, context);
  vm.runInContext(STATUS_SOURCE, context);
  const env = {
    win: windowStub,
    records: indexedDB.records,
    state,
    get reloads() { return reloads; },
    get updateCalls() { return updateCalls; },
    get dispatched() { return dispatched; },
    registration,
    installing,
    setWaiting(w) { registration.waiting = w; },
    banner() { return body.children.find(el => el.id === 'swUpdateBanner') || null; },
    bannerText() { const b = this.banner(); return b ? b.children[0].textContent : null; },
    bannerButton() { const b = this.banner(); return b ? b.children[1] : null; },
    runTimers() { const pending = timers.splice(0); pending.forEach(fn => fn()); },
    runIntervals() { [...intervals].forEach(fn => fn()); },
    get intervalCount() { return intervals.length; },
    fireControllerChange() { controllerChange(); },
    fireWindow(type, arg) { (winListeners.get(type) || []).forEach(fn => fn(arg)); },
    fireDocument(type, arg) { (docListeners.get(type) || []).forEach(fn => fn(arg)); },
    async load() {
      (winListeners.get('load') || []).forEach(fn => fn());
      await flush();
    }
  };
  return env;
}

test('دفعة 4: فحص دوري كل 30 دقيقة + عند عودة التبويب للواجهة', async () => {
  const env = loadPage();
  await env.load();
  assert.equal(env.updateCalls, 1, 'فحص واحد عند التسجيل');
  assert.equal(env.intervalCount, 1, 'مؤقّت دوري واحد');
  env.runIntervals();
  assert.equal(env.updateCalls, 2, 'المؤقّت الدوري يعيد الفحص');
  env.fireDocument('visibilitychange');
  assert.equal(env.updateCalls, 3, 'عودة التبويب تعيد الفحص');
  assert.equal(env.banner(), null, 'لا بانر بلا نسخة جديدة');
});

test('دفعة 4: نسخة جديدة تُظهر بانر «فيه تحديث جديد» بزر «حدّث الآن»', async () => {
  const env = loadPage();
  await env.load();
  env.registration.fire('updatefound');
  env.setWaiting({ postMessage: () => {} });
  env.installing.fireState('installed');
  const banner = env.banner();
  assert.ok(banner, 'البانر ظهر');
  assert.equal(env.bannerText(), 'فيه تحديث جديد للمنصة');
  assert.equal(env.bannerButton().textContent, 'حدّث الآن');
});

test('دفعة 4: نسخة منتظرة عند الفتح تُظهر البانر فورًا', async () => {
  const env = loadPage({ waitingAtLoad: { postMessage: () => {} } });
  await env.load();
  assert.ok(env.banner(), 'البانر ظهر عند الفتح');
  assert.equal(env.bannerText(), 'فيه تحديث جديد للمنصة');
});

test('دفعة 4: زر «حدّث الآن» وطابور فارغ يفعّل SW الجديد ويعيد التحميل مرة واحدة', async () => {
  const posted = [];
  const env = loadPage({ waitingAtLoad: { postMessage: msg => posted.push(msg) } });
  await env.load();
  // فاشل وحده لا يمنع التحديث: إعادة التحميل لا تمسح IndexedDB.
  env.records.set('q-failed', salePayload('q-failed', { status: 'failed' }));
  env.bannerButton().click();
  await flush();
  assert.equal(posted.length, 1, 'رسالة تفعيل واحدة');
  assert.equal(posted[0].type, 'SKIP_WAITING');
  assert.equal(env.reloads, 0, 'لا إعادة قبل تولّي SW الجديد');
  env.setWaiting(null);
  env.fireControllerChange();
  env.runTimers();
  assert.equal(env.reloads, 1);
});

test('دفعة 4: طابور معلّق (بيانات قديمة) يمنع التحديث ويحذّر ويطلب المزامنة', async () => {
  const posted = [];
  const env = loadPage({ waitingAtLoad: { postMessage: msg => posted.push(msg) } });
  await env.load();
  env.records.set('q-legacy', salePayload('q-legacy')); // بلا حالة إطلاقًا
  env.records.set('q-pending', salePayload('q-pending', { status: 'pending' }));
  env.records.set('q-syncing', salePayload('q-syncing', { status: 'syncing' }));
  env.records.set('q-failed', salePayload('q-failed', { status: 'failed' }));
  env.bannerButton().click();
  await flush();
  assert.deepEqual(posted, [], 'لا تفعيل وطابور معلّق');
  assert.equal(env.reloads, 0, 'لا إعادة تحميل وطابور معلّق');
  assert.match(env.bannerText(), /3 عمليات بانتظار المزامنة/);
  assert.ok(env.dispatched.some(e => e.type === 'matgar:manual-sync-request'), 'طُلبت المزامنة أولًا');
});

test('دفعة 4: بعد المزامنة وفراغ الطابور يعود البانر ويعمل الزر', async () => {
  const posted = [];
  const env = loadPage({ waitingAtLoad: { postMessage: msg => posted.push(msg) } });
  await env.load();
  env.records.set('q-legacy', salePayload('q-legacy'));
  env.bannerButton().click();
  await flush();
  assert.deepEqual(posted, []);
  assert.match(env.bannerText(), /بانتظار المزامنة/);
  env.records.clear();
  env.fireWindow('matgar:manual-sync-done');
  await flush();
  assert.equal(env.bannerText(), 'فيه تحديث جديد للمنصة');
  env.bannerButton().click();
  await flush();
  assert.equal(posted.length, 1, 'رسالة تفعيل واحدة');
  assert.equal(posted[0].type, 'SKIP_WAITING');
});

test('دفعة 4: مهلة التفعيل تعيد الزر ولا تعيد التحميل قسرًا', async () => {
  const posted = [];
  const env = loadPage({ waitingAtLoad: { postMessage: msg => posted.push(msg) } });
  await env.load();
  const btn = env.bannerButton();
  btn.click();
  await flush();
  assert.equal(posted.length, 1, 'رسالة تفعيل واحدة');
  assert.equal(posted[0].type, 'SKIP_WAITING');
  assert.equal(btn.disabled, true);
  // التفعيل لم يحدث (المنتظر ما زال منتظرًا): إطلاق مؤقّت المهلة.
  env.runTimers();
  assert.equal(env.reloads, 0, 'لا إعادة تحميل قسرية');
  assert.equal(btn.disabled, false, 'الزر يعود قابلًا للضغط');
  assert.match(env.bannerText(), /تعذّر التحديث/);
});

test('دفعة 4: تعذّر قراءة الطابور يمنع التحديث ولا يفقد بيعًا', async () => {
  const posted = [];
  const env = loadPage({ waitingAtLoad: { postMessage: msg => posted.push(msg) } });
  await env.load();
  // عدّاد يرمي: لا يمكن التأكد أن الطابور فارغ — يُمنع التحديث.
  env.win.MatgarOfflineQueue = { count: async () => { throw new Error('indexeddb-read-failed'); } };
  env.bannerButton().click();
  await flush();
  assert.deepEqual(posted, [], 'لا تفعيل مع قراءة طابور متعذرة');
  assert.equal(env.reloads, 0);
  assert.match(env.bannerText(), /تعذّر فحص طابور المزامنة/);
  assert.ok(env.dispatched.some(e => e.type === 'matgar:manual-sync-request'), 'طُلبت المزامنة أولًا');
});
