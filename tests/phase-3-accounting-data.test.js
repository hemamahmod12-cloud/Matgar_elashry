/* المرحلة 3 — إصلاحات الحسابات والبيانات (2026-12-27):
   1) يوم العمل بتوقيت القاهرة لا الجهاز.
   2) المال: تقريب كل سطر إيصال للقرش قبل الجمع (فرق قرش).
   3) تكلفة وقت البيع: لقطة في saleCosts للمدير + خطة للكاشير.
   4) فاتورة معلّقة: حجز (claim) ذري عبر الأجهزة بمهلة 30 دقيقة.
   5) أرقام عربية قديمة تُصفَّر في الملخص/الواتساب/الإيصال.
   6) نسخة احتياطية: auditLog في الملف + تجزئة سحابية فوق 950KB.
   7) importNumber صارم ('12abc' مرفوض) + min للخانات الرقمية.
   8) دخول المدير: حركات المخزون لا تُقرأ عند الدخول بل عند فتح شاشتها.
   الاختبارات السلوكية تستدعي الدوال النقية الحقيقية؛ وفحص الربط
   (واجهة/قواعد) موسوم كربط لا إثبات سلوك (الدرس 5). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadUtils() {
  const ctx = { console, location: { search: '' }, URLSearchParams };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  vm.runInContext(read('src/sale-calculator.js'), ctx);
  return { U: ctx.window.MatgarUtils, S: ctx.window.MatgarSales };
}
const { U, S } = loadUtils();
const appJs = read('src/app.js');
const cashierJs = read('src/cashier.js');
const repoJs = read('src/collections-repository.js');
const rules = read('firestore.rules');

/* ===== 1) يوم العمل بتوقيت القاهرة ===== */
test('3-1: مفتاح يوم القاهرة لا يوم الجهاز — 22:00 UTC يوم 26 = 27 بالقاهرة', () => {
  assert.equal(U.cairoDateKey(Date.UTC(2026, 11, 26, 22, 0, 0)), '2026-12-27');
  assert.equal(U.cairoDateKey(Date.UTC(2026, 11, 26, 21, 59, 0)), '2026-12-26');
  assert.equal(U.reportDateKey(Date.UTC(2026, 11, 26, 22, 0, 0)), '2026-12-27');
});

test('3-1: بداية يوم القاهرة 00:00 بتوقيتها لا منتصف ليل الجهاز', () => {
  assert.equal(
    U.cairoDayStartMs(Date.UTC(2026, 11, 27, 8, 0, 0)),
    Date.UTC(2026, 11, 26, 22, 0, 0));
  assert.equal(
    U.reportDayStart(Date.UTC(2026, 11, 27, 8, 0, 0)),
    Date.UTC(2026, 11, 26, 22, 0, 0));
});

test('3-1: يوم DST في القاهرة 23 ساعة ربيعًا و25 خريفًا', () => {
  // DST 2026 في مصر: يبدأ الجمعة 24 أبريل (+2 ← +3)، وينتهي الخميس 29 أكتوبر (+3 ← +2).
  const springStart = U.cairoDayStartMs(Date.UTC(2026, 3, 24, 12, 0, 0));
  assert.equal(U.cairoNextDayStartMs(springStart) - springStart, 23 * 3600 * 1000);
  const fallStart = U.cairoDayStartMs(Date.UTC(2026, 9, 29, 12, 0, 0));
  assert.equal(U.cairoNextDayStartMs(fallStart) - fallStart, 25 * 3600 * 1000);
  const normalStart = U.cairoDayStartMs(Date.UTC(2026, 11, 27, 12, 0, 0));
  assert.equal(U.cairoNextDayStartMs(normalStart) - normalStart, 24 * 3600 * 1000);
  assert.equal(U.nextCalendarDayMs('فاسد'), 0);
});

