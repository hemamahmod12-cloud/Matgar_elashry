'use strict';
// Regression coverage for the four search fields that previously relied on placeholders.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const html = read('index.html');
const app = read('src/app.js');
const css = read('style.css');

const SEARCH_IDS = ['posSearch', 'prodSearch', 'customersSearch', 'newTableName'];

function dictionary() {
  const dict = {};
  for (const m of app.matchAll(/'([^'\n]+)'\s*:\s*'([^'\n]+)'/g)) dict[m[1]] = m[2];
  return dict;
}

test('كل حقل بحث له تسمية مرتبطة وفريدة وقابلة للترجمة', () => {
  for (const id of SEARCH_IDS) {
    assert.match(html, new RegExp(`<input id="${id}"`), id);
    const label = html.match(new RegExp(`<label for="${id}"[^>]*>([^<]+)</label>`));
    assert.ok(label, `${id}: لا يوجد <label for>`);
    assert.ok(label[1].trim().length > 0, `${id}: التسمية فارغة`);
    assert.match(label[0], /class="sr-only"/, `${id}: التسمية يجب أن تكون مخفية بصريًا`);
    assert.match(label[0], /data-i18n/, `${id}: التسمية يجب أن تُترجم`);
    assert.equal((html.match(new RegExp(`<label for="${id}"`, 'g')) || []).length, 1, `${id}: تسمية مكررة`);
  }
});

test('تسميات الحقول موجودة في قاموس الإنجليزية', () => {
  const dict = dictionary();
  for (const id of SEARCH_IDS) {
    const text = html.match(new RegExp(`<label for="${id}"[^>]*>([^<]+)</label>`))[1].trim();
    assert.ok(dict[text], `${id}: «${text}» بلا ترجمة`);
    assert.match(dict[text], /[A-Za-z]/);
  }
});

test('نمط sr-only يخفي التسمية بصريًا ويبقيها في شجرة الوصول', () => {
  assert.match(css, /\.sr-only\{[^}]*clip:rect\(0,0,0,0\)/);
});

test('سياسة Referrer معلنة عبر meta بما يدعمه GitHub Pages', () => {
  assert.match(html, /<meta name="referrer" content="strict-origin-when-cross-origin">/);
});
