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

  function functionsApi() {
    if (!global.firebase || !global.firebase.app || !global.firebase.functions) {
      throw new Error('Firebase Functions غير متاحة');
    }
    return global.firebase.app().functions('europe-west1');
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
    const [products, categories, settings, users, suppliers, parkedOrders, expenses, shifts] = await Promise.all([
      readCollection('products'),
      readCollection('categories'),
      collection('settings').doc('main').get(),
      usersPromise,
      readCollection('suppliers'),
      readCollection('parkedOrders'),
      readCollection('expenses'),
      readCollection('shifts')
    ]);
    const windowStart = historyWindowStart();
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
      await collection('settings').doc('main').set(value || {}, { merge: true });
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
    await collection('stockMoves').doc(id).set({
      productId: String(productId || ''),
      productName: String(productName || ''),
      type,
      qty: Number(qty) || 0,
      reason: String(reason || ''),
      saleId: '',
      source: 'manual',
      byUserId: uid,
      createdAt: serverTimestamp()
    });
    return { id, date: Date.now(), productId: String(productId || ''), productName: String(productName || ''), type, qty: Number(qty) || 0, reason: String(reason || '') };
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
    let extra = 0;
    for (const mod of requestedModifiers) {
      const match = modifiers.find(m => String(m.name || '').trim() === String(mod.name || '').trim());
      if (!match) throw new Error('إضافة غير متاحة لهذا الصنف: ' + String(mod.name || ''));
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
          group.lines.push({ requested, qty });
        }
        const items = [];
        const stockDeductions = [];
        let subtotal = 0;
        for (const [productId, group] of requestedByProduct) {
          const productRef = collection('products').doc(productId);
          const productSnap = await tx.get(productRef);
          if (!productSnap.exists) throw new Error('أحد المنتجات غير موجود');
          const product = productSnap.data();
          if (product.deleted === true || numberOrZero(product.qty) < group.totalQty) {
            throw new Error('المخزون غير كافٍ للمنتج: ' + String(product.name || ''));
          }
          stockDeductions.push({ ref: productRef, product, totalQty: group.totalQty });
          for (const { requested, qty } of group.lines) {
            const priced = priceSaleLine(product, requested);
            const unitPrice = priced.unitPrice;
            const lineDiscount = roundCents(Math.max(0, Math.min(numberOrZero(requested.lineDiscount), unitPrice * qty)));
            subtotal = roundCents(subtotal + (unitPrice * qty) - lineDiscount);
            items.push({ ref: productRef, product, qty, unitPrice, lineDiscount, size: priced.size, modifiers: priced.modifiers });
          }
        }

        const discount = roundCents(Math.max(0, Math.min(numberOrZero(saleRequest.discount), subtotal)));
        const tax = roundCents(Math.max(0, numberOrZero(saleRequest.tax)));
        const total = roundCents(subtotal - discount + tax);
        if (Math.abs(numberOrZero(saleRequest.total) - total) > MONEY_EPSILON) {
          throw new Error('إجمالي الطلب لا يطابق الأسعار الحالية');
        }
        if (!['نقدي', 'بطاقة', 'محفظة'].includes(saleRequest.paymentMethod)) {
          throw new Error('طريقة الدفع غير صالحة');
        }
        if (saleRequest.paymentMethod === 'نقدي' && numberOrZero(saleRequest.received) < total) {
          throw new Error('المبلغ المستلم أقل من الإجمالي');
        }

        const invoiceNo = counterSnap.exists ? numberOrZero(counterSnap.data().nextInvoiceNo) || 1000 : 1000;
        const now = serverTimestamp();
        const saleRef = collection('sales').doc();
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
          cashierName: String(saleRequest.cashierName || ''),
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
          received: roundCents(saleRequest.received),
          change: saleRequest.paymentMethod === 'نقدي' ? roundCents(numberOrZero(saleRequest.received) - total) : 0,
          restaurantOrder,
          kitchenStatus: 'new',
          kitchenCreatedAt: now,
          returned: false,
          createdAt: now
        };

        tx.set(saleRef, sale);
        tx.set(counterRef, { nextInvoiceNo: invoiceNo + 1, updatedAt: now }, { merge: true });
        // خصم واحد وحركة مخزون واحدة لكل منتج بالكمية المجمّعة، فتتطابق
        // الكمية النهائية مع مجموع الحركات دائمًا.
        stockDeductions.forEach(deduction => {
          tx.update(deduction.ref, {
            qty: numberOrZero(deduction.product.qty) - deduction.totalQty,
            updatedAt: now,
            updatedBy: uid
          });
          tx.set(collection('stockMoves').doc(), {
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
        tx.set(collection('auditLog').doc(), {
          action: 'بيع فاتورة',
          targetType: 'sales',
          targetId: saleRef.id,
          invoiceNo,
          total,
          byUserId: uid,
          byUserName: String(saleRequest.cashierName || ''),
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

  async function createReturnRequest(payload) {
    const requestId = createId();
    await collection('returnRequests').doc(requestId).set({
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
          tx.update(restock.ref, { qty: numberOrZero(restock.product.qty) + restock.qty, updatedAt: now, updatedBy: uid });
          tx.set(collection('stockMoves').doc(), {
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

        tx.update(saleRef, { returned: true, returnedAt: now, returnedBy: uid });
        tx.update(requestRef, { status: 'completed', completedAt: now });
        tx.set(collection('auditLog').doc(), {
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
      await collection('invoiceCounters').doc('main').set({ nextInvoiceNo: 1000 }, { merge: true });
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
