/* C1 (فحص C-D-E): زر تسجيل حركة الدفتر بلا قفل — ضغطة مزدوجة
   أثناء الحفظ كانت تعمل حركتين لا تُحذفان. اختبار سلوكي على
   بيانات قديمة (مبلغ عربي، مورّد قديم بلا حقول حديثة): ضغطتان
   أثناء حفظ معلّق = حركة واحدة والزر معطّل، وبعد النجاح أو
   الفشل يعود الزر قابلًا للاستخدام. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadUtils() {
  const sandbox = { window: {}, console };
  sandbox.globalThis = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(read('src/shared-utils.js'), sandbox);
  return sandbox.window.MatgarUtils;
}

function makeElement() {
  return {
    value: '', textContent: '', disabled: false,
    style: {}, handlers: {},
    addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); },
    click() { return Promise.all((this.handlers.click || []).map(fn => fn())); }
  };
}

// DOM وهمي صغير: كتابة innerHTML لبطاقة الدفتر تستبدل عناصر
// النموذج بعناصر جديدة كما يفعل المتصفح فعلًا.
function makeDom() {
  const formIds = ['ledgerKind', 'ledgerParty', 'ledgerPartyPick',
    'ledgerAmount', 'ledgerNote', 'ledgerAddBtn', 'ledgerError'];
  const els = { ledgerCard: makeElement() };
  const wrap = makeElement();
  let html = '';
  Object.defineProperty(wrap, 'innerHTML', {
    get: () => html,
    set: value => {
      html = value;
      for (const id of formIds) els[id] = makeElement();
    }
  });
  els.ledgerContent = wrap;
  return { els, document: { getElementById: id => els[id] || null } };
}

function loadLedger(createLedgerMove) {
  const app = read('src/app.js');
  const start = app.indexOf('function ledgerPartyMatches(');
  const end = app.indexOf('/* ---------------- العملاء ---------------- */');
  assert.ok(start > 0 && end > start, 'مقطع الدفتر غير موجود في app.js');
  const { els, document } = makeDom();
  const toasts = [];
  const sandbox = {
    console, document,
    MatgarUtils: loadUtils(),
    MatgarCollections: { createLedgerMove },
    currentUser: { id: 'admin1', role: 'admin' },
    state: {
      ledgerMoves: [{ kind: 'supplier-debt', amount: '٢٠٠', partyName: 'مورد قديم' }],
      ledgerMovesTruncated: false,
      suppliers: [{ id: 'sup-old', name: 'مورد قديم' }]
    },
    customersCache: [],
    ledgerLoadedAt: 0,
    loadLedgerMoves: async () => sandbox.state.ledgerMoves,
    LEDGER_KIND_LABELS: {
      'treasury-in': 'قبض خزينة', 'treasury-out': 'صرف خزينة',
      'supplier-debt': 'دين مورّد', 'supplier-payment': 'سداد مورّد',
      'customer-debt': 'دين عميل (آجل)', 'customer-payment': 'تحصيل من عميل'
    },
    esc: value => String(value ?? ''),
    money: value => String(value),
    fmtDateShort: () => '',
    toast: message => toasts.push(message)
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(app.slice(start, end) + '\nthis.renderLedgerCard = renderLedgerCard;', sandbox);
  return { els, toasts, renderLedgerCard: sandbox.renderLedgerCard };
}

async function fillAndGetButton(ctx) {
  await ctx.renderLedgerCard();
  ctx.els.ledgerKind.value = 'supplier-payment';
  ctx.els.ledgerParty.value = 'مورد قديم';
  ctx.els.ledgerAmount.value = '٥٠٠'; // مبلغ عربي قديم
  ctx.els.ledgerNote.value = '';
  return ctx.els.ledgerAddBtn;
}

test('C1: ضغطة مزدوجة أثناء الحفظ تسجّل حركة واحدة والزر معطّل حتى النجاح', async () => {
  const calls = [];
  let release;
  const ctx = loadLedger(input => {
    calls.push({ ...input });
    return new Promise(resolve => { release = resolve; });
  });
  const btn = await fillAndGetButton(ctx);
  const first = btn.click();
  const second = btn.click();
  assert.equal(calls.length, 1, 'ضغطتان أثناء الحفظ عملتا حركتين');
  assert.equal(btn.disabled, true, 'الزر غير معطّل أثناء الحفظ');
  assert.equal(calls[0].amount, 500, 'المبلغ العربي القديم لم يُقرأ');
  assert.equal(calls[0].partyId, 'sup-old');
  release();
  await Promise.all([first, second]);
  assert.deepEqual(ctx.toasts, ['تم تسجيل الحركة في الدفتر']);
  // بعد النجاح تُعاد البطاقة بزر جديد مفعّل.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ctx.els.ledgerAddBtn.disabled, false);
});

test('C1: فشل الحفظ يعيد تفعيل الزر فيمكن إعادة المحاولة مرة واحدة', async () => {
  let calls = 0;
  const ctx = loadLedger(async () => {
    calls += 1;
    if (calls === 1) throw new Error('offline');
  });
  const btn = await fillAndGetButton(ctx);
  await btn.click();
  assert.equal(calls, 1);
  assert.equal(btn.disabled, false, 'الزر بقى معطّلًا بعد الفشل');
  assert.match(ctx.toasts[0], /تعذر تسجيل الحركة/);
  await btn.click();
  assert.equal(calls, 2, 'إعادة المحاولة بعد الفشل لم تسجّل');
});
