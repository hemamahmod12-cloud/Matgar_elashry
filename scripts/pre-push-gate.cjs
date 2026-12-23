#!/usr/bin/env node
// بوابة فحص قبل الرفع — لا بيئة تجريبية، فهذه البوابة هي خط الدفاع قبل الإنتاج.
// تشغيل: node scripts/pre-push-gate.cjs   (يخرج بكود 1 عند أي فشل، ولا يرفع شيئًا)
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');

function cacheVersion(swText) {
  const m = swText.match(/matgar-elashry-shell-(v\d+)/);
  return m ? m[1] : null;
}
// أي ذكر لنسخة كاش مختلفة عن الحالية = نسيان تحديث مكان ما (خطأ متكرر تاريخيًا)
function staleCacheRefs(files, current) {
  const stale = [];
  for (const [name, text] of Object.entries(files)) {
    for (const line of text.split('\n')) {
      if (line.includes('doesNotMatch')) continue; // تأكيد سلبي تاريخي، لا مرجع حي
      for (const m of line.matchAll(/matgar-elashry-shell-(v\d+)/g)) {
        if (m[1] !== current) stale.push(`${name}: ${m[1]} != ${current}`);
      }
    }
  }
  return stale;
}
const SECRET_PATTERNS = [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, /ghp_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/];
function secretHits(files) {
  const hits = [];
  for (const [name, text] of Object.entries(files)) {
    if (SECRET_PATTERNS.some((p) => p.test(text))) hits.push(name);
  }
  return hits;
}

function readTree(dirs) {
  const files = {};
  for (const dir of dirs) {
    const abs = path.join(ROOT, dir);
    if (!fs.existsSync(abs)) continue;
    for (const f of fs.readdirSync(abs)) {
      if (f.endsWith('.min.js')) continue; // مكتبات خارجية مضغوطة
      const p = path.join(abs, f);
      if (fs.statSync(p).isFile() && /\.(js|cjs|html|md)$/.test(f)) files[`${dir}/${f}`] = fs.readFileSync(p, 'utf8');
    }
  }
  files['index.html'] = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  files['sw.js'] = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  return files;
}

function run(label, cmd, args) {
  process.stdout.write(`\n== ${label} ==\n`);
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: process.platform === 'win32' });
  return r.status === 0;
}

function main() {
  const failures = [];
  const files = readTree(['src', 'tests', 'scripts']);
  const current = cacheVersion(files['sw.js']);
  if (!current) failures.push('cache: لم أجد نسخة الكاش في sw.js');
  const stale = current ? staleCacheRefs(files, current) : [];
  if (stale.length) failures.push('cache stale:\n  ' + stale.join('\n  '));
  else console.log(`cache: ${current} متسقة في كل الملفات`);
  const secrets = secretHits(files);
  if (secrets.length) failures.push('secrets: أنماط سرية في ' + secrets.join(', '));
  else console.log('secrets: نظيف');

  // النسخ المضغوطة المُقدَّمة للزائر يجب أن تطابق مصادرها ببصمة sha256،
  // وإلا نُشر كود قديم بصمت. إعادة البناء: npm run build:min
  const crypto = require('crypto');
  const minStale = [];
  const minTargets = fs.readdirSync(path.join(ROOT, 'src'))
    .filter((f) => f.endsWith('.js') && !f.endsWith('.min.js'))
    .map((f) => [`src/${f}`, `src/${f.replace(/\.js$/, '.min.js')}`]);
  minTargets.push(['style.css', 'style.min.css']);
  for (const [src, min] of minTargets) {
    const minPath = path.join(ROOT, min);
    if (!fs.existsSync(minPath)) { minStale.push(`${min} مفقود`); continue; }
    const hash = crypto.createHash('sha256')
      .update(fs.readFileSync(path.join(ROOT, src), 'utf8')).digest('hex');
    const head = fs.readFileSync(minPath, 'utf8').slice(0, 200);
    if (!head.includes(`matgar-min src=${src} sha256=${hash}`)) minStale.push(`${min} لا يطابق ${src}`);
  }
  if (minStale.length) failures.push('minified stale (شغّل npm run build:min):\n  ' + minStale.join('\n  '));
  else console.log(`minified: ${minTargets.length} ملفًا مضغوطًا مطابقًا لمصدره`);

  if (!run('git diff --check', 'git', ['diff', '--check'])) failures.push('git diff --check');
  const wf = spawnSync('git', ['diff', '--name-only'], { cwd: ROOT, encoding: 'utf8' });
  const wfChanged = (wf.stdout || '').split('\n').filter((f) => f.startsWith('.github/workflows/'));
  if (wfChanged.length) failures.push('workflow files معدلة محليًا (التوكن بلا صلاحية — عبر محرر الويب فقط): ' + wfChanged.join(', '));

  const testFiles = fs.readdirSync(path.join(ROOT, 'tests')).filter((f) => f.endsWith('.test.js')).map((f) => `tests/${f}`);
  if (!run(`الاختبارات الكاملة (${testFiles.length} ملفًا)`, process.execPath, ['--test', ...testFiles])) failures.push('tests');

  console.log('\n================ نتيجة البوابة ================');
  if (failures.length) {
    console.log('فشل — لا ترفع:\n- ' + failures.join('\n- '));
    process.exit(1);
  }
  console.log('نجاح — البوابة المحلية خضراء. يبقى: موافقة صاحب المنصة، محاكي GitHub بعد الرفع، والتيست الحي هو الحكم.');
}

if (require.main === module) main();
module.exports = { cacheVersion, staleCacheRefs, secretHits };
