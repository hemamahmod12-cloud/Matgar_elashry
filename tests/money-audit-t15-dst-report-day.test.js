/* ت-15 (محدَّث المرحلة 3): حدود يوم التقرير بيوم القاهرة
   التقويمي لا بيوم الجهاز ولا +24 ساعة — حول DST كانت الإضافة
   الثابتة تزحزح الحد ساعة فيدخل/يخرج بيع. DST في مصر 2026:
   يبدأ الجمعة 24 أبريل (+2 ← +3) وينتهي الخميس 29 أكتوبر
   (+3 ← +2). */
process.env.TZ = 'America/New_York';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/shared-utils.js'), ctx);
const U = ctx.window.MatgarUtils;

test('ت-15: يوم DST الربيعي في القاهرة 23 ساعة وحدّه منتصف الليل التالي', () => {
  // 24 أبريل 2026: بداية اليوم 00:00 القاهرة (+2) = 22:00 UTC يوم 23،
  // ونهايته 00:00 يوم 25 (+3) = 21:00 UTC يوم 24 — الفرق 23 ساعة.
  const start = U.cairoDayStartMs(Date.UTC(2026, 3, 24, 12, 0, 0));
  assert.equal(start, Date.UTC(2026, 3, 23, 22, 0, 0));
  const next = U.nextCalendarDayMs(start);
  assert.equal(next, Date.UTC(2026, 3, 24, 21, 0, 0));
  assert.equal(next - start, 23 * 3600 * 1000);
  assert.notEqual(next, start + 24 * 3600 * 1000);
});

test('ت-15: يوم DST الخريفي في القاهرة 25 ساعة ويوم عادي 24', () => {
  const fall = U.cairoDayStartMs(Date.UTC(2026, 9, 29, 12, 0, 0));
  assert.equal(U.nextCalendarDayMs(fall) - fall, 25 * 3600 * 1000);
  const normal = U.cairoDayStartMs(Date.UTC(2026, 11, 17, 12, 0, 0));
  assert.equal(U.nextCalendarDayMs(normal) - normal, 24 * 3600 * 1000);
  assert.equal(U.nextCalendarDayMs('فاسد'), 0);
});

test('ت-15: اتجاه التقارير في app يستخدم اليوم التقويمي', () => {
  const app = read('src/app.js');
  // الرسم البياني للاتجاه: يوم القاهرة التالي لا +24 ساعة.
  assert.match(app, /cairoNextDayStartMs\(dayStart\)/);
  assert.doesNotMatch(app, /day\.getTime\(\) \+ 24 \* 3600 \* 1000/);
});
