/* ح-1: بيع 12 صنفًا يُرفض ضد حد 20 وصولًا (read) في معاملة البيع.
   الإثبات بعدّ وصولات القواعد لا بالمحاكي (المحاكي لا يعمل في هذه
   البيئة — نقطة تحميل القواعد ترد 503/500 حتى مع curl مباشر؛
   اختبار المحاكي المقابل في tests/firestore-rules-emulator.test.cjs
   يثبتها في CI بعد الرفع).
   نموذج العدّ (من توثيق Firebase: حد 20 وصولًا لكل معاملة/دفعة،
   و10 لكل عملية، و«بعض الوصولات قد تُحفظ» دون ضمان — فكل استدعاء
   getAfter/existsAfter يُحتسب، وقراءة مستند الموظف الواحد
   users/{uid} في كل عملية مستثناة لأنها نفس المستند بنفس
   الاستدعاء في كل عملية، وبيع صنف واحد يمرّ حيًا اليوم رغم أن
   عدّها لكل عملية كان سيتجاوز 20 أصلًا عند صنف واحد).
   كتابات معاملة البيع (src/collections-repository.js:
   processSaleRequest) وقراءات قواعدها قبل الإصلاح:
     sales create                    validSale                  3 (طلب exists+get + عدّاد)
     invoiceCounters/main update     validCounterSaleLink       2 (فاتورة exists+get)
     customers create/update (هاتف) customerCreated/UpdatedBySale 2 (فاتورة get+exists)
     shifts update                   shiftTotalsMatchSale       1 (فاتورة get)
     saleRequests update             validSaleRequestComplete   2 (فاتورة exists+get)
     auditLog create                 auditSaleBound             2 (فاتورة exists+get)
     ─── أساس المعاملة (بهاتف ووردية) = 12
     products update ×N              productQtyChangeHasMove    2 لكل صنف (فاتورة exists+get)
     stockMoves create ×N            validStockMoveCreate       2 لكل صنف (فاتورة exists+get)
     ─── 12 صنفًا = 12 + 48 = 60 > 20 → permission-denied.
   بعد الإصلاح: وصولات كل صنف صفر (ربط بالفاتورة بمعرّف حركة
   حتمي وحقول الطلب نفسه بلا قراءة مستند)، فيبقى الأساس 12 ≤ 20
   لأي عدد أصناف حتى سقف 200 في validSale. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const rules = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');

/* إزالة التعليقات حتى لا تُحتسب getAfter داخلها وصولًا. */
const code = rules
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^\S:])\/\/.*$/gm, '$1');

/* كل الدوال المعرّفة في القواعد. */
const KNOWN_FNS = new Set([...code.matchAll(/function\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)]
  .map(m => m[1]));

/* جسم دالة بمطابقة الأقواس مع تخطّي السلاسل النصية. */
function fnBody(name) {
  const start = code.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'الدالة غير موجودة في القواعد: ' + name);
  const brace = code.indexOf('{', start);
  let depth = 0;
  let quote = null;
  for (let i = brace; i < code.length; i++) {
    const c = code[i];
    if (quote) {
      if (c === quote && code[i - 1] !== '\\') quote = null;
      continue;
    }
    if (c === "'" || c === '"') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) return code.slice(brace + 1, i);
    }
  }
  throw new Error('أقواس غير متوازنة في ' + name);
}

const count = (body, re) => (body.match(re) || []).length;

/* قراءة مستند الموظف (users/{uid}) واحدة لكل طلب عمليًا: نفس
   المستند ونفس الاستدعاء في كل عملية — انظر نموذج العدّ أعلاه. */
const STAFF_FNS = new Set(['isStaff', 'isAdmin', 'staffData', 'staffDoc',
  'signedIn', 'flagOn', 'staffRole']);

