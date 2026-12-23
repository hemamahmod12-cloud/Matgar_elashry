#!/usr/bin/env node
// بناء النسخ المضغوطة المُقدَّمة للزائر: src/*.js -> src/*.min.js وstyle.css -> style.min.css
// المصدر المقروء يبقى في المستودع؛ index.html وsw.js يشيران للمضغوط.
// كل ملف مضغوط يحمل بصمة sha256 لمصدره، وبوابة ما قبل الرفع تتحقق من
// حداثتها دون الحاجة لتثبيت أدوات الضغط في CI.
// تشغيل: npm install ثم npm run build:min
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const MODULE_FILES = new Set(['app.js', 'cashier.js']);
// مسارات تُعاد كتابتها داخل النسخة المضغوطة حتى تشير للمضغوط لا المصدر:
// استيراد الوحدات والتحميل الكسول عبر loadScriptOnce.
const REWRITES = [
  ["from './app.js'", "from './app.min.js'"],
  ["from './cashier.js'", "from './cashier.min.js'"],
  ["'src/thermal-print.js'", "'src/thermal-print.min.js'"],
  ["'src/demo-store.js'", "'src/demo-store.min.js'"],
  ["'src/ai-assistant.js'", "'src/ai-assistant.min.js'"],
];

function stamp(rel, source) {
  const hash = crypto.createHash('sha256').update(source).digest('hex');
  return `/*matgar-min src=${rel} sha256=${hash}*/\n`;
}

async function main() {
  let terser, CleanCSS;
  try {
    terser = require('terser');
    CleanCSS = require('clean-css');
  } catch (e) {
    console.error('أدوات الضغط غير مثبّتة — شغّل: npm install');
    process.exit(1);
  }
  let before = 0, after = 0;
  const srcDir = path.join(ROOT, 'src');
  for (const file of fs.readdirSync(srcDir).sort()) {
    if (!file.endsWith('.js') || file.endsWith('.min.js')) continue;
    const source = fs.readFileSync(path.join(srcDir, file), 'utf8');
    let input = source;
    for (const [from, to] of REWRITES) input = input.split(from).join(to);
    const result = await terser.minify(input, {
      module: MODULE_FILES.has(file),
      compress: { passes: 2 },
      mangle: true,
      format: { comments: false },
    });
    if (result.error) throw result.error;
    const out = stamp(`src/${file}`, source) + result.code + '\n';
    fs.writeFileSync(path.join(srcDir, file.replace(/\.js$/, '.min.js')), out);
    before += Buffer.byteLength(source); after += Buffer.byteLength(out);
    console.log(`src/${file}: ${Buffer.byteLength(source)} -> ${Buffer.byteLength(out)}`);
  }
  const css = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
  const minCss = new CleanCSS({ level: 1 }).minify(css);
  if (minCss.errors.length) throw new Error(minCss.errors.join('; '));
  const cssOut = stamp('style.css', css) + minCss.styles + '\n';
  fs.writeFileSync(path.join(ROOT, 'style.min.css'), cssOut);
  before += Buffer.byteLength(css); after += Buffer.byteLength(cssOut);
  console.log(`style.css: ${Buffer.byteLength(css)} -> ${Buffer.byteLength(cssOut)}`);
  console.log(`الإجمالي: ${before} -> ${after} (${(100 - after / before * 100).toFixed(1)}% أصغر)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
