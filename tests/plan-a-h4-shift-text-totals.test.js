/* ح-4 (دفعة A): إغلاق وردية قديمة بمجاميع نصية بمسافات
   (' 800 ') يرفضه الكاشير — العميل Number() يقصّ فيحسب المتوقع
   800، وقواعد oldNum بلا قصّ تقرأها صفرًا فيتجاوز المتوقع سقفها.
   وشقيقها الأرقام العربية '٨٠٠': العميل Number() يصفّرها والقواعد
   تصفّرها، فيضيع الافتتاحي من المتوقع بصمت. التوحيد البسيط:
   الطرفان يقصّان ويحوّلان الأرقام العربية فيقرآن 800 بقيمتها.
   اختبار سلوكي ككاشير حقيقي على ملخص الإغلاق وأساس المجاميع،
   وقواعد الإغلاق نفسها في اختبار المحاكي (CI). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadAll() {
  const ctx = { console, location: { search: '' }, URLSearchParams };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return { utils: ctx.MatgarUtils, repo: ctx.MatgarCollections };
}

const NOW = Date.now();
function closeSummary(utils, openingCash) {
  const shift = {
    id: 'shift-legacy', shiftNo: 3, status: 'open', openedById: 'cashier1',
    openedAt: NOW - 3600000, openingCash
  };
  const sales = [{
    id: 'sale-1', shiftId: 'shift-legacy', cashierId: 'cashier1',
    total: 200, paymentMethod: 'نقدي', returned: false, date: NOW - 600000,
    items: [{ productId: 'tea', qty: 1, unitPrice: 200 }]
  }];
  return utils.shiftCloseSummary(shift, sales, [], 1000, NOW, [shift]);
}

test('ح-4: افتتاحي نصي بمسافات أو أرقام عربية يُقرأ بقيمته في متوقع الإغلاق', () => {
  const { utils } = loadAll();
  for (const openingCash of [' 800 ', '٨٠٠', ' ٨٠٠ ', 800, '800']) {
    const summary = closeSummary(utils, openingCash);
    assert.equal(summary.openingCash, 800, JSON.stringify(openingCash));
    assert.equal(summary.expectedCash, 1000, JSON.stringify(openingCash));
    assert.equal(summary.cashDifference, 0, JSON.stringify(openingCash));
  }
  // غير المقروء يبقى صفرًا كما كان — لا تخمين.
  assert.equal(closeSummary(utils, 'ثمانمائة').expectedCash, 200);
});

test('ح-4: أساس مجاميع العميل oldNumValue يطابق oldNum في القواعد بعد التوحيد', () => {
  const { repo } = loadAll();
  assert.equal(repo.oldNumValue(' 800 '), 800);
  assert.equal(repo.oldNumValue('٨٠٠'), 800);
  assert.equal(repo.oldNumValue(' ٨٠٠٫٥٠ '), 800.5);
  assert.equal(repo.oldNumValue('-٣٠'), -30);
  // دفعة 3 (32): فاصلة آلاف تُقرأ بقيمتها عند الطرفين معًا.
  assert.equal(repo.oldNumValue('1,000'), 1000);
  assert.equal(repo.oldNumValue('١٬٠٠٠'), 1000);
  for (const v of ['1e3', '+800', '800 ج.م', '.5', '5.', '', 'abc', null, undefined, true, {}]) {
    assert.equal(repo.oldNumValue(v), 0, JSON.stringify(v));
  }
  // القواعد نفسها: قصّ وتحويل أرقام عربية داخل oldNum لا خارجه.
  const rules = read('firestore.rules');
  const oldNum = rules.slice(rules.indexOf('function oldNumString'), rules.indexOf('function deltaEq'));
  assert.match(oldNum, /\.trim\(\)/, 'oldNum بلا قصّ مسافات');
  assert.match(oldNum, /replace\('٨', '8'\)/, 'oldNum بلا تحويل أرقام عربية');
  assert.match(oldNum, /v is number \? v : \(v is string \? oldNumString\(v\) : 0\)/,
    'الرقم يمرّ مباشرة بلا تحويل نصي');
});
