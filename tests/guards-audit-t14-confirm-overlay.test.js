/* ت-14: تأكيدان متداخلان كانا يرتبطان بزر الطبقة الأولى. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const app = fs.readFileSync(path.resolve(__dirname, '..', 'src/app.js'), 'utf8');

function loadConfirm() {
  const start = app.indexOf('function confirmOverlay(');
  const end = app.indexOf('\nfunction confirmInApp', start);
  const src = app.slice(start, end);
  const keyHandlers = [];
  const overlays = [];
  let uidN = 0;
  function makeEl() {
    const el = {
      className: '', innerHTML: '', removed: false, focused: false,
      listeners: {},
      buttons: {
        '[data-confirm-ok]': null, '[data-confirm-cancel]': null, '[data-confirm-input]': null
      },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      remove() { this.removed = true; },
      querySelector(sel) { return this.buttons[sel] || null; },
      focus() { this.focused = true; }
    };
    for (const sel of Object.keys(el.buttons)) {
      el.buttons[sel] = {
        value: sel.includes('input') ? 'قيمة-الطبقة' : '',
        listeners: {},
        addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
        click() { (this.listeners.click || []).forEach(fn => fn()); },
        focus() { this.focused = true; }
      };
    }
    return el;
  }
  const document = {
    createElement: () => makeEl(),
    body: { appendChild: el => overlays.push(el) },
    addEventListener: (type, fn) => { if (type === 'keydown') keyHandlers.push(fn); },
    removeEventListener: (type, fn) => {
      const i = keyHandlers.indexOf(fn); if (i >= 0) keyHandlers.splice(i, 1);
    },
    // بحث عام يرجع دائمًا عناصر الطبقة الأولى — كما في المتصفح مع IDs مكررة
    getElementById: () => overlays[0]?.buttons['[data-confirm-ok]'] || null
  };
  const ctx = { document, esc: s => String(s ?? ''), uid: () => 'u' + (++uidN), console };
  vm.createContext(ctx);
  vm.runInContext('let confirmOverlayStack = [];\n' + src + '\nthis.confirmOverlay = confirmOverlay;', ctx);
  return { confirmOverlay: ctx.confirmOverlay, overlays, keyHandlers };
}

test('ت-14: زر الطبقة الثانية يحسم وعدها هي لا الأولى', async () => {
  const { confirmOverlay, overlays } = loadConfirm();
  let first = 'pending', second = 'pending';
  confirmOverlay('أول', '؟', 'تأكيد', false).then(v => { first = v; });
  confirmOverlay('ثانٍ', '؟', 'تأكيد', false).then(v => { second = v; });
  assert.equal(overlays.length, 2);
  // معرفات فريدة لكل طبقة
  const ids = overlays.map(o => [...o.innerHTML.matchAll(/id="([^"]+)"/g)].map(m => m[1]));
  assert.notDeepEqual(ids[0], ids[1]);
  overlays[1].buttons['[data-confirm-ok]'].click();
  await new Promise(r => setImmediate(r));
  assert.equal(second, true);
  assert.equal(first, 'pending');
  overlays[0].buttons['[data-confirm-cancel]'].click();
  await new Promise(r => setImmediate(r));
  assert.equal(first, false);
});

test('ت-14: Escape يحسم الطبقة العليا فقط، وEnter يقرأ حقل طبقته', async () => {
  const { confirmOverlay, overlays, keyHandlers } = loadConfirm();
  let first = 'pending', second = 'pending';
  confirmOverlay('أول', '؟', 'تأكيد', true, 'حقل').then(v => { first = v; });
  confirmOverlay('ثانٍ', '؟', 'تأكيد', true, 'حقل').then(v => { second = v; });
  overlays[1].buttons['[data-confirm-input]'].value = 'نص-الثانية';
  const enter = { key: 'Enter', target: overlays[1].buttons['[data-confirm-input]'], stopPropagation() {} };
  [...keyHandlers].forEach(fn => fn(enter));
  await new Promise(r => setImmediate(r));
  assert.equal(second, 'نص-الثانية');
  assert.equal(first, 'pending');
  const escKey = { key: 'Escape', target: {}, stopPropagation() {} };
  [...keyHandlers].forEach(fn => fn(escKey));
  await new Promise(r => setImmediate(r));
  assert.equal(first, null);
});
