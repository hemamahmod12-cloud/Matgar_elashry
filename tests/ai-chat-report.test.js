/* شات المساعد بذاكرة + تقارير + تنبيهات (2026-12-24). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
function load() {
  const store = new Map();
  const ctx = { console, setTimeout, clearTimeout, AbortController,
    window: { localStorage: {
      getItem: k => store.has(k) ? store.get(k) : null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k) } } };
  ctx.globalThis = ctx; vm.createContext(ctx);
  vm.runInContext(read('src/ai-assistant.js'), ctx);
  return { ai: ctx.window.MatgarAI, store };
}
const now = Date.now();
const state = {
  settings: { storeName: 'محل', currency: 'ج.م' },
  products: [
    { id: 'p1', name: 'شاي', sellPrice: 15, qty: 0, minQty: 5, category: 'مشروبات ساخنة' },
    { id: 'p2', name: 'برجر', sellPrice: 110, qty: 20, minQty: 2, category: 'ساندويتشات' }
  ],
  productCosts: [{ id: 'p2', buyPrice: 60 }],
  sales: [{ invoiceNo: 1001, date: now - 3600000, total: 110, paymentMethod: 'نقدي',
    cashierName: 'أحمد', items: [{ name: 'برجر', qty: 1, price: 110 }] }],
  expenses: [{ date: now - 3600000, amount: 50, category: 'أخرى', note: 'x' }],
  shifts: [{ shiftNo: 1, status: 'open', openedAt: now - 7200000, openedByName: 'أحمد', totalSales: 110, salesCount: 1 }]
};
test('ذاكرة شات لكل مستخدم محفوظة ومقصوصة', () => {
  const { ai } = load();
  ai.saveChat('u1', [{ role: 'user', text: 'سلام' }, { role: 'assistant', text: 'أهلًا' }]);
  assert.equal(ai.loadChat('u1').length, 2);
  assert.equal(ai.loadChat('u2').length, 0);
  assert.match(ai.chatHistoryText(ai.loadChat('u1')), /المستخدم: سلام/);
  ai.clearChat('u1');
  assert.equal(ai.loadChat('u1').length, 0);
});
test('تقرير أسبوعي مدير فيه مصروفات وورديات، وكاشير بلا مصروفات/تكاليف', () => {
  const { ai } = load();
  const admin = ai.buildReport(state, 7, 'admin', now);
  assert.equal(admin.total, 110);
  assert.ok(admin.sheets.some(s => s.name === 'المصروفات'));
  assert.ok(admin.sheets.some(s => s.name === 'الورديات'));
  const cashier = ai.buildReport(state, 7, 'cashier', now);
  assert.ok(!cashier.sheets.some(s => s.name === 'المصروفات'));
  assert.doesNotMatch(JSON.stringify(cashier), /60|تكلفة|ربح/);
});
test('تنبيهات: نافد ولا وردية', () => {
  const { ai } = load();
  const utils = { lowStockProducts: () => [{ name: 'شاي', servings: 0 }] };
  const alerts = ai.buildAlerts({ ...state, shifts: [] }, 'cashier', utils, now, {});
  assert.ok(alerts.some(a => a.includes('نافدة')));
  assert.ok(alerts.some(a => a.includes('لا وردية')));
});
test('سياق مدير أغنى وسياق كاشير بلا تكاليف', () => {
  const { ai } = load();
  const admin = ai.buildStoreContext(state, now, null, {});
  assert.match(admin, /مصروفات اليوم/);
  assert.match(admin, /ورديات مفتوحة/);
  assert.match(admin, /أصناف بلا مبيعات/);
  const cashier = ai.buildCashierContext(state, now, null);
  assert.doesNotMatch(cashier, /تكلفة|مصروفات/);
});
test('الشات يفتح دائمًا حتى بلا مفتاح/وحدة', () => {
  const app = read('src/app.js');
  assert.match(app, /الشات يفتح دائمًا/);
  assert.match(app, /aiReportWeekBtn/);
  assert.match(app, /data-ai-quick/);
  assert.match(app, /loadChat\(currentUser\.id\)/);
});
