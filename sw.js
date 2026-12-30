const CACHE_NAME = 'matgar-elashry-shell-v116';
const CACHE_PREFIX = 'matgar-elashry-shell-';
// نواة لا تعمل المنصة بدونها: فشل تخزين أيٍّ منها يُفشل التثبيت كله
// فيبقى الـ SW القديم خادمًا بدل نسخة نصف مخزنة تفتح مكسورة أوفلاين.
const CORE_SHELL = [
  './index.html',
  './src/boot.min.js',
  './src/splash-logo.min.js',
  './style.min.css',
  './src/app.min.js',
  './src/cashier.min.js',
  './src/shared-utils.min.js',
  './src/data-schema.min.js',
  './src/collections-repository.min.js',
  './src/store-repository.min.js',
  './src/performance-metrics.min.js',
  './src/sale-calculator.min.js',
  './src/offline-queue.min.js',
  './src/offline-status.min.js',
  './src/thermal-print.min.js'
];
const SAME_ORIGIN_SHELL = [
  './',
  './manifest.json',
  './favicon.ico',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-192.png',
  './icon-maskable-512.png',
  // الخطوط العربية فقط في التخزين المسبق (واجهة عربية أساسًا، والأوزان
  // الأربعة مستخدمة فعلًا). ملفات اللاتينية تُخزَّن عند أول استخدام فعلي
  // لها عبر معالج fetch بالأسفل بدل تحميل 78KB إضافية عند التثبيت.
  './assets/fonts/ibm-plex-sans-arabic-400-arabic.woff2',
  './assets/fonts/ibm-plex-sans-arabic-500-arabic.woff2',
  './assets/fonts/ibm-plex-sans-arabic-600-arabic.woff2',
  './assets/fonts/ibm-plex-sans-arabic-700-arabic.woff2',
  // المساعد الذكاء الاصطناعي للمدير: المنصة تعمل بدونه، فتخزينه
  // أفضل جهد هنا لا في النواة — فشله لا يوقف التثبيت.
  './src/ai-assistant.min.js',
  // مكتبة xlsx (882KB) ليست في التخزين المسبق: تُحمَّل كسولًا عند أول
  // استيراد Excel فقط عبر ensureXlsx في app.js، ومعالج fetch بالأسفل
  // يخزّنها وقتها للمرة التالية — فالاستيراد الثاني يعمل أوفلاين،
  // والتثبيت الأول لا يدفع ثمنها. (كانت هنا قبلًا فدفعت ~31% زيادة
  // في التثبيت مقابل استيراد قد لا يحدث أبدًا.)
];
// سكربتات Firebase بإصدار ثابت في الرابط: تُخزَّن مسبقًا وتُقدَّم من
// الكاش أولًا في معالج fetch، وإلا كان تخزينها بلا فائدة أوفلاين.
// ت-9: هي من النواة لا أفضل-جهد — بلا Firebase لا دخول أوفلاين،
// ففشل تخزين عابر كان يترك نسخة جديدة بلا دخول حتى اتصال ناجح؛
// الآن يُفشل التثبيت فيبقى SW القديم بكاشه السليم خادمًا.
const THIRD_PARTY_SHELL = [
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-app-check-compat.js',
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore-compat.js',
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth-compat.js'
];

const NAVIGATION_TIMEOUT_MS = 4000;
// م-13: تنقّل قُدّم HTML مخزنًا (مهلة/خطأ) يجب أن يجرّ أصوله من
// نفس النسخة المخزنة، وإلا اختلط HTML قديم بـ JS/CSS جديدين قد
// لا يتفقان. العلم في ذاكرة الـ SW فقط (يكفي عمر تحميل الصفحة).
let cachedNavigationAt = 0;
const CACHED_NAVIGATION_ASSET_WINDOW_MS = 60000;

async function cacheRequest(cache, url, options) {
  const response = await fetch(url, { cache: 'reload', ...(options || {}) });
  // رد opaque (no-cors) لا يصلح لطلب crossorigin+SRI: المتصفح يرفضه
  // فيبقى firebase غير معرّف. gstatic يرسل ACAO:* فـ cors يعمل.
  if (!response.ok || response.type === 'opaque') {
    throw new Error(`precache failed: ${url} (${response.status}/${response.type})`);
  }
  await cache.put(url, response);
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    // النواة أولًا وبفشل صريح — وFirebase منها (ت-9)؛ الباقي أفضل
    // جهد حتى لا يمنع خط أو أيقونة تعذّرا تثبيت منصة تعمل.
    await Promise.all([
      ...CORE_SHELL.map(url => cacheRequest(cache, url)),
      ...THIRD_PARTY_SHELL.map(url => cacheRequest(cache, url, { mode: 'cors', credentials: 'omit' }))
    ]);
    const settled = await Promise.allSettled(
      SAME_ORIGIN_SHELL.map(url => cacheRequest(cache, url))
    );
    settled.filter(result => result.status === 'rejected')
      .forEach(result => console.warn('precache skipped:', result.reason));
    // دفعة 4: بلا skipWaiting هنا — النسخة الجديدة تنتظر أمرًا صريحًا
    // من الصفحة (رسالة SKIP_WAITING من زر «حدّث الآن») حتى لا تتولى
    // أثناء بيع مفتوح ولا يختلط كود قديم يعمل مع كاش جديد.
  })());
});

// زر «حدّث الآن» وحده يفعّل SW الجديد؛ أي رسالة أخرى تُتجاهل.
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

