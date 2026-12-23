/* ت-17أ: رسالة مطبخ متناقضة + مصروفات مستقبلية/نصية التاريخ. */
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
const NOW = 1700000000000;

test('ت-17أ: المصروفات تُطبّع تاريخها وتستبعد المستقبل البعيد والمحذوف', () => {
  assert.equal(typeof U.expensesInRange, 'function');
  const list = U.expensesInRange([
    { id: 'a', date: NOW - 1000 },
    { id: 'b', date: String(NOW - 500) },
    { id: 'c', date: new Date(NOW - 2000).toISOString() },
    { id: 'future', date: NOW + 60 * 60 * 1000 },
    { id: 'skew', date: NOW + 4 * 60 * 1000 },
    { id: 'old', date: NOW - 40 * 24 * 3600 * 1000 },
    { id: 'del', date: NOW - 100, deleted: true },
    { id: 'bad', date: 'نص' },
    { id: 'none' },
    null
  ], NOW - 7 * 24 * 3600 * 1000, NOW);
  assert.deepEqual([...list.map(e => e.id)], ['skew', 'b', 'a', 'c']);
  assert.equal(list[1].dateMs, NOW - 500);
  assert.deepEqual([...U.expensesInRange(null, 0, NOW)], []);
});

test('ت-17أ: رسالة المطبخ تصف الترتيب الفعلي', () => {
  const app = read('src/app.js');
  assert.doesNotMatch(app, /سلّم الأحدث لتظهر الأقدم/);
  assert.match(app, /المتأخر أولًا ثم الأحدث/);
  assert.match(app, /MatgarUtils\.expensesInRange\(state\.expenses/);
});
