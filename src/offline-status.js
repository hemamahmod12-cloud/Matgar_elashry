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

  // حالة الشريط: متزامن (أخضر)، أوفلاين (رمادي)، عمليات معلّقة
  // (برتقالي مع العدد)، وفاشلة (أحمر بعددها — م-8) تتقدم على
  // الأخضر والبرتقالي وتظهر حتى أوفلاين، فلا اطمئنان كاذب.
  // د-14: «متصل — متزامن» لا تُقال بلا مزامنة ناجحة فعلية:
  // lastSyncMs معروف (حتى صفر = لم تتم مزامنة بعد) يفرض الصدق؛
  // غياب المعامل (مستدعٍ قديم/اختبار) يبقي السلوك القديم.
  // دالة نقية قابلة للاختبار لوحدها.
  function syncBarState({ online, queued, failed, lastSyncMs, nowMs }) {
    const waiting = Math.max(0, Math.floor(Number(queued) || 0));
    const broken = Math.max(0, Math.floor(Number(failed) || 0));
    if (broken > 0) {
      const head = online ? 'متصل' : 'بدون إنترنت';
      return {
        cls: 'is-failed',
        text: waiting > 0
          ? `${head} — ${broken} فاتورة فاشلة تحتاج مراجعة و${waiting} بانتظار المزامنة`
          : `${head} — ${broken} فاتورة فاشلة تحتاج مراجعة في مركز المزامنة`
      };
    }
    if (!online) return { cls: 'is-offline', text: 'وضع العمل بدون إنترنت' };
    if (waiting > 0) return { cls: 'is-pending', text: `متصل — ${waiting} عمليات بانتظار المزامنة` };
    if (lastSyncMs !== undefined) {
      const last = Number(lastSyncMs) || 0;
      if (!last) return { cls: 'is-pending', text: 'متصل — لم تتم مزامنة ناجحة بعد في هذه الجلسة' };
      const now = Number(nowMs) || Date.now();
      if (now - last > 10 * 60 * 1000) {
        return { cls: 'is-pending', text: `متصل — آخر مزامنة ناجحة ${formatSyncTime(last)} — قد تكون البيانات قديمة` };
      }
    }
    return { cls: 'is-online', text: 'متصل — متزامن' };
  }

  function formatSyncTime(ms) {
    try {
      if (global.MatgarUtils && typeof global.MatgarUtils.formatDateShort === 'function') {
        return global.MatgarUtils.formatDateShort(ms);
      }
    } catch (_) {}
    try {
      return new Date(ms).toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    } catch (_) { return ''; }
  }

  function readLastSyncMs() {
    try {
      const store = global.localStorage;
      if (!store || typeof store.getItem !== 'function') return 0;
      return Number(store.getItem('matgar-last-cloud-sync-v1') || 0) || 0;
    } catch (_) { return 0; }
  }

  async function refresh() {
    const bar = document.getElementById('offlineStatusBar');
    const text = document.getElementById('connectionText');
    const count = document.getElementById('pendingInvoicesCount');
    const salesCount = document.getElementById('offlineSalesCount');
    const sync = document.getElementById('lastSyncText');
    if (!bar || !text || !count) return;

    const online = global.navigator.onLine;
    const queued = (global.MatgarOfflineQueue)
      ? await global.MatgarOfflineQueue.count().catch(() => 0)
      : 0;
    const failed = (global.MatgarOfflineQueue
      && typeof global.MatgarOfflineQueue.failedCount === 'function')
      ? await global.MatgarOfflineQueue.failedCount().catch(() => 0)
      : 0;
    // د-14: آخر مزامنة ناجحة فعلية من ختم التطبيق، لا «آخر فحص».
    const lastSyncMs = readLastSyncMs();
    const state = syncBarState({ online, queued, failed, lastSyncMs });
    bar.classList.toggle('is-online', state.cls === 'is-online');
    bar.classList.toggle('is-offline', state.cls === 'is-offline');
    bar.classList.toggle('is-pending', state.cls === 'is-pending');
    bar.classList.toggle('is-failed', state.cls === 'is-failed');
    text.textContent = state.text;
    const total = await pendingCount();
    count.textContent = String(total);
    count.setAttribute('aria-label', `${total} طلبات معلقة`);
    if (salesCount) {
      salesCount.hidden = (queued === 0 && failed === 0);
      salesCount.textContent = failed > 0
        ? `مبيعات فاشلة: ${failed}${queued > 0 ? ` · تحتاج مزامنة: ${queued}` : ''}`
        : `مبيعات تحتاج مزامنة: ${queued}`;
    }
    if (sync) {
      // د-14: «آخر فحص» كان يوحي بمزامنة لم تحدث — النص الآن
      // آخر مزامنة ناجحة فعلًا أو الإقرار بعدم حدوثها.
      sync.textContent = lastSyncMs
        ? `آخر مزامنة ناجحة: ${formatSyncTime(lastSyncMs)}`
        : 'لم تتم مزامنة ناجحة بعد';
    }
  }

  function init() {
    global.refreshOfflineStatus = refresh;
    global.MatgarSyncBarState = syncBarState;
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
    // بند 5 (إصلاح C): شارة «مبيعات فاشلة» في الشريط كانت نصًا
    // بلا زر — الضغط عليها يفتح مركز المزامنة حيث الإلغاء
    // النهائي للمدير بسبب وتدقيق؛ بلا وحدة كاشير محمّلة لا شيء.
    const salesCountEl = document.getElementById('offlineSalesCount');
    if (salesCountEl) {
      // style قد تغيب في محاكاة اختبار بعنصر أدنى — الحارس يمنع كسر init كله.
      if (salesCountEl.style) salesCountEl.style.cursor = 'pointer';
      salesCountEl.setAttribute('role', 'button');
      salesCountEl.setAttribute('title', 'فتح مركز المزامنة — مراجعة الفواتير الفاشلة أو المعلقة');
      salesCountEl.addEventListener('click', () => {
        global.dispatchEvent(new CustomEvent('matgar:open-offline-sync-center'));
      });
    }
    // زر المزامنة اليدوية: يطلب المزامنة من وحدة الكاشير (صاحبة
    // مسار الإرسال) ولا يبيع ولا يوقف البيع أثناءها؛ النتيجة تظهر
    // برسالة واضحة من هناك. الزر يُعطَّل أثناء المزامنة فقط.
    const syncBtn = document.getElementById('syncNowButton');
    const syncBtnLabel = '↻ زامن دلوقتي';
    let syncing = false;
    let syncTimer = null;
    const restoreSyncBtn = () => {
      syncing = false;
      if (syncTimer) { clearTimeout(syncTimer); syncTimer = null; }
      if (!syncBtn) return;
      syncBtn.disabled = false;
      syncBtn.textContent = syncBtnLabel;
    };
    syncBtn?.addEventListener('click', () => {
      if (syncing) return;
      if (!global.navigator.onLine) {
        const sync = document.getElementById('lastSyncText');
        if (sync) sync.textContent = 'لا يوجد اتصال بالإنترنت حاليًا';
        return;
      }
      syncing = true;
      syncBtn.disabled = true;
      syncBtn.textContent = 'جارٍ المزامنة...';
      global.dispatchEvent(new CustomEvent('matgar:manual-sync-request'));
      // أمان: إن لم يصل الطلب لوحدة الكاشير (لم تُحمَّل) يُستعاد الزر.
      syncTimer = setTimeout(restoreSyncBtn, 120000);
      if (typeof syncTimer.unref === 'function') syncTimer.unref();
    });
    global.addEventListener('matgar:manual-sync-done', () => { restoreSyncBtn(); refresh(); });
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
      .then(registration => {
        swRegistration = registration;
        if (registration.waiting) swUpdateBannerShow();
        if (typeof registration.addEventListener === 'function') {
          registration.addEventListener('updatefound', swUpdateOnFound);
        }
        return registration.update().catch(() => {});
      })
      .catch(error => {
        console.warn('تعذر تسجيل Service Worker:', error);
        if (window.__matgarRecordHealthError) {
          window.__matgarRecordHealthError('Service Worker', (error && error.message) || String(error));
        }
      });
  }, { once: true });
  // نسخة جديدة تتولى التحكم (skipWaiting) تعني كودًا جديدًا منشورًا:
  // إعادة تحميل حتى لا يظل المستخدم على نسخة قديمة دون تحديث يدوي.
  // م-14: (أ) أول تولٍّ عند التثبيت الأول (clients.claim بلا متحكم
  // سابق) ليس تحديثًا فلا إعادة؛ (ب) الإعادة تُؤجل ما دامت سلة
  // مفتوحة أو مودال مفتوحًا حتى لا تضيع سلة بيع في الذاكرة؛
  // (ج) بلا حارس «مرة لكل تبويب» — تحديث ثانٍ في نفس التبويب
  // يستحق إعادة أيضًا، والحلقة مستحيلة لأن المتحكم بعد الإعادة
  // هو نفسه فلا حدث جديد.
  let hadController = !!navigator.serviceWorker.controller;
  let reloadPending = false;
  const swReloadBusy = () => {
    try {
      if (typeof window.__matgarCartCount === 'function'
          && window.__matgarCartCount() > 0) return true;
    } catch (_e) { /* عدّاد غير متاح: لا يمنع الإعادة */ }
    const modal = document.getElementById('modalBack');
    return !!(modal && modal.classList && modal.classList.contains('open'));
  };
  const reloadWhenIdle = () => {
    if (swReloadBusy()) { setTimeout(reloadWhenIdle, 3000); return; }
    reloadPending = false;
    window.location.reload();
  };
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; }
    if (reloadPending) return; // إعادة مجدولة أصلًا تلتقط الأحدث
    reloadPending = true;
    reloadWhenIdle();
  });

  // دفعة 4 — تحديث تلقائي ببانر: فحص دوري كل 30 دقيقة + عند عودة
  // التبويب للواجهة أو عودة الاتصال؛ نسخة جديدة = بانر «فيه تحديث
  // جديد» بزر واحد «حدّث الآن». الزر لا يفعّل التحديث وطابور أوفلاين
  // معلّق: يحذّر ويطلب المزامنة أولًا ولا يفقد بيعًا. التفعيل برسالة
  // SKIP_WAITING فيمسح SW الجديد الكاش القديم (activate) وتعيد
  // controllerchange التحميل مرة واحدة عند الخمول.
  const SW_UPDATE_CHECK_MS = 30 * 60 * 1000;
  let swRegistration = null;
  let swUpdateBanner = null;
  let swUpdateBannerText = null;
  let swUpdateBannerBtn = null;
  let swUpdateApplying = false;
  let swUpdateWaitingSync = false;
  const swUpdateQueueCount = () => {
    const queue = window.MatgarOfflineQueue;
    if (!queue || typeof queue.count !== 'function') return Promise.resolve(0);
    return queue.count().catch(() => -1); // ‎-1: تعذّرت القراءة — لا تحديث قبل التأكد
  };
  const swUpdateBannerShow = () => {
    if (swUpdateBanner) { swUpdateBanner.hidden = false; return; }
    if (typeof document.createElement !== 'function') return;
    const bar = document.createElement('div');
    bar.id = 'swUpdateBanner';
    bar.setAttribute('role', 'status');
    bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:9999;display:flex;gap:10px;align-items:center;justify-content:center;padding:10px 12px;background:#1e7a34;color:#fff;font-size:14px;';
    const text = document.createElement('span');
    text.id = 'swUpdateBannerText';
    text.textContent = 'فيه تحديث جديد للمنصة';
    const btn = document.createElement('button');
    btn.id = 'swUpdateNowBtn';
    btn.type = 'button';
    btn.textContent = 'حدّث الآن';
    btn.style.cssText = 'background:#fff;color:#1e7a34;border:0;border-radius:8px;padding:8px 16px;font-weight:700;cursor:pointer;';
    btn.addEventListener('click', swUpdateApply);
    bar.appendChild(text);
    bar.appendChild(btn);
    (document.body || document.documentElement).appendChild(bar);
    swUpdateBanner = bar; swUpdateBannerText = text; swUpdateBannerBtn = btn;
  };
  const swUpdateWarn = text => {
    swUpdateBannerShow();
    if (swUpdateBannerText) swUpdateBannerText.textContent = text;
  };
  async function swUpdateApply() {
    if (swUpdateApplying || !swRegistration) return;
    const pending = await swUpdateQueueCount();
    if (pending !== 0) {
      swUpdateWarn(pending > 0
        ? `فيه ${pending} عمليات بانتظار المزامنة — زامن الأول وبعدها حدّث`
        : 'تعذّر فحص طابور المزامنة — زامن الأول وبعدها حدّث');
      window.dispatchEvent(new CustomEvent('matgar:manual-sync-request'));
      swUpdateWaitingSync = true;
      return;
    }
    swUpdateApplying = true;
    if (swUpdateBannerBtn) { swUpdateBannerBtn.disabled = true; swUpdateBannerBtn.textContent = 'جارٍ التحديث…'; }
    const waiting = swRegistration.waiting;
    if (waiting && typeof waiting.postMessage === 'function') {
      waiting.postMessage({ type: 'SKIP_WAITING' });
      // أمان: إن لم يحدث التفعيل خلال 15 ثانية أعد الزر ولا تعيد
      // التحميل قسرًا — التفعيل الناجح يُبطل الانتظار فلا يمسه المؤقّت.
      setTimeout(() => {
        if (!swUpdateApplying || !swRegistration.waiting) return;
        swUpdateApplying = false;
        if (swUpdateBannerBtn) { swUpdateBannerBtn.disabled = false; swUpdateBannerBtn.textContent = 'حدّث الآن'; }
        swUpdateWarn('تعذّر التحديث — تحقق من الاتصال وحاول مرة أخرى');
      }, 15000);
    } else {
      reloadWhenIdle();
    }
  }
  const swUpdateCheck = () => {
    if (!swRegistration) return;
    if (swRegistration.waiting) swUpdateBannerShow();
    swRegistration.update().catch(() => {});
  };
  const swUpdateOnFound = () => {
    const installing = swRegistration && swRegistration.installing;
    if (!installing) { if (swRegistration && swRegistration.waiting) swUpdateBannerShow(); return; }
    installing.addEventListener('statechange', () => {
      if (installing.state === 'installed' && swRegistration.waiting) swUpdateBannerShow();
    });
  };
  if (typeof setInterval === 'function') {
    const updateTimer = setInterval(swUpdateCheck, SW_UPDATE_CHECK_MS);
    if (updateTimer && typeof updateTimer.unref === 'function') updateTimer.unref();
  }
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') swUpdateCheck();
    });
  }
  if (typeof window.addEventListener === 'function') {
    window.addEventListener('online', swUpdateCheck);
    window.addEventListener('matgar:manual-sync-done', async () => {
      if (!swUpdateWaitingSync || !swUpdateBanner) return;
      swUpdateWaitingSync = false;
      const pending = await swUpdateQueueCount();
      if (pending === 0) swUpdateWarn('فيه تحديث جديد للمنصة');
      else if (pending > 0) swUpdateWarn(`فيه ${pending} عمليات بانتظار المزامنة — زامن الأول وبعدها حدّث`);
    });
  }
}
