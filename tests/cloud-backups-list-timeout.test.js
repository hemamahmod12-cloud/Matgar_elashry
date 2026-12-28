/* قائمة النسخ السحابية: استعلام معلّق لا يترك «جاري التحميل» للأبد. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const app = fs.readFileSync(path.resolve(__dirname, '..', 'src/app.js'), 'utf8');

test('استعلام نسخ معلّق يرجع null بمهلة لا تحميلًا لا نهائيًا', async () => {
  const start = app.indexOf('async function loadAutoBackups(');
  const src = app.slice(start, app.indexOf('\n/* ---------------- نسخة احتياطية أسبوعية', start));
  const ctx = {
    db: {}, console, recordHealthError: () => {},
    // مهلة الاختبار قصيرة: نفس سلوك withTimeout الحقيقي بزمن مصغّر.
    MatgarUtils: { withTimeout: (p) => Promise.race([p,
      new Promise((_, reject) => setTimeout(() => reject(new Error('انتهت المهلة')), 50))]) },
    backupsCollection: () => ({ orderBy: () => ({ limit: () => ({ get: () => new Promise(() => {}) }) }) })
  };
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.fn = loadAutoBackups;', ctx);
  const result = await Promise.race([ctx.fn(15),
    new Promise(r => setTimeout(() => r('hung'), 500))]);
  assert.equal(result, null);
});