test('3-1: تقرير الفترة يجمّع بيعًا على جانبي منتصف ليل القاهرة في يومين', () => {
  const startMs = U.cairoDayStartMs(Date.UTC(2026, 11, 26, 12, 0, 0));
  const endMs = U.cairoNextDayStartMs(U.cairoDayStartMs(Date.UTC(2026, 11, 27, 12, 0, 0)));
  const sale = (id, dateMs) => ({ id, date: dateMs, total: 100, tax: 0, items: [], returned: false, deleted: false });
  const report = U.storePeriodReport({
    startMs, endMs,
    sales: [
      sale('a', Date.UTC(2026, 11, 26, 21, 30, 0)), // 23:30 القاهرة 26
      sale('b', Date.UTC(2026, 11, 26, 22, 30, 0)) // 00:30 القاهرة 27
    ],
    expenses: [], salesHistoryCompleteFromMs: 0
  });
  const keys = (report.daily || []).map(day => day.dateKey);
  assert.ok(keys.includes('2026-12-26'), 'بيع 23:30 القاهرة في يوم 26');
  assert.ok(keys.includes('2026-12-27'), 'بيع 00:30 القاهرة في يوم 27');
});

test('3-1: ملخص اليوم يعدّ بيع 01:00 القاهرة في «اليوم» لا في «أمس»', () => {
  // الآن 27 ديسمبر 10:00 القاهرة (08:00 UTC)؛ بيع 01:00 القاهرة 27 = اليوم.
  const nowMs = Date.UTC(2026, 11, 27, 8, 0, 0);
  const summary = U.storeOverviewSummary({
    nowMs,
    currentUser: { id: 'm1', role: 'admin' },
    sales: [
      { id: 'today', date: Date.UTC(2026, 11, 26, 23, 0, 0), total: 100, items: [], returned: false },
      { id: 'yday', date: Date.UTC(2026, 11, 26, 21, 0, 0), total: 50, items: [], returned: false }
    ],
    shifts: [], expenses: [], products: []
  });
  assert.equal(summary.today.count, 1);
  assert.equal(summary.today.total, 100);
  assert.equal(summary.today.yesterdayTotal, 50);
});

/* ===== 2) فرق القرش بين سطور الإيصال وإجماليه ===== */
test('3-2: سطران كسريان 0.335 × 3 — الإجمالي الفرعي مجموع السطور المقرّبة لا تقريب المجموع الخام', () => {
  const payment = S.calculateSale({
    lines: [
      { price: 0.335, qty: 3, discount: 0 },
      { price: 0.335, qty: 3, discount: 0 }
    ],
    taxRate: 0
  });
  // كل سطر 1.005 ← 1.01؛ المجموع 2.02 لا 2.01 (تقريب 2.01 الخام).
  assert.equal(payment.subtotal, 2.02);
  assert.equal(payment.total, 2.02);
});

test('3-2: خصم سطر كسري يُقرَّب سطرًا سطرًا', () => {
  const payment = S.calculateSale({
    lines: [{ price: 10.005, qty: 1, discount: 0 }],
    taxRate: 0
  });
  assert.equal(payment.subtotal, 10.01);
});

/* ===== 3) تكلفة وقت البيع ===== */
test('3-3: لقطة تكلفة السطر تتقدم على تكلفة اليوم في التقرير', () => {
  const item = { productId: 'p1', unitPrice: 10, qty: 2 };
  assert.equal(U.saleItemUnitCost(item, [{ id: 'p1', buyPrice: 9 }], 5), 5);
  assert.equal(U.saleItemUnitCost(item, [{ id: 'p1', buyPrice: 9 }], null), 9);
});

test('3-3: تقرير الفترة يحسب هامش فاتورة قديمة بلقطتها لا بتكلفة اليوم', () => {
  const base = {
    startMs: Date.UTC(2026, 11, 1), endMs: Date.UTC(2026, 11, 31),
    sales: [{
      id: 's1', date: Date.UTC(2026, 11, 10), total: 20, tax: 0, discount: 0,
      items: [{ productId: 'p1', unitPrice: 10, qty: 2, lineDiscount: 0 }],
      returned: false, deleted: false
    }],
    expenses: [], productCosts: [{ id: 'p1', buyPrice: 9 }],
    salesHistoryCompleteFromMs: 0
  };
  const without = U.storePeriodReport(base);
  assert.equal(without.totals.unknownCostItems, 0);
  assert.equal(without.totals.margin, 2); // (10-9)*2 بتكلفة اليوم
  const withSnapshot = U.storePeriodReport({
    ...base,
    saleCosts: [{ saleId: 's1', lines: [{ productId: 'p1', unitCost: 5 }] }]
  });
  assert.equal(withSnapshot.totals.margin, 10); // (10-5)*2 بلقطة وقت البيع
  assert.equal(withSnapshot.totals.unknownCostItems, 0);
});

