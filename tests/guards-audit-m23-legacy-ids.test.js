/* م-23: معرّف رقمي قديم يطابق نص DOM. */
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

test('م-23: sameId/findById مع رقمي ونصي وفارغ', () => {
  assert.equal(U.sameId(123, '123'), true);
  assert.equal(U.sameId('123', 123), true);
  assert.equal(U.sameId(0, '0'), true);
  assert.equal(U.sameId(123, '124'), false);
  assert.equal(U.sameId('', ''), false);
  assert.equal(U.sameId(null, 'null'), false);
  assert.equal(U.sameId(undefined, undefined), false);
  const list = [{ id: 7, n: 'مصروف' }, { id: '8', n: 'فاتورة' }, null, {}];
  assert.equal(U.findById(list, '7').n, 'مصروف');
  assert.equal(U.findById(list, 8).n, 'فاتورة');
  assert.equal(U.findById(list, ''), undefined);
  assert.equal(U.findById(null, '7'), undefined);
});

test('م-23: مواضع التدقيق تستخدم المقارنة النصية', () => {
  const app = read('src/app.js');
  assert.doesNotMatch(app, /\(state\.expenses\|\|\[\]\)\.find\(x => x\.id === id\)/);
  assert.doesNotMatch(app, /state\.sales\.find\(x => x\.id === saleId\)/);
  assert.doesNotMatch(app, /state\.users\.find\(x => x\.id === (btn\.getAttribute|targetId)/);
  assert.doesNotMatch(app, /customersCache\.find\(c => c\.id === customerId\)/);
  assert.ok((app.match(/MatgarUtils\.(sameId|findById)\(/g) || []).length >= 10);
});
