/* الطباعة التلقائية تطبع فعلًا (2026-12-23، مراجعة الصفحات):
   المشكلة المجمّدة: «طباعة الإيصال تلقائيًا» كانت تستدعي printSale
   فتفتح معاينة قبل الطباعة وتنتظر ضغطة «اطبع» — فلم تكن تلقائية
   أصلًا — وكانت تستبدل نافذة نجاح البيع بالمعاينة. الإصلاح: المسار
   التلقائي يستدعي doPrintSale (نافذة طباعة مباشرة)، والمعاينة تبقى
   لزر «طباعة الإيصال» اليدوي فقط. تذكرة المطبخ التلقائية كانت
   مباشرة أصلًا ولم تتغير. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const cashierSrc = read('src/cashier.js');

function fnBody(name) {
  const start = cashierSrc.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `الدالة ${name} غير موجودة`);
  const end = cashierSrc.indexOf('\n}\n', start);
  assert.ok(end > start, `نهاية الدالة ${name} غير موجودة`);
  return cashierSrc.slice(start, end);
}

test('الطباعة التلقائية: الإيصال يطبع مباشرة بلا معاينة وسيطة', () => {
  const body = fnBody('autoPrintAfterSale');
  assert.match(body, /if\(cfg\.printAutoReceipt\) doPrintSale\(sale\);/);
  assert.doesNotMatch(body, /printSale\(sale\)/);
  // تذكرة المطبخ التلقائية مباشرة كما كانت.
  assert.match(body, /if\(cfg\.printAutoKitchen\) printKitchenTicket\(sale\);/);
});

test('الطباعة التلقائية: الطباعة المباشرة تفتح نافذة الطباعة لا نافذة منبثقة للمعاينة', () => {
  const body = fnBody('doPrintSale');
  assert.match(body, /openPrintDocument\(/);
  assert.doesNotMatch(body, /openModal\(/);
  assert.match(body, /MatgarPrint\.receiptDocument\(sale, printOptions\(\)\)/);
});

test('الطباعة اليدوية: زر «طباعة الإيصال» ما زال يمر بالمعاينة قبل الطباعة', () => {
  const body = fnBody('printSale');
  assert.match(body, /معاينة الفاتورة قبل الطباعة/);
  assert.match(body, /id="confirmPrintBtn"/);
  // المعاينة لا تطبع بنفسها — الطباعة من زر التأكيد فقط.
  assert.doesNotMatch(body, /openPrintDocument\(/);
  // نافذة نجاح البيع ما زالت تعرض زرّي الطباعة اليدويين.
  const receipt = fnBody('showReceipt');
  assert.match(receipt, /id="printReceiptBtn"/);
  assert.match(receipt, /printSale\(sale\)/);
  assert.match(receipt, /printKitchenTicket\(sale\)/);
});

test('الطباعة التلقائية: نافذة نجاح البيع تبقى ظاهرة مع الطباعة المباشرة', () => {
  // المسار التلقائي لا يفتح أي نافذة منبثقة داخل المنصة (modal)
  // فلا يستبدل نافذة النجاح — الطباعة في نافذة متصفح منفصلة.
  const body = fnBody('autoPrintAfterSale');
  assert.doesNotMatch(body, /openModal\(/);
  assert.doesNotMatch(body, /showReceipt\(/);
});
