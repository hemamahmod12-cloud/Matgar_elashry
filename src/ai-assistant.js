/* ===== المساعد الذكاء الاصطناعي (للمدير والكاشير) =====
   المدير يسأل عن المبيعات والمخزون والأخطاء، والكاشير يسأل عن
   المنيو والأسعار والتوفر وطريقة الاستخدام — كل دور بسياقه
   الخاص. الرد من نموذج Gemini المجاني بسياق ملخص من بيانات
   المنصة نفسها. المفتاح يدخّله المدير بنفسه من الإعدادات
   ويُحفظ في المنصة (مستند adminSecrets/aiKey) مع
   نسخة محلية على الجهاز للاستخدام دون اتصال — لا يُكتب في الكود
   أبدًا ولا يُرسل إلا إلى Google في ترويسة الطلب.
   حدود صريحة: الخطة المجانية محدودة الطلبات يوميًا، وGoogle قد
   تستخدم محتوى الخطة المجانية لتحسين منتجاتها — لذلك السياق
   المرسل ملخص أرقام وأسماء أصناف وأسعار بيعها — وتكاليفها في
   سياق المدير فقط إن فعّل المدير إرسالها صراحة (الافتراضي لا
   تُرسل)، بلا بيانات عملاء؛ وسياق الكاشير بلا
   تكاليف ولا إجماليات مالية.
   حد استخدام محلي (بند 1، إصلاح C): 20 سؤالًا لكل مستخدم في
   اليوم (حد الخطة المجانية التقريبي) — عند بلوغه رسالة عربية
   واضحة بلا نداء للنموذج. ومقارنة بصمة المفتاحين: إن تغيّر مفتاح السحابة
   (تدوير) يستبدل المحلي على كل جهاز، فلا يبقى مفتاح قديم ملغى
   يعمل محليًا بعد تدويره، وإلغاؤه سحابيًا يمسح النسخة المحلية
   التي جاءت منه. علامة البصمة المحفوظة تثبت أن النسخة المحلية
   من السحابة (م-22) — بلا أي جزء من المفتاح نفسه — ولا تُثبت
   إلا بعد تأكيد الحفظ السحابي؛ فشل الحفظ يترك المفتاح محليًا
   فقط بلا علامة فلا يمسحه فراغ السحابة (بند 1).
   المساعد يقترح وينفذ بموافقة المدير الصريحة فقط (2026-12-23):
   أسئلة الاقتراح من خبرة عامة + بيانات المحل منفصلين، وأسئلة
   الأرقام من البيانات فقط بلا اختراع، وأي إجراء مقترح لا يُنفذ
   إلا بضغطة تأكيد من المدير داخل المنصة.
   المفتاح: المدير يدخله مرة واحدة ويُحفظ في مستند
   adminSecrets/aiKey، وكل موظف مسجل يقرأه ليعمل المساعد للكل
   (قرار المالك 2026-12-24)، مع نسخة محلية دون اتصال.
   تكاليف الشراء (بند 3، إصلاح C): الافتراضي استبعادها من سياق
   المدير تمامًا — لا تُرسل إلى Google إلا إن فعّل المدير ذلك
   صراحة من الإعدادات (settings.assistantIncludeCosts === true)؛
   إعدادات قديمة بلا الحقل تُعامل كمستبعَدة. */
