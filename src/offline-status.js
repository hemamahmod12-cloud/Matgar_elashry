/* شريط الاتصال وعدّاد الطلبات المعلقة (parked) — يعمل مع state.parked وIndexedDB الحاليين. */
(function (global) {
  'use strict';

  const DB_NAME = 'storeSystemDB_v1';
  const DB_VERSION = 2;
  const STORE_NAME = 'kv';

  function openDb() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) return reject(new Error('indexeddb-unavailable'));
      const request = global.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
        if (!db.objectStoreNames.contains('outbox')) {
          const outbox = db.createObjectStore('outbox', { keyPath: 'clientOperationId' });
          outbox.createIndex('status', 'status', { unique: false });
          outbox.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // تبويب آخر يرقّي الإصدار: أغلق بدل منع الترقية.
        db.onversionchange = () => db.close();
        resolve(db);
      };
      request.onerror = () => reject(request.error || new Error('indexeddb-open-failed'));
    });
  }

  function readLocal(key) {
    // اتصال لكل قراءة يُغلق بعدها: تركه مفتوحًا كان يمنع ترقية
    // الإصدار ويغلق اتصالات غيره (connection closing).
    return openDb().then(db => new Promise((resolve, reject) => {
      const done = (fn, value) => { try { db.close(); } catch (_) {} fn(value); };
      let transaction;
      try { transaction = db.transaction(STORE_NAME, 'readonly'); }
      catch (error) { done(reject, error); return; }
      const request = transaction.objectStore(STORE_NAME).get(key);
      request.onsuccess = () => done(resolve, request.result == null ? null : request.result);
      request.onerror = () => done(reject, request.error || new Error('indexeddb-read-failed'));
    }));
  }

  function parseArray(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== 'string') return [];
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }

  async function pendingCount() {
    // المحذوفة ناعمًا تبقى في الحالة حتى إعادة التحميل — العدّاد
    // يحسب الظاهرة فقط كقائمة المعلقة حرفيًا.
    const visible = list => list.filter(item => item && !item.deleted).length;
    if (global.MatgarAppState && Array.isArray(global.MatgarAppState.parked)) {
      return visible(global.MatgarAppState.parked);
    }
    try {
      return visible(parseArray(await readLocal('parked')));
    } catch (_) {
      return 0;
    }
  }

  function connectionText(online) {
    return online ? 'متصل بالإنترنت' : 'وضع العمل بدون إنترنت';
  }

  async function refresh() {
    const bar = document.getElementById('offlineStatusBar');
    const text = document.getElementById('connectionText');
    const count = document.getElementById('pendingInvoicesCount');
    const salesCount = document.getElementById('offlineSalesCount');
    const sync = document.getElementById('lastSyncText');
    if (!bar || !text || !count) return;

    const online = global.navigator.onLine;
    const demo = global.__MATGAR_DEMO_MODE__ === true;
    bar.classList.toggle('is-online', online);
    bar.classList.toggle('is-offline', !online);
    text.textContent = demo ? 'وضع تجريبي — بلا اتصال ببيانات المحل' : connectionText(online);
    const total = await pendingCount();
    count.textContent = String(total);
    count.setAttribute('aria-label', `${total} طلبات معلقة`);
    if (salesCount && !demo && global.MatgarOfflineQueue) {
      const queued = await global.MatgarOfflineQueue.count().catch(() => 0);
      salesCount.hidden = queued === 0;
      salesCount.textContent = `مبيعات تحتاج مزامنة: ${queued}`;
    }
    if (sync && demo) {
      sync.textContent = 'البيع التجريبي في الذاكرة فقط';
    } else if (sync) {
      sync.textContent = `آخر فحص: ${new Date().toLocaleTimeString('ar-EG', {
        hour: '2-digit', minute: '2-digit'
      })}`;
    }
  }

  function init() {
    global.refreshOfflineStatus = refresh;
    global.addEventListener('online', refresh);
    global.addEventListener('offline', refresh);
    global.addEventListener('parked-invoices-changed', refresh);
    global.addEventListener('offline-queue-changed', refresh);
    const button = document.getElementById('pendingInvoicesButton');
    button?.addEventListener('click', () => {
      // قسم المعلقة داخل شاشة الكاشير: من أي شاشة أخرى انتقل
      // إليها أولًا، وإلا كان الضغط بلا أي أثر مرئي.
      const cashierNav = document.querySelector('nav.tabbar button[data-view="cashier"]');
      if (cashierNav && !cashierNav.classList.contains('active')) cashierNav.click();
      document.getElementById('parkedSection')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
    refresh();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
}(window));

// التسجيل هنا بعد تعريف التطبيق لا يعتمد على Firebase ولا يمنع تحميل الصفحة Offline.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' })
      .then(registration => registration.update().catch(() => {}))
      .catch(error => {
        console.warn('تعذر تسجيل Service Worker:', error);
        if (window.__matgarRecordHealthError) {
          window.__matgarRecordHealthError('Service Worker', (error && error.message) || String(error));
        }
      });
  }, { once: true });
  // نسخة جديدة تتولى التحكم (skipWaiting) تعني كودًا جديدًا منشورًا:
  // إعادة تحميل واحدة لكل جلسة تبويب حتى لا يظل المستخدم على نسخة
  // قديمة دون أن يضغط تحديثًا يدويًا، وبلا حلقة إعادة تحميل.
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    try {
      if (sessionStorage.getItem('matgar-sw-controller-reload') === '1') return;
      sessionStorage.setItem('matgar-sw-controller-reload', '1');
    } catch (_e) { /* تخزين الجلسة غير متاح: لا إعادة تحميل */ return; }
    window.location.reload();
  });
}
