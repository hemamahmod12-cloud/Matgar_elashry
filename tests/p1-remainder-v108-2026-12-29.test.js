/* بندا 8 و12 بقية — 2026-12-29 (v108): إلغاء ترحيل simpleHash،
   ومنتقي طرف الدفتر عند الاسم المكرر. تفشل قبل وتنجح بعد،
   على بيانات قديمة (مورّد نصي، عميل بلا id، حقول غائبة). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const context = { window: {}, setTimeout, clearTimeout };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const Utils = context.window.MatgarUtils;

test('بند 8: لا مسار ترحيل simpleHash في الدخول، والدخول العادي باقٍ', () => {
  assert.doesNotMatch(appSrc, /legacyUser\.password !== simpleHash/);
  assert.doesNotMatch(appSrc, /migratedLegacy/);
  // الدخول العادي عبر Auth كما هو
  assert.match(appSrc, /attemptLoginCandidates\(emailCandidates, username/);
  assert.match(appSrc, /signInWithEmailAndPassword\(candidateEmail, password\)/);
});

test('بند 12: مطابقات الاسم المكرر ترجع كل طرف بمعرّفه للاختيار', () => {
  assert.equal(typeof Utils.ledgerPartyMatches, 'function');
  const suppliers = [
    { id: 'sup1', name: 'أحمد', phone: '0100' },
    { id: 'sup2', name: 'أحمد', phone: '0111' },
    'أحمد', // مورّد قديم نصي بلا معرّف — لا يُعرض للاختيار
    { id: 'sup3', name: 'محمود' }
  ];
  const matches = Utils.ledgerPartyMatches('supplier-payment', 'أحمد', suppliers, []);
  assert.deepEqual(Array.from(matches, m => m.id), ['sup1', 'sup2']);
  assert.match(matches[0].label, /0100/);
  assert.match(matches[1].label, /0111/);
});

test('بند 12: عميل قديم بلا id يُعرّف برقم هاتفه، واسم وحيد/غائب سليم', () => {
  const customers = [
    { name: 'سارة', phone: '0122' },
    { id: 'c2', name: 'سارة', phone: '0133' },
    { name: 'منى' } // بلا id وهاتف — لا معرّف
  ];
  assert.deepEqual(
    Array.from(Utils.ledgerPartyMatches('customer-debt', 'سارة', [], customers), m => m.id),
    ['0122', 'c2']);
  assert.equal(Utils.ledgerPartyMatches('customer-debt', 'منى', [], customers).length, 0);
  assert.equal(Utils.ledgerPartyMatches('treasury-in', 'سارة', [], customers).length, 0);
  assert.equal(Utils.ledgerPartyMatches('supplier-debt', '  ', [], customers).length, 0);
});

test('بند 12: الواجهة تعرض منتقيًا وتمنع الحفظ بلا اختيار عند التكرار', () => {
  assert.match(appSrc, /id="ledgerPartyPick"/);
  assert.match(appSrc, /ledgerPartyMatches\(/);
  assert.match(appSrc, /اختر الطرف/);
});
