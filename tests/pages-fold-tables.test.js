/* أسهم طي + المزيد + طاولات + منيو منفصل + سهم رجوع (2026-12-24). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
test('طاولات مهيأة تظهر حتى بلا مبيعات، والافتراضي 3', () => {
  const ctx = { console, window: {} }; ctx.globalThis = ctx; vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  const U = ctx.window.MatgarUtils;
  assert.equal(U.tablePickerOptions([], [], ['طاولة 1','طاولة 4']).map(t => t.name).join(','), 'طاولة 1,طاولة 4');
  assert.equal(U.tablePickerOptions([], []).length, 3);
  assert.match(U.MENU_SECTIONS[0].label, /منيو الأكل/);
  assert.match(U.MENU_SECTIONS[1].label, /منيو المشروبات/);
});
test('أقسام مطوية وزر المزيد وسهم رجوع العملاء', () => {
  const html = read('index.html');
  for (const id of ['currentStockList','purchaseOrdersList','stockCountsList','topProducts','expensesList','lowStockList'])
    assert.match(html, new RegExp('data-more-for="' + id + '"'), id);
  // د-10: زرّا «المزيد» الثابتان في index.html (حركات المخزون
  // وسجل الفواتير) حُذفا — كانا مكررين مع زر ديناميكي؛ التحكم
  // الواحد الآن ديناميكي في app.js (يظهر فقط عند وجود المزيد).
  assert.doesNotMatch(html, /data-more-for="movesList"/);
  assert.doesNotMatch(html, /data-more-for="salesHistory"/);
  const app = read('src/app.js');
  assert.match(app, /stockMovesMoreBtn/, 'زر المزيد الديناميكي لحركات المخزون');
  assert.match(app, /salesHistoryMoreBtn/, 'زر المزيد الديناميكي لسجل الفواتير');
  assert.match(html, /fold-card/);
  assert.match(html, /id="customersBackBtn"/);
  assert.match(html, /id="addTableBtn"/);
  assert.match(html, /id="prodSectionTabs"/);
  const css = read('style.css');
  assert.match(css, /\.limit-6:not\(\.expanded\)>\*:nth-child\(n\+7\)/);
});
test('إضافة طاولة في إدارة الطاولات فقط لا في الطلبات، وحماية المشغولة', () => {
  const cashier = read('src/cashier.js');
  assert.doesNotMatch(cashier, /tablePickerNewName|tablePickAddBtn/);
  const app = read('src/app.js');
  assert.match(app, /data-table-delete/);
  assert.match(app, /عليها طلب مفتوح/);
  assert.match(app, /saveConfiguredTables/);
  assert.match(app, /customersBackBtn/);
});
