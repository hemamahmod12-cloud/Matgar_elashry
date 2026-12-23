/* تبسيط الكاشير (2026-12-23، شكوى صاحب المنصة المتكررة «المنصه
   تحسها معقده»): التدفق الواحد الواضح — ابحث عن صنف ← اضغط
   لإضافته ← ادفع. لا تُحذف أي ميزة: الحقول الثانوية (ملاحظات
   الطلب، بيانات العميل، حفظ العميل، رسوم التوصيل) تُخفى خلف
   كشف واحد «تفاصيل الطلب والعميل» (عنصر details أصلي، بلا كود
   إضافي للفتح/الإغلاق)، ويُفتح تلقائيًا عند اختيار التوصيل لأن
   التوصيل يشترط بيانات العميل. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const index = read('index.html');
const cashier = read('src/cashier.js');

// محتوى كشف التفاصيل كاملًا (من فتحته لإغلاقه).
function detailsBlock() {
  const start = index.indexOf('<details id="orderDetails"');
  assert.ok(start >= 0, 'كشف تفاصيل الطلب غير موجود في شاشة الكاشير');
  const end = index.indexOf('</details>', start);
  assert.ok(end > start, 'كشف تفاصيل الطلب بلا إغلاق');
  return index.slice(start, end);
}

test('الكاشير: التدفق الرئيسي ظاهر دائمًا — بحث، نوع الطلب، الطاولة، الأصناف، السلة', () => {
  const details = detailsBlock();
  for (const id of ['posSearch', 'orderType', 'orderReference', 'posList', 'cartSection']) {
    assert.ok(index.includes(`id="${id}"`), `العنصر ${id} غير موجود`);
    assert.ok(!details.includes(`id="${id}"`), `العنصر الرئيسي ${id} مخفي داخل التفاصيل خطأً`);
  }
});

test('الكاشير: الحقول الثانوية كلها داخل كشف التفاصيل لا خارجه', () => {
  const details = detailsBlock();
  for (const id of ['orderNote', 'customerPhone', 'customerName', 'customerAddress',
    'customerSearchBtn', 'customerSaveBtn', 'deliveryFeeField', 'customerInfo']) {
    assert.ok(details.includes(`id="${id}"`), `الحقل الثانوي ${id} ليس داخل كشف التفاصيل`);
  }
  assert.match(details, /<summary[^>]*>تفاصيل الطلب والعميل<\/summary>/);
});

test('الكاشير: لا ميزة حُذفت — كل الحقول القديمة ما زالت موجودة بمعرّفاتها', () => {
  for (const id of ['posSearch', 'orderType', 'orderReference', 'orderNote',
    'customerPhone', 'customerName', 'customerAddress', 'customerSearchBtn',
    'customerSaveBtn', 'deliveryFee', 'customerInfo', 'scanBarcodeBtn',
    'reprintLastSaleBtn', 'posSectionTabs', 'posChips', 'parkedSection', 'posList', 'cartSection']) {
    assert.ok(index.includes(`id="${id}"`), `العنصر ${id} اختفى من شاشة الكاشير`);
  }
});

test('الكاشير: التوصيل يفتح التفاصيل تلقائيًا لأن بيانات العميل شرط فيه', () => {
  assert.match(cashier, /orderDetails/);
  assert.match(cashier, /getElementById\('orderDetails'\)/);
  // الفتح التلقائي عند التوصيل فقط؛ ولا إغلاق قسري لمن فتحه بنفسه.
  assert.match(cashier, /if\s*\(\s*prefix === '' && isDelivery\s*\)/);
  assert.match(cashier, /details\.open = true/);
  assert.doesNotMatch(cashier, /\.open\s*=\s*false/);
});
