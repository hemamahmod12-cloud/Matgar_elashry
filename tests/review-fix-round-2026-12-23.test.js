/* جولة إصلاح إعادة المراجعة المستقلة 2026-12-23 — بيانات قديمة
   خاطئة النوع في كل مجموعة، لا نظيفة فقط. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const { MatgarUtils } = context.window;
const Schema = require('../src/data-schema.js');
const appSrc = read('src/app.js');
const repoSrc = read('src/collections-repository.js');
const rulesSrc = read('firestore.rules');

/* ح-3: جدول العلم/الدور واحد في العميل والقواعد */
test('ح-3: isTrueFlag يقبل « 1 » و« TRUE » ويرفض القمامة', () => {
  for (const v of [true, 1, '1', ' 1 ', 'true', ' TRUE ', 'True']) {
    assert.equal(MatgarUtils.isTrueFlag(v), true, JSON.stringify(v));
  }
  for (const v of [false, 0, '0', ' 0 ', 'false', 'yes', '', null, undefined, 2, '01']) {
    assert.equal(MatgarUtils.isTrueFlag(v), false, JSON.stringify(v));
  }
  // النسخة المكررة في المستودع بنفس الجدول (قصّ قبل المقارنة).
  assert.match(repoSrc, /\['true', '1'\]\.includes\(value\.trim\(\)\.toLowerCase\(\)\)/);
});

test('ح-3: قرار الدخول — active « 1 » نشط و«yes» موقوف وdeleted « 1 » محذوف', () => {
  const base = { username: 'ahmed', role: 'Cashier' };
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, active: ' 1 ' }, 'ahmed'), 'ok');
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, active: 'yes' }, 'ahmed'), 'inactive');
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, active: true, deleted: ' 1 ' }, 'ahmed'), 'deleted');
  assert.equal(MatgarUtils.loginRecordDecision({ username: 'm', role: 'ADMIN', active: ' 1 ' }, 'm'), 'ok');
  assert.equal(MatgarUtils.loginRecordDecision({ username: 'm', role: ' MANAGER ' }, 'm'), 'ok');
});

test('ح-3: normalizeRole يوحد حالة الأحرف كما ستقرأها القواعد', () => {
  assert.equal(MatgarUtils.normalizeRole('ADMIN'), 'admin');
  assert.equal(MatgarUtils.normalizeRole('Cashier'), 'cashier');
  assert.equal(MatgarUtils.normalizeRole('MANAGER'), 'admin');
  assert.equal(MatgarUtils.normalizeRole(' Administrator '), 'admin');
});

test('ح-3: القواعد تخفض الدور قبل المقارنة وقوائمها صغيرة الأحرف', () => {
  assert.match(rulesSrc, /let role = d\.get\('role', ''\);/);
  assert.match(rulesSrc, /role is string \? role\.trim\(\)\.lower\(\)/);
  assert.doesNotMatch(rulesSrc, /'Admin'/);
  assert.match(rulesSrc, /data\.role\.trim\(\)\.lower\(\) in/);
});

test('ح-3: تطبيع المخطط لا يقلب active « 1 » إيقافًا', () => {
  const { patch, unfixable } = Schema.normalizeRecord('users', 'u1',
    { name: 'أحمد', username: 'ahmed', role: 'Cashier', active: ' 1 ', deleted: ' 0 ' }, {});
  assert.equal(patch.active, true);
  assert.equal(patch.deleted, false);
  assert.equal(patch.role, 'cashier');
  assert.equal(unfixable.length, 0);
});

