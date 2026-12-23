/* ت-13: تراجع الاستيراد المحلي كان وهميًا للحركات (نفس المرجع). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const app = fs.readFileSync(path.resolve(__dirname, '..', 'src/app.js'), 'utf8');

test('ت-13: لقطة الاستيراد تنسخ المصفوفات فلا يلوثها unshift', () => {
  const line = app.split('\n').find(l => l.includes('const previousLocalState'));
  assert.ok(line);
  for (const key of ['products', 'deletedProducts', 'productCosts', 'categories', 'moves']) {
    assert.match(line, new RegExp(`${key}: \\[\\.\\.\\.state\\.${key}\\]`), key);
  }
  // محاكاة التسلسل الفعلي: لقطة منسوخة + unshift + تراجع
  const state = { moves: [{ id: 'old' }] };
  const snapshot = { moves: [...state.moves] };
  state.moves.unshift({ id: 'import' });
  state.moves = snapshot.moves;
  assert.deepEqual(state.moves, [{ id: 'old' }]);
});
