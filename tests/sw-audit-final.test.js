/* اختبارات سلوكية للـ Service Worker (م-13/م-14/ت-9): تُحمَّل sw.js
   في vm بذاكرة كاش وfetch وهميين، وتُستدعى المعالجات الحقيقية —
   لا فحص أنماط نصية. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const ORIGIN = 'https://shop.example';
const abs = url => new URL(url, ORIGIN + '/').href;

function fakeResponse(body, status = 200, type = 'basic') {
  return {
    body, status, type,
    ok: status >= 200 && status < 300,
    clone() { return fakeResponse(body, status, type); }
  };
}

function loadSw({ fetchImpl } = {}) {
  const handlers = {};
  const stores = new Map(); // cacheName -> Map(url -> response)
  const timers = [];
  const cacheFor = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async put(req, res) { map.set(abs(typeof req === 'string' ? req : req.url), res); },
      async match(req) { return map.get(abs(typeof req === 'string' ? req : req.url)); },
      async keys() { return [...map.keys()].map(url => ({ url })); }
    };
  };
  const caches = {
    async open(name) { return cacheFor(name); },
    async keys() { return [...stores.keys()]; },
    async delete(name) { return stores.delete(name); }
  };
  const self = {
    addEventListener(type, fn) { handlers[type] = fn; },
    skipWaiting: async () => {},
    clients: { claim: async () => {}, matchAll: async () => [] },
    location: { origin: ORIGIN }
  };
  const context = {
    self, caches, console, URL, Response,
    fetch: fetchImpl || (async () => fakeResponse('net')),
    setTimeout(fn, ms) { timers.push({ fn, ms }); return timers.length; },
    clearTimeout() {}
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('sw.js', 'utf8'), context);
  const cacheName = [...stores.keys()][0];
  return { handlers, stores, timers, cacheFor, self,
    currentCacheName() {
      // اسم الكاش الحالي من مصدر sw.js نفسه حتى لا يثبّت الاختبار نسخة.
      return fs.readFileSync('sw.js', 'utf8').match(/CACHE_NAME = '([^']+)'/)[1];
    },
    async seed(name, url, body) { await cacheFor(name).put(url, fakeResponse(body)); },
    async fetchEvent(request) {
      let responded; const waits = [];
      handlers.fetch({
        request,
        respondWith(p) { responded = p; },
        waitUntil(p) { waits.push(Promise.resolve(p).catch(() => {})); }
      });
      const response = responded ? await responded : undefined;
      await Promise.all(waits);
      return response;
    },
    async lifecycle(type) {
      let waited;
      handlers[type]({ waitUntil(p) { waited = p; } });
      await waited;
    }
  };
}

const assetReq = path => ({ method: 'GET', mode: 'cors', url: abs(path) });

test('م-13: خطأ HTTP لملف JS يرجع للنسخة المخزنة لا يعرض الخطأ', async () => {
  const sw = loadSw({ fetchImpl: async () => fakeResponse('server error', 500) });
  await sw.seed(sw.currentCacheName(), './src/app.min.js', 'cached-js');
  const res = await sw.fetchEvent(assetReq('/src/app.min.js'));
  assert.equal(res.body, 'cached-js');
});

test('م-13: خطأ HTTP لملف CSS بلا كاش يبقى خطأ صريحًا (لا HTML بديل)', async () => {
  const sw = loadSw({ fetchImpl: async () => fakeResponse('not found', 404) });
  const res = await sw.fetchEvent(assetReq('/style.min.css'));
  assert.equal(res.status, 404);
});

test('م-13: تنقّل قُدّم من الكاش بعد المهلة يربط الأصول بنفس النسخة المخزنة', async () => {
  let navFetch;
  const sw = loadSw({
    fetchImpl: async req => {
      const url = typeof req === 'string' ? req : req.url;
      if (url.endsWith('/src/app.min.js')) return fakeResponse('new-js');
      return new Promise(resolve => { navFetch = () => resolve(fakeResponse('new-html')); });
    }
  });
  const name = sw.currentCacheName();
  await sw.seed(name, './index.html', 'old-html');
  await sw.seed(name, './src/app.min.js', 'old-js');
  let responded; const waits = [];
  sw.handlers.fetch({
    request: { method: 'GET', mode: 'navigate', url: abs('/') },
    respondWith(p) { responded = p; },
    waitUntil(p) { waits.push(Promise.resolve(p).catch(() => {})); }
  });
  // دع المعالج يصل لسباق المهلة ثم أطلق المؤقّت (شبكة بطيئة).
  await new Promise(r => setImmediate(r));
  sw.timers.forEach(t => t.fn());
  const nav = await responded;
  assert.equal(nav.body, 'old-html');
  // الأصل التالي يجب أن يأتي من نفس النسخة القديمة لا شبكة جديدة.
  const asset = await sw.fetchEvent(assetReq('/src/app.min.js'));
  assert.equal(asset.body, 'old-js');
  navFetch();
  await Promise.all(waits);
});

test('ت-9: فشل تخزين Firebase يُفشل التثبيت (يبقى SW القديم) لا يمر صامتًا', async () => {
  const sw = loadSw({
    fetchImpl: async req => {
      const url = typeof req === 'string' ? req : req.url;
      if (url.includes('gstatic.com')) throw new Error('transient network');
      return fakeResponse('ok');
    }
  });
  await assert.rejects(sw.lifecycle('install'));
});

test('ت-9: تثبيت ناجح يخزّن سكربتات Firebase الثلاثة في الكاش الحالي', async () => {
  const sw = loadSw({ fetchImpl: async () => fakeResponse('ok', 200, 'opaque') });
  await sw.lifecycle('install');
  const map = sw.stores.get(sw.currentCacheName());
  for (const name of ['firebase-app-compat.js', 'firebase-firestore-compat.js', 'firebase-auth-compat.js']) {
    assert.ok([...map.keys()].some(u => u.endsWith(name)), name);
  }
});
