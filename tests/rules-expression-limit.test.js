// v58: حارس ضد رجوع تضخم تعبيرات القواعد فوق حد Firestore (1000).
// المحاكي على GitHub هو الحكم التنفيذي؛ هذا فحص بنيوي محلي فقط.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const rules = fs.readFileSync('firestore.rules', 'utf8');

test('قواعد v58: قراءات مخزنة بـ let ومساعدا فروق بدل حرّاس مكررة', () => {
  assert.match(rules, /function staffData\(storeId\)/);
  assert.match(rules, /let d = signedIn\(\) \? staffData\(storeId\) : \{\};/);
  assert.match(rules, /function deltaEq\(data, old, key, expected\)/);
  assert.match(rules, /deltaEq\(d, o, 'totalSales', sign \* oldNum\(sale, 'total'\)\)/);
  assert.match(rules, /deltaEq\(d, o, 'cashSales', sign \* cash\)/);
  assert.match(rules, /function validStockMoveCreate\(storeId, moveId\)/);
  assert.match(rules, /function validCounterSaleLink\(storeId\)/);
  // لا فحص فرق عدّادي نقاط الوردية ولا حقول كسب النقاط في الفاتورة
  assert.doesNotMatch(rules, /loyaltyPointsEarned' in request\.resource\.data\)\s*\|\| request\.resource\.data\.loyaltyPointsEarned/);
  assert.doesNotMatch(rules, /data\.loyaltyPointsEarned is int/);
  // الحماية الجوهرية باقية
  assert.match(rules, /data\.discount == 0 \|\| isAdmin\(storeId\)/);
  assert.match(rules, /counter\.get\('nextInvoiceNo', 0\) == data\.invoiceNo \+ 1/);
  assert.match(rules, /sale\.invoiceNo >= oldNum\(resource\.data, 'nextInvoiceNo'\)/);
  // ح-3/ح-4 (2026-12-24): مجموعة returnAdjustments كاملة
  // (دالة تحقق + match) ومسارات originalCashierId رفعت السقف
  // من 1100 إلى 1140. بنود 13/14/1/2 (2026-12-24): حارس نسبة
  // + طلب تشغيلي + ربط قيد المردود بمعاملته رفعتها إلى 1240 —
  // الحارس الحقيقي ضد تضخم التعبيرات هو محاكي GitHub (حد 1000
  // تعبير)، لا عدد السطور هنا. بنود 11/12 (2026-12-24): فرع
  // استعادة قيود المردود للمدير + دور مدير قديم رفعاها إلى 1280.
  // دمج دفعات A–D (2026-12-24): validSettings + حجز اسم المستخدم
  // (usernames) + تقييد التحديث الذاتي للموظف رفعاها إلى 1308 —
  // السقف المحلي 1350. الحارس الحقيقي ضد تضخم التعبيرات هو
  // محاكي GitHub (حد 1000 تعبير)، لا عدد السطور هنا؛ يجب تأكيد
  // المحاكي بعد الرفع.
  // المرحلة 2أ (2026-12-27): saleLineOk + saleItemsSumOk (تفكيك
  // أول 12 سطرًا) + saleItemsOk + adminSaleShape + فحص ضريبة
  // الإعدادات في validSale + إغلاق حذف/تعديل التدقيق والعدّادات
  // رفعاها إلى 1435 — السقف المحلي 1450. بيع 12 صنفًا هو الأقرب
  // لحد التعبيرات؛ إن فشل محاكي GitHub بتجاوز 1000 تعبير يُخفَّض
  // التفكيك (مثلًا إلى 8) أو يُسقَط حد خصم السطر.
  assert.ok(rules.split('\n').length < 1450, 'القواعد أقصر من سقف 1450');
});
