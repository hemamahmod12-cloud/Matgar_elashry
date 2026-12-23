/* تطوير المساعد (2026-12-23، شكوى صاحب المنصة): كان يرفض
   اقتراح أصناف للمنيو بحجة نقص البيانات. الآن: الاقتراحات من
   خبرة عامة + بيانات المحل منفصلين، أرقام المحل من البيانات
   فقط، سياق مدير أوسع (منيو بأسعار وتكاليف)، وإجراءات مقترحة
   لا تُنفذ إلا بتأكيد المدير. الكاشير بلا تكاليف وبلا إجراءات. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadAssistant() {
  const store = new Map();
  const context = {
    console, setTimeout, clearTimeout, AbortController,
    window: {
      localStorage: {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
      }
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/ai-assistant.js'), context);
  return context.window.MatgarAI;
}

test('صيغة المدير: اقتراحات بلا رفض ومنفصلة عن بيانات المحل، والأرقام صارمة', () => {
  const ai = loadAssistant();
  const prompt = ai.buildPrompt('اقترح عليا اصناف ممكن اضيفها للمنيو', 'سياق');
  assert.match(prompt, /من بيانات محلك/);
  assert.match(prompt, /اقتراح عام/);
  assert.match(prompt, /لا ترفض أبدًا بحجة أن البيانات غير كافية/);
  assert.match(prompt, /لا تخترع أي رقم/);
  assert.match(prompt, /لا تدّعِ تصفح الإنترنت/);
  assert.doesNotMatch(prompt, /ومن البيانات التالية فقط — لا تخترع أرقامًا، وإن لم تكفِ البيانات قل ذلك صراحة\.\n/);
});

test('سياق المدير: منيو كاملة بأسعار وتكاليف من بيانات قديمة ناقصة', () => {
  const ai = loadAssistant();
  const now = new Date(2026, 11, 23, 12, 0, 0).getTime();
  const state = {
    settings: { storeName: 'العشري', currency: 'ج.م' },
    products: [
      { id: 'p1', name: 'برجر لحم', category: 'وجبات', sellPrice: '110', qty: '5', unit: 'قطعة' },
      { id: 'p2', name: 'شاي', category: 'مشروبات', sellPrice: 15, qty: 0, buyPrice: 4 }, // تكلفة قديمة على المنتج
      { id: 'p3', name: 'محذوف', sellPrice: 99, qty: 9, deleted: '1' },
      { id: 'p4', name: 'موقوف', sellPrice: 30, qty: 2, active: false },
      { name: 'بلا حقول' },
      null
    ],
    productCosts: [
      { id: 'p1', buyPrice: '55.5' }, // تكلفة نصية في المخزن السري
      { id: 'p4', recipeCost: 12, buyPrice: 99 },
      null, { buyPrice: 1 }
    ],
    sales: []
  };
  const context = ai.buildStoreContext(state, now);
  assert.match(context, /برجر لحم — وجبات — بيع 110\.00 ج\.م — تكلفة 55\.50 ج\.م — كمية 5 قطعة/);
  assert.match(context, /شاي — مشروبات — بيع 15\.00 ج\.م — تكلفة 4\.00 ج\.م — كمية 0/);
  assert.match(context, /موقوف .* تكلفة 12\.00 ج\.م .* موقوف/);
  assert.match(context, /بلا حقول — عام — بيع 0\.00 ج\.م — تكلفة غير مسجلة/);
  assert.doesNotMatch(context, /محذوف/);
  // سياق الكاشير لا يحمل أي تكلفة حتى بعد التوسيع
  const cashier = ai.buildCashierContext(state, now);
  assert.doesNotMatch(cashier, /تكلفة|55\.50|4\.00 ج\.م — كمية/);
});

test('سياق المدير: سقف المنيو 60 صنفًا مع ذكر الباقي', () => {
  const ai = loadAssistant();
  const now = Date.now();
  const products = Array.from({ length: 65 }, (_, i) => ({
    id: 'p' + i, name: 'صنف ' + i, sellPrice: 10, qty: 1
  }));
  const context = ai.buildStoreContext({ settings: {}, products, sales: [] }, now);
  assert.match(context, /و5 صنفًا آخر في المنيو/);
  assert.doesNotMatch(context, /صنف 64 —/);
});
