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
  // ح-3: جدول flagOn الموحد مع العميل بدل القائمة القديمة.
  assert.match(isStaff, /flagOn\(d\.get\('active', true\)\)/);
  assert.match(isStaff, /!flagOn\(d\.get\('deleted', false\)\)/);
  // لا قراءة حقل staffDoc بلا حارس in داخل isStaff
  assert.ok(!/staffDoc\(storeId\)\.data\.deleted != true/.test(isStaff));
});

test('قواعد الوردية تحرس activeShiftId الغائب في الإنشاء والإغلاق', () => {
  const rules = read('firestore.rules');
  const shiftSection = rules.slice(rules.indexOf('match /shifts/{shiftId}'), rules.indexOf('match /expenses/{expenseId}'));
  const guards = shiftSection.match(/'activeShiftId' in getAfter\(docRef\(storeId, 'users', request\.auth\.uid\)\)\.data/g) || [];
  // ق1: حارس إغلاق المؤشر صار في دالة shiftCloseOk المشتركة.
  const closeFn = rules.slice(rules.indexOf('function shiftCloseOk'), rules.indexOf('function shiftSaleTotalsOk'));
  const closeGuard = closeFn.match(/\.data\.get\('activeShiftId', null\) != shiftId/g) || [];
  assert.equal(guards.length + closeGuard.length, 2, 'حارسا إنشاء وإغلاق وردية');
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

test('تحديث الكاش الاستباقي: تسجيل SW يستدعي update وإعادة تحميل مؤجلة للخمول عند تولي نسخة جديدة (م-14)؛ التفعيل بأمر من بانر «حدّث الآن» لا عند التثبيت (دفعة 4)', () => {
  const offline = read('src/offline-status.js');
  assert.ok(offline.includes('registration.update()'), 'update عند التسجيل');
  assert.ok(offline.includes("addEventListener('controllerchange'"), 'مستمع تولي متحكم جديد');
  // م-14: لا حارس «مرة لكل تبويب» (كان يجمّد التحديث الثاني)؛
  // الحماية الآن: أول تولٍّ بلا متحكم لا يعيد، والإعادة تنتظر
  // سلة فارغة ومودال مغلقًا — السلوك مثبت في sw-update-m14.
  assert.ok(!offline.includes('matgar-sw-controller-reload'), 'حارس المرة الواحدة أزيل');
  assert.ok(offline.includes('__matgarCartCount'), 'تأجيل الإعادة أثناء سلة مفتوحة');
  assert.ok(offline.includes('window.location.reload()'), 'إعادة تحميل لالتقاط النسخة الجديدة');
  assert.match(read('sw.js'), /matgar-elashry-shell-v102/);
  // دفعة 4: SW الجديد لا يتولى عند التثبيت بل برسالة من زر «حدّث الآن».
  assert.ok(read('sw.js').includes("type === 'SKIP_WAITING'"), 'التفعيل برسالة من البانر');
  assert.ok(read('sw.js').includes('skipWaiting()'), 'skipWaiting موجود عبر الرسالة');
  assert.ok(read('sw.js').includes('clients.claim()'), 'SW الجديد يطالب بالعملاء');
});
