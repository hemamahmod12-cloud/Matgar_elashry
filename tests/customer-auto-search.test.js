/* البحث التلقائي بالتليفون في الكاشير + حارس الاسم: فحص بنيوي
   للربط (المستمع والمهلة والشرط)؛ السلوك مغطى في
   tests/delivery-customers.test.js عبر المستودع الوهمي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('خانة تليفون الكاشير تبحث تلقائيًا عند اكتمال 11 رقمًا بعد توقف قصير', () => {
  const cashier = read('src/cashier.js');
  assert.match(cashier, /phoneSearchTimer/);
  assert.match(cashier, /clearTimeout\(phoneSearchTimer\)/);
  assert.match(cashier, /if\s*\(\s*phone\.length === 11\s*\)/);
  assert.match(cashier, /setTimeout\(\(\) => searchCustomerByPhone\(''\), 400\)/);
});

test('حارس الاسم موجود في saveCustomer ومسار البيع', () => {
  const repo = read('src/collections-repository.js');
  assert.match(repo, /CUSTOMER_NAME_CONFLICT/);
  assert.match(repo, /allowRename/);
  assert.match(repo, /storedName \|\| customerProfile\.name/);
  assert.match(repo, /storedAddress \|\| customerProfile\.address/);
});

test('الواجهتان تسألان قبل تغيير الاسم: الكاشير وشاشة العملاء', () => {
  const cashier = read('src/cashier.js');
  assert.match(cashier, /CUSTOMER_NAME_CONFLICT/);
  assert.match(cashier, /saveCustomer\(fields, \{ allowRename: true \}\)/);
  const app = read('src/app.js');
  assert.match(app, /CUSTOMER_NAME_CONFLICT/);
  assert.match(app, /saveCustomer\(profile, \{ allowRename: true, existingId: /);
});
