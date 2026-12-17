// Excel منسّق + شعار قابل للتغيير + علامة مائية + وضوح الدخول.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const context = { window: {}, console, TextEncoder };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const utils = context.window.MatgarUtils;

// --- حذف الشعار يصل: المفاتيح المحذوفة تُحسب صراحة ---
assert.deepEqual(
  Array.from(utils.settingsRemovedKeys(['storeName', 'logoDataUrl', 'taxRate'], { storeName: 'x', taxRate: 0 })),
  ['logoDataUrl']);
assert.equal(utils.settingsRemovedKeys(null, { a: 1 }).length, 0);
assert.equal(utils.settingsRemovedKeys(['a'], { a: 1, b: 2 }).length, 0);
const repo = read('src/collections-repository.js');
assert.match(repo, /FieldValue\.delete\(\)/);
assert.match(repo, /settingsRemovedKeys\(lastSettingsKeys, data\)/);

// --- بناء XLSX منسّق حقيقي ---
const report = utils.storePeriodReport({
  sales: [
    { id: '1', date: Date.UTC(2026, 11, 10, 12), total: 300, subtotal: 300, paymentMethod: 'نقدي', cashierId: 'u1', cashierName: 'أحمد', shiftId: 's1', items: [{ productId: 'p1', name: 'كابتشينو', qty: 2, price: 150, cost: 60 }] },
    { id: '2', date: Date.UTC(2026, 11, 11, 12), total: 200, subtotal: 200, paymentMethod: 'بطاقة', cashierId: 'u1', cashierName: 'أحمد', shiftId: 's1', items: [{ productId: 'p2', name: 'شاي', qty: 4, price: 50, cost: 10 }] },
  ],
  expenses: [{ id: 'e1', date: Date.UTC(2026, 11, 10, 13), amount: 80, category: 'خامات', note: 'بن' }],
  shifts: [{ id: 's1', openedAt: Date.UTC(2026, 11, 10, 9), closedAt: Date.UTC(2026, 11, 10, 22), openedByName: 'أحمد', openingCash: 500, closingCash: 720, status: 'closed' }],
  products: [
    { id: 'p1', name: 'كابتشينو', category: 'مشروبات', sellPrice: 150, buyPrice: 60, qty: 10, active: true },
    { id: 'p2', name: 'شاي', category: 'مشروبات', sellPrice: 50, buyPrice: 10, qty: 20, active: true },
    { id: 'p3', name: 'عصير', category: 'مشروبات', sellPrice: 80, buyPrice: 30, qty: 5, active: false },
  ],
  startMs: Date.UTC(2026, 11, 10), endMs: Date.UTC(2026, 11, 12),
});
const sheets = utils.periodReportXlsxSheets(report, {
  storeName: 'مطعم وكافيه العشري', rangeLabel: 'اختبار', generatedLabel: 'الآن', currency: 'ج.م',
});
assert.equal(sheets.map((s) => s.name).join(','), 'الملخص,التفصيل اليومي,الورديات,تحليل المنيو,المصاريف');
const bytes = utils.buildStyledXlsx(sheets);
assert.ok(bytes.length > 3000, 'xlsx size');
assert.equal(bytes[0], 0x50); assert.equal(bytes[1], 0x4b); // PK zip
const zipText = Buffer.from(bytes).toString('utf8');
assert.match(zipText, /rightToLeft="1"/);
assert.match(zipText, /0C6F5A/); // هوية المنصة في العناوين
assert.match(zipText, /<pane ySplit="2"/); // تجميد العناوين
assert.match(zipText, /orientation="landscape"/);
assert.match(zipText, /Print_Titles/);
assert.match(zipText, /<v>500<\/v>/); // الإيراد رقم لا نص
assert.match(zipText, /#,##0\.00/); // تنسيق مالي
assert.match(zipText, /عصير/); // تحليل المنيو يشمل صفر المبيعات

// --- الشعار والعلامة المائية والدخول ---
const css = read('style.css');
const app = read('src/app.js');
const cashier = read('src/cashier.js');
const index = read('index.html');
assert.match(css, /body::before\{[^}]*pointer-events:none/);
assert.match(css, /--watermark-image,url\("icon-512\.png"\)/);
assert.match(css, /background-size:cover;opacity:\.02/); // علامة بكامل الشاشة بشفافية خفيفة جدًا بطلب صاحب المنصة
assert.match(app, /setProperty\('--watermark-image'/);
assert.match(app, /removeProperty\('--watermark-image'\)/);
assert.match(app, /logoPreviewBox/); // معاينة قبل الحفظ
assert.match(app, /حفظ الشعار/);
assert.match(app, /إزالة واستعادة الافتراضي/);
assert.match(app, /نوع الملف غير مدعوم/);
assert.match(cashier, /icon-192\.png/); // الفاتورة بالشعار الافتراضي أيضًا
assert.match(index, /id="loginMark"><img src="icon-192\.png"/);
assert.match(index, /دخول إلى المنصة/);
assert.match(index, /loginThemeName/);
assert.doesNotMatch(app + index, /🏪/);

// --- قواعد التصميم: لا خط أصغر من 12px في CSS ---
const small = [...css.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)]
  .map((m) => Number(m[1])).filter((v) => v < 12);
assert.deepEqual(small, [], `font sizes below 12px: ${small.join(',')}`);

console.log('excel-logo-design: ok');
