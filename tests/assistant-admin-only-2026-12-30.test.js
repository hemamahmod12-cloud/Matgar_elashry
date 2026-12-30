/* المساعد للمدير فقط (قرار أبو 2026-12-30): الكاشير لا يرى
   الفقاعة ولا يقرأ مفتاح Gemini من القواعد ولا من الجهاز.
   سلوكي على أدوار قديمة نصية/عربية، وربط واجهة/قواعد معلن. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadUtils() {
  const context = { console, setTimeout, clearTimeout };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.MatgarUtils;
}

test('assistantAllowed: كاشير قديم نصي/عربي مرفوض، ومدير قديم مقبول', () => {
  const utils = loadUtils();
  assert.equal(typeof utils.assistantAllowed, 'function');
  for (const role of ['cashier', ' cashier ', 'Cashier', 'كاشير', ' كاشير ', '', null, undefined, 'مجهول']) {
    assert.equal(utils.assistantAllowed({ role }), false, `role=${role}`);
  }
  assert.equal(utils.assistantAllowed(null), false);
  assert.equal(utils.assistantAllowed({}), false);
  for (const role of ['admin', ' Admin ', 'manager', 'مدير']) {
    assert.equal(utils.assistantAllowed({ role }), true, `role=${role}`);
  }
});

test('القواعد: قراءة مفتاح Gemini للمدير فقط لا لكل موظف', () => {
  const rules = read('firestore.rules');
  const at = rules.indexOf('match /adminSecrets/{secretId}');
  assert.ok(at >= 0);
  const block = rules.slice(at, rules.indexOf('}', rules.indexOf('allow delete', at)) + 1);
  assert.match(block, /allow get: if isAdmin\('main'\) && secretId == 'aiKey'/);
  assert.doesNotMatch(block, /isStaff/);
});

test('الواجهة: الفقاعة مخفية عن الكاشير والفتح والمخزن السحابي للمدير فقط', () => {
  const app = read('src/app.js');
  // الفقاعة تتبع الدور في applyRolePermissions.
  assert.match(app, /aiBubbleBtn'\)\?\.classList\.toggle\('hidden', !MatgarUtils\.assistantAllowed\(currentUser\)\)/);
  // حارس الفتح نفسه، لا إخفاء زر فقط.
  const open = app.slice(app.indexOf('async function openAiAssistant'));
  assert.match(open.slice(0, 400), /if\(!MatgarUtils\.assistantAllowed\(currentUser\)\)\{ toast\('المساعد الذكاء الاصطناعي للمدير فقط'\); return; \}/);
  // المخزن السحابي لا يُحقن إلا للمدير، ونسخة الجهاز تُمسح لغيره.
  const sync = app.slice(app.indexOf('function syncAiKeyCloudStore'));
  assert.match(sync.slice(0, 600), /assistantAllowed\(currentUser\)/);
  assert.match(sync.slice(0, 600), /localStorage\.removeItem\('matgar-gemini-key-v1'\)/);
  assert.doesNotMatch(app, /يشتغل للمدير والكاشير/);
});
