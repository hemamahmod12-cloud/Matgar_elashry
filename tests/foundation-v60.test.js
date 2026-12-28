/* v60 — إصلاح الأساس (GitHub + Firebase):
   كود: مجاميع وردية لا تتضاعف عند إعادة المزامنة، دخول لا يُطرد
   مستخدمًا يوميًا بعد 7 أيام، تحميل الدخول بمهلة، تطبيع لا يستبدل
   هاتفًا صالحًا ولا يخفض مديرًا قديمًا، استعادة ترفض النسخة الفارغة
   والفاتورة المخالفة لمعادلتها وتطبع مجاميع الوردية، مسح العدّاد
   بحذف+إنشاء.
   قواعد: طلب جديد بخصم نقاط مرفوض، عدّاد المدير لا يرجع للخلف،
   إغلاق الوردية بأرقام ملزمة ومتوقع مربوط.
   محاكي GitHub هو الحكم التنفيذي للقواعد لاحقًا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const Schema = require(path.join(root, 'src/data-schema.js'));
const rules = read('firestore.rules');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');

const NOW = 1766000000000;
const applyPatch = (doc, patch) => {
  const out = { ...doc };
  Object.entries(patch).forEach(([field, value]) => {
    if (value === Schema.DELETE_FIELD) delete out[field];
    else out[field] = value;
  });
  return out;
};
const normalized = (collection, doc) => {
  const { patch } = Schema.normalizeRecord(collection, String(doc.id), { ...doc }, { now: NOW, adminUid: 'admin1' });
  return applyPatch(doc, patch);
};

test('تطبيع العميل: هاتف صالح مختلف عن المعرّف يُترك كما هو', () => {
  const out = normalized('customers', { id: '01001234567', name: 'محمود', phone: '01009998877' });
  assert.equal(out.phone, '01009998877', 'هاتف صالح لا يُستبدل بهاتف المعرّف القديم');
});

test('تطبيع العميل: هاتف غير صالح يُستبدل بهاتف المعرّف', () => {
  const out = normalized('customers', { id: '01001234567', name: 'محمود', phone: 'wrong' });
  assert.equal(out.phone, '01001234567');
});

test('تطبيع المستخدمين: صيغ المدير القديمة تصبح admin', () => {
  for (const role of ['manager', 'مدير', 'Admin', 'administrator']) {
    const out = normalized('users', { id: 'u-' + role, username: 'x', role });
    assert.equal(out.role, 'admin', `الدور ${role} مدير لا كاشير`);
  }
  const unknown = normalized('users', { id: 'u9', username: 'x', role: 'superuser' });
  assert.notEqual(unknown.role, 'cashier', 'دور مجهول لا يُختم «كاشير» بصمت');
  const { unfixable } = Schema.normalizeRecord('users', 'u9', { username: 'x', role: 'superuser' }, { now: NOW, adminUid: 'admin1' });
  assert.ok(unfixable.some(m => /دور/.test(m)), 'دور مجهول يُبلَّغ ليُحدَّد صراحةً من شاشة المستخدمين');
});

test('الكاشير: مجاميع الوردية محمية بعلم saleAlreadyPresent', () => {
  assert.match(cashierSrc, /if\(sale\?\.shiftId && !saleAlreadyPresent\)\{/,
    'تحديث مجاميع الوردية لا يجري لفاتورة موجودة أصلًا — بلا مضاعفة عند إعادة المزامنة');
});

test('الدخول: ختم آخر استخدام أونلاين يحكم بدل lastSignInTime وحده', () => {
  assert.match(appSrc, /function stampLastOnlineUse\(\)/, 'دالة ختم الاستخدام موجودة');
  assert.match(appSrc, /lastOnlineUseMs\(\)/, 'الاستعادة تقرأ ختم الاستخدام');
  assert.match(appSrc, /Math\.max\(Number\.isFinite\(lastSignIn\) \? lastSignIn : 0, lastOnlineUseMs\(\)\)/,
    'الحكم أحدث نشاط (ختم أو دخول بكلمة مرور)');
  assert.match(appSrc, /if\(navigator\.onLine\) stampLastOnlineUse\(\);/,
    'الدخول الناجح أونلاين يُختم في showApp');
});

test('الدخول اليدوي: تحميل البيانات بمهلة 10 ثوانٍ ورسالة مهلة صريحة', () => {
  const hits = appSrc.match(/MatgarUtils\.withTimeout\(loadAll\(\), 10000, 'انتهت مهلة تحميل بيانات المحل'\)/g) || [];
  assert.ok(hits.length >= 2, `تحميل الدخول (إنشاء مدير + دخول عادي) بمهلة — وجد ${hits.length}`);
  assert.match(read('src/shared-utils.js'), /انتهت مهلة تحميل بيانات المحل — تحقق من الاتصال وحاول مرة أخرى/,
    'خطأ المهلة يُعرض كمهلة لا ككلمة مرور خاطئة');
  assert.match(appSrc, /MatgarUtils\.loginFailureMessage\(e\)/,
    'معالج الدخول يعرض رسالة المهلة المميزة من loginFailureMessage');
});

test('الاستعادة: نسخة فارغة تُرفض قبل أي كتابة', () => {
  assert.match(repoSrc, /النسخة فارغة: لا منتجات ولا مبيعات فيها — لن تُستعاد/);
  assert.match(repoSrc, /if \(prepared\.products\.length === 0 && prepared\.sales\.length === 0\)/);
});

test('الاستعادة: فاتورة مخالفة لمعادلة إجماليها تُرفض وسطورها تُفحص', () => {
  assert.match(repoSrc, /const expectedTotal = doc\.subtotal - doc\.discount - doc\.loyaltyDiscount \+ doc\.tax \+ doc\.deliveryFee;/);
  assert.match(repoSrc, /فاتورة #\$\{doc\.invoiceNo\} بإجمالي غير مطابق لمعادلتها في النسخة/);
  assert.match(repoSrc, /فاتورة بكمية غير صالحة في النسخة/);
  assert.match(repoSrc, /فاتورة بسعر سالب في النسخة/);
});

test('الاستعادة: مجاميع الوردية تُطبع رقميًا قبل الكتابة', () => {
  assert.match(repoSrc, /doc\.totalSales = Math\.max\(0, numberOrZero\(doc\.totalSales\)\);/);
  assert.match(repoSrc, /doc\.cashDifference = numberOrZero\(doc\.cashDifference\);/,
    'فارق الدرج يبقى سالبًا إن كان سالبًا — قيمة حقيقية');
});

test('المسح محذوف: لا تصفير عدّاد من المتصفح، وقاعدة عدم الرجوع باقية', () => {
  assert.doesNotMatch(repoSrc, /wipeTestData/,
    'دالة المسح حُذفت 2026-12-21 — المسح من Firebase Console فقط');
  // المسح الآن يدوي من Firebase Console (حذف+إنشاء)؛ والقاعدة التي
  // تمنع رجوع العدّاد بالتحديث ما زالت تحرس المسار المباشر.
  assert.match(rules, /request\.resource\.data\.nextInvoiceNo >= resource\.data\.nextInvoiceNo/);
  assert.match(rules, /request\.resource\.data\.nextShiftNo >= resource\.data\.nextShiftNo/);
});

test('ثابت ميت: TIMEOUT_MS حُذف من المستودع', () => {
  assert.doesNotMatch(repoSrc, /TIMEOUT_MS/);
});

test('القواعد: طلب بيع جديد بخصم نقاط مرفوض', () => {
  assert.match(rules, /data\.get\('loyaltyDiscount', 0\) == 0/,
    'validRequest يمنع خصم النقاط في الطلبات الجديدة — الطلبات التاريخية موجودة أصلًا');
});

test('القواعد: فرع المدير في العدّاد لا يرجع للخلف', () => {
  assert.match(rules, /request\.resource\.data\.nextInvoiceNo >= resource\.data\.nextInvoiceNo/);
  assert.match(rules, /request\.resource\.data\.nextShiftNo >= resource\.data\.nextShiftNo/);
  assert.doesNotMatch(rules, /\|\| isAdmin\(storeId\);\n        allow delete: if isAdmin\(storeId\);\n      \}\n\n      match \/shifts/,
    'لا فرع مدير عارٍ بلا حارس في تحديث العدّاد');
});

test('القواعد: إغلاق الوردية بأرقام ملزمة ومتوقع مربوط', () => {
  assert.match(rules, /request\.resource\.data\.cashDifference is number/);
  // ح-4: متوقع سالب شرعي (مصروفات فوق الدرج) — السقف العلوي وحده يربطه.
  assert.doesNotMatch(rules, /request\.resource\.data\.expectedCash >= 0/);
  assert.match(rules, /request\.resource\.data\.expectedCash\n\s+<= oldNum\(resource\.data, 'openingCash'\) \+ oldNum\(resource\.data, 'cashSales'\)/,
    'المتوقع لا يتجاوز الافتتاحي + مبيعات النقدي');
  assert.doesNotMatch(rules, /!\(request\.resource\.data\.cashDifference is number\)/,
    'ثغرة النوع غير الرقمي في الإغلاق مغلقة');
});