/* وصولات getAfter/existsAfter لدالة دخول مع إغلاقها المتعدي. */
function accessCalls(entry) {
  const seen = new Set();
  const stack = [entry];
  let total = 0;
  while (stack.length) {
    const name = stack.pop();
    if (seen.has(name) || STAFF_FNS.has(name)) continue;
    seen.add(name);
    const body = fnBody(name);
    total += count(body, /getAfter\(/g) + count(body, /existsAfter\(/g);
    for (const m of body.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
      if (KNOWN_FNS.has(m[1])) stack.push(m[1]);
    }
  }
  return total;
}

/* استدعاءات get() الحرفية (غير getAfter) في إغلاق دالة دخول،
   عدا قراءات الموظف — المسموح الوحيد في مسار البيع قراءة
   settings/main الشرطية في validCounterSaleLink (لا تُقيَّم إلا
   عند قفزة رقم فوق العدّاد +10000). */
function bareGets(entry) {
  const seen = new Set();
  const stack = [entry];
  let total = 0;
  while (stack.length) {
    const name = stack.pop();
    if (seen.has(name) || STAFF_FNS.has(name)) continue;
    seen.add(name);
    const body = fnBody(name);
    total += count(body, /(?<![\w.])get\(/g);
    for (const m of body.matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
      if (KNOWN_FNS.has(m[1])) stack.push(m[1]);
    }
  }
  return total;
}

/* كتابات معاملة البيع كما يكتبها processSaleRequest حرفيًا. */
const BASE_WRITES = [
  ['sales create', 'validSale'],
  ['invoiceCounters/main update', 'validCounterSaleLink'],
  ['customers create/update (هاتف)', 'customerUpdatedBySale'],
  ['shifts update', 'shiftTotalsMatchSale'],
  ['saleRequests update', 'validSaleRequestComplete'],
  ['auditLog create', 'auditSaleBound'],
];
const PER_ITEM_WRITES = [
  ['products update', 'productQtyChangeHasMove'],
  ['stockMoves create', 'validStockMoveCreate'],
];

function saleAccessTotal(itemCount) {
  const base = BASE_WRITES.reduce((sum, [, fn]) => sum + accessCalls(fn), 0);
  const perItem = PER_ITEM_WRITES.reduce((sum, [, fn]) => sum + accessCalls(fn), 0);
  return { base, perItem, total: base + itemCount * perItem };
}

test('ح-1: وصولات قواعد معاملة بيع 12 صنفًا ≤ حد 20', () => {
  // الدالتان موصولتان فعلًا بمساري الكتابة (لا عدّ لدالة يتيمة).
  assert.ok(code.includes('productQtyChangeHasMove(storeId, productId)'),
    'تحديث المنتج لا يستدعي productQtyChangeHasMove');
  assert.ok(code.includes('validStockMoveCreate(storeId, moveId)'),
    'إنشاء الحركة لا يستدعي validStockMoveCreate');
  // إنشاء العميل يمر من customerCreatedBySale لا Updated: نفس العدّ.
  assert.equal(accessCalls('customerCreatedBySale'), accessCalls('customerUpdatedBySale'),
    'عدّ وصولات إنشاء العميل يختلف عن تحديثه — عدّ الأساس غير ثابت');
  const counts = {};
  for (const [label, fn] of [...BASE_WRITES, ...PER_ITEM_WRITES]) {
    counts[label] = accessCalls(fn);
    assert.ok(counts[label] <= 10,
      `${label}: ${counts[label]} وصولًا تتجاوز حد 10 لكل عملية`);
  }
  const { base, perItem, total } = saleAccessTotal(12);
  console.log('ح-1 عدّ الوصولات:', JSON.stringify({ ...counts, base, perItem, total12: total }));
  assert.equal(perItem, 0,
    `كل صنف مخصوم يكلّف ${perItem} وصولات — بيع 12 صنفًا = ${total} > 20`);
  assert.ok(total <= 20, `معاملة بيع 12 صنفًا تستهلك ${total} وصولًا > حد 20`);
  assert.ok(saleAccessTotal(200).total <= 20,
    'معاملة بيع 200 صنف (سقف validSale) تتجاوز حد 20');
  assert.ok(saleAccessTotal(1).total <= 20, 'بيع صنف واحد يتجاوز حد 20');
  // قراءة settings الشرطية وحدها المسموحة خارج getAfter في المسار.
  const conditionalGets = BASE_WRITES.reduce((s, [, fn]) => s + bareGets(fn), 0)
    + PER_ITEM_WRITES.reduce((s, [, fn]) => s + bareGets(fn), 0);
  assert.ok(conditionalGets <= 1,
    `قراءات get() حرفية غير متوقعة في مسار البيع: ${conditionalGets}`);
});
