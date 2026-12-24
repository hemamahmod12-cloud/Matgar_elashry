/* ت-3: الكاشير لا يغيّر اسم مستخدمه (لا فحص تكرار ممكن في
   القواعد فالقفل هو الحل) — القواعد ترفض، والعميل يعطّل الحقل
   ويرفض قبل لمس Auth. المدير يغيّر اسمه، والاسم/الباسورد للكاشير
   لا ينكسران (فحوص المحاكي في ملف المحاكي). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const rules = fs.readFileSync(path.join(root, 'firestore.rules'), 'utf8');
const app = fs.readFileSync(path.join(root, 'src/app.js'), 'utf8');

test('ت-3: changedOnly للموظف بلا username وبقية حقوله الذاتية باقية', () => {
  const m = rules.match(/changedOnly\(\['activeShiftId'[^\]]*\]\)/);
  assert.ok(m, 'قائمة حقول الموظف الذاتية موجودة');
  assert.doesNotMatch(m[0], /'username'/);
  // الاسم المعروض مسموح للموظف بنفسه (ت-3 الأصلي: الاسم وآخر
  // دخول يمران)؛ username وauthEmail مقفلان. إرجاع name بعدما
  // كسرته د-تحسين بحذفه من القائمة فرفض المحاكي تغيير الاسم
  // المعروض الشرعي عند L757.
  for (const f of ['activeShiftId', 'name', 'lastLoginAt']) {
    assert.match(m[0], new RegExp(`'${f}'`));
  }
  for (const f of ['username', 'authEmail']) {
    assert.doesNotMatch(m[0], new RegExp(`'${f}'`));
  }
});

test('ت-3: العميل يقفل حقل اسم المستخدم لغير المدير ويرفض قبل Auth', () => {
  assert.match(app, /const usernameLocked = isSelf && MatgarUtils\.normalizeRole\(currentUser\.role\) !== 'admin';/);
  assert.match(app, /usernameLocked \? 'disabled' : ''/);
  assert.match(app, /if\(usernameChanged && usernameLocked\)\{ errEl\.textContent = 'اسم المستخدم لا يتغير إلا بواسطة المدير'/);
  // الحارس قبل إعادة التأكيد/تغيير الباسورد في نفس الدالة.
  const guardAt = app.indexOf('usernameChanged && usernameLocked');
  const reauthAt = app.indexOf('reauthenticateWithCredential', guardAt);
  assert.ok(guardAt > 0 && reauthAt > guardAt);
});
