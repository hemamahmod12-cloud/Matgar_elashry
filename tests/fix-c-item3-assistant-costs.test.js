/* إصلاح C — بند 3: سياق المدير للمساعد كان يرسل تكاليف الشراء
   إلى Google (معلَن في النص لكن بلا خيار). بعد الإصلاح:
   الافتراضي استبعاد التكاليف تمامًا من السياق، ولا تُرسل إلا
   إن فعّل المدير ذلك صراحة من الإعدادات
   (settings.assistantIncludeCosts === true).
   بيانات قديمة: إعدادات بلا الحقل (افتراضي مستبعَد)، buyPrice
   نصي/غائب، productCosts قديمة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');

function loadAssistant() {
  const context = { console, window: {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/ai-assistant.js'), context);
  return context.window.MatgarAI;
}

const NOW = new Date(2026, 11, 24, 12, 0, 0).getTime();

function stateWithCosts(includeCosts) {
  return {
    settings: {
      currency: 'ج.م', storeName: 'المحل',
      ...(includeCosts === undefined ? {} : { assistantIncludeCosts: includeCosts })
    },
    products: [
      { id: 'p1', name: 'شاي', sellPrice: 10, buyPrice: '3', qty: 5 },
      { id: 'p2', name: 'قهوة', sellPrice: 20, qty: 0 }
    ],
    productCosts: [{ id: 'p1', buyPrice: 3, recipeCost: 2.5 }],
    sales: [], expenses: [], shifts: []
  };
}

test('بند 3: الافتراضي (بلا إعداد) يستبعد التكاليف من سياق المدير', () => {
  const ai = loadAssistant();
  const ctx = ai.buildStoreContext(stateWithCosts(undefined), NOW, null, null);
  assert.ok(!/تكلفة/.test(ctx), 'لا كلمة تكلفة في السياق: ' + ctx);
  assert.ok(!/3\.00|2\.50/.test(ctx), 'لا رقم تكلفة ظاهر');
  assert.ok(/شاي/.test(ctx) && /بيع 10\.00/.test(ctx), 'سعر البيع ظاهر');
});

test('بند 3: إعداد false صريح يستبعد التكاليف', () => {
  const ai = loadAssistant();
  const ctx = ai.buildStoreContext(stateWithCosts(false), NOW, null, null);
  assert.ok(!/تكلفة/.test(ctx), 'لا تكلفة مع false');
});

test('بند 3: تفعيل صريح من المدير وحده يضمّ التكاليف', () => {
  const ai = loadAssistant();
  const ctx = ai.buildStoreContext(stateWithCosts(true), NOW, null, null);
  assert.ok(/تكلفة 2\.50/.test(ctx), 'التكلفة ظاهرة عند التفعيل الصريح');
  assert.ok(/تكلفة 3\.00|غير مسجلة/.test(ctx), 'تكلفة الصنف الثاني محسوبة أو معلنة غيابها');
});

test('بند 3: الإعداد الافتراضي في DEFAULT_SETTINGS مستبعَد، والواجهة تعرض الخيار', () => {
  assert.match(appSrc, /assistantIncludeCosts:\s*false/, 'الافتراضي false في DEFAULT_SETTINGS');
  assert.match(appSrc, /s_assistantIncludeCosts/, 'حقل الإعداد موجود في شاشة الإعدادات');
  assert.match(appSrc, /assistantIncludeCosts/, 'collectSettingsForm يقرأ الحقل');
  assert.match(appSrc, /تكاليف الشراء.*لا تُرسل|لا تُرسل.*تكاليف/i,
    'نص الإفصاح يذكر أن التكاليف لا تُرسل افتراضيًا');
});

test('بند 3: سياق الكاشير بلا تكاليف أصلًا', () => {
  const ai = loadAssistant();
  const ctx = ai.buildCashierContext(stateWithCosts(true), NOW, null);
  assert.ok(!/تكلفة/.test(ctx), 'الكاشير بلا تكاليف حتى مع التفعيل');
});
