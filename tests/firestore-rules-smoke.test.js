/* فحص بنيوي فقط؛ الاختبار التنفيذي يحتاج Firebase Emulator أو Rules Playground. */
const assert = require('node:assert/strict');
const fs = require('node:fs');

const rules = fs.readFileSync('firestore.rules', 'utf8');
assert.match(rules, /rules_version\s*=\s*'2'/);
// النموذج الجديد stores/{storeId} — لا UID مدير مثبّت ولا مسارات storeData القديمة.
assert.match(rules, /match \/stores\/\{storeId\}/);
assert.doesNotMatch(rules, /VvzxZTFfYOawEnk4vw3QtFNFGR2/);
assert.doesNotMatch(rules, /match \/storeData\//);
// كل المجموعات التي يكتبها التطبيق لها قاعدة.
for (const collection of ['users', 'products', 'categories', 'suppliers', 'saleRequests', 'sales', 'returnRequests', 'stockMoves', 'invoiceCounters', 'settings', 'auditLog', 'backups', 'parkedOrders', 'expenses', 'shifts']) {
  assert.match(rules, new RegExp(`match /${collection}/\\{`));
}
// تحديث حالة المطبخ فقط على الفواتير — لا تعديل عام من المتصفح.
assert.match(rules, /kitchenStatus/);
assert.match(rules, /hasOnly\(\['kitchenStatus', 'kitchenUpdatedAt', 'kitchenCreatedAt'\]\)/);
// me() يجب أن تمرّر uid الحالي إلى userRef(storeId, uid) — نداء بوسيط واحد
// يكسر كل فحوصات الدور (hasRole) وقت التشغيل.
assert.match(rules, /function me\(storeId\) \{\s*return get\(userRef\(storeId, request\.auth\.uid\)\)\.data;\s*\}/);
// الخطة المجانية (Spark) بدون دوال سحابية: الحذف للمدير فقط على مجموعات
// المسح، وتحديث عدّاد الفواتير للمدير فقط (إرجاعه إلى 1000 عند المسح).
for (const collection of ['users', 'products', 'categories', 'suppliers', 'sales', 'stockMoves', 'expenses', 'shifts', 'parkedOrders', 'saleRequests', 'returnRequests', 'auditLog']) {
  const block = rules.split(`match /${collection}/`)[1].split('match /')[0];
  assert.match(block, /allow delete: if isAdmin\(storeId\);/);
}
{
  const block = rules.split('match /invoiceCounters/')[1].split('match /')[0];
  assert.match(block, /allow update: if isAdmin\(storeId\)/);
}
// البيع من المتصفح (الخطة المجانية بدون دوال): إنشاء فاتورة صحيحة، وحركة
// مخزون صحيحة، وتحديث كمية المنتج فقط، وزيادة العدّاد بمقدار 1، وإكمال
// طلبات البيع/الاسترجاع — وكلها مقيدة بشروط دقيقة، لا كتابة عامة.
assert.match(rules, /function validSale\(data\)/);
assert.match(rules, /function validStockMove\(data\)/);
// حركات المخزون: مصدرها 'sale' أو 'return' أو 'manual'؛ اليدوية بلا فاتورة.
assert.match(rules, /data\.source in \['sale', 'return', 'manual'\]/);
assert.match(rules, /data\.source == 'manual' \|\| data\.saleId\.size\(\) > 0/);
assert.match(rules, /allow create: if isStaff\(storeId\) && validSale\(request\.resource\.data\);/);
assert.match(rules, /allow create: if isStaff\(storeId\) && validStockMove\(request\.resource\.data\);/);
assert.match(rules, /hasOnly\(\['qty', 'updatedAt', 'updatedBy'\]\)/);
assert.match(rules, /request\.resource\.data\.nextInvoiceNo == resource\.data\.nextInvoiceNo \+ 1/);
assert.match(rules, /request\.resource\.data\.nextInvoiceNo == 1001/);
assert.match(rules, /hasOnly\(\['status', 'saleId', 'invoiceNo', 'completedAt'\]\)/);
assert.match(rules, /hasOnly\(\['status', 'completedAt'\]\)/);
assert.match(rules, /hasOnly\(\['returned', 'returnedAt', 'returnedBy'\]\)/);
// مقارنة الإجمالي بسماحية قرش — المساواة الدقيقة قد تفشل بآخر خانة ثنائية.
assert.doesNotMatch(rules, /data\.total == data\.subtotal - data\.discount \+ data\.tax/);
// رفض افتراضي لكل شيء آخر، بما فيه مستوى الجذر.
assert.match(rules, /match \/\{document=\*\*\}/);
assert.match(rules, /allow read, write: if false;/);
// القواعد القديمة محفوظة للرجوع، ومسودة .next أُلغيت بعد دمجها.
assert.ok(fs.existsSync('firestore.rules.legacy'), 'firestore.rules.legacy موجود للرجوع');
assert.ok(!fs.existsSync('firestore.rules.next'), 'firestore.rules.next أُلغيت بعد الدمج');
assert.match(fs.readFileSync('tests/firestore-rules-emulator.test.cjs', 'utf8'), /initializeTestEnvironment/);
assert.match(fs.readFileSync('.github/workflows/firestore-rules-emulator.yml', 'utf8'), /emulators:exec/);
console.log('firestore rules smoke tests: OK');
