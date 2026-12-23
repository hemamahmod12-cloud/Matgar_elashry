/* ===== المساعد الذكاء الاصطناعي (للمدير والكاشير) =====
   المدير يسأل عن المبيعات والمخزون والأخطاء، والكاشير يسأل عن
   المنيو والأسعار والتوفر وطريقة الاستخدام — كل دور بسياقه
   الخاص. الرد من نموذج Gemini المجاني بسياق ملخص من بيانات
   المنصة نفسها. المفتاح يدخّله المدير بنفسه من الإعدادات
   ويُحفظ في المنصة للمدير بس (مستند adminSecrets/aiKey) مع
   نسخة محلية على الجهاز للاستخدام دون اتصال — لا يُكتب في الكود
   أبدًا ولا يُرسل إلا إلى Google في ترويسة الطلب.
   حدود صريحة: الخطة المجانية محدودة الطلبات يوميًا، وGoogle قد
   تستخدم محتوى الخطة المجانية لتحسين منتجاتها — لذلك السياق
   المرسل ملخص أرقام وأسماء أصناف وأسعار بيعها وتكاليفها في
   سياق المدير فقط، بلا بيانات عملاء؛ وسياق الكاشير بلا
   تكاليف ولا إجماليات مالية.
   المساعد يقترح وينفذ بموافقة المدير الصريحة فقط (2026-12-23):
   أسئلة الاقتراح من خبرة عامة + بيانات المحل منفصلين، وأسئلة
   الأرقام من البيانات فقط بلا اختراع، وأي إجراء مقترح لا يُنفذ
   إلا بضغطة تأكيد من المدير داخل المنصة.
   المفتاح (2026-12-23، بقرار صاحب المنصة): محفوظ في المنصة
   للمدير بس في مستند adminSecrets/aiKey، مع نسخة محلية على
   الجهاز للاستخدام دون اتصال. الكاشير لا يقرأ مستند السحابة
   أبدًا — القواعد تمنعه، والوحدة لا تحاول أصلًا بلا مخزن محقون. */
(function (global) {
  'use strict';

  const KEY_STORAGE = 'matgar-gemini-key-v1';
  const CLOUD_KEY_DOC = 'aiKey';
  // أسماء النماذج (2026-12-23، بعد تحقق حي): gemini-2.0-flash أُغلق
  // 2026-06-01، وgemini-2.5-flash مغلق أمام المستخدمين الجدد —
  // رسالة 404 من Google نفسها تسمّي gemini-3.5-flash-lite بديلًا.
  const MODEL = 'gemini-3.5-flash-lite';
  const FALLBACK_MODEL = 'gemini-3.6-flash';
  const ENDPOINT_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
  const TIMEOUT_MS = 30000;

  /* ---------- المفتاح: محلي أولًا، وسحابة المدير عند غيابه ----------
     المخزن السحابي يُحقن من app.js (له وصول Firestore) عند دخول
     مدير فقط، ويُسحب عند الخروج؛ بلا حقن يعمل المساعد محليًا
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
  // مفتاح للاستخدام: المحلي أولًا؛ وإن غاب والمخزن السحابي محقون
  // (مدير متصل) يُجلب من السحابة وتُحفظ نسخة محلية للمرات التالية.
  async function getKeyAsync(options) {
    const opts = options || {};
    const local = getKey(opts.storage);
    if (local) return local;
    const cloud = resolveCloud(opts);
    if (!cloud || typeof cloud.get !== 'function') return '';
    let value = '';
    try { value = String(await cloud.get() || '').trim(); }
    catch (_e) { return ''; }
    if (!value) return '';
    try { saveKey(value, opts.storage); } catch (_e) { /* النسخة المحلية تحسين فقط */ }
    return value;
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
  async function saveKeyAsync(key, options) {
    const opts = options || {};
    const value = String(key || '').trim();
    if (!value) return { ok: false, cloudOk: false };
    if (!saveKey(value, opts.storage)) return { ok: false, cloudOk: false };
    const cloud = resolveCloud(opts);
    if (!cloud || typeof cloud.set !== 'function') return { ok: true, cloudOk: false };
    try {
      const written = await cloud.set(value);
      if (written === false) return { ok: true, cloudOk: false };
      const back = String(await cloud.get() || '').trim();
      return { ok: true, cloudOk: back === value };
    } catch (_e) { return { ok: true, cloudOk: false }; }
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
    const cloud = resolveCloud(opts);
    if (!cloud || typeof cloud.remove !== 'function') return { ok: localOk, cloudOk: true };
    try {
      const removed = await cloud.remove();
      return { ok: localOk, cloudOk: removed !== false };
    } catch (_e) { return { ok: localOk, cloudOk: false }; }
  }

  /* ---------- ملخص بيانات المنصة كسياق ---------- */
  function num(value) {
    const number = Number(value);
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
    lines.push(...buildMenuSection(data, currency, liveProducts));
    lines.push(...buildErrorsSection(data, now, utils, currency, liveProducts, extra));
    return lines.join('\n');
  }

  // منيو المدير كاملة (حتى 60 صنفًا): الاسم والفئة وسعر البيع
  // والتكلفة والكمية — حتى يقترح المساعد أصنافًا وأسعارًا على
  // أساس حقيقي بدل الرفض. التكلفة من productCosts السرية (سياق
  // مدير فقط)، وbuyPrice القديم على المنتج احتياط للسجلات
  // القديمة. أرقام نصية وحقول ناقصة تُحتمل بلا كسر.
  function buildMenuSection(data, currency, liveProducts) {
    const costs = new Map((Array.isArray(data.productCosts) ? data.productCosts : [])
      .filter(c => c && c.id !== undefined && c.id !== null)
      .map(c => [String(c.id), c]));
    const shown = (liveProducts || []).slice(0, 60);
    if (!shown.length) return ['- المنيو الحالية: لا أصناف بعد.'];
    const lines = ['- المنيو الحالية (الاسم — الفئة — سعر البيع — التكلفة — الكمية):'];
    shown.forEach(p => {
      const name = String(p.name || '').trim() || 'صنف بلا اسم';
      const category = String(p.category || p.type || 'عام').trim() || 'عام';
      const sell = num(p.sellPrice ?? p.price);
      const costRec = p.id !== undefined && p.id !== null ? costs.get(String(p.id)) : null;
      const cost = costRec
        ? num(costRec.recipeCost) || num(costRec.buyPrice)
        : num(p.buyPrice);
      const qty = num(p.qty);
      const unit = String(p.unit || '').trim();
      const inactive = isHiddenFlag(p.active);
      lines.push('  • ' + name + ' — ' + category + ' — بيع ' + money(sell) + ' ' + currency
        + ' — تكلفة ' + (cost > 0 ? money(cost) + ' ' + currency : 'غير مسجلة')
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

  global.MatgarAI = Object.freeze({
    KEY_STORAGE, CLOUD_KEY_DOC, MODEL, FALLBACK_MODEL, getKey, getKeyAsync,
    saveKey, saveKeyAsync, clearKey, clearKeyAsync, setCloudKeyStore,
    buildStoreContext, buildCashierContext, buildPrompt, askGemini,
    extractActionProposal, validateAction, describeAction
  });
}(window));
