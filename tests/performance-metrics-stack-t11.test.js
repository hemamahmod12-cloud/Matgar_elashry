/* ت-11 سلوكيًا: قياسان متزامنان بنفس الاسم لا يطمس أحدهما الآخر —
   مكدس بدايات لكل اسم (LIFO كالتداخل الطبيعي). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

function loadPerf() {
  let now = 0;
  const context = { window: { performance: { now: () => now } } };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('src/performance-metrics.js', 'utf8'), context);
  return { perf: context.window.MatgarPerf, setNow: v => { now = v; } };
}

test('ت-11: بدايتان بنفس الاسم ونهايتان — مدتان صحيحتان لا واحدة مطموسة', () => {
  const { perf, setNow } = loadPerf();
  setNow(0); perf.start('save.products');
  setNow(10); perf.start('save.products'); // متزامن/متداخل
  setNow(30);
  assert.equal(perf.end('save.products'), 20, 'الأحدث بداية ينتهي أولًا (مكدس)');
  setNow(50);
  assert.equal(perf.end('save.products'), 50, 'الأقدم ما زال محفوظًا');
  const snap = perf.snapshot();
  assert.equal(snap.durations['save.products'].samples, 2);
  assert.equal(snap.counts['save.products.started'], 2);
  assert.equal(snap.counts['save.products.completed'], 2);
});

test('ت-11: نهاية بلا بداية ترجع null ولا تكسر قياسًا قائمًا لاسم آخر', () => {
  const { perf, setNow } = loadPerf();
  setNow(0); perf.start('loadAll');
  assert.equal(perf.end('غير-موجود'), null);
  setNow(5);
  assert.equal(perf.end('loadAll'), 5);
  assert.equal(perf.end('loadAll'), null, 'نهاية زائدة بعد استنفاد المكدس');
});