test('3-3: فاتورة بلا لقطة وبلا تكلفة معروفة تُعلَّم تقديرية لا تُحسب بصمت', () => {
  const report = U.storePeriodReport({
    startMs: Date.UTC(2026, 11, 1), endMs: Date.UTC(2026, 11, 31),
    sales: [{
      id: 's1', date: Date.UTC(2026, 11, 10), total: 20, tax: 0, discount: 0,
      items: [{ productId: 'p1', unitPrice: 10, qty: 2, lineDiscount: 0 }],
      returned: false, deleted: false
    }],
    expenses: [], productCosts: [], salesHistoryCompleteFromMs: 0
  });
  assert.equal(report.totals.unknownCostItems, 1);
});

test('3-3 (ربط): قواعد saleCosts مدير فقط، والمعاملة تكتبها، والنسخة تشملها', () => {
  assert.match(rules, /match \/saleCosts\/\{saleId\}/);
  assert.match(rules, /saleCosts/);
  assert.match(repoJs, /saleCosts/);
  assert.match(repoJs, /collection\('saleCosts'\)/);
  assert.match(appJs, /saleCosts/);
});

/* ===== 4) فاتورة معلّقة تُباع مرتين ===== */
test('3-4: حجز المعلّقة — حرة، ثم لي، ثم لغيري، ثم حرة بعد 30 دقيقة', () => {
  const now = Date.UTC(2026, 11, 27, 12, 0, 0);
  const order = { id: 'pk1', createdById: 'u1' };
  assert.equal(U.parkedClaimStatus(order, 'u1', now).state, 'free');
  const mine = { ...order, resumedById: 'u1', resumedAtMs: now - 60 * 1000 };
  assert.equal(U.parkedClaimStatus(mine, 'u1', now).state, 'mine');
  const theirs = { ...order, resumedById: 'u2', resumedAtMs: now - 60 * 1000 };
  assert.equal(U.parkedClaimStatus(theirs, 'u1', now).state, 'theirs');
  const stale = { ...order, resumedById: 'u2', resumedAtMs: now - 31 * 60 * 1000 };
  assert.equal(U.parkedClaimStatus(stale, 'u1', now).state, 'free');
  const deleted = { ...order, deleted: true };
  assert.equal(U.parkedClaimStatus(deleted, 'u1', now).state, 'gone');
});

test('3-4 (ربط): الاسترجاع يحجز عبر المعاملة قبل بناء السلة، والتحرير عند الاستبدال', () => {
  assert.match(repoJs, /async function claimParkedOrder/);
  assert.match(repoJs, /async function releaseParkedClaim/);
  assert.match(repoJs, /runTransaction/);
  assert.match(cashierJs, /claimParkedOrder/);
  assert.match(cashierJs, /releaseParkedClaim/);
});

/* ===== 5) أرقام عربية قديمة تُصفَّر ===== */
test('3-5: ملخص اليوم يقرأ إجمالي فاتورة عربي «٨٠٠» لا يصفّره', () => {
  const nowMs = Date.UTC(2026, 11, 27, 8, 0, 0);
  const summary = U.storeOverviewSummary({
    nowMs,
    currentUser: { id: 'm1', role: 'admin' },
    sales: [{ id: 'a', date: Date.UTC(2026, 11, 27, 1, 0, 0), total: '٨٠٠', items: [], returned: false }],
    shifts: [], expenses: [], products: []
  });
  assert.equal(summary.today.total, 800);
  assert.equal(summary.today.count, 1);
});

test('3-5: ملخص واتساب اليوم يقرأ إجماليًا عربيًا ومصروفًا عربيًا', () => {
  const nowMs = Date.UTC(2026, 11, 27, 8, 0, 0);
  const summary = U.dailyWhatsappSummary({
    nowMs,
    sales: [{ id: 'a', date: Date.UTC(2026, 11, 27, 1, 0, 0), total: '٨٠٠', items: [], returned: false, deleted: false }],
    expenses: [{ date: Date.UTC(2026, 11, 27, 2, 0, 0), amount: '٢٠٠', category: 'إيجار', deleted: false }]
  });
  assert.match(summary.message, /800/);
  assert.match(summary.message, /200/);
});

