/* تطوير المساعد (2026-12-23، شكوى صاحب المنصة): كان يرفض
   اقتراح أصناف للمنيو بحجة نقص البيانات. الآن: الاقتراحات من
   خبرة عامة + بيانات المحل منفصلين، أرقام المحل من البيانات
   فقط، سياق مدير أوسع (منيو بأسعار وتكاليف)، وإجراءات مقترحة
   لا تُنفذ إلا بتأكيد المدير. الكاشير بلا تكاليف وبلا إجراءات. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadAssistant() {
  const store = new Map();
  const context = {
    console, setTimeout, clearTimeout, AbortController,
    window: {
      localStorage: {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
      }
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/ai-assistant.js'), context);
  return context.window.MatgarAI;
}

test('صيغة المدير: اقتراحات بلا رفض ومنفصلة عن بيانات المحل، والأرقام صارمة', () => {
  const ai = loadAssistant();
  const prompt = ai.buildPrompt('اقترح عليا اصناف ممكن اضيفها للمنيو', 'سياق');
  assert.match(prompt, /من بيانات محلك/);
  assert.match(prompt, /اقتراح عام/);
  assert.match(prompt, /لا ترفض أبدًا بحجة أن البيانات غير كافية/);
  assert.match(prompt, /لا تخترع أي رقم/);
  assert.match(prompt, /لا تدّعِ تصفح الإنترنت/);
  assert.doesNotMatch(prompt, /ومن البيانات التالية فقط — لا تخترع أرقامًا، وإن لم تكفِ البيانات قل ذلك صراحة\.\n/);
});

test('سياق المدير: منيو كاملة بأسعار وتكاليف من بيانات قديمة ناقصة', () => {
  const ai = loadAssistant();
  const now = new Date(2026, 11, 23, 12, 0, 0).getTime();
  const state = {
    // بند 3 (إصلاح C): التكاليف تُضمَّن فقط بتفعيل صريح من المدير —
    // هذا الاختبار يغطي مسار التفعيل؛ الافتراضي (بلا العلامة)
    // بلا تكاليف ويغطيه tests/fix-c-item3-assistant-costs.test.js.
    settings: { storeName: 'العشري', currency: 'ج.م', assistantIncludeCosts: true },
    products: [
      { id: 'p1', name: 'برجر لحم', category: 'وجبات', sellPrice: '110', qty: '5', unit: 'قطعة' },
      { id: 'p2', name: 'شاي', category: 'مشروبات', sellPrice: 15, qty: 0, buyPrice: 4 }, // تكلفة قديمة على المنتج
      { id: 'p3', name: 'محذوف', sellPrice: 99, qty: 9, deleted: '1' },
      { id: 'p4', name: 'موقوف', sellPrice: 30, qty: 2, active: false },
      { name: 'بلا حقول' },
      null
    ],
    productCosts: [
      { id: 'p1', buyPrice: '55.5' }, // تكلفة نصية في المخزن السري
      { id: 'p4', recipeCost: 12, buyPrice: 99 },
      null, { buyPrice: 1 }
    ],
    sales: []
  };
  const context = ai.buildStoreContext(state, now);
  assert.match(context, /برجر لحم — وجبات — بيع 110\.00 ج\.م — تكلفة 55\.50 ج\.م — كمية 5 قطعة/);
  assert.match(context, /شاي — مشروبات — بيع 15\.00 ج\.م — تكلفة 4\.00 ج\.م — كمية 0/);
  assert.match(context, /موقوف .* تكلفة 12\.00 ج\.م .* موقوف/);
  assert.match(context, /بلا حقول — عام — بيع 0\.00 ج\.م — تكلفة غير مسجلة/);
  assert.doesNotMatch(context, /محذوف/);
  // سياق الكاشير لا يحمل أي تكلفة حتى بعد التوسيع
  const cashier = ai.buildCashierContext(state, now);
  assert.doesNotMatch(cashier, /تكلفة|55\.50|4\.00 ج\.م — كمية/);
});

test('سياق المدير: سقف المنيو 60 صنفًا مع ذكر الباقي', () => {
  const ai = loadAssistant();
  const now = Date.now();
  const products = Array.from({ length: 65 }, (_, i) => ({
    id: 'p' + i, name: 'صنف ' + i, sellPrice: 10, qty: 1
  }));
  const context = ai.buildStoreContext({ settings: {}, products, sales: [] }, now);
  assert.match(context, /و5 صنفًا آخر في المنيو/);
  assert.doesNotMatch(context, /صنف 64 —/);
});

test('اقتراح إجراء: تحليل وتحقق صارم، والشاذ يُرفض بلا اقتراح', () => {
  const ai = loadAssistant();
  const good = ai.extractActionProposal(
    'هضيف الصنف بعد تأكيدك.\n```action\n{"type":"add_product","name":"عصير قصب","category":"مشروبات","sellPrice":"40","buyPrice":15,"qty":10}\n```');
  assert.equal(good.text, 'هضيف الصنف بعد تأكيدك.');
  // vm realm: قارن الحقول لا الكائن كاملًا
  assert.equal(good.proposal.type, 'add_product');
  assert.equal(good.proposal.name, 'عصير قصب');
  assert.equal(good.proposal.sellPrice, 40);
  assert.equal(good.proposal.unit, 'قطعة');
  assert.match(ai.describeAction(good.proposal, 'ج.م'), /إضافة صنف «عصير قصب»/);

  const price = ai.extractActionProposal('```action\n{"type":"change_price","productName":"شاي","newPrice":20}\n```');
  assert.equal(price.proposal.type, 'change_price');
  const expense = ai.extractActionProposal('```action\n{"type":"add_expense","category":"كهرباء ومياه","amount":350,"note":"فاتورة"}\n```');
  assert.equal(expense.proposal.amount, 350);

  // شاذ: JSON مكسور، نوع غير مسموح، سعر صفر/سالب/نصي، اسم فارغ، مبلغ ضخم
  for (const bad of [
    '```action\n{ليس json}\n```',
    '```action\n{"type":"delete_product","name":"شاي"}\n```',
    '```action\n{"type":"add_product","name":"س","sellPrice":0}\n```',
    '```action\n{"type":"add_product","name":"س","sellPrice":-5}\n```',
    '```action\n{"type":"add_product","name":"  ","sellPrice":10}\n```',
    '```action\n{"type":"change_price","productName":"شاي","newPrice":"غالي"}\n```',
    '```action\n{"type":"add_expense","amount":999999999}\n```',
    'رد بلا كتلة إجراء'
  ]) {
    assert.equal(ai.extractActionProposal(bad).proposal, null, bad);
  }
});

test('askGemini: الاقتراح للمدير فقط، والكاشير يُنظَّف رده منه', async () => {
  const ai = loadAssistant();
  const reply = 'تمام.\n```action\n{"type":"add_expense","amount":100}\n```';
  const fetchImpl = async () => ({
    ok: true, status: 200,
    json: async () => ({ candidates: [{ content: { parts: [{ text: reply }] } }] })
  });
  const admin = await ai.askGemini({ key: 'k', question: 'سجل مصروف 100', fetchImpl });
  assert.equal(admin.answer, 'تمام.');
  assert.equal(admin.proposal.type, 'add_expense');
  const cashier = await ai.askGemini({ key: 'k', question: 'سجل مصروف 100', role: 'cashier', fetchImpl });
  assert.equal(cashier.answer, 'تمام.');
  assert.equal(cashier.proposal, null);
  assert.doesNotMatch(cashier.answer, /action|add_expense/);
});

test('الواجهة: بطاقة اقتراح بتأكيد وإلغاء، وتنفيذ بحراس وتدقيق وتراجع', () => {
  const app = read('src/app.js');
  assert.match(app, /id="aiProposalBox"/);
  assert.match(app, /id="aiConfirmActionBtn"[^>]*>تأكيد التنفيذ/);
  assert.match(app, /id="aiCancelActionBtn"[^>]*>إلغاء/);
  assert.match(app, /result\.ok && isAdmin && result\.proposal/);
  assert.match(app, /executeAiProposal\(proposal\)/);
  const fn = app.slice(app.indexOf('async function executeAiProposal'), app.indexOf('// صف منطقة توصيل في الإعدادات'));
  assert.match(fn, /currentUser\.role !== 'admin'/);
  assert.match(fn, /validateAction\(proposal\)/);
  assert.match(fn, /findDuplicateProduct/);
  assert.match(fn, /saveProductCost/);
  assert.match(fn, /logAudit\('إضافة منتج عبر المساعد'/);
  assert.match(fn, /logAudit\('تغيير سعر عبر المساعد'/);
  assert.match(fn, /logAudit\('إضافة مصروف عبر المساعد'/);
  assert.match(fn, /requireCloudForSensitiveWrite\(\)/);
  // لا تنفيذ تلقائي: الاستدعاء الوحيد داخل معالج زر التأكيد
  const calls = app.match(/executeAiProposal\(/g) || [];
  assert.equal(calls.length, 2); // التعريف + معالج التأكيد
  assert.match(app, /ensureAiAssistant\(\)\)\) return; \/\/ ح-11/);
});
