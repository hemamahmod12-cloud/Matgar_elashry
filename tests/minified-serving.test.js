// تخفيف الكود (2026-12-23): الزائر يستلم النسخ المضغوطة فقط، والمصدر
// المقروء يبقى في المستودع. كل مضغوط يحمل بصمة sha256 لمصدره حتى لا
// يُنشر كود قديم بصمت؛ البوابة تفرض التطابق، وهذا الاختبار يثبّت الشكل.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const index = read('index.html');
const sw = read('sw.js');

const sources = fs.readdirSync(path.join(root, 'src'))
  .filter((f) => f.endsWith('.js') && !f.endsWith('.min.js'))
  .map((f) => `src/${f}`);
sources.push('style.css');

let before = 0, after = 0;
for (const src of sources) {
  const min = src.replace(/\.(js|css)$/, '.min.$1');
  assert.ok(fs.existsSync(path.join(root, min)), `${min} موجود`);
  const hash = crypto.createHash('sha256').update(read(src)).digest('hex');
  assert.ok(read(min).startsWith(`/*matgar-min src=${src} sha256=${hash}*/`),
    `${min} مطابق لمصدره (أعد البناء: npm run build:min)`);
  before += fs.statSync(path.join(root, src)).size;
  after += fs.statSync(path.join(root, min)).size;
}
assert.ok(after < before * 0.6, `المضغوط ${after} أصغر من 60% من المصدر ${before}`);

// الصفحة والكاش يشيران للمضغوط فقط، لا للمصدر
assert.doesNotMatch(index, /src="src\/[a-z-]+\.js"/, 'index لا يحمّل مصدرًا غير مضغوط');
assert.doesNotMatch(index, /href="\.\/style\.css"/, 'index لا يحمّل CSS غير مضغوط');
assert.match(index, /src="src\/app\.min\.js"/);
assert.match(sw, /'\.\/src\/app\.min\.js'/);
assert.match(sw, /'\.\/style\.min\.css'/);
assert.doesNotMatch(sw, /'\.\/src\/[a-z-]+\.js'/, 'SW لا يخزّن مصدرًا غير مضغوط');

// الاستيراد والتحميل الكسول داخل المضغوط يشيران للمضغوط
assert.match(read('src/app.min.js'), /from"\.\/cashier\.min\.js"|from'\.\/cashier\.min\.js'/);
assert.match(read('src/cashier.min.js'), /from"\.\/app\.min\.js"|from'\.\/app\.min\.js'/);
assert.match(read('src/app.min.js'), /src\/ai-assistant\.min\.js/);
assert.match(read('src/cashier.min.js'), /src\/thermal-print\.min\.js/);

console.log('minified-serving: OK');
