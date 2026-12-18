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
assert.match(rules, /getAfter\(docRef\(storeId, 'saleRequests', data\.saleRequestId\)\)\.data\.status == 'completed'/);
assert.match(rules, /getAfter\(docRef\(storeId, 'invoiceCounters', 'main'\)\)\.data\.nextInvoiceNo == data\.invoiceNo \+ 1/);
assert.match(rules, /request\.resource\.data\.saleRequestId == saleId/);
// الكمية لا تتغير وحدها؛ حركة مقابلة بنفس المقدار والفاعل.
assert.match(rules, /function productQtyChangeHasMove\(storeId, productId\)/);
assert.match(rules, /changedOnly\(\['qty', 'updatedAt', 'updatedBy', 'lastStockMoveId', 'lastSaleId', 'deleted'\]\)/);
assert.match(rules, /request\.resource\.data\.source in \['sale', 'return', 'manual', 'purchase', 'stocktake'\]/);
assert.match(rules, /!\(request\.resource\.data\.source in \['manual', 'purchase', 'stocktake'\]\)\s*\|\| isAdmin\(storeId\)/);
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
assert.match(rules, /resource\.data\.cashierId == request\.auth\.uid/);
assert.match(rules, /resource\.data\.kitchenStatus == 'new' && request\.resource\.data\.kitchenStatus == 'preparing'/);
// الاسترجاع مرتبط بطلب مكتمل لنفس الفاتورة والفاعل.
assert.match(rules, /changedOnly\(\['returned', 'returnedAt', 'returnedBy', 'returnRequestId',/);
assert.match(rules, /getAfter\(docRef\(storeId, 'returnRequests', request\.resource\.data\.returnRequestId\)\)\.data\.saleId == saleId/);
// الورديات والمصروفات والموردون والحركات ليست قراءة/كتابة عامة للكاشير.
assert.match(rules, /match \/expenses\/\{expenseId\} \{\s*allow read: if isAdmin\(storeId\);/);
assert.match(rules, /match \/suppliers\/\{supplierId\} \{\s*allow read: if isAdmin\(storeId\);/);
assert.match(rules, /match \/stockMoves\/\{moveId\} \{\s*allow read: if isAdmin\(storeId\);/);
assert.match(rules, /resource\.data\.openedById == request\.auth\.uid/);
assert.match(rules, /getAfter\(docRef\(storeId, 'users', request\.auth\.uid\)\)\.data\.activeShiftId == shiftId/);
// الطلبات المعلقة لصاحبها، والعدّاد يتقدم خطوة واحدة مرتبطة بفاتورة.
assert.match(rules, /resource\.data\.createdById == request\.auth\.uid/);
assert.match(rules, /request\.resource\.data\.nextInvoiceNo == getAfter\(docRef\(storeId, 'sales', request\.resource\.data\.lastSaleId\)\)\.data\.invoiceNo \+ 1/);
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
assert.ok(fs.existsSync('firestore.rules.legacy'));
assert.ok(!fs.existsSync('firestore.rules.next'));
assert.match(fs.readFileSync('tests/firestore-rules-emulator.test.cjs', 'utf8'), /initializeTestEnvironment/);
console.log('firestore rules smoke tests: OK');
