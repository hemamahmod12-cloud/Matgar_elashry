/* ===== المساعد الذكاء الاصطناعي (للمدير فقط) =====
   يسأل المدير عن المبيعات والمخزون، والرد من نموذج Gemini المجاني
   بسياق ملخص من بيانات المنصة نفسها. المفتاح يدخّله المدير بنفسه
   من الإعدادات ويُحفظ على الجهاز فقط (localStorage) — لا يُكتب في
   الكود أبدًا ولا يُرسل إلا إلى Google في ترويسة الطلب.
   حدود صريحة: الخطة المجانية محدودة الطلبات يوميًا، وGoogle قد
   تستخدم محتوى الخطة المجانية لتحسين منتجاتها — لذلك السياق
   المرسل ملخص أرقام وأسماء أصناف فقط، بلا بيانات عملاء. */
(function (global) {
  'use strict';

  const KEY_STORAGE = 'matgar-gemini-key-v1';
  const MODEL = 'gemini-2.0-flash';
  const FALLBACK_MODEL = 'gemini-2.5-flash';
  const ENDPOINT_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';
  const TIMEOUT_MS = 30000;

  /* ---------- المفتاح: على الجهاز فقط ---------- */
  function defaultStorage() {
    try { return global.localStorage || null; } catch (_e) { return null; }
  }
  function getKey(storage) {
    const store = storage || defaultStorage();
    if (!store) return '';
    try { return String(store.getItem(KEY_STORAGE) || '').trim(); }
    catch (_e) { return ''; }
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
  function clearKey(storage) {
    const store = storage || defaultStorage();
    if (!store) return false;
    try { store.removeItem(KEY_STORAGE); return getKey(store) === ''; }
    catch (_e) { return false; }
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

  // حساب نقي من البيانات المحمّلة أصلًا في state، بلا قراءة إضافية.
  // يتحمل السجلات القديمة: حقول ناقصة، إجماليات نصية، فواتير بلا
  // تاريخ (لا تدخل أي فترة)، وأصناف محذوفة بصيغ deleted القديمة.
  function buildStoreContext(state, nowMs, utils) {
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
    return lines.join('\n');
  }

  function buildPrompt(question, contextText) {
    return 'أنت مساعد مدير مطعم وكافيه. أجب بالعربية المصرية البسيطة وباختصار، '
      + 'ومن البيانات التالية فقط — لا تخترع أرقامًا، وإن لم تكفِ البيانات قل ذلك صراحة.\n\n'
      + String(contextText || '') + '\n\nسؤال المدير: ' + String(question || '').trim();
  }

  /* ---------- نداء Gemini المجاني ---------- */
  function errorMessage(status) {
    if (status === 400 || status === 401 || status === 403) {
      return 'المفتاح غير صحيح أو غير مفعّل — راجع مفتاح Gemini في الإعدادات وحاول مرة أخرى.';
    }
    if (status === 404) {
      return 'نموذج Gemini غير متاح حاليًا — حاول مرة أخرى بعد قليل.';
    }
    if (status === 429) {
      return 'وصلت لحد الخطة المجانية اليومي أو الدقيقة — استنى شوية وحاول تاني.';
    }
    if (status >= 500) return 'خدمة Gemini مشغولة حاليًا — حاول مرة أخرى بعد قليل.';
    return 'تعذر الحصول على رد من المساعد (خطأ ' + status + ') — حاول مرة أخرى.';
  }

  async function callModel(fetchImpl, model, key, question, contextText, controller) {
    const url = ENDPOINT_BASE + model + ':generateContent';
    return fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildPrompt(question, contextText) }] }]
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
    try {
      let response = await callModel(fetchImpl, MODEL, key, question, opts.contextText, controller);
      if (response && !response.ok && response.status === 404) {
        // النموذج الأساسي غير متاح — محاولة واحدة بالنموذج البديل.
        response = await callModel(fetchImpl, FALLBACK_MODEL, key, question, opts.contextText, controller);
      }
      if (!response || !response.ok) {
        return { ok: false, message: errorMessage(response ? response.status : 0) };
      }
      const payload = await response.json().catch(() => null);
      const parts = payload && payload.candidates && payload.candidates[0]
        && payload.candidates[0].content && payload.candidates[0].content.parts;
      const answer = (Array.isArray(parts) ? parts : [])
        .map(part => String((part && part.text) || '')).join('').trim();
      if (!answer) {
        return { ok: false, message: 'المساعد لم يرد بنص مفهوم — جرّب تصيغ السؤال بشكل تاني.' };
      }
      return { ok: true, answer };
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
    KEY_STORAGE, MODEL, FALLBACK_MODEL, getKey, saveKey, clearKey,
    buildStoreContext, buildPrompt, askGemini
  });
}(window));
