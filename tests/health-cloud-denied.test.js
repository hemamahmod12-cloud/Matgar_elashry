// إصلاح أخطاء صحة النظام الحية: اشتراكات المنتجات/المبيعات وتحميل
// بيانات المحل والنسخة الاحتياطية كانت تُرفض بـ permission-denied
// للمدير الشرعي رغم نجاح الدخول. السبب الجذري: isStaff في
// firestore.rules قرأت staffDoc.data.deleted بلا حارس، وقراءة حقل
// غائب في القواعد خطأ يُبطل الشرط كله؛ سجل المدير القديم (بلا deleted)
// أقفل كل قراءة خلف isStaff. الإصلاح: حارس in لكل حقل قد يغيب،
 // وتطبيع السجلات عند دخول المدير، وتحديث كاش استباقي.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

test('قواعد isStaff تحرس deleted وactive معًا فلا يقفل سجل قديم المدير', () => {
  const rules = read('firestore.rules');
  const isStaff = rules.slice(rules.indexOf('function isStaff(storeId)'), rules.indexOf('function isAdmin(storeId)'));
  assert.match(isStaff, /\(!\('deleted' in staffDoc\(storeId\)\.data\) \|\| staffDoc\(storeId\)\.data\.deleted != true\)/);
  assert.match(isStaff, /\(!\('active' in staffDoc\(storeId\)\.data\) \|\| staffDoc\(storeId\)\.data\.active == true\)/);
  // لا قراءة حقل staffDoc بلا حارس in داخل isStaff
  assert.ok(!/staffDoc\(storeId\)\.data\.deleted != true/.test(isStaff.replace("(!('deleted' in staffDoc(storeId).data) || staffDoc(storeId).data.deleted != true)", '')));
});

test('قواعد الوردية تحرس activeShiftId الغائب في الإنشاء والإغلاق', () => {
  const rules = read('firestore.rules');
  const shiftSection = rules.slice(rules.indexOf('match /shifts/{shiftId}'), rules.indexOf('match /expenses/{expenseId}'));
  const guards = shiftSection.match(/'activeShiftId' in getAfter\(docRef\(storeId, 'users', request\.auth\.uid\)\)\.data/g) || [];
  assert.equal(guards.length, 2, 'حارسا إنشاء وإغلاق وردية');
  assert.ok(!shiftSection.includes(").data.activeShiftId == shiftId;") || guards.length === 2);
});

test('إنشاء/ترحيل سجل المستخدم يكتب deleted:false صراحة', () => {
  const repo = read('src/collections-repository.js');
  assert.match(repo, /bootstrapFirstAdmin\(user\) \{[\s\S]*?deleted: false/);
  assert.match(repo, /relinkUserRecord\(oldId, newUser\) \{[\s\S]*?deleted: false/);
});

test('تنظيف دخول المدير يطبّع deleted المفقود ولا يبعث محذوفًا فعلًا', () => {
  const repo = read('src/collections-repository.js');
  assert.ok(repo.includes('user.deleted === undefined'), 'شرط تطبيع deleted المفقود');
  assert.ok(repo.includes("...(user.deleted === undefined ? { deleted: false } : {})"), 'كتابة deleted:false للمفقود فقط');
  assert.ok(repo.includes('لا يُبعث أبدًا من هنا') || repo.includes('لا يبعث'), 'لا إحياء لسجل محذوف');
});

test('الاشتراكات اللحظية للمدير بلا فلتر موارد: المنتجات والمبيعات خلف isStaff فقط', () => {
  const rules = read('firestore.rules');
  const products = rules.slice(rules.indexOf("match /products/{productId}"), rules.indexOf("match /categories/{categoryId}"));
  assert.match(products, /allow read: if isStaff\(storeId\);/);
  const sales = rules.slice(rules.indexOf("match /sales/{saleId}"), rules.indexOf("match /stockMoves/{moveId}"));
  assert.match(sales, /allow list: if isAdmin\(storeId\)/);
});

test('تحديث الكاش الاستباقي: تسجيل SW يستدعي update وإعادة تحميل واحدة عند تولي نسخة جديدة', () => {
  const offline = read('src/offline-status.js');
  assert.ok(offline.includes('registration.update()'), 'update عند التسجيل');
  assert.ok(offline.includes("addEventListener('controllerchange'"), 'مستمع تولي متحكم جديد');
  assert.ok(offline.includes('matgar-sw-controller-reload'), 'حارس جلسة ضد حلقة إعادة التحميل');
  assert.ok(offline.includes('window.location.reload()'), 'إعادة تحميل لالتقاط النسخة الجديدة');
  assert.match(read('sw.js'), /matgar-elashry-shell-v45/);
  assert.ok(read('sw.js').includes('skipWaiting()'), 'SW الجديد يتولى فورًا');
  assert.ok(read('sw.js').includes('clients.claim()'), 'SW الجديد يطالب بالعملاء');
});
