/* ت-17د: الترجمة لا تترجم بيانات المستخدم المطابقة لنص ثابت. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const app = read('src/app.js');

test('ت-17د: فقط العناصر الموسومة data-i18n تُترجم', () => {
  const start = app.indexOf('const PLATFORM_TRANSLATIONS');
  const src = app.slice(start, app.indexOf("document.getElementById('splashLangBtn')", start));
  const markedNode = { nodeValue: 'توصيل', parentElement: { closest: sel => sel === '[data-i18n]' ? {} : null } };
  const userNode = { nodeValue: 'توصيل', parentElement: { closest: () => null } };
  const markedPh = { attrs: { placeholder: 'ابحث بالاسم أو الباركود' },
    getAttribute(k) { return this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = v; } };
  const userPh = { attrs: { placeholder: 'ابحث بالاسم أو الباركود' },
    getAttribute(k) { return this.attrs[k]; }, setAttribute(k, v) { this.attrs[k] = v; } };
  const nodes = [markedNode, userNode];
  const scope = { querySelectorAll: sel => sel.includes('data-i18n') ? [markedPh] : [markedPh, userPh] };
  const ctx = {
    getWelcomeLanguage: () => 'en',
    NodeFilter: { SHOW_TEXT: 4 },
    document: {
      documentElement: {}, body: scope,
      getElementById: () => null,
      createTreeWalker: () => { let i = 0; return { currentNode: null,
        nextNode() { this.currentNode = nodes[i++] || null; return this.currentNode; } }; }
    },
    console
  };
  vm.createContext(ctx);
  vm.runInContext(src + '\nthis.fn = applyPlatformLanguage;', ctx);
  ctx.fn(scope);
  assert.equal(markedNode.nodeValue, 'Delivery');
  assert.equal(userNode.nodeValue, 'توصيل'); // اسم صنف مطابق لا يُترجم
  assert.equal(markedPh.attrs.placeholder, 'Search by name or barcode');
  assert.equal(userPh.attrs.placeholder, 'ابحث بالاسم أو الباركود');
});

test('ت-17د: النصوص الثابتة في index والقوالب موسومة', () => {
  const index = read('index.html');
  assert.ok((index.match(/data-i18n/g) || []).length >= 40, 'index marks');
  assert.ok((app.match(/data-i18n/g) || []).length >= 10, 'app marks');
  assert.ok((read('src/cashier.js').match(/data-i18n/g) || []).length >= 5, 'cashier marks');
});
