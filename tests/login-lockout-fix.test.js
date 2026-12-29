// إصلاح الدخول والقفل: manager1 يدخل ببريد admin2@ القديم ولو سبقه حساب بلا سجل، والموقوف والمحذوف والغريب يُرفضون، وتعذّر قراءة السجل لا يُسمَّى حذفًا، وقرار السجل يفرّق الغائب عن الموقوف والمحذوف.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadUtils() {
  const sandbox = { window: {}, console };
  sandbox.globalThis = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(read('src/shared-utils.js'), sandbox);
  return sandbox.window.MatgarUtils;
}

// محاكاة حسابات Auth وسجلات متجر: بريد -> { uid, record }
function harness(accounts) {
  const signedOut = [];
  const rejected = [];
  return {
    signedOut,
    rejected,
    hooks: {
      signIn: async email => {
        const account = accounts[email];
        if (!account) throw Object.assign(new Error('bad'), { code: 'auth/invalid-credential' });
        return { user: { uid: account.uid, email } };
      },
      fetchRecord: async cred => {
        const account = Object.values(accounts).find(a => a.uid === cred.user.uid);
        if (account && account.fetchError) throw Object.assign(new Error('denied'), { code: 'permission-denied' });
        return account ? account.record : null;
      },
      signOut: async () => { signedOut.push(true); },
      onReject: (email, reason) => rejected.push([email, reason])
    }
  };
}

test('manager1 ببريد admin2@ القديم يدخل ولو سبقه حساب بلا سجل بنفس كلمة المرور', async () => {
  const U = loadUtils();
  const h = harness({
    'manager1@matgar-elashry.app': { uid: 'stranger-uid', record: null },
    'admin2@matgar-elashry.app': {
      uid: 'manager-uid',
      // سجل قديم بلا حقل active أصلًا: نشط، لا محذوف ولا موقوف.
      record: { username: 'manager1', name: 'أبو محمود', role: 'admin', authEmail: 'admin2@matgar-elashry.app' }
    }
  });
  const result = await U.attemptLoginCandidates(
    ['manager1@matgar-elashry.app', 'admin2@matgar-elashry.app'], 'manager1', h.hooks);
  assert.equal(result.email, 'admin2@matgar-elashry.app');
  assert.equal(result.cred.user.uid, 'manager-uid');
  assert.deepEqual(h.rejected, [['manager1@matgar-elashry.app', 'missing']]);
});

test('موقوف يُرفض ولا يدخل', async () => {
  const U = loadUtils();
  const h = harness({
    'admin2@matgar-elashry.app': {
      uid: 'manager-uid',
      record: { username: 'manager1', role: 'admin', active: false }
    }
  });
  await assert.rejects(
    U.attemptLoginCandidates(['admin2@matgar-elashry.app'], 'manager1', h.hooks),
    e => e.code === 'auth/user-inactive');
});

test('محذوف حقيقي يُرفض', async () => {
  const U = loadUtils();
  const h = harness({
    'admin2@matgar-elashry.app': {
      uid: 'manager-uid',
      record: { username: 'manager1', role: 'admin', active: true, deleted: true }
    }
  });
  await assert.rejects(
    U.attemptLoginCandidates(['admin2@matgar-elashry.app'], 'manager1', h.hooks),
    e => e.code === 'auth/user-record-missing');
});

test('حساب غريب بلا سجل يُرفض ولا يُقبل كمدير', async () => {
  const U = loadUtils();
  const h = harness({
    'stranger@matgar-elashry.app': { uid: 'stranger-uid', record: null }
  });
  await assert.rejects(
    U.attemptLoginCandidates(['stranger@matgar-elashry.app'], 'manager1', h.hooks),
    e => e.code === 'auth/user-record-missing');
});

test('تعذر قراءة السجل لا يُسمى محذوفًا', async () => {
  const U = loadUtils();
  const h = harness({
    'admin2@matgar-elashry.app': { uid: 'manager-uid', record: null, fetchError: true }
  });
  await assert.rejects(
    U.attemptLoginCandidates(['admin2@matgar-elashry.app'], 'manager1', h.hooks),
    e => e.code === 'auth/record-check-failed');
});

test('قرار السجل: غياب active نشط، والإيقاف والحذف صريحان', () => {
  const U = loadUtils();
  assert.equal(U.loginRecordDecision({ username: 'manager1', role: 'admin' }, 'manager1'), 'ok');
  assert.equal(U.loginRecordDecision({ username: 'manager1', active: false }, 'manager1'), 'inactive');
  assert.equal(U.loginRecordDecision({ username: 'manager1', deleted: true }, 'manager1'), 'deleted');
  assert.equal(U.loginRecordDecision(null, 'manager1'), 'missing');
  assert.equal(U.loginRecordDecision({ username: 'other', active: true }, 'manager1'), 'username-changed');
});

test('القواعد: سجل قديم بلا active لا يُقفل، وصاحب السجل يقرأ سجله', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /flagOn\(d\.get\('active', true\)\)/); // ح-3: الغائب نشط بجدول موحد
  assert.match(rules, /allow get: if isAdmin\(storeId\) \|\| \(signedIn\(\) && userId == request\.auth\.uid\);/);
  // الإيقاف الصريح ما زال يمنع: isStaff يشترط ألا يكون active == false
  assert.doesNotMatch(rules, /data\.active == true\s*\n\s*&& staffDoc/);
});

test('العميل لا يحفظ بريدًا مرفوضًا في ذاكرة الجهاز', () => {
  const app = read('src/app.js');
  const attemptAt = app.indexOf('attemptLoginCandidates(emailCandidates');
  const rememberAt = app.indexOf('rememberAuthEmail(username, cred.user.email)', attemptAt);
  assert.ok(attemptAt > 0 && rememberAt > attemptAt, 'حفظ البريد بعد نجاح التحقق فقط');
  assert.match(app, /localStorage\.removeItem\(authEmailCacheKey\(username\)\)/);
});

test('اللوجو علامة مائية بكامل الشاشة بشفافية خفيفة', () => {
  const css = read('style.css');
  assert.match(css, /body::before\{[^}]*background-size:cover;opacity:\.02/);
  assert.match(css, /body::before\{[^}]*pointer-events:none/);
  assert.match(read('sw.js'), /matgar-elashry-shell-v102/);
});
