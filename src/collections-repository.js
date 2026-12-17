/* واجهة العميل للهيكل الجديد؛ كل عنصر يُحفظ كمستند مستقل داخل stores/{storeId}. */
(function (global) {
  'use strict';

  const queryStore = global.location && typeof global.location.search === 'string'
    ? new URLSearchParams(global.location.search).get('store')
    : '';
  const STORE_ID = String(global.__MATGAR_STORE_ID__ || queryStore || 'main').trim() || 'main';
  const TIMEOUT_MS = 30000;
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
  function timestampMillis(value) {
    if (!value) return 0;
    if (typeof value === 'number') return value;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    return 0;
  }

  function withDate(item) {
    if (!item || typeof item !== 'object') return item;
    const date = Number(item.date || 0) || timestampMillis(item.createdAt);
    return date ? { ...item, date } : item;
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

  // اسم المجموعة في Firestore مقابل اسمها في حالة التطبيق.
  function collectionNameFor(name) {
    return name === 'moves' ? 'stockMoves' : name === 'parked' ? 'parkedOrders' : name;
  }
  function stateNameFor(collectionName) {
    return collectionName === 'stockMoves' ? 'moves' : collectionName === 'parkedOrders' ? 'parked' : collectionName;
  }

  // تحويل عنصر من حالة التطبيق إلى مستند Firestore (نفس التحويل القديم).
  function entryFor(name, item, index) {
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
    return { id, data };
  }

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
      await batch.commit();
    }
  }

  async function readCollection(name) {
    const snapshot = await collection(name).get();
    return snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
  }

  // قراءة بفلتر — للكاشير: مبيعاته هو فقط (القواعد تمنع قراءة مبيعات غيره).
  async function readFiltered(name, field, op, value) {
    const snapshot = await collection(name).where(field, op, value).get();
    return snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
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
      .filter(item => Number(item.date || 0) >= startMs);
    const sliced = sorted.slice(0, limit);
    const loadedFromMs = sliced.length
      ? Number(sliced[sliced.length - 1].date || startMs)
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
    return currentUser && currentUser.role === 'cashier'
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
    const isCashier = !!(currentUser && currentUser.role === 'cashier');
    try {
      const snapshots = await Promise.all(
        salesHistoryQueries(currentUser, startMs, Infinity, SALES_HISTORY_LIMIT + 1)
          .map(query => query.get()));
      return historyResult(
        mergeById(...snapshots.map(docsFromSnapshot)),
        SALES_HISTORY_LIMIT,
        startMs,
        snapshots.some(snapshot => snapshot.size > SALES_HISTORY_LIMIT));
    } catch (err) {
      if (!isCashier || !isIndexError(err)) throw err;
      const own = await readFiltered('sales', 'cashierId', '==', String(currentUser.id));
      return historyResult(own, SALES_HISTORY_LIMIT, startMs, false);
    }
  }

  // حركات مخزون داخل النافذة وبسقف عددي — نفس منطق createdAt/date.
  async function readMovesWindowDetailed(startMs) {
    const snapshots = await Promise.all(
      movesHistoryQueries(startMs, Infinity, MOVES_HISTORY_LIMIT + 1)
        .map(query => query.get()));
    return historyResult(
      mergeById(...snapshots.map(docsFromSnapshot)),
      MOVES_HISTORY_LIMIT,
      startMs,
      snapshots.some(snapshot => snapshot.size > MOVES_HISTORY_LIMIT));
  }

  async function readMovesWindow(startMs) {
    return (await readMovesWindowDetailed(startMs)).items;
  }

  // مبيعات الوردية المفتوحة وحدها مهما كان عمرها، حتى يبقى حساب نقدها
  // صحيحًا دون تمديد نافذة القراءة كلها لبدايتها (وردية منسية منذ شهور
  // كانت ستسحب مبيعات الشهور كلها). للكاشير فهرس مركب cashierId+shiftId
  // مع بديل قراءة مبيعاته وتصفيتها إن لم يُبنَ بعد.
  async function readOpenShiftSales(currentUser, shifts) {
    const openShifts = (Array.isArray(shifts) ? shifts : [])
      .filter(shift => shift.deleted !== true && shift.status === 'open'
        && (!currentUser || String(shift.openedById || '') === String(currentUser.id)));
    if (!openShifts.length) return [];
    const isCashier = !!(currentUser && currentUser.role === 'cashier');
    const lists = await Promise.all(openShifts.map(async shift => {
      if (!isCashier) {
        const snapshot = await collection('sales').where('shiftId', '==', String(shift.id)).get();
        return snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      }
      try {
        const snapshot = await collection('sales')
          .where('cashierId', '==', String(currentUser.id))
          .where('shiftId', '==', String(shift.id))
          .get();
        return snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
      } catch (err) {
        if (!isIndexError(err)) throw err;
        const own = await readFiltered('sales', 'cashierId', '==', String(currentUser.id));
        return own.filter(item => String(item.shiftId || '') === String(shift.id));
      }
    }));
    return mergeById(...lists);
  }

  // طلبات مطبخ غير مسلّمة مهما كان عمرها (للمدير): طلب قديم لم يُسلَّم لا
  // يجب أن يختفي من الشاشة لمجرد خروجه من النافذة. الأحدث أولًا وبحد 200
  // حتى لا يبتلع تراكم قديم ضخم الحصة؛ طلب اليوم داخل النافذة أصلًا فيظهر
  // حتى لو لم يُبنَ الفهرس المركب (kitchenStatus + createdAt) بعد.
  async function readKitchenPending() {
    try {
      const snapshot = await collection('sales')
        .where('kitchenStatus', 'in', ['new', 'preparing', 'ready'])
        .orderBy('createdAt', 'desc')
        .limit(200)
        .get();
      return snapshot.docs.map(item => ({ ...item.data(), id: item.id }));
    } catch (err) {
      if (isIndexError(err)) return [];
      throw err;
    }
  }

  // جلب فترة محددة عند الطلب فقط (تقرير أسبوع/شهر/الكل عند حجم كبير، أو
  // نسخة كاملة): بلا سقف عددي لأن المستخدم وافق بعد تحذير الحصة، لكن
  // مقيد بالفترة المطلوبة بدل قراءة ما هو محمّل أصلًا مرة أخرى.
  async function fetchSalesBetween(currentUser, startMs, beforeMs) {
    const fromMs = Math.max(0, Number(startMs) || 0);
    const untilMs = Number.isFinite(beforeMs) ? Number(beforeMs) : Infinity;
    const isCashier = !!(currentUser && currentUser.role === 'cashier');
    try {
      const snapshots = await Promise.all(
        salesHistoryQueries(currentUser, fromMs, untilMs, 0).map(query => query.get()));
      return sortByDateDesc(mergeById(...snapshots.map(docsFromSnapshot)))
        .filter(item => Number(item.date || 0) >= fromMs && Number(item.date || 0) < untilMs);
    } catch (err) {
      if (!isCashier || !isIndexError(err)) throw err;
      const own = await readFiltered('sales', 'cashierId', '==', String(currentUser.id));
      return sortByDateDesc(own)
        .filter(item => Number(item.date || 0) >= fromMs && Number(item.date || 0) < untilMs);
    }
  }

  async function fetchMovesBetween(startMs, beforeMs) {
    const fromMs = Math.max(0, Number(startMs) || 0);
    const untilMs = Number.isFinite(beforeMs) ? Number(beforeMs) : Infinity;
    const snapshots = await Promise.all(
      movesHistoryQueries(fromMs, untilMs, 0).map(query => query.get()));
    return sortByDateDesc(mergeById(...snapshots.map(docsFromSnapshot)))
      .filter(item => Number(item.date || 0) >= fromMs && Number(item.date || 0) < untilMs);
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
        // عدّ المجموعات كاملة للنسخة الاحتياطية، بما فيها أي مستند قديم
        // بلا createdAt ولا date.
        parts.push(await countQueries([salesBaseQuery(currentUser)]));
        parts.push(await countQueries([collection('stockMoves')]));
        parts.push(await countQueries([collection('expenses')]));
      } else if (opts.includeSales !== false) {
        parts.push(await countQueries(salesHistoryQueries(currentUser, startMs, beforeMs, 0)));
      }
      if (!opts.fullHistory && opts.includeMoves) {
        parts.push(await countQueries(movesHistoryQueries(startMs, beforeMs, 0)));
      }
      if (!opts.fullHistory && opts.includeExpenses) {
        parts.push(await countQueries([collection('expenses')]));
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

  // التاريخ الأقدم من حد معين عند الطلب (توافق مع المستدعين القدامى).
  async function fetchOlderHistory(currentUser, beforeMs) {
    const [sales, moves] = await Promise.all([
      fetchSalesBetween(currentUser, 0, beforeMs),
      fetchMovesBetween(0, beforeMs)
    ]);
    return { sales, moves };
  }

  // التاريخ الكامل عند الطلب للنسخ الاحتياطي فقط — النسخة يجب أن تكون
  // كاملة لا نافذة 90 يومًا، وثمن قراءتها الكاملة يُدفع مرة عند إنشائها
  // بطلب صريح من المدير وبعد تحذير الحصة، لا عند كل دخول.
  async function fetchFullHistory(currentUser) {
    const isCashier = !!(currentUser && currentUser.role === 'cashier');
    const [sales, moves, expenses] = await Promise.all([
      isCashier
        ? readFiltered('sales', 'cashierId', '==', String(currentUser.id))
        : readCollection('sales'),
      readCollection('stockMoves'),
      readCollection('expenses')
    ]);
    return {
      sales: sortByDateDesc(sales),
      moves: sortByDateDesc(moves),
      expenses: expenses.filter(item => item.deleted !== true)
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
    const isCashier = !!(currentUser && currentUser.role === 'cashier');
    const usersPromise = isCashier
      ? collection('users').doc(String(currentUser.id)).get()
        .then(snap => (snap.exists ? [{ id: snap.id, ...snap.data() }] : []))
      : readCollection('users');
    const windowStart = historyWindowStart();
    // قراءات الدخول مسقوفة وبحسب الدور: الكاشير لا يقرأ المصروفات ولا
    // الموردين أصلًا، ووردياته وطلباته المعلقة هو فقط؛ المدير يقرأ
    // مصروفات النافذة وأحدث الورديات والطلبات المعلقة. التاريخ الأقدم
    // يصل عند الطلب للتقارير/النسخة الكاملة، فلا تنمو قراءة الدخول
    // بلا حد مع عمر المحل.
    const parkedPromise = isCashier
      ? collection('parkedOrders').where('createdById', '==', String(currentUser.id)).limit(200).get()
          .then(docsFromSnapshot)
      : collection('parkedOrders').limit(200).get().then(docsFromSnapshot);
    const expensesPromise = isCashier
      ? Promise.resolve([])
      : collection('expenses').where('date', '>=', windowStart).orderBy('date', 'desc').limit(3000).get()
          .then(docsFromSnapshot)
          .catch(err => {
            // مصروفات قديمة بلا date أو فهرس غير جاهز: لا نكسر الدخول،
            // لكن لا نقرأ التاريخ كله أيضًا.
            if (!isIndexError(err)) throw err;
            return collection('expenses').limit(3000).get().then(docsFromSnapshot);
          });
    const shiftsPromise = isCashier
      ? collection('shifts').where('openedById', '==', String(currentUser.id))
          .orderBy('openedAt', 'desc').limit(100).get().then(docsFromSnapshot)
          .catch(err => {
            if (!isIndexError(err)) throw err;
            return readFiltered('shifts', 'openedById', '==', String(currentUser.id));
          })
      : collection('shifts').orderBy('openedAt', 'desc').limit(300).get().then(docsFromSnapshot);
    const [products, categories, settings, users, suppliers, parkedOrders, expenses, shifts] = await Promise.all([
      readCollection('products'),
      readCollection('categories'),
      collection('settings').doc('main').get(),
      usersPromise,
      isCashier ? Promise.resolve([]) : readCollection('suppliers'),
      parkedPromise,
      expensesPromise,
      shiftsPromise
    ]);
    lastSettingsKeys = settings.exists ? Object.keys(settings.data() || {}) : [];
    // حركات المخزون لشاشة المكونات (مدير فقط)؛ الكاشير لا يحتاجها في
    // البيع/المتابعة/المطبخ، فلا يدفع كل جهاز كاشير 6000 قراءة عند الدخول.
    const emptyMoves = {
      items: [], limit: MOVES_HISTORY_LIMIT, truncated: false,
      loadedFromMs: windowStart, completeFromMs: windowStart
    };
    const [salesHistory, movesHistory, kitchenPending] = await Promise.all([
      readSalesWindow(currentUser, windowStart),
      isCashier ? Promise.resolve(emptyMoves) : readMovesWindowDetailed(windowStart),
      isCashier ? Promise.resolve([]) : readKitchenPending()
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
      shift.deleted !== true && shift.status === 'open'
      && (!currentUser || String(shift.openedById || '') === String(currentUser.id))
      && (Number(shift.openedAt || 0) < salesHistory.completeFromMs
        || (Number(shift.salesCount || 0) > 0
          && (loadedShiftCounts.get(String(shift.id)) || 0) < Number(shift.salesCount || 0))));
    const openShiftSales = shiftsNeedingSales.length
      ? await readOpenShiftSales(currentUser, shiftsNeedingSales)
      : [];
    const sales = mergeById(salesHistory.items, kitchenPending, openShiftSales);
    const result = {
      historyWindowStart: windowStart,
      salesWindowStart: windowStart,
      salesHistoryLimit: SALES_HISTORY_LIMIT,
      movesHistoryLimit: MOVES_HISTORY_LIMIT,
      salesHistoryTruncated: salesHistory.truncated,
      movesHistoryTruncated: movesHistory.truncated,
      salesLoadedFromMs: salesHistory.loadedFromMs,
      movesLoadedFromMs: movesHistory.loadedFromMs,
      salesHistoryCompleteFromMs: salesHistory.completeFromMs,
      movesHistoryCompleteFromMs: movesHistory.completeFromMs,
      products: products.filter(item => item.deleted !== true),
      // المحذوفة تُقرأ من نفس القراءة (بلا قراءة إضافية) لكن في قائمة
      // منفصلة للسلة فقط، فلا تظهر في البيع أو التقارير أو المنيو.
      deletedProducts: products.filter(item => item.deleted === true)
        .sort((a, b) => Number(b.deletedAt || 0) - Number(a.deletedAt || 0)),
      sales: sortByDateDesc(sales),
      moves: sortByDateDesc(movesHistory.items),
      categories: categories.filter(item => item.deleted !== true).map(item => String(item.name || '')).filter(Boolean),
      settings: settings.exists ? settings.data() : {},
      // أي مستخدم قديم من غير حقل active يُعامل كنشط (active: true) — الحقل ده
      // إلزامي عند السيرفر (assertActiveStaff)، والمستخدمون المهاجرون من storeData
      // اتنقلوا من غيره. قيمة false الصريحة محفوظة زي ما هي (إيقاف متعمَّد).
      users: users.filter(item => item.deleted !== true).map(item => ({ ...item, active: item.active !== false })),
      suppliers: suppliers.filter(item => item.deleted !== true).map(item => typeof item === 'string' ? { name: item } : item),
      parked: parkedOrders.filter(item => item.deleted !== true),
      expenses: expenses.filter(item => item.deleted !== true),
      // الورديات تُقرأ مثل باقي المجموعات — بدونها تختفي الوردية المفتوحة
      // عند تحديث الصفحة ولا تُغلق، وتفقد المبيعات ارتباطها بها.
      shifts: shifts.filter(item => item.deleted !== true)
        .sort((a, b) => Number(b.openedAt || 0) - Number(a.openedAt || 0))
    };
    // بذر لقطات الحفظ التفاضلي بما هو موجود فعلًا في Firestore الآن.
    // لقطتا sales/moves نافذتان فقط، وهذا آمن: الحفظ لا يحذف ناعمًا منهما
    // (ليستا في SOFT_DELETE_ON_REMOVE) فالمستندات الأقدم لا تُمس.
    ['products', 'sales', 'moves', 'categories', 'users', 'suppliers', 'parked', 'expenses', 'shifts']
      .forEach(name => seedSnapshot(name, result[name]));
    return result;
  }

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
      const data = value && typeof value === 'object' ? value : {};
      const removed = global.MatgarUtils && global.MatgarUtils.settingsRemovedKeys
        ? global.MatgarUtils.settingsRemovedKeys(lastSettingsKeys, data) : [];
      const ref = collection('settings').doc('main');
      if (removed.length && global.firebase && global.firebase.firestore
        && global.firebase.firestore.FieldValue) {
        // حذف فعلي للحقول المحذوفة محليًا (الشعار مثلًا): merge وحده
        // لا يحذف، فكان الشعار المحذوف يعود بعد إعادة التحميل.
        const patch = { ...data };
        removed.forEach((key) => { patch[key] = global.firebase.firestore.FieldValue.delete(); });
        try { await ref.update(patch); }
        catch (error) {
          if (error && error.code === 'not-found') await ref.set(data);
          else throw error;
        }
      } else {
        await ref.set(data, { merge: true });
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
        ops.push({ ref: collection(collectionNameFor(name)).doc(entry.id), data: entry.data });
      }
    });
    if (SOFT_DELETE_ON_REMOVE.has(name)) {
      previous.forEach((_print, id) => {
        if (!next.has(id)) {
          ops.push({ ref: collection(collectionNameFor(name)).doc(id), data: { deleted: true } });
        }
      });
    }
    await commitSets(ops);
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
      if (!userSnap.exists || userSnap.data().role !== 'admin' || userSnap.data().active !== true) {
        throw new Error('حركة المخزون اليدوية للمدير فقط');
      }
      if (!productSnap.exists || productSnap.data().deleted === true) {
        throw new Error('المنتج غير موجود');
      }
      const product = productSnap.data();
      const liveQty = numberOrZero(product.qty);
      const newQty = type === 'in' ? liveQty + moveQty : liveQty - moveQty;
      if (newQty < 0) throw new Error('المخزون غير كافٍ');
      const now = serverTimestamp();
      tx.update(productRef, {
        qty: newQty,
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

  // حفظ مجموعة مستندات محددة فقط (لا إعادة كتابة المجموعة كاملة) —
  // للاستيراد الجماعي: المنتجات والفئات المستوردة فقط.
  async function bulkSave(name, items) {
    const entries = (Array.isArray(items) ? items : []).map((item, index) => entryFor(name, item, index));
    if (!entries.length) return true;
    await commitSets(entries.map(entry => ({
      ref: collection(collectionNameFor(name)).doc(entry.id),
      data: entry.data
    })));
    // تحديث لقطة الحفظ التفاضلي حتى لا يعيد save() التالي كتابة المستورد.
    const snapshot = lastWritten.get(name) || new Map();
    entries.forEach(entry => snapshot.set(entry.id, fingerprint(entry.data)));
    lastWritten.set(name, snapshot);
    return true;
  }

  function subscribeCollection(name, onChange, onError) {
    return collection(name).onSnapshot(snapshot => {
      const items = snapshot.docs.map(item => withDate({ ...item.data(), id: item.id }));
      // اللقطة تتبع ما في Firestore فعلًا — تغيير جهاز آخر لا يُعاد كتابته
      // عند أول حفظ محلي، ولا تُمسح كمية نقصت ببيع على جهاز ثانٍ.
      seedSnapshot(stateNameFor(name), items.filter(item => item.deleted !== true));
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
      seedSnapshot(stateNameFor(name), items.filter(item => item.deleted !== true));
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
            .filter(item => Number(item.date || 0) >= windowStart);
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

  // تحديث حالة المطبخ فقط — القواعد تسمح للموظف بتغيير حقول المطبخ فقط على الفاتورة.
  async function updateSaleKitchenStatus(saleId, patch) {
    const allowed = {};
    if (patch.kitchenStatus !== undefined) allowed.kitchenStatus = patch.kitchenStatus;
    if (patch.kitchenUpdatedAt !== undefined) allowed.kitchenUpdatedAt = patch.kitchenUpdatedAt;
    if (patch.kitchenCreatedAt !== undefined) allowed.kitchenCreatedAt = patch.kitchenCreatedAt;
    await collection('sales').doc(String(saleId)).update(allowed);
    return true;
  }

  function subscribeProducts(onChange, onError) {
    return subscribeCollection('products', items => {
      const visible = items.filter(item => item.deleted !== true)
        .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'));
      const deleted = items.filter(item => item.deleted === true)
        .sort((a, b) => Number(b.deletedAt || 0) - Number(a.deletedAt || 0));
      onChange(visible, deleted);
    }, onError);
  }

  // حذف نهائي لصنف من سلة المحذوفات — حذف المستند نفسه (القواعد للمدير
  // فقط)، لا مجرد إزالته من حالة التطبيق فيعود عند إعادة التحميل.
  async function deleteProduct(productId) {
    const id = String(productId || '');
    if (!id) throw new Error('معرّف الصنف غير موجود');
    await collection('products').doc(id).delete();
    const snapshot = lastWritten.get('products');
    if (snapshot) snapshot.delete(id);
    return true;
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
      if (!hasLegacyPassword(user) || !user.id) return;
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
            // مستندات قديمة قد تفتقد active الذي تشترطه القواعد عند
            // التحديث — نطبّعه مع الحفاظ على الإيقاف المتعمد.
            active: user.active !== false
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
      await batch.commit();
    }
    if (ops.length) {
      const removed = new Set(removedDuplicateIds);
      seedSnapshot('users', list.filter(user => !removed.has(String(user.id))));
    }
    return { cleanedIds, removedDuplicateIds };
  }

  function subscribeUser(uid, onChange, onError) {
    return collection('users').doc(String(uid)).onSnapshot(snap => {
      onChange(snap.exists ? { id: snap.id, ...snap.data() } : null);
    }, onError);
  }

  // ربط سجل مستخدم بحساب Auth جديد في دفعة ذرية واحدة: إنشاء السجل
  // الجديد وحذف القديم ينجحان معًا أو يفشلان معًا. الترتيب القديم
  // (حذف ثم حفظ تفاضلي) كان قد يفقد السجل نهائيًا عند فشل الحفظ لأن
  // لقطة lastWritten ترى البصمة مطابقة فلا تكتب الاسترجاع.
  async function relinkUserRecord(oldId, newUser) {
    const clean = { ...newUser };
    delete clean.password;
    delete clean.passwordHash;
    const newId = String(clean.id || '');
    if (!newId) throw new Error('معرّف المستخدم الجديد غير موجود');
    const batch = db().batch();
    batch.set(collection('users').doc(newId), clean, { merge: false });
    if (oldId && String(oldId) !== newId) {
      batch.delete(collection('users').doc(String(oldId)));
    }
    await batch.commit();
    const verify = await collection('users').doc(newId).get();
    if (!verify.exists) throw new Error('تعذر التحقق من حفظ سجل المستخدم');
    const snapshot = lastWritten.get('users') || new Map();
    if (oldId) snapshot.delete(String(oldId));
    snapshot.set(newId, fingerprint(entryFor('users', clean, 0).data));
    lastWritten.set('users', snapshot);
    return { id: newId, ...verify.data() };
  }

  // إعداد أول مدير: سجل المستخدم وعلامة الإعداد في دفعة واحدة تتحقق
  // منها القواعد بـ getAfter. بلا العلامة كان إنشاء أول سجل مستحيلًا
  // لأن القواعد تشترط مديرًا قائمًا، وبها لا يمكن تكرار الإعداد.
  async function bootstrapFirstAdmin(user) {
    const clean = { ...user, role: 'admin', active: true };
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
      currency: 'ج.م',
      invoiceCounter: 1000
    }, { merge: true });
    batch.set(collection('invoiceCounters').doc('main'), {
      nextInvoiceNo: 1000,
      lastSaleId: '',
      lastCashierId: uid,
      updatedAt: serverTimestamp()
    }, { merge: false });
    batch.set(collection('invoiceCounters').doc('shift'), {
      nextShiftNo: 1,
      lastShiftId: '',
      lastCashierId: uid,
      updatedAt: serverTimestamp()
    }, { merge: false });
    await batch.commit();
    const verify = await collection('users').doc(uid).get();
    if (!verify.exists) throw new Error('تعذر التحقق من إنشاء حساب المدير');
    seedSnapshot('users', [{ id: uid, ...verify.data() }]);
    return { id: uid, ...verify.data() };
  }

  function deterministicDocId(value) {
    return String(value || '').replace(/\//g, '_').slice(0, 500);
  }

  // فتح/إغلاق وردية بمعاملة ومؤشر على سجل المستخدم: جهازان لا يفتحان
  // ورديتين لنفس الكاشير، ورقم الوردية من عدّاد ذري لا من طول القائمة.
  async function openShift(shift) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    const shiftId = String(shift.id || createId());
    return db().runTransaction(async tx => {
      const userRef = collection('users').doc(uid);
      const counterRef = collection('invoiceCounters').doc('shift');
      const userSnap = await tx.get(userRef);
      const counterSnap = await tx.get(counterRef);
      if (!userSnap.exists || userSnap.data().active !== true) throw new Error('الحساب غير مفعّل');
      const activeShiftId = String(userSnap.data().activeShiftId || '');
      if (activeShiftId) {
        const activeSnap = await tx.get(collection('shifts').doc(activeShiftId));
        if (activeSnap.exists && activeSnap.data().status === 'open') {
          throw new Error('توجد وردية مفتوحة بالفعل لهذا المستخدم');
        }
      }
      const shiftNo = counterSnap.exists
        ? Math.max(1, Math.floor(numberOrZero(counterSnap.data().nextShiftNo) || 1))
        : Math.max(1, Math.floor(numberOrZero(shift.shiftNo) || 1));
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
      const snapshot = lastWritten.get('shifts') || new Map();
      snapshot.set(shiftId, fingerprint(entryFor('shifts', record, 0).data));
      lastWritten.set('shifts', snapshot);
      return record;
    });
  }

  async function closeShift(shiftId, patch) {
    const uid = currentUid();
    if (!uid) throw new Error('يجب تسجيل الدخول أولًا');
    return db().runTransaction(async tx => {
      const userRef = collection('users').doc(uid);
      const shiftRef = collection('shifts').doc(String(shiftId));
      const userSnap = await tx.get(userRef);
      const shiftSnap = await tx.get(shiftRef);
      if (!userSnap.exists || userSnap.data().active !== true) throw new Error('الحساب غير مفعّل');
      if (!shiftSnap.exists) throw new Error('الوردية غير موجودة');
      const shift = shiftSnap.data();
      const isAdmin = userSnap.data().role === 'admin';
      if (!isAdmin && String(shift.openedById || '') !== uid) throw new Error('لا يمكنك إغلاق وردية مستخدم آخر');
      if (shift.status !== 'open') throw new Error('الوردية مغلقة بالفعل');
      const closingCash = Math.max(0, numberOrZero(patch && patch.closingCash));
      const expectedCash = numberOrZero(patch && patch.expectedCash);
      const updated = {
        status: 'closed',
        closedAt: Number(patch && patch.closedAt) || Date.now(),
        closingCash,
        expectedCash,
        cashDifference: roundCents(closingCash - expectedCash),
        updatedAt: serverTimestamp()
      };
      tx.update(shiftRef, updated);
      if (String(userSnap.data().activeShiftId || '') === String(shiftId)) {
        tx.update(userRef, { activeShiftId: null });
      }
      const closed = { id: String(shiftId), ...shift, ...updated };
      const snapshot = lastWritten.get('shifts') || new Map();
      snapshot.set(String(shiftId), fingerprint(entryFor('shifts', closed, 0).data));
      lastWritten.set('shifts', snapshot);
      return closed;
    });
  }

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
    if (!uid || !currentUser || currentUser.role !== 'admin') {
      throw new Error('استعادة النسخة الاحتياطية للمدير فقط');
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('ملف النسخة غير صالح');
    if (data.schemaVersion !== undefined && ![1, 2].includes(Number(data.schemaVersion))) {
      throw new Error('إصدار النسخة الاحتياطية غير مدعوم');
    }
    const arrays = ['products', 'sales', 'moves', 'categories', 'suppliers', 'parked', 'expenses', 'shifts'];
    for (const key of arrays) {
      if (data[key] !== undefined && !Array.isArray(data[key])) throw new Error(`حقل ${key} في النسخة غير صالح`);
      if ((data[key] || []).length > 30000) throw new Error(`حقل ${key} أكبر من حد الاستعادة الآمن`);
    }
    if (!Array.isArray(data.products) || !Array.isArray(data.sales) || !Array.isArray(data.moves)) {
      throw new Error('النسخة ناقصة: المنتجات والمبيعات والحركات مطلوبة');
    }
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
      products: prepare(data.products, 'products', doc => {
        if (!String(doc.name || '').trim()) throw new Error('منتج بلا اسم في النسخة');
        doc.deleted = doc.deleted === true;
        doc.qty = Math.max(0, numberOrZero(doc.qty));
        doc.minQty = Math.max(0, numberOrZero(doc.minQty));
        doc.buyPrice = Math.max(0, numberOrZero(doc.buyPrice));
        doc.sellPrice = Math.max(0, numberOrZero(doc.sellPrice));
      }),
      sales: prepare(data.sales, 'sales', doc => {
        if (!Number.isInteger(Number(doc.invoiceNo)) || Number(doc.invoiceNo) < 1) throw new Error('فاتورة برقم غير صالح في النسخة');
        doc.invoiceNo = Number(doc.invoiceNo);
        if (!Array.isArray(doc.items)) throw new Error('فاتورة بلا أصناف في النسخة');
        doc.cashierId = String(doc.cashierId || uid);
        doc.returned = doc.returned === true;
        doc.total = numberOrZero(doc.total);
        doc.subtotal = numberOrZero(doc.subtotal ?? doc.total);
        doc.discount = Math.max(0, numberOrZero(doc.discount));
        doc.tax = Math.max(0, numberOrZero(doc.tax));
        doc.received = Math.max(0, numberOrZero(doc.received));
        if (!['نقدي', 'بطاقة', 'محفظة'].includes(doc.paymentMethod)) doc.paymentMethod = 'نقدي';
        if (!doc.createdAt) doc.createdAt = timestampFromMillis(Number(doc.date) || Date.now());
        if (!Number(doc.date)) doc.date = timestampMillis(doc.createdAt) || Date.now();
      }),
      stockMoves: prepare(data.moves, 'moves', doc => {
        if (!String(doc.productId || '')) throw new Error('حركة مخزون بلا منتج في النسخة');
        if (!['in', 'out'].includes(doc.type)) throw new Error('حركة مخزون بنوع غير صالح في النسخة');
        if (!(numberOrZero(doc.qty) > 0)) throw new Error('حركة مخزون بكمية غير صالحة في النسخة');
        doc.qty = numberOrZero(doc.qty);
        doc.source = ['sale', 'return', 'manual'].includes(doc.source) ? doc.source : 'manual';
        doc.saleId = String(doc.saleId || '');
        doc.byUserId = String(doc.byUserId || uid);
        if (!doc.createdAt) doc.createdAt = timestampFromMillis(Number(doc.date) || Date.now());
      }),
      categories: (data.categories || []).map((name, index) => ({
        id: normalizeCategoryId(name, index),
        data: { name: String(name || ''), deleted: false }
      })).filter(item => item.data.name),
      suppliers: prepare((data.suppliers || []).map(item => typeof item === 'string' ? { name: item } : item), 'suppliers', doc => {
        if (!String(doc.name || '').trim()) throw new Error('مورد بلا اسم في النسخة');
        doc.deleted = doc.deleted === true;
      }),
      parkedOrders: prepare(data.parked, 'parked', doc => {
        doc.deleted = doc.deleted === true;
        doc.items = Array.isArray(doc.items) ? doc.items : [];
        doc.createdById = String(doc.createdById || uid);
        doc.name = String(doc.name || 'طلب معلّق').slice(0, 200);
      }),
      expenses: prepare(data.expenses, 'expenses', doc => {
        doc.deleted = doc.deleted === true;
        doc.amount = Math.max(0, numberOrZero(doc.amount));
        doc.date = Number(doc.date) || timestampMillis(doc.createdAt) || Date.now();
      }),
      shifts: prepare(data.shifts, 'shifts', doc => {
        doc.deleted = doc.deleted === true;
        doc.status = doc.status === 'open' ? 'open' : 'closed';
        doc.openedById = String(doc.openedById || uid);
        doc.openedAt = Number(doc.openedAt) || Date.now();
      })
    };
    // أسماء فئات مكررة بعد التطبيع تُدمج بدل رفض النسخة كلها.
    prepared.categories = [...new Map(prepared.categories.map(item => [item.id, item])).values()];

    const targetNames = Object.keys(prepared);
    const existingIds = {};
    for (const name of targetNames) {
      const snap = await collection(name).get();
      existingIds[name] = new Set(snap.docs.map(doc => doc.id));
    }
    const counterRef = collection('invoiceCounters').doc('main');
    const counterSnap = await counterRef.get();
    const currentNext = counterSnap.exists ? numberOrZero(counterSnap.data().nextInvoiceNo) : 1000;
    const maxInvoice = prepared.sales.reduce((max, item) => Math.max(max, item.data.invoiceNo), 999);
    const backupCounter = numberOrZero(data.settings && data.settings.invoiceCounter);
    const nextInvoiceNo = Math.max(1000, currentNext, backupCounter, maxInvoice + 1);

    const writeOps = [];
    targetNames.forEach(name => prepared[name].forEach(item => {
      writeOps.push({ type: 'set', ref: collection(name).doc(item.id), data: item.data });
    }));
    const deleteOps = [];
    targetNames.forEach(name => {
      const keep = new Set(prepared[name].map(item => item.id));
      existingIds[name].forEach(id => {
        if (!keep.has(id)) deleteOps.push({ type: 'delete', ref: collection(name).doc(id) });
      });
    });
    const commitOps = async ops => {
      for (let start = 0; start < ops.length; start += 400) {
        const batch = db().batch();
        ops.slice(start, start + 400).forEach(op => {
          if (op.type === 'delete') batch.delete(op.ref);
          else batch.set(op.ref, op.data, { merge: false });
        });
        await batch.commit();
      }
    };
    await commitOps(writeOps);
    await commitOps(deleteOps);
    const settings = { ...(data.settings || {}) };
    delete settings.invoiceCounter;
    settings.taxRate = Math.min(100, Math.max(0, numberOrZero(settings.taxRate)));
    const settingsBatch = db().batch();
    settingsBatch.set(collection('settings').doc('main'), reviveBackupValue(settings), { merge: true });
    settingsBatch.set(counterRef, { nextInvoiceNo, updatedAt: serverTimestamp() }, { merge: true });
    await settingsBatch.commit();

    const counts = {};
    for (const name of targetNames) {
      const snap = await collection(name).get();
      counts[name] = snap.size;
      if (snap.size !== prepared[name].length) {
        throw new Error(`فشل التحقق بعد الاستعادة في ${name}: المتوقع ${prepared[name].length} والموجود ${snap.size}`);
      }
    }
    ['products', 'sales', 'moves', 'categories', 'suppliers', 'parked', 'expenses', 'shifts']
      .forEach(name => {
        const source = name === 'moves' ? prepared.stockMoves
          : name === 'parked' ? prepared.parkedOrders
          : prepared[name];
        seedSnapshot(name, source.map(item => ({ id: item.id, ...item.data })));
      });
    return { counts, nextInvoiceNo, usersRestored: false };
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
    await ref.set({
      ...payload,
      status: 'pending',
      createdAt: global.firebase.firestore.FieldValue.serverTimestamp()
    });
    return requestId;
  }

  function currentUid() {
    const auth = global.firebase && global.firebase.auth ? global.firebase.auth() : null;
    return auth && auth.currentUser ? auth.currentUser.uid : '';
  }

  function serverTimestamp() {
    return global.firebase.firestore.FieldValue.serverTimestamp();
  }

  function numberOrZero(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : 0;
  }

  function roundCents(value) {
    return Math.round(numberOrZero(value) * 100) / 100;
  }

  const MONEY_EPSILON = 0.01;

  // سعر سطر البيع من مستند المنتج نفسه (مصدر موثوق): سعر البيع الأساسي،
  // أو سعر الحجم المختار إن وجد، زائد أسعار الإضافات المختارة — كلها
  // تُطابَق بالاسم مع بيانات المنتج الحالية، فأي حجم/إضافة غير موجود
  // يرفض الطلب بدل حساب سعر خاطئ أو قبول سعر من العميل.
  function priceSaleLine(product, requested) {
    const sizes = Array.isArray(product.sizes) ? product.sizes : [];
    const modifiers = Array.isArray(product.modifiers) ? product.modifiers : [];
    let base = numberOrZero(product.sellPrice);
    const sizeName = String(requested.size || '').trim();
    let size = '';
    if (sizeName) {
      const match = sizes.find(s => String(s.name || '').trim() === sizeName);
      if (!match) throw new Error('الحجم المطلوب غير متاح لهذا الصنف: ' + String(product.name || ''));
      base = numberOrZero(match.price);
      size = String(match.name);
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
      extra += numberOrZero(match.price);
      validatedModifiers.push({ name: String(match.name), price: numberOrZero(match.price) });
    }
    return { unitPrice: roundCents(base + extra), size, modifiers: validatedModifiers };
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
    try {
      return await db().runTransaction(async (tx) => {
        const requestSnap = await tx.get(requestRef);
        if (!requestSnap.exists) throw new Error('طلب البيع غير موجود');
        const saleRequest = requestSnap.data();
        if (saleRequest.cashierId !== uid) throw new Error('طلب البيع لا يخص المستخدم الحالي');
        if (saleRequest.status === 'completed') {
          return { status: 'completed', saleId: saleRequest.saleId, invoiceNo: saleRequest.invoiceNo };
        }
        if (saleRequest.status !== 'pending') throw new Error('حالة طلب البيع غير صالحة');
        if (!Array.isArray(saleRequest.items) || saleRequest.items.length === 0) {
          throw new Error('لا توجد أصناف في الطلب');
        }

        const counterRef = collection('invoiceCounters').doc('main');
        const counterSnap = await tx.get(counterRef);
        const userRef = collection('users').doc(uid);
        const userSnap = await tx.get(userRef);
        if (!userSnap.exists || userSnap.data().active !== true) throw new Error('الحساب غير مفعّل');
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
          if (String(shiftSnap.data().openedById || '') !== uid && actor.role !== 'admin') {
            throw new Error('لا يمكن البيع على وردية مستخدم آخر');
          }
        } else if (actor.role !== 'admin') {
          throw new Error('افتح وردية أولًا قبل البيع');
        }
        const offlineSnapshot = saleRequest.offlineSnapshot && typeof saleRequest.offlineSnapshot === 'object'
          ? saleRequest.offlineSnapshot : null;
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
          const qty = Number(requested.qty);
          if (!Number.isInteger(qty) || qty <= 0) throw new Error('كمية المنتج غير صالحة');
          if (!requestedByProduct.has(productId)) requestedByProduct.set(productId, { totalQty: 0, lines: [] });
          const group = requestedByProduct.get(productId);
          group.totalQty += qty;
          group.lines.push({ requested, qty, index: saleRequest.items.indexOf(requested) });
        }
        const items = [];
        const stockDeductions = [];
        let subtotal = 0;
        for (const [productId, group] of requestedByProduct) {
          const productRef = collection('products').doc(productId);
          const productSnap = await tx.get(productRef);
          if (!productSnap.exists) throw new Error('أحد المنتجات غير موجود');
          const product = productSnap.data();
          if (product.deleted === true) throw new Error('أحد المنتجات محذوف');
          if (product.active === false) throw new Error('المنتج غير متاح للبيع: ' + String(product.name || ''));
          if (numberOrZero(product.qty) < group.totalQty) {
            throw new Error('المخزون غير كافٍ للمنتج: ' + String(product.name || ''));
          }
          stockDeductions.push({ ref: productRef, product, totalQty: group.totalQty });
          for (const { requested, qty, index } of group.lines) {
            const priced = priceSaleLine(product, requested);
            let unitPrice = priced.unitPrice;
            if (offlineSnapshot) {
              const frozen = snapshotLines.get(index);
              if (!frozen || String(frozen.productId || '') !== productId || Number(frozen.qty) !== qty) {
                throw new Error('لقطة البيع دون اتصال غير متطابقة مع الطلب');
              }
              // الفاتورة مدفوعة أصلًا: تُحفظ أسعار لحظة البيع حتى لو
              // تغيّر المنيو قبل المزامنة، ولا تُقتل بإعادة التسعير.
              unitPrice = roundCents(Math.max(0, numberOrZero(frozen.unitPrice)));
            }
            const lineDiscount = roundCents(Math.max(0, Math.min(numberOrZero(requested.lineDiscount), unitPrice * qty)));
            subtotal = roundCents(subtotal + (unitPrice * qty) - lineDiscount);
            items.push({ ref: productRef, product, qty, unitPrice, lineDiscount, size: priced.size, modifiers: priced.modifiers });
          }
        }

        const lineDiscountTotal = roundCents(items.reduce((sum, item) => sum + item.lineDiscount, 0));
        const discount = roundCents(Math.max(0, Math.min(numberOrZero(saleRequest.discount), subtotal)));
        if (actor.role !== 'admin' && lineDiscountTotal + discount > 0) {
          throw new Error('الخصم يحتاج صلاحية المدير');
        }
        const taxRate = offlineSnapshot
          ? Math.min(100, Math.max(0, numberOrZero(offlineSnapshot.taxRate)))
          : Math.min(100, Math.max(0, numberOrZero(settings.taxRate)));
        const tax = roundCents((subtotal - discount) * taxRate / 100);
        const total = roundCents(subtotal - discount + tax);
        if (Math.abs(numberOrZero(saleRequest.total) - total) > MONEY_EPSILON) {
          throw new Error('إجمالي الطلب لا يطابق الأسعار الحالية');
        }
        if (!['نقدي', 'بطاقة', 'محفظة'].includes(saleRequest.paymentMethod)) {
          throw new Error('طريقة الدفع غير صالحة');
        }
        const received = roundCents(saleRequest.received);
        if (!(received >= 0)) throw new Error('المبلغ المستلم غير صالح');
        if (saleRequest.paymentMethod === 'نقدي' && received < total) {
          throw new Error('المبلغ المستلم أقل من الإجمالي');
        }
        if (saleRequest.paymentMethod !== 'نقدي' && Math.abs(received - total) > MONEY_EPSILON) {
          throw new Error('مبلغ البطاقة/المحفظة يجب أن يساوي الإجمالي');
        }

        const invoiceNo = counterSnap.exists ? Math.max(1000, Math.floor(numberOrZero(counterSnap.data().nextInvoiceNo) || 1000)) : 1000;
        const now = serverTimestamp();
        const saleRef = collection('sales').doc(String(requestId));
        const soldAtMs = offlineSnapshot
          ? Math.min(Date.now(), Math.max(0, Number(offlineSnapshot.soldAtMs) || Date.now()))
          : Date.now();
        // بيانات الطاولة/الطلب تصل في طلب البيع لكنها لم تكن تُكتب في
        // مستند الفاتورة، فتختفي الطاولة المشغولة وملاحظات المطبخ بعد
        // إعادة التحميل. تُكتب هنا منقّاة، مع حالة مطبخ ابتدائية.
        const rawOrder = saleRequest.restaurantOrder && typeof saleRequest.restaurantOrder === 'object'
          ? saleRequest.restaurantOrder : {};
        const restaurantOrder = {
          orderType: ['dine_in', 'takeaway', 'delivery', 'pickup'].includes(rawOrder.orderType) ? rawOrder.orderType : 'dine_in',
          reference: String(rawOrder.reference || '').trim().slice(0, 100),
          note: String(rawOrder.note || '').trim().slice(0, 300)
        };
        const sale = {
          invoiceNo,
          cashierId: uid,
          cashierName: String(actor.name || saleRequest.cashierName || ''),
          saleRequestId: String(requestId),
          date: soldAtMs,
          soldAt: timestampFromMillis(soldAtMs),
          shiftId: saleRequest.shiftId ? String(saleRequest.shiftId) : null,
          items: items.map(item => ({
            productId: item.ref.id,
            nameSnapshot: String(item.product.name || ''),
            qty: item.qty,
            unitPrice: item.unitPrice,
            buyPrice: roundCents(item.product.buyPrice),
            lineDiscount: item.lineDiscount,
            size: item.size || '',
            modifiers: item.modifiers || []
          })),
          subtotal,
          discount,
          tax,
          total,
          paymentMethod: saleRequest.paymentMethod,
          received,
          change: saleRequest.paymentMethod === 'نقدي' ? roundCents(received - total) : 0,
          restaurantOrder,
          kitchenStatus: offlineSnapshot ? 'served' : 'new',
          kitchenCreatedAt: timestampFromMillis(soldAtMs),
          returned: false,
          createdAt: now
        };

        tx.set(saleRef, sale);
        tx.set(counterRef, { nextInvoiceNo: invoiceNo + 1, lastSaleId: saleRef.id, lastCashierId: uid, updatedAt: now }, { merge: true });
        if (shiftRef && shiftSnap) {
          const shift = shiftSnap.data();
          tx.update(shiftRef, {
            totalSales: roundCents(numberOrZero(shift.totalSales) + total),
            cashSales: roundCents(numberOrZero(shift.cashSales) + (saleRequest.paymentMethod === 'نقدي' ? total : 0)),
            cardSales: roundCents(numberOrZero(shift.cardSales) + (saleRequest.paymentMethod === 'نقدي' ? 0 : total)),
            salesCount: Math.max(0, Math.floor(numberOrZero(shift.salesCount))) + 1,
            lastSaleId: saleRef.id,
            updatedAt: now
          });
        }
        // خصم واحد وحركة مخزون واحدة لكل منتج بالكمية المجمّعة، فتتطابق
        // الكمية النهائية مع مجموع الحركات دائمًا.
        stockDeductions.forEach(deduction => {
          const moveId = `${saleRef.id}_${deduction.ref.id}`;
          tx.update(deduction.ref, {
            qty: numberOrZero(deduction.product.qty) - deduction.totalQty,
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
        tx.update(requestRef, { status: 'completed', saleId: saleRef.id, invoiceNo, completedAt: now });
        tx.set(collection('auditLog').doc(`${saleRef.id}_sale`), {
          action: 'بيع فاتورة',
          targetType: 'sales',
          targetId: saleRef.id,
          invoiceNo,
          total,
          byUserId: uid,
          byUserName: String(actor.name || saleRequest.cashierName || ''),
          details: { invoiceNo, total, shiftId: sale.shiftId },
          createdAt: now
        });

        return { status: 'completed', saleId: saleRef.id, invoiceNo };
      });
    } catch (err) {
      console.error('خطأ معالجة طلب البيع:', err);
      throw err;
    }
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
    await ref.set({
      ...payload,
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
    try {
      return await db().runTransaction(async (tx) => {
        const requestSnap = await tx.get(requestRef);
        if (!requestSnap.exists) throw new Error('طلب الاسترجاع غير موجود');
        const returnRequest = requestSnap.data();
        if (returnRequest.cashierId !== uid) throw new Error('طلب الاسترجاع لا يخص المستخدم الحالي');
        if (returnRequest.status === 'completed') return { status: 'completed', saleId: returnRequest.saleId };
        if (returnRequest.status !== 'pending') throw new Error('حالة طلب الاسترجاع غير صالحة');

        const saleRef = collection('sales').doc(String(returnRequest.saleId || ''));
        const saleSnap = await tx.get(saleRef);
        if (!saleSnap.exists) throw new Error('الفاتورة الأصلية غير موجودة');
        const sale = saleSnap.data();
        if (sale.returned === true) throw new Error('الفاتورة مرتجعة بالفعل');
        const userSnap = await tx.get(collection('users').doc(uid));
        if (!userSnap.exists || userSnap.data().active !== true) throw new Error('الحساب غير مفعّل');
        const actor = userSnap.data();
        if (actor.role !== 'admin' && String(sale.cashierId || '') !== uid) {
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
          soldQuantities.set(productId, (soldQuantities.get(productId) || 0) + Number(soldItem.qty || 0));
        }
        const requestedQuantities = new Map();
        for (const requestedItem of requestedItems) {
          const productId = String(requestedItem.productId || '');
          const qty = Number(requestedItem.qty);
          if (!productId || !Number.isInteger(qty) || qty <= 0) {
            throw new Error('بيانات الاسترجاع غير صالحة');
          }
          requestedQuantities.set(productId, (requestedQuantities.get(productId) || 0) + qty);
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
        const restocks = [];
        for (const [productId, qty] of requestedQuantities) {
          const productRef = collection('products').doc(productId);
          const productSnap = await tx.get(productRef);
          if (!productSnap.exists) throw new Error('منتج الاسترجاع غير موجود');
          restocks.push({ ref: productRef, product: productSnap.data(), qty });
        }
        restocks.forEach(restock => {
          const moveId = `${saleRef.id}_return_${restock.ref.id}`;
          tx.update(restock.ref, {
            qty: numberOrZero(restock.product.qty) + restock.qty,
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

        tx.update(saleRef, { returned: true, returnedAt: now, returnedBy: uid, returnRequestId: String(requestId) });
        if (shiftRef && shiftSnap && shiftSnap.exists && shiftSnap.data().status === 'open') {
          const shift = shiftSnap.data();
          tx.update(shiftRef, {
            totalSales: roundCents(numberOrZero(shift.totalSales) - numberOrZero(sale.total)),
            cashSales: roundCents(numberOrZero(shift.cashSales) - (sale.paymentMethod === 'نقدي' ? numberOrZero(sale.total) : 0)),
            cardSales: roundCents(numberOrZero(shift.cardSales) - (sale.paymentMethod === 'نقدي' ? 0 : numberOrZero(sale.total))),
            salesCount: Math.max(0, Math.floor(numberOrZero(shift.salesCount)) - 1),
            lastSaleId: saleRef.id,
            updatedAt: now
          });
        }
        tx.update(requestRef, { status: 'completed', completedAt: now });
        tx.set(collection('auditLog').doc(`${saleRef.id}_return`), {
          action: 'استرجاع فاتورة',
          targetType: 'sales',
          targetId: saleRef.id,
          invoiceNo: sale.invoiceNo,
          total: sale.total,
          byUserId: uid,
          details: { invoiceNo: sale.invoiceNo, total: sale.total },
          createdAt: now
        });
        return { status: 'completed', saleId: saleRef.id };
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
      await collection('users').doc(String(targetUid)).delete();
      return { status: 'deleted', targetUid, authDeleted: false };
    } catch (err) {
      console.error('خطأ حذف المستخدم:', err);
      throw err;
    }
  }

  // مسح بيانات التجربة نهائيًا من المتصفح (مدير فقط).
  // الخطة المجانية (Spark) بدون دوال سحابية: الحذف يتم مباشرة من المتصفح
  // على دفعات (400 عملية للدفعة الواحدة)، ثم يُصفَّر عدّاد الفواتير إلى
  // 1000 ويُسجَّل المسح في سجل التدقيق. المستخدمون والإعدادات (اسم المتجر
  // واللوجو) لا تُمس. القواعد تسمح بالحذف للمدير فقط.
  // ملاحظة: النموذج القديم storeData لا يمسحه التطبيق (القواعد تمنعه) —
  // يُحذف يدويًا من Firebase console.
  async function wipeTestData() {
    const wipeCollections = ['products', 'sales', 'stockMoves', 'categories', 'suppliers', 'expenses', 'shifts', 'parkedOrders', 'saleRequests', 'returnRequests', 'auditLog', 'backups'];
    const counts = {};
    try {
      for (const name of wipeCollections) {
        const snapshot = await collection(name).get();
        counts[name] = snapshot.size;
        let batch = db().batch();
        let ops = 0;
        for (const docSnap of snapshot.docs) {
          batch.delete(docSnap.ref);
          ops += 1;
          if (ops >= 400) {
            await batch.commit();
            batch = db().batch();
            ops = 0;
          }
        }
        if (ops > 0) {
          await batch.commit();
        }
      }
      await collection('invoiceCounters').doc('main').set({ nextInvoiceNo: 1000, lastSaleId: '', lastCashierId: currentUid() }, { merge: true });
      await collection('settings').doc('main').set({ invoiceCounter: 1000 }, { merge: true });
      try {
        const auth = global.firebase && global.firebase.auth ? global.firebase.auth() : null;
        const uid = auth && auth.currentUser ? auth.currentUser.uid : '';
        await collection('auditLog').doc(createId()).set({
          byUserId: uid,
          action: 'wipe-test-data',
          targetType: 'store',
          createdAt: global.firebase.firestore.FieldValue.serverTimestamp()
        });
      } catch (auditErr) {
        console.warn('تعذر تسجيل المسح في سجل التدقيق:', auditErr);
      }
      const total = Object.values(counts).reduce((sum, n) => sum + Number(n || 0), 0);
      return { status: 'completed', storeId: STORE_ID, counts, total };
    } catch (err) {
      console.error('خطأ مسح بيانات التجربة:', err);
      throw err;
    }
  }

  global.MatgarCollections = Object.freeze({
    collection,
    readCollection,
    readState,
    writeState,
    subscribeCollection,
    subscribeWindowedCollection,
    subscribeProducts,
    fetchOlderHistory,
    fetchSalesBetween,
    fetchMovesBetween,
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
    bootstrapFirstAdmin,
    openShift,
    closeShift,
    restoreBackup,
    createSaleRequest,
    processSaleRequest,
    createReturnRequest,
    processReturnRequest,
    createStockMove,
    bulkSave,
    deleteProduct,
    cleanupLegacyPasswordHashes,
    adminDeleteUserAccount,
    wipeTestData,
    subscribeOwnSales,
    updateSaleKitchenStatus
  });
}(window));
