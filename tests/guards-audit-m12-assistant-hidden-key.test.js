/* م-12: سياق الكاشير بلا أصناف مخفية، والمفتاح المحلي يُمسح عند الخروج. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
function loadAi() {
  const store = new Map();
  const ctx = { window: { localStorage: {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  } } };
  vm.createContext(ctx);
  vm.runInContext(read('src/ai-assistant.js'), ctx);
  return { ai: ctx.window.MatgarAI, store };
}

test('م-12: المخفي بكل صيغه القديمة خارج سياق الكاشير والأكثر مبيعًا', () => {
  const { ai } = loadAi();
  const now = Date.now();
  const ctxText = ai.buildCashierContext({
    settings: { currency: 'ج.م' },
    products: [
      { id: 1, name: 'شاي ظاهر', sellPrice: 10, qty: 5, active: true },
      { id: 2, name: 'خامة سرية', sellPrice: 0, qty: 99, active: false },
      { id: 3, name: 'مخفي نصي', sellPrice: 20, qty: 5, active: 'false' },
      { id: 4, name: 'مخفي صفر', sellPrice: 20, qty: 5, active: 0 },
      { id: 5, name: 'مخفي فراغات', sellPrice: 20, qty: 5, active: ' FALSE ' },
      { id: 6, name: 'قديم بلا active', sellPrice: 15, qty: 3 },
      { id: 7, name: 'محذوف', sellPrice: 15, qty: 3, deleted: 'true' }
    ],
    sales: [{ date: now, items: [
      { name: 'خامة سرية', qty: 50 }, { name: 'شاي ظاهر', qty: 2 }
    ] }]
  }, now);
  assert.match(ctxText, /شاي ظاهر/);
  assert.match(ctxText, /قديم بلا active/);
  for (const hidden of ['خامة سرية', 'مخفي نصي', 'مخفي صفر', 'مخفي فراغات', 'محذوف']) {
    assert.doesNotMatch(ctxText, new RegExp(hidden), hidden);
  }
});

test('م-12: الخروج يمسح المفتاح المحلي حتى لو وحدة المساعد غير محملة', () => {
  const app = read('src/app.js');
  const logout = app.slice(app.indexOf('function logout(reason)'),
    app.indexOf('function logout(reason)') + 1600);
  // بند 15 (2026-12-29): المسح صار عبر clearSensitiveLocalDataOnLogout
  // الموحدة (مفتاح + محادثة + طباعة) — اختيار المفاتيح سلوكيًا في
  // tests/device-wipe-logout-2026-12-29.test.js، وهنا الربط فقط.
  assert.match(logout, /clearSensitiveLocalDataOnLogout\(\)/);
  assert.match(read('src/shared-utils.js'), /LOGOUT_CLEAR_KEYS = \[[^\]]*'matgar-gemini-key-v1'/);
  // المدير بعد الدخول يعتمد على السحابة: مخزنها يُحقن للمدير فقط.
  assert.match(app, /assistantAllowed\(currentUser\)[\s\S]{0,300}setCloudKeyStore/);
});
