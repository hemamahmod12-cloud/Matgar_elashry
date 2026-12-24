/* إصلاح C — بند 2: تقارير المساعد للكاشير كانت تعطي إجماليات
   مالية (إجمالي مبيعات، متوسط فاتورة، إيراد أصناف، فواتير
   بإجمالياتها) بما يناقض وعد «بلا إجماليات مالية» في سياق
   الكاشير. بعد الإصلاح: تقرير الكاشير أعداد وأسماء فقط — بلا
   أي مبلغ مالي وبلا تكاليف وبلا أرباح. تقرير المدير كما هو.
   بيانات قديمة: إجماليات نصية، فواتير بلا تاريخ، أصناف بلا اسم. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadAssistant() {
  const context = { console, window: {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/ai-assistant.js'), context);
  return context.window.MatgarAI;
}

const NOW = new Date(2026, 11, 24, 12, 0, 0).getTime();
const HOUR = 60 * 60 * 1000;

function stateWithSales() {
  return {
    settings: { currency: 'ج.م', storeName: 'المحل' },
    products: [
      { id: 'p1', name: 'شاي', sellPrice: 10, buyPrice: 3, qty: 5, minQty: 1 },
      { id: 'p2', name: 'قهوة', sellPrice: 20, buyPrice: 8, qty: 0, minQty: 1 }
    ],
    productCosts: [{ id: 'p1', buyPrice: 3, recipeCost: 3 }],
    sales: [
      { invoiceNo: 1001, total: '150.50', date: NOW - 2 * HOUR, cashierName: 'أحمد',
        items: [{ name: 'شاي', qty: 3, price: 10 }, { name: 'قهوة', qty: 2, price: 20 }] },
      { invoiceNo: 1002, total: 80, date: NOW - 3 * HOUR, cashierName: 'منى',
        items: [{ name: 'شاي', qty: 8, price: 10 }] },
      // قديمة: بلا تاريخ (لا تدخل الفترة)، وإجمالي نصي فاسد
      { invoiceNo: 1003, total: 'فساد', items: [{ name: 'شاي', qty: 1, price: 10 }] }
    ],
    expenses: [{ amount: 500, date: NOW - HOUR, category: 'إيجار' }],
    shifts: []
  };
}

// أي رقم مالي في نص التقرير = تسريب: مبالغ بصيغة x.xx ج.م أو
// أرقام مبيعات/إيراد/متوسط. الأعداد المسموحة: عدد الفواتير
// وكميات الأصناف فقط.
function moneyLeak(text) {
  const hits = [];
  if (/\d+\.\d{2}\s*ج\.م/.test(text)) hits.push('مبلغ عشري بالعملة');
  if (/إجمالي المبيعات|متوسط الفاتورة|الإيراد|المصروفات|أرباح|تكلفة/.test(text)) hits.push('كلمة مالية');
  return hits;
}

test('بند 2: تقرير الكاشير بلا أي إجمالي مالي أو تكلفة أو ربح', () => {
  const ai = loadAssistant();
  const report = ai.buildReport(stateWithSales(), 7, 'cashier', NOW);
  assert.deepEqual(moneyLeak(report.summary), [], 'الملخص بلا مال: ' + report.summary);
  const allText = report.sheets.map(s => s.rows.flat().join(' ')).join('\n');
  assert.deepEqual(moneyLeak(allText), [], 'أوراق Excel بلا مال');
  assert.ok(!/150|80|500/.test(allText), 'لا مبلغ بيع/مصروف ظاهر');
  assert.ok(report.summary.includes('2'), 'عدد الفواتير ظاهر (2)');
  assert.ok(/شاي/.test(report.summary + allText), 'أسماء الأصناف ظاهرة');
  assert.equal(report.total, null, 'حقل total لا يسرّب مبلغًا للكاشير');
  assert.equal(JSON.stringify(report.sheets.map(s => s.name)), JSON.stringify(['ملخص', 'أفضل الأصناف']),
    'بلا ورقة فواتير بإجماليات ولا ورقة مصروفات للكاشير');
});

test('بند 2: تقرير الكاشير بلا مبيعات يبقى بلا مال', () => {
  const ai = loadAssistant();
  const empty = { settings: { currency: 'ج.م' }, products: [], sales: [], expenses: [] };
  const report = ai.buildReport(empty, 7, 'cashier', NOW);
  assert.deepEqual(moneyLeak(report.summary + report.sheets.flatMap(s => s.rows.flat()).join(' ')), []);
  assert.ok(report.summary.includes('0'), 'صفر فواتير ظاهر');
});

test('بند 2: تقرير المدير كما هو — إجماليات ومصروفات', () => {
  const ai = loadAssistant();
  const report = ai.buildReport(stateWithSales(), 7, 'admin', NOW);
  assert.ok(report.summary.includes('230.50'), 'إجمالي المدير ظاهر');
  assert.ok(/المصروفات/.test(report.summary), 'مصروفات المدير ظاهرة');
  assert.ok(report.sheets.some(s => s.name === 'الفواتير'), 'ورقة الفواتير للمدير');
  assert.ok(report.sheets.some(s => s.name === 'المصروفات'), 'ورقة المصروفات للمدير');
  assert.equal(report.total, 230.5);
});

test('بند 2: دور مجهول يُعامل ككاشير (الأضيق) لا كمدير', () => {
  const ai = loadAssistant();
  const report = ai.buildReport(stateWithSales(), 7, 'guest', NOW);
  assert.deepEqual(moneyLeak(report.summary), []);
  assert.equal(report.total, null);
});
