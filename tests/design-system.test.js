const assert = require('node:assert/strict');
const fs = require('node:fs');

// دفعة تطبيق المهارات (2026-12-17): تثبيت معايير نظام التصميم
// وإمكانية الوصول حتى لا تتراجع في تعديل لاحق دون انتباه.
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('style.css', 'utf8');
const app = fs.readFileSync('src/app.js', 'utf8');
const cashier = fs.readFileSync('src/cashier.js', 'utf8');
const thermal = fs.readFileSync('src/thermal-print.js', 'utf8');
const sw = fs.readFileSync('sw.js', 'utf8');

// تباين التحذير: #92560f يحقق 4.5:1 على الأبيض وعلى خلفيته الناعمة؛
// القيمة القديمة #b0711c كانت 4.02/3.44 ولا تعود.
assert.match(css, /--warn:#92560f/);
assert.doesNotMatch(css, /#b0711c/);

// أنصاف الأقطار من سلم التوكنات فقط، لا قيم حرفية متناثرة.
for (const token of ['--radius-sm:10px', '--radius-md:12px', '--radius:16px', '--radius-pill:99px']) {
  assert.ok(css.includes(token), token);
}
assert.doesNotMatch(css, /border-radius:(11|13|14|15)px/);

// أصغر خط 12px في الواجهة والفاتورة المطبوعة.
assert.doesNotMatch(css, /font-size:11px/);
assert.doesNotMatch(cashier, /font-size:11px/);

// تركيز لوحة المفاتيح مرئي دائمًا ولا يُلغى.
assert.match(css, /button:focus-visible[^{]*\{outline:2px solid var\(--accent\)/);
assert.doesNotMatch(css, /:focus-visible\{[^}]*outline:none/);

// أزرار الأيقونة لها اسم مقروء لقارئ الشاشة.
assert.match(html, /id="settingsBtn"[^>]*aria-label="الإعدادات"/);
assert.match(html, /id="platformLangBtn"[^>]*aria-label="تغيير اللغة"/);

// الحالات الفارغة تدعو لخطوة تالية وبلا إيموجي.
assert.match(app, /لا توجد منتجات بعد\. أضف أول منتج/);
assert.doesNotMatch(app, /لا يوجد نواقص/);

// الفاتورة المطبوعة حراريًا: أرقام جدولية واتجاه عربي (التنسيق في thermal-print).
assert.match(thermal, /font-variant-numeric:tabular-nums/);
assert.match(thermal, /<html lang="ar" dir="rtl">/);
assert.doesNotMatch(thermal, /font-size:11px/);

// وثيقة نظام التصميم موجودة وكاش الخدمة محدث.
assert.ok(fs.existsSync('docs/DESIGN.md'));
assert.match(sw, /matgar-elashry-shell-v108/);
