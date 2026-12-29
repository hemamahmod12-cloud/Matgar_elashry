const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = ['index.html', 'src/app.js', 'src/cashier.js', 'style.css']
  .map((file) => fs.readFileSync(file, 'utf8')).join('\n'); // التطبيق صار وحدات ES والتنسيق في style.css
const queue = fs.readFileSync('src/offline-queue.js', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');

assert.match(html, /src\/performance-metrics\.min\.js/);
// النموذج الجديد مفعّل بعد ترحيل البيانات v2 (2026-12-14) — لا رجوع للعلم false
// إلا مع إعادة الترحيل والقواعد القديمة (firestore.rules.legacy).
assert.match(html, /const COLLECTIONS_BACKEND_ENABLED = true;/);
assert.match(html, /MatgarCollections\.readState\(currentUser\)/);
assert.match(html, /MatgarCollections\.subscribeOwnSales\(currentUser\.id/);
assert.match(html, /MatgarCollections\.updateSaleKitchenStatus\(/);
assert.match(html, /MatgarCollections\.collection\('auditLog'\)/);
assert.match(html, /MatgarCollections\.collection\('backups'\)/);
assert.match(html, /const pendingSaves = new Map\(\)/);
assert.match(html, /setTimeout\(async \(\) => \{/);
assert.match(html, /function rebuildProductIndex\(\)/);
assert.match(html, /function scheduleRender\(\)/);
assert.equal((html.match(/renderCart\(\); renderPosList\(\); renderStockView\(\); renderReports\(\);/g) || []).length, 0);
assert.match(html, /storage\.cacheHit/);
assert.match(html, /id="walletBalance"/);
assert.match(html, /walletBalance: payment\.walletBalance/);
assert.match(html, /const productsSaved = await save\('products'\)/);
assert.match(html, /لم يتم إغلاق النموذج/);
assert.match(html, /originalFields = \['paymentMethod','cashReceived','walletBalance','discountInput','splitCashAmount','splitCardAmount','splitWalletAmount'\]/);
assert.match(queue, /let dbPromise = null;/);
assert.match(queue, /if \(dbPromise\) return dbPromise;/);
// سجل قديم بلا حالة يُعامل كمعلّق (2026-12-21): يُزامَن ولا يكسر المؤشر.
assert.match(queue, /\(item\.status === 'pending' \|\| !item\.status\) && Number\(item\.attempts \|\| 0\) < MAX_ATTEMPTS && Number\(item\.nextAttemptAt \|\| 0\) <= now/);
assert.match(queue, /recoverStaleSyncing/);
assert.match(queue, /status === 'syncing'/);
assert.match(html, /status:'syncing', attempts:attempt/);
assert.match(html, /const retryDelay = Math\.min\(60000/);
assert.match(html, /status: permanent \|\| exhausted \? 'failed' : 'pending'/);
assert.match(html, /nextAttemptAt:0/);
assert.match(html, /function openSystemHealth\(\)/);
assert.match(html, /function buildBackupPayload\(history\)/);
assert.match(html, /schemaVersion: 2/);
assert.match(html, /const requiredKeys = \['products','sales'\]/);
assert.match(html, /function backupUser\(user\)/);
assert.doesNotMatch(html, /users: state\.users,\s*suppliers/);
assert.match(html, /function applyTheme\(mode = getThemeMode\(\)\)/);
assert.match(html, /matgar-theme-v1/);
assert.match(html, /data-theme-choice/);
assert.match(html, /html\[data-theme="light-mint"\]/);
assert.match(html, /html\[data-theme="light-sky"\]/);
assert.match(html, /html\[data-theme="light-lavender"\]/);
assert.match(html, /data-theme-choice="emerald"/);
assert.match(html, /data-theme-choice="graphite"/);
assert.doesNotMatch(html, /desktop-layout-fix\.css/);
// السمات الست المعتمدة فقط؛ ملفا dark-theme.css وdesktop-layout-fix.css حُذفا.
assert.doesNotMatch(html, /dark-theme\.css/);
assert.doesNotMatch(html, /html\[data-theme="dark"\]/);
assert.match(html, /\.btn:active\{transform:scale\(\.975\)\}/);
assert.match(html, /<form id="loginForm" novalidate>/);
assert.match(html, /loginForm'\)\.addEventListener\('submit'/);
assert.match(html, /id="loginSubmitBtn"/);
assert.match(html, /id="l_username"[^>]+autocomplete="username"/);
assert.match(html, /id="l_password"[^>]+autocomplete="current-password"/);
assert.match(sw, /matgar-elashry-shell-v111/);
assert.match(html, /id="periodReportCard"/);
assert.match(html, /id="monthlySummariesCard"/);
assert.match(html, /function renderPeriodReport\(\)/);
assert.match(html, /function renderMonthlySummaries\(\)/);
assert.match(html, /storePeriodReport/);
assert.match(html, /monthSummaryRange/);
assert.match(html, /id="view-overview"/);
assert.match(html, /data-view="overview"/);
assert.match(html, /function renderOverview\(\)/);
assert.match(html, /storeOverviewSummary/);
assert.doesNotMatch(sw, /dark-theme\.css/);
assert.doesNotMatch(sw, /category-filter-patch\.js/);
assert.match(sw, /\.\/src\/performance-metrics\.min\.js/);
assert.match(sw, /\.\/style\.min\.css/);
assert.doesNotMatch(sw, /desktop-layout-fix\.css/);
assert.match(sw, /\.\/src\/app\.min\.js/);
assert.match(sw, /\.\/src\/cashier\.min\.js/);

const context = { window: {}, performance: { now: () => 100 } };
context.window.performance = context.performance;
vm.createContext(context);
vm.runInContext(fs.readFileSync('src/performance-metrics.js', 'utf8'), context);
context.window.MatgarPerf.start('render');
context.window.MatgarPerf.increment('render.requested', 2);
assert.equal(context.window.MatgarPerf.snapshot().counts['render.requested'], 2);
assert.equal(Object.keys(context.window.MatgarPerf.snapshot().durations).length, 0);
context.window.MatgarPerf.end('render');
assert.equal(context.window.MatgarPerf.snapshot().durations.render.samples, 1);
assert.equal(context.window.MatgarPerf.snapshot().durations.render.p50Ms, 0);
assert.equal(context.window.MatgarPerf.snapshot().durations.render.p95Ms, 0);
assert.equal(context.window.MatgarPerf.snapshot().durations.render.p99Ms, 0);
assert.match(queue, /function getRecord\(clientOperationId\)/);
assert.match(queue, /objectStore\(OUTBOX\).*\.get\(clientOperationId\)/s);
console.log('performance optimization tests: OK');