test('ح-3: isActiveUser محاذٍ لقرار الدخول ودور currentUser يُطبَّع قبل loadAll', () => {
  assert.match(appSrc, /user\.active === undefined \|\| MatgarUtils\.isTrueFlag\(user\.active\)/);
  assert.doesNotMatch(appSrc, /function isActiveUser\(user\)\{\n(?:.*\n)*?\s*return !!user && MatgarUtils\.isActiveFlag/);
  // الدخول العادي واستعادة الجلسة: تطبيع قبل loadAll لا بعده فقط.
  assert.match(appSrc, /currentUser = withNormalizedRole\(user\);\n\s*await MatgarUtils\.withTimeout\(loadAll\(\)/);
  assert.match(appSrc, /currentUser = withNormalizedRole\(record\);\n\s*await MatgarUtils\.withTimeout\(loadAll\(\)/);
});

/* ح-4/ح-5: أساس العميل يطابق oldNum في القواعد حرفيًا */
function loadRepo() {
  const ctx = { window: {}, console, setTimeout, clearTimeout };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.window.MatgarCollections;
}

test('ح-4: oldNumValue — نص رقمي بقيمته بعد قصّ وتحويل عربي (دفعة A) وما عداه صفر', () => {
  const repo = loadRepo();
  assert.equal(repo.oldNumValue(800), 800);
  assert.equal(repo.oldNumValue('800'), 800);
  assert.equal(repo.oldNumValue('125.50'), 125.5);
  assert.equal(repo.oldNumValue('-30'), -30);
  assert.equal(repo.oldNumValue('0'), 0);
  // دفعة A ح-4: مسافات وأرقام عربية بقيمتها عند الطرفين.
  assert.equal(repo.oldNumValue(' 800 '), 800);
  assert.equal(repo.oldNumValue('٨٠٠'), 800);
  // دفعة 3 (32): فاصلة آلاف تُقرأ بقيمتها عند الطرفين معًا
  // (عميل + قواعد oldNumString) — لم تعد مرفوضة.
  assert.equal(repo.oldNumValue('1,000'), 1000);
  assert.equal(repo.oldNumValue('١٬٠٠٠'), 1000);
  // نفس رفض regex القواعد: أسّي/زائد/عملة.
  for (const v of ['1e3', '+800', '800 ج.م', '.5', '5.', '', 'abc', null, undefined, true, {}]) {
    assert.equal(repo.oldNumValue(v), 0, JSON.stringify(v));
  }
});

test('ح-4/ح-5: بيع واسترجاع الوردية يستعملان oldNumValue لا أساسًا صفريًا للنص', () => {
  assert.match(repoSrc, /const moneyBase = oldNumValue;/);
  assert.doesNotMatch(repoSrc, /const moneyBase = \(value\) => \(typeof value === 'number'/);
  assert.match(repoSrc, /moneyBase\(shift\.totalSales\) - oldNumValue\(sale\.total\)/);
  assert.match(repoSrc, /rulesPaymentAmounts\(sale\)/);
  // regex العميل = regex القواعد نفسه.
  assert.ok(repoSrc.includes('/^-?[0-9]+(\\.[0-9]+)?$/'));
  assert.ok(rulesSrc.includes("matches('^-?[0-9]+(\\\\.[0-9]+)?$')"));
});

/* ح-9: لا تصفير صامت داخل القوائم/المعلق/الشراء */
test('ح-9: سعر سطر وجزء دفع غير مقروءين يُتركان ويُبلَّغان لا يُصفَّران', () => {
  const sale = {
    invoiceNo: 1001, cashierId: 'c1', date: 1700000000000, total: 100,
    paymentMethod: 'تقسيم',
    items: [{ name: 'شاي', qty: 1, price: 'عشرة جنيهات' }, { name: 'قهوة', qty: 2, price: '25.50' }],
    paymentParts: [{ method: 'نقدي', amount: '٦٠' }, { method: 'بطاقة', amount: 'أربعون' }]
  };
  const { patch, unfixable } = Schema.normalizeRecord('sales', 's1', sale, {});
  assert.equal(patch.items[0].price, 'عشرة جنيهات');
  assert.equal(patch.items[1].price, 25.5);
  assert.equal(patch.paymentParts[0].amount, 60);
  assert.equal(patch.paymentParts[1].amount, 'أربعون');
  assert.ok(unfixable.some(r => r.includes('items.price')));
  assert.ok(unfixable.some(r => r.includes('paymentParts.amount')));
});

test('ح-9: إجمالي معلق غير مقروء يُترك ويُبلَّغ، والمقروء يصبح رقمًا', () => {
  const bad = Schema.normalizeRecord('parkedOrders', 'pk1',
    { createdById: 'c1', items: [{ name: 'شاي', qty: 1, price: 10 }], total: 'مائة' }, {});
  assert.equal('total' in bad.patch, false);
  assert.ok(bad.unfixable.some(r => r.includes('total')));
  const good = Schema.normalizeRecord('parkedOrders', 'pk2',
    { createdById: 'c1', items: [], total: '125.50' }, {});
  assert.equal(good.patch.total, 125.5);
});

test('ح-9: تكلفة شراء غير مقروءة تُترك، وtotalCost يُصفَّر ببلاغ لأن القواعد تشترطه رقمًا', () => {
  const po = {
    supplierName: 'مورد', status: 'received', totalCost: 'ألف جنيه',
    items: [{ name: 'بن', qty: 2, cost: 'غالي', total: '500' }]
  };
  const { patch, unfixable } = Schema.normalizeRecord('purchaseOrders', 'po1', po, {});
  assert.equal(patch.items[0].cost, 'غالي');
  assert.equal(patch.items[0].total, 500);
  assert.equal(patch.totalCost, 0);
  assert.ok(unfixable.some(r => r.includes('items.cost')));
  assert.ok(unfixable.some(r => r.includes('totalCost') && r.includes('صفرًا')));
});

test('ح-9: واجهة التطبيع تعرض تفاصيل بلا إصلاح لا العدد فقط', () => {
  assert.match(appSrc, /unfixableDetails/);
  assert.match(appSrc, /تفاصيل بلا إصلاح كامل/);
  assert.match(appSrc, /item\.reason/);
});

/* ح-13: فشل متأخر لا يمس جلسة جديدة */
test('ح-13: catch في loadAll يفحص الجلسة قبل أي تصفير ويصفّر الكاش والنافذة عند فشل حقيقي', () => {
  const start = appSrc.indexOf('async function loadAll()');
  const block = appSrc.slice(start, appSrc.indexOf('// دمج عناصر أقدم/أحدث', start));
  const catchAt = block.indexOf('}catch(e){');
  const staleInCatch = block.indexOf('if(loadSessionStale()) return;', catchAt);
  const zeroAt = block.indexOf('state.products = [];', catchAt);
  assert.ok(catchAt > 0 && staleInCatch > catchAt && staleInCatch < zeroAt);
  // إعادة فحص بعد انتظار ترحيل التكاليف في المسارين.
  assert.match(block, /await migrateLegacyProductCosts\(\);\n(?:.*\n)*?\s*if\(loadSessionStale\(\)\) return;/);
  for (const cleared of ['customersCache = [];', 'customersLoadedAt = 0;',
    'historyWindowStartMs = 0;', 'salesLoadedFromMs = 0;',
    'expensesHistoryCompleteFromMs = null;', 'salesHistoryExpanded = false;',
    'lastMovesFetchAt = 0;']) {
    assert.ok(block.indexOf(cleared, catchAt) > catchAt, cleared);
  }
});

/* أس-1: تحديث ذاتي مصغّر لا سجل كامل */
test('أس-1: updateOwnUserFields يكتب الحقول المسموحة وحدها ويسقط غيرها', async () => {
  const updates = [];
  const ctx = { console, setTimeout, clearTimeout, URLSearchParams,
    location: { search: '' }, window: {} };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.firebase = {
    auth: () => ({ currentUser: { uid: 'legacy-cashier' } }),
    firestore: () => ({
      collection: () => ({ doc: () => ({ collection: () => ({
        doc: id => ({ update: async patch => { updates.push({ id, patch }); } })
      }) }) })
    })
  };
  vm.createContext(ctx);
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  const repo = ctx.window.MatgarCollections;
  const local = { id: 'legacy-cashier', name: 'أحمد', username: 'ahmed',
    role: 'cashier', active: true, lastLoginAt: 1700000000000 };
  await repo.updateOwnUserFields(
    { lastLoginAt: 1700000000000, role: 'admin', active: false }, local);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].id, 'legacy-cashier');
  assert.deepEqual(Object.keys(updates[0].patch), ['lastLoginAt']);
  await repo.updateOwnUserFields({ activeShiftId: 'shift-9' }, local);
  assert.deepEqual(Object.keys(updates[1].patch), ['activeShiftId']);
  // الواجهة تستعمل المسار المصغّر، ومؤشر الوردية مصغّر أصلًا.
  assert.match(appSrc, /updateOwnUserFields\(\s*\{ lastLoginAt: record\.lastLoginAt \}, record\)/);
  assert.match(repoSrc, /tx\.update\(userRef, \{ activeShiftId: shiftId \}\)/);
  assert.match(repoSrc, /tx\.update\(userRef, \{ activeShiftId: actorNext \}\)/); // 3: إعادة لأقدم متبقية أو إخلاء
});

/* المساعد: كتل إجراءات وفئة مصروف وخصوصية */
function loadAssistant() {
  const store = new Map();
  const ctx = { console, setTimeout, clearTimeout, AbortController,
    window: { localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k)
    } } };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/ai-assistant.js'), ctx);
  return ctx.window.MatgarAI;
}

