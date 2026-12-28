/* فحص بنيوي فقط؛ الاختبار التنفيذي يحتاج Firebase Emulator أو Rules Playground. */
const assert = require('node:assert/strict');
const fs = require('node:fs');

const rules = fs.readFileSync('firestore.rules', 'utf8');
assert.match(rules, /rules_version\s*=\s*'2'/);
assert.match(rules, /match \/stores\/\{storeId\}/);
assert.doesNotMatch(rules, /match \/storeData\//);
for (const collection of ['users', 'products', 'categories', 'suppliers', 'saleRequests', 'sales', 'returnRequests', 'stockMoves', 'invoiceCounters', 'settings', 'auditLog', 'backups', 'parkedOrders', 'expenses', 'shifts', 'customers']) {
  assert.match(rules, new RegExp(`match /${collection}/\\{`));
}
// الفاتورة لا تُنشأ مباشرة: طلب مكتمل وعدّاد مطابق بعد المعاملة.
assert.match(rules, /function validSale\(data, storeId\)/);
assert.match(rules, /req\.get\('status', ''\) == 'completed'/);
assert.match(rules, /counter\.get\('nextInvoiceNo', 0\) == data\.invoiceNo \+ 1/);
assert.match(rules, /request\.resource\.data\.saleRequestId == saleId/);
// الكمية لا تتغير وحدها؛ حركة مقابلة بنفس المقدار والفاعل.
assert.match(rules, /function productQtyChangeHasMove\(storeId, productId\)/);
assert.match(rules, /changedOnly\(\['qty', 'updatedAt', 'updatedBy', 'lastStockMoveId', 'lastSaleId', 'deleted'\]\)/);
// د-6: مصدر 'import' لحركات الاستيراد — للمدير فقط كغيره.
assert.match(rules, /d\.source in \['sale', 'return', 'manual', 'purchase', 'stocktake', 'import'\]/);
assert.match(rules, /!\(d\.source in \['manual', 'purchase', 'stocktake', 'import'\]\) \|\| isAdmin\(storeId\)/);
// التكلفة السرية وأوامر الشراء والجرد للمدير فقط قراءة وكتابة.
for (const collection of ['productCosts', 'purchaseOrders', 'stockCounts']) {
  const block = rules.split(`match /${collection}/`)[1].split('match /')[0];
  assert.match(block, /allow read: if isAdmin\(storeId\)/);
  assert.match(block, /allow create(, update)?: if isAdmin\(storeId\)/);
  assert.match(block, /allow delete: if isAdmin\(storeId\)/);
  assert.doesNotMatch(block, /isActiveUser/);
}
// المطبخ لصاحب الفاتورة/المدير وبانتقال للأمام فقط.
assert.match(rules, /changedOnly\(\['kitchenStatus', 'kitchenUpdatedAt', 'kitchenCreatedAt'\]\)/);
assert.match(rules, /resource\.data\.get\('cashierId', ''\) == request\.auth\.uid/);
assert.match(rules, /resource\.data\.kitchenStatus == 'new' && request\.resource\.data\.kitchenStatus == 'preparing'/);
// الاسترجاع مرتبط بطلب مكتمل لنفس الفاتورة والفاعل.
assert.match(rules, /changedOnly\(\['returned', 'returnedAt', 'returnedBy', 'returnRequestId',/);
assert.match(rules, /getAfter\(docRef\(storeId, 'returnRequests', request\.resource\.data\.returnRequestId\)\)\.data\.saleId == saleId/);
// الورديات والمصروفات والموردون والحركات ليست قراءة/كتابة عامة للكاشير.
assert.match(rules, /match \/expenses\/\{expenseId\} \{[\s\S]*?allow read: if isAdmin\(storeId\)\s*\|\| \(isStaff\(storeId\)/); // م-18: مربوط وردية الكاشير فقط
assert.match(rules, /match \/suppliers\/\{supplierId\} \{\s*allow read: if isAdmin\(storeId\);/);
assert.match(rules, /match \/stockMoves\/\{moveId\} \{\s*allow read: if isAdmin\(storeId\);/);
assert.match(rules, /resource\.data\.openedById == request\.auth\.uid/);
assert.match(rules, /getAfter\(docRef\(storeId, 'users', request\.auth\.uid\)\)\.data\.activeShiftId == shiftId/);
// الطلبات المعلقة لصاحبها، والعدّاد يتقدم خطوة واحدة مرتبطة بفاتورة.
assert.match(rules, /resource\.data\.createdById == request\.auth\.uid/);
assert.match(rules, /d\.nextInvoiceNo == sale\.invoiceNo \+ 1/);
assert.match(rules, /changedOnly\(\['status', 'saleId', 'invoiceNo', 'completedAt',/);
assert.match(rules, /changedOnly\(\['status', 'completedAt'\]\)/);
// الإعداد الأول لمتجر جديد فقط، لا لمتجر له إعدادات قائمة.
assert.match(rules, /!exists\(docRef\(storeId, 'settings', 'main'\)\)/);
assert.match(rules, /function bootstrapReady\(storeId\)/);
// حذف المجموعات المالية للمدير؛ parkedOrders استثناء صاحبها فقط.
for (const collection of ['users', 'products', 'categories', 'suppliers', 'sales', 'stockMoves', 'expenses', 'shifts', 'saleRequests', 'returnRequests']) {
  const block = rules.split(`match /${collection}/`)[1].split('match /')[0];
  assert.match(block, /allow delete: if isAdmin\(storeId\)/);
}
assert.match(rules, /match \/\{document=\*\*\}/);
assert.match(rules, /allow read, write: if false;/);
// إغلاق الوردية: سبب الفارق مسموح نصًا قصيرًا وإجباري عند فرق غير صفر،
// ولا يفتح بابًا لحقول أخرى — changedOnly يبقى مقفلًا على حقول الإغلاق.
assert.match(rules, /changedOnly\(\['status', 'closedAt', 'closingCash', 'expectedCash', 'expensesTotal', 'cashReturnsOtherShift', 'cashDifference', 'cashDifferenceNote', 'updatedAt', 'deleted', 'openedById', 'openedAt'\]\)/);
assert.match(rules, /request\.resource\.data\.cashDifferenceNote is string/);
assert.match(rules, /request\.resource\.data\.cashDifferenceNote\.size\(\) <= 200/);
assert.match(rules, /request\.resource\.data\.cashDifference == 0/);
assert.match(rules, /cashDifferenceNote/);
// م-3 (إصلاح 2026-12-24): customerOriginKept يقرأ منشأ العميل عبر .get()
// فقط — وصول نقطي لحقل غائب (createdBy/createdAt) يرمي خطأ ويرفض
// شفاء عميل legacy بلا منشأ؛ والمساواة نفسها عبر .get() أيضًا.
const originFn = rules.split('function customerOriginKept()')[1].split('function ')[0];
assert.doesNotMatch(originFn, /resource\.data\.createdBy(?!\w)/);
assert.doesNotMatch(originFn, /resource\.data\.createdAt(?!\w)/);
assert.match(originFn, /resource\.data\.get\('createdBy', ''\)\.size\(\) > 0/);
assert.match(originFn, /request\.resource\.data\.get\('createdBy', ''\) == resource\.data\.get\('createdBy', ''\)/);
assert.ok(!fs.existsSync('firestore.rules.legacy'), 'قواعد انتقالية قديمة أُزيلت (خطة D)');
assert.ok(!fs.existsSync('firestore.rules.next'));
assert.match(fs.readFileSync('tests/firestore-rules-emulator.test.cjs', 'utf8'), /initializeTestEnvironment/);
console.log('firestore rules smoke tests: OK');
