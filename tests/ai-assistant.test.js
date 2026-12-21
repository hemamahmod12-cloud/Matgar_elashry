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
  assert.doesNotMatch(context, /محذوف|وجبة بوصفة|بلا تاريخ|999|777/);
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
  assert.equal(ai.MODEL, 'gemini-2.0-flash');
  assert.equal(ai.FALLBACK_MODEL, 'gemini-2.5-flash');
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
  assert.match(calls[0], /gemini-2\.0-flash:generateContent/);
  assert.match(calls[1], /gemini-2\.5-flash:generateContent/);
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

test('الواجهة: بطاقة الإعدادات ولوحة المساعد للمدير فقط ومربوطة', () => {
  const app = read('src/app.js');
  const settingsFn = app.slice(app.indexOf('function openSettings(){'));
  const modal = settingsFn.slice(settingsFn.indexOf('openModal(`'), settingsFn.indexOf('`);'));
  const adminMain = modal.lastIndexOf('${isAdmin ? `');
  for (const id of ['aiKeyInput', 'aiSaveKeyBtn', 'aiClearKeyBtn', 'aiOpenAssistantBtn']) {
    assert.ok(modal.indexOf(`id="${id}"`) > adminMain, `${id} خارج منطقة المدير في الإعدادات`);
    if (id !== 'aiKeyInput') {
      assert.match(app, new RegExp(`getElementById\\('${id}'\\)\\?\\.addEventListener\\('click'`), `${id} بلا معالج`);
    }
  }
  assert.match(app, /function openAiAssistant\(\)\{\s*\n\s*if\(!currentUser \|\| currentUser\.role !== 'admin'\)/);
  assert.match(app, /getElementById\('aiAskBtn'\)\?\.addEventListener\('click'/);
  assert.match(app, /buildStoreContext\(state, Date\.now\(\), window\.MatgarUtils\)/);
  // قيمة المفتاح لا تُعرض في الخانة أبدًا
  assert.doesNotMatch(app, /aiKeyInput[^>]*value=/);
  assert.match(read('index.html'), /<script defer src="src\/ai-assistant\.js"><\/script>/);
  assert.match(read('sw.js'), /'\.\/src\/ai-assistant\.js'/);
});
