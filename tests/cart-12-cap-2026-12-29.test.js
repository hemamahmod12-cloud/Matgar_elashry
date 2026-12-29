/* سقف 12 سطرًا للفاتورة (بند 2) — حارس واجهة قبل رفض القواعد.
   سطر جديد فوق 12 يُرفض برسالة «قسّم الفاتورة»، وزيادة كمية سطر
   موجود تمر كما كانت. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const cashierSrc = read('src/cashier.js');

function loadUtils() {
  const context = { window: {}, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}
function extractFunction(src, name) {
  const start = src.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`function ${name} not found`);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (!depth) return src.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces in ${name}`);
}
function cartContext(lines) {
  const toasts = [];
  const context = {
    MatgarUtils: loadUtils(),
    cart: lines,
    guardCartEdit: () => false,
    toast: msg => toasts.push(String(msg)),
    availableServingsFor: () => 999,
    scheduleCartRender: () => {},
    cartLineKey: c => c.lineKey || `${c.productId}::${c.size || ''}::${(c.modifiers || []).map(m => m.name).join('|')}`
  };
  vm.createContext(context);
  vm.runInContext(extractFunction(cashierSrc, 'cleanMenuOptions'), context);
  vm.runInContext(extractFunction(cashierSrc, 'addConfiguredLine'), context);
  return { context, toasts };
}
const line = i => ({ productId: `p${i}`, lineKey: `p${i}::::`, name: `صنف ${i}`, price: 10, qty: 1, discount: 0, size: '', factor: 1, modifiers: [] });

test('سطر جديد رقم 13 يُرفض برسالة تقسيم الفاتورة والسلة لا تتغير', () => {
  const { context, toasts } = cartContext(Array.from({ length: 12 }, (_, i) => line(i + 1)));
  vm.runInContext(`addConfiguredLine({ id: 'p13', name: 'صنف 13', sellPrice: 10, qty: 99, active: true }, {})`, context);
  assert.equal(context.cart.length, 12, 'لا سطر ثالث عشر');
  assert.ok(toasts.some(t => /12/.test(t) && /قسّم|قسم/.test(t)), `رسالة تقسيم واضحة، وصل: ${toasts.join(' | ')}`);
});

test('زيادة كمية سطر موجود عند 12 سطرًا تمر كما كانت (حارس)', () => {
  const { context } = cartContext(Array.from({ length: 12 }, (_, i) => line(i + 1)));
  vm.runInContext(`addConfiguredLine({ id: 'p1', name: 'صنف 1', sellPrice: 10, qty: 99, active: true }, {})`, context);
  assert.equal(context.cart.length, 12);
  assert.equal(context.cart[0].qty, 2, 'نفس السطر زادت كميته');
});

test('تأكيد بيع حي بسلة مسترجعة فوق 12 يُرفض قبل أي حفظ', () => {
  const confirmBody = cashierSrc.slice(cashierSrc.indexOf('async function confirmSale('));
  assert.match(confirmBody, /cart\.length > 12/);
  assert.match(confirmBody, /قسّم الفاتورة/);
});
