/* جولة إصلاح إعادة المراجعة المستقلة 2026-12-23 — بيانات قديمة
   خاطئة النوع في كل مجموعة، لا نظيفة فقط. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const { MatgarUtils } = context.window;
const Schema = require('../src/data-schema.js');
const appSrc = read('src/app.js');
const repoSrc = read('src/collections-repository.js');
const rulesSrc = read('firestore.rules');

/* ح-3: جدول العلم/الدور واحد في العميل والقواعد */
test('ح-3: isTrueFlag يقبل « 1 » و« TRUE » ويرفض القمامة', () => {
  for (const v of [true, 1, '1', ' 1 ', 'true', ' TRUE ', 'True']) {
    assert.equal(MatgarUtils.isTrueFlag(v), true, JSON.stringify(v));
  }
  for (const v of [false, 0, '0', ' 0 ', 'false', 'yes', '', null, undefined, 2, '01']) {
    assert.equal(MatgarUtils.isTrueFlag(v), false, JSON.stringify(v));
  }
  // النسخة المكررة في المستودع بنفس الجدول (قصّ قبل المقارنة).
  assert.match(repoSrc, /\['true', '1'\]\.includes\(value\.trim\(\)\.toLowerCase\(\)\)/);
});

test('ح-3: قرار الدخول — active « 1 » نشط و«yes» موقوف وdeleted « 1 » محذوف', () => {
  const base = { username: 'ahmed', role: 'Cashier' };
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, active: ' 1 ' }, 'ahmed'), 'ok');
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, active: 'yes' }, 'ahmed'), 'inactive');
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, active: true, deleted: ' 1 ' }, 'ahmed'), 'deleted');
  assert.equal(MatgarUtils.loginRecordDecision({ username: 'm', role: 'ADMIN', active: ' 1 ' }, 'm'), 'ok');
  assert.equal(MatgarUtils.loginRecordDecision({ username: 'm', role: ' MANAGER ' }, 'm'), 'ok');
});

test('ح-3: normalizeRole يوحد حالة الأحرف كما ستقرأها القواعد', () => {
  assert.equal(MatgarUtils.normalizeRole('ADMIN'), 'admin');
  assert.equal(MatgarUtils.normalizeRole('Cashier'), 'cashier');
  assert.equal(MatgarUtils.normalizeRole('MANAGER'), 'admin');
  assert.equal(MatgarUtils.normalizeRole(' Administrator '), 'admin');
});

test('ح-3: القواعد تخفض الدور قبل المقارنة وقوائمها صغيرة الأحرف', () => {
  assert.match(rulesSrc, /d\.get\('role', ''\)\.trim\(\)\.lower\(\)/);
  assert.doesNotMatch(rulesSrc, /'Admin'/);
  assert.match(rulesSrc, /data\.role\.trim\(\)\.lower\(\) in/);
});

test('ح-3: تطبيع المخطط لا يقلب active « 1 » إيقافًا', () => {
  const { patch, unfixable } = Schema.normalizeRecord('users', 'u1',
    { name: 'أحمد', username: 'ahmed', role: 'Cashier', active: ' 1 ', deleted: ' 0 ' }, {});
  assert.equal(patch.active, true);
  assert.equal(patch.deleted, false);
  assert.equal(patch.role, 'cashier');
  assert.equal(unfixable.length, 0);
});

test('ح-3: isActiveUser محاذٍ لقرار الدخول ودور currentUser يُطبَّع قبل loadAll', () => {
  assert.match(appSrc, /user\.active === undefined \|\| MatgarUtils\.isTrueFlag\(user\.active\)/);
  assert.doesNotMatch(appSrc, /function isActiveUser\(user\)\{\n(?:.*\n)*?\s*return !!user && MatgarUtils\.isActiveFlag/);
  // الدخول العادي واستعادة الجلسة: تطبيع قبل loadAll لا بعده فقط.
  assert.match(appSrc, /currentUser = withNormalizedRole\(user\);\n\s*await MatgarUtils\.withTimeout\(loadAll\(\)/);
  assert.match(appSrc, /currentUser = withNormalizedRole\(record\);\n\s*await MatgarUtils\.withTimeout\(loadAll\(\)/);
});

/* ح-4/ح-5: أساس العميل يطابق oldNum في القواعد حرفيًا */
function loadRepo() {
  const ctx = { window: {}, console, setTimeout, clearTimeout };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.window.MatgarCollections;
}

test('ح-4/ح-5: oldNumValue — نص رقمي خالص بقيمته وما عداه صفر بلا قصّ', () => {
  const repo = loadRepo();
  assert.equal(repo.oldNumValue(800), 800);
  assert.equal(repo.oldNumValue('800'), 800);
  assert.equal(repo.oldNumValue('125.50'), 125.5);
  assert.equal(repo.oldNumValue('-30'), -30);
  assert.equal(repo.oldNumValue('0'), 0);
  // نفس رفض regex القواعد: مسافات/أسّي/زائد/عملة/فاصلة آلاف.
  for (const v of [' 800 ', '1e3', '+800', '800 ج.م', '1,000', '.5', '5.', '', 'abc', null, undefined, true, {}]) {
    assert.equal(repo.oldNumValue(v), 0, JSON.stringify(v));
  }
});

test('ح-4/ح-5: بيع واسترجاع الوردية يستعملان oldNumValue لا أساسًا صفريًا للنص', () => {
  assert.match(repoSrc, /const moneyBase = oldNumValue;/);
  assert.doesNotMatch(repoSrc, /const moneyBase = \(value\) => \(typeof value === 'number'/);
  assert.match(repoSrc, /moneyBase\(shift\.totalSales\) - oldNumValue\(sale\.total\)/);
  assert.match(repoSrc, /rulesPaymentAmounts\(sale\)/);
  // regex العميل = regex القواعد نفسه.
  assert.ok(repoSrc.includes('/^-?[0-9]+(\\.[0-9]+)?$/'));
  assert.ok(rulesSrc.includes("matches('^-?[0-9]+(\\\\.[0-9]+)?$')"));
});
