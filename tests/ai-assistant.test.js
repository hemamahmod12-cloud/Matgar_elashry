/* المساعد الذكاء الاصطناعي (2026-12-21، بأمر صاحب المنصة):
   مفتاح Gemini يدخّله المدير من الإعدادات ويُحفظ على الجهاز فقط —
   لا مفتاح في الكود أبدًا. السياق ملخص مبيعات/مخزون من بيانات
   المنصة، يتحمل السجلات القديمة الناقصة، والأخطاء برسائل عربية
   ومهلة، والصلاحية للمدير فقط. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadAssistant(extra = {}) {
  const store = new Map();
  const context = {
    console, setTimeout, clearTimeout, AbortController,
    window: {
      localStorage: {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
      },
      ...extra
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/ai-assistant.js'), context);
  return { ai: context.window.MatgarAI, store };
}

test('المفتاح يُحفظ على الجهاز فقط ويُمسح، بلا أي مفتاح في الكود', () => {
  const { ai, store } = loadAssistant();
  assert.equal(ai.getKey(), '');
  assert.equal(ai.saveKey('  test-key-123  '), true);
  assert.equal(ai.getKey(), 'test-key-123');
  assert.equal(store.get(ai.KEY_STORAGE), 'test-key-123');
  assert.equal(ai.saveKey(''), false);
  assert.equal(ai.clearKey(), true);
  assert.equal(ai.getKey(), '');
  assert.doesNotMatch(read('src/ai-assistant.js'), /AIza[0-9A-Za-z_-]{20,}/, 'مفتاح Google مكتوب في وحدة المساعد');
  // الـ AIza الوحيد في app.js هو معرّف مشروع Firebase العلني في
  // firebaseConfig (ليس سرًا؛ الحماية بقواعد Firestore) — لا مفتاح Gemini.
  const appKeys = read('src/app.js').match(/AIza[0-9A-Za-z_-]{20,}/g) || [];
  assert.equal(appKeys.length, 1);
  assert.match(read('src/app.js'), /apiKey: "AIza[0-9A-Za-z_-]{20,}"/);
  assert.match(read('src/ai-assistant.js'), /localStorage/);
});

test('سياق المحل من بيانات قديمة ناقصة الحقول بلا كسر', () => {
  const { ai } = loadAssistant();
  const now = new Date(2026, 11, 21, 12, 0, 0).getTime();
  const todayMs = new Date(2026, 11, 21, 9, 0, 0).getTime();
  const state = {
    settings: { storeName: 'العشري' }, // بلا عملة
    products: [
      { id: 'p1', name: 'شاي', qty: '2', minQty: 5, unit: 'كيس' }, // كمية نصية
      { id: 'p2', name: 'قهوة', qty: 50, minQty: 5 },
      { id: 'p3', name: 'محذوف', qty: 0, minQty: 9, deleted: 'true' }, // صيغة قديمة
      { id: 'p4', name: 'وجبة بوصفة', qty: 0, minQty: 3, recipe: [{ productId: 'p1', qty: 1 }] },
      null,
      { name: 'بلا حقول' }
    ],
    sales: [
      { total: '100.5', date: todayMs, items: [{ name: 'شاي', qty: 2, price: '15' }] }, // إجمالي نصي
      { total: 50, createdAt: todayMs, items: [{ nameSnapshot: 'قهوة', qty: 1, unitPrice: 50 }] },
      { total: 999, date: todayMs, returned: 'true', items: [] }, // مرتجعة بصيغة قديمة
      { total: 777, items: [{ name: 'بلا تاريخ', qty: 9, price: 9 }] }, // بلا تاريخ
      null
    ]
  };
  const context = ai.buildStoreContext(state, now);
  assert.match(context, /مبيعات اليوم: 150\.50 ج\.م في 2 فاتورة/);
  assert.match(context, /الأكثر مبيعًا آخر 7 أيام: شاي \(2 مرة/);
  assert.match(context, /أصناف تحتاج توريدًا: شاي \(المتبقي 2 كيس\)/);
  // المنيو الكاملة في سياق المدير (2026-12-23) تدرج الأصناف
  // الحية ومنها أصناف الوصفات — المحذوف والفواتير الشاذة فقط ممنوعة.
  assert.doesNotMatch(context, /محذوف|بلا تاريخ|999|777/);
  // حالة فارغة تمامًا لا تكسر
  assert.match(ai.buildStoreContext({}, now), /لا مبيعات مسجلة/);
  assert.match(ai.buildStoreContext(null, now), /لا نواقص مخزون/);
});

test('السؤال بلا مفتاح أو بلا نص يرد برسالة عربية واضحة بلا نداء شبكة', async () => {
  const { ai } = loadAssistant();
  let called = false;
  const fetchImpl = async () => { called = true; throw new Error('should not run'); };
  const noKey = await ai.askGemini({ key: '', question: 'مبيعات اليوم؟', fetchImpl });
  assert.equal(noKey.ok, false);
  assert.match(noKey.message, /ادخله من الإعدادات/);
  const noQuestion = await ai.askGemini({ key: 'k', question: '  ', fetchImpl });
  assert.equal(noQuestion.ok, false);
  assert.match(noQuestion.message, /اكتب سؤالك/);
  assert.equal(called, false);
});

test('النموذج اسم حقيقي مجاني، و404 يجرب البديل مرة واحدة', async () => {
  const { ai } = loadAssistant();
  assert.equal(ai.MODEL, 'gemini-3.5-flash-lite');
  assert.equal(ai.FALLBACK_MODEL, 'gemini-3.6-flash');
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (calls.length === 1) return { ok: false, status: 404, json: async () => ({}) };
    return {
      ok: true, status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'تمام.' }] } }] })
    };
  };
  const result = await ai.askGemini({ key: 'k', question: 'س', fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.answer, 'تمام.');
  assert.match(calls[0], /gemini-3\.5-flash-lite:generateContent/);
  assert.match(calls[1], /gemini-3\.6-flash:generateContent/);
  assert.equal(calls.length, 2);
  const both404 = async () => ({ ok: false, status: 404, json: async () => ({}) });
  assert.match((await ai.askGemini({ key: 'k', question: 'س', fetchImpl: both404 })).message, /غير متاح/);
});

test('نداء ناجح: المفتاح في الترويسة لا الرابط، والرد يُقرأ من candidates', async () => {
  const { ai } = loadAssistant();
  let seen = null;
  const fetchImpl = async (url, options) => {
    seen = { url, options };
    return {
      ok: true, status: 200,
      json: async () => ({ candidates: [{ content: { parts: [{ text: 'مبيعات اليوم ' }, { text: '150 جنيه.' }] } }] })
    };
  };
  const result = await ai.askGemini({
    key: 'secret-key', question: 'مبيعات اليوم كام؟',
    contextText: 'مبيعات اليوم: 150.50 ج.م', fetchImpl
  });
  assert.equal(result.ok, true);
  assert.equal(result.answer, 'مبيعات اليوم 150 جنيه.');
  assert.doesNotMatch(seen.url, /secret-key/);
  assert.equal(seen.options.headers['x-goog-api-key'], 'secret-key');
  const body = JSON.parse(seen.options.body);
  assert.match(body.contents[0].parts[0].text, /مبيعات اليوم كام؟/);
  assert.match(body.contents[0].parts[0].text, /150\.50/);
});

test('أخطاء المفتاح والحد والشبكة والمهلة برسائل عربية، بلا تعليق', async () => {
  const { ai } = loadAssistant();
  const byStatus = status => async () => ({ ok: false, status, json: async () => ({}) });
  assert.match((await ai.askGemini({ key: 'k', question: 'س', fetchImpl: byStatus(403) })).message, /المفتاح غير صحيح/);
  assert.match((await ai.askGemini({ key: 'k', question: 'س', fetchImpl: byStatus(429) })).message, /حد الخطة المجانية/);
  assert.match((await ai.askGemini({ key: 'k', question: 'س', fetchImpl: byStatus(503) })).message, /مشغولة/);
  const network = async () => { throw new Error('offline'); };
  assert.match((await ai.askGemini({ key: 'k', question: 'س', fetchImpl: network })).message, /تأكد من الإنترنت/);
  const hanging = (url, options) => new Promise((_, reject) => {
    options.signal.addEventListener('abort', () => {
      const error = new Error('aborted'); error.name = 'AbortError'; reject(error);
    });
  });
  const timedOut = await ai.askGemini({ key: 'k', question: 'س', fetchImpl: hanging, timeoutMs: 20 });
  assert.equal(timedOut.ok, false);
  assert.match(timedOut.message, /اتأخر في الرد/);
  const empty = async () => ({ ok: true, status: 200, json: async () => ({ candidates: [] }) });
  assert.match((await ai.askGemini({ key: 'k', question: 'س', fetchImpl: empty })).message, /لم يرد بنص مفهوم/);
});

test('الواجهة: حقول المفتاح للمدير فقط، وزر الفتح والفقاعة مشتركان ويحترمان الدور', () => {
  const app = read('src/app.js');
  const settingsFn = app.slice(app.indexOf('function openSettings(){'));
  const modal = settingsFn.slice(settingsFn.indexOf('openModal(`'), settingsFn.indexOf('`);'));
  const firstAdmin = modal.indexOf('${isAdmin ? `');
  for (const id of ['aiKeyInput', 'aiSaveKeyBtn', 'aiClearKeyBtn']) {
    const idx = modal.indexOf(`id="${id}"`);
    assert.ok(idx > firstAdmin, `${id} خارج بلوك المدير في الإعدادات`);
    assert.ok(idx < modal.indexOf('id="aiOpenAssistantBtn"'), `${id} بعد زر الفتح المشترك`);
  }
  const openBtn = modal.indexOf('id="aiOpenAssistantBtn"');
  assert.ok(openBtn > 0, 'زر فتح المساعد غائب من الإعدادات');
  // زر الفتح مشترك: بين إغلاق بلوك المدير الأول وبداية بلوك المدير الثاني (المسح)
  const secondAdmin = modal.indexOf('${isAdmin ? `', openBtn);
  assert.ok(secondAdmin > openBtn, 'زر الفتح ما زال داخل بلوك المدير');
  for (const id of ['aiSaveKeyBtn', 'aiClearKeyBtn', 'aiOpenAssistantBtn']) {
    assert.match(app, new RegExp(`getElementById\\('${id}'\\)\\?\\.addEventListener\\('click'`), `${id} بلا معالج`);
  }
  // ربط زر الفتح خارج if(isAdmin): يقع بعد إغلاق بلوك المدير في openSettings
  const settingsBody = app.slice(app.indexOf('function openSettings(){'));
  const bindIdx = settingsBody.indexOf("getElementById('aiOpenAssistantBtn')");
  const ifClose = settingsBody.indexOf('  // زر فتح المساعد مشترك');
  const settingsBtnIdx = settingsBody.indexOf("document.getElementById('settingsBtn')");
  assert.ok(bindIdx > 0 && ifClose > 0 && bindIdx > ifClose, 'ربط زر الفتح ما زال داخل بلوك المدير');
  assert.ok(bindIdx < settingsBtnIdx, 'ربط زر الفتح خارج openSettings');
  assert.match(app, /currentUser\.role === 'cashier'/);
  assert.match(app, /buildCashierContext\(state, Date\.now\(\), window\.MatgarUtils\)/);
  assert.match(app, /buildStoreContext\(state, Date\.now\(\), window\.MatgarUtils, \{ pendingOffline: lastOfflinePendingCount \}\)/);
  // قيمة المفتاح لا تُعرض في الخانة أبدًا
  assert.doesNotMatch(app, /aiKeyInput[^>]*value=/);
  // 2026-12-23 (تخفيف الفتح البارد): المساعد لم يعد وسم script عند
  // الفتح — يُحمَّل عند أول فتح عبر loadScriptOnce، وSW يخزّنه مسبقًا.
  assert.doesNotMatch(read('index.html'), /<script[^>]*src="src\/ai-assistant\.js"/);
  assert.match(app, /loadScriptOnce\('src\/ai-assistant\.js'\)/);
  assert.match(read('sw.js'), /'\.\/src\/ai-assistant\.min\.js'/);
});

test('زر الفقاعة العائم: في الصفحة داخل #app، وثابت فوق الأشرطة وتحت النوافذ، ويراعي RTL', () => {
  const html = read('index.html');
  assert.match(html, /<button id="aiBubbleBtn" class="ai-bubble" type="button" aria-label="المساعد الذكاء الاصطناعي"/);
  // داخل #app (يُخفى في شاشة الدخول)، وبعد شريط التنقل السفلي
  const appIdx = html.indexOf('<div id="app"');
  const tabbarIdx = html.indexOf('class="tabbar"');
  const bubbleIdx = html.indexOf('id="aiBubbleBtn"');
  assert.ok(appIdx > 0 && tabbarIdx > appIdx && bubbleIdx > tabbarIdx, 'الفقاعة خارج #app أو قبل شريط التنقل');
  const css = read('style.css');
  assert.match(css, /\.ai-bubble\{[^}]*position:fixed[^}]*\}/);
  assert.match(css, /\.ai-bubble\{[^}]*inset-inline-end[^}]*\}/, 'بلا خاصية منطقية تراعي RTL');
  assert.match(css, /\.ai-bubble\{[^}]*top:88px[^}]*z-index:40[^}]*\}/, 'الموضع أو الترتيب الطبقي غير المتفق عليه');
  assert.doesNotMatch(css, /\.ai-bubble\{[^}]*bottom:/, 'الفقاعة فوق شريط الدفع — ستحجب زر الدفع');
  assert.match(read('src/app.js'), /getElementById\('aiBubbleBtn'\)\?\.addEventListener\('click', openAiAssistant\)/);
});

test('قسم الأخطاء: أخطاء حقيقية من بيانات قديمة ناقصة، بلا قراءات إضافية', () => {
  const { ai } = loadAssistant();
  const now = new Date(2026, 11, 21, 12, 0, 0).getTime();
  const state = {
    settings: { storeName: 'العشري', currency: 'ج.م' },
    products: [
      { id: 'p1', name: 'شاي', qty: 0, minQty: 5 },
      { id: 'p2', name: 'قهوة', qty: '3', minQty: 5 },
      { id: 'p3', name: 'وجبة بوصفة', qty: 0, minQty: 3, recipe: [{ productId: 'p1', qty: 1 }] },
      { name: 'بلا حقول', qty: 10 },
      null
    ],
    sales: [
      // متأخر: في المطبخ منذ 30 دقيقة (الحد 15)
      { id: 's1', invoiceNo: 1005, kitchenStatus: 'preparing', kitchenUpdatedAt: now - 30 * 60 * 1000, date: now - 30 * 60 * 1000, total: '100', items: [] },
      // ليس متأخرًا: منذ 5 دقائق
      { id: 's2', invoiceNo: 1006, kitchenStatus: 'new', kitchenUpdatedAt: now - 5 * 60 * 1000, date: now - 5 * 60 * 1000, total: 50, items: [] },
      // مسلَّم قديمًا: لا يُحسب متأخرًا
      { id: 's3', invoiceNo: 1004, kitchenStatus: 'delivered', kitchenUpdatedAt: now - 90 * 60 * 1000, date: now - 90 * 60 * 1000, total: 80, items: [] },
      // مرتجع قديم في المطبخ: يُستبعد
      { id: 's4', invoiceNo: 1003, kitchenStatus: 'ready', kitchenUpdatedAt: now - 60 * 60 * 1000, date: now - 60 * 60 * 1000, total: 70, returned: 'true', items: [] },
      // بلا أي تاريخ: لا يُحسب متأخرًا ولا يكسر الحساب
      { id: 's5', total: 999, items: [] },
      null
    ],
    shifts: [
      // وردية مفتوحة بفارق: متوقع 1200 وفعلي 900
      { id: 'sh1', shiftNo: 3, status: 'open', openingCash: 1000, expectedCash: 1200, closingCash: 900 },
      // وردية مغلقة بفارق: لا تخص القسم (مفتوحة فقط)
      { id: 'sh2', shiftNo: 2, status: 'closed', closingCash: 10 },
      // وردية مفتوحة بلا أي حقول نقدية: تُتجاهل بلا كسر
      { id: 'sh3', status: 'open' },
      null
    ],
    expenses: [],
    // طابور أوفلاين في state: معلّق + بلا حالة يُحسبان، فاشل ومتزامن لا
    queueItems: [{ status: 'pending' }, {}, { status: 'failed' }, { status: 'synced' }]
  };
  const context = ai.buildStoreContext(state, now);
  assert.match(context, /طلبات مطبخ متأخرة: 1 \(فاتورة #1005\)/);
  assert.doesNotMatch(context, /1006|1004|1003/);
  assert.match(context, /عمليات أوفلاين معلقة بلا مزامنة: 2\./);
  assert.match(context, /فرق نقدية في وردية #3: المتوقع 1200\.00 ج\.م والفعلي 900\.00 ج\.م \(فارق -300\.00 ج\.م\)/);
  assert.match(context, /أصناف نافدة تمامًا: شاي\./);
  // قسم المنيو يدرج الأصناف الحية؛ الممنوع هو الفاتورة بلا تاريخ.
  assert.doesNotMatch(context, /999/);
  // بلا أخطاء: تصريح صريح لا اختراع
  assert.match(ai.buildStoreContext({ settings: {}, products: [], sales: [], shifts: [] }, now), /لا أخطاء ظاهرة في البيانات الحالية/);
  assert.match(ai.buildStoreContext({}, now), /لا أخطاء ظاهرة في البيانات الحالية/);
  assert.match(ai.buildStoreContext(null, now), /لا أخطاء ظاهرة في البيانات الحالية/);
});

test('قسم الأخطاء مع أدوات المنصة: المتأخر والمزامنة والفارق عبر الملخصات', () => {
  const { ai } = loadAssistant();
  const now = new Date(2026, 11, 21, 12, 0, 0).getTime();
  const utils = {
    kitchenLateSettings: () => ({ kitchenLateMinutes: 15 }),
    kitchenOrderLate: (sale, nowMs, lateMs) => {
      const start = sale.kitchenUpdatedAt || sale.date || 0;
      if (!start) return null;
      return { late: (nowMs - start) > lateMs };
    },
    shiftCashSummary: (shift, sales) => {
      const cash = (Array.isArray(sales) ? sales : [])
        .filter(s => s && String(s.shiftId ?? '') === String(shift.id ?? ''))
        .reduce((sum, s) => sum + (s.paymentParts || [])
          .filter(p => p.method === 'نقدي').reduce((a, p) => a + Number(p.amount || 0), 0), 0);
      return { expectedCash: (Number(shift.openingCash) || 0) + cash };
    },
    lowStockProducts: products => (Array.isArray(products) ? products : [])
      .filter(p => p && p.qty === 0).map(p => ({ name: p.name, servings: 0, hasRecipe: false, unit: '' }))
  };
  const state = {
    settings: { storeName: 'العشري', currency: 'ج.م' },
    products: [{ name: 'سكر', qty: 0 }],
    sales: [
      { id: 's1', invoiceNo: 2001, kitchenStatus: 'ready', kitchenUpdatedAt: now - 20 * 60 * 1000, date: now - 20 * 60 * 1000, total: 60, items: [] },
      { id: 's2', shiftId: 'sh9', total: 200, paymentParts: [{ method: 'نقدي', amount: 200 }], date: now, items: [] }
    ],
    shifts: [{ id: 'sh9', shiftNo: 9, status: 'open', openingCash: 500, closingCash: 650 }],
    expenses: []
  };
  const context = ai.buildStoreContext(state, now, utils, { pendingOffline: 3 });
  assert.match(context, /طلبات مطبخ متأخرة: 1 \(فاتورة #2001\)/);
  assert.match(context, /عمليات أوفلاين معلقة بلا مزامنة: 3\./);
  // متوقع 500 + 200 = 700، فعلي 650 → فارق -50
  assert.match(context, /فرق نقدية في وردية #9: المتوقع 700\.00 ج\.م والفعلي 650\.00 ج\.م \(فارق -50\.00 ج\.م\)/);
  assert.match(context, /أصناف نافدة تمامًا: سكر\./);
  // فارق دون التسامح (نصف جنيه) لا يُذكر
  const tiny = JSON.parse(JSON.stringify(state));
  tiny.shifts[0].closingCash = 700.2;
  assert.doesNotMatch(ai.buildStoreContext(tiny, now, utils, { pendingOffline: 0 }), /فرق نقدية/);
});

test('سياق الكاشير: منيو وأسعار وتوفر وأكثر مبيعًا بالأسماء فقط — بلا أي أرقام مالية', () => {
  const { ai } = loadAssistant();
  const now = new Date(2026, 11, 21, 12, 0, 0).getTime();
  const todayMs = new Date(2026, 11, 21, 9, 0, 0).getTime();
  const state = {
    settings: { storeName: 'العشري', currency: 'ج.م' },
    products: [
      { name: 'شاي', sellPrice: 15, buyPrice: 7.5, qty: 3 },
      { name: 'قهوة', sellPrice: 20, buyPrice: 33.33, qty: 0 },
      { name: 'وجبة', sellPrice: 50, qty: 0, recipe: [{ productId: 'p1', qty: 1 }] },
      { name: 'كولا', sellPrice: 10, qty: 5, deleted: true },
      null
    ],
    sales: [
      { total: 1000, date: todayMs, items: [{ name: 'شاي', qty: 2, price: 15 }, { name: 'قهوة', qty: 1, price: 20 }] },
      { total: '500', date: todayMs, items: [{ name: 'شاي', qty: 1, price: 15 }] },
      null
    ]
  };
  const context = ai.buildCashierContext(state, now);
  assert.match(context, /شاي — 15\.00 ج\.م — متوفر/);
  assert.match(context, /قهوة — 20\.00 ج\.م — نافد/);
  assert.match(context, /وجبة — 50\.00 ج\.م — متوفر/);
  assert.match(context, /الأكثر مبيعًا آخر 7 أيام: شاي، قهوة\./);
  assert.match(context, /كيف تستخدم المنصة/);
  assert.doesNotMatch(context, /كولا/);
  assert.doesNotMatch(context, /مبيعات اليوم|مبيعات أمس|إجمالي|1000|500/);
  assert.doesNotMatch(context, /شراء|buyPrice|7\.50|33\.33/);
  assert.doesNotMatch(context, /المدير|واتساب|الإعدادات|المستخدمين/);
  assert.doesNotMatch(context, /\(3 مرة|\(2 مرة/);
  // فارغ تمامًا لا يكسر ولا يسرب شيئًا
  const empty = ai.buildCashierContext({}, now);
  assert.match(empty, /لا أصناف في المنيو حاليًا/);
  assert.match(empty, /لا مبيعات مسجلة/);
  assert.doesNotMatch(empty, /ج\.م — .*ج\.م/);
});

test('سياق المدير لا يتسرب للكاشير: الصيغة والدور يختلفان', () => {
  const { ai } = loadAssistant();
  const managerPrompt = ai.buildPrompt('مبيعات اليوم؟', 'سياق المدير');
  assert.match(managerPrompt, /مساعد مدير/);
  assert.match(managerPrompt, /سؤال المدير: مبيعات اليوم؟/);
  const cashierPrompt = ai.buildPrompt('سعر الشاي؟', 'سياق الكاشير', 'cashier');
  assert.match(cashierPrompt, /مساعد كاشير/);
  assert.match(cashierPrompt, /سؤال الكاشير: سعر الشاي؟/);
  assert.match(cashierPrompt, /غير متاحة للكاشير/);
  assert.doesNotMatch(cashierPrompt, /سؤال المدير/);
});

test('askGemini يمرر الدور إلى الصيغة: الكاشير يأخذ صيغة الكاشير', async () => {
  const { ai } = loadAssistant();
  let seenBody = '';
  const fetchImpl = async (url, options) => {
    seenBody = JSON.parse(options.body).contents[0].parts[0].text;
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'رد.' }] } }] }) };
  };
  await ai.askGemini({ key: 'k', question: 'سعر الشاي؟', contextText: 'سياق', role: 'cashier', fetchImpl });
  assert.match(seenBody, /مساعد كاشير/);
  assert.doesNotMatch(seenBody, /مساعد مدير/);
  await ai.askGemini({ key: 'k', question: 'مبيعات؟', contextText: 'سياق', fetchImpl });
  assert.match(seenBody, /مساعد مدير/);
});