test('3-5: معاينة الإيصال تقرأ كمية وسعرًا عربيين', () => {
  const preview = U.receiptPreviewData({
    invoiceNo: 5,
    items: [{ qty: '٢', price: '٥٠', nameSnapshot: 'شاي' }],
    total: '١٠٠'
  });
  assert.equal(preview.lines[0].qty, 2);
  assert.equal(preview.lines[0].price, 50);
  assert.equal(preview.lines[0].lineTotal, 100);
  assert.equal(preview.total, 100);
});

/* ===== 6) نسخة احتياطية ===== */
test('3-6: تجزئة نسخة سحابية — أجزاء تحت الحد وتُعاد تجميعها كما هي', () => {
  const text = JSON.stringify({ sales: [{ total: '٨٠٠', note: 'فاتورة تجريبية'.repeat(200) }] }).repeat(400);
  const chunks = U.splitBackupText(text, 600000);
  assert.ok(chunks.length > 1, 'نص كبير يتجزأ فعلًا');
  for (const chunk of chunks) assert.ok(U.estimateJsonBytes(chunk) <= 600000);
  assert.equal(U.joinBackupChunks(chunks), text);
  assert.equal(U.splitBackupText('abc', 600000).length, 1);
});

test('3-6 (ربط): النسخة الكاملة تشمل auditLog، والسحابة المُجزأة لها أجزاء في القواعد', () => {
  assert.match(repoJs, /auditLog/);
  assert.match(appJs, /auditLog/);
  assert.match(rules, /match \/backups\/\{backupId\}\/parts\/\{partId\}/);
  assert.match(appJs, /chunked/);
});

/* ===== 7) importNumber صارم + min ===== */
test('3-7: importNumber يرفض «12abc» ولا يحوّلها 12', () => {
  assert.equal(U.importNumber('12abc'), 0);
  assert.equal(U.importNumber('12abc', 7), 7);
  assert.equal(U.importNumber('12a'), 0);
  assert.equal(U.importNumber('abc'), 0);
  assert.equal(U.importNumber('12.5'), 12.5);
  assert.equal(U.importNumber('1,000'), 1000);
  assert.equal(U.importNumber('1,000.50'), 1000.5);
  assert.equal(U.importNumber('12,5'), 12.5);
  assert.equal(U.importNumber('١٢٫٥'), 12.5);
  assert.equal(U.importNumber(' 12 '), 12);
  assert.equal(U.importNumber(''), 0);
  assert.equal(U.importNumber(null), 0);
});

test('3-7 (ربط): خانات المال والكمية الرقمية تحمل min="0"', () => {
  // وسم input كامل يحمل id والـmin بأي ترتيب (min قبل id في بعض الوسوم).
  for (const id of ['f_buy', 'f_sell', 'f_qty', 'f_min', 'ex_amount',
    'shiftOpeningCash', 'shiftClosingCash', 's_tax',
    'cashReceived', 'walletBalance', 'splitCashAmount', 'splitCardAmount',
    'splitWalletAmount', 'discountInput', 'm_qty']) {
    const src = id === 'cashReceived' || id === 'walletBalance' || id.startsWith('split') || id === 'discountInput' ? cashierJs : appJs;
    const tag = src.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`));
    assert.ok(tag, `الخانة ${id} غير موجودة`);
    assert.match(tag[0], /min="0"/, `الخانة ${id} بلا min="0"`);
  }
  const lineTag = cashierJs.match(/<input[^>]*class="line-discount"[^>]*>/);
  assert.ok(lineTag, 'خانة خصم السطر غير موجودة');
  assert.match(lineTag[0], /min="0"/, 'خصم السطر بلا min="0"');
});

/* ===== 8) قراءات الدخول ===== */
test('3-8 (ربط): الدخول لا يقرأ حركات المخزون؛ شاشة المخزون تجلبها عند فتحها', () => {
  assert.doesNotMatch(repoJs, /readMovesWindowDetailed\(windowStart\)/);
  assert.match(appJs, /maybeRefreshMoves/);
  assert.match(appJs, /movesLoaded/);
  assert.match(appJs, /fetchMovesWindow/);
});

test('3-8: سقفا النافذة المعلنان 3000 فاتورة و6000 حركة — أساس حساب أسوأ حالة', () => {
  assert.equal(repoJs.includes('SALES_HISTORY_LIMIT = 3000'), true);
  assert.equal(repoJs.includes('MOVES_HISTORY_LIMIT = 6000'), true);
});
