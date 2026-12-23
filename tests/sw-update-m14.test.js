/* م-14 سلوكيًا: (1) تفعيل SW جديد يرحّل ملفات runtime (xlsx/خطوط)
   من الكاش القديم قبل حذفه؛ (2) controllerchange لا يعيد التحميل
   وسلة مفتوحة/مودال مفتوح، ويعمل لتحديث ثانٍ في نفس التبويب، ولا
   يعيد عند أول تولٍّ (clients.claim) بلا متحكم سابق. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const ORIGIN = 'https://shop.example';
const abs = url => new URL(url, ORIGIN + '/').href;
const fakeResponse = body => ({ body, status: 200, type: 'basic', ok: true,
  clone() { return fakeResponse(body); } });

function loadSw() {
  const handlers = {};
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
      addEventListener: (t, fn) => { handlers[t] = fn; },
      skipWaiting: async () => {},
      clients: { claim: async () => {}, matchAll: async () => [] },
      location: { origin: ORIGIN }
    }
  };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('sw.js', 'utf8'), context);
  const current = fs.readFileSync('sw.js', 'utf8').match(/CACHE_NAME = '([^']+)'/)[1];
  return { handlers, stores, cacheFor, current };
}

test('م-14: التفعيل يرحّل xlsx والخطوط اللاتينية من الكاش القديم قبل حذفه', async () => {
  const sw = loadSw();
  const oldName = sw.current.replace(/v\d+$/, 'v0old');
  await sw.cacheFor(oldName).put('./src/xlsx.full.min.js', fakeResponse('xlsx-lib'));
  await sw.cacheFor(oldName).put('./assets/fonts/ibm-plex-sans-arabic-400-latin.woff2', fakeResponse('latin-font'));
  await sw.cacheFor(oldName).put('./src/app.min.js', fakeResponse('old-app'));
  await sw.cacheFor(sw.current).put('./src/app.min.js', fakeResponse('new-app'));
  await sw.cacheFor('other-app-cache').put('./src/xlsx.full.min.js', fakeResponse('foreign'));
  let waited;
  sw.handlers.activate({ waitUntil(p) { waited = p; } });
  await waited;
  const now = sw.stores.get(sw.current);
  assert.equal(now.get(abs('./src/xlsx.full.min.js'))?.body, 'xlsx-lib');
  assert.equal(now.get(abs('./assets/fonts/ibm-plex-sans-arabic-400-latin.woff2'))?.body, 'latin-font');
  assert.equal(now.get(abs('./src/app.min.js'))?.body, 'new-app', 'لا يُستبدل الجديد بالقديم');
  assert.equal(sw.stores.has(oldName), false, 'الكاش القديم يُحذف بعد الترحيل');
  assert.equal(sw.stores.has('other-app-cache'), true, 'كاش تطبيق آخر لا يُمس');
});

/* --- controllerchange في offline-status.js --- */
function loadOfflineStatus({ hadController = true, cartCount = 0, modalOpen = false } = {}) {
  const timers = [];
  let reloads = 0;
  let controllerChange = null;
  const state = { cartCount, modalOpen };
  const windowStub = {
    addEventListener() {},
    dispatchEvent() {},
    location: { reload() { reloads += 1; } },
    __matgarCartCount: () => state.cartCount
  };
  const context = {
    console,
    window: windowStub,
    navigator: {
      onLine: true,
      serviceWorker: {
        controller: hadController ? {} : null,
        register: async () => ({ update: async () => {} }),
        addEventListener(type, fn) { if (type === 'controllerchange') controllerChange = fn; }
      }
    },
    document: {
      readyState: 'loading',
      addEventListener() {},
      getElementById(id) {
        if (id === 'modalBack') return { classList: { contains: c => c === 'open' && state.modalOpen } };
        return null;
      },
      querySelector: () => null
    },
    sessionStorage: (() => { const m = new Map();
      return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, v) }; })(),
    setTimeout(fn) { timers.push(fn); return timers.length; },
    clearTimeout() {},
    CustomEvent: class {}
  };
  windowStub.navigator = context.navigator;
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('src/offline-status.js', 'utf8'), context);
  return {
    state,
    get reloads() { return reloads; },
    fireControllerChange() { controllerChange(); },
    runTimers() { const pending = timers.splice(0); pending.forEach(fn => fn()); }
  };
}

test('م-14: لا إعادة تحميل وسلة مفتوحة؛ تُؤجل حتى تفرغ', () => {
  const env = loadOfflineStatus({ cartCount: 2 });
  env.fireControllerChange();
  env.runTimers();
  assert.equal(env.reloads, 0);
  env.state.cartCount = 0;
  env.runTimers();
  assert.equal(env.reloads, 1);
});

test('م-14: لا إعادة تحميل ومودال مفتوح', () => {
  const env = loadOfflineStatus({ modalOpen: true });
  env.fireControllerChange();
  env.runTimers();
  assert.equal(env.reloads, 0);
  env.state.modalOpen = false;
  env.runTimers();
  assert.equal(env.reloads, 1);
});

test('م-14: تحديث ثانٍ في نفس التبويب يعيد التحميل أيضًا (بلا حارس مرة واحدة)', () => {
  const env = loadOfflineStatus({});
  env.fireControllerChange();
  env.runTimers();
  assert.equal(env.reloads, 1);
  env.fireControllerChange();
  env.runTimers();
  assert.equal(env.reloads, 2);
});

test('م-14: أول تولٍّ بلا متحكم سابق لا يعيد التحميل؛ التحديث الحقيقي بعده يعيد', () => {
  const env = loadOfflineStatus({ hadController: false });
  env.fireControllerChange(); // clients.claim عند أول تثبيت
  env.runTimers();
  assert.equal(env.reloads, 0);
  env.fireControllerChange();
  env.runTimers();
  assert.equal(env.reloads, 1);
});
