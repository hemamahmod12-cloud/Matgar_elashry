const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const app = read('src/app.js');
const shared = read('src/shared-utils.js');
const sw = read('sw.js');

// منطق الجدولة النقي: 7 أيام مرت/لم تمر، بلا آخر نسخة، تاريخ مستقبلي.
const context = { window: {}, console };
vm.createContext(context);
vm.runInContext(shared, context);
const utils = context.window.MatgarUtils;
const DAY = 24 * 60 * 60 * 1000;
const now = Date.now();
assert.equal(utils.WEEKLY_BACKUP_INTERVAL_MS, 7 * DAY);
assert.equal(utils.weeklyBackupDue(0, now), true);
assert.equal(utils.weeklyBackupDue(null, now), true);
assert.equal(utils.weeklyBackupDue(now - 6 * DAY, now), false);
assert.equal(utils.weeklyBackupDue(now - 7 * DAY, now), true);
assert.equal(utils.weeklyBackupDue(now - 8 * DAY, now), true);
assert.equal(utils.weeklyBackupDue(now - 6 * DAY - 60 * 1000, now), false);
assert.equal(utils.weeklyBackupDue(now + DAY, now), false);

// لا تنزيل تلقائي أبدًا بأمر صاحب المنصة: لا مسار تشغيل تلقائي،
// ولا مفتاح تفعيل، ولا بانر — اليدوي من الإعدادات فقط.
assert.doesNotMatch(app, /maybeAutoWeeklyBackup|weeklyAutoBackupEnabled|weeklyBackupBannerHtml|maybeAutoMonthlySheet/);
assert.doesNotMatch(app, /id="weeklyAutoBackupEnabled"/);
assert.doesNotMatch(app, /data-weekly-backup-now/);
assert.match(app, /لا تنزيل تلقائي أبدًا/);
// دفعة 3 (25): الأسبوعية JSON قابل للاستعادة لا Excel.
assert.match(app, /تم تنزيل النسخة الاحتياطية JSON بتاريخ/);

// حالة آخر نسخة محفوظة محليًا فقط، وتظهر في الإعدادات مع زر يدوي.
assert.match(app, /WEEKLY_BACKUP_KEY = 'matgar-weekly-backup-v1'/);
assert.match(app, /localStorage\.getItem\(WEEKLY_BACKUP_KEY\)/);
assert.match(app, /id="weeklyBackupStatus"/);
assert.match(app, /id="weeklyBackupNowBtn"/);
assert.match(app, /weeklyBackupStatusText\(\)/);
assert.match(app, /downloadWeeklyBackupNow/);
assert.match(app, /if\(weeklyBackupInProgress\)\{ toast\('جاري تجهيز النسخة الاحتياطية\.\.\.'\)/);

// التنزيل اليدوي والسحابي يُصفّران عدّاد الأسبوعية؛ بلا كتابات Firestore جديدة.
assert.match(app, /recordWeeklyBackupSuccess\(backup\)/);
assert.match(app, /النسخة السحابية نسخة ناجحة أيضًا — تُصفّر عدّاد الأسبوعية/);
assert.doesNotMatch(app, /weeklyBackup[\s\S]{0,80}collection\('backups'\)\.add/);

// الكاش رُفع لأن ملفات مخزنة تغيّرت.
assert.match(sw, /matgar-elashry-shell-v115/);
