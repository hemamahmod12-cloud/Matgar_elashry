/* دفعة 6 (v102) 2026-12-29 — بديل الإغلاق على بيانات محلية مطابقة
   لأرصدة الوردية المخزنة عند فشل تجديد مبيعاتها (وردية #15).
   كل اختبار يفشل قبل الإصلاح وينجح بعده، على بيانات قديمة. */
process.env.TZ = 'America/Los_Angeles';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');

function loadUtils() {
  const context = { window: {}, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  return context.window.MatgarUtils;
}
const Utils = loadUtils();

function extractAppFunction(name) {
  const start = appSrc.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`function ${name} not found in app.js`);
  let i = appSrc.indexOf('{', start);
  let depth = 0;
  for (; i < appSrc.length; i += 1) {
    if (appSrc[i] === '{') depth += 1;
    else if (appSrc[i] === '}') { depth -= 1; if (!depth) return appSrc.slice(start, i + 1); }
  }
  throw new Error(`unbalanced braces in ${name}`);
}
function runAppFunction(names, extra = {}) {
  const context = { window: {}, setTimeout, clearTimeout, console,
    MatgarUtils: Utils, recordHealthSuccess: () => {},
    // ج-2: refreshShiftMoney يقرأ هذا المتغير العام — بلا تعريف
    // يرمي ReferenceError في الـ vm (لا undefined كخاصية).
    COLLECTIONS_BACKEND_ENABLED: true, ...extra };
  context.window = context;
  vm.createContext(context);
  // ج-2: البديل يستدعي refreshShiftMoney — تُحمَّل معه في نفس السياق.
  for (const name of Array.isArray(names) ? names : [names]) vm.runInContext(extractAppFunction(name), context);
  return context;
}

/* ——— المقارنة النقية: أرصدة مخزنة مقابل ملخص محلي ——— */
test('مطابقة الأرصدة: تطابق تام وأرقام عربية نصية ووردية بلا بيع', () => {
  const summary = { cashSales: 785, salesTotal: 785, invoiceCount: 1 };
  assert.equal(Utils.shiftStoredBalancesMatch(
    { cashSales: 785, totalSales: 785, salesCount: 1 }, summary).match, true);
  // قديمة: أرصدة نصية عربية تُقرأ بقيمتها.
  assert.equal(Utils.shiftStoredBalancesMatch(
    { cashSales: '٧٨٥', totalSales: '785', salesCount: '١' }, summary).match, true);
  // وردية بلا بيع: حقول غائبة تُقرأ صفرًا وتطابق أصفارًا.
  assert.equal(Utils.shiftStoredBalancesMatch(
    {}, { cashSales: 0, salesTotal: 0, invoiceCount: 0 }).match, true);
});
test('مطابقة الأرصدة: اختلاف النقدي أو الإجمالي أو العدّاد وحده يمنع', () => {
  const base = { cashSales: 785, totalSales: 785, salesCount: 1 };
  const summary = { cashSales: 785, salesTotal: 785, invoiceCount: 1 };
  for (const [stored, field] of [
    [{ ...base, cashSales: 1000 }, 'cashSales'],
    [{ ...base, totalSales: 900 }, 'totalSales'],
    [{ ...base, salesCount: 2 }, 'salesCount']]) {
    const check = Utils.shiftStoredBalancesMatch(stored, summary);
    assert.equal(check.match, false, `${field} المختلف يجب أن يمنع`);
    assert.equal(check.mismatches[0].field, field);
  }
  // فرق قرش واحد (0.01) يمر؛ قرشان يمنعان.
  assert.equal(Utils.shiftStoredBalancesMatch(
    { ...base, cashSales: 785.01 }, summary).match, true);
  assert.equal(Utils.shiftStoredBalancesMatch(
    { ...base, cashSales: 785.02 }, summary).match, false);
});

