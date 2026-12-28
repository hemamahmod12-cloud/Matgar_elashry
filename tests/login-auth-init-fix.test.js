/* إصلاح تعذّر تهيئة الدخول (2026-12-28): الـ SW كان يخزّن سكربتات
   Firebase بوضع no-cors فينتج ردًا opaque، ثم يعيده لطلب الصفحة
   crossorigin+SRI فيرفضه المتصفح، فيبقى firebase غير معرّف وauth=null.
   اختبارات سلوكية على sw.js الحقيقي في vm. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const ORIGIN = 'https://shop.example';
const abs = url => new URL(url, ORIGIN + '/').href;
const SDK = 'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth-compat.js';

function fakeResponse(body, status = 200, type = 'cors') {
  return { body, status, type, ok: status >= 200 && status < 300,
    clone() { return fakeResponse(body, status, type); } };
}

function loadSw(fetchImpl) {
  const handlers = {}; const stores = new Map();
  const cacheFor = name => {
    if (!stores.has(name)) stores.set(name, new Map());
    const map = stores.get(name);
    return {
      async put(req, res) { map.set(abs(typeof req === 'string' ? req : req.url), res); },
      async match(req) { return map.get(abs(typeof req === 'string' ? req : req.url)); },
      async keys() { return [...map.keys()].map(url => ({ url })); }
    };
  };
  const self = { addEventListener: (t, fn) => { handlers[t] = fn; },
    skipWaiting: async () => {}, clients: { claim: async () => {}, matchAll: async () => [] },
    location: { origin: ORIGIN } };
  const context = { self, console, URL, Response, setTimeout, clearTimeout,
    caches: { open: async n => cacheFor(n), keys: async () => [...stores.keys()],
      delete: async n => stores.delete(n) },
    fetch: fetchImpl };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('sw.js', 'utf8'), context);
  const cacheName = fs.readFileSync('sw.js', 'utf8').match(/CACHE_NAME = '([^']+)'/)[1];
  return { handlers, stores, cacheName, cacheFor,
    async lifecycle(type) { let w; handlers[type]({ waitUntil(p) { w = p; } }); await w; },
    async fetchEvent(request) {
      let responded; const waits = [];
      handlers.fetch({ request, respondWith(p) { responded = p; },
        waitUntil(p) { waits.push(Promise.resolve(p).catch(() => {})); } });
      const res = responded ? await responded : undefined;
      await Promise.all(waits); return res;
    } };
}

test('تثبيت SW يجلب سكربتات Firebase بوضع cors لا no-cors (لا رد opaque)', async () => {
  const modes = [];
  const sw = loadSw(async (req, opts) => {
    const url = typeof req === 'string' ? req : req.url;
    if (url.includes('gstatic.com')) modes.push(opts && opts.mode);
    return fakeResponse('ok');
  });
  await sw.lifecycle('install');
  assert.equal(modes.length, 3);
  assert.ok(modes.every(m => m === 'cors'), `modes=${modes}`);
});

test('رد opaque مخزن لا يُعاد لطلب CORS/SRI — يُجلب من الشبكة ويُستبدل', async () => {
  const sw = loadSw(async () => fakeResponse('fresh-sdk', 200, 'cors'));
  await sw.cacheFor(sw.cacheName).put(SDK, fakeResponse('poisoned', 0, 'opaque'));
  const res = await sw.fetchEvent({ method: 'GET', mode: 'cors', url: SDK });
  assert.equal(res.type, 'cors');
  assert.equal(res.body, 'fresh-sdk');
  const stored = await sw.cacheFor(sw.cacheName).match(SDK);
  assert.equal(stored.body, 'fresh-sdk');
});

test('auth يُهيأ قبل firestore حتى لا يحجب فشلُه الدخول', () => {
  const app = fs.readFileSync('src/app.js', 'utf8');
  assert.ok(app.indexOf('auth = firebase.auth()') < app.indexOf('db = firebase.firestore()'));
});
