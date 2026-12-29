// إصلاحا النسخة الاحتياطية وحفظ الإعدادات:
// 1) النسخة المقروءة Excel فعلًا (أوراق + قيم + أرقام) بلا data URL
//    للشعار، والاستعادة JSON من زر صريح.
// 2) حفظ إعدادات قابل للإثبات: إصدار الكاش + آخر حفظ مثبَت بقيمه،
//    وزر تحديث نسخة المنصة عبر registration.update()، وكاش SW v47.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const app = read('src/app.js');
const sw = read('sw.js');

const context = { window: {}, console, TextEncoder };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const utils = context.window.MatgarUtils;

// --- حمولة نسخة واقعية (نفس شكل buildBackupPayload) ---
const backup = {
  schemaVersion: 2,
  exportedAt: Date.UTC(2026, 11, 17, 10, 30),
  exportedBy: { id: 'u1', username: 'manager1' },
  products: [
    { id: 'p1', name: 'كابتشينو', category: 'مشروبات', sellPrice: 150, qty: 10, unit: 'كوب', active: true },
    { id: 'p2', name: 'شاي', category: 'مشروبات', sellPrice: 50, qty: 20, unit: 'كوب', active: true },
    { id: 'p3', name: 'عصير', category: 'مشروبات', sellPrice: 80, qty: 5, unit: 'كوب', active: false }
  ],
  sales: [
    { id: 's1', invoiceNumber: '1001', date: Date.UTC(2026, 11, 16, 12), total: 300, paymentMethod: 'نقدي', cashierName: 'أحمد', items: [{ productId: 'p1', name: 'كابتشينو', qty: 2, price: 150 }] },
    { id: 's2', invoiceNumber: '1002', date: Date.UTC(2026, 11, 16, 18), total: 200, paymentMethod: 'بطاقة', cashierName: 'أحمد', items: [{ productId: 'p2', name: 'شاي', qty: 4, price: 50 }] }
  ],
  moves: [
    { id: 'm1', date: Date.UTC(2026, 11, 16, 9), productName: 'كابتشينو', type: 'شراء', qty: 5, note: 'توريد' }
  ],
  categories: ['مشروبات', 'مأكولات'],
  settings: {
    storeName: 'مطعم وكافيه العشري', contactPhone: '01000000000',
    contactWhatsapp: '201000000000', contactAddress: 'شارع التحرير',
    taxRate: 14, currency: 'ج.م', logoDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg=='
  },
  users: [{ id: 'u1', name: 'المدير', username: 'manager1', role: 'admin', active: true }],
  suppliers: [],
  parked: [],
  expenses: [{ id: 'e1', date: Date.UTC(2026, 11, 16, 13), amount: 80, category: 'خامات', note: 'بن' }],
  shifts: [{ id: 'sh1', openedAt: Date.UTC(2026, 11, 16, 9), closedAt: Date.UTC(2026, 11, 16, 22), openedByName: 'أحمد', openingCash: 500, closingCash: 980, status: 'closed' }],
  customers: [{ id: 'c1', name: 'محمد', phone: '01011111111', ordersCount: 3, totalSpent: 450 }]
};

// --- 1) أوراق النسخة الاحتياطية ---
const sheets = utils.backupXlsxSheets(backup, { storeName: 'مطعم وكافيه العشري', generatedLabel: 'اختبار' });
assert.equal(
  sheets.map((s) => s.name).join(','),
  // دفعة 3 (25): ورقة «الدفتر» في Excel للمراجعة.
  'الملخص,الإعدادات,المنتجات,المبيعات,حركات المخزون,الورديات,المصروفات,الدفتر,العملاء');
assert.ok(sheets.every((s) => s.freezeRows === 2), 'كل الأوراق تجمّد عناوينها');

// بلا عملاء: ورقة العملاء لا تظهر (ولا قائمة فارغة تمسح عند الاستعادة).
const noCustomers = utils.backupXlsxSheets({ ...backup, customers: undefined });
assert.equal(noCustomers.some((s) => s.name === 'العملاء'), false);
assert.equal(noCustomers.length, 8); // 9 أوراق ناقص العملاء (الدفتر دفعة 3/25)

// --- 2) توليد XLSX فعلي وفك ضغطه (zip مخزّن بلا ضغط) والتحقق ---
const bytes = utils.buildStyledXlsx(sheets);
assert.ok(bytes.length > 3000, 'xlsx size');
assert.equal(bytes[0], 0x50); assert.equal(bytes[1], 0x4b); // PK zip
const zipText = Buffer.from(bytes).toString('utf8');
assert.match(zipText, /rightToLeft="1"/); // أوراق RTL
assert.match(zipText, /<pane ySplit="2"/); // تجميد العناوين
assert.match(zipText, /0C6F5A/); // عناوين ملونة بهوية المنصة
assert.match(zipText, /<v>500<\/v>/); // إجمالي الإيرادات 300+200 رقم لا نص
assert.match(zipText, /<v>150<\/v>/); // سعر بيع رقم
assert.match(zipText, /<v>450<\/v>/); // إجمالي إنفاق العميل رقم
assert.doesNotMatch(zipText, /نقاط الولاء|loyaltyPoints/); // لا عمود نقاط بعد الإلغاء
assert.match(zipText, /كابتشينو/);
assert.match(zipText, /1001/); // رقم فاتورة
assert.match(zipText, /01000000000/); // تليفون الإعدادات
assert.match(zipText, /شعار مرفوع/);
assert.match(zipText, /نعم/); // شعار مرفوع: نعم — بلا data URL
assert.doesNotMatch(zipText, /data:image/); // لا data URL شعار في الملف
assert.doesNotMatch(zipText, /password|كلمة المرور/i); // لا كلمة مرور

