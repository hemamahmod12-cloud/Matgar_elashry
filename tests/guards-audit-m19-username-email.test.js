/* م-19: اسم عربي/بمسافات لا يتصادم في البريد الداخلي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/shared-utils.js'), ctx);
const U = ctx.window.MatgarUtils;

test('م-19: فارغ بعد التنظيف أو مختلف عنه يُرفض، والسليم يمر', () => {
  for (const bad of ['أحمد', 'محمد علي', 'ahmed samy', 'ahmed!', '  ', '...', '-ahmed', 'ahmed@x']) {
    assert.ok(U.usernameEmailProblem(bad, []), bad);
  }
  for (const good of ['ahmed', 'ahmed.samy', 'ahmed-samy', 'ahmed_2', 'a1']) {
    assert.equal(U.usernameEmailProblem(good, []), '', good);
  }
  assert.equal(U.internalEmailForUsername('Ahmed.Samy'), 'ahmed.samy@matgar-elashry.app');
});

test('م-19: تصادم مع بريد مستخدم موجود (مشتق أو محفوظ) يُرفض', () => {
  const users = [
    { id: '1', username: 'ahmedsamy' },
    { id: 2, username: 'oldname', authEmail: 'cashier1@matgar-elashry.app' },
    { id: '3', username: 'أحمد' } // قديم: بريده المشتق user@
  ];
  assert.ok(U.usernameEmailProblem('ahmedsamy', users));
  assert.ok(U.usernameEmailProblem('cashier1', users));
  assert.ok(U.usernameEmailProblem('user', users)); // يصطدم بالمشتق من القديم العربي
  assert.equal(U.usernameEmailProblem('ahmedsamy', users, '1'), ''); // نفسه عند التعديل
  assert.equal(U.usernameEmailProblem('cashier1', users, 2), '');
  assert.equal(U.usernameEmailProblem('newguy', users), '');
});

test('م-19: الإنشاء والتعديل والإعداد الأول يفحصون قبل أي حساب', () => {
  const app = read('src/app.js');
  assert.ok((app.match(/usernameEmailProblem\(/g) || []).length >= 3);
});
