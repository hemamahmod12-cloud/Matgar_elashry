# سجل البيانات الموحد — مخطط كل مجموعة

سجل واحد محترف يقود المنصة: لا «بيانات قديمة» و«بيانات جديدة».
كل سجل في كل مجموعة له نفس الحقول والأنواع والافتراضيات أدناه،
والمخطط منفَّذ في `src/data-schema.js` (`MatgarSchema`، إصدار
المخطط 1):

- **إنشاء أي سجل جديد** يمر بالمخطط (`withDefaults` داخل
  `entryFor` في `collections-repository.js`) فلا يولد ناقصًا.
- **السجلات التاريخية** تُطبَّع مرة واحدة بزر «تنظيف وتطبيع
  السجلات» في الإعدادات (للمدير، بعد تنزيل نسخة استعادة JSON):
  يكمل الحقول الناقصة ويظبط الأنواع، بلا حذف أي سجل وبلا تغيير
  مبلغ أو كمية حقيقية، مع تقرير بعدد المصلح في كل مجموعة.
  إعادة التشغيل آمنة: الثاني لا يكتب شيئًا.
- بعد نجاح التطبيع يُختم `settings/main` بـ `schemaVersion: 1`
  و`recordsNormalizedAt`.

قواعد التطبيع العامة:

- الرقم النصي (`"125.5"` أو «١٢٥٫٥») يصبح رقمًا **بنفس القيمة**.
- الحقل الغائب يأخذ افتراضيه الموثق أدناه.
- القيمة المستحيلة حيث تشترط قواعد Firestore حدًّا (مبلغ سالب،
  عدّاد كسري، اسم أطول من الحد) تُصحَّح وتظهر في التقرير.
- ما لا يمكن إصلاحه دون اختراع بيانات (أمر شراء/جرد بلا سطور،
  مصروف بمبلغ سالب، فاتورة بلا رقم/تاريخ) **يبقى كما هو**
  ويُبلَّغ عنه في التقرير.
- التاريخ لا يُختم بتاريخ اليوم أبدًا: يُكمل أحد `date`/`createdAt`
  من الآخر، والغائب منهما معًا يبقى بلا تاريخ ويُبلَّغ عنه.

## المجموعات المطبَّعة

كلها تحت `stores/{storeId}/`.

### products — المنتجات
`name` نص 1–200 (الغائب: «صنف بدون اسم») · `qty` رقم 0–1,000,000
· `sellPrice` مبلغ 0–100M (الغائب: 0 + `needsPrice: true` فلا
يُباع مجانًا) · `deleted` منطقي (افتراضي false) · `active` منطقي
(true) · `category` نص · `barcode` نص · `unit` نص · `minQty`
رقم · `sizes`/`modifiers` قائمة `{name, price}` · `recipe` قائمة
`{productId, qty}` حتى 50 بلا تكرار وبلا ذات.
`buyPrice` **ليس** على المنتج (مكانه `productCosts`)؛ الترحيل
يسبق التطبيع، والباقي لتعارض تكلفة يُبلَّغ ولا يُمسح.

### categories — الفئات
`name` نص غير فارغ · `deleted` منطقي (false).

### suppliers — الموردون
`name` نص غير فارغ («مورد») · `deleted` منطقي (false) ·
`phone`/`address` نص إن وُجدا.

### productCosts — التكلفة السرية (مدير فقط)
`buyPrice` مبلغ · `recipeCost` مبلغ إن وُجد · `updatedBy` نص.
معرّف المستند هو معرّف المنتج.

### customers — العملاء
المعرّف هو رقم الهاتف المطبَّع و`phone` يساويه دائمًا · `name`
نص ≤100 · `address` نص ≤300 · `points`/`ordersCount` عدد صحيح
≥0 · `totalSpent` مبلغ · `lastSaleId` نص · `createdBy`/
`updatedBy` نص · `createdAt`/`updatedAt` Timestamp (يُكملان من
`lastOrderAt`/`date` إن غابا) · `lastOrderAt` Timestamp أو null.

### users — المستخدمون
`name`/`username` نص 1–100 (يُكمل أحدهما من الآخر) · `role`
`admin` أو `cashier` (الغائب/المجهول: `cashier` — أقل صلاحية،
ولا يُخمَّن مديرًا أبدًا، ويُبلَّغ عنه) · `active` منطقي (true) ·
`deleted` منطقي (false) · `authEmail` نص إن وُجد · `activeShiftId`
نص أو null. `password`/`passwordHash` **يُحذفان فعليًا** — الدخول
عبر Firebase Auth وحده. دور المدير المنفِّذ نفسه لا يُمس.

