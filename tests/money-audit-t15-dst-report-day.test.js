/* ت-15: حدود يوم التقرير بيوم تقويمي (setDate) لا +24 ساعة —
   حول DST كانت الإضافة الثابتة تزحزح الحد ساعة فيدخل/يخرج بيع. */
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

test('ت-15: يوم DST الربيعي 23 ساعة وحدّه منتصف الليل التالي', () => {
  const day = new Date(2026, 2, 8); // DST يبدأ في أمريكا
  day.setHours(0, 0, 0, 0);
  const next = U.nextCalendarDayMs(day.getTime());
  const nextDate = new Date(next);
  assert.equal(nextDate.getDate(), 9);
  assert.equal(nextDate.getHours(), 0);
  assert.equal(next - day.getTime(), 23 * 3600 * 1000);
  // +24 ساعة الثابتة كانت تعطي 01:00 — ساعة من اليوم التالي داخل اليوم.
  assert.notEqual(next, day.getTime() + 24 * 3600 * 1000);
});

test('ت-15: يوم DST الخريفي 25 ساعة ويوم عادي 24', () => {
  const fall = new Date(2026, 10, 1);
  fall.setHours(0, 0, 0, 0);
  assert.equal(U.nextCalendarDayMs(fall.getTime()) - fall.getTime(), 25 * 3600 * 1000);
  const normal = new Date(2026, 11, 17);
  normal.setHours(0, 0, 0, 0);
  assert.equal(U.nextCalendarDayMs(normal.getTime()) - normal.getTime(), 24 * 3600 * 1000);
  assert.equal(U.nextCalendarDayMs('فاسد'), 0);
});

test('ت-15: اتجاه التقارير في app يستخدم اليوم التقويمي', () => {
  const app = read('src/app.js');
  assert.match(app, /nextCalendarDayMs\(day\.getTime\(\)\)/);
  assert.doesNotMatch(app, /day\.getTime\(\) \+ 24 \* 3600 \* 1000/);
});