// مجموعات فارغة: الورقة تبقى بعنوانها وصف «لا توجد بيانات» بدل ملف ناقص.
const emptySheets = utils.backupXlsxSheets({ schemaVersion: 2, exportedAt: Date.now(), products: [], sales: [], moves: [], shifts: [], expenses: [], settings: {} });
assert.equal(emptySheets.length, 8); // 7 + ورقة الدفتر (دفعة 3/25)
assert.match(Buffer.from(utils.buildStyledXlsx(emptySheets)).toString('utf8'), /لا توجد مبيعات/);

// --- 3) الربط في التطبيق: Excel هو التنزيل الافتراضي، وJSON زر صريح ---
const downloadFn = app.slice(app.indexOf('function downloadBackupFile('), app.indexOf('function downloadBackupJsonFile('));
assert.match(downloadFn, /backupXlsxSheets/);
assert.match(downloadFn, /downloadXlsxFile/);
assert.match(downloadFn, /\.xlsx/);
assert.doesNotMatch(downloadFn, /application\/json/);
assert.match(app, /function downloadBackupJsonFile\(backup, fileName\)\{/);
assert.match(app, /a\.download = fileName \|\| \('نسخة-استعادة-' \+ \(backup\.partial \? 'جزئية-' : ''\) \+ new Date\(\)\.toISOString\(\)\.slice\(0,10\) \+ '\.json'\);/); // الافتراضي موسوم بالجزئية (ح-7)؛ fileName لنسخة الأمان قبل الاستعادة
assert.match(app, /نسخة-استعادة-/);
assert.match(app, /function exportBackupJson\(\)/);
assert.match(app, /id="exportBackupJsonBtn"/);
assert.match(app, /تنزيل نسخة الاستعادة \(JSON\)/);
assert.match(app, /exportBackupJsonBtn.*exportBackupJson/s);
assert.match(app, /الاستيراد لا يقبل ملف Excel/);

// --- 4) حفظ إعدادات قابل للإثبات: محاكاة التسجيل ثم إعادة القراءة ---
const saveCode = app.slice(
  app.indexOf('const LAST_SETTINGS_SAVE_KEY'),
  app.indexOf('/* تحديث نسخة المنصة الآن'));
const store = {};
const saveCtx = {
  console,
  localStorage: {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); }
  },
  state: { settings: { contactPhone: '', contactWhatsapp: '', contactAddress: '' } }
};
vm.createContext(saveCtx);
vm.runInContext(saveCode, saveCtx);
assert.equal(vm.runInContext('lastSettingsSaveText()', saveCtx), 'لم يُسجَّل حفظ للإعدادات بعد على هذا الجهاز.');
saveCtx.state.settings = { contactPhone: '01000000000', contactWhatsapp: '201000000000', contactAddress: 'شارع التحرير' };
vm.runInContext('recordLastSettingsSave()', saveCtx);
const savedText = vm.runInContext('lastSettingsSaveText()', saveCtx);
assert.match(savedText, /آخر حفظ للإعدادات:/);
assert.match(savedText, /01000000000/);
assert.match(savedText, /201000000000/);
assert.match(savedText, /شارع التحرير/);
// حفظ ثانٍ يحدّث السجل (لا يتراكم ولا يبقى قديمًا).
saveCtx.state.settings.contactPhone = '01111111111';
vm.runInContext('recordLastSettingsSave()', saveCtx);
assert.match(vm.runInContext('lastSettingsSaveText()', saveCtx), /01111111111/);

// التسجيل يتم بعد نجاح الحفظ المتحقَّق فقط: في معالج الحفظ يأتي
// recordLastSettingsSave() بعد فرع الفشل الذي يستعيد القيم ويرجع.
const handler = app.slice(app.indexOf("document.getElementById('saveSettingsBtn')"), app.indexOf("document.getElementById('addUserBtn')"));
assert.ok(handler.indexOf('تعذّر حفظ الإعدادات') < handler.indexOf('recordLastSettingsSave()'), 'record after failure branch');
assert.match(handler, /state\.settings = before;/);
// مسار الحفظ نفسه لم يتغيّر: writeState ما زال يتحقق بقراءة بعد الكتابة.
const repo = read('src/collections-repository.js');
assert.match(repo, /async function writeState/);
assert.match(repo, /collection\('settings'\)\.doc\('main'\)/);
assert.match(repo, /تحقق قراءة بعد الكتابة/);
assert.match(repo, /const snap = await withTimeout\(ref\.get\(\)/);

// --- 5) بطاقة الإصدار + زر تحديث النسخة + SW v47 ---
assert.match(app, /id="settingsVersionPill"/);
assert.match(app, /id="settingsLastSaveText"/);
assert.match(app, /id="refreshAppVersionBtn"/);
assert.match(app, /تحديث نسخة المنصة الآن/);
assert.match(app, /serviceWorkerHealth\(\)\.then/);
assert.match(app, /نسخة الكاش/);
assert.match(app, /function refreshAppVersion\(\)/);
assert.match(app, /registration\.update\(\)/);
// دفعة 5 (L3): الرسالة الكاذبة «نسختك أحدث نسخة» أُزيلت —
// الفحص الذي لا يحسم يقولها صراحة، والمنتظر يُفعَّل بـ SKIP_WAITING.
assert.match(app, /لم يظهر تحديث جديد خلال الفحص/);
assert.match(app, /SKIP_WAITING/);
assert.match(sw, /matgar-elashry-shell-v104/);
assert.doesNotMatch(sw, /matgar-elashry-shell-v43/);
assert.match(app, /refreshAppVersionBtn.*refreshAppVersion/s);
