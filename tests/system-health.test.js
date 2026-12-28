// صحة النظام: سجل الأخطاء يجمّع التكرار بعدّاد والأحدث أولًا بحد 50، وملخصه يعدّ المميز — فحص نقي بلا واجهة.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('src/app.js');
const cashier = read('src/cashier.js');
const shared = read('src/shared-utils.js');
const html = read('index.html');
const css = read('style.css');
const sw = read('sw.js');

const context = { window: {}, console };
vm.createContext(context);
vm.runInContext(shared, context);
const utils = context.window.MatgarUtils;
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();

// سجل الأخطاء النقي: تجميع التكرار بعدّاد، الأحدث أولًا، حد الحجم.
let log = [];
log = utils.addHealthError(log, { source: 'حفظ البيانات (products)', message: 'permission-denied' }, now);
log = utils.addHealthError(log, { source: 'حفظ البيانات (products)', message: 'permission-denied' }, now + 1000);
log = utils.addHealthError(log, { source: 'خطأ في الواجهة', message: 'boom' }, now + 2000);
assert.equal(log.length, 2);
assert.equal(log[0].source, 'خطأ في الواجهة');
assert.equal(log[1].count, 2);
assert.equal(log[1].at, now);
assert.equal(log[1].lastAt, now + 1000);
for (let i = 0; i < 80; i += 1) {
  log = utils.addHealthError(log, { source: 'مصدر', message: `خطأ ${i}` }, now + 3000 + i);
}
assert.equal(log.length, utils.HEALTH_ERROR_LOG_MAX);
assert.equal(utils.HEALTH_ERROR_LOG_MAX, 50);
const summary = utils.healthErrorSummary(log);
assert.equal(summary.distinct, 50);
assert.ok(summary.occurrences >= 50);
assert.equal(utils.healthErrorSummary([]).distinct, 0);

// التنقية: لا بريد ولا كلمة سر ولا رمز طويل يصل للسجل.
const dirty = utils.addHealthError([], {
  source: 'دخول',
  message: 'failed for manager@example.com password=hunter2 token abcdefghijklmnopqrstuvwxyz0123456789'
}, now);
assert.doesNotMatch(dirty[0].message, /manager@example\.com|hunter2|abcdefghijklmnopqrstuvwxyz0123456789/);
assert.match(dirty[0].message, /مخفي/);
assert.ok(utils.sanitizeHealthMessage('x'.repeat(500)).length <= 300);

// فحوص الصحة: حالة سليمة كلها ✓ للمدير.
const healthyInput = {
  nowMs: now, isAdmin: true, currentUserId: 'admin1',
  online: true, cloud: true, storageMode: 'firebase', dataLoadFailed: false,
  lastSyncAt: now - 60000, lastSyncLatencyMs: 120,
  queueItems: [],
  backup: { lastSuccessAt: now - DAY, lastFailureAt: 0 },
  shifts: [{ id: 's1', shiftNo: 3, status: 'open', openedAt: now - 2 * 3600000, openedById: 'admin1' }],
  sales: [{ id: '1', invoiceNo: 1001, date: now - 600000, kitchenStatus: 'preparing', cashierId: 'admin1' }],
  products: [{ id: 'p1', name: 'قهوة', qty: 20, minQty: 5, active: true }],
  sw: { supported: true, active: true, waiting: false, cacheVersion: 'v27' },
  localBytes: 1024 * 1024, quotaBytes: 100 * 1024 * 1024,
  perfDurations: { loadAll: { lastMs: 400, samples: 3 } },
  errorLog: []
};
const healthy = utils.systemHealthChecks(healthyInput);
assert.equal(healthy.overall, 'ok');
assert.equal(healthy.badCount, 0);
assert.equal(healthy.warnCount, 0);
assert.ok(healthy.checks.every(check => check.status === 'ok' || check.status === 'info'));
for (const id of ['connection', 'lastSync', 'queue', 'backup', 'shift', 'kitchen', 'stock', 'data', 'sw', 'storage', 'perf', 'errors']) {
  assert.ok(healthy.checks.some(check => check.id === id), `missing check ${id}`);
}