test('المساعد: كل كتل الإجراءات تُحذف من العرض — الثانية وغير المغلقة أيضًا', async () => {
  const ai = loadAssistant();
  const two = ai.extractActionProposal(
    'تمام.\n```action\n{"type":"add_expense","amount":100}\n```\nوكمان:\n'
    + '```action\n{"type":"add_expense","amount":200}\n```');
  assert.equal(two.text, 'تمام.\n\nوكمان:');
  assert.equal(two.proposal.amount, 100);
  const unclosed = ai.extractActionProposal(
    'تمام.\n```action\n{"type":"add_expense","amount":100}');
  assert.equal(unclosed.text, 'تمام.');
  assert.equal(unclosed.proposal, null);
  // الكاشير: لا كتلة تصل العرض ولا اقتراح، حتى لو الرد كله كتلة.
  const fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({
    candidates: [{ content: { parts: [{ text:
      '```action\n{"type":"add_expense","amount":100}\n```\n```action\n{"type":"add_expense","amount":200}' }] } }]
  }) });
  const cashier = await ai.askGemini({ key: 'k', question: 'سجل', role: 'cashier', fetchImpl });
  assert.doesNotMatch(cashier.answer, /action|add_expense/);
  assert.equal(cashier.proposal, null);
});

test('المساعد: بطاقة المصروف تُظهر الفئة التي ستُنفذ فعلًا', () => {
  const ai = loadAssistant();
  const unknown = ai.extractActionProposal(
    '```action\n{"type":"add_expense","category":"تسويق","amount":100}\n```');
  assert.equal(unknown.proposal.category, 'أخرى');
  assert.match(ai.describeAction(unknown.proposal, 'ج.م'), /\(أخرى\)/);
  const known = ai.extractActionProposal(
    '```action\n{"type":"add_expense","category":"رواتب","amount":100}\n```');
  assert.equal(known.proposal.category, 'رواتب');
});

test('المساعد: نص الخصوصية يذكر أن التكاليف لا تُرسل افتراضيًا (بند 3، إصلاح C)', () => {
  assert.match(appSrc, /تكاليف الشراء لا تُرسل إلى Google افتراضيًا أبدًا/);
  assert.match(appSrc, /أسعار بيعها في سياق المدير، بلا بيانات عملاء/);
  assert.doesNotMatch(appSrc, /أسعار بيعها وتكاليفها في سياق المدير فقط/);
  assert.doesNotMatch(appSrc, /ملخص أرقام وأسماء أصناف فقط/);
});
