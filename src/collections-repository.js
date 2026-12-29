/* واجهة العميل للهيكل الجديد؛ كل عنصر يُحفظ كمستند مستقل داخل stores/main. */
(function (global) {
  'use strict';

  // متجر واحد فقط (بند 7): ?store= وأي معرّف خارجي يُتجاهلان —
  // القواعد تطابق stores/main حرفيًا فلا متجر آخر يُنشأ أو يُقرأ.
  const STORE_ID = 'main';
  // نافذة التاريخ الافتراضية لقراءة المبيعات وحركات المخزون: آخر 90 يومًا
  // تغطي تشغيل المطعم اليومي وتقارير اليوم/الأسبوع/الشهر وربع سنة كامل
  // دون جلب إضافي، والأقدم يُجلب عند الطلب (تقرير «الكل» أو نسخة احتياطية
  // كاملة). بدونها كان كل دخول يقرأ تاريخ المتجر كله ويستنفد حصة Spark
  // المجانية (50 ألف قراءة يوميًا) مع نمو البيانات.
  const HISTORY_WINDOW_DAYS = 90;
  const HISTORY_WINDOW_MS = HISTORY_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  // سقف عددي فوق السقف الزمني: نافذة 90 يومًا وحدها لا تحمي الحصة عند
  // 500 أو 1000 فاتورة يوميًا (45–90 ألف فاتورة في النافذة). أحدث 3000
  // فاتورة تغطي اليوم وأمس حتى عند 1000/يوم، وشهرًا كاملًا عند 100/يوم؛
  // الفترات الأطول عند الحجم الكبير تُجلب عند الطلب بعد تحذير بالحصة.
  // الحركات ضعف الفواتير تقريبًا (صنفان في الفاتورة غالبًا) فسقفها 6000.
  const SALES_HISTORY_LIMIT = 3000;
  const MOVES_HISTORY_LIMIT = 6000;
  const LARGE_HISTORY_FETCH_THRESHOLD = 5000;
  function historyWindowStart(now) {
    return (Number(now) || Date.now()) - HISTORY_WINDOW_MS;
  }

  // مهلة لكل دفعة كتابة: commit بلا مهلة يعلّق الزر صامتًا إن علّقت
  // الشبكة (نفس فئة تعليق المطبخ v63). المهلة لا تلغي الكتابة على
  // الخادم؛ الحفظ التفاضلي لا يحدّث لقطته إلا بعد نجاح مؤكد، فإعادة
  // المحاولة آمنة وتعيد كتابة نفس القيم.
  function commitBatch(batch) {
    return withTimeout(batch.commit(), 30000,
      'انتهت مهلة حفظ البيانات — تحقق من الاتصال وحاول مرة أخرى');
  }

  function db() {
    if (!global.firebase || !global.firebase.firestore) {
      throw new Error('Firebase Firestore غير متاح');
    }
    return global.firebase.firestore();
  }

  function collection(name) {
    return db().collection('stores').doc(STORE_ID).collection(name);
  }

  function createId() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function documentId(value, fallback) {
    const id = String(value ?? '').trim();
    return id || fallback || createId();
  }

  // تطبيع التاريخ: مستندات النموذج الجديد بلا حقل `date` عددي، بل `createdAt`
  // (Timestamp من الخادم). التقارير والسجل يصفّيان بـ `date` فقط، فبدون
  // التطبيع تختفي الفواتير والحركات من التقارير بعد إعادة التحميل.
  // رقم مللي ثانية من قيمة تاريخ قديمة: رقم كما هو، ونص رقمي
  // بقيمته، وTimestamp من toMillis/seconds — Number(Timestamp)
  // كان NaN فيكسر كل مقارنة زمنية بعده.
  function timestampMillis(value) {
    if (!value) return 0;
    if (typeof value === 'number') return value;
    if (typeof value === 'string') {
      // ح-8: تاريخ نصي ISO («2026-12-15T10:00:00Z») من سجل قديم —
      // Number() عليه NaN فيرجع 0 فيسقط السجل من النافذة والتقارير.
      const trimmed = value.trim();
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric)) return numeric;
      const parsed = Date.parse(trimmed);
      return Number.isFinite(parsed) ? parsed : 0;
    }
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    return 0;
  }

  // قيمة منطقية قديمة نصية/رقمية — نفس قاعدة isTrueFlag في
  // shared-utils وboolOr في data-schema: 'true'/'1'/1 نعم،
  // و'false'/'0'/0 لا، والغائب false هنا (لا افتراضي).
  function isTrueFlag(value) {
    // ح-3 (إعادة مراجعة): ' 1 ' نعم كما في flagOn بالقواعد —
    // القصّ قبل مقارنة 'true'/'1' معًا لا 'true' وحدها.
    return value === true || value === 1
      || (typeof value === 'string' && ['true', '1'].includes(value.trim().toLowerCase()));
  }
  function isFalseFlag(value) {
    // دفعة 3 (30): ' 0 ' بمسافات لا — القصّ قبل مقارنة '0'/'false' معًا.
    return value === false || value === 0
      || (typeof value === 'string' && ['0', 'false'].includes(value.trim().toLowerCase()));
  }
  function isDeletedFlag(value) { return isTrueFlag(value); }
  // مرتجعة بصيغها القديمة كلها ('true'/1/حالة 'returned'/
  // returnedAt) — نسخة محلية من MatgarUtils.normalizeReturnedFlag
  // حتى يبقى المستودع مكتفيًا بذاته: اختبارات تحمّله بلا
  // shared-utils، وglobal.MatgarUtils غير مضمون هنا.
  function isReturnedLegacy(doc) {
    if (!doc || typeof doc !== 'object') return false;
    if (isTrueFlag(doc.returned)) return true;
    if (String(doc.status || '').trim().toLowerCase() === 'returned') return true;
    return timestampMillis(doc.returnedAt) > 0;
  }
  function isActiveFlag(value) { return !isFalseFlag(value); }

  function withDate(item) {
    if (!item || typeof item !== 'object') return item;
    // التاريخ نفسه قد يكون Timestamp قديمًا: Number(Timestamp)
    // NaN فيسقط للـ createdAt ويضيع تاريخ الفاتورة/المصروف.
    const date = timestampMillis(item.date) || timestampMillis(item.createdAt);
    return date ? { ...item, date } : item;
  }

  // شفاء وردية قديمة يتيمة/بلا تاريخ عند أول لمسة شرعية (بيع/
  // استرجاع/إغلاق): مالك غائب/فارغ/غير نصي يصبح المشغّل الحالي،
  // وopenedAt غائب/خاطئ النوع يصبح قيمته المفهومة أو createdAt
  // أو لحظة اللمسة — بلا اختراع تاريخ أقدم مما هو معروف. مالك
  // حقيقي وتاريخ رقمي موجب لا يُمسّان أبدًا (القواعد تفرض ذلك).
  // مالك وردية كما تقرأه القواعد: نصي مقصوص، وغير النصي/الفارغ
  // يتيم — مالك رقمي قديم (42) كان العميل يقرأه «زميلًا» فيرفض
  // البيع/الإغلاق رغم أن القواعد تعتبره يتيمًا قابلًا للشفاء.
  function shiftOwnerId(shift) {
    const owner = shift && shift.openedById;
    return typeof owner === 'string' ? owner.trim() : '';
  }
  function shiftHealPatch(shift, uid, fallbackMs) {
    const data = shift || {};
    const patch = {};
    const owner = shiftOwnerId(data);
    if (!owner || (owner === uid && data.openedById !== uid)) {
      patch.openedById = uid;
    }
    if (!(typeof data.openedAt === 'number' && data.openedAt > 0)) {
      patch.openedAt = timestampMillis(data.openedAt)
        || timestampMillis(data.createdAt)
        || Number(fallbackMs) || Date.now();
    }
    return patch;
  }
  function isOrphanShift(shift) {
    return !shiftOwnerId(shift);
  }

  // آخر نسخة معروفة من كل مجموعة كما هي في Firestore (id ← بصمة البيانات).
  // الحفظ يكتب المستندات المتغيرة فقط بدل إعادة كتابة المجموعة كاملة عند
  // كل تعديل — حصص الخطة المجانية 20 ألف كتابة يوميًا، وتعديل سعر صنف
  // واحد لا يجب أن يكلّف كتابة المنيو كله. تُبذَر اللقطة من readState
  // والاشتراكات اللحظية، وتُحدَّث بعد كل حفظ ناجح.
  const lastWritten = new Map();
  let lastSettingsKeys = null;

  // بصمة ثابتة للبيانات بصرف النظر عن ترتيب المفاتيح.
  function fingerprint(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
    if (value instanceof Date) return JSON.stringify(value.getTime());
    if (typeof value.toMillis === 'function') return `ts:${value.toMillis()}`;
    if (Array.isArray(value)) return `[${value.map(fingerprint).join(',')}]`;
    const keys = Object.keys(value).filter(key => value[key] !== undefined).sort();
    return `{${keys.map(key => `${JSON.stringify(key)}:${fingerprint(value[key])}`).join(',')}}`;
  }

  /* ===== الوصفة والتكلفة السرية (أدوات المستودع) =====
     نسخة محلية من تطبيع الوصفة حتى يعمل المستودع وحده في الاختبارات
     بلا MatgarUtils؛ نفس القواعد: دمج التكرار، بلا ذات، سقف 50. */
  // رقم عربي قديم («٥٠») يُقرأ بقيمته لا يُصفَّر: Number عليه
  // NaN فيصفّره؛ التحويل العربي أولًا، وNumber احتياطًا لصيغ
  // يقبلها هو وحده («1e3»).
  function roundQty(value) {
    const parsed = parseArabicNumber(value);
    const number = parsed === null ? Number(value) : parsed;
    return Math.round((number || 0) * 1000000) / 1000000;
  }
  function normalizeRecipe(recipe, selfId) {
    const byId = new Map();
    (Array.isArray(recipe) ? recipe : []).forEach(entry => {
      const productId = String((entry && entry.productId) || '').trim();
      const qty = parseArabicNumber(entry && entry.qty);
      if (!productId || productId === String(selfId || '')) return;
      if (qty === null || qty <= 0 || qty > 1000000) return;
      byId.set(productId, roundQty((byId.get(productId) || 0) + qty));
    });
    return [...byId.entries()].slice(0, 50)
      .map(([productId, qty]) => ({ productId, qty }));
  }
  // خصومات مكونات مجمّعة عبر الأسطر والأحجام (معامل الحجم يضاعف).
  function recipeDeductions(lines) {
    const totals = new Map();
    (Array.isArray(lines) ? lines : []).forEach(line => {
      const soldQty = numberOrZero(line && line.qty);
      const factor = numberOrZero(line && line.factor) > 0 ? numberOrZero(line && line.factor) : 1;
      normalizeRecipe(line && line.recipe).forEach(ingredient => {
        const need = roundQty(ingredient.qty * factor * soldQty);
        if (need > 0) {
          totals.set(ingredient.productId,
            roundQty((totals.get(ingredient.productId) || 0) + need));
        }
      });
    });
    return [...totals.entries()].map(([productId, qty]) => ({ productId, qty }));
  }

  // اسم المجموعة في Firestore مقابل اسمها في حالة التطبيق.
  /* ================= أسماء المجموعات ================= */
  function collectionNameFor(name) {
    return name === 'moves' ? 'stockMoves' : name === 'parked' ? 'parkedOrders' : name;
  }
  function stateNameFor(collectionName) {
    return collectionName === 'stockMoves' ? 'moves' : collectionName === 'parkedOrders' ? 'parked' : collectionName;
  }

  // تحويل عنصر من حالة التطبيق إلى مستند Firestore (نفس التحويل القديم).
  function entryFor(name, item, index) {
    // تصفير مخزون سالب قديم يُوثَّق (لا صامتًا): القيمة الخام
    // السالبة تُسجَّل هنا، والكتابة نفسها تبقى صفرًا كما تشترط
    // القواعد؛ recordNegativeQtyCorrections يوثّقها بعد نجاحها.
    let negativeQtyCorrectedFrom;
    const id = name === 'categories'
      ? normalizeCategoryId(item, index)
      : documentId(item && item.id, `${name}-${index + 1}`);
    const data = name === 'categories'
      ? { name: String(item || ''), deleted: false }
      : (name === 'suppliers' && typeof item === 'string' ? { name: item, deleted: false } : { ...item });
    // شبكة أمان: المنتجات والمصروفات والطلبات المعلقة والموردون تشترط
    // قواعدهم deleted is bool عند الإنشاء — أكمل الحقل إن غاب من أي مسار.
    if ((name === 'products' || name === 'expenses' || name === 'parked' || name === 'suppliers') && data.deleted === undefined) data.deleted = false;
    // هاش كلمة المرور القديم لا يُكتب أبدًا من العميل: حسابات Auth لا
    // تحتاجه، والمستخدم القديم غير المرحَّل يحتفظ بنسخته الموجودة في
    // Firestore (الحفظ merge لا يمسحها) حتى يرحَّل أو ينظّفها المدير.
    if (name === 'users') { delete data.password; delete data.passwordHash; }
    // التكلفة سرية للمدير في productCosts: لا تُكتب على مستند المنتج
    // أبدًا من أي مسار (حفظ/استيراد/استعادة)، حتى لا يقرأها الكاشير
    // خارج الواجهة. الوصفة نفسها (مكونات وكميات) تبقى على المنتج لأن
    // معاملة بيع الكاشير تحتاجها لخصم المكونات.
    if (name === 'products') {
      delete data.buyPrice;
      if (data.recipe !== undefined) data.recipe = normalizeRecipe(data.recipe, id);
      // تطبيع أنواع ما تشترطه validProduct إن وُجدت بقيم تاريخية
      // خاطئة النوع: حذف صنف أو حفظه لا يفشل كله بسبب حقل قديم.
      // الحقل الغائب يبقى غائبًا (merge لا يمسح قيمة الخادم).
      // نص 'true'/'false' يُقرأ قبل boolOr في المخطط: المقارنة
      // القديمة (=== true / !== false) كانت تقلب deleted:'true'
      // إلى false وactive:'false' إلى true فيُبعث المحذوف/المخفي.
      if (data.name !== undefined) data.name = String(data.name || '').slice(0, 200);
      if (data.qty !== undefined) {
        const rawQty = numberOrZero(data.qty);
        if (rawQty < 0) negativeQtyCorrectedFrom = rawQty;
        data.qty = Math.min(1000000, Math.max(0, rawQty));
      }
      if (data.sellPrice !== undefined) data.sellPrice = roundCents(Math.min(100000000, Math.max(0, numberOrZero(data.sellPrice))));
      if (data.deleted !== undefined) data.deleted = isTrueFlag(data.deleted);
      if (data.active !== undefined) data.active = isActiveFlag(data.active);
      if (data.category !== undefined) data.category = String(data.category || '');
      if (data.barcode !== undefined) data.barcode = String(data.barcode || '');
      if (data.sizes !== undefined && !Array.isArray(data.sizes)) data.sizes = [];
      if (data.modifiers !== undefined && !Array.isArray(data.modifiers)) data.modifiers = [];
    }
    // السجل الموحد: أي سجل يُكتب من هنا يمر بمخطط data-schema
    // نفسه الذي يطبّع السجلات التاريخية — افتراضيات كاملة وأنواع
    // سليمة من أول كتابة، فلا يولد سجل ناقص ولا يبقى «قديم»
    // و«جديد». حركات المخزون سجل ثابت لا يُعاد كتابته من هنا.
    const schemaName = { parked: 'parkedOrders' }[name] || name;
    if (global.MatgarSchema && schemaName !== 'moves' && schemaName !== 'stockMoves'
      && global.MatgarSchema.COLLECTIONS.some(entry => entry.name === schemaName)) {
      const completed = global.MatgarSchema.withDefaults(schemaName, data, {
        adminUid: currentUid()
      });
      Object.keys(data).forEach(key => delete data[key]);
      Object.assign(data, completed);
      // وردية بلا رقم صالح: لا نخترع رقمًا قد يكرر وردية أخرى —
      // الحقل يُترك لقيمة الخادم (merge) والتطبيع الشامل يسنده
      // فوق أعلى رقم موجود فعلًا.
      if (schemaName === 'shifts'
        && !(Number.isInteger(data.shiftNo) && data.shiftNo >= 1
          && Number(item && item.shiftNo) === data.shiftNo)) {
        if (!(Number(item && item.shiftNo) >= 1)) delete data.shiftNo;
      }
      // التكلفة والهاش لا يعودان من باب المخطط.
      if (name === 'products') delete data.buyPrice;
      if (name === 'users') { delete data.password; delete data.passwordHash; }
      // createdAt/updatedAt الرقميان (مُكملان من date) يُكتبان
      // Timestamp كما بقية السجلات، لا رقمًا يخلط ترتيب الاستعلامات.
      ['createdAt', 'updatedAt', 'lastOrderAt'].forEach(field => {
        if (typeof data[field] === 'number' && data[field] > 0
          && global.firebase && global.firebase.firestore
          && global.firebase.firestore.Timestamp) {
          data[field] = timestampFromMillis(data[field]);
        }
      });
    }
    return negativeQtyCorrectedFrom === undefined
      ? { id, data }
      : { id, data, negativeQtyCorrectedFrom };
  }

  // توثيق تصفير مخزون سالب قديم عند الحفظ: كل تصحيح حركة دخول
  // موثقة (مصدر يدوي — للمدير) بمقدار العجز وسببه، فلا يختفي
  // العجز بصمت. أفضل جهد: فشل التوثيق (مثلًا كاشير بلا صلاحية
  // حركة يدوية) لا يُفشل حفظ المنتج نفسه الذي تم أصلًا.
  async function recordNegativeQtyCorrections(entries) {
    const uid = currentUid();
    if (!uid) return;
    // شكلان: إدخال entryFor ({id, data}) أو عملية كتابة ({ref, data}).
    const corrections = (Array.isArray(entries) ? entries : [])
      .map(entry => ({
        id: entry && (entry.id || (entry.ref && entry.ref.id)),
        data: entry && entry.data,
        from: entry && entry.negativeQtyCorrectedFrom
      }))
      .filter(item => item.id && typeof item.from === 'number'
        && item.from < 0 && item.data && typeof item.data.name === 'string');
    if (!corrections.length) return;
    const now = serverTimestamp();
    for (const item of corrections) {
      try {
        await collection('stockMoves').doc(createId()).set({
          productId: String(item.id),
          productName: String(item.data.name || ''),
          type: 'in',
          qty: Math.abs(item.from),
          reason: 'تصحيح مخزون سالب إلى صفر عند الحفظ — عجز قديم بلا مصدر، راجع أسباب العجز',
          saleId: '', source: 'manual', byUserId: uid, createdAt: now
        });
      } catch (_e) { /* أفضل جهد — الحفظ نفسه تم */ }
    }
  }

  /* ================= لقطة البذرة والاستعلامات ================= */
  function seedSnapshot(name, items) {
    const snapshot = new Map();
    (Array.isArray(items) ? items : []).forEach((item, index) => {
      const entry = entryFor(name, item, index);
      snapshot.set(entry.id, fingerprint(entry.data));
    });
    lastWritten.set(name, snapshot);
  }

  // كتابة دفعات batch (واجهة Web SDK) بدل bulkWriter غير الموجودة فيها —
  // كانت تخص Admin SDK فقط، فكان كل حفظ يرمي TypeError ويفشل بصمت.
  async function commitSets(ops) {
    for (let start = 0; start < ops.length; start += 400) {
      const batch = db().batch();
      ops.slice(start, start + 400).forEach(op => batch.set(op.ref, op.data, { merge: true }));
      await commitBatch(batch);
    }
  }

  // دفعة 5 (ب-1): حدّ اختياري لقراءة مجموعة كاملة — بلا حدّ تقرأ
  // readCollection كل المستندات؛ السقف شبكة أمان عند مواقع معروفة
  // الحجم (المنيو/الموظفون/فواتير الموظف). مسارات النسخ الكامل
  // (fetchFullHistory) تبقى بلا سقف عمدًا — النسخة تريد كل شيء.
  async function readCollection(name, limit) {
    let query = collection(name);
    // 16: حد كسري أصغر من 1 كان ينتج limit(0) فيعيد صفر مستندات.
    const cap = Math.floor(Number(limit));
    if (Number.isFinite(cap) && cap > 0) query = query.limit(cap);
    const snapshot = await query.get();
    return docsFromSnapshot(snapshot);
  }

  // قراءة بفلتر — للكاشير: مبيعاته هو فقط (القواعد تمنع قراءة مبيعات غيره).
  async function readFiltered(name, field, op, value, limit) {
    let query = collection(name).where(field, op, value);
    const cap = Math.floor(Number(limit));
    if (Number.isFinite(cap) && cap > 0) query = query.limit(cap);
    const snapshot = await query.get();
    return docsFromSnapshot(snapshot);
  }

  function timestampFromMillis(ms) {
    return global.firebase.firestore.Timestamp.fromMillis(Number(ms) || 0);
  }

  function isIndexError(err) {
    return !!err && (err.code === 'failed-precondition'
      || /requires an index/i.test(String(err.message || '')));
  }

  // دمج قوائم مستندات بلا تكرار (نفس المستند قد يظهر في استعلام createdAt
  // واستعلام date القديم معًا).
  function mergeById(...lists) {
    const byId = new Map();
    lists.forEach(list => (Array.isArray(list) ? list : []).forEach(item => {
      if (item && item.id !== undefined && !byId.has(String(item.id))) byId.set(String(item.id), item);
    }));
    return [...byId.values()];
  }

  function sortByDateDesc(items) {
    return items.map(withDate).sort((a, b) => Number(b.date || 0) - Number(a.date || 0));
  }

  function docsFromSnapshot(snapshot) {
    return snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
  }

  function historyFieldValue(field, ms) {
    return field === 'createdAt' ? timestampFromMillis(ms) : Number(ms) || 0;
  }

  // ح-4: فواتير زامَنها المدير يدويًا عن صاحبها تحمل cashierId
  // المدير وoriginalCashierId صاحبها — قراءة الكاشير بـ cashierId
  // وحده كانت تخفيها عنه فيُحرم من رؤية فاتورته. استعلام مفرد
  // بلا فهرس مركب جديد؛ مستندات كهذه نادرة (مزامنة مدير فقط).
  async function readOriginalCashierSales(currentUser) {
    if (!currentUser || normalizeRole(currentUser.role) !== 'cashier') return [];
    try {
      return await readFiltered('sales', 'originalCashierId', '==', String(currentUser.id), 3001);
    } catch (err) {
      // 16: خطأ الفهرس وحده يُبتلع؛ غيره (صلاحية/شبكة) يُرمى فلا
      // تختفي فواتير الكاشير من التقارير بصمت.
      if (isIndexError(err)) return [];
      throw err;
    }
  }

  // أحدث N مستند داخل النافذة: orderBy تصاعدي + limitToLast يبقي الفهرس
  // المركب الحالي للكاشير (cashierId + createdAt/date تصاعدي) صالحًا كما
  // هو، وللمدير فهرس مفرد. لا فهرس جديد لهذا التغيير.
  function limitedWindowQuery(base, field, startMs, limit) {
    return base
      .where(field, '>=', historyFieldValue(field, startMs))
      .orderBy(field, 'asc')
      .limitToLast(limit);
  }

  function rangeQuery(base, field, startMs, beforeMs) {
    let query = base.where(field, '>=', historyFieldValue(field, startMs));
    if (Number.isFinite(beforeMs)) {
      query = query.where(field, '<', historyFieldValue(field, beforeMs));
    }
    return query.orderBy(field, 'asc');
  }

  // نتيجة قراءة تاريخ محدودة: العناصر الأحدث، وهل قُصّت عند السقف، ومن
  // أي تاريخ البيانات مكتملة فعلًا. completeFromMs هو ما تعتمد عليه
  // التقارير لتعرف إن كانت الفترة المعروضة كاملة أم تحتاج جلبًا إضافيًا.
  function historyResult(items, limit, startMs, queryHitLimit) {
    const sorted = sortByDateDesc(items)
      // ح-8: تاريخ نصي ISO أو createdAt فقط — Number() كان يسقطهما
      // من النافذة رغم وصولهما من الاستعلام.
      .filter(item => timestampMillis(item.date || item.createdAt) >= startMs);
    const sliced = sorted.slice(0, limit);
    const loadedFromMs = sliced.length
      // ح-8: Number() على تاريخ نصي يعطي NaN فيتسرب لـ completeFromMs؛
      // مع withDate قبله لا يصل ISO حيًا، لكن timestampMillis يحمي
      // أي مسار مستقبلي يمرر مستندات خامًا ويحسب ISO والرقمي معًا.
      ? timestampMillis(sliced[sliced.length - 1].date || sliced[sliced.length - 1].createdAt) || startMs
      : startMs;
    const truncated = !!queryHitLimit || sorted.length > limit;
    return {
      items: sliced,
      limit,
      truncated,
      loadedFromMs,
      completeFromMs: truncated ? loadedFromMs + 1 : startMs
    };
  }

  function salesBaseQuery(currentUser) {
    return normalizeRole(currentUser && currentUser.role) === 'cashier'
      ? collection('sales').where('cashierId', '==', String(currentUser.id))
      : collection('sales');
  }

  // استعلاما التاريخ المزدوجان: المستندات الجديدة تحمل createdAt
  // (Timestamp الخادم) والقديمة المرحّلة تحمل date عدديًا فقط.
  function salesHistoryQueries(currentUser, startMs, beforeMs, limit) {
    const base = salesBaseQuery(currentUser);
    return ['createdAt', 'date'].map(field => limit
      ? limitedWindowQuery(base, field, startMs, limit)
      : rangeQuery(base, field, startMs, beforeMs));
  }

  function movesHistoryQueries(startMs, beforeMs, limit) {
    const base = collection('stockMoves');
    return ['createdAt', 'date'].map(field => limit
      ? limitedWindowQuery(base, field, startMs, limit)
      : rangeQuery(base, field, startMs, beforeMs));
  }

  // مبيعات داخل نافذة زمنية وبسقف عددي معًا — أيهما أصغر. كل استعلام من
  // استعلامي createdAt/date محدود بالسقف نفسه، ثم يُدمجان ويُقصّان
  // للأحدث؛ في البيانات الحالية (createdAt فقط) القراءة هي السقف نفسه،
  // وفي خليط قديم/جديد ضخم الحد الأقصى ضعف السقف لا تاريخ المتجر كله.
  // الكاشير يحتاج cashierId + التاريخ (فهرس مركب معرّف أصلًا)؛ إن لم
  // يُبنَ بعد، البديل قراءة مبيعاته وتصفيتها وقصّها محليًا — صحيح دائمًا
  // لكن قراءاته غير محدودة حتى يُبنى الفهرس.
  async function readSalesWindow(currentUser, startMs) {
    const isCashier = normalizeRole(currentUser && currentUser.role) === 'cashier';
    try {
      const snapshots = await Promise.all(
        salesHistoryQueries(currentUser, startMs, Infinity, SALES_HISTORY_LIMIT + 1)
          .map(query => query.get()));
      // ح-4: فواتير صاحبها الأصلي التي زامَنها المدير عنه.
      const originals = isCashier ? await readOriginalCashierSales(currentUser) : [];
      const result = historyResult(
        mergeById(...snapshots.map(docsFromSnapshot), originals),
        SALES_HISTORY_LIMIT,
        startMs,
        snapshots.some(snapshot => snapshot.size > SALES_HISTORY_LIMIT));
      // دفعة 3 (31): تُمرَّر لـ readOpenShiftSales فلا يُعاد الاستعلام.
      result.originals = originals;
      return result;
    } catch (err) {
      if (!isCashier || !isIndexError(err)) throw err;
      const own = await readFiltered('sales', 'cashierId', '==', String(currentUser.id), 3001);
      const originals = await readOriginalCashierSales(currentUser);
      const result = historyResult(mergeById(own, originals), SALES_HISTORY_LIMIT, startMs, false);
      result.originals = originals;
      return result;
    }
  }

  // حركات مخزون داخل النافذة وبسقف عددي — نفس منطق createdAt/date.
  async function readMovesWindowDetailed(startMs) {
    // بلا بداية صريحة: بداية النافذة (90 يومًا) لا 0 — مرشح
    // historyResult يقارن `>= startMs` فـ undefined كان يُسقط الكل.
    const start = Number(startMs) > 0 ? startMs : historyWindowStart();
    const snapshots = await Promise.all(
      movesHistoryQueries(start, Infinity, MOVES_HISTORY_LIMIT + 1)
        .map(query => query.get()));
    return historyResult(
      mergeById(...snapshots.map(docsFromSnapshot)),
      MOVES_HISTORY_LIMIT,
      start,
      snapshots.some(snapshot => snapshot.size > MOVES_HISTORY_LIMIT));
  }

  async function readMovesWindow(startMs) {
    return (await readMovesWindowDetailed(startMs)).items;
  }

  // مبيعات الوردية المفتوحة وحدها مهما كان عمرها، حتى يبقى حساب نقدها
  // صحيحًا دون تمديد نافذة القراءة كلها لبدايتها (وردية منسية منذ شهور
  // كانت ستسحب مبيعات الشهور كلها). للكاشير فهرس مركب cashierId+shiftId
  // مع بديل قراءة مبيعاته وتصفيتها إن لم يُبنَ بعد.
  async function readOpenShiftSales(currentUser, shifts, prefetchedOriginals) {
    const openShifts = (Array.isArray(shifts) ? shifts : [])
      .filter(shift => !isDeletedFlag(shift.deleted) && shift.status === 'open'
        && (!currentUser || String(shift.openedById || '') === String(currentUser.id)
          || isOrphanShift(shift)));
    if (!openShifts.length) return [];
    const isCashier = normalizeRole(currentUser && currentUser.role) === 'cashier';
    // ح-4: فواتير وردية مفتوحة زامَنها المدير عن صاحبها (cashierId
    // المدير) تدخل في حساب نقد وردية صاحبها وإلا نقص متوقعها.
    // دفعة 3 (31): تُمرَّر جاهزة من readSalesWindow فلا تُقرأ مرتين.
    const originals = isCashier
      ? (Array.isArray(prefetchedOriginals) ? prefetchedOriginals : await readOriginalCashierSales(currentUser))
      : [];
    const lists = await Promise.all(openShifts.map(async shift => {
      if (!isCashier) {
        const snapshot = await collection('sales').where('shiftId', '==', String(shift.id)).get();
        return docsFromSnapshot(snapshot);
      }
      try {
        const snapshot = await collection('sales')
          .where('cashierId', '==', String(currentUser.id))
          .where('shiftId', '==', String(shift.id))
          .get();
        return docsFromSnapshot(snapshot);
      } catch (err) {
        if (!isIndexError(err)) throw err;
        const own = await readFiltered('sales', 'cashierId', '==', String(currentUser.id), 3001);
        return own.filter(item => String(item.shiftId || '') === String(shift.id));
      }
    }));
    return mergeById(...lists, originals.filter(item =>
      openShifts.some(shift => String(item.shiftId || '') === String(shift.id))));
  }

  // طلبات مطبخ غير مسلّمة مهما كان عمرها (لكل موظف): طلب زميل
  // لم يُسلَّم يجب أن يظهر في مطبخ الكاشير وطاولته مشغولة، لا
  // يختفي لأنه ليس طلبه ولا لخروجه من النافذة. returned == false
  // شرط القواعد للرؤية التشغيلية (المرتجع لا يعود للوحة)؛
  // والقديم بلا returned/kitchenStatus يصله readLegacyOperational
  // أدناه (ح-2: غياب الحقل لا يطابق where أبدًا).
  // الأحدث أولًا وبحد 200 حتى لا يبتلع تراكم قديم ضخم الحصة.
  async function readKitchenPending() {
    try {
      const snapshot = await collection('sales')
        .where('returned', '==', false)
        .where('kitchenStatus', 'in', ['new', 'preparing', 'ready'])
        .orderBy('createdAt', 'desc')
        .limit(200)
        .get();
      return docsFromSnapshot(snapshot);
    } catch (err) {
      if (isIndexError(err)) {
        // الفهرس المركب (returned + kitchenStatus + createdAt) غير
        // مبني بعد: نفس الفلاتر بلا ترتيب خادمي (مساواة/احتواء
        // بفهارس مفردة) وترتيب محلي — بدل إفراغ شاشة المطبخ بصمت.
        const snapshot = await collection('sales')
          .where('returned', '==', false)
          .where('kitchenStatus', 'in', ['new', 'preparing', 'ready'])
          .limit(200)
          .get();
        return sortByDateDesc(docsFromSnapshot(snapshot));
      }
      throw err;
    }
  }

  // طلبات توصيل مفتوحة لكل موظف (جديد/في الطريق، غير مرتجعة):
  // لوحة التوصيل تشغيلية لا تقرير — طلب زميل خرج للتوصيل يجب أن
  // يراه من يستلم الهاتف. المنتهي/المرتجع لا يصل.
  async function readDeliveryOpen() {
    const snapshot = await collection('sales')
      .where('returned', '==', false)
      .where('deliveryStatus', 'in', ['new', 'on_way'])
      .limit(200)
      .get();
    return sortByDateDesc(docsFromSnapshot(snapshot));
  }

  // ح-2: طلب تشغيلي مفتوح كما تعرّفه القواعد operationalSale
  // حرفيًا، مع مرتجع بصيغه القديمة كلها (isReturnedLegacy) حتى
  // لا يعود مرتجع status/returnedAt للوحة. الحالة الغائبة/الغريبة
  // لصالة/توصيل تُطبَّع محليًا إلى 'new' (لا تُكتب) فتظهر على
  // اللوحتين، وأول تقديم حالة يكتبها صريحة فيشفى المستند.
  function operationalOnly(sales) {
    return (Array.isArray(sales) ? sales : []).filter(sale => {
      if (!sale || isReturnedLegacy(sale)) return false;
      const type = sale.restaurantOrder && sale.restaurantOrder.orderType;
      return ['new', 'preparing', 'ready'].includes(sale.kitchenStatus)
        || ['new', 'on_way'].includes(sale.deliveryStatus)
        || (type === 'dine_in'
          && !['new', 'preparing', 'ready', 'served'].includes(sale.kitchenStatus))
        || (type === 'delivery'
          && !['new', 'on_way', 'delivered'].includes(sale.deliveryStatus));
    }).map(sale => {
      const type = sale.restaurantOrder && sale.restaurantOrder.orderType;
      const patch = {};
      if (type === 'dine_in'
        && !['new', 'preparing', 'ready', 'served'].includes(sale.kitchenStatus)) {
        patch.kitchenStatus = 'new';
      }
      if (type === 'delivery'
        && !['new', 'on_way', 'delivered'].includes(sale.deliveryStatus)) {
        patch.deliveryStatus = 'new';
      }
      return Object.keys(patch).length ? { ...sale, ...patch } : sale;
    });
  }

  // ح-2: القديم بلا حقول حالة لا يطابقه أي where على الحالة أو
  // returned (الغائب خارج الفهرس)، فالحقل الوحيد المضمون هو نوع
  // الطلب نفسه: صالة/توصيل بحد 200 لكل نوع، والتصفية المحلية
  // operationalOnly تُبقي المفتوح فقط (المسلّم/المرتجع/المنتهي
  // يسقط محليًا). إن رفضت القواعد قائمة نوع الطلب حيًا (القواعد
  // ليست مرشحًا — تحتاج إثباتًا من قيود الاستعلام، يُحسم في
  // محاكي CI/حيًا بعد الرفع) يرجع فارغًا ولا يكسر التحميل ولا
  // المسار الرئيسي المثبت أعلاه.
  function legacyOperationalQuery(orderType) {
    return collection('sales')
      .where('restaurantOrder.orderType', '==', orderType)
      .limit(200);
  }
  async function readLegacyOperational() {
    const lists = await Promise.all(['dine_in', 'delivery'].map(orderType =>
      legacyOperationalQuery(orderType).get()
        .then(docsFromSnapshot)
        .catch(() => [])));
    return mergeById(...lists);
  }

  // الرؤية التشغيلية الكاملة للكاشير: مطبخ + توصيل مفتوحان من
  // كل الموظفين، في قائمة منفصلة عن مبيعاته حتى لا تدخل طلبات
  // الزملاء تقاريره/ورديته. بلا تكاليف (productCosts مقفلة
  // بالقواعد) وبلا تاريخ منتهٍ (القواعد تقصرها على المفتوح).
  async function readOperationalSales() {
    const [kitchen, delivery, legacy] = await Promise.all([
      readKitchenPending(), readDeliveryOpen(), readLegacyOperational()
    ]);
    return operationalOnly(mergeById(kitchen, delivery, legacy));
  }

  // جلب فترة محددة عند الطلب فقط (تقرير أسبوع/شهر/الكل عند حجم كبير، أو
  // نسخة كاملة): بلا سقف عددي لأن المستخدم وافق بعد تحذير الحصة، لكن
  // مقيد بالفترة المطلوبة بدل قراءة ما هو محمّل أصلًا مرة أخرى.
  async function fetchSalesBetween(currentUser, startMs, beforeMs) {
    const fromMs = Math.max(0, Number(startMs) || 0);
    const untilMs = Number.isFinite(beforeMs) ? Number(beforeMs) : Infinity;
    const isCashier = normalizeRole(currentUser && currentUser.role) === 'cashier';
    try {
      const snapshots = await Promise.all(
        salesHistoryQueries(currentUser, fromMs, untilMs, 0).map(query => query.get()));
      // ح-4: فواتير صاحبها الأصلي التي زامَنها المدير عنه.
      const originals = isCashier ? await readOriginalCashierSales(currentUser) : [];
      return sortByDateDesc(mergeById(...snapshots.map(docsFromSnapshot), originals))
        .filter(item => timestampMillis(item.date || item.createdAt) >= fromMs && timestampMillis(item.date || item.createdAt) < untilMs);
    } catch (err) {
      if (!isCashier || !isIndexError(err)) throw err;
      const own = await readFiltered('sales', 'cashierId', '==', String(currentUser.id), 3001);
      const originals = await readOriginalCashierSales(currentUser);
      return sortByDateDesc(mergeById(own, originals))
        .filter(item => timestampMillis(item.date || item.createdAt) >= fromMs && timestampMillis(item.date || item.createdAt) < untilMs);
    }
  }

  // مصروفات فترة عند الطلب (ملخص شهري أقدم من نافذة الدخول): بلا هذا
  // كان التقرير يجلب فواتير الشهر القديم ويعرض مصروفاته صفرًا كأنه
  // مكتمل. حقل date وحده فلا فهرس مركب مطلوب.
  async function fetchExpensesBetween(startMs, beforeMs) {
    const fromMs = Math.max(0, Number(startMs) || 0);
    const untilMs = Number.isFinite(beforeMs) ? Number(beforeMs) : Infinity;
    let query = collection('expenses').where('date', '>=', fromMs);
    if (Number.isFinite(untilMs)) query = query.where('date', '<', untilMs);
    const docs = await query.orderBy('date', 'desc').get().then(docsFromSnapshot);
    // ح-8: تاريخ نصي ISO يُحسب في الفترة بدل سقوطه بـ Number().
    return docs.filter(item => timestampMillis(item.date || item.createdAt) >= fromMs && timestampMillis(item.date || item.createdAt) < untilMs);
  }

  // م-20: ورديات فترة عند الطلب — اكتمال التقرير كان يشترط
  // الورديات ولا طريق لجلب الناقص منها فيبقى «جزئيًا» للأبد.
  // الكاشير وردياته هو فقط (قواعده)، والمدير الكل. المحذوفة
  // تُستبعد كقراءة الدخول.
  async function fetchShiftsBetween(currentUser, startMs, beforeMs) {
    const fromMs = Math.max(0, Number(startMs) || 0);
    const untilMs = Number.isFinite(beforeMs) ? Number(beforeMs) : Infinity;
    const isCashier = normalizeRole(currentUser && currentUser.role) === 'cashier';
    let query = collection('shifts');
    if (isCashier) query = query.where('openedById', '==', String(currentUser.id));
    query = query.where('openedAt', '>=', fromMs);
    if (Number.isFinite(untilMs)) query = query.where('openedAt', '<', untilMs);
    try {
      const docs = await query.orderBy('openedAt', 'desc').get().then(docsFromSnapshot);
      return docs.filter(shift => !isDeletedFlag(shift.deleted)
        && timestampMillis(shift.openedAt) >= fromMs
        && timestampMillis(shift.openedAt) < untilMs);
    } catch (err) {
      if (!isCashier || !isIndexError(err)) throw err;
      const own = await readFiltered('shifts', 'openedById', '==', String(currentUser.id), 401);
      return own.filter(shift => !isDeletedFlag(shift.deleted)
        && timestampMillis(shift.openedAt) >= fromMs
        && timestampMillis(shift.openedAt) < untilMs);
    }
  }

  // تقدير حجم جلب تاريخي قبل تنفيذه، بعدّ التجميع (count) بدل قراءة
  // المستندات: كل استعلام عدّ يُحسب قراءة لكل 1000 مدخل فهرس مطابق
  // بحد أدنى قراءة واحدة. العدد حد أعلى لأن مستندًا يحمل الحقلين معًا
  // قد يُعد مرتين. إن تعذر العدّ (SDK قديم/فهرس ناقص) نرجع null فيحذّر
  // التطبيق تحذيرًا عامًا بدل ادعاء رقم.
  async function countQueries(queries) {
    let documents = 0;
    let aggregationReads = 0;
    for (const query of queries) {
      if (!query || typeof query.count !== 'function') return null;
      const snapshot = await query.count().get();
      const count = Number(snapshot.data().count || 0);
      documents += count;
      aggregationReads += Math.max(1, Math.ceil(count / 1000));
    }
    return { documents, aggregationReads };
  }

  async function estimateHistoryFetch(currentUser, options) {
    const opts = options || {};
    const startMs = Math.max(0, Number(opts.startMs) || 0);
    const beforeMs = Number.isFinite(opts.beforeMs) ? Number(opts.beforeMs) : Infinity;
    const parts = [];
    try {
      if (opts.fullHistory) {
        // عدّ كل ما يجلبه fetchFullHistory فعلًا (+ دفتر النسخة) —
        // مجموعات ناقصة كانت تجعل التقدير أقل من القراءات الحقيقية
        // فيمرّ جلب ضخم بلا تحذير. للكاشير ما يقرأه وحده: عدّ
        // مجموعة للمدير في القواعد يفشل فيُفسد التقدير كله (18).
        const isCashier = currentUser
          && normalizeRole(currentUser.role) === 'cashier';
        parts.push(await countQueries([salesBaseQuery(currentUser)]));
        if (isCashier) {
          parts.push(await countQueries([collection('returnAdjustments')
            .where('cashierId', '==', String(currentUser.id))]));
        } else {
          for (const name of ['stockMoves', 'expenses', 'customers',
            'productCosts', 'purchaseOrders', 'stockCounts', 'shifts',
            'parkedOrders', 'returnAdjustments', 'saleCosts']) {
            parts.push(await countQueries([collection(name)]));
          }
          // التدقيق والدفتر يُجلَبان بسقف 5000 (+1 لكشف القصّ).
          for (const name of ['auditLog', 'ledgerMoves']) {
            const counted = await countQueries([collection(name)]);
            parts.push(counted && {
              documents: Math.min(counted.documents, 5001),
              aggregationReads: counted.aggregationReads
            });
          }
        }
      } else if (opts.includeSales !== false) {
        parts.push(await countQueries(salesHistoryQueries(currentUser, startMs, beforeMs, 0)));
      }
      if (!opts.fullHistory && opts.includeMoves) {
        parts.push(await countQueries(movesHistoryQueries(startMs, beforeMs, 0)));
      }
      if (!opts.fullHistory && opts.includeShifts) {
        let shiftsQuery = collection('shifts');
        if (currentUser && normalizeRole(currentUser.role) === 'cashier') {
          shiftsQuery = shiftsQuery.where('openedById', '==', String(currentUser.id));
        }
        shiftsQuery = shiftsQuery.where('openedAt', '>=', startMs);
        if (Number.isFinite(beforeMs)) shiftsQuery = shiftsQuery.where('openedAt', '<', beforeMs);
        parts.push(await countQueries([shiftsQuery]));
      }
      if (!opts.fullHistory && opts.includeExpenses) {
        let expensesQuery = collection('expenses').where('date', '>=', startMs);
        if (Number.isFinite(beforeMs)) expensesQuery = expensesQuery.where('date', '<', beforeMs);
        parts.push(await countQueries([expensesQuery]));
      }
    } catch (_) {
      return { documents: null, estimatedReads: null, exact: false };
    }
    if (!parts.length || parts.some(part => !part)) {
      return { documents: null, estimatedReads: null, exact: false };
    }
    const documents = parts.reduce((sum, part) => sum + part.documents, 0);
    const aggregationReads = parts.reduce((sum, part) => sum + part.aggregationReads, 0);
    return {
      documents,
      estimatedReads: documents + aggregationReads,
      exact: false, // حد أعلى: مستند بالحقلين قد يُعد مرتين
      threshold: LARGE_HISTORY_FETCH_THRESHOLD
    };
  }

  // التاريخ الكامل عند الطلب للنسخ الاحتياطي فقط — النسخة يجب أن تكون
  // كاملة لا نافذة 90 يومًا، وثمن قراءتها الكاملة يُدفع مرة عند إنشائها
  // بطلب صريح من المدير وبعد تحذير الحصة، لا عند كل دخول.
  async function fetchFullHistory(currentUser) {
    const isCashier = normalizeRole(currentUser && currentUser.role) === 'cashier';
    const [sales, moves, expenses, customers, productCosts, purchaseOrders, stockCounts, shifts, parkedOrders, returnAdjustments, saleCosts, auditLog] = await Promise.all([
      // 18: فواتير الكاشير تشمل ما زامنه المدير عنه
      // (originalCashierId)؛ والحركات والمصروفات للمدير في
      // القواعد — قراءتها بلا فلتر كانت تفشل نسخة الكاشير كلها
      // بـ permission-denied. null لا [] حتى لا تمسح حالة الجهاز
      // عند بناء النسخة (buildBackupPayload يقع لحالة الجهاز).
      isCashier
        ? Promise.all([
            readFiltered('sales', 'cashierId', '==', String(currentUser.id)),
            readOriginalCashierSales(currentUser)
          ]).then(([own, originals]) => mergeById(own, originals))
        : readCollection('sales'),
      isCashier ? Promise.resolve(null) : readCollection('stockMoves'),
      isCashier ? Promise.resolve(null) : readCollection('expenses'),
      // قائمة العملاء والتكلفة وأوامر الشراء والجرد للمدير فقط في
      // القواعد؛ الكاشير لا يقرأها أصلًا.
      isCashier ? Promise.resolve([]) : readCollection('customers'),
      isCashier ? Promise.resolve([]) : readCollection('productCosts'),
      isCashier ? Promise.resolve([]) : readCollection('purchaseOrders'),
      isCashier ? Promise.resolve([]) : readCollection('stockCounts'),
      // الورديات والطلبات المعلقة كانتا تؤخذان من الحالة المحلية
      // المقصوصة (300/200) فتُمسح القديمة عند الاستعادة — تُجلبان
      // كاملتين للمدير هنا.
      isCashier ? Promise.resolve(null) : readCollection('shifts'),
      isCashier ? Promise.resolve(null) : readCollection('parkedOrders'),
      // ح-3: قيود المردود سجلات محاسبية — النسخة بلا إكمالها تفقدها.
      // دفعة 3 (6): الكاشير قيوده هو + ما استرجعه هو (returnedBy).
      isCashier ? Promise.all([
          readFiltered('returnAdjustments', 'cashierId', '==', String(currentUser.id)),
          readFiltered('returnAdjustments', 'returnedBy', '==', String(currentUser.id))
            .catch(err => { if (isIndexError(err)) return []; throw err; })
        ]).then(([own, returned]) => mergeById(own, returned))
        : readCollection('returnAdjustments'),
      // المرحلة 3-3: لقطات تكلفة وقت البيع (مدير فقط) — كاملة
      // في النسخة كما المبيعات، لا مقصوصة بسقف النافذة.
      isCashier ? Promise.resolve([]) : readCollection('saleCosts'),
      // المرحلة 3-6: سجل التدقيق في النسخة (مدير فقط) — أحدث
      // 5000 قيد؛ الاستعادة لا تعيده (قواعده تمنع الكتابة باسم
      // غير الكاتب)، فيبقى في الملف مرجعًا لا يُفقد.
      isCashier ? Promise.resolve({ items: [], truncated: false })
        : readAuditLogWindow()
    ]);
    return {
      sales: sortByDateDesc(sales),
      ...(moves ? { moves: sortByDateDesc(moves) } : {}),
      ...(expenses ? { expenses: expenses.filter(item => !isDeletedFlag(item.deleted)) } : {}),
      customers,
      productCosts,
      purchaseOrders: sortByDateDesc(purchaseOrders),
      stockCounts: sortByDateDesc(stockCounts),
      ...(shifts ? { shifts: sortByDateDesc(shifts) } : {}),
      ...(parkedOrders ? { parkedOrders } : {}),
      ...(returnAdjustments ? { returnAdjustments: sortByDateDesc(returnAdjustments) } : {}),
      ...(saleCosts.length ? { saleCosts: sortByDateDesc(saleCosts) } : {}),
      ...(auditLog.items.length ? { auditLog: auditLog.items, auditLogTruncated: auditLog.truncated } : {})
    };
  }

  // لقطات تكلفة وقت البيع داخل نافذة (مدير فقط): حقل soldAtMs
  // رقمي، فلا فهرس مركب. startMs=0 = كل التاريخ (للنسخة الكاملة).
  async function readSaleCostsWindow(startMs) {
    let query = collection('saleCosts').orderBy('soldAtMs', 'desc').limit(SALES_HISTORY_LIMIT + 1);
    if (Number(startMs) > 0) query = collection('saleCosts').where('soldAtMs', '>=', Number(startMs)).orderBy('soldAtMs', 'desc').limit(SALES_HISTORY_LIMIT + 1);
    const snapshot = await query.get();
    return docsFromSnapshot(snapshot);
  }

  // سجل التدقيق للنسخة: أحدث 5000 قيد فقط (بلا سقف كان يقرأ
  // السجل كله في كل نسخة) مع علم قصّ صريح.
  async function readAuditLogWindow() {
    const snapshot = await collection('auditLog')
      .orderBy('createdAt', 'desc').limit(5000 + 1).get();
    const items = docsFromSnapshot(snapshot);
    return { items: items.slice(0, 5000), truncated: items.length > 5000 };
  }

  // ورديات الكاشير التي يجب أن تصله دائمًا: وردياته المؤرخة
  // (أحدث limit)، وردياته المفتوحة ولو بلا openedAt (orderBy
  // يستبعد غائب الحقل فتختفي وردية مفتوحة لا تُغلق)، واليتيمة
  // المفتوحة بمالك فارغ/‏null صريح، ووردية مؤشره activeShiftId
  // ولو بلا حقل مالك أصلًا (غياب الحقل لا يطابق أي where،
  // فالمؤشر هو الطريق الوحيد إليها بلا كشف ورديات الزملاء).
  // المفتوحة لا تُقصّ بالسقف أبدًا؛ القصّ للتاريخ المغلق فقط.
  async function readCashierShifts(uid, limit, activeShiftId) {
    const cap = Math.max(1, Math.floor(Number(limit) || 100));
    const datedPromise = collection('shifts').where('openedById', '==', String(uid))
      .orderBy('openedAt', 'desc').limit(cap + 1).get().then(docsFromSnapshot)
      .catch(err => {
        if (!isIndexError(err)) throw err;
        return readFiltered('shifts', 'openedById', '==', String(uid), cap + 1);
      });
    const openQuery = owner => collection('shifts')
      .where('openedById', '==', owner).where('status', '==', 'open')
      .limit(20).get().then(docsFromSnapshot);
    const pointerPromise = activeShiftId
      ? collection('shifts').doc(String(activeShiftId)).get()
        .then(snap => (snap.exists ? [{ id: snap.id, ...snap.data() }] : []))
        .catch(() => [])
      : Promise.resolve([]);
    const [dated, ownOpen, orphanEmpty, orphanNull, pointer] = await Promise.all([
      datedPromise, openQuery(String(uid)), openQuery(''), openQuery(null), pointerPromise
    ]);
    const merged = mergeById(ownOpen, orphanEmpty, orphanNull, pointer, dated)
      .sort((a, b) => timestampMillis(b.openedAt) - timestampMillis(a.openedAt));
    const open = merged.filter(shift => shift.status === 'open');
    const closed = merged.filter(shift => shift.status !== 'open');
    const items = [...open, ...closed.slice(0, Math.max(0, cap - open.length))]
      .sort((a, b) => timestampMillis(b.openedAt) - timestampMillis(a.openedAt));
    const datedKept = items.map(shift => timestampMillis(shift.openedAt)).filter(ms => ms > 0);
    return {
      items,
      truncated: dated.length > cap,
      loadedFromMs: datedKept.length ? Math.min(...datedKept) : 0
    };
  }

  // الكاشير يقرأ سجله هو فقط + مبيعاته هو فقط؛ المدير يقرأ كل شيء.
  // المبيعات والحركات بنافذة 90 يومًا، وباقي المجموعات محدودة الحجم
  // بطبيعتها (منيو، مستخدمون، ورديات — رقم الوردية يعتمد على عددها كله)
  // فتُقرأ كاملة. مبيعات الوردية المفتوحة تُجلب وحدها مهما كان عمرها
  // (انظر readOpenShiftSales) حتى لا يمدّد عمر وردية منسية النافذة كلها.
  // currentUser اختياري: قبل تسجيل الدخول يُقرأ كل شيء (وأي رفض من القواعد
  // يلتقطه loadAll كالمعتاد ويحوّل للوضع الاحتياطي).
  async function readState(currentUser) {
    const isCashier = normalizeRole(currentUser && currentUser.role) === 'cashier';
    const usersPromise = isCashier
      ? collection('users').doc(String(currentUser.id)).get()
        .then(snap => (snap.exists ? [{ id: snap.id, ...snap.data() }] : []))
      : readCollection('users', 1000);
    const windowStart = historyWindowStart();
    // قراءات الدخول مسقوفة وبحسب الدور: الكاشير يقرأ مصروفات ورديته
    // المفتوحة فقط ولا الموردين، ووردياته هو واليتيمة؛ المدير يقرأ
    // مصروفات النافذة وأحدث الورديات. المعلّقة تشغيلية لكل موظف
    // (طاولة بتنتظر الحساب بطلب زميل لا تظهر متاحة) وتعديلها
    // لصاحبها/المدير فقط بالقواعد. التاريخ الأقدم يصل عند الطلب
    // للتقارير/النسخة الكاملة، فلا تنمو قراءة الدخول بلا حد.
    // الطلبات المعلقة بسقف 200 مع كشف القصّ: بلا العلم كان الكاشير
    // يرى أحدث 200 طلبًا فقط ويظنها كل المعلقة، فتختفي الأقدم بصمت.
    const parkedPromise = collection('parkedOrders').limit(201).get()
      .then(docsFromSnapshot)
      .then(items => ({ items: items.slice(0, 200), truncated: items.length > 200 }));
    // حد +1 لكشف القصّ: مصروفات مقصوصة أو أقدم من النافذة يجب أن
    // تُعلِّم التقرير «جزئي» لا أن تظهر صفرًا صامتًا.
    const shiftsLimit = isCashier ? 100 : 300;
    const shiftsPromise = isCashier
      ? usersPromise.then(users => readCashierShifts(
          currentUser.id, shiftsLimit, users[0] && users[0].activeShiftId))
        .then(result => ({
          ...result,
          loadedFromMs: result.loadedFromMs || windowStart
        }))
      // المدير: أحدث المؤرخة + كل المفتوحة ولو بلا openedAt/مالك
      // (orderBy وحده كان يخفي يتيمة مفتوحة عن المدير نفسه).
      : Promise.all([
          collection('shifts').orderBy('openedAt', 'desc')
            .limit(shiftsLimit + 1).get().then(docsFromSnapshot),
          collection('shifts').where('status', '==', 'open')
            .limit(100).get().then(docsFromSnapshot)
        ]).then(([dated, open]) => {
          const merged = mergeById(open, dated)
            .sort((a, b) => timestampMillis(b.openedAt) - timestampMillis(a.openedAt));
          const openKept = merged.filter(shift => shift.status === 'open');
          const closed = merged.filter(shift => shift.status !== 'open');
          const items = [...openKept,
            ...closed.slice(0, Math.max(0, shiftsLimit - openKept.length))];
          const datedKept = items.map(shift => timestampMillis(shift.openedAt))
            .filter(ms => ms > 0);
          return {
            items,
            truncated: dated.length > shiftsLimit,
            loadedFromMs: datedKept.length ? Math.min(...datedKept) : windowStart
          };
        });
    // م-18: الكاشير يقرأ مصروفات وردياته المفتوحة المربوطة بها فقط
    // (القواعد تتحقق من مالك الوردية) — بلا مصروفات كان يغلق بمتوقع
    // بلا خصم بينما المدير يحسبها. المدير كما كان بنافذة التاريخ.
    const expensesPromise = isCashier
      ? shiftsPromise.then(async shiftsResult => {
          const openIds = shiftsResult.items
            .filter(shift => shift && shift.status === 'open'
              && !isDeletedFlag(shift.deleted)
              && (String(shift.openedById || '') === String(currentUser.id)
                || isOrphanShift(shift)))
            .map(shift => String(shift.id)).slice(0, 10);
          if (!openIds.length) {
            return { items: [], completeFromMs: windowStart, truncated: false };
          }
          const snapshot = await collection('expenses')
            .where('shiftId', 'in', openIds).limit(501).get();
          const items = docsFromSnapshot(snapshot);
          return {
            items: items.slice(0, 500),
            truncated: items.length > 500,
            completeFromMs: windowStart
          };
        })
      : collection('expenses').where('date', '>=', windowStart).orderBy('date', 'desc').limit(3001).get()
          .then(docsFromSnapshot)
          .then(items => {
            const truncated = items.length > 3000;
            const kept = truncated ? items.slice(0, 3000) : items;
            const oldest = kept.length ? timestampMillis(kept[kept.length - 1].date) : windowStart;
            return { items: kept, truncated, completeFromMs: truncated ? oldest + 1 : windowStart };
          })
          .catch(err => {
            if (!isIndexError(err)) throw err;
            return collection('expenses').limit(3000).get().then(docsFromSnapshot)
              .then(items => ({ items, truncated: items.length >= 3000, completeFromMs: null }));
          });
    // مجموعات المدير فقط: التكلفة السرية وأوامر الشراء والجرد.
    // الكاشير لا يطلبها أصلًا (القواعد تمنعها عنه منعًا كاملًا)،
    // وأوامر الشراء/الجرد بسقف أحدث ما يكفي الشاشة حمايةً للحصة،
    // مع كشف القصّ حتى لا تختفي الأوامر والجلسات الأقدم بصمت.
    const adminOnly = (name, limit) => isCashier
      ? Promise.resolve({ items: [], truncated: false })
      : collection(name).orderBy('createdAt', 'desc').limit(limit + 1).get()
          .then(docsFromSnapshot)
          .then(items => ({ items: items.slice(0, limit), truncated: items.length > limit }))
          .catch(err => {
            if (!isIndexError(err)) throw err;
            return collection(name).limit(limit + 1).get().then(docsFromSnapshot)
              .then(items => ({ items: items.slice(0, limit), truncated: items.length > limit }));
          });
    // ح-3: قيود المردود (وردية مغلقة/غائبة): الكاشير قيوده هو
    // فقط (cashierId صاحب الفاتورة)، والمدير أحدث 500.
    // orderBy('createdAt') يستبعد بصمت أي قيد بلا createdAt من
    // النتيجة — فيُدمج مع قراءة ثانية بلا ترتيب تلتقط البلا تاريخ،
    // ويُعلن القصّ (truncated) بدل عرض 500 قيد كأنها الكل.
    const readReturnAdjustmentsAdmin = async () => {
      const cap = 500;
      let ordered = [];
      try {
        ordered = await collection('returnAdjustments')
          .orderBy('createdAt', 'desc').limit(cap + 1).get()
          .then(docsFromSnapshot);
      } catch (err) {
        if (!isIndexError(err)) throw err;
        ordered = await collection('returnAdjustments').limit(cap + 1).get()
          .then(docsFromSnapshot);
      }
      // القراءة الثانية بلا ترتيب تلتقط البلا تاريخ دائمًا — لا
      // عند عدم بلوغ السقف فقط: عند بلوغه كانت البلا تاريخ تُفقد
      // كليًا وtotalKnown ينقصها (501 بدل 502).
      let extra = [];
      let extraHitCap = false;
      try {
        extra = await collection('returnAdjustments').limit(cap + 1).get()
          .then(docsFromSnapshot);
        extraHitCap = extra.length > cap;
      } catch (_e) { extra = []; }
      const merged = mergeById(ordered, extra);
      const sorted = sortByDateDesc(merged);
      return {
        items: sorted.slice(0, cap),
        truncated: ordered.length > cap || extraHitCap || sorted.length > cap,
        totalKnown: sorted.length
      };
    };
    const returnAdjustmentsPromise = isCashier
      // دفعة 3 (6): الكاشير يقرأ قيوده هو (cashierId) + ما استرجعه
      // هو (returnedBy) — مرتجع أمس لبائع آخر كان يختفي عنه.
      ? Promise.all([
          readFiltered('returnAdjustments', 'cashierId', '==', String(currentUser.id), 501),
          readFiltered('returnAdjustments', 'returnedBy', '==', String(currentUser.id), 501)
            .catch(err => { if (isIndexError(err)) return []; throw err; })
        ]).then(([own, returned]) => {
          const items = mergeById(own, returned);
          // 14: بلوغ سقف 501 في أي قراءة قصّ يُعلَن لا false ثابتة.
          return { items, truncated: own.length > 500 || returned.length > 500, totalKnown: items.length };
        })
      : readReturnAdjustmentsAdmin();
    const [products, categories, settings, users, suppliers, parkedResult, expensesResult, shiftsResult,
      productCosts, purchaseOrdersResult, stockCountsResult, returnAdjustmentsResult] = await Promise.all([
      readCollection('products', 5000),
      readCollection('categories', 1000),
      collection('settings').doc('main').get(),
      usersPromise,
      isCashier ? Promise.resolve([]) : readCollection('suppliers', 1000),
      parkedPromise,
      expensesPromise,
      shiftsPromise,
      isCashier ? Promise.resolve([]) : readCollection('productCosts', 5000),
      adminOnly('purchaseOrders', 200),
      adminOnly('stockCounts', 100),
      returnAdjustmentsPromise
    ]);
    const expenses = expensesResult.items;
    const shifts = shiftsResult.items;
    lastSettingsKeys = settings.exists ? Object.keys(settings.data() || {}) : [];
    // حركات المخزون لشاشة المكونات (مدير فقط)؛ الكاشير لا يحتاجها في
    // البيع/المتابعة/المطبخ، فلا يدفع كل جهاز كاشير 6000 قراءة عند الدخول.
    const emptyMoves = {
      items: [], limit: MOVES_HISTORY_LIMIT, truncated: false,
      loadedFromMs: windowStart, completeFromMs: windowStart
    };
    const [salesHistory, movesHistory, saleCosts] = await Promise.all([
      readSalesWindow(currentUser, windowStart),
      // المرحلة 3-8: حركات المخزون لا تُقرأ عند الدخول أصلًا —
      // كانت قراءتين × 6001 (createdAt + date) لكل مدير، ولا
      // تحتاجها إلا شاشة المخزون؛ maybeRefreshMoves تجلبها عند
      // فتحها (تحديث تزايدي). الدخول يوفّر حتى 12002 قراءة.
      Promise.resolve(emptyMoves),
      // المرحلة 3-3: لقطات تكلفة وقت البيع في النافذة (مدير فقط).
      isCashier ? Promise.resolve([]) : readSaleCostsWindow(windowStart)
    ]);
    // مبيعات الوردية المفتوحة تُجلب وحدها فقط إن كان السقف قد قصّ جزءًا
    // منها؛ إن فتحت بعد تاريخ اكتمال المبيعات فهي محمّلة أصلًا ولا نعيد
    // قراءتها. المقارنة بعدد فواتير الوردية المسجل خط دفاع ثانٍ.
    const loadedShiftCounts = new Map();
    salesHistory.items.forEach(sale => {
      const shiftId = String(sale.shiftId || '');
      if (shiftId) loadedShiftCounts.set(shiftId, (loadedShiftCounts.get(shiftId) || 0) + 1);
    });
    const shiftsNeedingSales = shifts.filter(shift =>
      !isDeletedFlag(shift.deleted) && shift.status === 'open'
      && (!currentUser || String(shift.openedById || '') === String(currentUser.id)
        || isOrphanShift(shift))
      && (timestampMillis(shift.openedAt) < salesHistory.completeFromMs
        || (Number(shift.salesCount || 0) > 0
          && (loadedShiftCounts.get(String(shift.id)) || 0) < Number(shift.salesCount || 0))));
    const openShiftSales = shiftsNeedingSales.length
      ? await readOpenShiftSales(currentUser, shiftsNeedingSales, salesHistory.originals)
      : [];
    // دفعة 3 (31): المدير لا يدفع 4 استعلامات تشغيلية عند الدخول —
    // طلبات المطبخ/التوصيل المفتوحة تُشتق من مبيعات النافذة
    // المحمّلة أصلًا (قيد: طلب مفتوح أقدم من نافذة 90 يومًا لا
    // يظهر للمدير عند الدخول؛ للكاشير تُجلب من الخادم كما كانت).
    const operationalSales = isCashier
      ? await readOperationalSales()
      : operationalOnly(mergeById(salesHistory.items, openShiftSales));
    const sales = isCashier
      ? mergeById(salesHistory.items, openShiftSales)
      : mergeById(salesHistory.items, operationalSales, openShiftSales);
    const result = {
      historyWindowStart: windowStart,
      salesWindowStart: windowStart,
      salesHistoryLimit: SALES_HISTORY_LIMIT,
      movesHistoryLimit: MOVES_HISTORY_LIMIT,
      movesLoaded: false,
      saleCosts,
      salesHistoryTruncated: salesHistory.truncated,
      movesHistoryTruncated: movesHistory.truncated,
      salesLoadedFromMs: salesHistory.loadedFromMs,
      movesLoadedFromMs: movesHistory.loadedFromMs,
      salesHistoryCompleteFromMs: salesHistory.completeFromMs,
      movesHistoryCompleteFromMs: movesHistory.completeFromMs,
      expensesHistoryCompleteFromMs: expensesResult.completeFromMs,
      expensesHistoryTruncated: expensesResult.truncated,
      shiftsHistoryTruncated: shiftsResult.truncated,
      shiftsLoadedFromMs: shiftsResult.loadedFromMs,
      parkedOrdersTruncated: parkedResult.truncated,
      // 14: بلوغ سقف قراءة المنتجات/التكاليف (5000) يُعلَن مقصوصًا
      // في لوحة الصحة بدل قصّ صامت لمنيو ضخم (قد يكون كاملًا عند
      // 5000 بالضبط — الإعلان «عند السقف» لا جزم بالنقص).
      productsTruncated: products.length >= 5000,
      productCostsTruncated: productCosts.length >= 5000,
      purchaseOrdersTruncated: purchaseOrdersResult.truncated,
      stockCountsTruncated: stockCountsResult.truncated,
      products: products.filter(item => !isDeletedFlag(item.deleted)),
      // المحذوفة تُقرأ من نفس القراءة (بلا قراءة إضافية) لكن في قائمة
      // منفصلة للسلة فقط، فلا تظهر في البيع أو التقارير أو المنيو.
      deletedProducts: products.filter(item => isDeletedFlag(item.deleted))
        .sort((a, b) => Number(b.deletedAt || 0) - Number(a.deletedAt || 0)),
      sales: sortByDateDesc(sales),
      // تشغيلية الكاشير من الخادم، والمدير مشتقة من مبيعاته
      // المحمّلة (دفعة 3/31) — operationalSalesList تدمجها بمعرّفها
      // فلا تكرار؛ والقائمة المنفصلة تبقي طلب المطبخ المفتوح
      // ظاهرًا للمدير ولو خرج من نافذة مبيعاته لاحقًا.
      operationalSales: sortByDateDesc(operationalSales),
      moves: sortByDateDesc(movesHistory.items),
      categories: categories.filter(item => !isDeletedFlag(item.deleted)).map(item => String(item.name || '')).filter(Boolean),
      settings: settings.exists ? stripLoyaltySettings(settings.data()) : {},
      // أي مستخدم قديم من غير حقل active يُعامل كنشط (active: true) — الحقل ده
      // إلزامي عند السيرفر (assertActiveStaff)، والمستخدمون المهاجرون من storeData
      // اتنقلوا من غيره. قيمة false الصريحة محفوظة زي ما هي (إيقاف متعمَّد).
      users: users.filter(item => !isDeletedFlag(item.deleted)).map(item => ({ ...item, role: normalizeRole(item.role) || item.role, active: item.active === undefined ? true : isTrueFlag(item.active) })),
      suppliers: suppliers.filter(item => !isDeletedFlag(item.deleted)).map(item => typeof item === 'string' ? { name: item } : item),
      parked: parkedResult.items.filter(item => !isDeletedFlag(item.deleted)),
      expenses: expenses.filter(item => !isDeletedFlag(item.deleted)).map(withDate),
      // الورديات تُقرأ مثل باقي المجموعات — بدونها تختفي الوردية المفتوحة
      // عند تحديث الصفحة ولا تُغلق، وتفقد المبيعات ارتباطها بها.
      shifts: shifts.filter(item => !isDeletedFlag(item.deleted))
        .map(shift => {
          const dated = withDate(shift);
          // openedAt/closedAt قد يكونان Timestamp قديمًا: يُطبَّعان
          // لمللي ثانية حتى لا يكسرا حساب الوردية واللوحة (Number
          // على Timestamp يعطي NaN)، والغائب يبقى كما هو.
          const openedAt = timestampMillis(dated.openedAt);
          const closedAt = timestampMillis(dated.closedAt);
          return { ...dated,
            ...(openedAt ? { openedAt } : {}),
            ...(dated.closedAt ? { closedAt } : {}) };
        })
        .sort((a, b) => timestampMillis(b.openedAt) - timestampMillis(a.openedAt)),
      // للمدير فقط؛ الكاشير يستلم قوائم فارغة ولا يقرأها من Firestore.
      productCosts,
      purchaseOrders: sortByDateDesc(purchaseOrdersResult.items),
      stockCounts: sortByDateDesc(stockCountsResult.items),
      // ح-3: قيود المردود لورديات مغلقة/غائبة — تظهر في التقرير الدوري.
      returnAdjustments: sortByDateDesc(returnAdjustmentsResult.items),
      returnAdjustmentsTruncated: returnAdjustmentsResult.truncated === true,
      returnAdjustmentsTotalKnown: Number(returnAdjustmentsResult.totalKnown)
        || returnAdjustmentsResult.items.length
    };
    // بذر لقطات الحفظ التفاضلي بما هو موجود فعلًا في Firestore الآن.
    // لقطتا sales/moves نافذتان فقط، وهذا آمن: الحفظ لا يحذف ناعمًا منهما
    // (ليستا في SOFT_DELETE_ON_REMOVE) فالمستندات الأقدم لا تُمس.
    ['products', 'sales', 'moves', 'categories', 'users', 'suppliers', 'parked', 'expenses', 'shifts',
      'productCosts', 'purchaseOrders', 'stockCounts']
      .forEach(name => seedSnapshot(name, result[name]));
    return result;
  }

  /* ================= كتابة الحالة والحذف الناعم ================= */
  function normalizeCategoryId(value, index) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || `category-${index + 1}`;
  }

  // المجموعات التي يُترجم غياب عنصر منها إلى حذف ناعم (deleted: true) —
  // حذف مصروف أو صنف من المصفوفة يجب أن يصل لقاعدة البيانات وإلا عاد بعد
  // إعادة التحميل. المستخدمون مستثنون: حذفهم يتم فعليًا عبر
  // adminDeleteUserAccount، وكتابة deleted هنا كانت ستعيد إنشاء سجلهم.
  const SOFT_DELETE_ON_REMOVE = new Set(['products', 'expenses', 'parked', 'categories', 'suppliers', 'shifts']);

  async function writeState(name, value) {
    if (name === 'settings') {
      const data = stripLoyaltySettings(value && typeof value === 'object' ? value : {});
      // عدّاد الفواتير مصدره invoiceCounters/main وحده: قيمة
      // settings.invoiceCounter في الذاكرة (افتراضي 1000 عند كل
      // تحميل) كانت تعيد بعث الحقل المكرر في Firestore بعد حذفه
      // بالتطبيع. قبل حذفه نهائيًا يُرفع العدّاد الرئيسي فوق
      // قيمته الحالية في المستند حتى لا يضيع حد أدنى تاريخي.
      const legacyCounter = Math.ceil(numberOrZero(data.invoiceCounter)); // 19: ceil لا floor
      delete data.invoiceCounter;
      let counterFloorSafe = legacyCounter <= 0;
      if (legacyCounter > 0) {
        try {
          const counterRef = collection('invoiceCounters').doc('main');
          // مهلة صريحة في كل خطوات حفظ الإعدادات: وعد عالق هنا كان
          // يجمّد الحفظ ويحجب كل حفظ لاحق لنفس المفتاح للأبد.
          const [counterSnap, settingsSnap] = await withTimeout(Promise.all([
            counterRef.get(), collection('settings').doc('main').get()
          ]), 30000, 'انتهت مهلة حفظ الإعدادات — تحقق من الاتصال وحاول مرة أخرى');
          const storedLegacy = settingsSnap.exists
            ? Math.ceil(numberOrZero(settingsSnap.data().invoiceCounter)) : 0;
          const rawNext = counterSnap.exists
            ? numberOrZero(counterSnap.data().nextInvoiceNo) : 0;
          const target = Math.max(Math.ceil(rawNext), storedLegacy, 1000);
          if (!counterSnap.exists || target > rawNext) {
            await withTimeout(counterRef.set({ nextInvoiceNo: target, updatedAt: serverTimestamp() },
              { merge: true }), 30000, 'انتهت مهلة حفظ الإعدادات — تحقق من الاتصال وحاول مرة أخرى');
          }
          counterFloorSafe = true;
        } catch (_e) { /* فشل الرفع: لا حذف للحقل هذه المرة */ }
      }
      const removed = [...new Set([
        ...(global.MatgarUtils && global.MatgarUtils.settingsRemovedKeys
          ? global.MatgarUtils.settingsRemovedKeys(lastSettingsKeys, data) : []),
        ...LOYALTY_SETTING_KEYS,
        ...(counterFloorSafe ? ['invoiceCounter'] : [])
      ])];
      const ref = collection('settings').doc('main');
      if (removed.length && global.firebase && global.firebase.firestore
        && global.firebase.firestore.FieldValue) {
        // حذف فعلي للحقول المحذوفة محليًا (الشعار مثلًا): merge وحده
        // لا يحذف، فكان الشعار المحذوف يعود بعد إعادة التحميل.
        const patch = { ...data };
        removed.forEach((key) => { patch[key] = global.firebase.firestore.FieldValue.delete(); });
        try {
          await withTimeout(ref.update(patch), 30000,
            'انتهت مهلة حفظ الإعدادات — تحقق من الاتصال وحاول مرة أخرى');
        }
        catch (error) {
          if (error && error.code === 'not-found') {
            await withTimeout(ref.set(data), 30000,
              'انتهت مهلة حفظ الإعدادات — تحقق من الاتصال وحاول مرة أخرى');
          }
          else throw error;
        }
      } else {
        await withTimeout(ref.set(data, { merge: true }), 30000,
          'انتهت مهلة حفظ الإعدادات — تحقق من الاتصال وحاول مرة أخرى');
      }
      // تحقق قراءة بعد الكتابة: إعدادات (تليفون/واتساب/عنوان) ضاعت
      // بصمت قبلًا لأن الحفظ كان يفشل بقواعد isStaff ويُتجاهل
      // نتيجته؛ القراءة هنا تثبت بقاء الحقول فعلًا بعد الحفظ، وأي
      // اختلاف أو تعذّر تحقق يرجع false فيُظهر الحفظ خطأ صريحًا
      // بدل إغلاق النافذة على وهم. كتابة الإعدادات نادرة، فقراءة
      // التحقق الواحدة لا تؤثر في الحصة.
      try {
        const snap = await withTimeout(ref.get(), 30000,
          'انتهت مهلة التحقق من حفظ الإعدادات — تحقق من الاتصال وحاول مرة أخرى');
        const stored = snap.exists ? snap.data() : null;
        const same = (a, b) => JSON.stringify(a === undefined ? null : a)
          === JSON.stringify(b === undefined ? null : b);
        if (!stored
          || !Object.keys(data).every(key => same(stored[key], data[key]))
          || removed.some(key => key in stored)) {
          return false;
        }
      } catch (_verifyError) {
        return false;
      }
      lastSettingsKeys = Object.keys(data);
      return true;
    }
    const entries = (Array.isArray(value) ? value : []).map((item, index) => entryFor(name, item, index));
    const previous = lastWritten.get(name) || new Map();
    const next = new Map();
    const ops = [];
    entries.forEach(entry => {
      const print = fingerprint(entry.data);
      next.set(entry.id, print);
      if (previous.get(entry.id) !== print) {
        ops.push({ ref: collection(collectionNameFor(name)).doc(entry.id), data: entry.data, negativeQtyCorrectedFrom: entry.negativeQtyCorrectedFrom });
      }
    });
    if (SOFT_DELETE_ON_REMOVE.has(name)) {
      previous.forEach((_print, id) => {
        if (!next.has(id)) {
          ops.push({ ref: collection(collectionNameFor(name)).doc(id), data: { deleted: true }, softDelete: true });
        }
      });
    }
    // م-4: حذف ناعم لمستند حُذف فعليًا من جهاز آخر يُتجاهل — الدمج
    // على مستند غائب يتحول إنشاءً ترفضه القواعد (معلّقة بلا
    // createdById/items) فيفشل الحفظ كله. قراءة وجود فقط عند وجود
    // حذف ناعم فعلًا؛ فشل القراءة يبقي العملية لتظهر رسالتها الحقيقية.
    const softDeletes = ops.filter(op => op.softDelete);
    let liveOps = ops;
    if (softDeletes.length) {
      const exists = await Promise.all(softDeletes.map(op =>
        op.ref.get().then(snap => snap.exists).catch(() => true)));
      const dead = new Set(softDeletes.filter((_op, i) => !exists[i]));
      if (dead.size) liveOps = ops.filter(op => !dead.has(op));
    }
    await commitSets(liveOps);
    // تصفير مخزون سالب قديم يُوثَّق بحركة تصحيح بعد نجاح الكتابة
    // لا بصمت أثناءها — فشل التوثيق لا يفشل الحفظ.
    await recordNegativeQtyCorrections(liveOps);
    // اللقطة تُحدَّث بعد نجاح الكتابة فقط — لو فشلت، تبقى القديمة فيُعاد
    // إرسال نفس التغييرات في الحفظ التالي بدل ضياعها.
    lastWritten.set(name, next);
    return true;
  }

  // إنشاء حركة مخزون يدوية صحيحة (رصيد افتتاحي/توريد/هالك/تسوية) — بكل
  // الحقول التي تشترطها القواعد (source: 'manual'، saleId فارغ، byUserId،
  // createdAt وقت الخادم). ترجع الحركة بحقول العرض المحلية (id/date).
  async function createStockMove({ productId, productName, type, qty, reason }) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const id = createId();
    const moveQty = Math.abs(Number(qty) || 0);
    if (!productId || !['in', 'out'].includes(type) || !(moveQty > 0)) {
      throw new Error('بيانات حركة المخزون غير صالحة');
    }
    // الحركة اليدوية وتغيير الكمية في معاملة واحدة، ويربطهما
    // lastStockMoveId حتى تستطيع القواعد التحقق أن تغيير الكمية له
    // حركة مقابلة بنفس المقدار — لا كمية تتغير وحدها ولا حركة وهمية.
    const result = await db().runTransaction(async tx => {
      const userRef = collection('users').doc(uid);
      const productRef = collection('products').doc(String(productId));
      const userSnap = await tx.get(userRef);
      const productSnap = await tx.get(productRef);
      if (!userSnap.exists || normalizeRole(userSnap.data().role) !== 'admin' || !accountActive(userSnap.data())) {
        throw new Error('حركة المخزون اليدوية للمدير فقط');
      }
      if (!productSnap.exists || isDeletedFlag(productSnap.data().deleted)) {
        throw new Error('المنتج غير موجود');
      }
      const product = productSnap.data();
      const liveQty = numberOrZero(product.qty);
      const newQty = type === 'in' ? liveQty + moveQty : liveQty - moveQty;
      if (newQty < 0) throw new Error('المخزون غير كافٍ');
      const now = serverTimestamp();
      tx.update(productRef, {
        qty: newQty,
        deleted: false, // شفاء مستند قديم بلا deleted (القواعد تشترطه)
        updatedAt: now,
        updatedBy: uid,
        lastStockMoveId: id,
        lastSaleId: ''
      });
      tx.set(collection('stockMoves').doc(id), {
        productId: String(productId),
        productName: String(product.name || productName || ''),
        type,
        qty: moveQty,
        reason: String(reason || '').slice(0, 300),
        saleId: '',
        source: 'manual',
        byUserId: uid,
        createdAt: now
      });
      return { productName: String(product.name || productName || ''), newQty };
    });
    return { id, date: Date.now(), productId: String(productId), productName: result.productName, type, qty: moveQty, reason: String(reason || ''), newQty: result.newQty };
  }

  // د-6: تسجيل حركة مخزون بلا تغيير كمية — للاستيراد: الكمية
  // الجديدة مكتوبة أصلًا في مستند المنتج، فالحركة أثر تدقيقي
  // فقط. createStockMove يغيّر الكمية في معاملة فلا يصلح هنا.
  // مصدر 'import' للمدير فقط (القواعد)، والكمية موجبة دائمًا.
  async function recordStockMove({ productId, productName, type, qty, reason, source }) {
    // دفعة D: مسار الاستيراد وحده — حركة بلا تغيير كمية بمصدر
    // يدوي كانت باب حركة وهمية؛ اليدوي يمر بـcreateStockMove
    // الذي يغيّر الكمية فعلًا في معاملة.
    if (source !== 'import') throw new Error('تسجيل حركة بلا تغيير كمية للاستيراد فقط');
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const moveQty = Math.abs(Number(qty) || 0);
    if (!productId || !['in', 'out'].includes(type) || !(moveQty > 0)) {
      throw new Error('بيانات حركة المخزون غير صالحة');
    }
    const userSnap = await collection('users').doc(uid).get();
    if (!userSnap.exists || normalizeRole(userSnap.data().role) !== 'admin' || !accountActive(userSnap.data())) {
      throw new Error('تسجيل حركة المخزون للمدير فقط');
    }
    const id = createId();
    await collection('stockMoves').doc(id).set({
      productId: String(productId),
      productName: String(productName || ''),
      type,
      qty: moveQty,
      reason: String(reason || '').slice(0, 300),
      saleId: '',
      source: 'import',
      byUserId: uid,
      createdAt: serverTimestamp()
    });
    return { id, date: Date.now(), productId: String(productId), productName: String(productName || ''), type, qty: moveQty, reason: String(reason || '') };
  }

  /* ===== التكلفة السرية وأوامر الشراء والجرد (مدير فقط) =====
     كل عملية هنا تتحقق من دور المدير داخل المعاملة نفسها، والقواعد
     تمنع الكاشير من قراءة/كتابة هذه المجموعات أصلًا. الاستلام
     والتسوية يحرّكان المخزون بحركات موثقة مرتبطة بمصدرها، فلا كمية
     تتغير بلا حركة ولا حركة بلا أثر. */
  async function requireAdminInTx(tx, uid) {
    const userSnap = await tx.get(collection('users').doc(uid));
    if (!userSnap.exists || normalizeRole(userSnap.data().role) !== 'admin'
        || !accountActive(userSnap.data())) {
      throw new Error('هذه العملية للمدير فقط');
    }
    return userSnap.data();
  }

  // ترحيل buyPrice القديمة من مستندات المنتج إلى productCosts عند
  // دخول المدير: نسخ أولًا ثم حذف فعلي بـ FieldValue.delete في نفس
  // الدفعة، فلا لحظة بلا تكلفة ولا كسر لبيع الكاشير أثناء الترحيل
  // (البيع لا يقرأ التكلفة أصلًا). إن وُجدت تكلفة سرية مختلفة بقيت
  // هي (الأحدث) وسُجّل التعارض في النتيجة بدل فقد صامت.
  async function migrateProductCosts() {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const userSnap = await collection('users').doc(uid).get();
    if (!userSnap.exists || normalizeRole(userSnap.data().role) !== 'admin'
        || !accountActive(userSnap.data())) { // 17: مدير معطّل لا يرحّل
      throw new Error('ترحيل التكلفة للمدير فقط');
    }
    const [products, costs] = await Promise.all([
      readCollection('products', 5000), readCollection('productCosts', 5000)
    ]);
    const costById = new Map(costs.map(cost => [String(cost.id), cost]));
    const ops = [];
    const migratedIds = [];
    const conflicts = [];
    products.forEach(product => {
      if (!Object.prototype.hasOwnProperty.call(product, 'buyPrice')) return;
      const legacy = Math.max(0, numberOrZero(product.buyPrice));
      const existing = costById.get(String(product.id));
      if (!existing) {
        ops.push({
          type: 'set', ref: collection('productCosts').doc(String(product.id)),
          data: { buyPrice: legacy, updatedAt: serverTimestamp(), updatedBy: uid }
        });
        migratedIds.push(String(product.id));
      } else if (roundCents(existing.buyPrice) !== roundCents(legacy)) {
        conflicts.push({
          productId: String(product.id), name: String(product.name || ''),
          legacyBuyPrice: legacy, secretBuyPrice: roundCents(existing.buyPrice)
        });
      }
      ops.push({
        type: 'update', ref: collection('products').doc(String(product.id)),
        data: { buyPrice: global.firebase.firestore.FieldValue.delete() }
      });
    });
    for (let start = 0; start < ops.length; start += 400) {
      const batch = db().batch();
      ops.slice(start, start + 400).forEach(op => {
        if (op.type === 'set') batch.set(op.ref, op.data, { merge: true });
        else batch.update(op.ref, op.data);
      });
      await commitBatch(batch);
    }
    if (ops.length) {
      // لقطة الحفظ التفاضلي تتبع الواقع الجديد حتى لا يعيد save كتابة
      // منتجات بلا تغيير أو يمسح تكاليف رحّلناها للتو.
      seedSnapshot('products', products.map(product => {
        const copy = { ...product };
        delete copy.buyPrice;
        return copy;
      }));
      const mergedCosts = new Map(costById);
      migratedIds.forEach(id => {
        const product = products.find(item => String(item.id) === id);
        mergedCosts.set(id, { id, buyPrice: Math.max(0, numberOrZero(product.buyPrice)) });
      });
      seedSnapshot('productCosts', [...mergedCosts.values()]);
    }
    return { migratedIds, conflicts, cleanedProducts: ops.filter(op => op.type === 'update').length };
  }

  // حفظ تكلفة صنف في مكانها السري (مدير فقط). recipeCost لقطة تكلفة
  // وصفة محسوبة عند الحفظ؛ العرض الحي يعيد حسابها من المكونات.
  async function saveProductCost(productId, buyPrice, recipeCost) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const id = String(productId || '');
    if (!id) throw new Error('معرّف الصنف غير موجود');
    // دفعة C م-20: تكلفة سالبة أو غير مقروءة تُرفض صراحة —
    // قصّها لصفر بصمت كان يخفي خطأ إدخال ويفسد الربح.
    const parsedBuy = parseArabicNumber(buyPrice);
    if (parsedBuy === null || parsedBuy < 0) {
      throw new Error('تكلفة الشراء غير صحيحة — اكتب رقمًا (0 أو أكثر)');
    }
    const record = {
      buyPrice: roundCents(parsedBuy),
      updatedAt: serverTimestamp(), updatedBy: uid
    };
    if (recipeCost !== undefined && recipeCost !== null) {
      const parsedRecipe = parseArabicNumber(recipeCost);
      if (parsedRecipe === null || parsedRecipe < 0) {
        throw new Error('تكلفة الوصفة غير صحيحة — اكتب رقمًا (0 أو أكثر)');
      }
      record.recipeCost = roundCents(parsedRecipe);
    }
    await db().runTransaction(async tx => {
      await requireAdminInTx(tx, uid);
      tx.set(collection('productCosts').doc(id), record, { merge: true });
    });
    const snapshot = lastWritten.get('productCosts') || new Map();
    snapshot.set(id, fingerprint(entryFor('productCosts', { id, ...record }, 0).data));
    lastWritten.set('productCosts', snapshot);
    return { id, ...record };
  }

  function cleanPurchaseItems(items) {
    const byId = new Map();
    (Array.isArray(items) ? items : []).forEach(line => {
      const productId = String((line && line.productId) || '').trim();
      const qty = roundQty(line && line.qty);
      if (!productId || !(qty > 0)) return;
      const existing = byId.get(productId);
      if (existing) {
        // دمج سطرين لنفس الصنف: المستلم لا يتجاوز المطلوب المدمج،
        // والتكلفة متوسط مرجح بالكمية لا تكلفة أول سطر فقط.
        const mergedQty = roundQty(existing.qty + qty);
        const lineCost = roundCents(Math.max(0, numberOrZero(line.unitCost)));
        existing.unitCost = mergedQty > 0
          ? roundCents((existing.qty * existing.unitCost + qty * lineCost) / mergedQty)
          : existing.unitCost;
        existing.qty = mergedQty;
        existing.receivedQty = Math.min(mergedQty, roundQty(existing.receivedQty
          + Math.max(0, roundQty(line.receivedQty))));
      } else {
        byId.set(productId, {
          productId, name: String((line && line.name) || '').slice(0, 200),
          qty, receivedQty: Math.min(qty, Math.max(0, roundQty(line.receivedQty))),
          unitCost: roundCents(Math.max(0, numberOrZero(line.unitCost)))
        });
      }
    });
    return [...byId.values()].slice(0, 200);
  }
  function purchaseStatusOf(items, requested) {
    const ordered = items.reduce((sum, line) => sum + line.qty, 0);
    const received = items.reduce((sum, line) => sum + Math.min(line.qty, line.receivedQty), 0);
    if (received <= 0) return requested === 'sent' ? 'sent' : 'draft';
    return received < ordered ? 'partial' : 'received';
  }

  // إنشاء/تعديل أمر شراء (مدير فقط). بعد بدء الاستلام تُحفظ كميات
  // المستلم من المستند نفسه ولا يمكن حذف سطر استُلم منه أو إنقاص
  // المطلوب تحت المستلم — التعديل لا يمحو تاريخ استلام.
  async function savePurchaseOrder(order) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const input = order || {};
    const supplierName = String(input.supplierName || '').trim().slice(0, 200);
    if (!supplierName) throw new Error('اكتب اسم المورد');
    let items = cleanPurchaseItems(input.items);
    if (!items.length) throw new Error('أضف صنفًا واحدًا على الأقل لأمر الشراء');
    const orderId = String(input.id || createId());
    const record = await db().runTransaction(async tx => {
      const actor = await requireAdminInTx(tx, uid);
      const ref = collection('purchaseOrders').doc(orderId);
      const existingSnap = await tx.get(ref);
      const existing = existingSnap.exists ? existingSnap.data() : null;
      if (existing && Array.isArray(existing.items)) {
        const receivedById = new Map(existing.items.map(line =>
          [String(line.productId), Math.max(0, numberOrZero(line.receivedQty))]));
        const oldCostById = new Map(existing.items.map(line =>
          [String(line.productId), numberOrZero(line.unitCost)]));
        receivedById.forEach((receivedQty, productId) => {
          if (receivedQty <= 0) return;
          const line = items.find(item => item.productId === productId);
          if (!line) throw new Error('لا يمكن حذف صنف استُلم منه بالفعل من أمر الشراء');
          if (line.qty < receivedQty) throw new Error('الكمية المطلوبة أقل من المستلمة بالفعل');
          line.receivedQty = receivedQty;
        });
        // دفعة 3 (24): تغيير سعر سطر مستلم جزئيًا يُصحَّح دفتريًا —
        // فرق القيمة المستلمة حركة تصحيحية في المعاملة نفسها.
        const now = serverTimestamp();
        receivedById.forEach((receivedQty, productId) => {
          if (receivedQty <= 0) return;
          const line = items.find(item => item.productId === productId);
          if (!line) return;
          const delta = roundCents(receivedQty * (numberOrZero(line.unitCost) - (oldCostById.get(productId) || 0)));
          if (delta === 0) return;
          tx.set(collection('ledgerMoves').doc(createId()), {
            kind: delta > 0 ? 'supplier-debt' : 'supplier-payment',
            partyType: 'supplier',
            partyName: String(supplierName || '').slice(0, 200),
            partyId: String(input.supplierId || ''),
            amount: roundCents(Math.abs(delta)),
            note: `تصحيح سعر أمر شراء ${orderId} (${line.name || productId}): ${receivedQty} × ${numberOrZero(line.unitCost)} بدل ${oldCostById.get(productId) || 0}`,
            relatedId: orderId, relatedType: 'purchase-price-correction',
            createdAt: now, createdBy: uid, shiftId: ''
          });
        });
      }
      // أسماء الأصناف من مستنداتها الحالية لا من إدخال الواجهة.
      for (const line of items) {
        const productSnap = await tx.get(collection('products').doc(line.productId));
        if (!productSnap.exists || isDeletedFlag(productSnap.data().deleted)) {
          throw new Error('أحد أصناف أمر الشراء غير موجود');
        }
        // د-5: صنف الوصفة لا يُشترى مباشرة — كميته المخزنة لا
        // تُستخدم أبدًا (حصصه من مكوناته). الشراء لمكوناته لا له.
        // الوصول الحذر كنمط المستودع: سياقات بلا shared-utils
        // (اختبارات تحمّل المستودع وحده) تستخدم الفحص المحلي.
        const productHasRecipe = (typeof globalThis !== 'undefined'
          && globalThis.MatgarUtils && typeof globalThis.MatgarUtils.hasRecipe === 'function')
          ? globalThis.MatgarUtils.hasRecipe(productSnap.data())
          : Array.isArray(productSnap.data().recipe)
            && productSnap.data().recipe.some(item => item && item.productId && Number(item.qty) > 0);
        if (productHasRecipe) {
          throw new Error('لا يمكن شراء صنف الوصفة مباشرة: ' + String(productSnap.data().name || line.name) + ' — اشترِ مكوناته بدلًا منه');
        }
        line.name = String(productSnap.data().name || line.name);
      }
      const now = serverTimestamp();
      const saved = {
        supplierId: String(input.supplierId || ''),
        supplierName,
        items,
        status: purchaseStatusOf(items, input.status),
        totalCost: roundCents(items.reduce((sum, line) => sum + line.qty * line.unitCost, 0)),
        note: String(input.note || '').slice(0, 300),
        deleted: false,
        updatedAt: now, updatedBy: uid,
        createdAt: existing && existing.createdAt ? existing.createdAt : now,
        createdBy: existing && existing.createdBy ? existing.createdBy : uid,
        createdByName: existing && existing.createdByName
          ? existing.createdByName : String(actor.name || ''),
        // 15: آخر استلام تاريخ لا يمسحه تعديل الأمر (set بلا merge)
        ...(existing && existing.lastReceivedAt
          ? { lastReceivedAt: existing.lastReceivedAt } : {})
      };
      tx.set(ref, saved, { merge: false });
      return { id: orderId, ...saved, date: Date.now() };
    });
    const snapshot = lastWritten.get('purchaseOrders') || new Map();
    snapshot.set(orderId, fingerprint(entryFor('purchaseOrders', record, 0).data));
    lastWritten.set('purchaseOrders', snapshot);
    return record;
  }

  // استلام (جزئي أو كامل) من أمر شراء في معاملة واحدة: المخزون يزيد،
  // حركة موثقة لكل صنف بمصدر purchase وتكلفته، وتكلفة الصنف السرية
  // تُحدَّث لآخر تكلفة استلام، وحالة الأمر تُشتق من المستلم فعليًا.
  async function receivePurchaseOrder(orderId, receipts) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const id = String(orderId || '');
    if (!id) throw new Error('أمر الشراء غير موجود');
    const result = await db().runTransaction(async tx => {
      const actor = await requireAdminInTx(tx, uid);
      const orderRef = collection('purchaseOrders').doc(id);
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists || isDeletedFlag(orderSnap.data().deleted)) {
        throw new Error('أمر الشراء غير موجود');
      }
      const order = orderSnap.data();
      const items = cleanPurchaseItems(order.items);
      // أمر قديم سقطت كل سطوره في التنظيف (بلا qty موجبة): كتابة
      // items فارغة ترفضها القواعد — ارفض برسالة صريحة بدل رفض
      // صامت من القواعد في نهاية المعاملة.
      if (!items.length) throw new Error('أمر الشراء بلا أصناف صالحة — راجع سطور الأمر');
      const receivedNow = [];
      Object.entries(receipts || {}).forEach(([productId, rawQty]) => {
        const qty = roundQty(rawQty);
        if (!(qty > 0)) return;
        const line = items.find(item => item.productId === String(productId));
        if (!line) throw new Error('صنف الاستلام غير موجود في أمر الشراء');
        const remaining = roundQty(line.qty - line.receivedQty);
        if (qty > remaining) {
          throw new Error(`كمية الاستلام أكبر من المتبقي في الأمر للصنف: ${line.name}`);
        }
        line.receivedQty = roundQty(line.receivedQty + qty);
        receivedNow.push({ ...line, qty });
      });
      if (!receivedNow.length) throw new Error('اكتب كمية مستلمة واحدة على الأقل');
      // كل القراءات قبل أي كتابة (شرط معاملات Firestore).
      const productSnaps = new Map();
      for (const line of receivedNow) {
        const snap = await tx.get(collection('products').doc(line.productId));
        if (!snap.exists || isDeletedFlag(snap.data().deleted)) {
          throw new Error('أحد أصناف الاستلام غير موجود');
        }
        productSnaps.set(line.productId, snap);
      }
      const now = serverTimestamp();
      const moves = receivedNow.map(line => {
        const product = productSnaps.get(line.productId).data();
        const moveId = createId();
        const newQty = roundQty(numberOrZero(product.qty) + line.qty);
        tx.update(collection('products').doc(line.productId), {
          qty: newQty, deleted: false, updatedAt: now, updatedBy: uid,
          lastStockMoveId: moveId, lastSaleId: ''
        });
        tx.set(collection('stockMoves').doc(moveId), {
          productId: line.productId,
          productName: String(product.name || line.name),
          type: 'in', qty: line.qty,
          reason: `استلام أمر شراء من ${order.supplierName || 'مورد'}`,
          saleId: '', source: 'purchase', purchaseOrderId: id,
          unitCost: line.unitCost,
          totalCost: roundCents(line.qty * line.unitCost),
          byUserId: uid, createdAt: now
        });
        if (line.unitCost > 0) {
          tx.set(collection('productCosts').doc(line.productId), {
            buyPrice: line.unitCost, updatedAt: now, updatedBy: uid
          }, { merge: true });
        }
        return {
          id: moveId, date: Date.now(), productId: line.productId,
          productName: String(product.name || line.name), type: 'in',
          qty: line.qty, reason: `استلام أمر شراء من ${order.supplierName || 'مورد'}`,
          newQty, unitCost: line.unitCost
        };
      });
      const status = purchaseStatusOf(items, order.status);
      tx.update(orderRef, {
        // أمر قديم بلا supplierName: القواعد تشترط الاسم في المستند
        // بعد التحديث، والاستلام لا يكتبه — شفِه باسم عام بدل رفض
        // الاستلام كله بـ permission-denied.
        supplierName: String(order.supplierName || 'مورد').slice(0, 200),
        items, status,
        totalCost: roundCents(items.reduce((sum, line) => sum + line.qty * line.unitCost, 0)),
        deleted: false, // شفاء أمر قديم بلا deleted (القواعد تشترطه في validPurchaseOrder)
        lastReceivedAt: now, updatedAt: now, updatedBy: uid
      });
      tx.set(collection('auditLog').doc(createId()), {
        action: 'استلام أمر شراء', targetType: 'purchaseOrders', targetId: id,
        byUserId: uid, byUserName: String(actor.name || ''),
        details: {
          supplierName: String(order.supplierName || ''), status,
          received: receivedNow.map(line => ({
            productId: line.productId, qty: line.qty, unitCost: line.unitCost
          }))
        },
        createdAt: now
      });
      // المرحلة 4 — أثر مالي للاستلام: دين مورّد بقيمة المستلم
      // فقط (الاستلام الجزئي دين جزئي، والكامل دين كامل)، داخل
      // المعاملة نفسها فلا استلام بلا دين ولا دين بلا استلام.
      const receivedCost = roundCents(receivedNow.reduce((sum, line) => sum + line.qty * line.unitCost, 0));
      if (receivedCost > 0) {
        tx.set(collection('ledgerMoves').doc(createId()), {
          kind: 'supplier-debt', partyType: 'supplier',
          partyName: String(order.supplierName || 'مورد').slice(0, 200),
          partyId: String(order.supplierId || ''), amount: receivedCost, // 14
          note: `استلام أمر شراء ${id}`,
          relatedId: id, relatedType: 'purchaseOrder',
          createdAt: now, createdBy: uid, shiftId: ''
        });
      }
      return { order: { id, ...order, items, status }, moves, status };
    });
    const snapshot = lastWritten.get('purchaseOrders') || new Map();
    snapshot.set(id, fingerprint(entryFor('purchaseOrders', result.order, 0).data));
    lastWritten.set('purchaseOrders', snapshot);
    return result;
  }

  // المرحلة 4 — دفتر الخزينة والآجل (مدير فقط): حركة واحدة
  // بصيغة صارمة (النوع/الطرف/المبلغ)، بلا تعديل ولا حذف بعد
  // كتابتها — التصحيح بحركة عكسية جديدة لا بمسح الأثر.
  const LEDGER_KINDS = ['treasury-in', 'treasury-out', 'supplier-debt',
    'supplier-payment', 'customer-debt', 'customer-payment'];
  function ledgerKindPartyType(kind) {
    return kind.startsWith('supplier-') ? 'supplier'
      : kind.startsWith('customer-') ? 'customer' : 'treasury';
  }
  async function createLedgerMove(input) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const userSnap = await collection('users').doc(uid).get();
    if (!userSnap.exists || normalizeRole(userSnap.data().role) !== 'admin'
        || !accountActive(userSnap.data())) {
      throw new Error('دفتر الخزينة والآجل للمدير فقط');
    }
    const data = (input && typeof input === 'object') ? input : {};
    const kind = String(data.kind || '');
    if (!LEDGER_KINDS.includes(kind)) throw new Error('نوع حركة غير معروف');
    const amount = roundCents(Math.max(0, numberOrZero(data.amount)));
    if (!(amount > 0)) throw new Error('المبلغ يجب أن يكون رقمًا موجبًا');
    if (amount > 100000000) throw new Error('المبلغ أكبر من الحد المسموح');
    const partyName = String(data.partyName || '').trim().slice(0, 200);
    if ((kind.startsWith('supplier-') || kind.startsWith('customer-')) && !partyName) {
      throw new Error('اكتب اسم الطرف (مورّد/عميل)');
    }
    const id = createId();
    const now = serverTimestamp();
    await collection('ledgerMoves').doc(id).set({
      kind, partyType: ledgerKindPartyType(kind), partyName,
      partyId: String(data.partyId || '').slice(0, 200),
      amount, note: String(data.note || '').slice(0, 300),
      relatedId: String(data.relatedId || '').slice(0, 200),
      relatedType: String(data.relatedType || '').slice(0, 100),
      createdAt: now, createdBy: uid, shiftId: String(data.shiftId || '')
    });
    return id;
  }
  async function listLedgerMoves(limit) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const capped = Math.min(5000, Math.max(1, Math.floor(Number(limit) || 500)));
    const read = docs => docs.map(doc => ({ id: doc.id, ...doc.data() }));
    try {
      const snapshot = await collection('ledgerMoves')
        .orderBy('createdAt', 'desc').limit(capped + 1).get();
      const items = read(snapshot.docs);
      return { items: items.slice(0, capped), truncated: items.length > capped };
    } catch (err) {
      if (!isIndexError(err)) throw err;
      // L1: البديل بلا orderBy كان يعيد أول 5000 بترتيب اعتباطي
      // فتُحسب الأرصدة من الأقدم — تُرتَّب الأحدث أولًا محليًا
      // (Timestamp/رقم/ISO/عربي).
      const snapshot = await collection('ledgerMoves').limit(capped + 1).get();
      const items = read(snapshot.docs).sort((a, b) =>
        (timestampMillis(b.createdAt) || parseArabicNumber(b.createdAt) || 0)
        - (timestampMillis(a.createdAt) || parseArabicNumber(a.createdAt) || 0));
      return { items: items.slice(0, capped), truncated: items.length > capped };
    }
  }

  // إنشاء جلسة جرد مسودة (مدير فقط): عدّ فعلي لأصناف مختارة أو الكل،
  // والفروق تُحسب من كمية النظام لحظة الإنشاء وتكلفة المدير.
  async function createStockCount(input) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const counted = (input && input.counted) || {};
    const productIds = Object.keys(counted)
      .filter(id => counted[id] !== null && counted[id] !== undefined
        && String(counted[id]).trim() !== '');
    if (!productIds.length) throw new Error('اكتب العدّ الفعلي لصنف واحد على الأقل');
    if (productIds.length > 500) throw new Error('جلسة الجرد أكبر من 500 صنف — قسّمها');
    // عيب 31 (عمق دفاعي مع بوابة الواجهة): عدّ غير رقمي أو سالب يُرفض
    // هنا أيضًا بدل أن يصفّره roundQty بصمت فيُسوَّى المخزون على صفر.
    if (productIds.some(id => { const n = parseArabicNumber(counted[id]); return n === null || n < 0; })) {
      throw new Error('العدّ الفعلي يجب أن يكون رقمًا (0 أو أكثر)');
    }
    const countId = String((input && input.id) || createId());
    const record = await db().runTransaction(async tx => {
      const actor = await requireAdminInTx(tx, uid);
      const lines = [];
      // سطور الوصفات المُسقطة تُسجَّل لا تُمحى بصمت: المدير يرى
      // في الجلسة ما أُسقط ولماذا (مكوناتها هي المخزون).
      const skippedRecipeLines = [];
      for (const productId of productIds) {
        const productSnap = await tx.get(collection('products').doc(String(productId)));
        if (!productSnap.exists || isDeletedFlag(productSnap.data().deleted)) {
          throw new Error('أحد أصناف الجرد غير موجود');
        }
        const product = productSnap.data();
        // م-25: صنف بوصفة لا يُعدّ كمخزون — مكوناته هي المخزون.
        if (Array.isArray(product.recipe) && product.recipe.length) {
          skippedRecipeLines.push({
            productId: String(productId), name: String(product.name || ''),
            countedQty: roundQty(counted[productId])
          });
          continue;
        }
        const costSnap = await tx.get(collection('productCosts').doc(String(productId)));
        const systemQty = roundQty(product.qty);
        const countedQty = Math.max(0, roundQty(counted[productId]));
        const diff = roundQty(countedQty - systemQty);
        // صنف بوصفة: تكلفته من مكوناته كما في الجرد المحلي، لا
        // buyPrice وحده (صفر غالبًا فتختفي قيمة الفرق).
        let unitCost = costSnap.exists
          ? roundCents(Math.max(0, numberOrZero(costSnap.data().buyPrice))) : 0;
        const recipe = Array.isArray(product.recipe) ? product.recipe : [];
        if (recipe.length) {
          let recipeCost = 0;
          for (const entry of recipe) {
            const ingredientId = String((entry && entry.productId) || '');
            const ingredientQty = Math.max(0, numberOrZero(entry && entry.qty));
            if (!ingredientId || !(ingredientQty > 0)) continue;
            const ingredientCostSnap = await tx.get(collection('productCosts').doc(ingredientId));
            const ingredientCost = ingredientCostSnap.exists
              ? Math.max(0, numberOrZero(ingredientCostSnap.data().buyPrice)) : 0;
            recipeCost += ingredientQty * ingredientCost;
          }
          unitCost = roundCents(recipeCost);
        }
        lines.push({
          productId: String(productId), name: String(product.name || ''),
          unit: String(product.unit || ''), systemQty, countedQty, diff,
          unitCost, diffValue: roundCents(diff * unitCost)
        });
      }
      if (skippedRecipeLines.length && !lines.length) {
        // كلها وصفات: فشل صريح يسمّيها ويوجّه للمكونات — لا رسالة
        // «لا أصناف مخزون» المضللة ولا جلسة فارغة مؤكدة.
        throw new Error('كل الأصناف المختارة وصفات ('
          + skippedRecipeLines.map(item => item.name).join('، ')
          + ') — أصناف الوصفات تُجرد مكوناتها');
      }
      if (!lines.length) {
        throw new Error('لا أصناف مخزون للجرد — أصناف الوصفات تُجرد مكوناتها');
      }
      const now = serverTimestamp();
      const saved = {
        status: 'draft', lines,
        skippedRecipeLines,
        note: String((input && input.note) || '').slice(0, 300),
        deleted: false,
        createdAt: now, createdBy: uid,
        createdByName: String(actor.name || ''),
        updatedAt: now, updatedBy: uid
      };
      tx.set(collection('stockCounts').doc(countId), saved, { merge: false });
      return { id: countId, ...saved, date: Date.now() };
    });
    const snapshot = lastWritten.get('stockCounts') || new Map();
    snapshot.set(countId, fingerprint(entryFor('stockCounts', record, 0).data));
    lastWritten.set('stockCounts', snapshot);
    return record;
  }

  // تأكيد جرد وتسويته (مدير فقط، لا تسوية بلا تأكيد): الفرق يُعاد
  // حسابه على كمية النظام لحظة التأكيد (بيع بين العدّ والتأكيد لا
  // يُمحى)، وكل فرق حركة موثقة بسبب «جرد» وتدقيق، والمسودة المؤكدة
  // لا تُسوّى مرتين.
  async function confirmStockCount(countId) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const id = String(countId || '');
    if (!id) throw new Error('جلسة الجرد غير موجودة');
    const result = await db().runTransaction(async tx => {
      const actor = await requireAdminInTx(tx, uid);
      const countRef = collection('stockCounts').doc(id);
      const countSnap = await tx.get(countRef);
      if (!countSnap.exists || isDeletedFlag(countSnap.data().deleted)) {
        throw new Error('جلسة الجرد غير موجودة');
      }
      const count = countSnap.data();
      if (count.status === 'confirmed') throw new Error('جلسة الجرد مؤكدة ومسوّاة بالفعل');
      const lines = [];
      const productSnaps = new Map();
      // سطور مكررة لنفس الصنف في مسودة قديمة/مستعادة: آخر عدّ هو
      // المعتمد، وإلا حركتان وتسويتان لنفس الصنف.
      const dedupedLines = [...new Map((Array.isArray(count.lines) ? count.lines : [])
        .filter(line => line && line.productId)
        .map(line => [String(line.productId), line])).values()];
      // جلسة بلا سطور، أو سطر بلا عدّ فعلي رقمي: عدّ مفقود كان
      // يُعامل صفرًا فيُصفّر مخزون المنتج بصمت عند التسوية.
      if (!dedupedLines.length) throw new Error('جلسة الجرد بلا سطور');
      for (const line of dedupedLines) {
        // 26: عدّ عربي نصي في مسودة قديمة بقيمته لا مرفوضًا.
        if (parseArabicNumber(line.countedQty) === null) {
          throw new Error('سطر جرد بلا عدّ فعلي: ' + String(line.name || line.productId));
        }
        const snap = await tx.get(collection('products').doc(String(line.productId)));
        if (!snap.exists || isDeletedFlag(snap.data().deleted)) {
          throw new Error(`صنف الجرد غير موجود: ${line.name || line.productId}`);
        }
        // م-25: سطر قديم لصنف بوصفة لا يُسوّى — كميته غير مستخدمة.
        if (Array.isArray(snap.data().recipe) && snap.data().recipe.length) continue;
        productSnaps.set(String(line.productId), snap);
        const systemQty = roundQty(snap.data().qty);
        // عدّ سالب قديم في سطر مسودة لا يُصفَّر بصمت: يُرفض مسمّيًا
        // السطر كما في إنشاء الجلسة — تصفيره كان يقلب العجز فائضًا.
        const countedRaw = parseArabicNumber(line.countedQty);
        if (countedRaw === null || countedRaw < 0) {
          throw new Error('عدّ سالب أو غير رقمي في سطر الجرد: '
            + String(line.name || line.productId));
        }
        const countedQty = roundQty(line.countedQty);
        const diff = roundQty(countedQty - systemQty);
        // تصحيح رصيد سالب ليس فائضًا: الجزء الذي يرفع الرصيد إلى
        // الصفر يُعلَّم وحده ليظهر كتصحيح لا كزيادة.
        const healedNegativeQty = diff > 0
          ? Math.min(diff, Math.max(0, -systemQty)) : 0;
        lines.push({
          ...line, name: String(line.name || snap.data().name || ''),
          unit: String(line.unit || snap.data().unit || ''),
          systemQty, countedQty, diff, healedNegativeQty,
          diffValue: roundCents(diff * Math.max(0, numberOrZero(line.unitCost)))
        });
      }
      const now = serverTimestamp();
      const moves = [];
      lines.forEach(line => {
        if (line.diff === 0) return;
        const moveId = createId();
        const type = line.diff > 0 ? 'in' : 'out';
        const qty = Math.abs(line.diff);
        tx.update(collection('products').doc(line.productId), {
          qty: line.countedQty, deleted: false, updatedAt: now, updatedBy: uid,
          lastStockMoveId: moveId, lastSaleId: ''
        });
        tx.set(collection('stockMoves').doc(moveId), {
          productId: line.productId, productName: line.name,
          type, qty, reason: 'جرد'
            + (line.healedNegativeQty > 0 ? ' — تصحيح رصيد سالب' : '')
            + (count.note ? ` — ${count.note}` : ''),
          saleId: '', source: 'stocktake', stockCountId: id,
          systemQty: line.systemQty, countedQty: line.countedQty,
          unitCost: Math.max(0, numberOrZero(line.unitCost)),
          byUserId: uid, createdAt: now
        });
        moves.push({
          id: moveId, date: Date.now(), productId: line.productId,
          productName: line.name, type, qty,
          reason: line.healedNegativeQty > 0 ? 'جرد — تصحيح رصيد سالب' : 'جرد',
          newQty: line.countedQty
        });
      });
      tx.update(countRef, {
        status: 'confirmed', lines,
        deleted: false, // شفاء جلسة قديمة بلا deleted (القواعد تشترطه في validStockCount)
        confirmedAt: now, confirmedBy: uid,
        confirmedByName: String(actor.name || ''),
        updatedAt: now, updatedBy: uid
      });
      tx.set(collection('auditLog').doc(createId()), {
        action: 'تسوية جرد', targetType: 'stockCounts', targetId: id,
        byUserId: uid, byUserName: String(actor.name || ''),
        details: {
          countedItems: lines.length,
          diffItems: lines.filter(line => line.diff !== 0).length,
          netDiffValue: roundCents(lines.reduce((sum, line) => sum + line.diffValue, 0))
        },
        createdAt: now
      });
      return { count: { id, ...count, status: 'confirmed', lines }, moves };
    });
    const snapshot = lastWritten.get('stockCounts') || new Map();
    snapshot.set(id, fingerprint(entryFor('stockCounts', result.count, 0).data));
    lastWritten.set('stockCounts', snapshot);
    return result;
  }

  // حفظ مجموعة مستندات محددة فقط (لا إعادة كتابة المجموعة كاملة) —
  // للاستيراد الجماعي: المنتجات والفئات المستوردة فقط.
  async function bulkSave(name, items) {
    const entries = (Array.isArray(items) ? items : []).map((item, index) => entryFor(name, item, index));
    if (!entries.length) return true;
    await commitSets(entries.map(entry => ({
      ref: collection(collectionNameFor(name)).doc(entry.id),
      data: entry.data
    })));
    await recordNegativeQtyCorrections(entries);
    // تحديث لقطة الحفظ التفاضلي حتى لا يعيد save() التالي كتابة المستورد.
    const snapshot = lastWritten.get(name) || new Map();
    entries.forEach(entry => snapshot.set(entry.id, fingerprint(entry.data)));
    lastWritten.set(name, snapshot);
    return true;
  }

  // حفظ دفعة واحدة عبر عدة مجموعات: الاستيراد الجماعي كان يحفظ
  // الفئات أولًا ثم الأصناف ثم التكاليف، ففشل الأصناف يترك فئات
  // يتيمة بلا أصناف ومنيو نصف مستوردة. هنا كل الكتابات في استدعاء
  // commitSets واحد — وحتى 400 عملية تُنفذ ذريًا في batch واحد؛
  // فوقها يقطّع commitSets كل 400، وإعادة نفس الاستيراد تُكمل
  // الباقي لأن الكتابة merge بنفس المعرّفات (لا تكرار).
  async function bulkSaveMany(groups) {
    const perGroup = (Array.isArray(groups) ? groups : []).map(group => ({
      name: group.name,
      entries: (Array.isArray(group.items) ? group.items : []).map((item, index) => entryFor(group.name, item, index))
    })).filter(group => group.entries.length);
    if (!perGroup.length) return true;
    await commitSets(perGroup.flatMap(group => group.entries.map(entry => ({
      ref: collection(collectionNameFor(group.name)).doc(entry.id),
      data: entry.data
    }))));
    await recordNegativeQtyCorrections(perGroup.flatMap(group => group.entries));
    // لقطة الحفظ التفاضلي لكل مجموعة، كما يفعل bulkSave.
    for (const group of perGroup) {
      const snapshot = lastWritten.get(group.name) || new Map();
      group.entries.forEach(entry => snapshot.set(entry.id, fingerprint(entry.data)));
      lastWritten.set(group.name, snapshot);
    }
    return true;
  }

  /* ================= الاشتراكات اللحظية ================= */
  function subscribeCollection(name, onChange, onError) {
    return collection(name).onSnapshot(snapshot => {
      const items = snapshot.docs.map(item => withDate({ ...item.data(), id: item.id }));
      // اللقطة تتبع ما في Firestore فعلًا — تغيير جهاز آخر لا يُعاد كتابته
      // عند أول حفظ محلي، ولا تُمسح كمية نقصت ببيع على جهاز ثانٍ.
      seedSnapshot(stateNameFor(name), items.filter(item => !isDeletedFlag(item.deleted)));
      onChange(items);
    }, onError);
  }

  // اشتراك نافذ زمنيًا لمجموعة تحمل createdAt و/أو date قديمًا (مبيعات
  // المدير): اشتراكان بفهرس مفرد يُدمجان، فلا تعيد اللقطة الأولى قراءة
  // تاريخ المتجر كله بعد أن قرأه loadAll نافذًا للتو.
  function subscribeWindowedCollection(name, startMs, onChange, onError) {
    let byCreatedAt = null;
    let byLegacyDate = null;
    const emit = () => {
      if (byCreatedAt === null || byLegacyDate === null) return;
      const limit = name === 'sales' ? SALES_HISTORY_LIMIT : MOVES_HISTORY_LIMIT;
      const items = sortByDateDesc(mergeById(byCreatedAt, byLegacyDate)).slice(0, limit);
      seedSnapshot(stateNameFor(name), items.filter(item => !isDeletedFlag(item.deleted)));
      onChange(items);
    };
    const limit = name === 'sales' ? SALES_HISTORY_LIMIT : MOVES_HISTORY_LIMIT;
    const unsubCreatedAt = limitedWindowQuery(collection(name), 'createdAt', startMs, limit + 1)
      .onSnapshot(snapshot => {
        byCreatedAt = docsFromSnapshot(snapshot);
        emit();
      }, onError);
    const unsubLegacyDate = limitedWindowQuery(collection(name), 'date', startMs, limit + 1)
      .onSnapshot(snapshot => {
        byLegacyDate = docsFromSnapshot(snapshot);
        emit();
      }, onError);
    return () => { unsubCreatedAt(); unsubLegacyDate(); };
  }

  // اشتراك الكاشير في مبيعاته هو فقط داخل النافذة (اشتراك غير مفلتر مرفوض
  // من القواعد، والنافذة مع cashierId تحتاج الفهرس المركب المعرّف في
  // firestore.indexes.json). إن لم يُبنَ الفهرس بعد، نرجع لاشتراك مبيعاته
  // كلها مع تصفية محلية للنافذة — تحديث لحظي صحيح دائمًا، بقراءات أكثر
  // مؤقتًا فقط.
  function subscribeOwnSales(cashierId, onChange, onError, startMs) {
    const windowStart = Number(startMs) || historyWindowStart();
    let byCreatedAt = null;
    let byLegacyDate = null;
    let fallbackUnsub = null;
    let stopped = false;
    const emit = () => {
      if (byCreatedAt === null || byLegacyDate === null) return;
      onChange(sortByDateDesc(mergeById(byCreatedAt, byLegacyDate)).slice(0, SALES_HISTORY_LIMIT));
    };
    const startFallback = () => {
      if (stopped || fallbackUnsub) return;
      fallbackUnsub = collection('sales').where('cashierId', '==', String(cashierId))
        .onSnapshot(snapshot => {
          const items = snapshot.docs.map(item => withDate({ ...item.data(), id: item.id }))
            .filter(item => timestampMillis(item.date || item.createdAt) >= windowStart);
          onChange(sortByDateDesc(items).slice(0, SALES_HISTORY_LIMIT));
        }, onError);
    };
    const handleError = err => {
      if (isIndexError(err)) { startFallback(); return; }
      if (onError) onError(err);
    };
    const ownSales = collection('sales').where('cashierId', '==', String(cashierId));
    const unsubCreatedAt = limitedWindowQuery(ownSales, 'createdAt', windowStart, SALES_HISTORY_LIMIT + 1)
      .onSnapshot(snapshot => {
        byCreatedAt = docsFromSnapshot(snapshot);
        emit();
      }, handleError);
    const unsubLegacyDate = limitedWindowQuery(ownSales, 'date', windowStart, SALES_HISTORY_LIMIT + 1)
      .onSnapshot(snapshot => {
        byLegacyDate = docsFromSnapshot(snapshot);
        emit();
      }, handleError);
    return () => {
      stopped = true;
      unsubCreatedAt();
      unsubLegacyDate();
      if (fallbackUnsub) fallbackUnsub();
    };
  }

  // اشتراك تشغيلي لحظي للكاشير: مطبخ + توصيل مفتوحان من كل
  // الموظفين (نفس فلاتر readOperationalSales وقواعدها)، بلا
  // ترتيب خادمي حتى لا يحتاج فهرسًا مركبًا جديدًا للاشتراك.
  // طلب يُسلَّم/يُرجع يخرج من اللقطة فتتحرر طاولته لحظيًا.
  // ح-2: اشتراكا نوع الطلب للقديم بلا حقول حالة، وخطؤهما
  // (رفض قواعد محتمل حيًا) لا يكسر الاشتراك الرئيسي.
  function subscribeOperationalSales(onChange, onError) {
    let kitchen = null;
    let delivery = null;
    const legacy = { dine_in: [], delivery: [] };
    let stopped = false;
    let fallbackTimer = null;
    const emit = () => {
      if (stopped || kitchen === null || delivery === null) return;
      onChange(sortByDateDesc(operationalOnly(
        mergeById(kitchen, delivery, legacy.dine_in, legacy.delivery))).slice(0, 400));
    };
    // دفعة C م-18: فشل فهرس الاشتراك لا يترك اللوحتين على
    // بيانات قديمة بصمت — تحديث دوري محافظ عبر readOperationalSales
    // القائمة (بديلها عند خطأ الفهرس موجود أصلًا)، والخطأ الأصلي
    // يصل onError كما هو لسجل الصحة. الإلغاء يوقف المؤقت.
    const startFallback = error => {
      if (typeof onError === 'function') onError(error);
      if (stopped || fallbackTimer) return;
      const poll = async () => {
        if (stopped) return;
        try {
          const items = await readOperationalSales();
          if (!stopped) onChange(sortByDateDesc(items).slice(0, 400));
        } catch (_pollError) { /* المحاولة التالية بعد الفاصل */ }
        if (!stopped) fallbackTimer = setTimeout(poll, 30000);
      };
      poll();
    };
    const unsubKitchen = collection('sales')
      .where('returned', '==', false)
      .where('kitchenStatus', 'in', ['new', 'preparing', 'ready'])
      .limit(200)
      .onSnapshot(snapshot => { kitchen = docsFromSnapshot(snapshot); emit(); }, startFallback);
    const unsubDelivery = collection('sales')
      .where('returned', '==', false)
      .where('deliveryStatus', 'in', ['new', 'on_way'])
      .limit(200)
      .onSnapshot(snapshot => { delivery = docsFromSnapshot(snapshot); emit(); }, startFallback);
    const unsubLegacy = ['dine_in', 'delivery'].map(orderType =>
      legacyOperationalQuery(orderType).onSnapshot(
        snapshot => { legacy[orderType] = docsFromSnapshot(snapshot); emit(); },
        () => { legacy[orderType] = []; emit(); }));
    return () => {
      stopped = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      unsubKitchen(); unsubDelivery();
      unsubLegacy.forEach(unsub => unsub());
    };
  }

  // تحديث حالة المطبخ فقط — القواعد تسمح للموظف بتغيير حقول المطبخ فقط على الفاتورة.
  async function updateSaleKitchenStatus(saleId, patch) {
    const allowed = {};
    if (patch.kitchenStatus !== undefined) allowed.kitchenStatus = patch.kitchenStatus;
    if (patch.kitchenUpdatedAt !== undefined) allowed.kitchenUpdatedAt = patch.kitchenUpdatedAt;
    if (patch.kitchenCreatedAt !== undefined) allowed.kitchenCreatedAt = patch.kitchenCreatedAt;
    // مهلة صريحة: بلا مهلة، تعليق الشبكة يعلّق الزر للأبد بلا رسالة
    // (حارس kitchenAdvancing لا يتحرر) — «المنصة بتقف» 2026-12-20.
    await withTimeout(collection('sales').doc(String(saleId)).update(allowed),
      15000, 'انتهت مهلة تحديث حالة المطبخ — تحقق من الاتصال وحاول مرة أخرى');
    return true;
  }

  const LOYALTY_SETTING_KEYS = ['loyaltyEnabled', 'loyaltyEarnPerAmount',
    'loyaltyPointValue', 'loyaltyMaxPercent', 'loyaltyRedeemRole'];
  /* ================= العملاء ================= */
  function stripLoyaltySettings(settings) {
    const clean = { ...(settings || {}) };
    LOYALTY_SETTING_KEYS.forEach(key => delete clean[key]);
    return clean;
  }

  /* ===== العملاء والتوصيل =====
     مفتاح العميل رقم تليفونه المطبّع وهو معرّف مستنده: البحث قراءة
     مستند واحد، والقائمة الكاملة للمدير فقط وبسقف صريح. نقاط
     تاريخية على مستند عميل قديم تُحفظ كما هي ولا تُعرض ولا تتغير؛
     هنا إدارة الملف الشخصي فقط: اسم/تليفون/عنوان. */
  function customerPhoneKey(value) {
    let text = String(value || '').trim()
      .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
      .replace(/[\s\-().]/g, '');
    if (text.startsWith('+')) text = text.slice(1);
    else if (text.startsWith('00')) text = text.slice(2);
    if (!/^\d+$/.test(text)) return '';
    if (/^20(1\d{9})$/.test(text)) text = '0' + text.slice(2);
    return text.length >= 8 && text.length <= 15 ? text : '';
  }

  function cleanCustomerProfile(input) {
    const data = input || {};
    return {
      name: String(data.name || '').trim().slice(0, 100),
      phone: customerPhoneKey(data.phone),
      address: String(data.address || '').trim().slice(0, 300)
    };
  }

  // إعدادات نقاط تاريخية بحدود صريحة، لاستعمال واحد فقط: إكمال
  // طلب بيع مدفوع قبل إلغاء النقاط بنفس خصمه وإجماليه والتحقق من
  // رصيده وسقفه كما كان. لا بيع جديد يقرأها ولا يكسب/يستبدل بها.
  function legacyLoyaltySettingsFrom(settings) {
    const s = settings || {};
    const clamp = (value, fallback, min, max) => {
      const number = Number(value);
      return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
    };
    return {
      deliveryFee: roundCents(clamp(s.deliveryFee, 0, 0, 100000)),
      loyaltyEnabled: s.loyaltyEnabled !== false,
      loyaltyPointValue: clamp(s.loyaltyPointValue, 1, 0, 100000),
      loyaltyMaxPercent: clamp(s.loyaltyMaxPercent, 25, 0, 100),
      loyaltyRedeemRole: s.loyaltyRedeemRole === 'admin' ? 'admin' : 'cashier'
    };
  }

  // عميل قديم/مستعاد ناقص حقول إلزامية في القواعد (validCustomer):
  // أي تحديث merge بلا تكميلها يُرفض كله — تعديل ملف، بل وفاة فاتورة
  // بيع/استرجاع كاملة. نكمّل الغائب فقط ولا نمس قيمة موجودة.
  function customerBackfill(existing, phone, now, uid) {
    const data = existing || {};
    const patch = {};
    // اسم/عنوان أطول من حد القواعد (100/300) في مستند قديم كان
    // يرفض تحديث العميل — ومعه فاتورة البيع كلها — لأن الشفاء
    // السابق لم يمسّ قيمة نصية موجودة مهما طالت. يُقصّ للحد.
    if (typeof data.name !== 'string') patch.name = '';
    else if (data.name.length > 100) patch.name = data.name.slice(0, 100);
    if (data.phone !== phone) patch.phone = phone;
    if (typeof data.address !== 'string') patch.address = '';
    else if (data.address.length > 300) patch.address = data.address.slice(0, 300);
    // points تاريخية لا تُمس هنا إطلاقًا (ولا تُنشأ إن غابت):
    // التطبيع الشامل وحده يصلح نوعها إن كان خاطئًا.
    if (!Number.isInteger(data.ordersCount) || data.ordersCount < 0) patch.ordersCount = Math.max(0, Math.floor(numberOrZero(data.ordersCount)));
    if (!(typeof data.totalSpent === 'number' && Number.isFinite(data.totalSpent) && data.totalSpent >= 0)) patch.totalSpent = Math.max(0, roundCents(numberOrZero(data.totalSpent)));
    if (typeof data.lastSaleId !== 'string') patch.lastSaleId = '';
    if (data.createdAt === undefined || data.createdAt === null) patch.createdAt = now;
    if (typeof data.createdBy !== 'string' || !data.createdBy) patch.createdBy = uid;
    return patch;
  }

  // المرحلة 4 — شفاء عدّادي عميل قديم قبل معاملة البيع/
  // الاسترجاع: نصي/عربي/كسري يُكتب بقيمته المقروءة أولًا في
  // كتابة مستقلة، لأن أساس القواعد في customerUpdatedBySale
  // عددي صحيح — كتابة الشفاء داخل المعاملة نفسها تُرفض.
  // أفضل جهد: فشل الشفاء لا يوقف البيع (يكمل كما قبل،
  // والعدّادان يُصفَّران كما كان موثقًا). لا قراءة إضافية
  // إلا لبيع/استرجاع بعميل معروف، ولا كتابة إلا عند حاجة.
  async function healCustomerCountersIfNeeded(customerId) {
    const id = String(customerId || '').trim();
    if (!id) return false;
    try {
      const uid = currentUid();
      if (!uid) return false;
      const ref = collection('customers').doc(id);
      const snap = await ref.get();
      if (!snap.exists) return false;
      const data = snap.data() || {};
      const needsHeal = (!Number.isInteger(data.ordersCount) || data.ordersCount < 0)
        || (!(typeof data.totalSpent === 'number'
          && Number.isFinite(data.totalSpent) && data.totalSpent >= 0));
      if (!needsHeal) return false;
      const now = serverTimestamp();
      const patch = customerBackfill(data, id, now, uid);
      if (!Object.keys(patch).length) return false;
      await ref.update({ ...patch, updatedAt: now, updatedBy: uid });
      return true;
    } catch (_e) { return false; }
  }

  // معرّف عميل مطبَّع من سجل قديم: مفتاح التليفون من phone أو من
  // معرّف المستند نفسه، مع الاحتفاظ بالمعرّف الخام (docId) حتى
  // يصل الحذف/التعديل للمستند الفعلي لا لمفتاح موهوم. سجل قديم
  // بمعرّف غير مطبَّع («+20…»/مسافات/أرقام عربية) كان تعديله
  // ينشئ نسخة جديدة (تكرار) وحذفه لا يحذف شيئًا.
  function normalizeCustomerDoc(item) {
    if (!item || typeof item !== 'object') return item;
    const rawId = String(item.id ?? '');
    const key = customerPhoneKey(item.phone) || customerPhoneKey(rawId);
    return { ...item, id: key || rawId, docId: rawId };
  }

  async function getCustomerByPhone(phone) {
    const key = customerPhoneKey(phone);
    if (!key) return null;
    const snap = await collection('customers').doc(key).get();
    if (snap.exists) return normalizeCustomerDoc({ id: snap.id, ...snap.data() });
    // احتياطي: مستند قديم بمعرّف غير مطبَّع (فراغات/أرقام عربية)
    // لا يجده الجلب المباشر بالمفتاح — يُمسح بالقراءة الكاملة
    // مرة واحدة عند الفقد فقط.
    // دفعة 3 (21): رفض الصلاحية على القائمة (مدير فقط بالقواعد)
    // يعني «لا مستند قديم يُطابِق» لا خطأ اتصال — يُرجع null.
    let all;
    try {
      all = await collection('customers').limit(500).get().then(docsFromSnapshot);
    } catch (err) {
      if (err && (err.code === 'permission-denied'
          || /permission-denied/i.test(String(err.message || '')))) return null;
      throw err;
    }
    const match = (all || []).find(item => normalizeCustomerDoc(item).id === key);
    return match ? normalizeCustomerDoc(match) : null;
  }

  // إضافة/تعديل ملف عميل في معاملة: موجود يحدّث الاسم/العنوان فقط
  // (عدد الطلبات لا يُمس)، وجديد يبدأ بصفر طلبات وبلا حقل نقاط.
  // تعديل سجل قديم بمعرّف غير مطبَّع (options.existingId) ينقل
  // عدّاداته للمستند المطبَّع ويحذف القديم في المعاملة نفسها —
  // بلا ذلك يبقى القديم فينشئ التعديل نسخة مكررة.
  async function saveCustomer(profile, options = {}) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const clean = cleanCustomerProfile(profile);
    if (!clean.phone) throw new Error('رقم تليفون العميل غير صالح');
    if (!clean.name) throw new Error('اسم العميل مطلوب');
    const ref = collection('customers').doc(clean.phone);
    const rawExistingId = String(options.existingId || '').trim();
    const oldRef = rawExistingId && rawExistingId !== clean.phone
      ? collection('customers').doc(rawExistingId)
      : null;
    return db().runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const now = serverTimestamp();
      // سجل قديم تحت معرّف غير مطبَّع: عدّاداته تنتقل للمطبَّع،
      // ويُحذف القديم — وإلا بقي سجلان لنفس العميل.
      let carried = null;
      if (oldRef) {
        const oldSnap = await tx.get(oldRef);
        if (oldSnap.exists) {
          const old = oldSnap.data() || {};
          carried = {
            ordersCount: Math.max(0, Math.floor(numberOrZero(old.ordersCount))),
            totalSpent: roundCents(Math.max(0, numberOrZero(old.totalSpent))),
            lastSaleId: String(old.lastSaleId || ''),
            lastOrderAt: old.lastOrderAt === undefined ? null : old.lastOrderAt,
            createdAt: old.createdAt === undefined || old.createdAt === null ? now : old.createdAt,
            createdBy: String(old.createdBy || uid)
          };
          tx.delete(oldRef);
        }
      }
      if (snap.exists) {
        // حارس الاسم: التليفون مفتاح العميل، فاسم مختلف لنفس
        // التليفون لا يُستبدل بصمت أبدًا — الاستبدال الصامت هو
        // ما صنع «تليفون واحد باسمين». بلا allowRename صريح
        // يُرفض الحفظ بخطأ يحمل الاسمين، والواجهة تسأل المستخدم
        // قبل إعادة المحاولة بالسماح.
        const oldName = typeof snap.data().name === 'string' ? snap.data().name : '';
        if (oldName && oldName !== clean.name && !options.allowRename) {
          const err = new Error(`التليفون ده مسجّل باسم «${oldName}» مش «${clean.name}» — غيّر الاسم أو التليفون`);
          err.code = 'CUSTOMER_NAME_CONFLICT';
          err.existingName = oldName;
          throw err;
        }
        const patch = {
          ...customerBackfill(snap.data(), clean.phone, now, uid),
          name: clean.name,
          phone: clean.phone,
          address: clean.address,
          updatedAt: now,
          updatedBy: uid
        };
        tx.update(ref, patch);
        return { id: clean.phone, docId: clean.phone, ...snap.data(), ...patch, existed: true };
      }
      const record = {
        name: clean.name,
        phone: clean.phone,
        address: clean.address,
        ordersCount: 0,
        totalSpent: 0,
        lastOrderAt: null,
        lastSaleId: '',
        createdAt: now,
        createdBy: uid,
        updatedAt: now,
        updatedBy: uid
      };
      if (carried) {
        record.ordersCount = carried.ordersCount;
        record.totalSpent = carried.totalSpent;
        record.lastSaleId = carried.lastSaleId;
        record.lastOrderAt = carried.lastOrderAt;
        record.createdAt = carried.createdAt;
        record.createdBy = carried.createdBy;
      }
      tx.set(ref, record);
      return { id: clean.phone, docId: clean.phone, ...record, existed: false };
    });
  }

  // قائمة العملاء للمدير فقط (القواعد تمنع list عن الكاشير) وبسقف
  // صريح حمايةً لحصة Spark؛ البحث بالتليفون لا يحتاج القائمة أصلًا.
  // الترتيب خادميًا بـ orderBy('updatedAt','desc') حتى ترجع فعلًا
  // أحدث 500 لا أي 500: بلا ترتيب خادمي كان السقف يقطع قبل الترتيب
  // في الذاكرة. التطبيع يضمن updatedAt لكل عميل مطبَّع، لكن عميلًا
  // قديمًا لم يمر بالتطبيع بعد بلا الحقل يستبعده orderBy بصمت —
  // فتُدمج مستنداته بقراءة ثانية بلا ترتيب (فقط إن لم يمتلئ السقف
  // أصلًا) ثم يُرتَّب المدموج في الذاكرة ويُقصّ للسقف. بلا فهرس
  // يُسقط للاستعلام القديم بدل كسر الشاشة.
  async function listCustomers(limit) {
    const capped = Math.min(500, Math.max(1, Math.floor(Number(limit) || 200)));
    const byTime = (a, b) => timestampMillis(b.updatedAt || b.createdAt)
      - timestampMillis(a.updatedAt || a.createdAt);
    const read = docs => docs.map(doc => normalizeCustomerDoc({ id: doc.id, ...doc.data() }));
    // سجلان قديمان بمفتاح واحد بعد التطبيع يُعرض أحدهما فقط —
    // التكرار نفسه يُصلح عند التعديل/الحذف لا بعرض مكرر.
    const dedup = list => {
      const seen = new Set();
      return list.filter(item => {
        const key = String(item.id);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    };
    try {
      const snapshot = await collection('customers')
        .orderBy('updatedAt', 'desc').limit(capped).get();
      const ordered = read(snapshot.docs);
      if (ordered.length >= capped) return dedup(ordered);
      const rest = read((await collection('customers').limit(capped).get()).docs)
        .filter(doc => !ordered.some(item => item.id === doc.id));
      return dedup([...ordered, ...rest].sort(byTime).slice(0, capped));
    } catch (err) {
      if (!isIndexError(err)) throw err;
      const snapshot = await collection('customers')
        .limit(capped).get();
      return dedup(read(snapshot.docs).sort(byTime));
    }
  }

  // المرحلة 4 — أرشفة عميل بدل حذفه نهائيًا: السجل يبقى بكل
  // حقوله وفواتيره، ويظهر في قسم «محذوفون» مع زر استعادة.
  // الحذف النهائي باقٍ في deleteCustomer لمسح Console فقط،
  // والواجهة لا تستدعيه بعد الآن.
  async function setCustomerArchived(customerId, archived) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const raw = String(customerId || '').trim();
    const key = customerPhoneKey(raw);
    // دفعة 3 (22): جرّب أيضًا المعرّف كما ورد تمامًا — مستند
    // قديم معرّفه بفراغات لا يجده المطبَّع ولا المقصوص.
    const ids = [...new Set([key, raw, String(customerId || '')].filter(Boolean))];
    if (!ids.length) throw new Error('معرّف العميل غير صالح');
    const patch = archived
      ? { deleted: true, deletedAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: uid }
      : { deleted: false, deletedAt: null, updatedAt: serverTimestamp(), updatedBy: uid };
    // دفعة 3 (22): update على مستند غائب يرمي not-found — نجاح
    // أحد المعرّفين يكفي، وإن فشل الكل بغياب المستندات يُرفض
    // برسالة «العميل غير موجود» لا بفشل صامت جزئي.
    const results = await Promise.all(ids.map(id => withTimeout(
      collection('customers').doc(id).update(patch), 30000,
      'انتهت مهلة أرشفة العميل — تحقق من الاتصال وحاول مرة أخرى')
      .then(() => true)
      .catch(err => {
        if (err && (err.code === 'not-found' || /not-found|NOT_FOUND/i.test(String(err.message || '')))) return false;
        throw err;
      })));
    if (!results.some(Boolean)) throw new Error('العميل غير موجود');
    return true;
  }
  async function archiveCustomer(customerId) {
    return setCustomerArchived(customerId, true);
  }
  async function restoreCustomer(customerId) {
    return setCustomerArchived(customerId, false);
  }

  async function deleteCustomer(customerId) {
    const raw = String(customerId || '').trim();
    const key = customerPhoneKey(raw);
    // يُحذف المستند المطبَّع والخام معًا: سجل قديم بمعرّف غير
    // مطبَّع كان الحذف بمفتاحه المطبَّع يمرّ بلا أثر ويبقى السجل.
    // معرّف مولّد بلا تليفون (مفتاحه فارغ) يُحذف بمعرّفه الخام.
    const ids = [...new Set([key, raw].filter(Boolean))];
    if (!ids.length) throw new Error('معرّف العميل غير صالح');
    await Promise.all(ids.map(id => withTimeout(
      collection('customers').doc(id).delete(), 30000,
      'انتهت مهلة حذف العميل — تحقق من الاتصال وحاول مرة أخرى')));
    return true;
  }

  // سجل طلبات عميل (للمدير في شاشة العملاء): أحدث الطلبات فعلًا —
  // الترتيب قبل السقف، وإلا رجع أي 50 طلبًا عند تجاوز الحد. يحتاج
  // فهرس customerId+createdAt (في firestore.indexes.json)؛ قبل
  // إنشائه في الكونسول نسقط للاستعلام القديم بدل كسر الشاشة.
  async function listCustomerSales(customerId, limit) {
    const id = customerPhoneKey(customerId);
    if (!id) return [];
    const capped = Math.min(200, Math.max(1, Math.floor(Number(limit) || 50)));
    let snapshot;
    try {
      snapshot = await collection('sales')
        .where('customerId', '==', id).orderBy('createdAt', 'desc').limit(capped).get();
    } catch (err) {
      if (!isIndexError(err)) throw err;
      snapshot = await collection('sales')
        .where('customerId', '==', id).limit(capped).get();
    }
    return snapshot.docs
      .map(doc => withDate({ ...doc.data(), id: doc.id }))
      .sort((a, b) => Number(b.date || 0) - Number(a.date || 0));
  }

  // تحديث حالة توصيل فاتورة فقط — القواعد تفرض الانتقال للأمام
  // (جديد ← في الطريق ← تم التسليم) ولصاحب الفاتورة أو المدير.
  async function updateDeliveryStatus(saleId, status) {
    if (!['on_way', 'delivered'].includes(status)) {
      throw new Error('حالة توصيل غير صالحة');
    }
    // نفس مهلة المطبخ: طلب «في الطريق» لا يعلق بلا مخرج عند تعليق الشبكة.
    await withTimeout(collection('sales').doc(String(saleId)).update({
      deliveryStatus: status,
      deliveryUpdatedAt: serverTimestamp()
    }), 15000, 'انتهت مهلة تحديث حالة التوصيل — تحقق من الاتصال وحاول مرة أخرى');
    return true;
  }

  /* ================= المنتجات والمستخدمون ================= */
  function subscribeProducts(onChange, onError) {
    return subscribeCollection('products', items => {
      const visible = items.filter(item => !isDeletedFlag(item.deleted))
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'));
      const deleted = items.filter(item => isDeletedFlag(item.deleted))
        .sort((a, b) => Number(b.deletedAt || 0) - Number(a.deletedAt || 0));
      onChange(visible, deleted);
    }, onError);
  }

  // حذف نهائي لصنف من سلة المحذوفات — حذف المستند نفسه (القواعد للمدير
  // فقط)، لا مجرد إزالته من حالة التطبيق فيعود عند إعادة التحميل.
  async function deleteProduct(productId) {
    const id = String(productId || '');
    if (!id) throw new Error('معرّف الصنف غير موجود');
    // حذف الصنف نهائيًا يحذف تكلفته السرية معه حتى لا تبقى يتيمة.
    const batch = db().batch();
    batch.delete(collection('products').doc(id));
    batch.delete(collection('productCosts').doc(id));
    await commitBatch(batch);
    const snapshot = lastWritten.get('products');
    if (snapshot) snapshot.delete(id);
    const costSnapshot = lastWritten.get('productCosts');
    if (costSnapshot) costSnapshot.delete(id);
    return true;
  }

  // قراءة صنف واحد للتحقق بعد الحذف: نجاح أمر الحذف لا يكفي وحده
  // إن بقي الصنف على الخادم (رفض متأخر أو نسخة قديمة)، فالواجهة
  // تعيد القراءة وتعلن «لم يثبت» صراحة بدل نجاح وهمي.
  async function getProduct(productId) {
    const id = String(productId || '');
    if (!id) return null;
    const snap = await collection('products').doc(id).get();
    if (!snap || !snap.exists) return null;
    return { ...snap.data(), id: snap.id };
  }

  function hasLegacyPassword(user) {
    return !!user && ['password', 'passwordHash'].some(field =>
      Object.prototype.hasOwnProperty.call(user, field)
      && user[field] !== undefined
      && user[field] !== null
      && user[field] !== '');
  }

  // حساب Auth معروف إما ببريد داخلي مسجل، أو بمعرّف بصيغة Firebase UID
  // (28 حرفًا أبجديًا رقميًا) — معرّفات المستخدمين القدامى قبل Auth كانت
  // قصيرة مولّدة محليًا، فلا تُمس هاشاتهم لأنهم يحتاجونها للترحيل.
  function hasAuthAccount(user) {
    return !!user && (!!String(user.authEmail || '').trim()
      || /^[A-Za-z0-9]{28}$/.test(String(user.id || '')));
  }

  // تنظيف هاشات كلمات المرور القديمة عند دخول المدير: تُمسح من مستندات
  // من لديهم حساب Auth (FieldValue.delete فعليًا، لأن الحفظ merge لا يمسح
  // الحقول)، ويُحذف المستند القديم المكرر إذا وُجد لنفس اسم المستخدم سجل
  // Auth مرحَّل. المستخدم القديم الوحيد بلا Auth لا يُمس — هاشه هو وسيلة
  // دخوله وترحيله الوحيدة.
  async function cleanupLegacyPasswordHashes(users) {
    const list = Array.isArray(users) ? users : [];
    const norm = value => String(value || '').trim().toLowerCase();
    const authUsernames = new Set(list.filter(hasAuthAccount).map(user => norm(user.username)).filter(Boolean));
    const ops = [];
    const cleanedIds = [];
    const removedDuplicateIds = [];
    list.forEach(user => {
      if (!user.id) return;
      // تطبيع active/deleted المفقودين أيضًا بلا هاش قديم: سجل شرعي بلا
      // الحقلين كان يُقفل خارج المنصة، فيُكتبان صراحة عند أول دخول مدير.
      // سجل محذوف فعلًا (deleted === true) لا يُبعث أبدًا من هنا.
      if (!hasLegacyPassword(user) && !(hasAuthAccount(user) && (user.active === undefined || user.deleted === undefined))) return;
      if (!hasAuthAccount(user) && authUsernames.has(norm(user.username))) {
        ops.push({ type: 'delete', ref: collection('users').doc(String(user.id)) });
        removedDuplicateIds.push(String(user.id));
      } else if (hasAuthAccount(user)) {
        ops.push({
          type: 'update',
          ref: collection('users').doc(String(user.id)),
          data: {
            password: global.firebase.firestore.FieldValue.delete(),
            passwordHash: global.firebase.firestore.FieldValue.delete(),
            // مستندات قديمة قد تفتقد active/deleted اللذين تعتمد عليهما
            // القواعد — نطبّعهما مع الحفاظ على الإيقاف المتعمد، ولا
            // نُعيد سجلًا محذوفًا فعلًا.
            active: isActiveFlag(user.active),
            ...(user.deleted === undefined ? { deleted: false } : {})
          }
        });
        cleanedIds.push(String(user.id));
      }
    });
    for (let start = 0; start < ops.length; start += 400) {
      const batch = db().batch();
      ops.slice(start, start + 400).forEach(op => {
        if (op.type === 'delete') batch.delete(op.ref);
        else batch.update(op.ref, op.data);
      });
      await commitBatch(batch);
    }
    if (ops.length) {
      const removed = new Set(removedDuplicateIds);
      seedSnapshot('users', list.filter(user => !removed.has(String(user.id))));
    }
    return { cleanedIds, removedDuplicateIds };
  }

  function subscribeUser(uid, onChange, onError) {
    return collection('users').doc(String(uid)).onSnapshot(snap => {
      if (!snap.exists) { onChange(null); return; }
      const data = snap.data() || {};
      // 12: الدور/النشاط مطبّعان كما في readState — لقطة خام
      // (مدير/manager/ADMIN، active:'1') كانت تكتب فوق
      // currentUser المطبّع عند الدخول فيفقد المدير صلاحيته
      // في كل فحوص الواجهة الصارمة role === 'admin'.
      onChange({
        id: snap.id, ...data,
        role: normalizeRole(data.role) || data.role,
        active: data.active === undefined ? true : isTrueFlag(data.active)
      });
    }, onError);
  }

  // ربط سجل مستخدم بحساب Auth جديد في دفعة ذرية واحدة: إنشاء السجل
  // الجديد وحذف القديم ينجحان معًا أو يفشلان معًا. الترتيب القديم
  // (حذف ثم حفظ تفاضلي) كان قد يفقد السجل نهائيًا عند فشل الحفظ لأن
  // لقطة lastWritten ترى البصمة مطابقة فلا تكتب الاسترجاع.
  async function relinkUserRecord(oldId, newUser) {
    const clean = { ...newUser, deleted: false };
    delete clean.password;
    delete clean.passwordHash;
    const newId = String(clean.id || '');
    if (!newId) throw new Error('معرّف المستخدم الجديد غير موجود');
    const batch = db().batch();
    batch.set(collection('users').doc(newId), clean, { merge: false });
    if (oldId && String(oldId) !== newId) {
      batch.delete(collection('users').doc(String(oldId)));
    }
    await commitBatch(batch);
    const verify = await collection('users').doc(newId).get();
    if (!verify.exists) throw new Error('تعذر التحقق من حفظ سجل المستخدم');
    const snapshot = lastWritten.get('users') || new Map();
    if (oldId) snapshot.delete(String(oldId));
    snapshot.set(newId, fingerprint(entryFor('users', clean, 0).data));
    lastWritten.set('users', snapshot);
    return { id: newId, ...verify.data() };
  }

  // د-تحسين: حجز اسم المستخدم في مجموعة usernames (المعرّف هو
  // الاسم الصغير نفسه) — القواعد ترفض إنشاء حجز مكرر، فيستحيل
  // إنشاء مستخدمين بنفس الاسم من جهازين في نفس اللحظة. الحجز
  // قبل إنشاء الحساب، والتحرير عند فشل الإنشاء أو تغيير الاسم.
  function usernameDocId(username) {
    return String(username || '').trim().toLowerCase();
  }
  async function reserveUsername(username, uid) {
    const name = usernameDocId(username);
    if (!name) throw new Error('اسم المستخدم غير صالح');
    if (!uid) throw new Error('معرّف المستخدم غير موجود');
    const ref = collection('usernames').doc(name);
    const snap = await ref.get();
    if (snap.exists) {
      const data = snap.data() || {};
      if (String(data.uid || '') === String(uid)) return true;
      throw new Error('اسم المستخدم مستخدم بالفعل');
    }
    await ref.set({ uid: String(uid), createdAt: serverTimestamp() });
    return true;
  }
  async function releaseUsername(username, uid) {
    const name = usernameDocId(username);
    if (!name) return false;
    const ref = collection('usernames').doc(name);
    const snap = await ref.get();
    if (!snap.exists) return false;
    const data = snap.data() || {};
    if (uid && String(data.uid || '') !== String(uid)) return false;
    await ref.delete();
    return true;
  }

  // دفعة C م-12: استكمال حجوزات أسماء القدامى (قبل ميزة الحجز)
  // — غائب يُنشأ، وموجود لصاحبه يُترك، ومتعارض لغيره يُعدّ ولا
  // يُسرق. idempotent: إعادة التشغيل لا تغيّر شيئًا.
  async function backfillUsernameReservations(users) {
    let created = 0;
    let conflicts = 0;
    for (const user of (Array.isArray(users) ? users : [])) {
      const name = usernameDocId(user && user.username);
      const uid = String((user && user.id) || '');
      if (!name || !uid) continue;
      const ref = collection('usernames').doc(name);
      const snap = await ref.get();
      if (snap.exists) {
        if (String((snap.data() || {}).uid || '') !== uid) conflicts++;
        continue;
      }
      await ref.set({ uid, createdAt: serverTimestamp() });
      created++;
    }
    return { created, conflicts };
  }

  // إعداد أول مدير: سجل المستخدم وعلامة الإعداد في دفعة واحدة تتحقق
  // منها القواعد بـ getAfter. بلا العلامة كان إنشاء أول سجل مستحيلًا
  // لأن القواعد تشترط مديرًا قائمًا، وبها لا يمكن تكرار الإعداد.
  async function bootstrapFirstAdmin(user) {
    const clean = { ...user, role: 'admin', active: true, deleted: false };
    delete clean.password;
    delete clean.passwordHash;
    const uid = String(clean.id || '');
    if (!uid || uid !== currentUid()) throw new Error('حساب الإعداد لا يطابق جلسة الدخول');
    const batch = db().batch();
    batch.set(collection('users').doc(uid), clean, { merge: false });
    batch.set(collection('settings').doc('bootstrap'), {
      initialized: true,
      adminUid: uid,
      createdAt: serverTimestamp()
    }, { merge: false });
    batch.set(collection('settings').doc('main'), {
      storeName: 'مطعم وكافيه العشري',
      taxRate: 0,
      currency: 'ج.م'
      // لا invoiceCounter هنا: مصدر الترقيم الوحيد invoiceCounters/main.
    }, { merge: true });
    batch.set(collection('invoiceCounters').doc('main'), {
      nextInvoiceNo: 1000,
      lastSaleId: '',
      lastCashierId: uid,
      updatedAt: serverTimestamp()
    }, { merge: false });
    // دفعة C م-12: حجز اسم المدير الأول داخل دفعة الإعداد نفسها.
    const usernameKey = usernameDocId(clean.username);
    if (usernameKey) {
      batch.set(collection('usernames').doc(usernameKey), {
        uid, createdAt: serverTimestamp()
      }, { merge: false });
    }
    batch.set(collection('invoiceCounters').doc('shift'), {
      nextShiftNo: 1,
      lastShiftId: '',
      lastCashierId: uid,
      updatedAt: serverTimestamp()
    }, { merge: false });
    await commitBatch(batch);
    const verify = await collection('users').doc(uid).get();
    if (!verify.exists) throw new Error('تعذر التحقق من إنشاء حساب المدير');
    seedSnapshot('users', [{ id: uid, ...verify.data() }]);
    return { id: uid, ...verify.data() };
  }

  function deterministicDocId(value) {
    return String(value || '').replace(/\//g, '_').slice(0, 500);
  }

  // قراءة ورديات المستخدم الحالي وحده من الخادم (لتجديد الحالة قبل
  // قرار فتح/إغلاق أو بعد فشل بيع بسبب وردية): بلا اشتراك لحظي
  // للورديات كانت الحالة المحلية تَقدَم — وردية أُغلقت من جهاز آخر
  // تبقى «مفتوحة» محليًا فيفشل كل بيع ولا يُفتح بديل. نفس استعلام
  // قراءة الدخول للكاشير وبديله عند غياب الفهرس المركب.
  async function readOwnShifts() {
    const uid = currentUid();
    if (!uid) return [];
    // مؤشر الوردية من سجل المستخدم: الطريق الوحيد ليتيمة بلا
    // حقل مالك. فشل قراءته لا يعطّل التجديد كله.
    let activeShiftId = null;
    try {
      const userSnap = await collection('users').doc(String(uid)).get();
      activeShiftId = userSnap.exists ? userSnap.data().activeShiftId : null;
    } catch (_err) { activeShiftId = null; }
    const result = await readCashierShifts(uid, 100, activeShiftId);
    return result.items;
  }

  // م-18: مصروفات وردية بعينها (المربوطة بها بـ shiftId) — الكاشير
  // يقرأ مصروفات ورديته فقط بقاعدة تتحقق من مالك الوردية، والمدير
  // يجدّد بها قبل الإغلاق. سقف 501 يكشف القصّ بدل إخفائه.
  // حرجة2: قراءة وردية كاملة بلا قصّ صامت — الحد يتضاعف حتى
  // تأتي صفحة ناقصة، فلا يفسد سقف 500 متوقع الإغلاق. سقف أخير
  // 20001 يرمي صراحة فيوقف الإغلاق بدل متوقع ناقص.
  async function readShiftDocs(name, shiftId) {
    const id = String(shiftId || '').trim();
    if (!id) return [];
    let limit = 501;
    for (;;) {
      const snapshot = await collection(name).where('shiftId', '==', id).limit(limit).get();
      if (snapshot.docs.length < limit) {
        return docsFromSnapshot(snapshot).filter(item => !isDeletedFlag(item.deleted));
      }
      if (limit >= 20001) throw new Error('وردية ضخمة جدًا — تعذر قراءة كل سجلاتها للإغلاق');
      limit = Math.min(20001, limit * 4 - 3);
    }
  }
  async function readShiftExpenses(shiftId) { return readShiftDocs('expenses', shiftId); }
  async function readShiftSales(shiftId) { return readShiftDocs('sales', shiftId); }

  // ج-2 (2ب): قيود مردود طازجة لحظة الإغلاق — نفس نطاق التحميل
  // الأولي حرفيًا (الكاشير قيوده هو + ما استرجعه هو، والمدير
  // الكل)، فمردود جهاز آخر بعد تحميل الصفحة يُكتشف عند الإغلاق
  // بدل إغلاق بمتوقع قديم. قيود المردود بلا shiftId (لها
  // originalShiftId فقط) فلا يصلح لها readShiftDocs.
  async function readReturnAdjustmentsFresh(currentUser) {
    const isCashier = normalizeRole(currentUser && currentUser.role) === 'cashier';
    if (!isCashier) return readCollection('returnAdjustments');
    const id = String((currentUser && currentUser.id) || '');
    const [own, returned] = await Promise.all([
      readFiltered('returnAdjustments', 'cashierId', '==', id),
      readFiltered('returnAdjustments', 'returnedBy', '==', id)
        .catch(err => { if (isIndexError(err)) return []; throw err; })
    ]);
    return mergeById(own, returned);
  }

  // دفعة ب (5): وردية واحدة طازجة من الخادم لحظة القرار —
  // مزامنة المدير اليدوية كانت تقرر من state.shifts المحلية:
  // وردية مفتوحة فعلًا تظهر مغلقة/غائبة محليًا فتُسقطها
  // المزامنة بلا وردية. قراءة مستند واحد (بلا استعلام ولا
  // فهرس)، والقواعد تسمح للمدير بكل الورديات وللكاشير بورديته.
  async function readShiftById(shiftId) {
    const id = String(shiftId || '').trim();
    if (!id) return null;
    const snap = await collection('shifts').doc(id).get();
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }

  // أس-1 (إعادة مراجعة): تحديث ذاتي مصغّر لسجل المستخدم —
  // lastLoginAt/activeShiftId فقط، لا السجل المطبَّع كاملًا.
  // كاشير قديم role:'كاشير'/active:'1' كان حفظه الكامل يكتب
  // role:'cashier'/active:true مع الحقل فيرفضه changedOnly
  // في القواعد. مؤشر الوردية في openShift/closeShift مصغّر
  // أصلًا بـ tx.update؛ آخر دخول يمر من هنا. بعد النجاح تُزامن
  // لقطة الحفظ التفاضلي بالسجل المحلي حتى لا يعيد save('users')
  // التالي كتابة السجل كاملًا من أجل هذا الحقل وحده.
  async function updateOwnUserFields(fields, localRecord) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const patch = {};
    if (fields && fields.lastLoginAt !== undefined) patch.lastLoginAt = fields.lastLoginAt;
    if (fields && fields.activeShiftId !== undefined) patch.activeShiftId = fields.activeShiftId;
    // دفعة C م-10: الاسم المعروض ذاتي أيضًا (القواعد تسمح به
    // في changedOnly) — حفظه كاملًا مطبّعًا كان يرفضه للقديم.
    if (fields && fields.name !== undefined) {
      const name = String(fields.name || '').trim().slice(0, 100);
      if (!name) throw new Error('الاسم غير صالح');
      patch.name = name;
    }
    if (!Object.keys(patch).length) return false;
    await withTimeout(collection('users').doc(uid).update(patch), 30000,
      'انتهت مهلة تحديث سجل المستخدم — تحقق من الاتصال وحاول مرة أخرى');
    if (localRecord && String(localRecord.id) === String(uid)) {
      const snapshot = lastWritten.get('users') || new Map();
      snapshot.set(String(uid), fingerprint(entryFor('users', localRecord, 0).data));
      lastWritten.set('users', snapshot);
    }
    return true;
  }

  // 3: الورديات المفتوحة فعلًا لمالك (أو اليتيمة بلا مالك نصي
  // عند تمرير ''/null) مرتبة الأقدم أولًا — المؤشر وحده لا يكفي
  // حارسًا: مؤشر ضائع/مشير لمغلقة كان يسمح بوردية ثالثة فوق
  // ورديتين مفتوحتين وتبقى الأقدم يتيمة. المحذوفة مستبعدة.
  async function readOpenShifts(ownerValues) {
    const snapshots = await Promise.all(ownerValues.map(owner =>
      collection('shifts').where('openedById', '==', owner)
        .where('status', '==', 'open').limit(20).get()));
    const merged = mergeById(...snapshots.map(docsFromSnapshot))
      .filter(shift => shift.status === 'open' && !isDeletedFlag(shift.deleted));
    return merged.sort((a, b) =>
      (timestampMillis(a.openedAt) - timestampMillis(b.openedAt))
      || ((Number(a.shiftNo) || 0) - (Number(b.shiftNo) || 0)));
  }

  // فتح/إغلاق وردية بمعاملة ومؤشر على سجل المستخدم: جهازان لا يفتحان
  // ورديتين لنفس الكاشير، ورقم الوردية من عدّاد ذري لا من طول القائمة.
  async function openShift(shift) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const shiftId = String(shift.id || createId());
    // عدّاد ورديات نصي قديم (nextShiftNo: '5') يمنع فتح الوردية:
    // فرع تحديث العدّاد في القواعد يحسب old + 1 بلا حارس نوع
    // فيرفض، وفرع إنشاء الوردية يقارن النص بالرقم فيرفض أيضًا.
    // يُشفى هنا برقم صريح قبل المعاملة (المدير يمر من فرع
    // isAdmin، والكاشير يُرفض شفاؤه فيُقال له السبب صراحةً بدل
    // permission-denied عام من المعاملة).
    try {
      const counterPre = await collection('invoiceCounters').doc('shift').get();
      if (counterPre && counterPre.exists) {
        const rawNext = counterPre.data().nextShiftNo;
        if (!(Number.isInteger(rawNext) && rawNext >= 1)) {
          // م-2: لأعلى لا أرضية — 5.7 تعني أن 5 مستعملة، فالشفاء 6.
          const healed = Math.max(1, Math.ceil(numberOrZero(rawNext) || 1));
          try {
            await collection('invoiceCounters').doc('shift').set(
              { nextShiftNo: healed, updatedAt: serverTimestamp() }, { merge: true });
          } catch (_healError) {
            throw new Error('عدّاد الورديات قديم بنوع خاطئ — يحتاج إصلاح مدير (زر التنظيف) قبل فتح وردية جديدة');
          }
        }
      }
    } catch (error) {
      if (error && /عدّاد الورديات قديم/.test(error.message || '')) throw error;
      // قراءة العدّاد قبل المعاملة أفضل جهد فقط؛ المعاملة نفسها
      // تقرؤه وتفشل برسالتها إن تعذّرت القراءة هنا.
    }
    // 3: لا وردية جديدة فوق مفتوحة قائمة ولو ضاع المؤشر أو
    // أشار لمغلقة — تُشفى الإشارة للأقدم المفتوحة ويُرفض الفتح
    // برسالة تسميها، فتُغلق الأقدم أولًا ولا تولد ثالثة يتيمة.
    // سباق جهازين بلا مفتوحة أصلًا تحسمه معاملة المؤشر أسفل.
    let existingOpen = [];
    try {
      existingOpen = await readOpenShifts([uid, '', null]);
    } catch (_queryError) {
      throw new Error('تعذر التحقق من الورديات المفتوحة — تحقق من الاتصال وحاول مرة أخرى');
    }
    if (existingOpen.length) {
      const oldest = existingOpen[0];
      try {
        const userSnap = await collection('users').doc(uid).get();
        if (userSnap.exists
            && String(userSnap.data().activeShiftId || '') !== String(oldest.id)) {
          await collection('users').doc(uid).update({ activeShiftId: String(oldest.id) });
        }
      } catch (_healError) { /* الرفض نفسه هو الحماية؛ الشفاء أفضل جهد */ }
      throw new Error(existingOpen.length > 1
        ? `توجد ${existingOpen.length} ورديات مفتوحة لهذا المستخدم — أغلق الأقدم (#${oldest.shiftNo ?? '—'}) أولًا قبل فتح وردية جديدة`
        : `توجد وردية مفتوحة بالفعل لهذا المستخدم (#${oldest.shiftNo ?? '—'}) — أغلقها قبل فتح وردية جديدة`);
    }
    const record = await db().runTransaction(async tx => {
      const userRef = collection('users').doc(uid);
      const counterRef = collection('invoiceCounters').doc('shift');
      const userSnap = await tx.get(userRef);
      const counterSnap = await tx.get(counterRef);
      if (!userSnap.exists || !accountActive(userSnap.data())) throw accountInactiveError(userSnap.exists ? userSnap.data() : null);
      const activeShiftId = String(userSnap.data().activeShiftId || '');
      if (activeShiftId) {
        const activeSnap = await tx.get(collection('shifts').doc(activeShiftId));
        if (activeSnap.exists && activeSnap.data().status === 'open') {
          throw new Error('توجد وردية مفتوحة بالفعل لهذا المستخدم');
        }
      }
      // بسيط: ceil لا floor — عدّاد كسري 5.7 يعني 5 مستعملة،
      // وأرضيته تعيد رقم وردية (الشفاء قبل المعاملة أفضل جهد).
      const shiftNo = counterSnap.exists
        ? Math.max(1, Math.ceil(numberOrZero(counterSnap.data().nextShiftNo) || 1))
        : Math.max(1, Math.ceil(numberOrZero(shift.shiftNo) || 1));
      // رصيد افتتاحي غير رقمي يُرفض صراحة بدل تصفيره بصمت؛
      // الفارغ/الغائب صفر شرعي (وردية بلا نقد افتتاحي).
      if (shift.openingCash !== undefined && shift.openingCash !== null
          && String(shift.openingCash).trim() !== ''
          && parseArabicNumber(shift.openingCash) === null) {
        throw new Error('رصيد الافتتاح غير رقمي — اكتب رقمًا (0 أو أكثر) أو اتركه فارغًا');
      }
      const now = serverTimestamp();
      const record = {
        ...shift,
        id: shiftId,
        shiftNo,
        status: 'open',
        openedAt: Number(shift.openedAt) || Date.now(),
        openedById: uid,
        openedByName: String(shift.openedByName || userSnap.data().name || ''),
        openingCash: Math.max(0, numberOrZero(shift.openingCash)),
        openingNote: String(shift.openingNote || '').slice(0, 300),
        totalSales: 0,
        cashSales: 0,
        cardSales: 0,
        walletSales: 0,
        salesCount: 0,
        deleted: false,
        createdAt: now,
        updatedAt: now
      };
      tx.set(collection('shifts').doc(shiftId), record, { merge: false });
      tx.set(counterRef, {
        nextShiftNo: shiftNo + 1,
        lastShiftId: shiftId,
        lastCashierId: uid,
        updatedAt: now
      }, { merge: true });
      tx.update(userRef, { activeShiftId: shiftId });
      return record;
    });
    // اللقطة بعد نجاح المعاملة فقط: داخلها قد تُعاد أو تفشل فيظن
    // الحفظ التالي أن الكتابة تمت ويتخطى التغيير بصمت.
    const snapshot = lastWritten.get('shifts') || new Map();
    snapshot.set(shiftId, fingerprint(entryFor('shifts', record, 0).data));
    lastWritten.set('shifts', snapshot);
    return record;
  }

  async function closeShift(shiftId, patch) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    // 3: أقدم وردية مفتوحة متبقية للمالك بعد هذا الإغلاق —
    // المؤشر يعاد إليها داخل المعاملة بدل إخلائه وتركها يتيمة.
    // قراءة قبل المعاملة وتتحقق المعاملة من بقائها مفتوحة؛
    // فشل القراءة لا يعطّل الإغلاق (المؤشر يُخلى كما قبل).
    let remainingCandidate = null;
    let remainingCount = 0;
    try {
      const preSnap = await collection('shifts').doc(String(shiftId)).get();
      if (preSnap.exists) {
        const preOwner = shiftOwnerId(preSnap.data());
        const values = (!preOwner || preOwner === uid) ? [uid, '', null] : [preOwner];
        const remaining = (await readOpenShifts(values))
          .filter(item => String(item.id) !== String(shiftId));
        remainingCandidate = remaining[0] || null;
        remainingCount = remaining.length;
      }
    } catch (_remainingError) { remainingCandidate = null; remainingCount = 0; }
    const closed = await db().runTransaction(async tx => {
      const userRef = collection('users').doc(uid);
      const shiftRef = collection('shifts').doc(String(shiftId));
      const userSnap = await tx.get(userRef);
      const shiftSnap = await tx.get(shiftRef);
      if (!userSnap.exists || !accountActive(userSnap.data())) throw accountInactiveError(userSnap.exists ? userSnap.data() : null);
      if (!shiftSnap.exists) throw new Error('الوردية غير موجودة');
      const shift = shiftSnap.data();
      const isAdmin = normalizeRole(userSnap.data().role) === 'admin';
      // يتيمة بلا مالك: وردية المشغّل الحالي كما تعتبرها الواجهة،
      // تُغلق وتُشفى باسمه أسفل؛ وردية زميل حقيقية ممنوعة.
      if (!isAdmin && !isOrphanShift(shift)
        && shiftOwnerId(shift) !== uid) throw new Error('لا يمكنك إغلاق وردية مستخدم آخر');
      if (shift.status !== 'open') throw new Error('الوردية مغلقة بالفعل');
      // عدّ/متوقع غير رقمي يُرفض صراحة بدل تصفيره بصمت فيُسجَّل
      // فارق وهمي؛ الواجهة ترفضهما قبلًا، وهذا حارس أخير.
      if (patch && patch.closingCash !== undefined && patch.closingCash !== null
          && String(patch.closingCash).trim() !== ''
          && parseArabicNumber(patch.closingCash) === null) {
        throw new Error('النقد الفعلي غير رقمي — أعد عدّ الدرج واكتب المبلغ');
      }
      if (patch && patch.expectedCash !== undefined && patch.expectedCash !== null
          && String(patch.expectedCash).trim() !== ''
          && parseArabicNumber(patch.expectedCash) === null) {
        throw new Error('النقد المتوقع غير رقمي — أعد حساب ملخص الوردية');
      }
      const closingCash = Math.max(0, numberOrZero(patch && patch.closingCash));
      const expectedCash = numberOrZero(patch && patch.expectedCash);
      // 10: مكوّنا المعادلة يُحفظان مع الإغلاق فتشترط القواعد
      // expectedCash = الافتتاحي + النقدي − المصروفات − مردود سابق.
      const expensesTotal = Math.max(0, numberOrZero(patch && patch.expensesTotal));
      const cashReturnsOtherShift = Math.max(0,
        numberOrZero(patch && patch.cashReturnsOtherShift));
      // سبب الفارق (patch.cashDifferenceNote): يُكتب هنا منذ 2026-12-21
      // بعد أن سمحت القواعد بالحقل في قائمة حقول الإغلاق (نص ≤200 حرف،
      // وإجباري عند فرق غير صفر). يُقصّ دفاعيًا قبل الكتابة.
      const closedAtMs = Number(patch && patch.closedAt) || Date.now();
      // شفاء مالك/openedAt اليتيمة داخل إغلاقها نفسه (القواعد
      // تسمح بهما في قائمة حقول الإغلاق بشروط الشفاء فقط).
      // مدير يغلق يتيمة لا ينسبها لنفسه: يُشفى تاريخها فقط.
      const healPatch = shiftHealPatch(shift, uid, closedAtMs);
      if (isAdmin && isOrphanShift(shift)) delete healPatch.openedById;
      const updated = {
        status: 'closed',
        deleted: false, // شفاء وردية قديمة بلا deleted (القواعد تشترطه)
        ...healPatch,
        closedAt: closedAtMs,
        closingCash,
        expectedCash,
        expensesTotal,
        cashReturnsOtherShift,
        cashDifference: roundCents(closingCash - expectedCash),
        ...(patch && patch.cashDifferenceNote
          ? { cashDifferenceNote: String(patch.cashDifferenceNote).slice(0, 200) } : {}),
        updatedAt: serverTimestamp()
      };
      // مدير يغلق وردية كاشير: مؤشر المالك يُخلى أيضًا وإلا بقي
      // الكاشير ممنوعًا من فتح وردية جديدة.
      const ownerId = shiftOwnerId(shift);
      let ownerRef = null;
      let ownerSnap = null;
      if (ownerId && ownerId !== uid) {
        ownerRef = collection('users').doc(ownerId);
        ownerSnap = await tx.get(ownerRef);
      }
      // المتبقية المرشحة ما زالت مفتوحة ولنفس المالك/يتيمة؟
      // أُغلقت من جهاز آخر بين القراءة والمعاملة فلا مؤشر لها.
      let nextOpenShiftId = null;
      if (remainingCandidate) {
        const candidateSnap = await tx.get(
          collection('shifts').doc(String(remainingCandidate.id)));
        if (candidateSnap.exists
            && candidateSnap.data().status === 'open'
            && !isDeletedFlag(candidateSnap.data().deleted)
            && (shiftOwnerId(candidateSnap.data()) === (ownerId || uid)
              || isOrphanShift(candidateSnap.data()))) {
          nextOpenShiftId = String(remainingCandidate.id);
        }
      }
      tx.update(shiftRef, updated);
      if (String(userSnap.data().activeShiftId || '') === String(shiftId)) {
        // مؤشر الفاعل يعاد لمتبقيته هو/اليتيمة فقط — مدير يغلق
        // وردية كاشير لا يشير مؤشره لوردية الكاشير المتبقية.
        const actorNext = (!ownerId || ownerId === uid) ? nextOpenShiftId : null;
        tx.update(userRef, { activeShiftId: actorNext });
      }
      // إخلاء مؤشر المالك: validUserUpdate يشترط role في المستند
      // بعد التحديث، فتحديث بلا دور لمالك قديم بلا role يرفض إغلاق
      // الوردية كله بـ permission-denied. يُكتب الدور الموجود صراحةً
      // مع التحديث؛ وإن غاب الدور أصلًا يُتخطى إخلاء المؤشر (مؤشر
      // يشير لوردية مغلقة لا يمنع فتح وردية جديدة — openShift
      // يفحص حالة الوردية) وتُبلَّغ النتيجة ليراجعه المدير.
      // null = لا مؤشر مالك آخر لإخلائه، true = أُخلي، false = تُخطي
      // لمالك بلا دور صالح.
      let ownerActiveShiftCleared = null;
      if (ownerRef && ownerSnap && ownerSnap.exists
          && String(ownerSnap.data().activeShiftId || '') === String(shiftId)) {
        if (hasStaffRole(ownerSnap.data())) {
          tx.update(ownerRef, { activeShiftId: nextOpenShiftId, role: ownerSnap.data().role });
          ownerActiveShiftCleared = true;
        } else {
          ownerActiveShiftCleared = false;
        }
      }
      return {
        id: String(shiftId), ...shift, ...updated, ownerActiveShiftCleared,
        nextOpenShiftId, remainingOpenCount: nextOpenShiftId ? remainingCount : 0
      };
    });
    const snapshot = lastWritten.get('shifts') || new Map();
    snapshot.set(String(shiftId), fingerprint(entryFor('shifts', closed, 0).data));
    lastWritten.set('shifts', snapshot);
    return closed;
  }

  /* ================= إحياء قيم النسخة الاحتياطية ================= */
  function reviveBackupValue(value) {
    if (Array.isArray(value)) return value.map(reviveBackupValue);
    if (value && typeof value === 'object') {
      const seconds = value.seconds ?? value._seconds;
      const nanos = value.nanoseconds ?? value._nanoseconds ?? 0;
      if (typeof seconds === 'number' && Object.keys(value).length <= 2) {
        return global.firebase.firestore.Timestamp.fromMillis(seconds * 1000 + Math.floor(nanos / 1e6));
      }
      return Object.fromEntries(Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, reviveBackupValue(item)]));
    }
    return value;
  }

  // استعادة كاملة ومتحققة (مدير فقط): تُفحص النسخة كلها قبل أي كتابة،
  // ثم تُكتب كل المجموعات بما فيها المبيعات والحركات، وتُحذف المستندات
  // الزائدة عن النسخة، ويُتحقق من الأعداد بعدها. حسابات المستخدمين لا
  // تُستبدل أبدًا (قد تقفل المدير خارج النظام وAuth لا يُستعاد من ملف)،
  // وعدّاد الفواتير لا يرجع للخلف. أي فشل يرمي خطأ ولا يُعلن نجاحًا.
  async function restoreBackup(data, currentUser) {
    const uid = currentUid();
    // 12: مدير بدور قديم غير مطبّع مدير هنا أيضًا.
    if (!uid || !currentUser || normalizeRole(currentUser.role) !== 'admin') {
      throw new Error('استعادة النسخة الاحتياطية للمدير فقط');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('ملف النسخة غير صالح');
    if (data.schemaVersion !== undefined && ![1, 2].includes(Number(data.schemaVersion))) {
      throw new Error('إصدار النسخة الاحتياطية غير مدعوم');
    }
    const arrays = ['products', 'sales', 'moves', 'categories', 'suppliers', 'parked', 'expenses', 'shifts', 'customers', 'productCosts', 'purchaseOrders', 'stockCounts', 'returnAdjustments', 'saleCosts', 'auditLog', 'ledgerMoves'];
    for (const key of arrays) {
      if (data[key] !== undefined && !Array.isArray(data[key])) throw new Error(`حقل ${key} في النسخة غير صالح`);
      if ((data[key] || []).length > 30000) throw new Error(`حقل ${key} أكبر من حد الاستعادة الآمن`);
    }
    if (!Array.isArray(data.products) || !Array.isArray(data.sales)) {
      throw new Error('النسخة ناقصة: المنتجات والمبيعات مطلوبة');
    }
    // نسخة قديمة بلا مصفوفة moves: لا تُمس الحركات الحالية أصلًا
    // (غياب الحقل لا يعني فارغة — كان يمسح تاريخ المخزون كله).
    const hasMoves = Array.isArray(data.moves);
    if (!hasMoves) data.moves = [];
    let undatedSales = 0;
    let undatedShifts = 0;
    const prepare = (items, label, validate) => {
      const seen = new Set();
      return (items || []).map((raw, index) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}: عنصر غير صالح في الصف ${index + 1}`);
        const item = reviveBackupValue(raw);
        const id = deterministicDocId(item.id || `${label}-${index + 1}`);
        if (!id || seen.has(id)) throw new Error(`${label}: معرّف مكرر أو فارغ (${id || index + 1})`);
        seen.add(id);
        const { id: _ignored, ...doc } = item;
        if (validate) validate(doc, id);
        return { id, data: doc };
      });
    };
    const prepared = {
      products: prepare(data.products, 'products', (doc, id) => {
        if (!String(doc.name || '').trim()) throw new Error('منتج بلا اسم في النسخة');
        // تطبيع ما تشترطه القواعد قبل أي كتابة: نسخة قديمة بحقل
        // ناقص/نوع خاطئ كانت تفشل في منتصف دفعات الكتابة فتترك
        // استعادة نصفية.
        doc.name = String(doc.name).trim().slice(0, 200);
        doc.deleted = isDeletedFlag(doc.deleted);
        doc.active = isActiveFlag(doc.active);
        doc.category = String(doc.category || '').slice(0, 100);
        doc.barcode = String(doc.barcode || '').slice(0, 64);
        doc.sizes = Array.isArray(doc.sizes) ? doc.sizes.slice(0, 50) : [];
        doc.modifiers = Array.isArray(doc.modifiers) ? doc.modifiers.slice(0, 50) : [];
        doc.qty = Math.min(1000000, Math.max(0, numberOrZero(doc.qty)));
        doc.minQty = Math.max(0, numberOrZero(doc.minQty));
        // buyPrice في نسخة قديمة تُستخرج للمجموعة السرية أسفل، ولا
        // تعود لمستند المنتج أبدًا.
        delete doc.buyPrice;
        doc.sellPrice = roundCents(Math.min(100000000, Math.max(0, numberOrZero(doc.sellPrice))));
        if (doc.recipe !== undefined) doc.recipe = normalizeRecipe(doc.recipe, id);
      }),
      sales: prepare(data.sales, 'sales', doc => {
        // دفعة C م-7: 0 رقم تاريخي لفاتورة قديمة بلا ترقيم
        // (legacyInvoiceNo يكتبه هكذا) — يُقبل، والسالب/الكسري يُرفض.
        if (!Number.isInteger(parseArabicNumber(doc.invoiceNo)) || parseArabicNumber(doc.invoiceNo) < 0) throw new Error('فاتورة برقم غير صالح في النسخة');
        doc.invoiceNo = parseArabicNumber(doc.invoiceNo);
        if (!Array.isArray(doc.items)) throw new Error('فاتورة بلا أصناف في النسخة');
        doc.cashierId = String(doc.cashierId || uid);
        // مرتجعة بصيغها القديمة كلها ('true'/1/حالة 'returned'/
        // returnedAt): المقارنة === true وحدها كانت تعيد فاتورة
        // مرتجعة قديمة «حية» فتُحسب إيرادًا بعد الاستعادة.
        doc.returned = isReturnedLegacy(doc);
        doc.deleted = isDeletedFlag(doc.deleted);
        doc.total = numberOrZero(doc.total);
        doc.subtotal = numberOrZero(doc.subtotal ?? doc.total);
        doc.discount = Math.max(0, numberOrZero(doc.discount));
        doc.tax = Math.max(0, numberOrZero(doc.tax));
        doc.loyaltyDiscount = Math.max(0, numberOrZero(doc.loyaltyDiscount));
        doc.deliveryFee = Math.max(0, numberOrZero(doc.deliveryFee));
        doc.received = Math.max(0, numberOrZero(doc.received));
        // سطور فاسدة (كمية صفر/سالبة أو سعر سالب) تُرفض بدل تلويث
        // التقارير والمخزون.
        doc.items.forEach((line, lineIndex) => {
          if (!line || typeof line !== 'object') throw new Error(`فاتورة بسطر غير صالح في النسخة (السطر ${lineIndex + 1})`);
          const lineQty = numberOrZero(line.qty ?? line.quantity);
          const linePrice = numberOrZero(line.price ?? line.unitPrice ?? line.total);
          if (!(lineQty > 0)) throw new Error(`فاتورة بكمية غير صالحة في النسخة (السطر ${lineIndex + 1})`);
          if (linePrice < 0) throw new Error(`فاتورة بسعر سالب في النسخة (السطر ${lineIndex + 1})`);
        });
        if (Array.isArray(doc.paymentParts) && doc.paymentParts.length > 0) {
          // فاتورة مقسّمة في النسخة: أجزاؤها يجب أن تكون صالحة
          // ومجموعها الإجمالي، وإلا تُرفض النسخة بدل تحويلها نقدًا صامتًا.
          const amounts = storedPaymentAmounts(doc);
          const sum = amounts['نقدي'] + amounts['بطاقة'] + amounts['محفظة'];
          const rawSum = doc.paymentParts.reduce(
            (acc, part) => acc + Math.max(0, numberOrZero(part && part.amount)), 0);
          if (centsOf(sum) !== centsOf(doc.total) || centsOf(rawSum) !== centsOf(doc.total)) {
            throw new Error('فاتورة بأجزاء دفع غير صالحة في النسخة');
          }
          doc.paymentParts = ['نقدي', 'بطاقة', 'محفظة']
            .filter(method => amounts[method] > 0)
            .map(method => ({ method, amount: amounts[method] }));
          doc.paymentMethod = doc.paymentParts.length > 1
            ? 'تقسيم'
            : (doc.paymentParts[0] ? doc.paymentParts[0].method : 'نقدي');
          doc.cashReceived = Math.max(0, numberOrZero(doc.cashReceived));
        } else {
          delete doc.paymentParts;
          if (!['نقدي', 'بطاقة', 'محفظة'].includes(doc.paymentMethod)) doc.paymentMethod = 'نقدي';
        }
        if (!doc.createdAt) doc.createdAt = timestampFromMillis(timestampMillis(doc.date) || 0);
        // معادلة الإجمالي: الفرعي − الخصم − النقاط + الضريبة +
        // التوصيل = الإجمالي. فاتورة مخالفة تُرفض بدل كتابتها فوق
        // فواتير حية وتلويث الإيرادات.
        const expectedTotal = doc.subtotal - doc.discount - doc.loyaltyDiscount + doc.tax + doc.deliveryFee;
        if (Math.abs(expectedTotal - doc.total) > 0.011) {
          throw new Error(`فاتورة #${doc.invoiceNo} بإجمالي غير مطابق لمعادلتها في النسخة`);
        }
        // ق1: الاستعادة حذفٌ ثم إنشاء (هوية الفاتورة مثبّتة على
        // التحديث) — شكل الإنشاء يُفحص هنا قبل أي حذف: سقف بنود
        // adminSaleShape ومال غير سالب، فلا تُحذف فاتورة ثم يرفضها الخادم.
        if (doc.items.length > 200 || doc.subtotal < 0 || doc.total < 0) {
          throw new Error(`فاتورة #${doc.invoiceNo} خارج شكل الاستعادة في النسخة`);
        }
        // فاتورة بلا أي تاريخ لا تُختم بتاريخ اليوم (كان يضخّم
        // إيرادات اليوم والتقارير) — تبقى بلا تاريخ وتُعدّ في
        // نتيجة الاستعادة. ح-8: تاريخ نصي ISO يُطبَّع رقمًا بدل
        // سقوطه صفرًا وعدّه بلا تاريخ خطأً.
        doc.date = timestampMillis(doc.date) || timestampMillis(doc.createdAt) || 0;
        if (!doc.date) undatedSales++;
      }),
      stockMoves: prepare(data.moves, 'moves', doc => {
        if (!String(doc.productId || '')) throw new Error('حركة مخزون بلا منتج في النسخة');
        if (!['in', 'out'].includes(doc.type)) throw new Error('حركة مخزون بنوع غير صالح في النسخة');
        if (!(numberOrZero(doc.qty) > 0)) throw new Error('حركة مخزون بكمية غير صالحة في النسخة');
        doc.qty = numberOrZero(doc.qty);
        doc.source = ['sale', 'return', 'manual', 'purchase', 'stocktake'].includes(doc.source) ? doc.source : 'manual';
        doc.saleId = String(doc.saleId || '');
        doc.productName = String(doc.productName || 'صنف').slice(0, 200);
        doc.reason = String(doc.reason || 'استعادة نسخة احتياطية').slice(0, 300);
        doc.byUserId = String(doc.byUserId || uid);
        // بسيط: تاريخ مبعوج (رقمي/ISO) يصبح Timestamp لا كما وصل.
        doc.createdAt = timestampFromMillis(
          timestampMillis(doc.createdAt) || timestampMillis(doc.date) || 0);
      }),
      categories: (data.categories || []).map((name, index) => ({
        id: normalizeCategoryId(name, index),
        data: { name: String(name || '').slice(0, 200), deleted: false }
      })).filter(item => item.data.name),
      suppliers: prepare((data.suppliers || []).map(item => typeof item === 'string' ? { name: item } : item), 'suppliers', doc => {
        if (!String(doc.name || '').trim()) throw new Error('مورد بلا اسم في النسخة');
        doc.name = String(doc.name).slice(0, 200);
        doc.deleted = isDeletedFlag(doc.deleted);
      }),
      parkedOrders: prepare(data.parked, 'parked', doc => {
        doc.deleted = isDeletedFlag(doc.deleted);
        doc.items = Array.isArray(doc.items) ? doc.items : [];
        doc.createdById = String(doc.createdById || uid);
        doc.name = String(doc.name || 'طلب معلّق').slice(0, 200);
      }),
      expenses: prepare(data.expenses, 'expenses', doc => {
        doc.deleted = isDeletedFlag(doc.deleted);
        doc.amount = Math.max(0, numberOrZero(doc.amount));
        if (doc.amount > 100000000) throw new Error('مصروف خارج الحد المسموح في النسخة');
        // ح-8: تاريخ نصي ISO يُطبَّع رقمًا.
        doc.date = timestampMillis(doc.date) || timestampMillis(doc.createdAt) || 0;
      }),
      shifts: prepare(data.shifts, 'shifts', (doc, id) => {
        doc.deleted = isDeletedFlag(doc.deleted);
        doc.status = doc.status === 'open' ? 'open' : 'closed';
        doc.openedById = String(doc.openedById || uid);
        // openedAt كـ Timestamp قديم يُقرأ بـ timestampMillis؛
        // وبلا أي تاريخ تبقى 0 بدل ختمها بتاريخ اليوم.
        // ح-8: تاريخ نصي ISO يُطبَّع رقمًا.
        doc.openedAt = timestampMillis(doc.openedAt) || 0;
        if (!doc.openedAt) undatedShifts++;
        if (!Number.isInteger(doc.shiftNo) || doc.shiftNo < 1) {
          const fromId = Number(String(id).replace(/\D/g, ''));
          doc.shiftNo = Number.isInteger(fromId) && fromId >= 1 ? fromId : 1;
        }
        doc.openingCash = roundCents(Math.max(0, numberOrZero(doc.openingCash)));
        // ق1: إنشاء الوردية في الاستعادة يشترط money للافتتاحي.
        if (doc.openingCash > 100000000) throw new Error('وردية بنقد افتتاحي خارج الحد في النسخة');
        // مجاميع الوردية تُطبع رقميًا: قيمة نصية («500») كانت تُقبل
        // ثم يكسر كل تحديث مجاميع لاحق في القواعد فيُرفض البيع.
        doc.totalSales = Math.max(0, numberOrZero(doc.totalSales));
        doc.cashSales = Math.max(0, numberOrZero(doc.cashSales));
        doc.cardSales = Math.max(0, numberOrZero(doc.cardSales));
        doc.walletSales = Math.max(0, numberOrZero(doc.walletSales));
        doc.salesCount = Math.max(0, Math.floor(numberOrZero(doc.salesCount)));
        doc.deliveryFees = Math.max(0, numberOrZero(doc.deliveryFees));
        doc.closingCash = Math.max(0, numberOrZero(doc.closingCash));
        doc.expectedCash = Math.max(0, numberOrZero(doc.expectedCash));
        doc.cashDifference = numberOrZero(doc.cashDifference);
        // سبب الفارق نص قصير فقط: قيمة غير نصية/طويلة في نسخة قديمة
        // كانت ترفض الإغلاق لاحقًا عند كتابة الحقل كما هو.
        if (doc.cashDifferenceNote !== undefined) {
          doc.cashDifferenceNote = String(doc.cashDifferenceNote).slice(0, 200);
        }
      })
    };
    // نسخة فارغة تُرفض قبل أي كتابة: ملف بلا منتجات ولا مبيعات كان
    // يجتاز الفحوص فيمسح المتجر كله ثم «ينجح» لأن المتوقع صفر.
    if (prepared.products.length === 0 && prepared.sales.length === 0) {
      throw new Error('النسخة فارغة: لا منتجات ولا مبيعات فيها — لن تُستعاد');
    }
    // العملاء: نسخة قديمة بلا حقل customers لا تمس العملاء الحاليين
    // أبدًا؛ تُستعاد فقط إن وُجد الحقل في النسخة صراحة.
    if (Array.isArray(data.customers)) {
      // عميل قديم معرّفه مولّد محليًا لا يساوي تليفونه: أعد تعيين
      // المعرّف إلى مفتاح التليفون (مع إسقاط التكرار) بدل رفض
      // النسخة كلها بسببه. بلا مفتاح تليفون أصلًا يبقى المدقق
      // يرفضه صراحة.
      const seenCustomerKeys = new Set();
      data.customers = data.customers.filter(item => {
        const key = customerPhoneKey((item && item.phone) || (item && item.id));
        if (!key || seenCustomerKeys.has(key)) return !key;
        seenCustomerKeys.add(key);
        item.id = key;
        return true;
      });
      prepared.customers = prepare(data.customers, 'customers', (doc, id) => {
        const key = customerPhoneKey(doc.phone || id);
        if (!key || key !== id) throw new Error('عميل برقم تليفون لا يطابق معرّفه في النسخة');
        doc.name = String(doc.name || '').slice(0, 100);
        doc.phone = key;
        doc.address = String(doc.address || '').slice(0, 300);
        if (Object.prototype.hasOwnProperty.call(doc, 'points')) {
          doc.points = Math.min(1000000000, Math.max(0, Math.floor(numberOrZero(doc.points))));
        }
        doc.ordersCount = Math.max(0, Math.floor(numberOrZero(doc.ordersCount)));
        doc.totalSpent = roundCents(Math.max(0, numberOrZero(doc.totalSpent)));
        doc.lastSaleId = String(doc.lastSaleId || '');
        if (!doc.createdAt) doc.createdAt = timestampFromMillis(0);
        if (!doc.updatedAt) doc.updatedAt = doc.createdAt;
        doc.createdBy = String(doc.createdBy || uid);
        doc.updatedBy = String(doc.updatedBy || uid);
      });
    }
    // التكلفة وأوامر الشراء والجرد: نسخة قديمة بلا هذه الحقول لا تمس
    // الحالية، إلا التكلفة فتُستخرج من buyPrice القديمة على الأصناف
    // حتى لا تضيع عند استعادة نسخة قبل فصل التكلفة.
    if (Array.isArray(data.productCosts)) {
      prepared.productCosts = prepare(data.productCosts, 'productCosts', doc => {
        doc.buyPrice = roundCents(Math.max(0, numberOrZero(doc.buyPrice)));
        if (doc.recipeCost !== undefined) {
          doc.recipeCost = roundCents(Math.max(0, numberOrZero(doc.recipeCost)));
        }
      });
    } else if (data.products.some(product => product
        && Object.prototype.hasOwnProperty.call(product, 'buyPrice'))) {
      prepared.productCosts = data.products
        .filter(product => product && product.id
          && Object.prototype.hasOwnProperty.call(product, 'buyPrice'))
        .map(product => ({
          id: deterministicDocId(product.id),
          data: {
            buyPrice: roundCents(Math.max(0, numberOrZero(product.buyPrice))),
            updatedBy: uid
          }
        }));
    }
    if (Array.isArray(data.purchaseOrders)) {
      prepared.purchaseOrders = prepare(data.purchaseOrders, 'purchaseOrders', doc => {
        doc.supplierName = String(doc.supplierName || '').trim().slice(0, 200);
        if (!doc.supplierName) throw new Error('أمر شراء بلا مورد في النسخة');
        doc.items = cleanPurchaseItems(doc.items);
        if (!doc.items.length) throw new Error('أمر شراء بلا أصناف صالحة في النسخة');
        doc.status = purchaseStatusOf(doc.items, doc.status);
        doc.totalCost = roundCents(doc.items.reduce(
          (sum, line) => sum + line.qty * line.unitCost, 0));
        doc.deleted = isDeletedFlag(doc.deleted);
        if (!doc.createdAt) doc.createdAt = timestampFromMillis(timestampMillis(doc.date) || 0);
      });
    }
    if (Array.isArray(data.stockCounts)) {
      prepared.stockCounts = prepare(data.stockCounts, 'stockCounts', doc => {
        doc.status = doc.status === 'confirmed' ? 'confirmed' : 'draft';
        doc.lines = (Array.isArray(doc.lines) ? doc.lines : []).slice(0, 500).map(line => ({
          productId: String((line && line.productId) || ''),
          name: String((line && line.name) || '').slice(0, 200),
          unit: String((line && line.unit) || ''),
          systemQty: roundQty(line && line.systemQty),
          countedQty: Math.max(0, roundQty(line && line.countedQty)),
          diff: roundQty(line && line.diff),
          unitCost: roundCents(Math.max(0, numberOrZero(line && line.unitCost))),
          diffValue: roundCents(numberOrZero(line && line.diffValue))
        })).filter(line => line.productId);
        if (!doc.lines.length) throw new Error('جلسة جرد بلا سطور صالحة في النسخة');
        doc.deleted = isDeletedFlag(doc.deleted);
        if (!doc.createdAt) doc.createdAt = timestampFromMillis(timestampMillis(doc.date) || 0);
      });
    }
    // 11: قيود مردود الورديات المغلقة سجلات محاسبية تُستعاد
    // كغيرها — غياب الحقل في نسخة قديمة لا يمس الحالية، ووجوده
    // يدمج/يستبدل بحسب اكتمال النسخة أسفل. المعرّف حتمي
    // `${saleId}_return` كما تنشئه معاملة الاسترجاع: قيد بمعرّف
    // غريب أو مكرر لنفس الفاتورة يُدمج في الحتمي بدل يتيم مزدوج
    // يضاعف المردود في التقارير.
    if (Array.isArray(data.returnAdjustments)) {
      const seenSaleIds = new Set();
      const deduped = [];
      data.returnAdjustments.forEach(item => {
        const saleId = item && typeof item === 'object'
          ? String(item.saleId || '').trim() : '';
        if (saleId) {
          if (seenSaleIds.has(saleId)) return;
          seenSaleIds.add(saleId);
          deduped.push({ ...item, saleId, id: `${saleId}_return` });
        } else {
          deduped.push(item); // المدقق أسفل يرفضه صراحة
        }
      });
      prepared.returnAdjustments = prepare(deduped, 'returnAdjustments', doc => {
        const saleId = String(doc.saleId || '').trim();
        if (!saleId) throw new Error('قيد مردود بلا فاتورة في النسخة');
        if (!Number.isInteger(parseArabicNumber(doc.invoiceNo)) || parseArabicNumber(doc.invoiceNo) < 0) {
          throw new Error('قيد مردود برقم فاتورة غير صالح في النسخة');
        }
        const canonical = {
          saleId,
          invoiceNo: parseArabicNumber(doc.invoiceNo),
          originalShiftId: doc.originalShiftId === null || doc.originalShiftId === undefined
            ? '' : String(doc.originalShiftId),
          shiftNo: Number.isInteger(Number(doc.shiftNo)) && Number(doc.shiftNo) >= 1
            ? Number(doc.shiftNo) : null,
          total: roundCents(Math.max(0, numberOrZero(doc.total))),
          cash: roundCents(Math.max(0, numberOrZero(doc.cash))),
          card: roundCents(Math.max(0, numberOrZero(doc.card))),
          wallet: roundCents(Math.max(0, numberOrZero(doc.wallet))),
          deliveryFee: roundCents(Math.max(0, numberOrZero(doc.deliveryFee))),
          salesCountDelta: -1,
          cashierId: String(doc.cashierId || ''),
          returnedBy: String(doc.returnedBy || ''),
          status: 'recorded',
          createdAt: timestampFromMillis(
            timestampMillis(doc.createdAt) || timestampMillis(doc.date) || 0)
        };
        if (Math.abs(canonical.cash + canonical.card - canonical.total) > 0.011
            || canonical.wallet > canonical.total + 0.011) {
          throw new Error(`قيد مردود فاتورة #${canonical.invoiceNo} بمبالغ غير متطابقة في النسخة`);
        }
        Object.keys(doc).forEach(key => delete doc[key]);
        Object.assign(doc, canonical);
      });
    }
    // لقطات تكلفة وقت البيع: نسخة قديمة بلا الحقل لا تمس الحالية.
    // معرّف اللقطة هو معرّف فاتورتها (قواعد saleCosts تشترط
    // التطابق) — مخالفة تُرفض بدل كتابة لقطة يتيمة بلا فاتورة.
    if (Array.isArray(data.saleCosts)) {
      prepared.saleCosts = prepare(data.saleCosts, 'saleCosts', (doc, id) => {
        const saleId = String(doc.saleId || '').trim();
        if (!saleId) throw new Error('لقطة تكلفة بلا فاتورة في النسخة');
        if (String(id) !== saleId) throw new Error('لقطة تكلفة معرّفها لا يطابق فاتورتها في النسخة');
        if (!Array.isArray(doc.lines)) throw new Error('لقطة تكلفة بلا سطور في النسخة');
        doc.saleId = saleId;
        doc.invoiceNo = Number.isInteger(parseArabicNumber(doc.invoiceNo))
          ? parseArabicNumber(doc.invoiceNo) : 0;
        doc.soldAtMs = Math.max(0, Number(doc.soldAtMs) || 0);
        doc.totalCost = roundCents(Math.max(0, numberOrZero(doc.totalCost)));
        doc.lines = doc.lines.map(line => ({
          productId: String((line && line.productId) || ''),
          qty: Math.max(0, numberOrZero(line && line.qty)),
          unitCost: roundCents(Math.max(0, numberOrZero(line && line.unitCost))),
          lineCost: roundCents(Math.max(0, numberOrZero(line && line.lineCost)))
        })).filter(line => line.productId);
        if (!doc.lines.length) throw new Error('لقطة تكلفة بلا سطور صالحة في النسخة');
        doc.byUserId = String(doc.byUserId || uid);
      });
    }
    // المرحلة 4 — دفتر الخزينة والآجل: نسخة قديمة بلا الحقل لا
    // تمس الحالية؛ النوع/المبلغ يُفحصان قبل الكتابة (القواعد
    // ترفضهما)، والباقي يُطبَّع. لا حذف لزائد إلا بنسخة تحمل الحقل.
    if (Array.isArray(data.ledgerMoves)) {
      prepared.ledgerMoves = prepare(data.ledgerMoves, 'ledgerMoves', doc => {
        const kinds = ['treasury-in', 'treasury-out', 'supplier-debt',
          'supplier-payment', 'customer-debt', 'customer-payment'];
        if (!kinds.includes(doc.kind)) throw new Error('حركة دفتر بنوع غير معروف في النسخة');
        doc.partyType = doc.kind.startsWith('supplier-') ? 'supplier'
          : doc.kind.startsWith('customer-') ? 'customer' : 'treasury';
        doc.partyName = String(doc.partyName || '').trim().slice(0, 200);
        if ((doc.kind.startsWith('supplier-') || doc.kind.startsWith('customer-')) && !doc.partyName) {
          throw new Error('حركة دفتر بلا طرف في النسخة');
        }
        doc.amount = roundCents(Math.max(0, numberOrZero(doc.amount)));
        if (!(doc.amount > 0)) throw new Error('حركة دفتر بمبلغ غير موجب في النسخة');
        doc.note = String(doc.note || '').slice(0, 300);
        doc.relatedId = String(doc.relatedId || '').slice(0, 200);
        doc.relatedType = String(doc.relatedType || '').slice(0, 100);
        // حرجة1: القواعد تشترط createdBy == الكاتب الحالي وتمنع
        // التعديل/الحذف — الأصلي يُحفظ جانبًا والكاتب هو المستعيد.
        if (doc.createdBy && String(doc.createdBy) !== uid) {
          doc.restoredFromCreatedBy = String(doc.createdBy);
        }
        doc.createdBy = uid;
        // بسيط: createdAt رقمي/نصي من نسخة قديمة يصبح Timestamp
        // كغيره، لا رقمًا يخلط ترتيب الدفتر وقواعده.
        doc.createdAt = timestampFromMillis(
          timestampMillis(doc.createdAt) || timestampMillis(doc.date) || 0);
      });
    }
    // سجل التدقيق في النسخة (المرحلة 3-6): يُفحص شكله فقط ولا
    // يُستعاد — قواعده تمنع الكتابة باسم غير الكاتب، فإعادة
    // كتابته بأسماء آخرين تزوير؛ يبقى في الملف مرجعًا، ويُعلن
    // عدده في نتيجة الاستعادة.
    if (Array.isArray(data.auditLog)) {
      data.auditLog.forEach((entry, index) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error(`سجل التدقيق في النسخة: عنصر غير صالح في الصف ${index + 1}`);
        }
      });
    }
    // أسماء فئات مكررة بعد التطبيع تُدمج بدل رفض النسخة كلها.
    prepared.categories = [...new Map(prepared.categories.map(item => [item.id, item])).values()];

    const targetNames = Object.keys(prepared);
    const existingIds = {};
    // لقطة حركات المخزون الحالية قبل أي حذف (عيب 12): إن فشلت
    // كتابة البديل بعد حذفها تُستعاد من هنا بدل ضياع سجل الحركات.
    let existingStockMoves = [];
    for (const name of targetNames) {
      const snap = await collection(name).get();
      existingIds[name] = new Set(snap.docs.map(doc => doc.id));
      if (name === 'stockMoves') {
        existingStockMoves = snap.docs.map(doc => ({ id: doc.id, data: doc.data() }));
      }
    }
    const counterRef = collection('invoiceCounters').doc('main');
    const counterSnap = await counterRef.get();
    const currentNext = counterSnap.exists
      ? Math.ceil(numberOrZero(counterSnap.data().nextInvoiceNo)) : 1000; // 19
    const maxInvoice = prepared.sales.reduce((max, item) => Math.max(max, item.data.invoiceNo), 999);
    const backupCounter = Math.ceil(numberOrZero(data.settings && data.settings.invoiceCounter));
    const nextInvoiceNo = Math.max(1000, currentNext, backupCounter, maxInvoice + 1);
    // عدّاد الورديات يُرفع فوق أعلى رقم مستعاد حتى لا يتكرر رقم
    // وردية بعد استعادة على متجر عدّاده أقل.
    const shiftCounterRef = collection('invoiceCounters').doc('shift');
    const shiftCounterSnap = await shiftCounterRef.get();
    const currentNextShift = shiftCounterSnap.exists
      ? Math.ceil(numberOrZero(shiftCounterSnap.data().nextShiftNo)) : 1;
    const maxShiftNo = prepared.shifts.reduce(
      (max, item) => Math.max(max, Math.floor(numberOrZero(item.data.shiftNo))), 0);
    const nextShiftNo = Math.max(1, currentNextShift, maxShiftNo + 1);

    // ح-7: الاستعادة دمج بلا حذف إلا لنسخة معلنة كاملة صراحةً
    // (complete: true من buildBackupPayload). نسخة جزئية أو قديمة
    // بلا وسم اكتمال قد تكون نافذة 90 يومًا فقط — حذف الزائد فيها
    // يمسح بيانات أقدم من النافذة بصمت. الكاملة وحدها تستبدل كما قبل.
    const backupComplete = data.complete === true;
    const writeOps = [];
    targetNames.forEach(name => prepared[name].forEach(item => {
      // حركات المخزون تحديثها ممنوع بالقواعد: في الدمج بلا حذف لا
      // تُكتب حركة موجودة أصلًا فوق نفسها (set يرفضها الخادم)، بل
      // تُترك كما هي — نفس المعرّف يعني نفس الحركة.
      if (!backupComplete && name === 'stockMoves' && existingIds.stockMoves.has(item.id)) return;
      // حرجة1: الدفتر إلحاقي (لا تعديل/حذف بالقواعد) — حركة موجودة
      // تُتخطى دائمًا، وكتابتها فوق نفسها ترفض الدفعة وتترك نصفية.
      if (name === 'ledgerMoves' && existingIds.ledgerMoves.has(item.id)) return;
      writeOps.push({ type: 'set', ref: collection(name).doc(item.id), data: item.data });
    }));
    // لا حذف لزائد إلا لمجموعة أعلنت النسخة وجودها/اكتمالها:
    // غياب حقل في نسخة قديمة كان يمسح الموردين/الفئات/المصروفات/
    // الحركات الحالية كلها بصمت. التكلفة المستخرجة من buyPrice
    // دمج لا استبدال، فلا حذف فيها أبدًا.
    const deleteAllowed = name => {
      if (!backupComplete) return false;
      // دفعة C م-21: جانب فارغ في نسخة كاملة (منتجات بلا
      // مبيعات أو العكس) لا يمسح بيانات مجموعته الحالية —
      // الفراغ نقص محتمل لا قصد مسح. تُدمج تلك المجموعة فقط.
      if ((name === 'products' || name === 'sales')
          && prepared[name] && prepared[name].length === 0
          && existingIds[name] && existingIds[name].size > 0) return false;
      if (name === 'shifts') return data.shiftsComplete === true;
      if (name === 'parkedOrders') return data.parkedComplete === true;
      if (name === 'categories') return Array.isArray(data.categories);
      if (name === 'suppliers') return Array.isArray(data.suppliers);
      if (name === 'expenses') return Array.isArray(data.expenses);
      if (name === 'stockMoves') return hasMoves;
      if (name === 'productCosts') return Array.isArray(data.productCosts);
      if (name === 'saleCosts') return Array.isArray(data.saleCosts);
      if (name === 'ledgerMoves') return false; // حرجة1: لا حذف زائد دفتر أبدًا
      // 11: حذف قيود زائدة عن النسخة لنسخة أكملت قيودها فعلًا
      // فقط — جزئية تحمل قيود نافذتها تدمج ولا تحذف الأقدم.
      if (name === 'returnAdjustments') return data.returnAdjustmentsComplete === true;
      return true;
    };
    const deleteOps = [];
    targetNames.forEach(name => {
      if (!deleteAllowed(name)) return;
      const keep = new Set(prepared[name].map(item => item.id));
      existingIds[name].forEach(id => {
        if (!keep.has(id)) deleteOps.push({ type: 'delete', name, ref: collection(name).doc(id) });
      });
    });
    const commitOps = async ops => {
      for (let start = 0; start < ops.length; start += 400) {
        const batch = db().batch();
        ops.slice(start, start + 400).forEach(op => {
          if (op.type === 'delete') batch.delete(op.ref);
          else batch.set(op.ref, op.data, { merge: false });
        });
        await commitBatch(batch);
      }
    };
    // حركات المخزون تحديثها ممنوع بالقواعد (allow update: if false):
    // كتابة set فوق حركة موجودة كانت ترفض دفعتها فتترك استعادة
    // نصفية. تُحذف الحركات الحالية أولًا (حذف المدير مسموح) ثم
    // تُنشأ حركات النسخة، وإعادة التشغيل بعد فشل آمنة.
    // عيب 12: الحذف كان قبل الكتابة بلا رجعة — إن فشلت كتابة
    // البديل ضاع سجل الحركات. الآن تُستعاد لقطة الحركات المحفوظة
    // أعلاه (أفضل جهد) ثم يُعاد رمي خطأ الكتابة الأصلي.
    // ما بقي غير ذري — موثَّق صراحةً: الدفعات 400 عملية لكل دفعة
    // بلا معاملة عابرة لها؛ كتابة جزئية لمجموعة أخرى قبل الفشل
    // (بعض دفعات writeOps نجحت) لا تُسترجع، وقد تبقى حركات من
    // النسخة دخلت فعلًا مع لقطة الحركات القديمة المستعادة. أعد
    // تشغيل الاستعادة بعد إصلاح السبب لتصل للحالة المطلوبة —
    // آمنة (معرّفات حتمية وحذف-ثم-كتابة للحركات).
    const restoreStockMovesSnapshot = async () => {
      if (!existingStockMoves.length) return;
      await commitOps(existingStockMoves.map(move => (
        { type: 'set', ref: collection('stockMoves').doc(move.id), data: move.data })));
    };
    // ق1: هوية الفاتورة ومجاميع الوردية مثبّتة على تحديث المدير
    // في القواعد، فالفاتورة/الوردية الموجودة في النسخة تُحذف ثم
    // تُنشأ بشكل الاستعادة (كحركات المخزون) بدل set فوقها يرفضه
    // الخادم إن اختلفت الحالة بعد النسخة (مرتجعة/مجاميع أحدث).
    // فشل الكتابة بعد الحذف يُصلحه إعادة تشغيل الاستعادة نفسها
    // (الملف ونسخة الأمان قبلها باقيان) — الشكل فُحص أعلاه قبل الحذف.
    const replaceDeletes = ['sales', 'shifts'].flatMap(name =>
      (prepared[name] || [])
        .filter(item => existingIds[name] && existingIds[name].has(item.id))
        .map(item => ({ type: 'delete', ref: collection(name).doc(item.id) })));
    if (hasMoves) {
      // ح-7: في الدمج بلا حذف لا تُحذف الحركات الحالية أصلًا؛
      // الكاملة وحدها تحذف ثم تكتب كما قبل.
      const moveDeletes = backupComplete
        ? [...existingIds.stockMoves].map(id => (
          { type: 'delete', ref: collection('stockMoves').doc(id) }))
        : [];
      await commitOps([...moveDeletes, ...replaceDeletes]);
      try {
        await commitOps(writeOps);
      } catch (restoreError) {
        await restoreStockMovesSnapshot().catch(() => {});
        throw restoreError;
      }
    } else {
      await commitOps(replaceDeletes);
      await commitOps(writeOps);
    }
    await commitOps(deleteOps.filter(op => op.name !== 'stockMoves'));
    const settings = stripLoyaltySettings(data.settings || {});
    delete settings.invoiceCounter;
    settings.taxRate = Math.min(100, Math.max(0, numberOrZero(settings.taxRate)));
    // خطوة 6: رسوم/مناطق قديمة فوق سقف القواعد تُقصّ لحد العميل
    // نفسه (deliverySettings) بدل فشل دفعة الإعدادات بعد الكتابة.
    if (settings.deliveryFee !== undefined) {
      settings.deliveryFee = Math.min(100000, Math.max(0, numberOrZero(settings.deliveryFee)));
    }
    if (Array.isArray(settings.deliveryZones)) {
      settings.deliveryZones = settings.deliveryZones.slice(0, 30).map(zone => ({
        name: String(zone && zone.name || '').slice(0, 60),
        fee: Math.min(100000, Math.max(0, numberOrZero(zone && zone.fee)))
      }));
    }
    const settingsBatch = db().batch();
    const settingsPatch = reviveBackupValue(settings);
    if (global.firebase && global.firebase.firestore
        && global.firebase.firestore.FieldValue) {
      LOYALTY_SETTING_KEYS.forEach(key => {
        settingsPatch[key] = global.firebase.firestore.FieldValue.delete();
      });
      settingsPatch.invoiceCounter = global.firebase.firestore.FieldValue.delete();
    }
    settingsBatch.set(collection('settings').doc('main'), settingsPatch, { merge: true });
    settingsBatch.set(counterRef, { nextInvoiceNo, updatedAt: serverTimestamp() }, { merge: true });
    settingsBatch.set(shiftCounterRef, { nextShiftNo, updatedAt: serverTimestamp() }, { merge: true });
    await commitBatch(settingsBatch);

    // التحقق بعد الاستعادة بعدّ التجميع بدل قراءة المستندات كلها مرة
    // أخرى: نسخة كبيرة كانت تكلّف قراءة تاريخ المتجر كاملًا ثانيةً
    // (فوق قراءة existingIds قبل الكتابة)، والعدّ قراءة لكل 1000
    // مدخل. إن تعذّر العدّ (SDK قديم) نرجع للقراءة الكاملة.
    const counts = {};
    let keptOlderCount = 0;
    for (const name of targetNames) {
      const ref = collection(name);
      let size;
      if (typeof ref.count === 'function') {
        size = Number((await ref.count().get()).data().count || 0);
      } else {
        size = (await ref.get()).size;
      }
      counts[name] = size;
      // نسخة جزئية تحتفظ عمدًا بالورديات/المعلقة القديمة غير الموجودة
      // فيها، فالمتوقع يشمل المحتفظ به لا سطور النسخة فقط — وإلا
      // نجحت الكتابة ثم أعلن التحقق فشلًا كاذبًا بعدها.
      const retained = !deleteAllowed(name)
        ? [...existingIds[name]].filter(id => !prepared[name].some(item => item.id === id)).length
        : 0;
      keptOlderCount += retained;
      const expected = prepared[name].length + retained;
      if (size !== expected) {
        throw new Error(`فشل التحقق بعد الاستعادة في ${name}: المتوقع ${expected} والموجود ${size}`);
      }
    }
    ['products', 'sales', 'moves', 'categories', 'suppliers', 'parked', 'expenses', 'shifts',
      'productCosts', 'purchaseOrders', 'stockCounts', 'returnAdjustments', 'saleCosts', 'ledgerMoves']
      .forEach(name => {
        const source = name === 'moves' ? prepared.stockMoves
          : name === 'parked' ? prepared.parkedOrders
          : prepared[name];
        if (source) seedSnapshot(name, source.map(item => ({ id: item.id, ...item.data })));
      });
    return {
      counts, nextInvoiceNo, usersRestored: false,
      undated: { sales: undatedSales, shifts: undatedShifts },
      mergeOnly: !backupComplete, keptOlderCount,
      auditLogInFile: Array.isArray(data.auditLog) ? data.auditLog.length : 0,
      auditLogTruncated: data.auditLogTruncated === true,
      auditLogRestored: false
    };
  }


  async function createSaleRequest(payload, providedRequestId) {
    const requestId = providedRequestId || createId();
    const ref = collection('saleRequests').doc(requestId);
    if (providedRequestId) {
      // إعادة محاولة مزامنة أوفلاين: الطلب قد يكون أُنشئ (أو اكتمل) في
      // محاولة سابقة انقطعت قبل حذف العملية من الطابور. إعادة set على
      // المستند الموجود ترفضها القواعد (التحديث المسموح pending ←
      // completed فقط) فتضيع فاتورة مدفوعة — نفحص الوجود أولًا ونعيد
      // استخدام الطلب كما هو، وprocessSaleRequest يكمله أو يرجع فاتورته.
      const existing = await ref.get();
      if (existing.exists) {
        if (existing.data().cashierId !== currentUid()) {
          throw new Error('طلب البيع لا يخص المستخدم الحالي');
        }
        return requestId;
      }
    }
    // بيانات العميل الخام من الواجهة (اسم/عنوان أطول من حد القواعد
    // أو هاتف بمسافات/بادئة) كانت ترفض إنشاء طلب البيع نفسه بـ
    // permission-denied عامة قبل أن تبدأ المعاملة — تُنظَّف هنا
    // بنفس حدود cleanCustomerProfile التي تكتب بها المعاملة.
    const cleanPayload = payload && payload.customer
      ? { ...payload, customer: cleanCustomerProfile(payload.customer) }
      : payload;
    await ref.set({
      ...cleanPayload,
      status: 'pending',
      createdAt: global.firebase.firestore.FieldValue.serverTimestamp()
    });
    return requestId;
  }

  /* ================= الحساب والأرقام القديمة ================= */
  function currentUid() {
    const auth = global.firebase && global.firebase.auth ? global.firebase.auth() : null;
    return auth && auth.currentUser ? auth.currentUser.uid : '';
  }

  function serverTimestamp() {
    return global.firebase.firestore.FieldValue.serverTimestamp();
  }

  // دفعة C م-1/م-5: رقم عربي/نصي قديم يُقرأ بقيمته في كل مسار
  // مالي/كمية — مرآة MatgarUtils.parseArabicNumber (المستودع
  // مكتفٍ ذاتيًا). غير المقروء null لا صفر مخترع. لا يمسّ
  // oldNumValue أسفل: تلك مرآة قواعد Firestore حرفيًا لفروق
  // مجاميع الوردية، والقواعد لا تقرأ العربية.
  function parseArabicNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string') return null;
    let cleaned = value.trim()
      .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/٫/g, '.').replace(/٬/g, '');
    if (!cleaned) return null;
    if (/^-?\d+,\d{1,2}$/.test(cleaned)) cleaned = cleaned.replace(',', '.');
    else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned)) cleaned = cleaned.replace(/,/g, '');
    else if (cleaned.includes(',')) return null;
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  function numberOrZero(value) {
    const number = parseArabicNumber(value);
    return number === null ? 0 : number;
  }

  // ح-4: قراءة القواعد oldNum حرفيًا — رقم كما هو، ونص رقمي
  // بقيمته بعد قصّ المسافات وتحويل الأرقام العربية/المشرقية
  // والفاصلة العربية (« 800 » و«٨٠٠» = 800 عند الطرفين)، وما
  // عداه صفر ('1e3'/'+800'/'800 ج.م' صفر أيضًا). أساس مجاميع
  // الوردية وإجمالي الفاتورة المسترجعة يجب أن يطابق deltaEq
  // تمامًا، وإلا رُفض بيع/استرجاع/إغلاق شرعي على سجل قديم.
  function oldNumValue(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value !== 'string') return 0;
    const text = value.trim()
      .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
      .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
      .replace(/٫/g, '.')
      // دفعة 3 (32): فواصل آلاف «1,000»/«١٬٠٠٠» تُحذف كالقواعد —
      // بلا ذلك يُقرأ الإجمالي النصي صفرًا فيُمحى عند أول بيع.
      .replace(/,/g, '').replace(/٬/g, '');
    return /^-?[0-9]+(\.[0-9]+)?$/.test(text) ? Number(text) : 0;
  }
  // 8: رقم فاتورة قديم كما تكتبه القواعد (oldNum): صحيح كما هو،
  // ونص رقمي خالص بقيمته، وغائب/غير رقمي صفر — لا undefined أبدًا:
  // قيمة undefined في كتابة Firestore ترمي قبل القواعد فتقتل
  // الاسترجاع كله، وقيد ح-3 يقارن بالرقم المطبَّع نفسه.
  function legacyInvoiceNo(value) {
    if (Number.isInteger(value) && value >= 0) return value;
    if (typeof value === 'string' && /^-?[0-9]+$/.test(value.trim())) {
      return Math.max(0, parseInt(value.trim(), 10));
    }
    return 0;
  }
  // نقد/محفظة فاتورة كما تحسبهما القواعد (saleCashAmount/
  // saleWalletAmount): أجزاء دفع 1-3 وأولها خريطة بمفتاحي
  // method/amount تُجمع بمبالغ oldNum، وإلا الطريقة القديمة
  // من إجمالي oldNum. storedPaymentAmounts المتحقق يبقى
  // للاستعادة، وهذا لفرق الوردية عند الاسترجاع فقط.
  function rulesPaymentAmounts(sale) {
    const data = sale || {};
    const parts = Array.isArray(data.paymentParts) ? data.paymentParts : null;
    const first = parts && parts[0];
    if (parts && parts.length >= 1 && parts.length <= 3
      && first && typeof first === 'object'
      && 'method' in first && 'amount' in first) {
      const sumBy = method => parts.reduce((acc, part) => acc
        + (part && typeof part === 'object' && part.method === method
          ? oldNumValue(part.amount) : 0), 0);
      return { cash: sumBy('نقدي'), wallet: sumBy('محفظة') };
    }
    return {
      cash: data.paymentMethod === 'نقدي' ? oldNumValue(data.total) : 0,
      wallet: data.paymentMethod === 'محفظة' ? oldNumValue(data.total) : 0
    };
  }

  // حساب موظف نشط بمعنى القواعد وعميل الدخول (isActiveUser) معًا:
  // الإيقاف/الحذف صريحان فقط؛ سجل قديم بلا active/deleted نشط، فلا
  // يُقفل صاحبه خارج البيع/الوردية/الاسترجاع بفحص `active !== true`
  // الأضيق — نفس فئة خطأ isStaff، لكن في العميل.
  // القيم النصية/الرقمية القديمة تُقرأ صراحةً: active:'false'
  // موقوف، وdeleted:'true' محذوف (المقارنة القديمة !== false /
  // !== true كانت تمررهما كنشطين).
  // الدور أيضًا إلزامي هنا كما في isStaff بالقواعد: مستخدم بلا
  // role كان يجتاز العميل ثم يُرفض بـ permission-denied عام،
  // فالفحص هنا يرفضه مبكرًا برسالة تحدد السبب (انظر
  // accountInactiveReason وloginRecordDecision).
  // ح-3: نفس تطبيع MatgarUtils.normalizeRole وجدول flagOn في
  // القواعد: الدور يُقصّ ويُحوَّل، وactive موجود بغير «نعم»
  // ('1'/'TRUE'/1/true) إيقاف — لا يقرأ الطرفان عكس بعض.
  function normalizeRole(role) {
    const value = String(role == null ? '' : role).trim().toLowerCase();
    if (value === 'admin' || value === 'administrator'
      || value === 'manager' || value === 'مدير') return 'admin';
    if (value === 'cashier' || value === 'كاشير') return 'cashier';
    return '';
  }
  function hasStaffRole(data) {
    return normalizeRole(data && data.role) !== '';
  }
  function accountActive(data) {
    const user = data || {};
    return (user.active === undefined || isTrueFlag(user.active))
      && !isDeletedFlag(user.deleted) && hasStaffRole(user);
  }
  // سبب الرفض لرسالة واضحة بدل «الحساب غير مفعّل» العامة:
  // 'deleted' | 'inactive' | 'role-missing' | ''.
  function accountInactiveReason(data) {
    const user = data || {};
    if (isDeletedFlag(user.deleted)) return 'deleted';
    if (user.active !== undefined && !isTrueFlag(user.active)) return 'inactive';
    if (!hasStaffRole(user)) return 'role-missing';
    return '';
  }
  function accountInactiveError(data) {
    return accountInactiveReason(data) === 'role-missing'
      ? new Error('حساب المستخدم بلا دور صالح — راجعه المدير (الدور مطلوب قبل البيع/الوردية)')
      : new Error('الحساب غير مفعّل');
  }

  // ت-6: تقريب عشري آمن لنصف القرش (إزاحة نصية لا ضرب عائم).
  /* ================= المدفوعات وتسعير السطور ================= */
  function roundCents(value) {
    const num = numberOrZero(value);
    const sign = num < 0 ? -1 : 1;
    const abs = Math.abs(num);
    const shifted = Number(abs + 'e2');
    return sign * Math.round(Number.isFinite(shifted) ? shifted : abs * 100) / 100;
  }

  const MONEY_EPSILON = 0.01;
  const PAYMENT_METHODS = ['نقدي', 'بطاقة', 'محفظة'];

  function centsOf(value) {
    return Math.round(roundCents(value) * 100);
  }

  // تحقق كامل من دفع طلب البيع داخل المعاملة (القواعد تتحقق من البنية
  // والمجموع أيضًا، لكن المعاملة هي الحسم): أجزاء paymentParts إن
  // وُجدت يجب أن تكون طرقًا معروفة غير مكررة بمبالغ موجبة مجموعها
  // الإجمالي بالقرش — لا ناقص ولا زائد — وpaymentMethod مطابقة لها
  // («تقسيم» لأكثر من جزء). طلب قديم بلا أجزاء (طابور أوفلاين سابق)
  // يُقرأ كجزء واحد بطريقته. الباقي من النقدي فقط: cashReceived هو
  // المسلَّم فعليًا ويجب ألا يقل عن جزء النقدي؛ received المحفوظة
  // = الإجمالي + الباقي كما تاريخيًا. رصيد المحفظة فحصه الأصلي في
  // الواجهة (رقم يدخله الكاشير، لا محفظة حقيقية مربوطة)؛ هنا يُفرض
  // إن وصل الحقل في الطلب، وغيابه في طلب قديم لا يقتل فاتورة مدفوعة.
  function resolveSalePayment(saleRequest, total) {
    let parts;
    if (Array.isArray(saleRequest.paymentParts)) {
      const raw = saleRequest.paymentParts;
      if (raw.length < 1 || raw.length > 3) throw new Error('أجزاء الدفع غير صالحة');
      const seen = new Set();
      parts = raw.map(part => {
        const method = part && String(part.method || '');
        const amount = parseArabicNumber(part && part.amount);
        if (!PAYMENT_METHODS.includes(method) || seen.has(method)
            || amount === null || amount < 0
            || (raw.length > 1 && amount <= 0)) {
          throw new Error('أجزاء الدفع غير صالحة');
        }
        seen.add(method);
        return { method, amount: roundCents(amount) };
      });
      parts = PAYMENT_METHODS
        .filter(method => seen.has(method))
        .map(method => parts.find(part => part.method === method));
      const partsTotal = parts.reduce((sum, part) => sum + part.amount, 0);
      if (centsOf(partsTotal) !== centsOf(total)) {
        throw new Error('مجموع أجزاء الدفع لا يساوي إجمالي الفاتورة');
      }
    } else if (PAYMENT_METHODS.includes(saleRequest.paymentMethod)) {
      parts = [{ method: saleRequest.paymentMethod, amount: roundCents(total) }];
    } else {
      throw new Error('طريقة الدفع غير صالحة');
    }
    const paymentMethod = parts.length > 1 ? 'تقسيم' : parts[0].method;
    if (saleRequest.paymentMethod && saleRequest.paymentMethod !== paymentMethod) {
      throw new Error('طريقة الدفع لا تطابق أجزاء الدفع');
    }
    const amountOf = method => {
      const part = parts.find(item => item.method === method);
      return part ? part.amount : 0;
    };
    const cashAmount = amountOf('نقدي');
    const walletAmount = amountOf('محفظة');
    const nonCashAmount = roundCents(total - cashAmount);
    let cashReceived;
    if (saleRequest.cashReceived !== undefined && saleRequest.cashReceived !== null) {
      cashReceived = roundCents(saleRequest.cashReceived);
      if (!(cashReceived >= 0)) throw new Error('المبلغ المستلم غير صالح');
    } else {
      // طلب قديم: المستلم التاريخي = غير النقدي + النقدي المسلَّم.
      const legacyReceived = roundCents(saleRequest.received);
      cashReceived = cashAmount > 0
        ? roundCents(Math.max(0, legacyReceived - nonCashAmount))
        : 0;
      if (cashAmount === 0 && saleRequest.received !== undefined
          && Math.abs(legacyReceived - total) > MONEY_EPSILON) {
        throw new Error('مبلغ البطاقة/المحفظة يجب أن يساوي الإجمالي');
      }
    }
    if (cashAmount > 0 && centsOf(cashReceived) < centsOf(cashAmount)) {
      throw new Error('المبلغ المستلم أقل من جزء النقدي');
    }
    if (cashAmount === 0 && total > 0 && cashReceived > 0) {
      throw new Error('لا باقي نقدي بلا جزء نقدي في الفاتورة');
    }
    if (walletAmount > 0 && saleRequest.walletBalance !== undefined
        && saleRequest.walletBalance !== null
        && centsOf(saleRequest.walletBalance) < centsOf(walletAmount)) {
      throw new Error('رصيد المحفظة أقل من جزء المحفظة');
    }
    // دفعة 3 (15): تأكيد رصيد المحفظة مفروض خادميًا — جزء محفظة
    // بلا walletBalanceVerified يُرفض (كان التحقق عميلًا فقط).
    // لقطة أوفلاين قديمة بلا الحقل أصلًا تُزامَن (بيع تم وقُبض).
    // دفعة 3 (15): مصدر «manual-verified» تأكيد أيضًا — حمولات
    // قديمة تحمل المصدر بلا الحقل البولياني.
    if (walletAmount > 0 && saleRequest.walletBalanceVerified !== true
        && saleRequest.walletBalanceSource !== 'manual-verified'
        && !(saleRequest.offlineSnapshot && saleRequest.walletBalanceVerified === undefined)) {
      throw new Error('unverified-wallet-balance');
    }
    const change = roundCents(cashReceived - cashAmount);
    return {
      parts,
      paymentMethod,
      cashAmount,
      cardAmount: amountOf('بطاقة'),
      walletAmount,
      nonCashAmount,
      cashReceived,
      received: roundCents(total + change),
      change
    };
  }

  // أجزاء فاتورة محفوظة (للاسترجاع): نفس قراءة التوافق الرجعي —
  // أجزاء صالحة بمجموع الإجمالي، وإلا جزء واحد بالطريقة القديمة.
  function storedPaymentAmounts(sale) {
    const total = numberOrZero(sale && sale.total);
    const raw = sale && Array.isArray(sale.paymentParts) ? sale.paymentParts : null;
    if (raw && raw.length >= 1 && raw.length <= 3) {
      const seen = new Set();
      const amounts = { 'نقدي': 0, 'بطاقة': 0, 'محفظة': 0 };
      let valid = true;
      for (const part of raw) {
        const method = part && String(part.method || '');
        const amount = parseArabicNumber(part && part.amount);
        if (!PAYMENT_METHODS.includes(method) || seen.has(method)
            || amount === null || amount < 0
            || (raw.length > 1 && amount <= 0)) {
          valid = false;
          break;
        }
        seen.add(method);
        amounts[method] = roundCents(amount);
      }
      const sum = amounts['نقدي'] + amounts['بطاقة'] + amounts['محفظة'];
      if (valid && centsOf(sum) === centsOf(total)) return amounts;
    }
    const legacy = PAYMENT_METHODS.includes(sale && sale.paymentMethod)
      ? sale.paymentMethod
      : 'نقدي';
    return {
      'نقدي': legacy === 'نقدي' ? roundCents(total) : 0,
      'بطاقة': legacy === 'بطاقة' ? roundCents(total) : 0,
      'محفظة': legacy === 'محفظة' ? roundCents(total) : 0
    };
  }

  // تسعير متساهل للقطة أوفلاين فقط: تسميات الحجم/الإضافات كما وصلت
  // في الطلب (أسعارها لحظة البيع محفوظة في وحدة السعر المجمدة)،
  // فلا يرفض تغيير المنيو بعد البيع (حذف حجم/إضافة) فاتورة مدفوعة
  // عند المزامنة. لا يُستخدم أونلاين أبدًا — هناك السعر من مستند
  // المنتج الحالي فقط، وأي حجم/إضافة غير موجود يرفض الطلب.
  function priceSaleLineLenient(requested) {
    const modifiers = (Array.isArray(requested.modifiers) ? requested.modifiers : [])
      .map(mod => ({ name: String(mod && mod.name || '').trim(), price: numberOrZero(mod && mod.price) }))
      .filter(mod => mod.name);
    return {
      unitPrice: 0,
      size: String(requested.size || '').trim(),
      factor: 1,
      modifiers
    };
  }

  // سعر سطر البيع من مستند المنتج نفسه (مصدر موثوق): سعر البيع الأساسي،
  // أو سعر الحجم المختار إن وجد، زائد أسعار الإضافات المختارة — كلها
  // تُطابَق بالاسم مع بيانات المنتج الحالية، فأي حجم/إضافة غير موجود
  // يرفض الطلب بدل حساب سعر خاطئ أو قبول سعر من العميل.
  function priceSaleLine(product, requested) {
    const sizes = Array.isArray(product.sizes) ? product.sizes : [];
    const modifiers = Array.isArray(product.modifiers) ? product.modifiers : [];
    // سعر ناقص لا يُحوَّل إلى صفر صامتًا فيُباع الصنف مجانًا:
    // ارفض السطر برسالة صريحة تحدد الصنف، حتى يصحح المدير سعره.
    if (parseArabicNumber(product.sellPrice) === null) {
      throw new Error('سعر البيع ناقص لهذا الصنف: ' + String(product.name || product.id || ''));
    }
    // ح-6: صنف بلا سعر، أو سعر وحدته النهائي صفر (أساسي
    // صفر، أو حجم بسعر صفر بلا إضافات مدفوعة) — لا يُباع مجانًا
    // أبدًا، لا أونلاين ولا عند الاسترجاع/التأكيد قبله.
    // د-4: علم needsPrice القديم وحده لا يرفض — قد يبقى true بعد
    // تحديد السعر. الفحصان أعلاه وأدناه (سعر غائب/صفر فعليًا)
    // هما الحكم، فيمرّ بيع مدفوع كان العلم القديم يقتله.
    let base = numberOrZero(product.sellPrice);
    const sizeName = String(requested.size || '').trim();
    let size = '';
    let factor = 1;
    if (sizeName) {
      const match = sizes.find(s => String(s.name || '').trim() === sizeName);
      if (!match) throw new Error('الحجم المطلوب غير متاح لهذا الصنف: ' + String(product.name || ''));
      if (parseArabicNumber(match.price) === null) {
        throw new Error('سعر الحجم ناقص لهذا الصنف: ' + String(product.name || ''));
      }
      base = numberOrZero(match.price);
      size = String(match.name);
      // معامل وصفة الحجم (كبير يستهلك مكونات أكثر) إن عرّفه المدير.
      factor = numberOrZero(match.factor) > 0 ? Math.min(100, numberOrZero(match.factor)) : 1;
    }
    const requestedModifiers = Array.isArray(requested.modifiers) ? requested.modifiers : [];
    const validatedModifiers = [];
    const seenModifiers = new Set();
    let extra = 0;
    for (const mod of requestedModifiers) {
      const match = modifiers.find(m => String(m.name || '').trim() === String(mod.name || '').trim());
      if (!match) throw new Error('إضافة غير متاحة لهذا الصنف: ' + String(mod.name || ''));
      const key = String(match.name || '').trim().toLowerCase();
      if (seenModifiers.has(key)) throw new Error('إضافة مكررة في نفس السطر: ' + String(match.name || ''));
      seenModifiers.add(key);
      if (parseArabicNumber(match.price) === null) {
        throw new Error('سعر الإضافة ناقص لهذا الصنف: ' + String(match.name || ''));
      }
      extra += numberOrZero(match.price);
      validatedModifiers.push({ name: String(match.name), price: numberOrZero(match.price) });
    }
    // ح-6 (تكملة): سعر الوحدة النهائي صفر يُرفض هنا أيضًا —
    // حجم بسعر صفر بلا إضافات مدفوعة كان يمرّ لأن الفحص القديم
    // يرفض السعر الغائب/غير الرقمي فقط، و0 رقم فيمرّ.
    const unitPrice = roundCents(base + extra);
    if (!(unitPrice > 0)) {
      throw new Error('سعر البيع صفر لهذا الصنف: ' + String(product.name || product.id || '') + ' — حدد سعره من إدارة المنتجات أولًا');
    }
    return { unitPrice, size, factor, modifiers: validatedModifiers };
  }

  // معالجة طلب البيع في معاملة ذرية من المتصفح — نفس منطق دالة السيرفر
  // processSaleRequest (الخطة المجانية بدون دوال سحابية): يقرأ الطلب
  // والعدّاد والمنتجات، يتحقق من المخزون والأسعار والإجمالي وطريقة الدفع،
  // ثم ينشئ الفاتورة وينقص المخزون ويسجّل الحركات ويكمل الطلب — كل ذلك
  // في معاملة واحدة (لو كاشيرين باعوا في نفس اللحظة، Firebase يعيد
  // المحاولة تلقائيًا). لو الطلب مكتمل أصلًا، يرجع الفاتورة الموجودة.
  async function processSaleRequest(requestId) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const requestRef = collection('saleRequests').doc(String(requestId));
    // المرحلة 4: شفاء عدّادي عميل قديم قبل المعاملة (انظر
    // healCustomerCountersIfNeeded) — قراءة واحدة للطلب.
    try {
      const preSnap = await requestRef.get();
      if (preSnap.exists) {
        const preCustomer = cleanCustomerProfile(preSnap.data().customer);
        if (preCustomer && preCustomer.phone) await healCustomerCountersIfNeeded(preCustomer.phone);
      }
    } catch (_e) { /* الشفاء أفضل جهد — البيع يكمل كما قبل */ }
    try {
      return await db().runTransaction(async (tx) => {
        const requestSnap = await tx.get(requestRef);
        if (!requestSnap.exists) throw new Error('طلب البيع غير موجود');
        const saleRequest = requestSnap.data();
        if (saleRequest.cashierId !== uid) throw new Error('طلب البيع لا يخص المستخدم الحالي');
        if (saleRequest.status === 'completed') {
          return {
            status: 'completed', saleId: saleRequest.saleId, invoiceNo: saleRequest.invoiceNo,
            customerId: saleRequest.customerId || null,
            deliveryFee: numberOrZero(saleRequest.deliveryFee),
            ...(numberOrZero(saleRequest.loyaltyDiscount) > 0
              ? { loyaltyDiscount: roundCents(saleRequest.loyaltyDiscount) } : {}),
            ...(numberOrZero(saleRequest.loyaltyPointsRedeemed) > 0
              ? { loyaltyPointsRedeemed: Math.floor(numberOrZero(saleRequest.loyaltyPointsRedeemed)) } : {}),
            ...(numberOrZero(saleRequest.loyaltyPointsEarned) > 0
              ? { loyaltyPointsEarned: Math.floor(numberOrZero(saleRequest.loyaltyPointsEarned)) } : {}),
            ...(saleRequest.loyaltyBalanceAfter !== undefined
                && saleRequest.loyaltyBalanceAfter !== null
              ? { loyaltyBalanceAfter: saleRequest.loyaltyBalanceAfter } : {})
          };
        }
        if (saleRequest.status !== 'pending') throw new Error('حالة طلب البيع غير صالحة');
        if (!Array.isArray(saleRequest.items) || saleRequest.items.length === 0) {
          throw new Error('لا توجد أصناف في الطلب');
        }

        const counterRef = collection('invoiceCounters').doc('main');
        const counterSnap = await tx.get(counterRef);
        const userRef = collection('users').doc(uid);
        const userSnap = await tx.get(userRef);
        if (!userSnap.exists || !accountActive(userSnap.data())) throw accountInactiveError(userSnap.exists ? userSnap.data() : null);
        const actor = userSnap.data();
        const settingsSnap = await tx.get(collection('settings').doc('main'));
        const settings = settingsSnap.exists ? settingsSnap.data() : {};
        let shiftSnap = null;
        let shiftRef = null;
        if (saleRequest.shiftId) {
          shiftRef = collection('shifts').doc(String(saleRequest.shiftId));
          shiftSnap = await tx.get(shiftRef);
          if (!shiftSnap.exists || shiftSnap.data().status !== 'open') {
            throw new Error('الوردية المحددة ليست مفتوحة');
          }
          // وردية قديمة بلا openedById: الواجهة تعتبرها وردية
          // المشغّل الحالي، فتُشفى باسمه في تحديث المجاميع أسفل
          // بدل رفض بيع الكاشير كله. وردية باسم غيره تبقى مرفوضة.
          const shiftOwner = shiftOwnerId(shiftSnap.data());
          if (shiftOwner && shiftOwner !== uid && normalizeRole(actor.role) !== 'admin') {
            throw new Error('لا يمكن البيع على وردية مستخدم آخر');
          }
        } else if (actor.activeShiftId) {
          // طلب بلا shiftId (طابور أوفلاين قديم/واجهة لم تلتقط
          // الوردية) وبائع له وردية مفتوحة فعلًا: تُنسب الفاتورة
          // لورديته هو فتدخل مجاميعها، بدل shiftId=null ومجاميع
          // صفر كما حدث حيًا. لا نسبة لوردية غيره أبدًا؛ وإن لم
          // تكن مفتوحة/له، يبقى سلوك المدير/الكاشير كما هو أسفل.
          const ownRef = collection('shifts').doc(String(actor.activeShiftId));
          const ownSnap = await tx.get(ownRef);
          if (ownSnap.exists && ownSnap.data().status === 'open'
              && (shiftOwnerId(ownSnap.data()) === uid
                || isOrphanShift(ownSnap.data()))) {
            shiftRef = ownRef;
            shiftSnap = ownSnap;
          } else if (normalizeRole(actor.role) !== 'admin') {
            throw new Error('افتح وردية أولًا قبل البيع');
          }
        } else if (normalizeRole(actor.role) !== 'admin') {
          throw new Error('افتح وردية أولًا قبل البيع');
        }
        const effectiveShiftId = shiftRef ? shiftRef.id : null;
        // العميل والتوصيل: بيانات العميل تصل مع الطلب، ومستنده يُقرأ
        // هنا داخل المعاملة ويُكتب تحديث طلباته مع الفاتورة نفسها.
        const rawOrderEarly = saleRequest.restaurantOrder && typeof saleRequest.restaurantOrder === 'object'
          ? saleRequest.restaurantOrder : {};
        const isDelivery = rawOrderEarly.orderType === 'delivery';
        const customerProfile = cleanCustomerProfile(saleRequest.customer);
        // طلب الصالة: الاسم ورقم الهاتف اختياريان تمامًا بأمر صاحب
        // المنصة — هاتف مكتوب ناقص/غير صالح لا يمنع حفظ الفاتورة،
        // يُعامل كعميل غير معروف (بلا مستند عميل).
        // التوصيل وحده يشترط هاتفًا صالحًا مع الاسم والعنوان أسفل،
        // والاستلام يشترط اسم المستلم فقط.
        if (isDelivery && (!customerProfile.name || !customerProfile.phone || !customerProfile.address)) {
          throw new Error('طلب التوصيل يحتاج اسم العميل وتليفونه وعنوانه');
        }
        // الاستلام بلا اسم مستلم كان يُقبل هنا وفي القواعد رغم رفض
        // الواجهة — أي حمولة مباشرة/أوفلاين كانت تتجاوز الحارس.
        if (rawOrderEarly.orderType === 'pickup' && !customerProfile.name) {
          throw new Error('طلب الاستلام يحتاج اسم المستلم');
        }
        // استبدال في طلب قائم يعني فاتورة اتُّفق عليها ودُفعت قبل
        // إلغاء النقاط: تُكمل بنفس الخصم أسفل، بلا كسب وبلا تغيير
        // رصيد. طلب جديد من الواجهة لا يحمل الحقل أصلًا.
        const legacyRedeemPoints = Math.max(0,
          Math.floor(numberOrZero(saleRequest.loyaltyRedeemPoints)));
        if (legacyRedeemPoints > 0 && !customerProfile.phone) {
          throw new Error('طلب تاريخي بخصم نقاط يحتاج عميلًا معروفًا بالتليفون');
        }
        let customerRef = null;
        let customerSnap = null;
        if (customerProfile.phone) {
          customerRef = collection('customers').doc(customerProfile.phone);
          customerSnap = await tx.get(customerRef);
        }
        // حرجة5: معلّقة البيع تُقرأ داخل المعاملة — محجوزة لغيري
        // طازجة ترفض البيع، وحذفها مع الفاتورة ذريًا لا بعدها.
        let parkedRef = null;
        if (saleRequest.parkedId) {
          parkedRef = collection('parkedOrders').doc(String(saleRequest.parkedId));
          const parkedSnap = await tx.get(parkedRef);
          if (parkedSnap.exists) {
            const claim = parkedClaimState(parkedSnap.data(), uid, Date.now());
            if (claim.state === 'theirs' && normalizeRole(actor.role) !== 'admin') {
              throw Object.assign(new Error(
                'الفاتورة المعلّقة مفتوحة الآن على جهاز ' + claim.byName + ' — لا تُباع مرتين'),
                { code: 'parked-claimed' });
            }
            if (claim.state === 'gone') parkedRef = null;
          } else parkedRef = null;
        }
        const offlineSnapshot = saleRequest.offlineSnapshot && typeof saleRequest.offlineSnapshot === 'object'
          ? saleRequest.offlineSnapshot : null;
        // حرجة6: لقطة بلا نسبة ضريبة رقمية صالحة مرفوضة — صفر صامت كان يبيع بلا ضريبة.
        if (offlineSnapshot && !(typeof offlineSnapshot.taxRate === 'number'
            && Number.isFinite(offlineSnapshot.taxRate)
            && offlineSnapshot.taxRate >= 0 && offlineSnapshot.taxRate <= 100)) {
          throw new Error('لقطة البيع دون اتصال بلا نسبة ضريبة صالحة');
        }
        const snapshotLines = new Map();
        if (offlineSnapshot && Array.isArray(offlineSnapshot.items)) {
          offlineSnapshot.items.forEach((line, index) => snapshotLines.set(index, line));
        }
        let requestLineIndex = -1;
        // تجميع كميات نفس المنتج عبر السطور (حجمان مختلفان مثلًا) قبل
        // فحص المخزون والخصم — فحص كل سطر وحده كان يمرّر بيعًا يتجاوز
        // المتاح، وخصم كل سطر من نفس اللقطة كان يفسد الكمية النهائية.
        const requestedByProduct = new Map();
        for (const requested of saleRequest.items) {
          const productId = String(requested.productId || '');
          if (!productId) throw new Error('معرف المنتج مطلوب');
          // دفعة ب (7): كمية كسرية (1.5 مثلًا، أو سطر قديم)
          // تُطبَّع بقاعدة الكميات نفسها roundQty (6 خانات) لا
          // تُرفض بشرط العدد الصحيح — القواعد تقبل أي رقم
          // موجب، والمخزون والمكونات كسرية أصلًا. الصفر/السالب/
          // غير الرقمي مرفوض كما هو، والكمية المطبَّعة هي التي
          // تُخصم وتُكتب في الفاتورة.
          const qty = roundQty(parseArabicNumber(requested.qty) ?? NaN);
          if (!Number.isFinite(qty) || qty <= 0) throw new Error('كمية المنتج غير صالحة');
          if (!requestedByProduct.has(productId)) requestedByProduct.set(productId, { totalQty: 0, lines: [] });
          const group = requestedByProduct.get(productId);
          group.totalQty += qty;
          group.lines.push({ requested, qty, index: saleRequest.items.indexOf(requested) });
        }
        const items = [];
        let offlineDeviation = false; // حرجة4: انحراف لقطة عن المنيو/الضريبة يُعلَّم للمدير
        // خصومات المخزون مجمّعة لكل مستند يُخصم منه: صنف بلا وصفة
        // يُخصم من كميته هو، وصنف بوصفة تُخصم مكوناته (مجمّعة عبر
        // الأسطر والأحجام ومعامل الحجم) ولا تُمس كميته هو. نقص أي
        // مكون يرفض البيع كله برسالة واضحة — لا بيع نصف مخصوم.
        const deductionById = new Map();
        const addDeduction = (id, qty, forName, isIngredient) => {
          const entry = deductionById.get(id)
            || { totalQty: 0, forName: '', isIngredient: false };
          entry.totalQty = roundQty(entry.totalQty + qty);
          if (forName && !entry.forName) entry.forName = forName;
          entry.isIngredient = entry.isIngredient || isIngredient;
          deductionById.set(id, entry);
        };
        const soldProducts = new Map();
        let subtotal = 0;
        for (const [productId, group] of requestedByProduct) {
          const productRef = collection('products').doc(productId);
          const productSnap = await tx.get(productRef);
          if (!productSnap.exists) throw new Error('أحد المنتجات غير موجود');
          const product = productSnap.data();
          if (isDeletedFlag(product.deleted)) throw new Error('أحد المنتجات محذوف');
          // دفعة 3 (10): active نصي 'false'/'0' موقوف أيضًا — الفحص
          // الصارم === false كان يبيعه.
          if (!isActiveFlag(product.active)) throw new Error('المنتج غير متاح للبيع: ' + String(product.name || ''));
          // صنف قديم بلا اسم: القواعد تتسامح معه الآن، لكن بيعه
          // بلا اسم يخفي الخطأ — ارفضه برسالة صريحة تحدد الصنف.
          if (typeof product.name !== 'string' || !product.name.trim()) {
            throw new Error('بيانات الصنف ناقصة (بلا اسم): ' + productId);
          }
          soldProducts.set(productId, { ref: productRef, product });
          for (const { requested, qty, index } of group.lines) {
            // أوفلاين: الفاتورة مدفوعة أصلًا بأسعار مجمدة؛ التسعير
            // الصارم من المنيو الحالي كان يقتل مزامنتها إن حُذف حجم
            // أو إضافة بعد البيع، فتُؤخذ التسميات كما في الطلب
            // والسعر/الوصفة/المعامل من اللقطة المجمدة أسفل.
            const priced = offlineSnapshot
              ? priceSaleLineLenient(requested)
              : priceSaleLine(product, requested);
            let unitPrice = priced.unitPrice;
            // وصفة السطر: أوفلاين تُستخدم اللقطة المجمدة لحظة البيع
            // (حتى لو تغيّرت الوصفة قبل المزامنة) فلا ازدواج ولا
            // خصم بوصفة لم تُبع بها الفاتورة؛ أونلاين وصفة المنتج
            // الحالية من مستنده، لا من طلب الكاشير.
            let recipe = normalizeRecipe(product.recipe, productId);
            let factor = priced.factor;
            if (offlineSnapshot) {
              const frozen = snapshotLines.get(index);
              // دفعة ب (7): مقارنة الكمية بعد التطبيع نفسه —
              // لقطة بـ 1.5000001 وطلب مطبَّع بـ 1.5 متطابقان.
              if (!frozen || String(frozen.productId || '') !== productId || roundQty(Number(frozen.qty)) !== qty) {
                throw new Error('لقطة البيع دون اتصال غير متطابقة مع الطلب');
              }
              // الفاتورة مدفوعة أصلًا: تُحفظ أسعار لحظة البيع حتى لو
              // تغيّر المنيو قبل المزامنة، ولا تُقتل بإعادة التسعير.
              unitPrice = roundCents(Math.max(0, numberOrZero(frozen.unitPrice)));
              // حرجة4: سعر لقطة صفر لصنف مسعّر = تزوير/فساد، لا بيع مجاني صامت.
              let menuPrice = Math.max(0, numberOrZero(product.sellPrice));
              try { menuPrice = priceSaleLine(product, requested).unitPrice; } catch (_e) { /* حجم/إضافة محذوفة: الأساسي مرجع */ }
              if (!(unitPrice > 0) && menuPrice > 0) {
                throw new Error('لقطة البيع دون اتصال بسعر غير موجب لصنف مسعّر: ' + String(product.name || ''));
              }
              if (Math.abs(unitPrice - menuPrice) > 0.011) offlineDeviation = true;
              if (Array.isArray(frozen.recipe)) {
                recipe = normalizeRecipe(frozen.recipe, productId);
                factor = Number(frozen.factor) > 0
                  ? Math.min(100, Number(frozen.factor)) : 1;
              }
            }
            // وصفة مجمدة على سطر الفاتورة (مكونات وكميات لكل وحدة،
            // بلا أي تكلفة): الاسترجاع يعيد ما خُصم فعلًا، والمدير
            // يحسب تكلفتها من مجموعته السرية.
            // مكوّن بلا qty رقمية كان يُسقطه normalizeRecipe صامتًا
            // فلا يُخصم أبدًا (انجراف مخزون) — أونلاين ارفض السطر
            // برسالة تحدد الصنف بدل الخصم الناقص الصامت.
            if (!offlineSnapshot && Array.isArray(product.recipe) && product.recipe.length) {
              const rawIds = new Set(product.recipe
                .filter(entry => entry && String(entry.productId || ''))
                .map(entry => String(entry.productId)));
              const normIds = new Set(recipe.map(entry => String(entry.productId)));
              for (const rawId of rawIds) {
                if (!normIds.has(rawId)) {
                  throw new Error('وصفة الصنف ناقصة كمية مكون: ' + String(product.name || ''));
                }
              }
            }
            const frozenRecipe = recipe.map(ingredient => ({
              productId: ingredient.productId,
              qty: roundQty(ingredient.qty * factor)
            }));
            if (frozenRecipe.length) {
              recipeDeductions([{ qty, recipe, factor }]).forEach(deduction =>
                addDeduction(deduction.productId, deduction.qty,
                  String(product.name || ''), true));
            } else {
              // 23: بلا وصفة يخصم معامل الحجم من مخزون الصنف
              // نفسه (أونلاين من الحجم، وأوفلاين من اللقطة).
              addDeduction(productId, roundQty(qty * factor), '', false);
            }
            const lineDiscount = roundCents(Math.max(0, Math.min(numberOrZero(requested.lineDiscount), unitPrice * qty)));
            // كل سطر يُقرَّب للقرش قبل الجمع (المرحلة 3-2) كما في
            // حاسبة البيع — مجموع الخام المقرّب يختلف قرشًا.
            subtotal = roundCents(subtotal + roundCents(unitPrice * qty - lineDiscount));
            items.push({
              ref: productRef, product, qty, unitPrice, lineDiscount,
              size: priced.size, modifiers: priced.modifiers, recipe: frozenRecipe,
              factor
            });
          }
        }
        // قراءة كل مستند سيُخصم منه وفحص كفايته قبل أي كتابة؛ مكون
        // مخفي عن البيع (active:false) خامة مشروعة، والمحذوف مرفوض.
        const stockDeductions = [];
        for (const [deductionId, entry] of deductionById) {
          const known = soldProducts.get(deductionId);
          const ref = known ? known.ref : collection('products').doc(deductionId);
          const product = known ? known.product : (await tx.get(ref)).data();
          if (!product || isDeletedFlag(product.deleted)) {
            throw new Error(entry.isIngredient
              ? `مكون الوصفة غير موجود أو محذوف (لازم لصنف: ${entry.forName})`
              : 'أحد المنتجات غير موجود');
          }
          // كمية غير رقمية (مستند قديم بلا qty) كانت تُقرأ صفرًا
          // فيُرفض البيع برسالة «مخزون غير كافٍ» المضللة — حدّد
          // السبب الحقيقي: بيانات ناقصة.
          if (parseArabicNumber(product.qty) === null) {
            throw new Error(entry.isIngredient
              ? `كمية مخزون المكوّن ناقصة (لازم لصنف: ${entry.forName})`
              : 'كمية المخزون ناقصة لهذا الصنف: ' + String(product.name || ''));
          }
          if (roundQty(numberOrZero(product.qty)) < entry.totalQty) {
            throw new Error(entry.isIngredient
              ? `مخزون المكون غير كافٍ: ${String(product.name || '')} (لازم لصنف: ${entry.forName}، المتاح ${roundQty(numberOrZero(product.qty))} والمطلوب ${entry.totalQty})`
              : 'المخزون غير كافٍ للمنتج: ' + String(product.name || ''));
          }
          stockDeductions.push({ ref, product, totalQty: entry.totalQty });
        }

        const lineDiscountTotal = roundCents(items.reduce((sum, item) => sum + item.lineDiscount, 0));
        const discount = roundCents(Math.max(0, Math.min(numberOrZero(saleRequest.discount), subtotal)));
        if (normalizeRole(actor.role) !== 'admin' && lineDiscountTotal + discount > 0) {
          throw new Error('الخصم يحتاج صلاحية المدير');
        }
        const taxRate = offlineSnapshot
          ? Math.min(100, Math.max(0, numberOrZero(offlineSnapshot.taxRate)))
          : Math.min(100, Math.max(0, numberOrZero(settings.taxRate)));
        if (offlineSnapshot && Math.abs(taxRate
            - Math.min(100, Math.max(0, numberOrZero(settings.taxRate)))) > 0.001) {
          offlineDeviation = true;
        }
        // ترتيب الحساب: الفرعي − الخصم اليدوي − خصم نقاط تاريخي
        // (إن وُجد في طلب مدفوع قبل الإلغاء) = الخاضع للضريبة،
        // + الضريبة + رسوم التوصيل = الإجمالي. الرسوم لا تخضع
        // للضريبة ولا للخصم.
        // رسوم غير رقمية تُرفض صراحة بدل تصفيرها بصمت فيُباع
        // التوصيل بلا رسوم؛ الفارغة صفر شرعي.
        if (saleRequest.deliveryFee !== undefined && saleRequest.deliveryFee !== null
            && String(saleRequest.deliveryFee).trim() !== ''
            && parseArabicNumber(saleRequest.deliveryFee) === null) {
          throw new Error('رسوم التوصيل غير رقمية');
        }
        if (numberOrZero(saleRequest.deliveryFee) < 0) {
          throw new Error('رسوم التوصيل غير صالحة');
        }
        const deliveryFee = isDelivery
          ? roundCents(Math.min(100000, numberOrZero(saleRequest.deliveryFee)))
          : 0;
        const afterDiscount = roundCents(subtotal - discount);
        const customerBalance = customerSnap && customerSnap.exists
          ? Math.max(0, Math.floor(numberOrZero(customerSnap.data().points)))
          : 0;
        let legacyLoyaltyDiscount = 0;
        if (legacyRedeemPoints > 0) {
          const legacy = legacyLoyaltySettingsFrom(
            offlineSnapshot && offlineSnapshot.loyaltySettings
              ? offlineSnapshot.loyaltySettings : settings);
          if (!legacy.loyaltyEnabled) throw new Error('طلب تاريخي بخصم نقاط غير مفعّل في إعداداته');
          if (legacy.loyaltyRedeemRole === 'admin' && normalizeRole(actor.role) !== 'admin') {
            throw new Error('إكمال طلب تاريخي بخصم نقاط للمدير فقط');
          }
          if (legacyRedeemPoints > customerBalance) {
            throw new Error('رصيد نقاط العميل لا يكفي لإكمال الطلب التاريخي');
          }
          if (centsOf(legacyRedeemPoints * legacy.loyaltyPointValue)
              > centsOf(afterDiscount * legacy.loyaltyMaxPercent / 100)) {
            throw new Error('خصم النقاط في الطلب التاريخي يتجاوز حده الأقصى');
          }
          legacyLoyaltyDiscount = roundCents(Math.min(
            legacyRedeemPoints * legacy.loyaltyPointValue, afterDiscount));
        }
        const taxable = roundCents(afterDiscount - legacyLoyaltyDiscount);
        const tax = roundCents(taxable * taxRate / 100);
        const total = roundCents(taxable + tax + deliveryFee);
        if (Math.abs(numberOrZero(saleRequest.total) - total) > MONEY_EPSILON) {
          throw new Error('إجمالي الطلب لا يطابق الأسعار الحالية');
        }
        const payment = resolveSalePayment(saleRequest, total);

        // مصدر ترقيم واحد فعليًا هو invoiceCounters/main؛ قيمة
        // settings.invoiceCounter القديمة المكررة تُقرأ هنا كحد
        // أدنى فقط حتى لا يُعاد استعمال رقم فاتورة تاريخية إن كانت
        // أعلى، والتطبيع يحذفها بعد رفع العدّاد فوقها.
        // م-2: تقريب لأعلى لا أرضية — عدّاد كسري 5000.7 يعني أن 5000
        // تحت العدّاد أصلًا، وأخذها يعيد رقمًا وترفضه القواعد.
        const legacySettingsCounter = Math.ceil(numberOrZero(settings.invoiceCounter));
        const invoiceNo = Math.max(1000, legacySettingsCounter,
          counterSnap.exists ? Math.ceil(numberOrZero(counterSnap.data().nextInvoiceNo) || 1000) : 1000);
        const now = serverTimestamp();
        const saleRef = collection('sales').doc(String(requestId));
        // لقطة تكلفة وقت البيع (المرحلة 3-3): قراءاتها هنا — قبل
        // أي كتابة في المعاملة (Firestore يرفض القراءة بعد الكتابة).
        // المدير فقط: معاملة الكاشير لا تقرأ productCosts أصلًا
        // (سرية التكلفة)، فلا لقطة لبيعه؛ تُحفظ في saleCosts (مدير
        // فقط قراءةً) لا على سطور الفاتورة (الكاشير يقرأ فواتير
        // التشغيل عبر API فيتسرب سعر التكلفة). بيع الكاشير يبقى بلا
        // لقطة ويُعلَّم تقديريًا في التقارير حتى حل خادمي (خطة الترحيل).
        let saleCostLines = null;
        if (normalizeRole(actor.role) === 'admin') {
          const costIds = new Set();
          items.forEach(item => {
            costIds.add(item.ref.id);
            (item.recipe || []).forEach(ingredient => costIds.add(String(ingredient.productId)));
          });
          const costById = {};
          for (const costId of costIds) {
            const costSnap = await tx.get(collection('productCosts').doc(String(costId)));
            if (costSnap.exists) {
              costById[String(costId)] = Math.max(0, numberOrZero(costSnap.data().buyPrice));
            } else {
              const known = soldProducts.get(String(costId));
              if (known && known.product && known.product.buyPrice !== undefined) {
                costById[String(costId)] = Math.max(0, numberOrZero(known.product.buyPrice));
              }
            }
          }
          const costOf = id => {
            const value = Number(costById[String(id || '')]);
            return Number.isFinite(value) && value > 0 ? value : 0;
          };
          saleCostLines = items.map(item => {
            // الوصفة المجمدة كمياتها لكل وحدة نهائية (معامل الحجم
            // مطبَّق فيها) فتُجمع كما هي بلا معامل ثانٍ.
            const unitCost = item.recipe && item.recipe.length
              ? roundCents(item.recipe.reduce((sum, ingredient) =>
                sum + (Number(ingredient.qty) || 0) * costOf(ingredient.productId), 0))
              : roundCents(costOf(item.ref.id));
            return {
              productId: item.ref.id, qty: item.qty,
              unitCost, lineCost: roundCents(unitCost * item.qty)
            };
          });
        }
        // حرجة4: تاريخ لقطة داخل نافذة 90 يومًا — 1970/مستقبل بعيد تزوير.
        if (offlineSnapshot) {
          const at = Number(offlineSnapshot.soldAtMs);
          if (!Number.isFinite(at) || at < Date.now() - 90 * 86400000 || at > Date.now() + 86400000) {
            throw new Error('تاريخ لقطة البيع دون اتصال خارج النافذة المقبولة');
          }
        }
        const soldAtMs = offlineSnapshot
          ? Math.min(Date.now(), Number(offlineSnapshot.soldAtMs))
          : Date.now();
        // بيانات الطاولة/الطلب تصل في طلب البيع لكنها لم تكن تُكتب في
        // مستند الفاتورة، فتختفي الطاولة المشغولة وملاحظات المطبخ بعد
        // إعادة التحميل. تُكتب هنا منقّاة، مع حالة مطبخ ابتدائية.
        const rawOrder = saleRequest.restaurantOrder && typeof saleRequest.restaurantOrder === 'object'
          ? saleRequest.restaurantOrder : {};
        const restaurantOrder = {
          orderType: ['dine_in', 'takeaway', 'delivery', 'pickup'].includes(rawOrder.orderType) ? rawOrder.orderType : 'dine_in',
          reference: String(rawOrder.reference || '').trim().slice(0, 100),
          note: String(rawOrder.note || '').trim().slice(0, 300),
          // دفعة ب (9): انحراف رسوم التوصيل عن سعر المنطقة
          // يُحفظ مع الطلب حتى يراه المدير في الفاتورة.
          ...(rawOrder.deliveryFeeDeviatesFromZone === true
            ? { deliveryFeeDeviatesFromZone: true,
              deliveryFeeZoneFee: Math.max(0, roundCents(Number(rawOrder.deliveryFeeZoneFee) || 0)) } : {})
        };
        // م-9: مدير زامَن فاتورة غيره يدويًا — cashierId للمزامِن
        // بقيد القواعد (cashierId == auth.uid)، والنسبة الأصلية
        // والاسم الظاهر لصاحب البيع.
        // 13: نسبة لغير المزامِن لا تُحفظ إلا بيد مدير (مزامنة
        // موثّقة)؛ كاشير زرع originalCashierId لزميل في طلب/حمولة
        // تُجرَّد نسبته وتبقى فاتورته باسمه هو — لا تموت فاتورة
        // مدفوعة ولا تُنسب لغير صاحبها. القواعد ترفض الزرع أصلًا
        // عند إنشاء الطلب/الفاتورة، وهذا خط الدفاع للطلبات القائمة.
        const rawOriginalId = saleRequest.originalCashierId
          ? String(saleRequest.originalCashierId) : null;
        const hasOriginalCashier = 'originalCashierId' in saleRequest
          && (!rawOriginalId || rawOriginalId === uid
            || normalizeRole(actor.role) === 'admin');
        const sale = {
          invoiceNo,
          cashierId: uid,
          cashierName: hasOriginalCashier
            ? String(saleRequest.originalCashierName || saleRequest.cashierName || actor.name || '')
            : String(actor.name || saleRequest.cashierName || ''),
          ...(hasOriginalCashier ? {
            originalCashierId: saleRequest.originalCashierId || null,
            originalCashierName: String(saleRequest.originalCashierName || ''),
            syncedById: uid
          } : {}),
          saleRequestId: String(requestId),
          date: soldAtMs,
          ...(offlineDeviation ? { offlineDeviation: true } : {}),
          soldAt: timestampFromMillis(soldAtMs),
          shiftId: effectiveShiftId,
          // بلا أي تكلفة في فاتورة الكاشير: التكلفة في productCosts
          // للمدير فقط ويحسبها منها. الوصفة المجمدة مكونات وكميات
          // فقط، للاسترجاع وحساب تكلفة المدير.
          items: items.map(item => ({
            productId: item.ref.id,
            nameSnapshot: String(item.product.name || ''),
            qty: item.qty,
            unitPrice: item.unitPrice,
            lineDiscount: item.lineDiscount,
            size: item.size || '',
            modifiers: item.modifiers || [],
            recipe: item.recipe || [],
            // 23: المعامل على السطر ليرجع الاسترجاع ما خُصم فعلًا
            // لصنف بلا وصفة (الوصفة المجمدة تحمل معاملها أصلًا).
            factor: item.factor > 0 ? item.factor : 1
          })),
          subtotal,
          discount,
          ...(legacyRedeemPoints > 0 ? {
            loyaltyDiscount: legacyLoyaltyDiscount,
            loyaltyPointsRedeemed: legacyRedeemPoints
          } : {}),
          deliveryFee,
          deliveryStatus: isDelivery ? 'new' : null,
          customerId: customerProfile.phone || null,
          customerName: customerProfile.name,
          customerPhone: customerProfile.phone,
          customerAddress: customerProfile.address,
          tax,
          total,
          paymentMethod: payment.paymentMethod,
          paymentParts: payment.parts,
          cashReceived: payment.cashReceived,
          received: payment.received,
          change: payment.change,
          // دفعة ب (3): مصدر رصيد المحفظة كما أرسله الكاشير —
          // يدوي موثَّق أو يدوي غير موثَّق — حتى تُراجع فواتير
          // المحفظة في التقارير ولا تُعامل كموثَّقة بصمت.
          ...(saleRequest.walletBalanceSource === 'manual-verified'
            || saleRequest.walletBalanceSource === 'manual-unverified'
            ? { walletBalanceSource: saleRequest.walletBalanceSource } : {}),
          restaurantOrder,
          // دفعة D: منتجات الخصم الفعلية (أصناف+مكونات) — القواعد
          // تربط خصم المخزون وحركته بها، فلا خصم لمنتج غريب عن
          // الفاتورة. فاتورة قديمة بلا الحقل تمر في الاسترجاع.
          stockProductIds: stockDeductions.map(d => d.ref.id),
          // كل فاتورة تبدأ بحالة مطبخ new — حتى الأوفلاين: فاتورة
          // صالة كانت تُزامن served فلا تظهر في KDS أبدًا، وتُطبع
          // تذكرتها عند المزامنة (syncOfflineSales) إن كان الإعداد مفعّلًا.
          kitchenStatus: 'new',
          kitchenCreatedAt: timestampFromMillis(soldAtMs),
          returned: false,
          createdAt: now
        };

        tx.set(saleRef, sale);
        if (parkedRef) tx.delete(parkedRef); // حرجة5: حذف ذري مع البيع
        // كتابة لقطة التكلفة بعد قراءاتها (أعلاه): كل قراءات
        // المعاملة تسبق كتاباتها في Firestore.
        if (saleCostLines) {
          tx.set(collection('saleCosts').doc(saleRef.id), {
            saleId: saleRef.id,
            invoiceNo,
            soldAtMs,
            totalCost: roundCents(saleCostLines.reduce((sum, line) => sum + line.lineCost, 0)),
            lines: saleCostLines,
            byUserId: uid,
            createdAt: now
          });
        }
        tx.set(counterRef, { nextInvoiceNo: invoiceNo + 1, lastSaleId: saleRef.id, lastCashierId: uid, updatedAt: now }, { merge: true });
        // تحديث العميل في نفس المعاملة: طلباته لا تتغير إلا مع
        // فاتورة حقيقية، وإعادة المحاولة ترجع المكتمل أعلاه فلا
        // ازدواج أبدًا. نقاط تاريخية لا تُكتب ولا تتغير.
        if (customerRef) {
          const existingCustomer = customerSnap.exists ? customerSnap.data() : null;
          // الاسم/العنوان المحفوظان لعميل قائم لا يُستبدلان من
          // نموذج البيع: الفاتورة نفسها تحتفظ بما كُتب فيها اليوم
          // (customerName/customerAddress أعلاه)، أما ملف العميل
          // فيتغيّر فقط من شاشة العملاء وبعد تأكيد — وإلا عاد
          // «تليفون واحد باسمين» مع كل طلب توصيل.
          const storedName = existingCustomer && typeof existingCustomer.name === 'string' ? existingCustomer.name : '';
          const storedAddress = existingCustomer && typeof existingCustomer.address === 'string' ? existingCustomer.address : '';
          const customerPatch = {
            // اسم/عنوان قديم أطول من حد القواعد يُقصّ هنا أيضًا،
            // وإلا رفضت validCustomer تحديث العميل والفاتورة معه.
            name: (storedName || customerProfile.name || '').slice(0, 100),
            phone: customerProfile.phone,
            address: (storedAddress || customerProfile.address || '').slice(0, 300),
            // أساسا العدّادين كما تقرأهما القواعد من المستند القديم
            // (customerUpdatedBySale): صحيح غير سالب وإلا صفر، رقمي
            // غير سالب وإلا صفر — حسابهما من numberOrZero كان يكتب
            // 3/355 بينما القاعدة تتوقع 1/255 لعميل قديم بعدّاد
            // كسري أو إجمالي نصي، فيُرفض البيع كله بـ permission-denied.
            ordersCount: (Number.isInteger(existingCustomer?.ordersCount)
              && existingCustomer.ordersCount >= 0
              ? existingCustomer.ordersCount : 0) + 1,
            totalSpent: roundCents(((typeof existingCustomer?.totalSpent === 'number'
              && Number.isFinite(existingCustomer.totalSpent)
              && existingCustomer.totalSpent >= 0)
              ? existingCustomer.totalSpent : 0) + total),
            lastOrderAt: now,
            lastSaleId: saleRef.id,
            updatedAt: now,
            updatedBy: uid
          };
          if (existingCustomer) {
            tx.update(customerRef, {
              ...customerBackfill(existingCustomer, customerProfile.phone, now, uid),
              ...customerPatch
            });
          }
          else tx.set(customerRef, { ...customerPatch, createdAt: now, createdBy: uid });
        }
        if (shiftRef && shiftSnap) {
          const shift = shiftSnap.data();
          // أساس كل مجموع كما تقرأه القواعد oldNum من المستند
          // القديم (shiftTotalsMatchSale): النص الرقمي الخالص
          // («800») بقيمته لا صفرًا (ح-4)، والعدّاد صحيح غير
          // سالب وإلا صفر. أساس صفر للنصي كان يخالف deltaEq
          // فيُرفض بيع الكاشير كله بـ permission-denied.
          const moneyBase = oldNumValue;
          const countBase = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
          tx.update(shiftRef, {
            totalSales: roundCents(moneyBase(shift.totalSales) + total),
            // الدرج يأخذ جزء النقدي فقط؛ cardSales تاريخيًا = كل غير
            // النقدي (بطاقة+محفظة)، وwalletSales تفصيل المحفظة منه.
            cashSales: roundCents(moneyBase(shift.cashSales) + payment.cashAmount),
            cardSales: roundCents(moneyBase(shift.cardSales) + payment.nonCashAmount),
            walletSales: roundCents(moneyBase(shift.walletSales) + payment.walletAmount),
            deliveryFees: roundCents(moneyBase(shift.deliveryFees) + deliveryFee),
            salesCount: countBase(shift.salesCount) + 1,
            // شفاء مالك/openedAt وردية قديمة يتيمة/بلا تاريخ باسم
            // البائع الحالي ولحظة بيعه (قائمة حقول المجاميع تسمح).
            ...shiftHealPatch(shift, uid, soldAtMs),
            deleted: false, // شفاء وردية قديمة بلا deleted (القواعد تشترطه)
            lastSaleId: saleRef.id,
            updatedAt: now
          });
        }
        // خصم واحد وحركة مخزون واحدة لكل منتج بالكمية المجمّعة، فتتطابق
        // الكمية النهائية مع مجموع الحركات دائمًا.
        stockDeductions.forEach(deduction => {
          const moveId = `${saleRef.id}_${deduction.ref.id}`;
          tx.update(deduction.ref, {
            qty: roundQty(numberOrZero(deduction.product.qty) - deduction.totalQty),
            deleted: false, // شفاء صنف قديم بلا deleted (القواعد تشترطه)
            updatedAt: now,
            updatedBy: uid,
            lastStockMoveId: moveId,
            lastSaleId: saleRef.id
          });
          tx.set(collection('stockMoves').doc(moveId), {
            type: 'out',
            productId: deduction.ref.id,
            productName: String(deduction.product.name || ''),
            qty: deduction.totalQty,
            saleId: saleRef.id,
            source: 'sale',
            reason: 'بيع فاتورة #' + invoiceNo,
            byUserId: uid,
            createdAt: now
          });
        });
        tx.update(requestRef, {
          status: 'completed', saleId: saleRef.id, invoiceNo, completedAt: now,
          customerId: customerProfile.phone || null,
          deliveryFee,
          ...(legacyRedeemPoints > 0 ? {
            loyaltyPointsRedeemed: legacyRedeemPoints,
            loyaltyDiscount: legacyLoyaltyDiscount
          } : {})
        });
        tx.set(collection('auditLog').doc(`${saleRef.id}_sale`), {
          action: 'بيع فاتورة',
          targetType: 'sales',
          targetId: saleRef.id,
          invoiceNo,
          total,
          byUserId: uid,
          byUserName: String(actor.name || saleRequest.cashierName || ''),
          details: { invoiceNo, total, shiftId: sale.shiftId, deliveryFee, customerId: sale.customerId, ...(hasOriginalCashier ? { originalCashierId: sale.originalCashierId, originalCashierName: sale.originalCashierName } : {}), ...(legacyRedeemPoints > 0 ? { loyaltyPointsRedeemed: legacyRedeemPoints, loyaltyDiscount: legacyLoyaltyDiscount } : {}) },
          createdAt: now
        });

        return {
          status: 'completed', saleId: saleRef.id, invoiceNo,
          customerId: customerProfile.phone || null, deliveryFee,
          ...(legacyRedeemPoints > 0 ? {
            loyaltyPointsRedeemed: legacyRedeemPoints,
            loyaltyDiscount: legacyLoyaltyDiscount
          } : {})
        };
      });
    } catch (err) {
      console.error('خطأ معالجة طلب البيع:', err);
      throw err;
    }
  }

  // حجز فاتورة معلّقة عبر الأجهزة (المرحلة 3-4): الاسترجاع حجز
  // ذري على مستند المعلّقة نفسه — جهازان يسترجعانها فيُباعا
  // مرتين. الحجز resumedById/resumedAtMs بمهلة 30 دقيقة، والبيع
  // الناجح يحذفها فيُبطل الحجز. أوفلاين لا حجز (لا اتصال) —
  // الحارس المحلي (الطابور) وحده. نسخة محلية من
  // MatgarUtils.parkedClaimStatus حتى يبقى المستودع مكتفيًا بذاته.
  const PARKED_CLAIM_TTL_MS = 30 * 60 * 1000;
  /* ================= الطلبات المعلّقة والمهلات ================= */
  function parkedClaimState(order, uid, nowMs) {
    const o = order && typeof order === 'object' ? order : {};
    if (isDeletedFlag(o.deleted)) return { state: 'gone' };
    const by = String(o.resumedById || '');
    const at = parseArabicNumber(o.resumedAtMs) || 0;
    const now = Number(nowMs) || Date.now();
    // 15: حجز مستقبلي بأكثر من 5 دقائق (ساعة جهاز متقدمة) حر.
    if (!by || !at || at - now > 5 * 60 * 1000 || now - at > PARKED_CLAIM_TTL_MS) return { state: 'free' };
    if (by === String(uid || '')) return { state: 'mine' };
    return { state: 'theirs', by, byName: String(o.resumedByName || o.createdByName || 'كاشير آخر') };
  }
  // دفعة 5 (B7): المدير يسترجع معلّقة محجوزة لزميل — القواعد تسمح
  // للمدير بالتحديث أصلًا؛ المنع كان في العميل وحده. المعاملة
  // نفسها تُبقي الحجز ذريًا (سباق B4 خارج هذه الدفعة).
  async function claimParkedOrder(orderId, uid, byName, isAdmin) {
    const currentUidValue = String(uid || '');
    if (!currentUidValue) throw new Error('يجب تسجيل الدخول أولًا');
    const ref = collection('parkedOrders').doc(String(orderId));
    return db().runTransaction(async tx => {
      const snap = await tx.get(ref);
      if (!snap.exists) throw new Error('الفاتورة المعلّقة غير موجودة');
      const order = snap.data();
      const now = Date.now();
      const status = parkedClaimState(order, currentUidValue, now);
      if (status.state === 'gone') throw new Error('هذه الفاتورة المعلّقة محذوفة');
      if (status.state === 'theirs' && !isAdmin) {
        throw Object.assign(
          new Error('الفاتورة المعلّقة مفتوحة الآن على جهاز ' + status.byName + ' — لا تُباع مرتين'),
          { code: 'parked-claimed', byName: status.byName });
      }
      // ج-1 (2ب): استيلاء مدير على معلّقة محجوزة لزميل — كان يمر
      // بصمت بلا أي أثر. القيد داخل المعاملة نفسها فيُكتب مع
      // الاستيلاء أو لا يُكتب شيء؛ byUserId من Auth الحالي كما
      // تشترط القواعد (لا معرّف سجل المتجر)، والمدير وحده يمر
      // هنا فقواعد التدقيق تقبله بأي فعل.
      if (status.state === 'theirs' && isAdmin) {
        tx.set(collection('auditLog').doc(createId()), {
          action: 'استيلاء مدير على فاتورة معلّقة',
          targetType: 'parkedOrders',
          targetId: snap.id,
          byUserId: currentUid(),
          byUserName: String(byName || ''),
          details: { orderId: snap.id, previousByName: status.byName, previousById: status.by || '' },
          createdAt: serverTimestamp()
        });
      }
      tx.update(ref, {
        resumedById: currentUidValue, resumedAtMs: now,
        resumedByName: String(byName || order.createdByName || '')
      });
      return { id: snap.id, ...order, resumedById: currentUidValue, resumedAtMs: now };
    });
  }
  async function releaseParkedClaim(orderId, uid) {
    const ref = collection('parkedOrders').doc(String(orderId));
    const snap = await ref.get();
    if (!snap.exists) return false;
    if (String(snap.data().resumedById || '') !== String(uid || '')) return false;
    await ref.update({ resumedById: null, resumedAtMs: 0 });
    return true;
  }

  async function createReturnRequest(payload, providedRequestId) {
    const requestId = providedRequestId || createId();
    const ref = collection('returnRequests').doc(requestId);
    if (providedRequestId) {
      const existing = await ref.get();
      if (existing.exists) {
        if (existing.data().cashierId !== currentUid()) throw new Error('طلب الاسترجاع لا يخص المستخدم الحالي');
        return requestId;
      }
    }
    // ح-5: لا طلب استرجاع لفاتورة مرتجعة بصيغة قديمة أصلًا —
    // الرفض هنا قبل أي كتابة، وprocessReturnRequest خط الدفاع
    // الثاني داخل المعاملة نفسها.
    if (payload && payload.saleId) {
      const saleSnap = await collection('sales').doc(String(payload.saleId)).get();
      // حرجة3: فاتورة محذوفة ناعمًا لا تُسترجع — مخزونها رجع أو
      // أُلغي بيعها، واسترجاعها يضاعف المخزون.
      if (saleSnap.exists && isDeletedFlag(saleSnap.data().deleted)) throw Object.assign(
        new Error('الفاتورة محذوفة — لا يمكن استرجاعها'), { code: 'sale-deleted' });
      if (saleSnap.exists && isReturnedLegacy(saleSnap.data())) throw Object.assign(
        new Error('الفاتورة مرتجعة بالفعل'), { code: 'already-returned' });
    }
    await ref.set({
      ...payload,
      cashierId: currentUid(), // 21: مربوط بالجلسة لا بما أُرسل
      status: 'pending',
      createdAt: global.firebase.firestore.FieldValue.serverTimestamp()
    });
    return requestId;
  }

  // معالجة طلب الاسترجاع في معاملة ذرية من المتصفح — نفس منطق دالة
  // السيرفر processReturnRequest (الخطة المجانية بدون دوال سحابية):
  // يتحقق من الفاتورة والكميات، يرجّع المخزون، ويسجّل حركات دخول، ويعلّم
  // الفاتورة مرتجعة ويكمل الطلب — كل ذلك في معاملة واحدة.
  async function processReturnRequest(requestId) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const requestRef = collection('returnRequests').doc(String(requestId));
    // المرحلة 4: شفاء عدّادي عميل قديم قبل معاملة الاسترجاع
    // (نفس سبب البيع) — قراءتان: الطلب ثم الفاتورة.
    try {
      const preReq = await requestRef.get();
      if (preReq.exists) {
        const saleId = String(preReq.data().saleId || '');
        if (saleId) {
          const preSale = await collection('sales').doc(saleId).get();
          if (preSale.exists) await healCustomerCountersIfNeeded(preSale.data().customerId);
        }
      }
    } catch (_e) { /* الشفاء أفضل جهد — الاسترجاع يكمل كما قبل */ }
    try {
      return await db().runTransaction(async (tx) => {
        const requestSnap = await tx.get(requestRef);
        if (!requestSnap.exists) throw new Error('طلب الاسترجاع غير موجود');
        const returnRequest = requestSnap.data();
        if (returnRequest.cashierId !== uid) throw new Error('طلب الاسترجاع لا يخص المستخدم الحالي');
        if (returnRequest.status === 'completed') {
          // إعادة استرجاع مكتمل: نجاح بلا تغيير — الواجهة تميّزه
          // بالعلامة فلا تضيف المخزون ولا الحركات مرة ثانية.
          return { status: 'completed', saleId: returnRequest.saleId, alreadyCompleted: true };
        }
        if (returnRequest.status !== 'pending') throw new Error('حالة طلب الاسترجاع غير صالحة');

        const saleRef = collection('sales').doc(String(returnRequest.saleId || ''));
        const saleSnap = await tx.get(saleRef);
        if (!saleSnap.exists) throw new Error('الفاتورة الأصلية غير موجودة');
        const sale = saleSnap.data();
        if (isDeletedFlag(sale.deleted)) throw Object.assign(
          new Error('الفاتورة محذوفة — لا يمكن استرجاعها'), { code: 'sale-deleted' });
        // كود موحّد مع الواجهة: 'already-returned' — قبل التوحيد
        // كانت الرسالة العربية وحدها فمات فرع الواجهة الذي يفحص
        // الكود، ووصل الاسترجاع لرسالة فشل عامة.
        // ح-5: مرتجعة بصيغها القديمة كلها (status/returnedAt بلا
        // علم) كـ normalizeReturnedFlag — فحص العلم وحده كان
        // يعيدها للمخزون مرة ثانية فيضاعفه.
        if (isReturnedLegacy(sale)) throw Object.assign(
          new Error('الفاتورة مرتجعة بالفعل'), { code: 'already-returned' });
        const userSnap = await tx.get(collection('users').doc(uid));
        if (!userSnap.exists || !accountActive(userSnap.data())) throw accountInactiveError(userSnap.exists ? userSnap.data() : null);
        const actor = userSnap.data();
        if (normalizeRole(actor.role) !== 'admin' && String(sale.cashierId || '') !== uid
          && String(sale.originalCashierId || '') !== uid) {
          throw new Error('لا يمكن استرجاع فاتورة مستخدم آخر');
        }
        let shiftRef = null;
        let shiftSnap = null;
        if (sale.shiftId) {
          shiftRef = collection('shifts').doc(String(sale.shiftId));
          shiftSnap = await tx.get(shiftRef);
        }

        const requestedItems = Array.isArray(returnRequest.items) && returnRequest.items.length
          ? returnRequest.items
          : sale.items;
        const soldQuantities = new Map();
        for (const soldItem of sale.items || []) {
          const productId = String(soldItem.productId || '');
          // دفعة ب (7): المباع يُطبَّع بالقاعدة نفسها — فاتورة
          // قديمة بكمية 1.5000001 تُقارن بـ 1.5 لا بغبارها العشري.
          soldQuantities.set(productId, roundQty((soldQuantities.get(productId) || 0)
            + (parseArabicNumber(soldItem.qty) || 0)));
        }
        const requestedQuantities = new Map();
        for (const requestedItem of requestedItems) {
          const productId = String(requestedItem.productId || '');
          // دفعة ب (7): كمية الاسترجاع الكسرية تُطبَّع بقاعدة
          // الكميات نفسها roundQty (6 خانات) كما في البيع —
          // فاتورة مباعة بـ 1.5 كان استرجاعها يموت بشرط العدد
          // الصحيح رغم أن البيع نفسه قُبل. الصفر/السالب/غير
          // الرقمي مرفوض كما هو.
          const qty = roundQty(requestedItem.qty); // بسيط: عربي بقيمته
          if (!productId || !Number.isFinite(qty) || qty <= 0) {
            throw new Error('بيانات الاسترجاع غير صالحة');
          }
          requestedQuantities.set(productId, roundQty((requestedQuantities.get(productId) || 0) + qty)); // 20
        }
        for (const [productId, qty] of requestedQuantities) {
          if (!soldQuantities.has(productId) || qty > soldQuantities.get(productId)) {
            throw new Error('كمية الاسترجاع تتجاوز الكمية المباعة');
          }
        }
        const isFullReturn = requestedQuantities.size === soldQuantities.size
          && [...soldQuantities].every(([productId, qty]) => requestedQuantities.get(productId) === qty);
        if (!isFullReturn) {
          throw new Error('الاسترجاع الجزئي غير مدعوم حاليًا — استرجع الفاتورة كاملة');
        }

        const now = serverTimestamp();
        // كل القراءات قبل أي كتابة (شرط معاملات Firestore)، والكمية
        // المجمّعة لكل منتج تُرجع مرة واحدة بحركة دخول واحدة — كتابة كل
        // سطر من نفس اللقطة كانت تفسد الكمية عند تكرار المنتج.
        // الإرجاع يعيد ما خُصم فعلًا: سطر بوصفة مجمدة يعيد مكوناته
        // بكمياتها، وسطر بلا وصفة (أو فاتورة قديمة) يعيد كمية الصنف.
        const restockById = new Map();
        (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
          const recipe = normalizeRecipe(item && item.recipe, item && item.productId);
          const itemQty = parseArabicNumber(item && item.qty) || 0;
          if (recipe.length) {
            recipeDeductions([{ qty: itemQty, recipe }])
              .forEach(deduction => restockById.set(deduction.productId,
                roundQty((restockById.get(deduction.productId) || 0) + deduction.qty)));
          } else if (item && item.productId) {
            // 23: يرجع qty×factor كما خُصم لصنف بلا وصفة؛ فاتورة
            // قديمة بلا factor ترجع كميتها كما كانت.
            const rawFactor = parseArabicNumber(item.factor);
            const factor = rawFactor > 0 ? rawFactor : 1;
            restockById.set(String(item.productId),
              roundQty((restockById.get(String(item.productId)) || 0)
                + roundQty(itemQty * factor)));
          }
        });
        const restocks = [];
        const skippedRestockProductIds = [];
        for (const [productId, qty] of restockById) {
          const productRef = collection('products').doc(productId);
          const productSnap = await tx.get(productRef);
          if (!productSnap.exists || isDeletedFlag(productSnap.data().deleted)) {
            // محذوف ناعمًا كالمحذوف نهائيًا: لا يُحييه الاسترجاع.
            // صنف حُذف نهائيًا بعد البيع (deleteProduct حذف فعلي):
            // الاسترجاع يتم — المال يُرد والوردية والعميل يُعكسان —
            // ويُسجَّل المنتج المفقود في التدقيق بدل منع استرجاع
            // فاتورة حقيقية. لا حركة مخزون لمستند غير موجود
            // (القواعد ترفضها أصلًا)، فتُتخطى الكمية وحدها.
            skippedRestockProductIds.push(productId);
            continue;
          }
          restocks.push({ ref: productRef, product: productSnap.data(), qty });
        }
        // استرجاع فاتورة تاريخية فيها نقاط: المال والمخزون وطلبات
        // العميل تُعكس، ونقاطه التاريخية تبقى كما هي بلا تغيير —
        // النقاط ملغاة فلا عكس ولا إعادة لها.
        const returnCustomerId = customerPhoneKey(sale.customerId || sale.customerPhone);
        let returnCustomerRef = null;
        let returnCustomerSnap = null;
        if (returnCustomerId) {
          returnCustomerRef = collection('customers').doc(returnCustomerId);
          returnCustomerSnap = await tx.get(returnCustomerRef);
        }
        restocks.forEach(restock => {
          const moveId = `${saleRef.id}_return_${restock.ref.id}`;
          tx.update(restock.ref, {
            qty: roundQty(numberOrZero(restock.product.qty) + restock.qty),
            deleted: false, // شفاء صنف قديم بلا deleted (القواعد تشترطه)
            updatedAt: now,
            updatedBy: uid,
            lastStockMoveId: moveId,
            lastSaleId: saleRef.id
          });
          tx.set(collection('stockMoves').doc(moveId), {
            type: 'in',
            productId: restock.ref.id,
            productName: String(restock.product.name || ''),
            qty: restock.qty,
            saleId: saleRef.id,
            source: 'return',
            reason: 'استرجاع فاتورة #' + sale.invoiceNo,
            byUserId: uid,
            createdAt: now
          });
        });

        tx.update(saleRef, {
          returned: true, returnedAt: now, returnedBy: uid,
          returnRequestId: String(requestId)
        });
        if (returnCustomerRef && returnCustomerSnap && returnCustomerSnap.exists) {
          const customer = returnCustomerSnap.data();
          tx.update(returnCustomerRef, {
            ...customerBackfill(customer, returnCustomerId, now, uid),
            // نفس أساس القواعد في فرع الاسترجاع من
            // customerUpdatedBySale: صحيح موجب وإلا صفر، ورقمي لا
            // يقل عن إجمالي الفاتورة وإلا صفر — حسابهما من
            // numberOrZero كان يخالف القاعدة لعميل قديم بعدّاد
            // كسري أو إجمالي نصي فيُرفض الاسترجاع كله.
            ordersCount: (Number.isInteger(customer.ordersCount) && customer.ordersCount > 0
              ? customer.ordersCount - 1 : 0),
            totalSpent: ((typeof customer.totalSpent === 'number'
              && Number.isFinite(customer.totalSpent)
              && customer.totalSpent >= oldNumValue(sale.total))
              ? roundCents(customer.totalSpent - oldNumValue(sale.total)) : 0),
            lastSaleId: saleRef.id,
            lastReturnSaleId: saleRef.id,
            updatedAt: now,
            updatedBy: uid
          });
        }
        // ح-3: مجاميع الوردية تُعكس فقط وهي مفتوحة — وردية مغلقة
        // مجمّدة لا تُمس (تعديلها مرفوض بالقواعد للكاشير أصلًا).
        // بدل اختفاء المال المُرجع من حساب كل الورديات، يُسجَّل
        // قيد مردود returnAdjustments داخل المعاملة نفسها كلما لم
        // تُعكس مجاميع وردية: مغلقة، أو غائبة، أو بلا وردية. القيد
        // يحمل مبالغ الفاتورة نفسها وورديتها الأصلية فيظهر في
        // التقرير الدوري وعلى ورديته — بلا خصم مكرر من الإيراد
        // (المرتجعة مستبعدة منه أصلًا).
        const shiftIsOpen = !!(shiftRef && shiftSnap && shiftSnap.exists
          && shiftSnap.data().status === 'open');
        const returnedAmounts = rulesPaymentAmounts(sale);
        let adjustmentRecorded = false;
        if (shiftIsOpen) {
          const shift = shiftSnap.data();
          const moneyBase = oldNumValue;
          const countBase = (value) => (Number.isInteger(value) && value >= 0 ? value : 0);
          tx.update(shiftRef, {
            totalSales: roundCents(moneyBase(shift.totalSales) - oldNumValue(sale.total)),
            cashSales: roundCents(moneyBase(shift.cashSales) - returnedAmounts.cash),
            cardSales: roundCents(moneyBase(shift.cardSales)
              - (oldNumValue(sale.total) - returnedAmounts.cash)),
            walletSales: roundCents(moneyBase(shift.walletSales) - returnedAmounts.wallet),
            deliveryFees: roundCents(moneyBase(shift.deliveryFees) - oldNumValue(sale.deliveryFee)),
            salesCount: Math.max(0, countBase(shift.salesCount) - 1),
            // شفاء يتيمة/بلا تاريخ عند لمسة الاسترجاع أيضًا.
            ...shiftHealPatch(shift, uid, Date.now()),
            deleted: false, // شفاء وردية قديمة بلا deleted (القواعد تشترطه)
            lastSaleId: saleRef.id,
            lastReturnSaleId: saleRef.id,
            updatedAt: now
          });
        } else {
          const shiftData = (shiftSnap && shiftSnap.exists) ? shiftSnap.data() : null;
          tx.set(collection('returnAdjustments').doc(`${saleRef.id}_return`), {
            saleId: saleRef.id,
            invoiceNo: legacyInvoiceNo(sale.invoiceNo),
            originalShiftId: sale.shiftId === undefined || sale.shiftId === null
              ? '' : String(sale.shiftId),
            // رقم وردية قديم غير صحيح (نصي/كسري) لا يُكتب كما هو
            // فيرفضه قيد القواعد ويقتل الاسترجاع كله.
            shiftNo: (shiftData && Number.isInteger(shiftData.shiftNo))
              ? shiftData.shiftNo : null,
            total: roundCents(oldNumValue(sale.total)),
            cash: roundCents(returnedAmounts.cash),
            card: roundCents(oldNumValue(sale.total) - returnedAmounts.cash),
            wallet: roundCents(returnedAmounts.wallet),
            deliveryFee: roundCents(oldNumValue(sale.deliveryFee)),
            salesCountDelta: -1,
            cashierId: String(sale.cashierId || ''),
            returnedBy: uid,
            status: 'recorded',
            createdAt: now
          });
          adjustmentRecorded = true;
        }
        tx.update(requestRef, { status: 'completed', completedAt: now });
        tx.set(collection('auditLog').doc(`${saleRef.id}_return`), {
          action: 'استرجاع فاتورة',
          targetType: 'sales',
          targetId: saleRef.id,
          invoiceNo: legacyInvoiceNo(sale.invoiceNo),
          total: sale.total,
          byUserId: uid,
          byUserName: String(actor.name || ''),
          details: { invoiceNo: legacyInvoiceNo(sale.invoiceNo), total: sale.total, customerId: returnCustomerId || null, skippedRestockProductIds },
          createdAt: now
        });
        return { status: 'completed', saleId: saleRef.id, adjustmentRecorded, shiftClosed: !shiftIsOpen };
      });
    } catch (err) {
      console.error('خطأ معالجة طلب الاسترجاع:', err);
      throw err;
    }
  }

  // حذف مستخدم نهائيًا من المتجر (سجل الموظف فقط).
  // الخطة المجانية (Spark) بدون دوال سحابية: لا يمكن حذف حساب Auth من
  // المتصفح — السجل يتحذف هنا، وحساب الدخول يبقى موجودًا ويُحذف يدويًا
  // من Firebase console لو لزم. بدون السجل، المستخدم لا يستطيع الدخول
  // للتطبيق أصلًا (فحص الموظف يرفضه). القواعد تسمح بالحذف للمدير فقط.
  async function adminDeleteUserAccount(targetUid) {
    try {
      await withTimeout(collection('users').doc(String(targetUid)).delete(), 30000,
        'انتهت مهلة حذف المستخدم — تحقق من الاتصال وحاول مرة أخرى');
      return { status: 'deleted', targetUid, authDeleted: false };
    } catch (err) {
      console.error('خطأ حذف المستخدم:', err);
      throw err;
    }
  }

  function withTimeout(promise, ms, label) {
    // مؤقّت من global: بعض بيئات الاختبار (vm) بلا setTimeout عارٍ.
    const setTimer = typeof global.setTimeout === 'function' ? global.setTimeout
      : (typeof setTimeout === 'function' ? setTimeout : null);
    const clearTimer = typeof global.clearTimeout === 'function' ? global.clearTimeout
      : (typeof clearTimeout === 'function' ? clearTimeout : () => {});
    if (!setTimer) return Promise.resolve(promise);
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).finally(() => clearTimer(timer)),
      new Promise((_resolve, reject) => {
        timer = setTimer(() => reject(new Error(label || 'انتهت مهلة العملية')), ms);
      })
    ]);
  }

  /* ===== تنظيف وتطبيع السجلات: سجل واحد محترف =====
     زر صريح للمدير في الإعدادات (بعد تنزيل نسخة JSON): يقرأ كل
     المجموعات كاملة، يكمل الحقول الناقصة ويظبط الأنواع بمخطط
     data-schema الموحد، ويكتب التصحيحات فقط دفعاتٍ بمهلة، بلا
     حذف أي سجل وبلا تغيير مبلغ/كمية حقيقية. قابل لإعادة التشغيل:
     التشغيل الثاني على سجل مطبَّع لا يكتب شيئًا. حركات المخزون
     وطلبات البيع/الاسترجاع وسجل المراجعة أرشيف ثابت لا يُمس. */
  async function normalizeAllRecords(options) {
    const onProgress = options && typeof options.onProgress === 'function'
      ? options.onProgress : () => {};
    if (!global.MatgarSchema) throw new Error('وحدة مخطط البيانات غير محملة');
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const userSnap = await withTimeout(collection('users').doc(uid).get(), 20000,
      'انتهت مهلة التحقق من حساب المدير');
    // 7: التطبيع المحلي وحده يحكم — بديل MatgarUtils الخام كان
    // يرفض مديرًا بدور قديم (manager) من التطبيع نفسه.
    const isAdmin = normalizeRole(userSnap.exists && userSnap.data().role) === 'admin';
    if (!isAdmin || !accountActive(userSnap.data())) {
      throw new Error('تنظيف وتطبيع السجلات للمدير فقط');
    }
    // التكلفة القديمة على المنتج ترحّل أولًا لمكانها السري، فلا
    // يبقى buyPrice على مستند يقرأه الكاشير بعد التطبيع.
    let costMigration = null;
    try { costMigration = await migrateProductCosts(); } catch (_e) { costMigration = null; }

    const docsByCollection = {};
    for (const { name, label } of global.MatgarSchema.COLLECTIONS) {
      onProgress(`جارٍ قراءة ${label}...`);
      docsByCollection[name] = await withTimeout(readCollection(name), 90000,
        `انتهت مهلة قراءة ${label} — تحقق من الاتصال وحاول مرة أخرى`);
    }
    const { report, patches } = global.MatgarSchema.normalizeAll(docsByCollection, {
      now: Date.now(), adminUid: uid
    });
    // عدّاد غائب أصلًا يُنشأ فوق أعلى رقم موجود، فلا يولد أول بيع
    // أو أول وردية بعد التطبيع على عدّاد مفقود.
    const counterIds = new Set((docsByCollection.invoiceCounters || []).map(doc => String(doc.id)));
    const maxInvoiceNo = (docsByCollection.sales || []).reduce(
      (max, sale) => Math.max(max, Math.floor(Number(sale.invoiceNo) || 0)), 0);
    // توحيد عدّاد الفواتير: settings.invoiceCounter نسخة مكررة
    // قديمة؛ يُرفع العدّاد الرئيسي فوقها أولًا ثم تُحذف في الختم
    // أسفل، فلا يبقى مصدران يتباعدان ولا يُعاد رقم تاريخي.
    let legacySettingsCounter = 0;
    let settingsReadOk = false;
    try {
      const settingsSnap = await withTimeout(collection('settings').doc('main').get(),
        20000, 'انتهت مهلة قراءة الإعدادات');
      settingsReadOk = true;
      if (settingsSnap.exists) {
        legacySettingsCounter = Math.max(0,
          Math.ceil(numberOrZero(settingsSnap.data().invoiceCounter))); // 19
      }
    } catch (_e) { legacySettingsCounter = 0; }
    if (legacySettingsCounter > 0) {
      const mainCounter = (docsByCollection.invoiceCounters || [])
        .find(doc => String(doc.id) === 'main');
      const rawNext = mainCounter ? numberOrZero(mainCounter.nextInvoiceNo) : 0;
      const targetNext = Math.max(Math.ceil(rawNext), legacySettingsCounter,
        maxInvoiceNo + 1, 1000);
      if (mainCounter && targetNext > rawNext) {
        // دمج في رقعة موجودة لنفس المستند بدل رقعتين في دفعة
        // واحدة وحساب التغيير مرتين في التقرير.
        const existing = patches.find(entry => entry.collection === 'invoiceCounters'
          && entry.id === 'main');
        if (existing) {
          existing.patch.nextInvoiceNo = targetNext;
          if (!existing.fields.includes('nextInvoiceNo')) {
            existing.fields.push('nextInvoiceNo');
          }
        } else {
          patches.push({ collection: 'invoiceCounters', id: 'main',
            patch: { nextInvoiceNo: targetNext }, fields: ['nextInvoiceNo'] });
          report.collections.invoiceCounters.changed += 1;
          report.totalChanged += 1;
        }
      }
    }
    const maxShiftNo = (docsByCollection.shifts || []).reduce(
      (max, shift) => Math.max(max, Math.floor(Number(shift.shiftNo) || 0)), 0);
    if (!counterIds.has('main')) {
      patches.push({ collection: 'invoiceCounters', id: 'main', create: true,
        patch: { nextInvoiceNo: Math.max(maxInvoiceNo + 1, legacySettingsCounter, 1000), lastCashierId: uid, lastSaleId: '' },
        fields: ['nextInvoiceNo', 'lastCashierId', 'lastSaleId'] });
      report.collections.invoiceCounters.changed += 1;
      report.totalChanged += 1;
    }
    if (!counterIds.has('shift')) {
      patches.push({ collection: 'invoiceCounters', id: 'shift', create: true,
        patch: { nextShiftNo: Math.max(maxShiftNo + 1, 1), lastCashierId: uid, lastShiftId: '' },
        fields: ['nextShiftNo', 'lastCashierId', 'lastShiftId'] });
      report.collections.invoiceCounters.changed += 1;
      report.totalChanged += 1;
    }
    // سجل المدير نفسه: دوره لا يُمس بالتطبيع أبدًا (القواعد تمنع
    // تغييره ذاتيًا أصلًا، ولا نخاطر بقفل المتجر).
    const writable = patches.map(entry => {
      if (entry.collection === 'users' && entry.id === uid && 'role' in entry.patch) {
        const patch = { ...entry.patch };
        delete patch.role;
        return { ...entry, patch, fields: entry.fields.filter(field => field !== 'role') };
      }
      return entry;
    }).filter(entry => entry.fields.length > 0);

    const timestampFields = new Set(['createdAt', 'updatedAt', 'lastOrderAt']);
    const convertPatch = patch => {
      const out = {};
      Object.entries(patch).forEach(([field, value]) => {
        if (value === global.MatgarSchema.DELETE_FIELD) {
          out[field] = global.firebase.firestore.FieldValue.delete();
        } else if (timestampFields.has(field) && typeof value === 'number' && value > 0) {
          out[field] = timestampFromMillis(value);
        } else {
          out[field] = value;
        }
      });
      return out;
    };
    let written = 0;
    for (let start = 0; start < writable.length; start += 400) {
      const slice = writable.slice(start, start + 400);
      onProgress(`جارٍ كتابة التصحيحات ${Math.min(start + slice.length, writable.length)} من ${writable.length}...`);
      const batch = db().batch();
      slice.forEach(entry => {
        const ref = collection(entry.collection).doc(entry.id);
        if (entry.create) batch.set(ref, convertPatch(entry.patch), { merge: true });
        else batch.update(ref, convertPatch(entry.patch));
      });
      await withTimeout(batch.commit(), 90000,
        'انتهت مهلة كتابة التصحيحات — قد تكون دفعة سابقة وصلت؛ أعد التشغيل فهو آمن ولا يكرر شيئًا');
      written += slice.length;
    }
    // ختم إصدار المخطط على الإعدادات: دليل أن السجل موحد، ومتى.
    const schemaStamp = {
      schemaVersion: global.MatgarSchema.SCHEMA_VERSION,
      recordsNormalizedAt: Date.now()
    };
    if (global.firebase && global.firebase.firestore
        && global.firebase.firestore.FieldValue) {
      LOYALTY_SETTING_KEYS.forEach(key => {
        schemaStamp[key] = global.firebase.firestore.FieldValue.delete();
      });
      // العدّاد المكرر يُحذف بعد رفع الرئيسي فوقه أعلاه — وفقط
      // إن نجحت قراءة الإعدادات، وإلا قد نضيع حدًا أدنى تاريخيًا.
      if (settingsReadOk) {
        schemaStamp.invoiceCounter = global.firebase.firestore.FieldValue.delete();
      }
    }
    await withTimeout(collection('settings').doc('main').set(
      schemaStamp, { merge: true }), 30000, 'انتهت مهلة ختم إصدار المخطط');
    // قيد مراجعة واحد فقط وبنية موحدة (details خريطة ككل القيود):
    // كتابة ثانية من الواجهة وأخرى هنا بـ details نصية أنتجتا حيًا
    // قيدين لنفس العملية إحداهما مشوهة — الواجهة لا تكتب بعد الآن.
    try {
      await collection('auditLog').add({
        byUserId: uid,
        byUserName: String((userSnap.exists && userSnap.data().name) || ''),
        action: 'تنظيف وتطبيع السجلات',
        targetType: 'settings',
        details: {
          totalDocs: report.totalDocs,
          written,
          totalUnfixable: report.totalUnfixable
        },
        createdAt: serverTimestamp()
      });
    } catch (_e) { /* سجل المراجعة أفضل جهد — التطبيع نفسه تم */ }
    return { ...report, written, costMigration };
  }

  global.MatgarCollections = Object.freeze({
    collection,
    readCollection,
    readState,
    writeState,
    subscribeCollection,
    subscribeWindowedCollection,
    subscribeProducts,
    fetchSalesBetween,
    fetchExpensesBetween,
    fetchShiftsBetween,
    estimateHistoryFetch,
    fetchFullHistory,
    fetchMovesWindow: readMovesWindow,
    historyWindowStart,
    HISTORY_WINDOW_DAYS,
    SALES_HISTORY_LIMIT,
    MOVES_HISTORY_LIMIT,
    LARGE_HISTORY_FETCH_THRESHOLD,
    subscribeUser,
    relinkUserRecord,
    reserveUsername,
    backfillUsernameReservations,
    releaseUsername,
    bootstrapFirstAdmin,
    readOwnShifts,
    readShiftExpenses,
    readReturnAdjustmentsFresh,
    readShiftById,
    readShiftSales,
    updateOwnUserFields,
    openShift,
    closeShift,
    restoreBackup,
    createSaleRequest,
    processSaleRequest,
    claimParkedOrder,
    releaseParkedClaim,
    createReturnRequest,
    processReturnRequest,
    createStockMove,
    recordStockMove,
    migrateProductCosts,
    saveProductCost,
    savePurchaseOrder,
    receivePurchaseOrder,
    createStockCount,
    confirmStockCount,
    bulkSave,
    bulkSaveMany,
    deleteProduct,
    getProduct,
    cleanupLegacyPasswordHashes,
    adminDeleteUserAccount,
    subscribeOwnSales,
    subscribeOperationalSales,
    updateSaleKitchenStatus,
    getCustomerByPhone,
    saveCustomer,
    listCustomers,
    deleteCustomer,
    archiveCustomer,
    restoreCustomer,
    createLedgerMove,
    listLedgerMoves,
    listCustomerSales,
    updateDeliveryStatus,
    customerPhoneKey,
    oldNumValue,
    normalizeAllRecords
  });
}(window));
