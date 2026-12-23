/* إعدادات افتراضية من مصدر واحد (2026-12-23، مراجعة الصفحات):
   المشكلة المجمّدة: الكائن الافتراضي للإعدادات كان مكررًا حرفيًا
   في 5 مواضع في src/app.js (حالة أولية + قراءة سحابة + قراءة
   محلية ببديل + اشتراك لحظي)، فتعديل موضع دون الباقي يخلق سلوكًا
   مختلفًا. الإصلاح: const واحد مجمّد DEFAULT_SETTINGS، والمواضع
   الأربعة تنسخ منه. مستثنى عمدًا: bootstrap في
   collections-repository (يكتب 3 حقول فقط في مستند سحابي جديد،
   والقراءة المحلية تدمج فوق الافتراضي) وإعدادات المتجر التجريبي
   في demo-store (بيانات عرض مختلفة قصدًا). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');

// استخراج تعريف الثابت من الكود نفسه — لا نسخة مكررة في الاختبار.
function loadDefaults() {
  const m = appSrc.match(/const DEFAULT_SETTINGS = Object\.freeze\((\{[\s\S]*?\})\);/);
  assert.ok(m, 'DEFAULT_SETTINGS غير موجود في src/app.js');
  const context = {};
  vm.createContext(context);
  vm.runInContext(`'use strict'; const DEFAULT_SETTINGS = Object.freeze(${m[1]}); globalThis.__defaults = DEFAULT_SETTINGS;`, context);
  return context.__defaults;
}

test('الإعدادات الافتراضية: الكائن الحرفي يظهر مرة واحدة فقط (التعريف)', () => {
  const occurrences = (appSrc.match(/invoiceCounter:1000/g) || []).length;
  assert.equal(occurrences, 1, `الكائن الافتراضي مكرر: ${occurrences} مرة بدل 1`);
  assert.match(appSrc, /const DEFAULT_SETTINGS = Object\.freeze\(/);
});

test('الإعدادات الافتراضية: المواضع الأربعة كلها تنسخ من الثابت', () => {
  // حالة أولية.
  assert.match(appSrc, /settings: \{ \.\.\.DEFAULT_SETTINGS \}/);
  // قراءة سحابة + قراءة محلية + اشتراك لحظي (هدف Object.assign فارغ).
  const merges = appSrc.match(/Object\.assign\(\{\}, DEFAULT_SETTINGS, stripLoyaltySettings\(/g) || [];
  assert.equal(merges.length, 3, `مواضع الدمج فوق الافتراضي: ${merges.length} بدل 3`);
  // بديل القراءة المحلية عند غياب المستند.
  assert.match(appSrc, /: \{ \.\.\.DEFAULT_SETTINGS \}/);
  // لا هدف قابل للتعديل يشير للثابت نفسه (المجمّد لا يُكتب عليه).
  assert.doesNotMatch(appSrc, /Object\.assign\(DEFAULT_SETTINGS,/);
});

test('الإعدادات الافتراضية: القيم الكاملة كما كانت في المواضع الأربعة', () => {
  const d = loadDefaults();
  assert.deepEqual({ ...d }, {
    storeName: 'مطعم وكافيه العشري', taxRate: 0, currency: 'ج.م',
    invoiceCounter: 1000, startupNotice: '', contactPhone: '',
    contactWhatsapp: '', ownerWhatsapp: '', contactAddress: '',
    welcomeLanguage: 'ar', deliveryFee: 0, kitchenLateMinutes: 15,
    kitchenSimpleMode: false,
    defaultMinQty: 5, printPaperWidth: 80, printAutoReceipt: false,
    printAutoKitchen: false
  });
  assert.ok(Object.isFrozen(d), 'الثابت غير مجمّد — موضع قد يعدّل نسخة الآخر');
});

test('الإعدادات الافتراضية: نسخة موضع لا تؤثر في الثابت ولا في موضع آخر', () => {
  const d = loadDefaults();
  const copyA = { ...d };
  const copyB = { ...d };
  copyA.kitchenLateMinutes = 99;
  copyA.storeName = 'معدّل';
  assert.equal(d.kitchenLateMinutes, 15);
  assert.equal(d.storeName, 'مطعم وكافيه العشري');
  assert.equal(copyB.kitchenLateMinutes, 15);
  assert.equal(copyB.storeName, 'مطعم وكافيه العشري');
});

test('الإعدادات الافتراضية: مستند قديم ناقص الحقول يُكمل من الافتراضي', () => {
  // بيانات قديمة: بلا kitchenLateMinutes ولا printAutoReceipt ولا
  // defaultMinQty — كما وردت في فحص 2026-12-18 (حقول غائبة).
  const d = loadDefaults();
  const legacy = { storeName: 'مطعم وكافيه العشري', taxRate: 0, currency: 'ج.م', deliveryFee: 5 };
  const merged = Object.assign({}, d, legacy);
  assert.equal(merged.kitchenLateMinutes, 15);
  assert.equal(merged.kitchenSimpleMode, false, 'قديم بلا وضع مطبخ مبسط = مهني');
  assert.equal(merged.printAutoReceipt, false);
  assert.equal(merged.defaultMinQty, 5);
  assert.equal(merged.deliveryFee, 5, 'قيمة مخزنة تفوز على الافتراضي');
  assert.equal(merged.invoiceCounter, 1000);
});
