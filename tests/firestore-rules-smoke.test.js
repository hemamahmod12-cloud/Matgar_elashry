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
// رفض افتراضي لكل شيء آخر، بما فيه مستوى الجذر.
assert.match(rules, /match \/\{document=\*\*\}/);
assert.match(rules, /allow read, write: if false;/);
// القواعد القديمة محفوظة للرجوع، ومسودة .next أُلغيت بعد دمجها.
assert.ok(fs.existsSync('firestore.rules.legacy'), 'firestore.rules.legacy موجود للرجوع');
assert.ok(!fs.existsSync('firestore.rules.next'), 'firestore.rules.next أُلغيت بعد الدمج');
assert.match(fs.readFileSync('tests/firestore-rules-emulator.test.cjs', 'utf8'), /initializeTestEnvironment/);
assert.match(fs.readFileSync('.github/workflows/firestore-rules-emulator.yml', 'utf8'), /emulators:exec/);
console.log('firestore rules smoke tests: OK');