// عملية معلقة وفاشلة تظهر بحالتها وأقدمها.
const queueHealth = utils.systemHealthChecks({
  ...healthyInput,
  queueItems: [
    { status: 'pending', createdAt: now - 3600000 },
    { status: 'failed', createdAt: now - 2 * 3600000, lastError: 'insufficient-stock' }
  ]
});
const queueCheck = queueHealth.checks.find(check => check.id === 'queue');
assert.equal(queueCheck.status, 'bad');
assert.match(queueCheck.detail, /1 عملية فشلت/);
assert.match(queueCheck.detail, /insufficient-stock/);
assert.equal(queueHealth.overall, 'bad');

// نسخة مستحقة وفاشلة تظهر إن كان التنزيل التلقائي مفعّلًا صراحة.
const dueBackup = utils.systemHealthChecks({ ...healthyInput, backup: { autoEnabled: true, lastSuccessAt: now - 8 * DAY, lastFailureAt: 0 } });
assert.equal(dueBackup.checks.find(check => check.id === 'backup').status, 'warn');
const failedBackup = utils.systemHealthChecks({ ...healthyInput, backup: { autoEnabled: true, lastSuccessAt: now - DAY, lastFailureAt: now - 3600000 } });
assert.equal(failedBackup.checks.find(check => check.id === 'backup').status, 'bad');
const noBackup = utils.systemHealthChecks({ ...healthyInput, backup: { autoEnabled: true, lastSuccessAt: 0, lastFailureAt: 0 } });
assert.equal(noBackup.checks.find(check => check.id === 'backup').status, 'warn');
// الإيقاف الافتراضي/الصريح معلومة لا تحذير، حتى لو النسخة مستحقة.
for (const backup of [
  { lastSuccessAt: now - 8 * DAY, lastFailureAt: now - 3600000 },
  { autoEnabled: false, lastSuccessAt: 0, lastFailureAt: 0 }
]) {
  const disabledBackup = utils.systemHealthChecks({ ...healthyInput, backup });
  const check = disabledBackup.checks.find(item => item.id === 'backup');
  assert.equal(check.status, 'info');
  assert.match(check.detail, /التنزيل التلقائي متوقف/);
}

// وردية طويلة، مطبخ قديم، مخزون نافد، أخطاء مسجلة.
const troubled = utils.systemHealthChecks({
  ...healthyInput,
  shifts: [{ id: 's1', shiftNo: 1, status: 'open', openedAt: now - 30 * 3600000, openedById: 'admin1' }],
  sales: [{ id: '1', invoiceNo: 1001, date: now - 5 * 3600000, kitchenStatus: 'new', cashierId: 'admin1' }],
  products: [
    { id: 'p1', name: 'قهوة', qty: 0, minQty: 5, active: true },
    { id: 'p2', name: 'شاي', qty: 2, minQty: 5, active: true }
  ],
  errorLog: utils.addHealthError([], { source: 'حفظ', message: 'x' }, now)
});
assert.equal(troubled.checks.find(check => check.id === 'shift').status, 'warn');
assert.equal(troubled.checks.find(check => check.id === 'kitchen').status, 'bad');
assert.equal(troubled.checks.find(check => check.id === 'stock').status, 'bad');
assert.match(troubled.checks.find(check => check.id === 'stock').detail, /قهوة/);
assert.equal(troubled.checks.find(check => check.id === 'errors').status, 'warn');