// ملفات runtime تُخزَّن عند أول استخدام لا في التخزين المسبق
// (xlsx كسولًا، والخطوط اللاتينية عند الحاجة): حذف الكاش القديم
// كان يمحوها فينكسر استيراد Excel أوفلاين بعد كل تحديث (م-14).
function isRuntimeAsset(url) {
  try {
    const { pathname } = new URL(url);
    return pathname.endsWith('/src/xlsx.full.min.js')
      || pathname.includes('/assets/fonts/');
  } catch (_) { return false; }
}

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    // كاشات منصتنا القديمة فقط؛ كاشات أي تطبيق آخر على نفس الأصل
    // ليست ملكنا ولا تُحذف.
    const keys = await caches.keys();
    const oldKeys = keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME);
    // م-14: رحّل ملفات runtime الغائبة عن الكاش الجديد قبل الحذف؛
    // أصول النواة لا تُرحَّل (القديمة منها قد لا تتفق مع الجديد).
    if (oldKeys.length) {
      const current = await caches.open(CACHE_NAME);
      for (const oldKey of oldKeys) {
        const old = await caches.open(oldKey);
        for (const request of await old.keys()) {
          if (!isRuntimeAsset(request.url)) continue;
          if (await current.match(request)) continue;
          const response = await old.match(request);
          if (response) await current.put(request, response);
        }
      }
    }
    await Promise.all(oldKeys.map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('sync', event => {
  if (event.tag !== 'matgar-offline-sync') return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    // بلا نافذة مفتوحة لا تُستهلك المزامنة صامتًا: الرفض يجعل
    // المتصفح يعيد المحاولة لاحقًا بدل ضياع الفاتورة حتى الفتح.
    if (!clients.length) throw new Error('no-client-for-offline-sync');
    clients.forEach(client => client.postMessage({ type: 'matgar-offline-sync' }));
  }));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // صفحات HTML: الشبكة أولًا حتى لا يظل المستخدم على نسخة قديمة بعد
  // النشر، لكن بمهلة: شبكة بطيئة لا تُعلّق الفتح إن وُجدت نسخة مخزنة،
  // وتحديث الكاش يكمل في الخلفية.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const network = fetch(request).then(async response => {
        // عيب 25: رد HTTP غير ناجح (500/404) كان يُعرض كما هو رغم
        // وجود نسخة مخزنة؛ رفضه هنا يحوّل المسار للكاش عبر catch أدناه.
        if (!response.ok) throw new Error(`navigation http ${response.status}`);
        await cache.put(request, response.clone());
        return response;
      });
      const cached = await cache.match(request) || await cache.match('./index.html');
      if (!cached) return network;
      let timer;
      const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(cached), NAVIGATION_TIMEOUT_MS); });
      try {
        const winner = await Promise.race([network, timeout]);
        // الفائز هو المخزن نفسه = HTML قديم؛ اربط الأصول به (م-13).
        cachedNavigationAt = winner === cached ? Date.now() : 0;
        return winner;
      } catch (_) {
        cachedNavigationAt = Date.now();
        return cached;
      } finally {
        clearTimeout(timer);
        event.waitUntil(network.catch(() => {}));
      }
    })());
    return;
  }

  // سكربتات Firebase الثابتة الإصدار: الكاش أولًا (تُخزَّن مسبقًا)،
  // والشبكة عند الغياب مع التخزين للمرة التالية.
  if (url.hostname === 'www.gstatic.com' && url.pathname.startsWith('/firebasejs/')) {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request, { ignoreSearch: true });
      // كاش قديم مسموم برد opaque: تجاهله واجلب cors طازجًا يستبدله.
      if (cached && cached.type !== 'opaque') return cached;
      const response = await fetch(request);
      if (response.ok && response.type !== 'opaque') {
        event.waitUntil(cache.put(request, response.clone()));
      }
      return response;
    })());
    return;
  }

  // لا نحتجز طلبات Firebase/Firestore أو أي كتابة سحابية داخل Service Worker.
  if (url.hostname.includes('googleapis.com') ||
      url.hostname.includes('gstatic.com') ||
      url.pathname.includes('/firestore') ||
      url.pathname.includes('/identitytoolkit')) return;

  // ملفات التطبيق (CSS/JS): الشبكة أولًا حتى تصل التحديثات فورًا بعد النشر
  // حتى لو لم يتغير sw.js نفسه، والكاش احتياطي عند انقطاع الاتصال.
  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    // م-13: HTML مخزن قيد التحميل — أصول JS/CSS من نفس النسخة
    // المخزنة أولًا حتى لا تختلط النسخ أثناء نشر جزئي/بطيء.
    if (cachedNavigationAt && Date.now() - cachedNavigationAt < CACHED_NAVIGATION_ASSET_WINDOW_MS
        && url.origin === self.location.origin && /\.(?:js|css)$/.test(url.pathname)) {
      const pinned = await cache.match(request);
      if (pinned) return pinned;
    }
    try {
      const response = await fetch(request);
      if (response.ok && url.origin === self.location.origin) {
        event.waitUntil(cache.put(request, response.clone()));
        return response;
      }
      // م-13: خطأ HTTP (404/500 أثناء نشر جزئي) لا يُعرض إن وُجدت
      // نسخة مخزنة سليمة — كرمي الشبكة تمامًا. بلا كاش يبقى الخطأ
      // الصريح كما هو.
      if (!response.ok) {
        const cached = await cache.match(request);
        if (cached) return cached;
      }
      return response;
    } catch (_) {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      // بديل HTML للتنقل فقط — إرجاعه لطلب JS/CSS كان يحوّل الخطأ
      // لخطأ تحليل غامض بدل فشل صريح.
      return cached || new Response('', { status: 504, statusText: 'offline' });
    }
  })());
});