### shifts — الورديات
`shiftNo` عدد صحيح ≥1 (الناقص يُسند فوق أعلى رقم موجود) ·
`status` `open`/`closed` · `openedAt` رقم ms · `openedById` نص ·
`openingCash` مبلغ · `deleted` منطقي (false) · المجاميع
`totalSales`/`cashSales`/`cardSales`/`walletSales`/`deliveryFees`
مبالغ · `salesCount`/`loyaltyPointsEarned`/`loyaltyPointsRedeemed`
أعداد صحيحة · `lastSaleId` نص · `closingCash`/`expectedCash`/
`cashDifference` أرقام (الفارق قد يكون سالبًا شرعًا — قيمته لا
تُمس) · `closedAt` رقم ms إن وُجد.

### sales — الفواتير
`invoiceNo` عدد صحيح ≥1 · `cashierId` نص · `items` قائمة سطور
(كمية/سعر أرقام، اسم ≤200) · `subtotal`/`discount`/`tax`/`total`/
`received`/`change` مبالغ إن وُجدت · `paymentMethod` نقدي/بطاقة/
محفظة/تقسيم · `paymentParts` قائمة `{method, amount}` ·
`returned` منطقي (false) · `date` رقم ms و`createdAt` Timestamp
(يُكمل أحدهما من الآخر) · `shiftId` نص أو null ·
`deliveryFee`/`loyaltyDiscount` مبالغ، ونقاط الولاء أعداد صحيحة،
إن وُجدت · `customerId` نص 8–15 أو null · `customerName` ≤100 ·
`customerPhone` ≤15 · `customerAddress` ≤300.
`kitchenStatus`/`deliveryStatus` الغائبتان على فاتورة تاريخية
**تبقيان غائبتين** (إضافتهما «جديد» تغرق المطبخ بطلبات قديمة)؛
الحاضرة بقيمة مجهولة تُغلق (`served`/`delivered`).

### expenses — المصروفات
`amount` رقم ≥0 (السالب يُترك ويُبلَّغ) · `deleted` منطقي
(false) · `title`/`category`/`note` نصوص إن وُجدت · `date` رقم
ms إن أمكن إكماله من `createdAt`.

### parkedOrders — الطلبات المعلقة
`deleted` منطقي (false) · `createdById` نص · `items` قائمة سطور
مطبَّعة · `date`/`total`/`customerName`/`customerPhone` إن وُجدت.

### purchaseOrders — أوامر الشراء (مدير فقط)
`supplierName` نص 1–200 («مورد») · `items` قائمة 1–200 (كمية/
تكلفة أرقام) — الفارغة تُترك وتُبلَّغ · `status`
draft/sent/partial/received · `totalCost` مبلغ · `deleted` منطقي.

### stockCounts — جلسات الجرد (مدير فقط)
`status` draft/confirmed · `lines` قائمة 1–500
(`systemQty`/`countedQty`/`diffQty` أرقام أو null) — الفارغة
تُترك وتُبلَّغ · `deleted` منطقي.

### invoiceCounters — العدّادات
`main`: `nextInvoiceNo` عدد صحيح لا يقل عن أعلى رقم فاتورة
موجود +1 ولا عن 1000 (العدّاد لا يرجع أبدًا) · `lastCashierId`/
`lastSaleId` نص. `shift`: `nextShiftNo` فوق أعلى رقم وردية +1 ·
`lastCashierId`/`lastShiftId` نص. العدّاد الغائب أصلًا يُنشأ.

## مجموعات لا تُطبَّع كتابةً (أرشيف ثابت)

- `stockMoves` — سجل حركات مخزون محاسبي؛ قواعد Firestore تمنع
  تحديثه أصلًا (`allow update: if false`).
- `saleRequests` / `returnRequests` — سجل معاملات مكتملة.
- `auditLog` — سجل مراجعة. `backups` — نسخ سحابية.
- `settings/main` — إعدادات المحل؛ يُختم فقط بإصدار المخطط
  ووقت التطبيع، وقيمه لا تُمس.

## تطابق القواعد والعميل

حدود هذا المخطط هي حدود `firestore.rules` نفسها (`validProduct`،
`validUser`، `validCustomer`، `validShift`، `validPurchaseOrder`،
`validStockCount`، `validSale`): ما ينتجه التطبيع يمر بتلك
الدوال، وما ينتجه الإنشاء الجديد يمر بها من أول كتابة. التسامح
القديم في قواعد التحديث (`validProductUpdate`/`validShiftUpdate`
/`validUserUpdate`: حقل غائب أو قيمة قديمة بلا تغيير تمر) يبقى
شبكة أمان أثناء النافذة قبل تشغيل التطبيع، لا بديلًا عنه.
