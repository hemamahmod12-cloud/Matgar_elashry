/* ت-2: بحث العميل بالهاتف — مطابقة كاملة أصلًا (قراءة مستند واحد
   برقم مطبّع)، والتخفيف العميل-جانبي الآمن هو حدّ معدل سخي في
   التبويب يمنع التعداد الآلي السريع وحرق الحصة دون إعاقة كاشير
   مشغول. ملحوظة صدق: طلب مصنوع خارج الواجهة لا يوقفه حدّ عميل؛
   الحد الحقيقي قواعد/خادم — قرار صاحب منصة، لا يُدّعى هنا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

function loadUtils() {
  const context = { window: {}, console, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync('src/shared-utils.js', 'utf8'), context);
  return context.window.MatgarUtils;
}

test('ت-2: محدّد المعدل يسمح بالبحث الطبيعي ويوقف التعداد السريع ثم يتعافى', () => {
  const utils = loadUtils();
  assert.equal(typeof utils.createSearchRateLimiter, 'function');
  let now = 1000000;
  const limiter = utils.createSearchRateLimiter({ max: 5, windowMs: 60000, now: () => now });
  for (let i = 0; i < 5; i += 1) assert.equal(limiter.tryAcquire(), true, `بحث ${i + 1}`);
  assert.equal(limiter.tryAcquire(), false, 'السادس داخل النافذة يُرفض');
  now += 60001;
  assert.equal(limiter.tryAcquire(), true, 'بعد انقضاء النافذة يعود البحث');
});

test('ت-2: قيم فاسدة للمحدّد ترجع لافتراضي آمن لا تعطّل البحث', () => {
  const utils = loadUtils();
  const limiter = utils.createSearchRateLimiter({ max: 'x', windowMs: -1, now: () => 0 });
  assert.equal(limiter.tryAcquire(), true);
});

test('ت-2: بحث الكاشير مربوط بالمحدّد ومطابقة الرقم الكامل باقية', () => {
  const cashier = fs.readFileSync('src/cashier.js', 'utf8');
  assert.match(cashier, /createSearchRateLimiter/);
  assert.match(cashier, /phoneSearchLimiter\.tryAcquire\(\)/);
  const utils = loadUtils();
  // أرقام جزئية قصيرة لا تتحول لمفتاح بحث أصلًا.
  assert.equal(utils.normalizeCustomerPhone('0100'), '');
  assert.equal(utils.normalizeCustomerPhone('01001234567'), '01001234567');
});
