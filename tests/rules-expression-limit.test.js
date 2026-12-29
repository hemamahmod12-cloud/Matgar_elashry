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
  assert.match(rules, /deltaEq\(d, o, 'totalSales', sign \* total\)/);
  assert.match(rules, /deltaEq\(d, o, 'cashSales', sign \* cash\)/);
  assert.match(rules, /function validStockMoveCreate\(storeId, moveId\)/);
  assert.match(rules, /function validCounterSaleLink\(storeId\)/);
  // لا فحص فرق عدّادي نقاط الوردية ولا حقول كسب النقاط في الفاتورة
  assert.doesNotMatch(rules, /loyaltyPointsEarned' in request\.resource\.data\)\s*\|\| request\.resource\.data\.loyaltyPointsEarned/);
  assert.doesNotMatch(rules, /data\.loyaltyPointsEarned is int/);
  // الحماية الجوهرية باقية
  assert.match(rules, /data\.discount == 0 \|\| isAdmin\(storeId\)/);
  assert.match(rules, /counter\.get\('nextInvoiceNo', 0\) == data\.invoiceNo \+ 1/);
  assert.match(rules, /let oldNext = resource == null \? 0 : oldNum\(resource\.data, 'nextInvoiceNo'\)/);
  assert.match(rules, /sale\.invoiceNo >= oldNext/);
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
  // 2أ-نقل (2026-12-27): الفحص في validSale تجاوز فعلًا حد 1000
  // تعبير في محاكي GitHub (run 52127460106) فرفض بيعًا شرعيًا
  // كاملًا — نُقل فحص البنود والضريبة لإنشاء الطلب (validRequest)
  // وربطت الفاتورة بمالية طلبها في validSale؛ القواعد صارت 1466
  // سطرًا والسقف المحلي 1480. الحكم التنفيذي محاكي GitHub.
  // مرور واحد للبنود (2026-12-27): إنشاء طلب 12 صنفًا تجاوز الحد
  // بفحص كل سطر ثم إعادة استخراج سعره للمجموع (run
  // 52137683947) فصار saleLineValue يفحص ويعيد القيمة مرة
  // واحدة، والمجموع نصفان 6+6 لسقف 10 متغيرات للدالة، ثم
  // قراءات مكررة/فحوص نوع زائدة/oldNum رقمي خُفضت بعد
  // run 52138418495 و52139000781؛ القواعد 1478 سطرًا.
  // المرحلة 3 (2026-12-27): match لقطة التكلفة saleCosts (مدير
  // فقط) + match أجزاء النسخة السحابية المُجزأة رفعاها إلى 1496 —
  // السقف المحلي 1500. المبلغان ليسا في مسار البيع الساخن (match
  // مستقل بلا get)، فلا أثر لهما على حد 1000 تعبير؛ الحكم
  // التنفيذي محاكي GitHub.
  // المرحلة 4 (2026-12-28): match دفتر ledgerMoves + دالة
  // validLedgerMove رفعاها إلى 1517 — السقف 1560 (نفس المبرر:
  // match مستقل بلا get، لا أثر على حد 1000 تعبير).
  assert.ok(rules.split('\n').length < 1560, 'القواعد أقصر من سقف 1560');
});

test('2أ-نقل: البنود عند إكمال الطلب والضريبة عند إنشائه، لا في الفاتورة', () => {
  const validRequest = rules.slice(
    rules.indexOf('function validRequest(data, storeId)'),
    rules.indexOf('function requestItemsOk'));
  assert.doesNotMatch(validRequest, /saleItemsOk\(data\)/);
  assert.match(validRequest, /taxRate/);
  const requestItemsOk = rules.slice(
    rules.indexOf('function requestItemsOk'),
    rules.indexOf('function shiftTotalsMatchSale'));
  assert.match(requestItemsOk, /saleItemsOk\(data, storeId\)/);
  assert.match(rules, /requestItemsOk\(request\.resource\.data, storeId\)/);
  const validSale = rules.slice(
    rules.indexOf('function validSale(data, storeId)'),
    rules.indexOf('function validShift(data)'));
  assert.doesNotMatch(validSale, /saleItemsOk\(data\)/);
  assert.doesNotMatch(validSale, /settingsData/);
  // ربط الفاتورة بطلبها بالإجمالي وحده (فرعي/ضريبة/خصم/توصيل
  // مربوطة بالإجمالي بمعادلة الإجمالي في validSale، وبنود الطلب
  // عند إكماله وضريبته عند إنشائه) — الربط الخماسي تجاوز حد
  // 1000 تعبير في معاملة بيع الطاولة (run 52131136196).
  assert.match(validSale, /oldNum\(req, 'total'\)/);
  assert.doesNotMatch(validSale, /oldNum\(req, 'subtotal'\)/);
  assert.doesNotMatch(validSale, /oldNum\(req, 'tax'\)/);
  assert.doesNotMatch(validSale, /oldNum\(req, 'discount'\)/);
  assert.doesNotMatch(validSale, /oldNum\(req, 'deliveryFee'\)/);
  // سعر السطر يقبل unitPrice (فاتورة) أو price (طلب)، وفحصه
  // وقيمته بمرور واحد لا مرورين.
  assert.match(rules, /let unit = line\.get\('unitPrice', null\);/);
  assert.match(rules, /function saleLineValue\(line, allowDisc\)/);
  assert.match(rules, /function saleItemsFirstSum\(items, n, allowDisc\)/);
  assert.match(rules, /function saleItemsNextSum\(items, n, allowDisc\)/);
  assert.match(rules, /function validRequestCustomer\(cust, orderType\)/);
  assert.doesNotMatch(validRequest, /oldNum\(data, 'tax'\)/);
  assert.doesNotMatch(rules, /function saleLineOk\(line\)/);
  assert.doesNotMatch(rules, /function saleItemsSumOk\(data\)/);
});
