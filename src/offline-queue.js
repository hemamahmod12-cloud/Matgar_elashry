/* طابور المبيعات Offline: idempotent، قابل لإعادة المحاولة؛ كمياته المعلّقة محجوزة محليًا من المتاح (ح-6).
   الترتيب (بند 7، إصلاح C): برقم تسلسل محلي متزايد (seq) يُسند
   عند الإدراج — لا بساعة الجهاز؛ سجلات قديمة بلا seq تُرتَّب
   بتاريخ إنشائها ثم معرّف العملية. تاريخ البيع المعروض يبقى
   وقت جهاز الكاشير (يُقصّ بساعة الخادم عند المزامنة)، والفاتورة
   تحمل createdAt من الخادم للتدقيق — الحدود في docs/OFFLINE-SYNC.md. */
(function (global) {
  'use strict';

  const DB_NAME = 'storeSystemDB_v1';
  const DB_VERSION = 2;
  const OUTBOX = 'outbox';
  const MAX_ATTEMPTS = 5;
  const STALE_SYNCING_MS = 5 * 60 * 1000;
  let dbPromise = null;

  // بند 7: أعلى seq شوهد في هذه الجلسة — ذاكرة فقط. قراءة كاملة
  // واحدة عند أول إدراج (لفحص المكرر + أساس التسلسل)، وبعدها
  // get واحد للمكرر + put؛ قراءة كاملة عند كل إدراج كانت ترفع
  // p95 الإدراج فوق 25ms مع نمو الطابور (اختبار الضغط).
  // تبويب آخر قد يدرج seq أعلى دون علمنا — التعادل يُكسر
  // بالتاريخ ثم المعرّف (حد موثّق في docs/OFFLINE-SYNC.md).
  let maxSeqSeen = null;

  // إصدار موحد 2 لكل فاتحي storeSystemDB_v1 (الشعار، التطبيق،
  // الطابور، شريط الاتصال) بترقية محروسة بـ objectStoreNames.contains:
  // اختلاف الإصدارات كان يغلق الاتصالات (connection closing ×13).
  function openDb() {
    if (dbPromise) return dbPromise;
    const promise = new Promise((resolve, reject) => {
      if (!global.indexedDB) return reject(new Error('indexeddb-unavailable'));
      const request = global.indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        if (!db.objectStoreNames.contains(OUTBOX)) {
          const store = db.createObjectStore(OUTBOX, { keyPath: 'clientOperationId' });
          store.createIndex('status', 'status', { unique: false });
          store.createIndex('createdAt', 'createdAt', { unique: false });
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        // إغلاق الاتصال (ترقية تبويب آخر/إغلاق قسري) يصفّر الوعد
        // المخزن بفحص الهوية، وإلا بقي وعد اتصال ميت للأبد وكل
        // عملية بعده ترمي InvalidStateError.
        const forget = () => { if (dbPromise === promise) dbPromise = null; };
        db.onclose = forget;
        db.onversionchange = () => { db.close(); forget(); };
        resolve(db);
      };
      request.onblocked = () => { if (dbPromise === promise) dbPromise = null; reject(new Error('indexeddb-blocked')); };
      request.onerror = () => { if (dbPromise === promise) dbPromise = null; reject(request.error || new Error('indexeddb-open-failed')); };
    });
    dbPromise = promise;
    return promise;
  }

  function isClosingError(error) {
    return !!error && (error.name === 'InvalidStateError'
      || /closing|connection.*closed|database.*closed/i.test(String(error.message || error)));
  }

  // غلاف معاملة: عند خطأ إغلاق يعيد الفتح ويحاول مرة واحدة فقط،
  // ولا يُسجَّل خطأ صحة إلا بعد فشل إعادة المحاولة نفسها.
  function withDb(operation) {
    return openDb().then(operation).catch(error => {
      if (!isClosingError(error)) throw error;
      dbPromise = null;
      return openDb().then(operation).catch(retryError => {
        if (typeof global.__matgarRecordHealthError === 'function') {
          global.__matgarRecordHealthError('طابور المبيعات دون اتصال',
            (retryError && retryError.message) || String(retryError));
        }
        throw retryError;
      });
    });
  }

  // ت-8: تطبيع سجل فاسد النوع عند القراءة — حالة مجهولة كانت
  // تُحسب «منتظرة» ولا تدخل pending() أبدًا فتعلق بصمت؛ الآن
  // تظهر فاشلة للمراجعة اليدوية. attempts/nextAttemptAt نصيان
  // رقميان يُقرآن بقيمتهما، والفاسد يُصفَّر فتستحق الفاتورة
  // المزامنة بدل الانتظار الأبدي. بلا حالة = معلّق قديم يبقى.
  const KNOWN_STATUSES = ['pending', 'syncing', 'failed', 'done', 'synced', 'completed'];
  function cleanCount(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
  }
  function cleanTime(value) {
    const number = Number(value);
    return Number.isFinite(number) && number > 0 ? number : 0;
  }
  function normalizeStatus(status) {
    if (status === null || status === undefined || status === '') return status;
    const text = String(status).trim().toLowerCase();
    return KNOWN_STATUSES.includes(text) ? text : 'failed';
  }
  // دفعة D: مبالغ/كميات قديمة بأرقام عربية («١٠٠») في حمولة
  // الطابور — Number عليها NaN فيصفّرها مسار المزامنة. تُقرأ
  // بقيمتها هنا مرة واحدة عند القراءة.
  function arabicNumber(value) {
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return value;
    const cleaned = value.trim()
      .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/٫/g, '.').replace(/٬/g, '');
    return /^-?(\d+\.?\d*|\.\d+)$/.test(cleaned) ? Number(cleaned) : value;
  }
  function normalizePayloadAmounts(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    const out = { ...payload };
    ['total', 'subtotal', 'discount', 'tax', 'deliveryFee', 'received',
      'cashReceived', 'change', 'walletBalance'].forEach(key => {
      if (key in out) out[key] = arabicNumber(out[key]);
    });
    if (Array.isArray(out.items)) {
      out.items = out.items.map(line => line && typeof line === 'object'
        ? { ...line, qty: arabicNumber(line.qty),
            price: arabicNumber(line.price),
            discount: arabicNumber(line.discount) } : line);
    }
    if (Array.isArray(out.paymentParts)) {
      out.paymentParts = out.paymentParts.map(part => part && typeof part === 'object'
        ? { ...part, amount: arabicNumber(part.amount) } : part);
    }
    return out;
  }
  function normalizeRecord(record) {
    if (!record || typeof record !== 'object') return record;
    let status = normalizeStatus(record.status);
    const attempts = cleanCount(record.attempts);
    const corrupt = status === 'failed' && record.status !== 'failed'
      && !(typeof record.status === 'string' && record.status.trim().toLowerCase() === 'failed');
    // 15: pending (أو بلا حالة) استنفدت محاولاتها >= MAX_ATTEMPTS
    // عالقة للأبد: pending() تستبعدها وزر الإحياء للفاشل فقط.
    // تحدث بانهيار الصفحة بعد كتابة syncing للمحاولة الخامسة ثم
    // استعادتها pending، أو بسجل قديم. تُقرأ فاشلة نهائية بسبب
    // ظاهر فتظهر حمراء وتُحيى يدويًا بتصفير attempts. syncing
    // الجارية لا تُمس هنا — راكدتها recoverStaleSyncing أسفل.
    const exhausted = attempts >= MAX_ATTEMPTS
      && (status === 'pending' || !status);
    if (exhausted) status = 'failed';
    return Object.assign({}, record, {
      payload: normalizePayloadAmounts(record.payload),
      status,
      attempts,
      // بند 7: seq فاسد/غائب = 0 (سجل قديم يُرتَّب بتاريخه).
      seq: cleanCount(record.seq),
      nextAttemptAt: exhausted ? 0 : cleanTime(record.nextAttemptAt),
      createdAt: cleanTime(record.createdAt),
      lastError: record.lastError
        || (corrupt ? 'corrupt-queue-record'
          : exhausted ? 'sync-attempts-exhausted' : record.lastError || null)
    });
  }

  function allRecords() {
    return withDb(db => new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX, 'readonly');
      const request = tx.objectStore(OUTBOX).getAll();
      request.onsuccess = () => resolve((request.result || []).map(normalizeRecord));
      request.onerror = () => reject(request.error || new Error('indexeddb-list-failed'));
    }));
  }

  function getRecord(clientOperationId) {
    return withDb(db => new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX, 'readonly');
      const request = tx.objectStore(OUTBOX).get(clientOperationId);
      request.onsuccess = () => resolve(request.result ? normalizeRecord(request.result) : null);
      request.onerror = () => reject(request.error || new Error('indexeddb-get-failed'));
    }));
  }

  function put(record) {
    return withDb(db => new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX, 'readwrite');
      tx.objectStore(OUTBOX).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error || new Error('indexeddb-write-failed'));
      tx.onabort = () => reject(tx.error || new Error('indexeddb-write-aborted'));
    }));
  }

  function putMany(records) {
    if (!records.length) return Promise.resolve(0);
    // كتابة جماعية قد تحمل seq أعلى — حدّث الذاكرة وإلا أعاد
    // الإدراج التالي seqًا أقل من موجود (انظر maxSeqSeen).
    if (maxSeqSeen !== null) {
      for (const record of records) {
        maxSeqSeen = Math.max(maxSeqSeen,
          Number(record.seq || 0) || 0, Number(record.createdAt || 0) || 0);
      }
    }
    return withDb(db => new Promise((resolve, reject) => {
      const tx = db.transaction(OUTBOX, 'readwrite');
      const store = tx.objectStore(OUTBOX);
      records.forEach(record => store.put(record));
      tx.oncomplete = () => resolve(records.length);
      tx.onerror = () => reject(tx.error || new Error('indexeddb-bulk-write-failed'));
      tx.onabort = () => reject(tx.error || new Error('indexeddb-bulk-write-aborted'));
    }));
  }

  // حالة «منتظرة» تعني لم تُزامَن بعد: معلّقة أو قيد الإرسال أو
  // بلا حالة أصلًا (سجل قديم من قبل إضافة حقل الحالة) — الفاشلة
  // نهائية وتحتاج تدخلًا يدويًا، والمجهولة فاشلة بعد التطبيع
  // (ت-8)، فلا تُحسب أيٌّ منهما معلّقة.
  function isWaitingStatus(status) {
    if (!status) return true;
    const text = String(status).trim().toLowerCase();
    return text === 'pending' || text === 'syncing';
  }

  const api = {
    // دفعة D: إدراج تبويبين في اللحظة نفسها كان يساوي seq
    // فينكسر الترتيب بالمعرّف العشوائي. قفل Web Locks (إن وُجد)
    // يسرّب الإدراج بين التبويبات؛ بلا دعم يبقى الحد الموثق.
    async enqueue(payload, options) {
      const locks = global.navigator && global.navigator.locks;
      if (locks && typeof locks.request === 'function') {
        return locks.request('matgar-offline-enqueue',
          () => api.enqueueInner(payload, options));
      }
      return api.enqueueInner(payload, options);
    },
    async enqueueInner(payload, options) {
      if (!payload || !payload.clientOperationId) throw new Error('invalid-payload');
      // بند 7: seq = الأعلى الموجود (seq أو تاريخ إنشاء قديم) + 1،
      // وبحد أدنى وقت الإدراج — فيبقى فوق كل سجل قديم حتى مع
      // ساعة جهاز متأخرة، وترتيب الإدراج ثابت مهما قُلبت الساعة
      // بعدها. تبويبان يدرجان في اللحظة نفسها قد يتساوى seq
      // فيكسر التعادلَ التاريخُ ثم المعرّف (حد موثّق).
      // الأساس من الذاكرة بعد أول إدراج (انظر maxSeqSeen أعلاه).
      let existing = null;
      let base = 0;
      if (maxSeqSeen === null) {
        const records = await allRecords();
        existing = records.find(item => item.clientOperationId === payload.clientOperationId);
        base = records.reduce((max, item) => Math.max(max,
          Number(item.seq || 0) || 0, Number(item.createdAt || 0) || 0), 0);
        maxSeqSeen = base;
      } else {
        existing = await getRecord(payload.clientOperationId);
        base = maxSeqSeen;
      }
      if (existing) return { ...existing, duplicate: true };
      const seq = Math.max(base + 1, Date.now());
      const saved = await put({
        clientOperationId: payload.clientOperationId,
        type: 'SALE',
        status: 'pending',
        createdAt: Date.now(),
        seq,
        attempts: 0,
        lastError: null,
        // م-5: بيع أُدرج بعد فشل شبكي يستحق بعد مهلة قصيرة لا
        // فورًا (الخادم توّا لم يردّ)؛ مؤقّت م-7 يوقظه.
        nextAttemptAt: cleanTime(options && options.nextAttemptAt),
        payload
      });
      maxSeqSeen = Math.max(maxSeqSeen, seq);
      return saved;
    },
    list() { return allRecords(); },
    pending() {
      const now = Date.now();
      return allRecords().then(items => items
        .filter(item => (item.status === 'pending' || !item.status) && Number(item.attempts || 0) < MAX_ATTEMPTS && Number(item.nextAttemptAt || 0) <= now)
        // بند 7: الترتيب بتسلسل الإدراج (seq) لا بساعة الجهاز؛
        // بلا seq (سجل قديم) بتاريخ الإنشاء، ثم معرّف العملية.
        .sort((a, b) => (Number(a.seq || a.createdAt || 0) - Number(b.seq || b.createdAt || 0))
          || (Number(a.createdAt || 0) - Number(b.createdAt || 0))
          || String(a.clientOperationId).localeCompare(String(b.clientOperationId))));
    },
    // عيب 34: العدّاد كان يحسب كل سجلات الطابور بما فيها failed
    // (فشل نهائي يحتاج تدخلًا يدويًا، لا مزامنة)؛ يُحسب الآن المنتظر
    // فقط — معلّق أو قيد إرسال أو بلا حالة (سجل قديم). list() يبقى
    // للعرض الكامل (بما فيه الفاشل في شاشة الكاشير).
    count() { return allRecords().then(items => items.filter(item => isWaitingStatus(item.status)).length); },
    // م-8: الفاشل (بما فيه المجهول المطبَّع فاشلًا — ت-8) له عدّاد
    // مستقل حتى يظهر أحمر في شريط الحالة بدل «متزامن» الأخضر.
    failedCount() { return allRecords().then(items => items.filter(item => item.status === 'failed').length); },
    isWaitingStatus,
    async update(clientOperationId, patch) {
      const item = await getRecord(clientOperationId);
      if (!item) return null;
      return put(Object.assign({}, item, patch, { updatedAt: Date.now() }));
    },
    remove(clientOperationId) {
      return withDb(db => new Promise((resolve, reject) => {
        const tx = db.transaction(OUTBOX, 'readwrite');
        tx.objectStore(OUTBOX).delete(clientOperationId);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('indexeddb-delete-failed'));
        tx.onabort = () => reject(tx.error || new Error('indexeddb-delete-aborted'));
      }));
    },
    async recoverStaleSyncing() {
      const cutoff = Date.now() - STALE_SYNCING_MS;
      const stale = (await allRecords()).filter(item => item.status === 'syncing' && Number(item.updatedAt || item.createdAt || 0) <= cutoff);
      await putMany(stale.map(item => Object.assign({}, item, {
        // 15: راكدة في محاولتها الأخيرة مستنفدة — فاشلة نهائية
        // تُحيى يدويًا، لا pending عالقة تستبعدها pending().
        status: Number(item.attempts || 0) >= MAX_ATTEMPTS ? 'failed' : 'pending',
        lastError: Number(item.attempts || 0) >= MAX_ATTEMPTS
          ? (item.lastError || 'sync-attempts-exhausted') : 'sync-interrupted',
        nextAttemptAt: 0, updatedAt: Date.now()
      })));
      return stale.length;
    },
    async requestBackgroundSync() {
      try {
        const registration = await navigator.serviceWorker?.ready;
        if (registration?.sync) await registration.sync.register('matgar-offline-sync');
      } catch (_) { /* fallback: مزامنة online من الصفحة */ }
    }
  };

  global.MatgarOfflineQueue = Object.freeze(api);
}(window));
