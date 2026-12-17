const CACHE_NAME = 'matgar-elashry-shell-v19';
const SAME_ORIGIN_SHELL = [
  './',
  './index.html',
  './manifest.json',
  './favicon.ico',
  './apple-touch-icon.png',
  './icon-192.png',
  './icon-512.png',
  './style.css',
  './desktop-layout-fix.css',
  './dark-theme.css',
  './category-filter-patch.js',
  './assets/fonts/ibm-plex-sans-arabic-400-arabic.woff2',
  './assets/fonts/ibm-plex-sans-arabic-400-latin.woff2',
  './assets/fonts/ibm-plex-sans-arabic-500-arabic.woff2',
  './assets/fonts/ibm-plex-sans-arabic-500-latin.woff2',
  './assets/fonts/ibm-plex-sans-arabic-600-arabic.woff2',
  './assets/fonts/ibm-plex-sans-arabic-600-latin.woff2',
  './assets/fonts/ibm-plex-sans-arabic-700-arabic.woff2',
  './assets/fonts/ibm-plex-sans-arabic-700-latin.woff2',
  './src/app.js',
  './src/cashier.js',
  './src/shared-utils.js',
  './src/performance-metrics.js',
  './src/sale-calculator.js',
  './src/store-repository.js',
  './src/collections-repository.js',
  './src/offline-queue.js',
  './src/offline-status.js'
];
const THIRD_PARTY_SHELL = [
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-app-compat.js',
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore-compat.js',
  'https://www.gstatic.com/firebasejs/10.7.1/firebase-auth-compat.js'
];

async function cacheRequest(cache, url, options) {
  try {
    const response = await fetch(url, options);
    if (response.ok || response.type === 'opaque') await cache.put(url, response);
  } catch (_) {
    // يبقى التطبيق قابلًا للتثبيت حتى إذا تعذر تحميل مورد خارجي أثناء أول زيارة.
  }
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await Promise.all(SAME_ORIGIN_SHELL.map(url => cacheRequest(cache, url)));
    await Promise.all(THIRD_PARTY_SHELL.map(url => cacheRequest(cache, url, { mode: 'no-cors' })));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener('sync', event => {
  if (event.tag !== 'matgar-offline-sync') return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    clients.forEach(client => client.postMessage({ type: 'matgar-offline-sync' }));
  }));
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // صفحات HTML تُحدّث من الشبكة أولًا حتى لا يظل المستخدم على نسخة قديمة بعد النشر.
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response.ok) {
          const cache = await caches.open(CACHE_NAME);
          await cache.put(request, response.clone());
        }
        return response;
      } catch (_) {
        return caches.match(request).then(cached => cached || caches.match('./index.html'));
      }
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
    try {
      const response = await fetch(request);
      if (response.ok && url.origin === self.location.origin) {
        const cache = await caches.open(CACHE_NAME);
        cache.put(request, response.clone());
      }
      return response;
    } catch (_) {
      const cached = await caches.match(request);
      return cached || caches.match('./index.html');
    }
  })());
});