/* ——— البديل السلوكي: فشل التجديد + أرصدة مطابقة = إغلاق مسموح ——— */
function fallbackCtx(shiftDoc, sales) {
  const health = [];
  const ctx = runAppFunction(['refreshShiftSalesFallback', 'refreshShiftMoney'], {
    state: {
      sales,
      expenses: [],
      shifts: [{ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }],
      returnAdjustments: [],
      returnAdjustmentsTruncated: false
    },
    recordHealthError: (...args) => { health.push(args); },
    MatgarCollections: {
      readShiftById: typeof shiftDoc === 'function' ? shiftDoc : async () => shiftDoc
    }
  });
  ctx.__health = health;
  return ctx;
}
const localSale = { id: 's1', shiftId: 'sh15', total: 785, paymentMethod: 'نقدي' };
const openShiftDoc = { id: 'sh15', status: 'open', cashSales: 785, totalSales: 785, salesCount: 1 };

test('بديل الإغلاق: فشل التجديد + أرصدة مطابقة = مسموح مع تنبيه محلي', async () => {
  const ctx = fallbackCtx(openShiftDoc, [localSale]);
  const result = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'timeout', code: 'operation-timeout' })`, ctx);
  assert.equal(result.ok, true);
  assert.equal(result.localFallback, true);
});
test('بديل الإغلاق: فاتورة قديمة بإجمالي عربي ومرتجعة مستبعدة تطابقان المخزن', async () => {
  const ctx = fallbackCtx(openShiftDoc, [
    { id: 's1', shiftId: 'sh15', total: '٧٨٥', paymentMethod: 'نقدي' },
    { id: 's2', shiftId: 'sh15', total: 100, paymentMethod: 'نقدي', returned: true }
  ]);
  const result = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'error', code: 'unavailable' })`, ctx);
  assert.equal(result.ok, true, 'العربي يُقرأ بقيمته والمرتجعة لا تُحسب');
});
test('بديل الإغلاق: فشل التجديد + أرصدة مختلفة = منع برسالة السبب الحقيقي', async () => {
  const ctx = fallbackCtx(
    { id: 'sh15', status: 'open', cashSales: 1000, totalSales: 1000, salesCount: 1 }, [localSale]);
  const result = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'timeout', code: 'operation-timeout' })`, ctx);
  assert.equal(result.ok, false);
  assert.match(result.message, /انتهت المهلة/);
  assert.match(result.message, /operation-timeout/);
  assert.match(result.message, /لا تطابق/);
  assert.match(result.message, /النقدي: مخزّن 1000 مقابل 785 محليًا/);
  assert.equal(ctx.__health.length, 1, 'فشل المقارنة يُسجَّل في سجل الصحة');
});
test('بديل الإغلاق: فشل التجديد + تعذّر قراءة الوردية = منع برسالة السبب', async () => {
  const deniedCtx = fallbackCtx(async () => {
    throw Object.assign(new Error('denied'), { code: 'permission-denied' });
  }, [localSale]);
  const denied = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'permission-denied', code: 'permission-denied' })`, deniedCtx);
  assert.equal(denied.ok, false);
  assert.match(denied.message, /رفض صلاحية/);
  assert.match(denied.message, /permission-denied/);
  const closedCtx = fallbackCtx({ id: 'sh15', status: 'closed' }, [localSale]);
  const closed = await vm.runInContext(
    `refreshShiftSalesFallback({ id: 'sh15', shiftNo: 15, openingCash: 0, openedAt: Date.now() - 3600000 }, { ok: false, reason: 'error', code: '' })`, closedCtx);
  assert.equal(closed.ok, false);
  assert.match(closed.message, /أُغلقت بالفعل/);
});

/* ——— التجديد نفسه: الكود يعود مع السبب وكل فشل يُسجَّل ——— */
test('وردية #15: refreshShiftSales يعيد الكود ويسجّل الفشل في سجل الصحة', async () => {
  const health = [];
  const ctx = runAppFunction('refreshShiftSales', {
    COLLECTIONS_BACKEND_ENABLED: true,
    navigator: { onLine: true },
    state: { sales: [] },
    recordHealthError: (...args) => { health.push(args); },
    MatgarCollections: { readShiftSales: async () => { throw Object.assign(new Error('denied'), { code: 'permission-denied' }); } }
  });
  const result = await vm.runInContext(`refreshShiftSales({ id: 'sh15' })`, ctx);
  assert.equal(result.ok, false);
  assert.equal(result.reason, 'permission-denied');
  assert.equal(result.code, 'permission-denied');
  assert.equal(health.length, 1);
  assert.equal(health[0][0], 'تجديد مبيعات الوردية');
  assert.equal(health[0][1].code, 'permission-denied');
});
