/* خطوة 4 (بند 18): نشر Pages بقائمة سماح صريحة بدل رفع المستودع
   كله (path: .) الذي كان ينشر tests/docs/scripts/firestore.rules
   والمصدر غير المصغّر علنًا. الاختبار ينفّذ أوامر بناء مجلد النشر
   كما هي مكتوبة في الـ workflow (لا نسخة منها هنا) ويتحقق من
   الشجرة الناتجة، وأن كل أصل مرجعي حيًا داخلها. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const workflow = read('.github/workflows/deploy-pages.yml');

// أوامر البناء = أسطر mkdir/cp داخل خطوة «Build publish folder».
function buildCommands() {
  const lines = workflow.split('\n').map((l) => l.trim());
  return lines.filter((l) => /^(mkdir|cp) /.test(l));
}

function buildSite() {
  const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'matgar-pages-'));
  const script = buildCommands()
    .map((l) => l.replaceAll('_site', dest))
    .join('\n');
  execFileSync('bash', ['-e', '-c', script], { cwd: root });
  const files = [];
  (function walk(dir) {
    for (const name of fs.readdirSync(dir)) {
      const p = path.join(dir, name);
      if (fs.statSync(p).isDirectory()) walk(p);
      else files.push(path.relative(dest, p));
    }
  })(dest);
  return files.sort();
}

test('الرفع من مجلد النشر _site لا من جذر المستودع', () => {
  assert.match(workflow, /path:\s*_site\s*$/m);
  assert.doesNotMatch(workflow, /path:\s*\.\s*$/m);
  assert.ok(buildCommands().length > 0, 'لا أوامر بناء لقائمة السماح');
});

test('الشجرة المنشورة: أصول التشغيل فقط، بلا tests/docs/scripts/قواعد/مصدر', () => {
  const files = buildSite();
  for (const f of files) {
    assert.doesNotMatch(f, /^(tests|docs|scripts)\//, f);
    assert.doesNotMatch(f, /^(firestore\.rules|CHANGELOG\.md|LESSONS\.md|package\.json|style\.css)$/, f);
    if (f.startsWith('src/')) assert.match(f, /\.min\.js$/, 'مصدر غير مصغّر منشور: ' + f);
  }
  // الأساسيات حاضرة بمساراتها الحالية نفسها (PWA/الكاش لا ينكسران).
  for (const f of ['index.html', 'sw.js', 'manifest.json', 'style.min.css',
    'favicon.ico', 'apple-touch-icon.png', 'icon-192.png', 'icon-512.png',
    'icon-maskable-192.png', 'icon-maskable-512.png',
    'src/app.min.js', 'src/cashier.min.js', 'src/ai-assistant.min.js',
    'src/thermal-print.min.js', 'src/xlsx.full.min.js']) {
    assert.ok(files.includes(f), 'ناقص من النشر: ' + f);
  }
});

test('كل أصل مرجعي في index/sw/manifest/style والتحميل الكسول داخل القائمة', () => {
  const published = new Set(buildSite());
  const refs = new Set();
  const collect = (text, base) => {
    for (const m of text.matchAll(/['"(]\.?\/?([a-zA-Z0-9_./-]+\.(?:json|js|css|png|ico|woff2|html))(?![a-z])/g)) {
      let ref = m[1];
      // استيراد وحدة نسبي (./cashier.min.js) وحده src-نسبي؛ باقي
      // السلاسل (أيقونات/تحميل كسول) نسبية لجذر الصفحة.
      if (base === 'src' && !ref.includes('/') && ref.endsWith('.min.js')) ref = 'src/' + ref;
      refs.add(ref);
    }
  };
  collect(read('index.html'), '');
  collect(read('sw.js'), '');
  collect(read('manifest.json'), '');
  collect(read('style.min.css'), '');
  // التحميل الكسول وقت التشغيل من النسخ المصغّرة نفسها (xlsx/مساعد/طباعة).
  for (const f of fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.min.js'))) {
    // بلا سطر ختم البصمة الأول (يذكر اسم المصدر، لا يُحمَّل حيًا).
    collect(read('src/' + f).split('\n').slice(1).join('\n'), 'src');
  }
  for (const ref of refs) {
    if (ref === 'index.html' || published.has(ref)) continue;
    assert.fail('أصل مرجعي حيًا غير منشور: ' + ref);
  }
});
