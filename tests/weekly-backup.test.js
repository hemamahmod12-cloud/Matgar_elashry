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

// التنزيل التلقائي متوقف افتراضيًا: غياب الإعداد أو أي قيمة غير true
// تعني الإيقاف، ولا يعمل عند الدخول إلا بتفعيل صريح محفوظ على الجهاز.
assert.match(app, /function weeklyAutoBackupEnabled\(\)\{[\s\S]*?return weeklyBackupState\(\)\.autoEnabled === true;/);
assert.match(app, /async function maybeAutoWeeklyBackup\(\)\{[\s\S]*?if\(!weeklyAutoBackupEnabled\(\)\) return; \/\/ الافتراضي إيقاف/);
assert.match(app, /function weeklyBackupBannerHtml\(\)\{[\s\S]*?if\(!weeklyAutoBackupEnabled\(\)\) return '';/);
assert.match(app, /id="weeklyAutoBackupEnabled"/);
assert.match(app, /إيقاف \(الافتراضي\)/);
assert.match(app, /saveWeeklyBackupState\(\{ autoEnabled: enabled \}\)/);
assert.match(app, /weeklyAutoBackupEnabled\(\) !== enabled/);
assert.match(app, /تم إيقاف التنزيل التلقائي للنسخة الأسبوعية على هذا الجهاز/);

// عند التفعيل الصريح فقط: عند الدخول، للمدير فقط، متصل، مرة واحدة في الجلسة.
assert.match(app, /maybeAutoWeeklyBackup\(\)\.catch/);
assert.match(app, /function maybeAutoWeeklyBackup\(\)/);
assert.match(app, /currentUser\.role !== 'admin'/);
assert.match(app, /if\(!navigator\.onLine\) return; \/\/ بدون إنترنت يُؤجَّل لأول دخول متصل/);
assert.match(app, /if\(weeklyBackupAttemptedThisSession\) return;/);
assert.match(app, /weeklyBackupDue\(weeklyBackupState\(\)\.lastSuccessAt, Date\.now\(\)\)/);
assert.match(app, /تم تنزيل نسخة احتياطية Excel بتاريخ/);

// الفشل لا يحدّث تاريخ النجاح: الإلغاء والفشل يسجّلان lastFailureAt فقط.
assert.match(app, /saveWeeklyBackupState\(\{ lastFailureAt: Date\.now\(\) \}\)/);
assert.doesNotMatch(app, /result === 'cancelled'[\s\S]{0,200}lastSuccessAt/);
assert.match(app, /'ok' \| 'cancelled' \| 'failed' \| 'partial' — الإلغاء والفشل لا\n\s*\/\/ يُسجَّلان نجاحًا، والجزئية أيضًا/);

// حالة آخر نسخة محفوظة محليًا فقط، وتظهر في الإعدادات مع زر يدوي.
assert.match(app, /WEEKLY_BACKUP_KEY = 'matgar-weekly-backup-v1'/);
assert.match(app, /localStorage\.getItem\(WEEKLY_BACKUP_KEY\)/);
assert.match(app, /id="weeklyBackupStatus"/);
assert.match(app, /id="weeklyBackupNowBtn"/);
assert.match(app, /weeklyBackupStatusText\(\)/);
assert.match(app, /downloadWeeklyBackupNow/);
assert.match(app, /if\(weeklyBackupInProgress\)\{ toast\('جاري تجهيز النسخة الاحتياطية\.\.\.'\)/);

// بانر ثابت في المتابعة عند الاستحقاق أو الفشل إن كان التلقائي مفعّلًا،
// بزر تنزيل الآن؛ وعند الإيقاف لا بانر ولا إلحاح.
assert.match(app, /weeklyBackupBannerHtml\(\)/);
assert.match(app, /data-weekly-backup-now="1"/);
assert.match(app, /النسخة الاحتياطية الأسبوعية/);

// التنزيل اليدوي والسحابي يُصفّران عدّاد الأسبوعية؛ بلا كتابات Firestore جديدة.
assert.match(app, /recordWeeklyBackupSuccess\(backup\)/);
assert.match(app, /النسخة السحابية نسخة ناجحة أيضًا — تُصفّر عدّاد الأسبوعية/);
assert.doesNotMatch(app, /weeklyBackup[\s\S]{0,80}collection\('backups'\)\.add/);

// شيت الشهر المنتهي مع أول نسخة أسبوعية في الشهر، من البيانات المحمّلة فقط.
assert.match(app, /maybeAutoMonthlySheet\(\)/);
assert.match(app, /monthSheetDownloadedFor/);
assert.match(app, /if\(!latest\.hasActivity \|\| latest\.partial \|\| latest\.comparisonPartial\) return;/);

// الكاش رُفع لأن ملفات مخزنة تغيّرت.
assert.match(sw, /matgar-elashry-shell-v88/);
