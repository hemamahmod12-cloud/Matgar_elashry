const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// دفعة التنظيف وتفوق الأداء (2026-12-17): تثبيت ما نُفّذ حتى لا يرجع
// الميت أو العمل المتكرر في تعديل لاحق دون انتباه.
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('style.css', 'utf8');
const app = fs.readFileSync('src/app.js', 'utf8');
const cashier = fs.readFileSync('src/cashier.js', 'utf8');
const repo = fs.readFileSync('src/collections-repository.js', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');

// السكربتات الكلاسيكية السفلية مؤجلة: لا تحجب تحليل الصفحة، وترتيب
// تنفيذها محفوظ قبل وحدة app.js.
for (const file of ['shared-utils', 'performance-metrics', 'sale-calculator', 'store-repository',
  'collections-repository', 'offline-queue', 'offline-status']) {
  assert.match(html, new RegExp(`<script defer src="src/${file}\\.min\\.js"></script>`), file);
}
assert.ok(html.indexOf('src/offline-status.min.js') < html.indexOf('type="module" src="src/app.min.js"'));

// الكود الميت المؤكد محذوف، والمقصود بقاؤه باقٍ.
assert.doesNotMatch(repo, /function functionsApi/);
assert.ok(!fs.existsSync('category-filter-patch.js'), 'stub فحص CI حُذف مع إصلاح ci.yml');
assert.ok(!fs.existsSync('functions'), 'مجلد functions حُذف 2026-12-21 — دوال لم تُنشر قط');

// لا متغير CSS معرّف بلا استخدام، ولا مستخدم بلا تعريف.
const defined = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
const used = new Set([...(css + app + cashier + html).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
assert.deepEqual([...defined].filter((v) => !used.has(v)), []);
assert.deepEqual([...used].filter((v) => !defined.has(v)), []);
assert.equal((css.match(/^\.gear\{/gm) || []).length, 1, 'لا تكرار لمحدد .gear');

// حارس إعادة كتابة العلامة في كل renderAll.
assert.match(app, /if\(brandingKey === lastBrandingKey\) return;/);

// اختصار البحث موثق في الواجهة وموصول فعلًا.
assert.match(cashier, /ctrlKey \|\| e\.metaKey\) && e\.key\.toLowerCase\(\) === 'k'/);
assert.match(html, /class="kbd-hint"/);
assert.match(css, /@media \(hover:hover\) and \(pointer:fine\)\{\.kbd-hint\{display:block\}\}/);

// أهداف لمس 44 وتباين placeholder في السمة الزمردية.
assert.match(css, /\.btn-sm\{min-height:44px;/);
assert.match(css, /\.chip\{flex:0 0 auto;min-height:44px;/);
assert.match(css, /--faint:#5f6f66;/);

assert.match(sw, /matgar-elashry-shell-v102/);

// حساب التقرير بتمريرة واحدة: أرقام معروفة ثابتة (نفس ما قبل التحسين).
const sandbox = { window: {}, console };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync('src/shared-utils.js', 'utf8'), sandbox);
const U = sandbox.window.MatgarUtils;
const day = 86400000;
const now = new Date('2026-12-17T12:00:00').getTime();
const sales = [
  { id: 's1', date: now - day, total: 200, tax: 20, discount: 10, paymentMethod: 'نقدي', shiftId: 'sh1',
    items: [{ productId: 'a', name: 'كابتشينو', qty: 2, price: 100, buyPrice: 40, discount: 5 }] },
  { id: 's2', date: now - 2 * day, total: 100, tax: 10, discount: 0, paymentMethod: 'بطاقة', shiftId: 'sh1',
    items: [{ productId: 'b', name: 'برجر', qty: 1, price: 100, buyPrice: 50 }] },
  { id: 's3', date: now - day, total: 50, returned: true, paymentMethod: 'نقدي', shiftId: 'sh1', items: [] }
];
const report = U.storePeriodReport({
  sales,
  expenses: [{ id: 'e1', category: 'خامات', amount: 80, date: now - day }],
  shifts: [{ id: 'sh1', shiftNo: 1, openedAt: now - 2 * day, closedAt: now - day, openedByName: 'أحمد',
    openingCash: 500, status: 'closed' }],
  products: [
    { id: 'a', name: 'كابتشينو', category: 'مشروبات', active: true },
    { id: 'b', name: 'برجر', category: 'أكل', active: true }
  ],
  deletedProducts: [],
  startMs: now - 7 * day,
  endMs: now
});
assert.equal(report.totals.revenue, 300);
assert.equal(report.totals.expenses, 80);
assert.equal(report.totals.net, 220);
assert.equal(report.totals.margin, (100 - 40) * 2 - 5 - 10 + (100 - 50));
assert.equal(report.totals.invoiceCount, 2);
assert.equal(report.totals.returnsCount, 1);
assert.equal(report.totals.returnsTotal, 50);
assert.equal(report.daily.reduce((sum, d) => sum + d.revenue, 0), 300);
assert.equal(report.shifts[0].invoiceCount, 2);
assert.equal(report.shifts[0].cashSales, 200);

console.log('cleanup-performance: OK');
