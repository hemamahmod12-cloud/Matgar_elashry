/* بطاقة ملخص اليوم في التقارير (2026-12-21):
   مبيعات اليوم وعدد فواتيرها، المقارنة بأمس، وأفضل/أقل صنف مبيعًا
   اليوم (من اللي اتباع فعلًا). الحساب النقي في storeOverviewSummary
   (أُضيف worstItem) والبطاقة في أول شاشة التقارير (مدير فقط).
   بيانات قديمة: فواتير بلا تاريخ/إجمالي تُستبعد، مبالغ نصية صفر،
   يوم بلا مبيعات أمس = changePercent null. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const U = context.window.MatgarUtils;
const appJs = read('src/app.js');
const html = read('index.html');

const now = new Date();
now.setHours(12, 0, 0, 0);
const nowMs = now.getTime();
const hour = 3600 * 1000;
const admin = { id: 'u1', role: 'admin' };
const sale = (overrides = {}) => ({
  id: `s${Math.random()}`, total: 100, date: nowMs - 2 * hour,
  returned: false, items: [{ name: 'شاي', qty: 2, price: 15 }], ...overrides
});

function summary(sales, user = admin) {
  return U.storeOverviewSummary({
    sales, products: [], shifts: [], expenses: [], currentUser: user, nowMs
  });
}

test('اليوم وأمس: إجمالي وعدد فواتير، والمقارنة نسبة صحيحة', () => {
  const s = summary([
    sale({ total: 150 }),
    sale({ total: 50, date: nowMs - 26 * hour }),
    sale({ total: 100, date: nowMs - 26 * hour })
  ]);
  assert.equal(s.today.total, 150);
  assert.equal(s.today.count, 1);
  assert.equal(s.today.yesterdayTotal, 150);
  assert.equal(s.today.yesterdayCount, 2);
  assert.equal(s.today.changePercent, 0);
  const up = summary([
    sale({ total: 150 }),
    sale({ total: 100, date: nowMs - 26 * hour })
  ]);
  assert.equal(up.today.changePercent, 50);
});

test('بلا مبيعات أمس: changePercent null (بلا بيانات للمقارنة)', () => {
  const s = summary([sale({ total: 150 })]);
  assert.equal(s.today.yesterdayTotal, 0);
  assert.equal(s.today.changePercent, null);
  const empty = summary([]);
  assert.equal(empty.today.total, 0);
  assert.equal(empty.today.count, 0);
  assert.equal(empty.today.changePercent, null);
  assert.equal(empty.worstItem, null);
  assert.equal(empty.topItems.length, 0);
});

test('أفضل/أقل صنف اليوم من اللي اتباع فعلًا، والتعادل بالاسم', () => {
  const s = summary([sale({
    items: [
      { name: 'شاي', qty: 5, price: 15 },
      { name: 'قهوة', qty: 2, price: 30 },
      { name: 'عصير', qty: 1, price: 25 }
    ]
  })]);
  assert.equal(s.topItems[0].name, 'شاي');
  assert.equal(s.topItems[0].qty, 5);
  assert.equal(s.worstItem.name, 'عصير');
  assert.equal(s.worstItem.qty, 1);
  const tie = summary([sale({
    items: [
      { name: 'باء', qty: 2, price: 10 },
      { name: 'ألف', qty: 2, price: 10 }
    ]
  })]);
  assert.equal(tie.worstItem.name, 'ألف');
});

test('بيانات قديمة ناقصة: مرتجعة تُستبعد، بلا تاريخ تُستبعد، نصي صفر، بلا اسم يُتخطى', () => {
  const s = summary([
    sale({ total: 100 }),
    sale({ total: 200, returned: true }), // مرتجعة: لا تُحسب
    sale({ total: 'نص', date: undefined, items: [{ name: 'شاي', qty: 3, price: 15 }] }), // بلا تاريخ
    sale({ total: '150', items: [{ name: 'قهوة', qty: '3', price: '30' }] }), // كميات/أسعار نصية
    sale({ total: 50, items: [{ qty: 9, price: 10 }] }) // سطر بلا اسم
  ]);
  assert.equal(s.today.total, 300); // 100 + 150 نصي + 50
  assert.equal(s.today.count, 3);
  assert.equal(s.topItems[0].name, 'قهوة');
  assert.equal(s.worstItem.name, 'شاي');
  assert.equal(s.worstItem.qty, 2);
});

test('البطاقة: حاوية في أول شاشة التقارير، وتُرسم في renderReports للمدير فقط', () => {
  assert.match(html, /id="dailySummaryCard"/);
  const heroIdx = html.indexOf('report-hero');
  const cardIdx = html.indexOf('id="dailySummaryCard"');
  const periodIdx = html.indexOf('id="periodReportCard"');
  assert.ok(cardIdx > heroIdx && cardIdx < periodIdx, 'البطاقة بعد ترويسة التقارير وقبل التقرير الدوري');
  assert.match(appJs, /function renderDailySummaryCard\(\)/);
  assert.match(appJs, /renderReports\(\)\{\s*\n\s*renderDailySummaryCard\(\);/);
  assert.match(appJs, /renderDailySummaryCard[\s\S]*?currentUser\.role !== 'admin'/);
  assert.match(appJs, /ملخص اليوم/);
  assert.match(appJs, /أفضل صنف/);
  assert.match(appJs, /أقل صنف/);
  assert.match(appJs, /بلا بيانات أمس للمقارنة/);
  assert.match(appJs, /worstItem/);
});
