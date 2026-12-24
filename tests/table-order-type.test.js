// عيب الكاشير الحي: «سفري ده مش استلام من المحل — ليه مكرر
// الاختيار؟ وخانة الطاولة المفروض أدوس عليها تفتح لي أختار طاولة».
// التشخيص: takeaway و pickup كانا بلا أي فرق سلوكي في الكود كله،
// وخانة الطاولة نص حر بلا منتقي، والمطبخ يسمي كل طلب بلا مرجع
// «طلب سفري» حتى الصالة والاستلام.
// الإصلاح: أربعة أنواع متمايزة فعلًا (صالة بطاولة من منتقي يفتح
// بالضغط على الخانة + «بدون طاولة» صريحة، سفري فوري، توصيل
// بعنوان، استلام باسم مستلم إجباري) وتسمية مطبخ صحيحة لكل نوع.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const cashier = read('src/cashier.js');
const app = read('src/app.js');
const indexHtml = read('index.html');
const thermal = read('src/thermal-print.js');

const context = { window: {}, console, TextEncoder };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const utils = context.window.MatgarUtils;

// 1) أربعة أنواع بتسميات متمايزة ومتطلبات مختلفة فعلًا.
assert.equal(utils.ORDER_TYPES.map((t) => t.value).join(','),
  'dine_in,takeaway,delivery,pickup');
assert.equal(utils.ORDER_TYPES.map((t) => t.label).join(','),
  'صالة,سفري,توصيل,استلام');
assert.equal(new Set(utils.ORDER_TYPES.map((t) => t.hint)).size, 4,
  'كل نوع له شرح مختلف — لا تكرار');
assert.equal(utils.orderTypeMeta('dine_in').needsTable, true);
assert.equal(utils.orderTypeMeta('delivery').needsAddress, true);
assert.equal(utils.orderTypeMeta('pickup').needsCustomerName, true);
assert.notEqual(utils.orderTypeMeta('takeaway').needsTable, true);
assert.notEqual(utils.orderTypeMeta('takeaway').needsCustomerName, true);
assert.notEqual(utils.orderTypeMeta('takeaway').needsAddress, true);
assert.equal(utils.normalizeOrderType('pickup'), 'pickup');
assert.equal(utils.normalizeOrderType(''), 'dine_in');
assert.equal(utils.normalizeOrderType('garbage'), 'dine_in');

// 2) محاكاة كل نوع طلب: المرجع الذي يرتبط بالفاتورة وتسمية المطبخ.
const label = (orderType, reference, customerName) =>
  utils.orderLabelForSale({ restaurantOrder: { orderType, reference }, customerName });
assert.equal(label('dine_in', 'طاولة 4'), 'صالة · طاولة 4');
assert.equal(label('dine_in', ''), 'صالة — بدون طاولة');
assert.equal(label('takeaway', ''), 'سفري');
assert.equal(label('delivery', ''), 'توصيل');
assert.equal(label('pickup', '', 'محمد'), 'استلام · محمد');
assert.equal(label('pickup', '', ''), 'استلام');
assert.equal(utils.orderLabelForSale({}), 'سفري', 'فاتورة قديمة بلا نوع طلب');

// 3) منتقي الطاولات: افتراضي 12 متاحة، ومشغولة/متاحة من المبيعات.
const defaults = utils.tablePickerOptions([]);
assert.equal(defaults.length, 3);
assert.equal(defaults[0].name, 'طاولة 1');
assert.equal(defaults.every((t) => !t.busy), true);

const now = Date.now();
const sales = [
  { invoiceNo: 1001, date: now - 3000, returned: false, kitchenStatus: 'preparing',
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 4' } },
  { invoiceNo: 1002, date: now - 2000, returned: false, kitchenStatus: 'served',
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2' } },
  { invoiceNo: 1003, date: now - 1000, returned: true, kitchenStatus: 'new',
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 7' } },
  { invoiceNo: 1004, date: now, returned: false, kitchenStatus: 'new',
    restaurantOrder: { orderType: 'takeaway', reference: 'طاولة 9' } }
];
const options = utils.tablePickerOptions(sales);
const byName = Object.fromEntries(options.map((t) => [t.name, t]));
assert.equal(byName['طاولة 4'].busy, true);
assert.equal(byName['طاولة 4'].invoiceNo, 1001);
assert.equal(byName['طاولة 2'].busy, false, 'قُدّم الطلب فالطاولة متاحة');
assert.equal(byName['طاولة 7'], undefined, 'المسترجع لا يحجز طاولة');
assert.equal(byName['طاولة 9'], undefined, 'مرجع السفري ليس طاولة');
// أحدث طلب على نفس الطاولة هو الحاكم.
const reopened = utils.tablePickerOptions([
  { invoiceNo: 1005, date: now - 5000, returned: false, kitchenStatus: 'served',
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 4' } },
  { invoiceNo: 1006, date: now, returned: false, kitchenStatus: 'new',
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 4' } }
]);
assert.equal(reopened[0].busy, true);
assert.equal(reopened[0].invoiceNo, 1006);

// 4) التوصيل في الواجهة: الخيارات الأربعة في القائمتين، بلا تسميات قديمة.
for (const html of [indexHtml, cashier]) {
  for (const text of ['>صالة<', '>سفري<', '>توصيل<', '>استلام<']) {
    assert.ok(html.includes(text), `ينقص خيار ${text}`);
  }
  assert.equal(html.includes('داخل المطعم'), false);
  assert.equal(html.includes('استلام من الفرع'), false);
  assert.equal(html.includes('دليفري'), false);
}
assert.match(thermal, /dine_in: 'صالة'/);
assert.match(thermal, /pickup: 'استلام'/);

// 5) الضغط على خانة الطاولة يفتح المنتقي في الشاشتين، مع «بدون طاولة».
assert.match(cashier, /function openTablePicker\(prefix\)/);
assert.match(cashier, /getElementById\('orderReference'\)\?\.addEventListener\('click'/);
assert.match(cashier, /getElementById\('payOrderReference'\)\.addEventListener\('click'/);
assert.match(cashier, /openTablePicker\('pay'\)/);
assert.match(cashier, /id="tablePickNoneBtn"[^>]*>بدون طاولة/);
assert.match(cashier, /data-table-pick=/);
assert.match(cashier, /syncReferenceField\('pay'\)/);
assert.match(cashier, /syncReferenceField\(''\)/);
assert.match(indexHtml, /id="orderTypeHint"/);
assert.match(cashier, /id="payOrderTypeHint"/);
assert.match(cashier, /id="payReferenceHint"/);

// 6) الاستلام بلا اسم مستلم مرفوض قبل تأكيد البيع، والمطبخ بالتسمية الصحيحة.
assert.match(cashier, /orderMeta\.orderType === 'pickup' && !customer\.name/);
assert.match(cashier, /طلب الاستلام يحتاج اسم العميل المستلم/);
assert.match(app, /MatgarUtils\.orderLabelForSale\(sale\)/);
assert.equal(app.includes("'طلب سفري'"), false, 'لا تسمية سفري احتياطية خاطئة');
assert.match(cashier, /MatgarUtils\.tablePickerOptions\(\s*MatgarUtils\.mergeSalesById\(state\.operationalSales, state\.sales\)/);