(function (global) {
  'use strict';

  const KEY_STORAGE = 'matgar-gemini-key-v1';
  const KEY_META_STORAGE = 'matgar-gemini-key-meta-v1';
  const USAGE_STORAGE = 'matgar-gemini-usage-v1';
  // حد الخطة المجانية التقريبي: 20 سؤالًا لكل مستخدم في اليوم.
  const AI_DAILY_LIMIT = 20;
  const CLOUD_KEY_DOC = 'aiKey';
  // أسماء النماذج (2026-12-23، بعد تحقق حي): gemini-2.0-flash أُغلق
  // 2026-06-01، وgemini-2.5-flash مغلق أمام المستخدمين الجدد —
  // رسالة 404 من Google نفسها تسمّي gemini-3.5-flash-lite بديلًا.
  const MODEL = 'gemini-3.5-flash-lite';
  const FALLBACK_MODEL = 'gemini-3.6-flash';
  const ENDPOINT_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
  const TIMEOUT_MS = 30000;
  // مهلة انتظار السحابة عند وجود مفتاح محلي (م-23، بند 3):
  // 750ms تغطي رحلة شبكة بطيئة (~500ms) فيُحترم التدوير/
  // الإلغاء في أول سؤال بدل تسليم الملغى ثم مسحه، وتبقى دون
  // ثانية فيقرأ المفتاح الصالح سريعًا رغم سحابة بطيئة جدًا.
  // إلغاء أبطأ من المهلة يسلَّم مرة ثم يُمسح بالخلفية —
  // انتظار السحابة دائمًا كان سيكسر القراءة السريعة.
  const CLOUD_GRACE_MS = 750;

  /* ---------- المفتاح: محلي أولًا، وسحابة المدير عند غيابه ----------
     المخزن السحابي يُحقن من app.js عند دخول أي موظف، ويُسحب عند الخروج؛ بلا حقن يعمل المساعد محليًا
     فقط. كل فشل سحابي يفشل بهدوء — لا رمي ولا تعليق — والرسالة
     للمستخدم هي رسالة «لا مفتاح» العربية المعتادة. المفتاح لا
     يظهر في أي رسالة أو سجل أبدًا؛ القيمة تُمرَّر فقط لا تُطبع. */
  let cloudStore = null;
  function setCloudKeyStore(store) {
    cloudStore = (store && typeof store === 'object') ? store : null;
  }
  function resolveCloud(options) {
    const opts = options || {};
    const store = opts.cloud || cloudStore;
    return (store && typeof store === 'object') ? store : null;
  }
  function defaultStorage() {
    try { return global.localStorage || null; } catch (_e) { return null; }
  }
  function getKey(storage) {
    const store = storage || defaultStorage();
    if (!store) return '';
    try { return String(store.getItem(KEY_STORAGE) || '').trim(); }
    catch (_e) { return ''; }
  }
  // بصمة المفتاح (FNV-1a 32-bit): مقارنة هوية فقط — تميّز
  // مفتاحًا مدوَّرًا عن القديم بلا تخزين أي جزء من المفتاح.
  function keyFingerprint(key) {
    const text = String(key || '');
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) {
      hash ^= text.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return ('0000000' + hash.toString(16)).slice(-8);
  }
  // علامة مصدر النسخة المحلية: وجودها يعني أن المفتاح المحلي
  // جاء من السحابة، فينتشر إليه إلغاؤها (م-22). مفتاح محلي
  // قديم بلا علامة لا يُمسح عند فراغ السحابة.
  function getKeyMeta(storage) {
    const store = storage || defaultStorage();
    if (!store) return null;
    try {
      const parsed = JSON.parse(store.getItem(KEY_META_STORAGE) || 'null');
      return parsed && typeof parsed === 'object' && typeof parsed.fp === 'string'
        ? { fp: parsed.fp } : null;
    } catch (_e) { return null; }
  }
  function saveKeyMeta(storage, fp) {
    const store = storage || defaultStorage();
    if (!store) return false;
    try { store.setItem(KEY_META_STORAGE, JSON.stringify({ fp })); return true; }
    catch (_e) { return false; }
  }
  function clearKeyMeta(storage) {
    const store = storage || defaultStorage();
    if (!store) return false;
    try { store.removeItem(KEY_META_STORAGE); return true; } catch (_e) { return false; }
  }

  /* ---------- حد الاستخدام اليومي لكل مستخدم ----------
     عدّاد محلي في localStorage: { day: 'YYYY-MM-DD',
     users: { u1: 20, u2: 1 } } — عدّاد مستقل لكل مستخدم في
     اليوم نفسه، فتبديل المستخدم على جهاز مشترك لا يستبدل
     عدّاد غيره (بند 2). سجل قديم بصيغة المستخدم الواحد
     {userId, day, count} يُهاجَر كما هو عند قراءته؛ وسجل
     فاسد/قديم يُقرأ صفرًا. يُحسب النداء الواحد للنموذج مرة
     واحدة مهما جرّب النموذج البديل؛ وبلا userId يُحسب على
     «guest» مشتركًا — المتصل يمرّر معرّف المستخدم. */
  // يوم الاستخدام بتوقيت القاهرة (المرحلة 3-1): يوم المحل لا يوم
  // جهاز المستخدم — عدّاد «اليوم» لا يتبدل منتصف ليل جهاز في أمريكا.
  function dayKey(nowMs) {
    const value = num(nowMs) || Date.now();
    try {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit'
      }).format(new Date(value));
    } catch (_) {
      const date = new Date(value);
      const pad = v => String(v).padStart(2, '0');
      return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
    }
  }
  function cleanUsageCount(value) {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  }
  function readUsage(storage) {
    const store = storage || defaultStorage();
    if (!store) return null;
    let parsed;
    try { parsed = JSON.parse(store.getItem(USAGE_STORAGE) || 'null'); }
    catch (_e) { return null; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const day = String(parsed.day || '');
    if (parsed.users && typeof parsed.users === 'object' && !Array.isArray(parsed.users)) {
      const users = {};
      for (const [userId, count] of Object.entries(parsed.users)) {
        const clean = cleanUsageCount(count);
        if (clean > 0) users[String(userId)] = clean;
      }
      return { day, users };
    }
    // سجل قديم بصيغة المستخدم الواحد: يُهاجَر لمستخدمه كما هو.
    const legacy = cleanUsageCount(parsed.count);
    const legacyId = String(parsed.userId || 'guest');
    return { day, users: legacy > 0 ? { [legacyId]: legacy } : {} };
  }
  function getDailyUsage(userId, nowMs, storage) {
    const usage = readUsage(storage);
    if (!usage) return 0;
    if (usage.day !== dayKey(nowMs)) return 0;
    return usage.users[String(userId || 'guest')] || 0;
  }
  function recordUsage(userId, nowMs, storage) {
    const store = storage || defaultStorage();
    if (!store) return 0;
    const day = dayKey(nowMs);
    const id = String(userId || 'guest');
    const next = getDailyUsage(id, nowMs, store) + 1;
    // عدّادات اليوم نفسه لغيره من المستخدمين تبقى كما هي.
    const usage = readUsage(store);
    const users = (usage && usage.day === day) ? { ...usage.users } : {};
    users[id] = next;
    try {
      store.setItem(USAGE_STORAGE, JSON.stringify({ day, users }));
    } catch (_e) { /* العدّاد تحسين: فشل حفظه لا يمنع السؤال */ }
    return next;
  }

  // مفتاح للاستخدام: المحلي أولًا؛ وإن غاب والمخزن السحابي محقون
  // (موظف متصل) يُجلب من السحابة وتُحفظ نسخة محلية للمرات التالية.
  // بند 1: إن كان للمحلي بصمة وكان مفتاح السحابة مختلفًا عنها
  // (تدوير من المدير) يستبدل المحلي بالسحابة — المفتاح القديم
  // الملغى لا يبقى يعمل على الجهاز. سحابة فارغة أو فاشلة تُبقي المحلي.
  // مزامنة المفتاح من السحابة: تدوير يستبدل المحلي، وإلغاء
  // (سحابة فارغة بنجاح) يمسح المحلي الذي جاء منها (له بصمة)
  // فينتشر الإلغاء لكل الأجهزة — دفعة C م-22. فشل الشبكة وحده
  // يُبقي المحلي. مفتاح محلي قديم بلا بصمة لا يُمسح: لا نعرف
  // إن كان من السحابة أصلًا.
  async function refreshKeyFromCloud(options) {
    const opts = options || {};
    const local = getKey(opts.storage);
    const cloud = resolveCloud(opts);
    if (!cloud || typeof cloud.get !== 'function') return local;
    let value = '';
    try { value = String(await cloud.get() || '').trim(); }
    catch (_e) { return local; }
    if (!value) {
      if (local && getKeyMeta(opts.storage)) {
        clearKey(opts.storage);
        clearKeyMeta(opts.storage);
        return '';
      }
      return local;
    }
    if (local && keyFingerprint(value) === keyFingerprint(local)) {
      // السحابة تؤكد المفتاح نفسه: أعد تثبيت البصمة إن فُقدت
      // (حفظ دون اتصال مثلًا) فيبقى انتشار الإلغاء صحيحًا.
      saveKeyMeta(opts.storage, keyFingerprint(value));
      return local;
    }
    try { saveKey(value, opts.storage); } catch (_e) { /* النسخة المحلية تحسين فقط */ }
    saveKeyMeta(opts.storage, keyFingerprint(value));
    return value;
  }
  // مفتاح للاستخدام: محلي صالح يعمل بعد مهلة قصيرة تنتظر
  // حكم السحابة (تدوير/إلغاء) بلا تعليق على شبكة بطيئة جدًا
  // (دفعة C م-23، بند 3)؛ وبلا محلي يُنتظر جلب السحابة كما كان.
  async function getKeyAsync(options) {
    const opts = options || {};
    const local = getKey(opts.storage);
    if (local) {
      // مهلة للتدوير/الإلغاء تغطي رحلة شبكة بطيئة، وإلا
      // المحلي يعمل بلا تعليق على شبكة بطيئة جدًا.
      const refreshed = refreshKeyFromCloud(opts).catch(() => local);
      if (typeof setTimeout !== 'function') return local;
      const grace = new Promise(resolve => setTimeout(() => resolve(local), CLOUD_GRACE_MS));
      return Promise.race([refreshed, grace]);
    }
    return refreshKeyFromCloud(opts);
  }
  function saveKey(key, storage) {
    const store = storage || defaultStorage();
    const value = String(key || '').trim();
    if (!store || !value) return false;
    try {
      store.setItem(KEY_STORAGE, value);
      // قراءة تحقق: لا نعلن حفظًا لم يثبت في التخزين.
      return getKey(store) === value;
    } catch (_e) { return false; }
  }
  // حفظ في الاثنين: المحلي أولًا (يعمل دون اتصال)، ثم السحابة مع
  // قراءة تحقق. ok=false تعني فشل المحلي نفسه؛ cloudOk=false مع
  // ok=true تعني «محلي فقط — أعد الحفظ عند الاتصال».
  // البصمة لا تُثبت إلا بعد تأكيد السحابة أنها تحفظ المفتاح
  // نفسه: حفظ فاشل سحابيًا يترك المفتاح محليًا فقط بلا بصمة،
  // فلا يمسحه فراغ السحابة لاحقًا (بند 1). وبصمة قديمة تطابق
  // المفتاح نفسه تبقى: إعادة حفظ المفتاح السحابي دون اتصال
  // لا تفقد انتشاره عند الإلغاء.
  async function saveKeyAsync(key, options) {
    const opts = options || {};
    const value = String(key || '').trim();
    if (!value) return { ok: false, cloudOk: false };
    if (!saveKey(value, opts.storage)) return { ok: false, cloudOk: false };
    const previousMeta = getKeyMeta(opts.storage);
    const markLocalOnly = () => {
      if (!previousMeta || previousMeta.fp !== keyFingerprint(value)) clearKeyMeta(opts.storage);
    };
    const cloud = resolveCloud(opts);
    if (!cloud || typeof cloud.set !== 'function') { markLocalOnly(); return { ok: true, cloudOk: false }; }
    try {
      const written = await cloud.set(value);
      if (written === false) { markLocalOnly(); return { ok: true, cloudOk: false }; }
      const back = String(await cloud.get() || '').trim();
      if (back !== value) { markLocalOnly(); return { ok: true, cloudOk: false }; }
      saveKeyMeta(opts.storage, keyFingerprint(value));
      return { ok: true, cloudOk: true };
    } catch (_e) { markLocalOnly(); return { ok: true, cloudOk: false }; }
  }
  function clearKey(storage) {
    const store = storage || defaultStorage();
    if (!store) return false;
    try { store.removeItem(KEY_STORAGE); return getKey(store) === ''; }
    catch (_e) { return false; }
  }
  // مسح الاثنين: المحلي دائمًا، والسحابة عند وجود مخزن محقون.
  // فشل السحابة لا يمنع مسح المحلي ولا يرمي.
  async function clearKeyAsync(options) {
    const opts = options || {};
    const localOk = clearKey(opts.storage);
    clearKeyMeta(opts.storage);
    const cloud = resolveCloud(opts);
    if (!cloud || typeof cloud.remove !== 'function') return { ok: localOk, cloudOk: true };
    try {
      const removed = await cloud.remove();
      return { ok: localOk, cloudOk: removed !== false };
    } catch (_e) { return { ok: localOk, cloudOk: false }; }
  }

  /* ---------- ملخص بيانات المنصة كسياق ---------- */
  function num(value) {
    // دفعة C م-5: مبلغ عربي نصي في سياق المساعد بقيمته لا صفرًا.
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value !== 'string') return 0;
    const cleaned = value.trim()
      .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/٫/g, '.').replace(/٬/g, '');
    const number = Number(cleaned);
    return Number.isFinite(number) ? number : 0;
  }
  function money(value) { return num(value).toFixed(2); }
  function saleTime(sale) {
    const raw = sale && (sale.date || sale.createdAt);
    if (raw && typeof raw.toMillis === 'function') return num(raw.toMillis());
    if (raw && Number.isFinite(Number(raw.seconds))) return Number(raw.seconds) * 1000;
    return num(raw);
  }
  function isReturnedFlag(value) {
    return value === true || value === 1 || value === '1' || value === 'true';
  }
  function isDeletedFlag(value) {
    return value === true || value === 1 || value === '1' || value === 'true';
  }
  // م-12: مخفي عن البيع بكل صيغه القديمة — الغائب ظاهر (سجل قديم).
  function isHiddenFlag(value) {
    return value === false || value === 0
      || (typeof value === 'string' && ['false', '0'].includes(value.trim().toLowerCase()));
  }
  function invoiceLabel(sale) {
    const no = sale && (sale.invoiceNo ?? sale.invoiceNumber ?? sale.id);
    return no === undefined || no === null || no === '' ? 'بلا رقم' : 'فاتورة #' + String(no);
  }
  // بداية مرحلة المطبخ الحالية: آخر تحديث للحالة، ثم إنشاء
  // الطلب، ثم تاريخ الفاتورة — بلا افتراض وجود أي حقل منها.
  function kitchenStartMs(sale) {
    if (!sale) return 0;
    const fields = [sale.kitchenUpdatedAt, sale.kitchenCreatedAt, sale.date, sale.createdAt];
    for (const raw of fields) {
      if (raw && typeof raw.toMillis === 'function') {
        const ms = num(raw.toMillis());
        if (ms > 0) return ms;
      }
      if (raw && Number.isFinite(Number(raw.seconds))) {
        const ms = Number(raw.seconds) * 1000;
        if (ms > 0) return ms;
      }
      const ms = num(raw);
      if (ms > 0) return ms;
      if (typeof raw === 'string') {
        const parsed = Date.parse(raw);
        if (Number.isFinite(parsed) && parsed > 0) return parsed;
      }
    }
    return 0;
  }
  // حالة أوفلاين «منتظرة» هي نفس تعريف الطابور: معلّقة أو قيد
  // الإرسال أو بلا حالة (سجل قديم) — الفاشلة نهائية لا تُحسب.
  function isWaitingOfflineStatus(status) {
    if (!status) return true;
    const text = String(status).trim().toLowerCase();
    return text === 'pending' || text === 'syncing';
  }
  function pendingOfflineCount(data, extra) {
    if (extra && Number.isFinite(Number(extra.pendingOffline))) {
      return Math.max(0, Math.floor(Number(extra.pendingOffline)));
    }
    const direct = data && (data.offlinePendingCount ?? data.pendingOfflineCount);
    if (Number.isFinite(Number(direct))) return Math.max(0, Math.floor(Number(direct)));
    const list = (data && (data.queueItems || data.offlineQueue)) || null;
    if (Array.isArray(list)) {
      return list.filter(item => item && isWaitingOfflineStatus(item.status)).length;
    }
    return null; // غير معروف من البيانات المحمّلة — لا يُخترع عدد
  }

  // حساب نقي من البيانات المحمّلة أصلًا في state، بلا قراءة إضافية.
  // يتحمل السجلات القديمة: حقول ناقصة، إجماليات نصية، فواتير بلا
  // تاريخ (لا تدخل أي فترة)، وأصناف محذوفة بصيغ deleted القديمة.
  function buildStoreContext(state, nowMs, utils, extra) {
    const data = state || {};
    const settings = data.settings || {};
    const currency = String(settings.currency || 'ج.م');
    const now = num(nowMs) || Date.now();
    const today = new Date(now); today.setHours(0, 0, 0, 0);
    const todayStart = today.getTime();
    const dayMs = 24 * 60 * 60 * 1000;

    const sales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && !isReturnedFlag(sale.returned))
      .map(sale => ({ sale, time: saleTime(sale) }))
      .filter(entry => entry.time > 0);
    const inDays = (entry, from, to) => entry.time >= from && entry.time < to;
    const sum = list => list.reduce((total, entry) => total + num(entry.sale.total), 0);
    const todaySales = sales.filter(entry => inDays(entry, todayStart, todayStart + dayMs));
    const yesterdaySales = sales.filter(entry => inDays(entry, todayStart - dayMs, todayStart));
    const weekSales = sales.filter(entry => inDays(entry, todayStart - 6 * dayMs, todayStart + dayMs));

    const soldMap = new Map();
    weekSales.forEach(({ sale }) => {
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        const name = String((item && (item.name || item.nameSnapshot)) || '').trim();
        if (!name) return;
        const qty = num(item.qty);
        const entry = soldMap.get(name) || { qty: 0, revenue: 0 };
        entry.qty += qty;
        entry.revenue += qty * num(item.price ?? item.unitPrice)
          - num(item.discount ?? item.lineDiscount);
        soldMap.set(name, entry);
      });
    });
    const topItems = [...soldMap.entries()]
      .map(([name, entry]) => ({ name, qty: entry.qty, revenue: entry.revenue }))
      .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ar'))
      .slice(0, 5);

    const products = Array.isArray(data.products) ? data.products : [];
    const liveProducts = products.filter(p => p && !isDeletedFlag(p.deleted));
    // النواقص بنفس منطق شاشات المنصة (حصص الوصفات) إن توفرت الأدوات،
    // وإلا مقارنة كمية بسيطة تتخطى أصناف الوصفات حتى لا تظهر نافدة كذبًا.
    let lowStock = [];
    if (utils && typeof utils.lowStockProducts === 'function') {
      lowStock = utils.lowStockProducts(products).slice(0, 10)
        .map(p => ({ name: p.name, qty: p.servings, unit: p.hasRecipe ? 'حصة' : p.unit }));
    } else {
      lowStock = liveProducts
        .filter(p => !(Array.isArray(p.recipe) && p.recipe.length))
        .filter(p => num(p.qty) <= num(p.minQty))
        .slice(0, 10)
        .map(p => ({ name: String(p.name || ''), qty: num(p.qty), unit: String(p.unit || '') }));
    }

    const lines = [
      'بيانات محل «' + String(settings.storeName || 'المحل') + '» (العملة: ' + currency + '):',
      '- مبيعات اليوم: ' + money(sum(todaySales)) + ' ' + currency
        + ' في ' + todaySales.length + ' فاتورة.',
      '- مبيعات أمس: ' + money(sum(yesterdaySales)) + ' ' + currency
        + ' في ' + yesterdaySales.length + ' فاتورة.',
      '- مبيعات آخر 7 أيام: ' + money(sum(weekSales)) + ' ' + currency
        + ' في ' + weekSales.length + ' فاتورة.',
      '- عدد أصناف المنيو الحالية: ' + liveProducts.length + ' صنفًا.'
    ];
    if (topItems.length) {
      lines.push('- الأكثر مبيعًا آخر 7 أيام: ' + topItems
        .map(item => item.name + ' (' + item.qty + ' مرة، ' + money(item.revenue) + ' ' + currency + ')')
        .join('، ') + '.');
    } else {
      lines.push('- لا مبيعات مسجلة في آخر 7 أيام.');
    }
    if (lowStock.length) {
      lines.push('- أصناف تحتاج توريدًا: ' + lowStock
        .map(p => p.name + ' (المتبقي ' + p.qty + (p.unit ? ' ' + p.unit : '') + ')')
        .join('، ') + '.');
    } else {
      lines.push('- لا نواقص مخزون حاليًا.');
    }
    // أضعف الأصناف ومصروفات وورديات ومتوسط فاتورة — من نفس البيانات.
    const soldNames = new Set(soldMap.keys());
    const weak = liveProducts.map(p => String(p.name || '').trim()).filter(n => n && !soldNames.has(n)).slice(0, 5);
    lines.push(weak.length
      ? '- أصناف بلا مبيعات آخر 7 أيام: ' + weak.join('، ') + '.'
      : '- كل أصناف المنيو باعت آخر 7 أيام.');
    const expenses = (Array.isArray(data.expenses) ? data.expenses : [])
      .map(e => ({ e, time: saleTime(e) })).filter(x => x.time > 0 && !isDeletedFlag(x.e.deleted));
    const expSum = list => list.reduce((t, x) => t + num(x.e.amount), 0);
    lines.push('- مصروفات اليوم: ' + money(expSum(expenses.filter(x => inDays(x, todayStart, todayStart + dayMs)))) + ' ' + currency
      + '، وآخر 7 أيام: ' + money(expSum(expenses.filter(x => inDays(x, todayStart - 6 * dayMs, todayStart + dayMs)))) + ' ' + currency + '.');
    const openShifts = (Array.isArray(data.shifts) ? data.shifts : []).filter(sh => sh && sh.status === 'open' && !isDeletedFlag(sh.deleted));
    lines.push(openShifts.length
      ? '- ورديات مفتوحة الآن: ' + openShifts.map(sh => '#' + (sh.shiftNo ?? '؟') + ' (' + String(sh.openedByName || '') + '، مبيعات ' + money(sh.totalSales) + ' ' + currency + ')').join('، ') + '.'
      : '- لا وردية مفتوحة الآن.');
    if (weekSales.length) lines.push('- متوسط الفاتورة آخر 7 أيام: ' + money(sum(weekSales) / weekSales.length) + ' ' + currency + '.');
    lines.push(...buildMenuSection(data, currency, liveProducts, settings.assistantIncludeCosts === true));
    lines.push(...buildErrorsSection(data, now, utils, currency, liveProducts, extra));
    return lines.join('\n');
  }

  // منيو المدير كاملة (حتى 60 صنفًا): الاسم والفئة وسعر البيع
  // والكمية — والتكلفة فقط إن فعّل المدير إرسالها صراحة
  // (assistantIncludeCosts === true). الافتراضي استبعاد تام:
  // لا تُقرأ productCosts ولا buyPrice أصلًا، فلا يصل أي رقم
  // تكلفة إلى Google. أرقام نصية وحقول ناقصة تُحتمل بلا كسر.
  function buildMenuSection(data, currency, liveProducts, includeCosts) {
    const costs = includeCosts
      ? new Map((Array.isArray(data.productCosts) ? data.productCosts : [])
        .filter(c => c && c.id !== undefined && c.id !== null)
        .map(c => [String(c.id), c]))
      : new Map();
    const shown = (liveProducts || []).slice(0, 60);
    if (!shown.length) return ['- المنيو الحالية: لا أصناف بعد.'];
    const lines = ['- المنيو الحالية (الاسم — الفئة — سعر البيع'
      + (includeCosts ? ' — التكلفة' : '') + ' — الكمية):'];
    shown.forEach(p => {
      const name = String(p.name || '').trim() || 'صنف بلا اسم';
      const category = String(p.category || p.type || 'عام').trim() || 'عام';
      const sell = num(p.sellPrice ?? p.price);
      const costRec = includeCosts && p.id !== undefined && p.id !== null ? costs.get(String(p.id)) : null;
      const cost = includeCosts ? (costRec
        ? num(costRec.recipeCost) || num(costRec.buyPrice)
        : num(p.buyPrice)) : 0;
      const qty = num(p.qty);
      const unit = String(p.unit || '').trim();
      const inactive = isHiddenFlag(p.active);
      lines.push('  • ' + name + ' — ' + category + ' — بيع ' + money(sell) + ' ' + currency
        + (includeCosts ? ' — تكلفة ' + (cost > 0 ? money(cost) + ' ' + currency : 'غير مسجلة') : '')
        + ' — كمية ' + qty + (unit ? ' ' + unit : '')
        + (inactive ? ' — موقوف' : '') + '.');
    });
    if ((liveProducts || []).length > shown.length) {
      lines.push('  • و' + (liveProducts.length - shown.length) + ' صنفًا آخر في المنيو.');
    }
    return lines;
  }

  // قسم «أخطاء وتنبيهات»: محسوب من البيانات المحمّلة أصلًا فقط،
  // بلا أي قراءة إضافية. كل بند اسم المشكلة + العدد/الأسماء فقط.
  // بند بلا مصدر بيانات متاح يُحذف بصمت، وإن لم يوجد أي خطأ
  // يُكتب ذلك صراحة — لا يُخترع شيء أبدًا.
  function buildErrorsSection(data, now, utils, currency, liveProducts, extra) {
    const problems = [];
    // 1) طلبات مطبخ متأخرة: معلّقة في المطبخ وتجاوزت حد التأخر
    // من الإعدادات (15 دقيقة افتراضيًا)، باسم دالة المنصة نفسها.
    const lateMinutes = utils && typeof utils.kitchenLateSettings === 'function'
      ? num(utils.kitchenLateSettings(data.settings).kitchenLateMinutes) || 15
      : 15;
    const lateMs = lateMinutes * 60 * 1000;
    const pendingKitchen = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && !isReturnedFlag(sale.returned)
        && ['new', 'preparing', 'ready'].includes(sale.kitchenStatus));
    const lateOrders = pendingKitchen.filter(sale => {
      if (utils && typeof utils.kitchenOrderLate === 'function') {
        const info = utils.kitchenOrderLate(sale, now, lateMs);
        return !!(info && info.late);
      }
      const start = kitchenStartMs(sale);
      return start > 0 && (now - start) > lateMs;
    });
    if (lateOrders.length) {
      problems.push('طلبات مطبخ متأخرة: ' + lateOrders.length
        + ' (' + lateOrders.slice(0, 5).map(invoiceLabel).join('، ')
        + (lateOrders.length > 5 ? '، وغيرها' : '') + ').');
    }
    // 2) عمليات أوفلاين معلقة: العدد من state إن وُجد، وإلا يُحذف البند.
    const pendingOffline = pendingOfflineCount(data, extra);
    if (pendingOffline !== null && pendingOffline > 0) {
      problems.push('عمليات أوفلاين معلقة بلا مزامنة: ' + pendingOffline + '.');
    }
    // 3) فرق نقدية في وردية مفتوحة: المتوقع من ملخص الوردية نفسه،
    // والفعلي من closingCash أو cashDifference إن وُجدا في السجل.
    // بلا فعلي مسجّل لا يُقارن شيء. التسامح نصف جنيه كالإغلاق.
    const openShifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && shift.status === 'open' && !isDeletedFlag(shift.deleted));
    openShifts.forEach(shift => {
      let expected = null;
      let actual = null;
      if (utils && typeof utils.shiftCashSummary === 'function') {
        try {
          expected = num(utils.shiftCashSummary(shift, data.sales, data.expenses, now, data.shifts).expectedCash);
        } catch (_e) { expected = null; }
      }
      if (expected === null && Number.isFinite(Number(shift.expectedCash))) {
        expected = Number(shift.expectedCash);
      }
      if (Number.isFinite(Number(shift.closingCash)) && shift.closingCash !== null && shift.closingCash !== undefined && shift.closingCash !== '') {
        actual = Number(shift.closingCash);
      } else if (Number.isFinite(Number(shift.cashDifference)) && shift.cashDifference !== null && shift.cashDifference !== undefined && shift.cashDifference !== '') {
        actual = expected === null ? null : expected + Number(shift.cashDifference);
      }
      if (expected === null || actual === null) return;
      const difference = actual - expected;
      if (Math.abs(difference) < 0.5) return;
      const label = shift.shiftNo !== undefined && shift.shiftNo !== null && shift.shiftNo !== ''
        ? 'وردية #' + String(shift.shiftNo) : 'وردية مفتوحة';
      problems.push('فرق نقدية في ' + label + ': المتوقع ' + money(expected) + ' ' + currency
        + ' والفعلي ' + money(actual) + ' ' + currency
        + ' (فارق ' + (difference > 0 ? '+' : '') + money(difference) + ' ' + currency + ').');
    });
    // 4) أصناف نافدة تمامًا: كمية صفر، بلا أصناف الوصفات (كمية
    // الصنف نفسه ليست قيدها — حصص مكوناتها هي القيد).
    let outOfStock = [];
    if (utils && typeof utils.lowStockProducts === 'function') {
      try {
        outOfStock = utils.lowStockProducts(data.products || [])
          .filter(p => p && num(p.servings) <= 0)
          .map(p => String(p.name || '').trim()).filter(Boolean);
      } catch (_e) { outOfStock = []; }
    } else {
      outOfStock = (liveProducts || [])
        .filter(p => !(Array.isArray(p.recipe) && p.recipe.length))
        .filter(p => num(p.qty) <= 0)
        .map(p => String(p.name || '').trim()).filter(Boolean);
    }
    outOfStock = [...new Set(outOfStock)].slice(0, 10);
    if (outOfStock.length) {
      problems.push('أصناف نافدة تمامًا: ' + outOfStock.join('، ') + '.');
    }
    if (!problems.length) return ['- أخطاء وتنبيهات: لا أخطاء ظاهرة في البيانات الحالية.'];
    return ['- أخطاء وتنبيهات:'].concat(problems.map(p => '  • ' + p));
  }

  // سياق الكاشير: المنيو وأسعار البيع والتوفر والأكثر مبيعًا
  // (أسماء فقط) وطريقة الاستخدام — بلا أي إجماليات مالية، بلا
  // أسعار شراء، بلا بيانات مدير، وبلا مبيعات كاشير آخر. أسماء
  // الأكثر مبيعًا تجميعية من المنيو نفسه، بلا أرقام وبلا نسبة
  // لأي كاشير.
  function buildCashierContext(state, nowMs, utils) {
    const data = state || {};
    const settings = data.settings || {};
    const currency = String(settings.currency || 'ج.م');
    const now = num(nowMs) || Date.now();
    const today = new Date(now); today.setHours(0, 0, 0, 0);
    const todayStart = today.getTime();
    const dayMs = 24 * 60 * 60 * 1000;

    const products = Array.isArray(data.products) ? data.products : [];
    const liveProducts = products.filter(p => p && !isDeletedFlag(p.deleted) && !isHiddenFlag(p.active));
    let outNames = new Set();
    if (utils && typeof utils.lowStockProducts === 'function') {
      try {
        utils.lowStockProducts(products)
          .filter(p => p && num(p.servings) <= 0)
          .forEach(p => { const name = String(p.name || '').trim(); if (name) outNames.add(name); });
      } catch (_e) { /* بلا أدوات: يُحسب التوفر من الكمية أدناه */ }
    }
    const shown = liveProducts.slice(0, 40);
    const lines = [
      'بيانات الكاشير — قائمة المنيو وأسعار البيع (العملة: ' + currency + '):'
    ];
    if (shown.length) {
      shown.forEach(p => {
        const name = String(p.name || '').trim() || 'صنف بلا اسم';
        const price = num(p.sellPrice ?? p.price);
        const out = outNames.has(name)
          || (!(Array.isArray(p.recipe) && p.recipe.length) && num(p.qty) <= 0);
        lines.push('- ' + name + ' — ' + money(price) + ' ' + currency + ' — ' + (out ? 'نافد' : 'متوفر') + '.');
      });
      if (liveProducts.length > shown.length) {
        lines.push('- و' + (liveProducts.length - shown.length) + ' صنفًا آخر في المنيو.');
      }
    } else {
      lines.push('- لا أصناف في المنيو حاليًا.');
    }
    const sales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && !isReturnedFlag(sale.returned))
      .map(sale => ({ sale, time: saleTime(sale) }))
      .filter(entry => entry.time > 0 && entry.time >= todayStart - 6 * dayMs && entry.time < todayStart + dayMs);
    const soldCount = new Map();
    const visibleNames = new Set(liveProducts
      .map(p => String(p.name || '').trim()).filter(Boolean));
    sales.forEach(({ sale }) => {
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        const name = String((item && (item.name || item.nameSnapshot)) || '').trim();
        if (!name || !visibleNames.has(name)) return;
        soldCount.set(name, (soldCount.get(name) || 0) + num(item.qty));
      });
    });
    const topNames = [...soldCount.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ar'))
      .slice(0, 5).map(([name]) => name);
    lines.push(topNames.length
      ? '- الأكثر مبيعًا آخر 7 أيام: ' + topNames.join('، ') + '.'
      : '- لا مبيعات مسجلة في آخر 7 أيام.');
    const lowNames = liveProducts.filter(p => !(Array.isArray(p.recipe) && p.recipe.length)
      && num(p.qty) > 0 && num(p.qty) <= num(p.minQty)).map(p => String(p.name || '')).filter(Boolean).slice(0, 5);
    if (lowNames.length) lines.push('- أصناف قربت تخلص: ' + lowNames.join('، ') + ' — بلّغ المدير.');
    lines.push('- لو ظهر خطأ أثناء البيع: اقرأ رسالته للمدير كما هي، ولا تعيد المحاولة أكثر من مرة بنفس البيانات، وتأكد أن الوردية مفتوحة باسمك وأن الصنف متوفر.');
    lines.push('- كيف تستخدم المنصة: ابحث عن الصنف من خانة البحث في شاشة الكاشير واضغط عليه لإضافته للسلة، ثم اضغط «إتمام الدفع» واختر طريقة الدفع. لتعليق فاتورة اضغط «تعليق» في شريط الدفع، والفواتير المعلقة تظهر في قسم «فواتير معلّقة» في شاشة الكاشير.');
    return lines.join('\n');
  }

  function buildPrompt(question, contextText, role) {
    if (role === 'cashier') {
      return 'أنت مساعد كاشير في مطعم وكافيه. أجب بالعربية المصرية البسيطة وباختصار، '
        + 'ومن البيانات التالية فقط — لا تخترع أرقامًا، وإن لم تكفِ البيانات قل ذلك صراحة. '
        + 'أنت تساعد الكاشير في عمله فقط: أسعار المنيو والتوفر والأكثر مبيعًا وطريقة استخدام المنصة. '
        + 'لا تعرض أي إجماليات مالية ولا أسعار شراء ولا بيانات مدير ولا مبيعات أي كاشير آخر، '
        + 'وإن سُئلت عنها قل إنها غير متاحة للكاشير.\n\n'
        + String(contextText || '') + '\n\nسؤال الكاشير: ' + String(question || '').trim();
    }
    // وضعان (2026-12-23، بعد رفض المساعد اقتراح أصناف للمنيو):
    // أرقام المحل من البيانات فقط بلا اختراع؛ والاقتراحات
    // والنصائح من خبرة عامة + البيانات، منفصلين صراحة، وبلا
    // رفض بحجة نقص البيانات متى وُجدت إجابة عامة مفيدة.
    return 'أنت مساعد مدير مطعم وكافيه خبير. أجب بالعربية المصرية البسيطة وباختصار مفيد.\n'
      + 'قاعدتان لا تخلط بينهما:\n'
      + '1) أسئلة أرقام المحل (مبيعات، مخزون، أرباح، أخطاء): من البيانات التالية فقط — لا تخترع أي رقم، وإن لم يوجد الرقم في البيانات قل ذلك صراحة.\n'
      + '2) أسئلة الاقتراح والنصيحة (أصناف جديدة للمنيو، تسعير، تسويق، تطوير الشغل): أجب من خبرتك العامة في المطاعم والكافيهات مستعينًا ببيانات المحل، ولا ترفض أبدًا بحجة أن البيانات غير كافية متى وُجدت إجابة عامة مفيدة. افصل إجابتك قسمين بعنوانين واضحين: «من بيانات محلك:» لما يستند إلى البيانات التالية، و«اقتراح عام:» لما هو من خبرتك العامة وليس من بيانات المحل. الأسعار المقترحة تقديرية من خبرتك واذكر أنها تقديرية.\n'
      + 'لا تدّعِ تصفح الإنترنت ولا أخبارًا حديثة؛ خبرتك العامة فقط.\n'
      + 'إجراءات مقترحة: إن طلب المدير صراحة إضافة صنف للمنيو أو تغيير سعر صنف أو تسجيل مصروف، اشرح في نصك ما ستفعله، ثم اختم ردك بكتلة واحدة بالضبط بهذا الشكل (JSON صالح، إجراء واحد فقط):\n'
      + '```action\n{"type":"add_product","name":"اسم الصنف","category":"الفئة","sellPrice":50,"buyPrice":20,"unit":"قطعة","qty":0,"minQty":0}\n```\n'
      + 'أو {"type":"change_price","productName":"اسم صنف موجود في المنيو","newPrice":60} أو {"type":"add_expense","category":"أخرى","amount":100,"note":"ملاحظة"}.\n'
      + 'لا تقترح إجراءً لم يطلبه المدير، ولا أكثر من إجراء واحد، واذكر في نصك أن التنفيذ لن يتم إلا بعد تأكيده داخل المنصة. تغيير السعر لصنف موجود في بيانات المنيو فقط باسمه كما هو.\n\n'
      + String(contextText || '') + '\n\nسؤال المدير: ' + String(question || '').trim();
  }

  /* ---------- إجراء مقترح من المساعد (تأكيد المدير شرط) ----------
     النموذج يختم رده بكتلة ```action JSON``` واحدة. التحليل
     والتحقق هنا صارمان: أنواع مسموحة فقط، أرقام منتهية في
     حدود معقولة، نصوص مقصوصة الطول. أي خلل = لا اقتراح، ويبقى
     النص وحده. الاقتراح لا يُنفذ هنا أبدًا — التنفيذ في app.js
     بعد ضغطة تأكيد المدير، والكاشير لا يصله اقتراح أصلًا. */
  const ACTION_TYPES = ['add_product', 'change_price', 'add_expense'];
  const EXPENSE_CATEGORIES = ['إيجار', 'كهرباء ومياه', 'رواتب', 'صيانة', 'نقل وتوصيل', 'أخرى'];
  function cleanText(value, max) {
    return String(value ?? '').trim().slice(0, max);
  }
  function cleanAmount(value, max) {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > max) return null;
    const shifted = Number(Math.abs(number) + 'e2');
    return Math.round(Number.isFinite(shifted) ? shifted : number * 100) / 100;
  }
  function validateAction(raw) {
    if (!raw || typeof raw !== 'object' || !ACTION_TYPES.includes(raw.type)) return null;
    if (raw.type === 'add_product') {
      const name = cleanText(raw.name, 80);
      const sellPrice = cleanAmount(raw.sellPrice, 1000000);
      const buyPrice = raw.buyPrice === undefined ? 0 : cleanAmount(raw.buyPrice, 1000000);
      const qty = raw.qty === undefined ? 0 : cleanAmount(raw.qty, 1000000);
      const minQty = raw.minQty === undefined ? 0 : cleanAmount(raw.minQty, 1000000);
      if (!name || !sellPrice || buyPrice === null || qty === null || minQty === null) return null;
      return {
        type: 'add_product', name,
        category: cleanText(raw.category, 60) || 'عام',
        sellPrice, buyPrice, qty, minQty,
        unit: cleanText(raw.unit, 20) || 'قطعة'
      };
    }
    if (raw.type === 'change_price') {
      const productName = cleanText(raw.productName, 80);
      const newPrice = cleanAmount(raw.newPrice, 1000000);
      if (!productName || !newPrice) return null;
      return { type: 'change_price', productName, newPrice };
    }
    const amount = cleanAmount(raw.amount, 10000000);
    if (!amount) return null;
    // الفئة تُطبَّع هنا لقائمة مصروفات المنصة نفسها (نفس
    // EXPENSE_CATEGORIES في app.js): فئة مجهولة تصبح «أخرى»
    // في الاقتراح نفسه، فتُظهر بطاقة التأكيد ما سيُنفذ فعلًا
    // لا فئة وهمية تتبدل عند التنفيذ.
    const category = cleanText(raw.category, 60);
    return {
      type: 'add_expense',
      category: EXPENSE_CATEGORIES.includes(category) ? category : 'أخرى',
      amount, note: cleanText(raw.note, 200)
    };
  }
  function extractActionProposal(answer) {
    const text = String(answer || '');
    // كل كتل الإجراءات تُحذف من النص المعروض — الثانية
    // وغير المغلقة أيضًا، للمدير والكاشير معًا؛ والاقتراح
    // أول كتلة صالحة واحدة فقط كما هو متفق.
    let proposal = null;
    const withoutClosed = text.replace(/```action\s*([\s\S]*?)```/g,
      (_block, body) => {
        if (!proposal) {
          let parsed = null;
          try { parsed = JSON.parse(String(body).trim()); } catch (_e) { parsed = null; }
          proposal = validateAction(parsed);
        }
        return '';
      });
    const clean = withoutClosed.replace(/```action[\s\S]*$/, '').trim();
    return { text: clean, proposal };
  }
  // وصف عربي قصير لبطاقة التأكيد — ما سيراه المدير قبل الضغط.
  function describeAction(proposal, currency) {
    const cur = String(currency || 'ج.م');
    if (!proposal) return '';
    if (proposal.type === 'add_product') {
      return 'إضافة صنف «' + proposal.name + '» (' + proposal.category + ') بسعر بيع '
        + money(proposal.sellPrice) + ' ' + cur
        + (proposal.buyPrice > 0 ? ' وتكلفة ' + money(proposal.buyPrice) + ' ' + cur : '')
        + (proposal.qty > 0 ? ' وكمية افتتاحية ' + proposal.qty + ' ' + proposal.unit : '') + '.';
    }
    if (proposal.type === 'change_price') {
      return 'تغيير سعر «' + proposal.productName + '» إلى ' + money(proposal.newPrice) + ' ' + cur + '.';
    }
    return 'تسجيل مصروف ' + money(proposal.amount) + ' ' + cur + ' (' + proposal.category + ')'
      + (proposal.note ? ' — ' + proposal.note : '') + '.';
  }

  /* ---------- نداء Gemini المجاني ----------
     رسائل الخطأ تسمّي ما فشل بالضبط (2026-12-23): عند 404 تُذكر
     النماذج المجرَّبة بالاسم؛ وعند 400/401/403 يُقال إن المفتاح
     غير صحيح ويُطلب نسخه من جديد من AI Studio؛ وعند 429 يُقال إن
     حصة الخطة المجانية انتهت. المفتاح لا يظهر في أي رسالة أبدًا. */
  function errorMessage(status, triedModels) {
    if (status === 400 || status === 401 || status === 403) {
      return 'المفتاح غير صحيح أو غير مفعّل — انسخ مفتاحًا جديدًا من AI Studio والصقه في الإعدادات وحاول مرة أخرى.';
    }
    if (status === 404) {
      const tried = (Array.isArray(triedModels) ? triedModels : []).filter(Boolean);
      if (tried.length > 1) {
        return 'جرّبت النموذجين ' + tried.join(' و') + ' وكلاهما غير متاح بهذا المفتاح — تأكد أن Gemini API مفعّل في مشروع المفتاح في AI Studio.';
      }
      if (tried.length === 1) {
        return 'النموذج ' + tried[0] + ' غير متاح بهذا المفتاح — تأكد أن Gemini API مفعّل في مشروع المفتاح في AI Studio.';
      }
      return 'نموذج Gemini غير متاح حاليًا — حاول مرة أخرى بعد قليل.';
    }
    if (status === 429) {
      return 'وصلت لحد الخطة المجانية وانتهت حصتك اليوم — استنى لحد التجديد وحاول تاني.';
    }
    if (status >= 500) return 'خدمة Gemini مشغولة حاليًا — حاول مرة أخرى بعد قليل.';
    return 'تعذر الحصول على رد من المساعد (خطأ ' + status + ') — حاول مرة أخرى.';
  }

  async function callModel(fetchImpl, model, key, question, contextText, controller, role) {
    const url = ENDPOINT_BASE + model + ':generateContent';
    return fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildPrompt(question, contextText, role) }] }]
      }),
      signal: controller ? controller.signal : undefined
    });
  }

  async function askGemini(options) {
    const opts = options || {};
    const key = String(opts.key || '').trim();
    if (!key) {
      return { ok: false, message: 'لسه ما دخلتش مفتاح Gemini — ادخله من الإعدادات الأول عشان المساعد يشتغل.' };
    }
    const question = String(opts.question || '').trim();
    if (!question) return { ok: false, message: 'اكتب سؤالك الأول.' };
    // بند 1: الحد اليومي قبل أي نداء — بلا userId يُحسب على
    // «guest» المشترك. الرسالة تذكر الحد صراحة.
    const userId = String(opts.userId || 'guest');
    const nowMs = num(opts.nowMs) || Date.now();
    if (getDailyUsage(userId, nowMs, opts.storage) >= AI_DAILY_LIMIT) {
      return {
        ok: false, limitReached: true,
        message: 'وصلت للحد اليومي للمساعد (' + AI_DAILY_LIMIT + ' سؤالًا في اليوم) — جرّب تاني بكرة.'
      };
    }
    const fetchImpl = opts.fetchImpl || global.fetch;
    if (typeof fetchImpl !== 'function') {
      return { ok: false, message: 'المتصفح لا يدعم الاتصال بالمساعد — حدّث المتصفح وحاول مرة أخرى.' };
    }
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller
      ? setTimeout(() => controller.abort(), num(opts.timeoutMs) || TIMEOUT_MS)
      : null;
    const role = opts.role === 'cashier' ? 'cashier' : 'admin';
    const triedModels = [MODEL];
    try {
      let response = await callModel(fetchImpl, MODEL, key, question, opts.contextText, controller, role);
      if (response) recordUsage(userId, nowMs, opts.storage);
      if (response && !response.ok && response.status === 404) {
        // النموذج الأساسي غير متاح — محاولة واحدة بالنموذج البديل.
        triedModels.push(FALLBACK_MODEL);
        response = await callModel(fetchImpl, FALLBACK_MODEL, key, question, opts.contextText, controller, role);
      }
      if (!response || !response.ok) {
        return { ok: false, message: errorMessage(response ? response.status : 0, triedModels) };
      }
      const payload = await response.json().catch(() => null);
      const parts = payload && payload.candidates && payload.candidates[0]
        && payload.candidates[0].content && payload.candidates[0].content.parts;
      const answer = (Array.isArray(parts) ? parts : [])
        .map(part => String((part && part.text) || '')).join('').trim();
      if (!answer) {
        return { ok: false, message: 'المساعد لم يرد بنص مفهوم — جرّب تصيغ السؤال بشكل تاني.' };
      }
      // اقتراح الإجراء للمدير فقط؛ رد الكاشير يُنظَّف من أي كتلة
      // إجراء حتى لو أخرجها النموذج، ولا يصله اقتراح قابل للتنفيذ.
      const extracted = extractActionProposal(answer);
      return {
        ok: true,
        // ردّ كله كتل إجراءات: لا نعيد النص الخام أبدًا.
        answer: extracted.text || 'وصل رد المساعد بلا نص للعرض.',
        proposal: role === 'admin' ? extracted.proposal : null
      };
    } catch (error) {
      if (error && error.name === 'AbortError') {
        return { ok: false, message: 'المساعد اتأخر في الرد — تأكد من الإنترنت وحاول مرة أخرى.' };
      }
      return { ok: false, message: 'تعذر الاتصال بالمساعد — تأكد من الإنترنت وحاول مرة أخرى.' };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }


  /* ---------- تنبيهات استباقية عند فتح المساعد ---------- */
  function buildAlerts(state, role, utils, nowMs, extra) {
    const data = state || {};
    const now = num(nowMs) || Date.now();
    const alerts = [];
    const products = Array.isArray(data.products) ? data.products : [];
    let low = [];
    if (utils && typeof utils.lowStockProducts === 'function') {
      try { low = utils.lowStockProducts(products); } catch (_e) { low = []; }
    }
    const out = low.filter(p => p && num(p.servings) <= 0).map(p => String(p.name || '')).filter(Boolean);
    const near = low.filter(p => p && num(p.servings) > 0).map(p => String(p.name || '')).filter(Boolean);
    if (out.length) alerts.push('⚠️ أصناف نافدة: ' + out.slice(0, 5).join('، ') + (out.length > 5 ? ' وغيرها' : ''));
    if (near.length) alerts.push('🔔 أصناف قربت تخلص: ' + near.slice(0, 5).join('، ') + (near.length > 5 ? ' وغيرها' : ''));
    const lateMs = 15 * 60 * 1000;
    const late = (Array.isArray(data.sales) ? data.sales : []).filter(sale => sale
      && !isReturnedFlag(sale.returned) && ['new', 'preparing'].includes(sale.kitchenStatus)
      && kitchenStartMs(sale) > 0 && now - kitchenStartMs(sale) > lateMs);
    if (late.length) alerts.push('🍳 طلبات مطبخ متأخرة: ' + late.length);
    const pending = pendingOfflineCount(data, extra);
    if (pending !== null && pending > 0) alerts.push('📴 عمليات أوفلاين معلقة بلا مزامنة: ' + pending);
    const openShifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(sh => sh && sh.status === 'open' && !isDeletedFlag(sh.deleted));
    if (!openShifts.length) alerts.push('🕐 لا وردية مفتوحة الآن — افتح وردية قبل البيع.');
    return alerts;
  }

  /* ---------- ذاكرة محادثة لكل مستخدم (محلية) ---------- */
  const CHAT_PREFIX = 'matgar-ai-chat-v1-';
  const CHAT_MAX = 50;
  function chatKey(userId) { return CHAT_PREFIX + String(userId || 'guest'); }
  function loadChat(userId, storage) {
    const store = storage || defaultStorage();
    if (!store) return [];
    try {
      const parsed = JSON.parse(store.getItem(chatKey(userId)) || '[]');
      if (!Array.isArray(parsed)) return [];
      return parsed.filter(m => m && (m.role === 'user' || m.role === 'assistant')
        && typeof m.text === 'string' && m.text.trim())
        .map(m => ({ role: m.role, text: m.text.slice(0, 4000), at: num(m.at) }))
        .slice(-CHAT_MAX);
    } catch (_e) { return []; }
  }
  function saveChat(userId, messages, storage) {
    const store = storage || defaultStorage();
    if (!store) return false;
    try {
      const clean = (Array.isArray(messages) ? messages : [])
        .filter(m => m && (m.role === 'user' || m.role === 'assistant') && String(m.text || '').trim())
        .map(m => ({ role: m.role, text: String(m.text).slice(0, 4000), at: num(m.at) || Date.now() }))
        .slice(-CHAT_MAX);
      store.setItem(chatKey(userId), JSON.stringify(clean));
      return true;
    } catch (_e) { return false; }
  }
  function clearChat(userId, storage) {
    const store = storage || defaultStorage();
    if (!store) return false;
    try { store.removeItem(chatKey(userId)); return true; } catch (_e) { return false; }
  }
  // تاريخ المحادثة داخل السياق حتى يرد المساعد بذاكرة.
  function chatHistoryText(messages) {
    // دفعة D: أسئلة المستخدم فقط — إجابات المساعد القديمة قد
    // تحمل تكاليف/أرباحًا من وقت كان إدراجها مفعّلًا أو دور
    // مدير سابق، وإعادة إرسالها تتجاوز إيقاف التكاليف الحالي.
    // السياق الطازج يبني الأرقام من جديد كل مرة.
    const list = (Array.isArray(messages) ? messages : [])
      .filter(m => m && m.role === 'user' && String(m.text || '').trim())
      .slice(-10);
    if (!list.length) return '';
    return '\n\nأسئلتي السابقة (للذاكرة فقط):\n'
      + list.map(m => 'المستخدم: ' + m.text).join('\n');
  }

  /* ---------- تقرير أسبوعي/شهري من بيانات المنصة ----------
     بند 2 (إصلاح C): تقرير الكاشير أعداد وأسماء فقط — بلا أي
     مبلغ مالي وبلا تكاليف وبلا أرباح (إجمالي، متوسط فاتورة،
     إيراد أصناف، فواتير بإجمالياتها، مصروفات كلها للمدير فقط).
     total=null للكاشير حتى لا يسرّب مبلغًا عبر الحقل نفسه،
     ودور مجهول يُعامل ككاشير (الأضيق). تقرير المدير كما هو. */
  function buildReport(state, days, role, nowMs) {
    const data = state || {};
    const currency = String((data.settings || {}).currency || 'ج.م');
    const now = num(nowMs) || Date.now();
    const span = days === 30 ? 30 : 7;
    const from = now - span * 24 * 60 * 60 * 1000;
    const inRange = t => t >= from && t <= now;
    const sales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && !isReturnedFlag(sale.returned) && inRange(saleTime(sale)));
    const itemMap = new Map();
    sales.forEach(sale => (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
      const name = String((item && (item.name || item.nameSnapshot)) || '').trim();
      if (!name) return;
      const entry = itemMap.get(name) || { qty: 0, revenue: 0 };
      entry.qty += num(item.qty);
      entry.revenue += num(item.qty) * num(item.price ?? item.unitPrice);
      itemMap.set(name, entry);
    }));
    const topItems = [...itemMap.entries()].map(([name, e]) => ({ name, qty: e.qty, revenue: e.revenue }))
      .sort((a, b) => b.qty - a.qty).slice(0, 15);
    const label = span === 30 ? 'شهري (آخر 30 يوم)' : 'أسبوعي (آخر 7 أيام)';
    if (role !== 'admin') {
      const summary = ['تقرير ' + label + ': ' + sales.length + ' فاتورة'
        + (topItems.length ? '، الأكثر مبيعًا: ' + topItems[0].name + ' (' + topItems[0].qty + ')' : '') + '.'];
      const sheets = [];
      sheets.push({ name: 'ملخص', rows: [['تقرير ' + label], ['عدد الفواتير', sales.length]] });
      sheets.push({ name: 'أفضل الأصناف', rows: [['الصنف', 'الكمية']]
        .concat(topItems.map(i => [i.name, i.qty])) });
      return { label, summary: summary.join('\n'), sheets, total: null, count: sales.length };
    }
    const total = sales.reduce((t, sale) => t + num(sale.total), 0);
    const summary = ['تقرير ' + label + ': مبيعات ' + money(total) + ' ' + currency
      + ' في ' + sales.length + ' فاتورة'
      + (sales.length ? '، متوسط الفاتورة ' + money(total / sales.length) + ' ' + currency : '')
      + (topItems.length ? '، الأكثر مبيعًا: ' + topItems[0].name + ' (' + topItems[0].qty + ')' : '') + '.'];
    const sheets = [];
    sheets.push({ name: 'ملخص', rows: [['تقرير ' + label], ['إجمالي المبيعات', total], ['عدد الفواتير', sales.length],
      ['متوسط الفاتورة', sales.length ? Math.round(total / sales.length * 100) / 100 : 0]] });
    sheets.push({ name: 'أفضل الأصناف', rows: [['الصنف', 'الكمية', 'الإيراد']]
      .concat(topItems.map(i => [i.name, i.qty, Math.round(i.revenue * 100) / 100])) });
    sheets.push({ name: 'الفواتير', rows: [['رقم الفاتورة', 'التاريخ', 'الإجمالي', 'طريقة الدفع', 'الكاشير']]
      .concat(sales.map(sale => [sale.invoiceNo ?? '', new Date(saleTime(sale)).toLocaleString('ar-EG'),
        num(sale.total), String(sale.paymentMethod || ''), String(sale.cashierName || '')])) });
    // هنا مدير فقط (غير المدير عاد أعلاه): مصروفات وورديات.
    {
      const expenses = (Array.isArray(data.expenses) ? data.expenses : [])
        .filter(e => e && !isDeletedFlag(e.deleted) && inRange(saleTime(e)));
      const expTotal = expenses.reduce((t, e) => t + num(e.amount), 0);
      summary.push('المصروفات: ' + money(expTotal) + ' ' + currency + ' في ' + expenses.length + ' مصروف.');
      sheets.push({ name: 'المصروفات', rows: [['التاريخ', 'الفئة', 'المبلغ', 'ملاحظة']]
        .concat(expenses.map(e => [new Date(saleTime(e)).toLocaleString('ar-EG'),
          String(e.category || ''), num(e.amount), String(e.note || '')])) });
      const shifts = (Array.isArray(data.shifts) ? data.shifts : [])
        .filter(sh => sh && !isDeletedFlag(sh.deleted) && inRange(num(sh.openedAt)));
      sheets.push({ name: 'الورديات', rows: [['رقم الوردية', 'فتحها', 'الحالة', 'المبيعات', 'عدد الفواتير']]
        .concat(shifts.map(sh => [sh.shiftNo ?? '', String(sh.openedByName || ''),
          sh.status === 'open' ? 'مفتوحة' : 'مغلقة', num(sh.totalSales), num(sh.salesCount)])) });
    }
    return { label, summary: summary.join('\n'), sheets, total, count: sales.length };
  }

  global.MatgarAI = Object.freeze({
    KEY_STORAGE, CLOUD_KEY_DOC, MODEL, FALLBACK_MODEL, AI_DAILY_LIMIT,
    keyFingerprint, getDailyUsage, getKey, getKeyAsync, refreshKeyFromCloud,
    saveKey, saveKeyAsync, clearKey, clearKeyAsync, setCloudKeyStore,
    buildStoreContext, buildCashierContext, buildPrompt, askGemini,
    extractActionProposal, validateAction, describeAction,
    buildAlerts, loadChat, saveChat, clearChat, chatHistoryText, buildReport
  });
}(window));
