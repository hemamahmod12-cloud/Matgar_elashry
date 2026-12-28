/* إيصال إغلاق الوردية بأحدث المبيعات (2026-12-23، مراجعة الصفحات):
   المشكلة المجمّدة: نافذة إدارة الوردية تحسب قائمة مبيعاتها لحظة
   الفتح (shiftSales)، وملخص الإغلاق المؤكد يُعاد حسابه لحظة
   الإغلاق من state.sales، لكن الإيصال المطبوع كان يستلم قائمة
   لحظة الفتح — فمبيعات وصلت بينهما ظهرت في الملخص ولم تظهر في
   الإيصال. الإصلاح: printShift تحسب المبيعات لحظة الطباعة من
   shiftSales، ولا تستلم أي قائمة من المتصل. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');

test('إيصال الوردية: المتصل لا يمرّر أي قائمة مبيعات قديمة', () => {
  assert.match(appSrc, /printShift\(closedShift\);/);
  assert.doesNotMatch(appSrc, /printShift\(closedShift,\s*sales\)/);
  // لا متصل آخر يمرّر قائمة (التعريف نفسه مستثنى من العد).
  const calls = appSrc.split('\n').filter(line =>
    line.includes('printShift(') && !line.includes('function printShift('));
  assert.equal(calls.length, 1, `استدعاءات printShift: ${calls.length} بدل 1`);
});

test('إيصال الوردية: الدالة نفسها تحسب المبيعات لحظة الطباعة', () => {
  const start = appSrc.indexOf('function printShift(shift){');
  assert.ok(start >= 0, 'تعريف printShift غير موجود');
  const body = appSrc.slice(start, appSrc.indexOf('\n}\n', start));
  // دفعة C م-8: الطباعة من shiftCloseSummary لحظة الطباعة.
  assert.match(body, /const summary = MatgarUtils\.shiftCloseSummary\(shift, state\.sales/);
  assert.doesNotMatch(body, /function printShift\(shift, sales\)/);
});

test('إيصال الوردية: الحساب اللحظي يقتصر على مبيعات الوردية غير المرتجعة', () => {
  // لو حُسب من state.sales مباشرة بلا ترشيح، الإيصال يخلط ورديات.
  assert.match(appSrc, /function shiftSales\(shift\)\{ return \(state\.sales\|\|\[\]\)\.filter\(s => s && s\.shiftId != null && String\(s\.shiftId\) === String\(shift\.id\) && MatgarUtils\.isActiveSale\(s\)\); \}/);
  // الملخص المؤكد ما زال يُحسب لحظة الإغلاق من أحدث حالة (لم يتغير).
  // المرحلة 4: الاستدعاء نفسه يمرّر قيود المردود (مرتجع أمس النقدي
  // يُخصم من المتوقع) — نص الاستدعاء تغيّر بالوسيطين الجديدين.
  assert.match(appSrc, /const summary = MatgarUtils\.shiftCloseSummary\(shift, state\.sales, state\.expenses, closingCash, Date\.now\(\), state\.shifts, state\.returnAdjustments, state\.returnAdjustmentsTruncated\);/);
});

test('إيصال الوردية: بيانات قديمة — فاتورة بلا shiftId أو مرتجعة لا تدخل الإيصال', () => {
  // shiftSales نفسه هو الحارس: فاتورة قديمة shiftId:null أو
  // returned:true لا تطابق shift.id فلا تُحسب في الإيصال.
  const fn = appSrc.match(/function shiftSales\(shift\)\{[\s\S]*?\}/);
  assert.ok(fn, 'shiftSales غير موجود');
  assert.match(fn[0], /String\(s\.shiftId\) === String\(shift\.id\)/);
  assert.match(fn[0], /MatgarUtils\.isActiveSale\(s\)/);
});