// الكاشير: لا نسخ احتياطي ولا مخزون، ولا يرى إلا ورديته ومطبخه.
const cashierHealth = utils.systemHealthChecks({
  ...healthyInput, isAdmin: false, currentUserId: 'cash1', backup: null,
  shifts: [
    { id: 's1', shiftNo: 1, status: 'open', openedAt: now - 30 * 3600000, openedById: 'other' },
    { id: 's2', shiftNo: 2, status: 'open', openedAt: now - 3600000, openedById: 'cash1' }
  ],
  sales: [{ id: '1', invoiceNo: 1001, date: now - 5 * 3600000, kitchenStatus: 'new', cashierId: 'other' }],
  products: [{ id: 'p1', name: 'قهوة', qty: 0, minQty: 5, active: true }]
});
assert.equal(cashierHealth.checks.some(check => check.id === 'backup'), false);
assert.equal(cashierHealth.checks.some(check => check.id === 'stock'), false);
assert.equal(cashierHealth.checks.find(check => check.id === 'shift').status, 'ok');
assert.equal(cashierHealth.checks.find(check => check.id === 'kitchen').status, 'ok');

// الالتقاط العام مثبّت مبكرًا في index.html قبل الوحدات، ويبقى بعد التحديث.
assert.match(html, /installHealthErrorCapture/);
assert.match(html, /matgar-health-errors-v1/);
assert.match(html, /addEventListener\('error'/);
assert.match(html, /addEventListener\('unhandledrejection'/);
assert.ok(html.indexOf('installHealthErrorCapture') < html.indexOf('src/app.min.js'));

// مصادر الأخطاء موصولة صراحة: حفظ، اشتراكات، مزامنة، بيع، نسخ احتياطي.
assert.match(app, /function recordHealthError\(source, error\)/);
assert.match(app, /recordHealthError\(`حفظ البيانات \(\$\{which\}\)`/);
assert.match(app, /onSubscriptionError\('المنتجات'\)/);
assert.match(app, /onSubscriptionError\('المبيعات'\)/);
assert.doesNotMatch(app, /subscribeProducts\([\s\S]{0,300}\(\) => \{\}\)/);
assert.match(app, /recordHealthError\('تحميل بيانات المحل', e\)/);
assert.match(app, /recordHealthError\('النسخة الاحتياطية السحابية', e\)/);
assert.match(cashier, /recordHealthError\('تأكيد البيع', e\)/);
assert.match(cashier, /recordHealthError\('مزامنة فاتورة دون اتصال', error\)/);

// آخر مزامنة تُحدَّث من التحميل والحفظ والاشتراك، لا من الأوفلاين فقط.
assert.match(app, /storageMode = 'firebase';\s*\n\s*markCloudSyncSuccess\(\);/);
assert.match(app, /markCloudSyncSuccess\(\); invalidateProductIndex\(\); rerender\(\);/);

// اللوحة: فحوص + سجل أخطاء للمدير + مسح للمدير + فحص اتصال بمستند واحد.
assert.match(app, /systemHealthChecks\(\{/);
assert.match(app, /id="healthClearErrorsBtn"/);
assert.match(app, /h\.isAdmin \? `<div class="card">\s*\n\s*<div class="row between" style="gap:8px;"><b>سجل الأخطاء/);
assert.match(app, /collection\('settings'\)\.doc\('main'\)\.get\(\)/);
assert.match(app, /if\(!currentUser \|\| currentUser\.role !== 'admin'\) return;\s*\n\s*const started = performance\.now\(\);/);
assert.match(app, /esc\(item\.message\)/);
assert.match(app, /esc\(check\.detail\)/);

// الشارة على مدخل الصحة وزر الإعدادات، دون نوافذ منبثقة للأخطاء الصغيرة.
assert.match(app, /id="systemHealthBadge"/);
assert.match(app, /health-gear-dot/);
assert.match(app, /function updateHealthBadge\(force = false\)/);
assert.match(css, /\.health-check\{/);
assert.match(css, /\.health-gear-dot\{/);

// كاش SW رُفع لأن ملفات مخزنة تغيّرت، وأقواس CSS متوازنة.
assert.match(sw, /matgar-elashry-shell-v94/);
assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);

console.log('system-health: ok');
