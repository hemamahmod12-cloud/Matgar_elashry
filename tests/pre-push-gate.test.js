// بوابة قبل الرفع: كشف كاش قديم وأسرار — ببيانات ناقصة/خاطئة عمدًا
const test = require('node:test');
const assert = require('node:assert');
const { cacheVersion, staleCacheRefs, secretHits } = require('../scripts/pre-push-gate.cjs');
const shell = (v) => 'matgar-elashry-' + 'shell-' + v; // ديناميكي حتى لا تطلق البوابة على نفسها

test('cacheVersion: يقرأ النسخة ويرجع null عند الغياب', () => {
  assert.equal(cacheVersion(`const C='${shell('v62')}';`), 'v62');
  assert.equal(cacheVersion('لا كاش هنا'), null);
  assert.equal(cacheVersion(''), null);
});
test('staleCacheRefs: يكشف نسخة قديمة منسية ولا يظلم الحالية أو التأكيد السلبي', () => {
  const files = { 'a.js': shell('v62'), 'b.js': shell('v59'), 'c.js': 'بلا ذكر', 'd.js': `assert.doesNotMatch(sw, /${shell('v43')}/);` };
  assert.deepEqual(staleCacheRefs(files, 'v62'), ['b.js: v59 != v62']);
  assert.deepEqual(staleCacheRefs({}, 'v62'), []);
});
test('secretHits: يكشف مفتاحًا خاصًا ولا يظلم apiKey العام', () => {
  assert.deepEqual(secretHits({ 'x.js': '-----BEGIN ' + 'PRIVATE KEY-----' }), ['x.js']);
  assert.deepEqual(secretHits({ 'y.js': 'apiKey: "AIza-public-identifier"' }), []);
});
