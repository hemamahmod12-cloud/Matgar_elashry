/* خطة D (2026-12-24): مسارات مشبوهة + تحسينات — اختبارات
   سلوكية على بيانات قديمة/ناقصة، بلا Firestore حي. القواعد
   تُفحص نصيًا هنا وسلوكيًا في محاكي GitHub بعد الرفع. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');

function load(file, key) {
  const context = { console, window: {}, navigator: {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read(file), context);
  return context.window[key];
}
const memStorage = () => {
  const store = new Map();
  return { getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k) };
};

test('سجل الشات لا يعيد إجابات قديمة فيها تكاليف', () => {
  const ai = load('src/ai-assistant.js', 'MatgarAI');
  const text = ai.chatHistoryText([
    { role: 'user', text: 'كم تكلفة الشاي؟' },
    { role: 'assistant', text: 'تكلفة الشاي ٧ جنيه والربح ٣' },
    { role: 'user', text: 'والمبيعات؟' }
  ]);
  assert.match(text, /كم تكلفة الشاي/);
  assert.doesNotMatch(text, /٧ جنيه/);
  assert.equal(ai.chatHistoryText([{ role: 'assistant', text: 'x' }]), '');
  assert.equal(ai.chatHistoryText(null), '');
});

test('طابور الطباعة يعلن سقوط الأقدم عند السقف', () => {
  const print = load('src/thermal-print.js', 'MatgarPrint');
  const storage = memStorage();
  const sale = n => ({ invoiceNo: n, total: 10,
    items: [{ name: 'شاي', qty: 1, price: 10 }] });
  let last = null;
  for (let i = 0; i < 6; i++) last = print.queuePrintIntent(storage, sale(2000 + i), 'receipt');
  assert.equal(print.listPrintIntents(storage).length, 5);
  assert.equal(last.droppedInvoiceNo, 2000, 'الأقدم الساقط معلَن برقمه');
  assert.match(cashierSrc, /سقط أقدم إيصال/);
});

test('إعدادات رقمية خارج النطاق تُرفض لا تُقصّ', () => {
  const utils = load('src/shared-utils.js', 'MatgarUtils');
  assert.match(utils.validateSettingsForm({ kitchenLateMinutes: '2000' }), /دقائق تأخر/);
  assert.match(utils.validateSettingsForm({ kitchenLateMinutes: '٠' }), /دقائق تأخر/);
  assert.match(utils.validateSettingsForm({ defaultMinQty: '-1' }), /الحد الأدنى/);
  assert.equal(utils.validateSettingsForm(
    { kitchenLateMinutes: '١٥', defaultMinQty: '5', taxRate: '14' }), '');
  assert.equal(utils.validateSettingsForm({}), '', 'قديم بلا حقول يمر');
});

test('شيت التقرير: تفصيل قيود المردود وتواريخ ورديات عربية آمنة', () => {
  const utils = load('src/shared-utils.js', 'MatgarUtils');
  const now = Date.now();
  const report = utils.storePeriodReport({
    sales: [], expenses: [], products: [], deletedProducts: [],
    productCosts: [],
    shifts: [{ id: 's1', shiftNo: 1, status: 'closed', openedByName: 'أحمد', openedAt: now - 3600000 }],
    returnAdjustments: [{ id: 'a1', saleId: 'x', invoiceNo: 1005,
      originalShiftId: 's1', shiftNo: 1, total: 50, cash: 50,
      card: 0, wallet: 0, createdAt: now }],
    startMs: now - 86400000, endMs: now + 86400000,
    previousStartMs: now - 2 * 86400000, previousEndMs: now - 86400000
  });
  const sheets = utils.periodReportXlsxSheets(report, { title: 'تقرير' });
  const adj = sheets.find(sheet => sheet.name === 'قيود المردود');
  assert.ok(adj, 'ورقة تفصيل قيود المردود موجودة');
  assert.match(JSON.stringify(adj.rows), /1005/);
  const rows = utils.periodReportCsvRows(report, {});
  const flat = JSON.stringify(rows);
  assert.match(flat, /تفصيل قيود مردود/);
  assert.doesNotMatch(flat, /Invalid Date/);
  assert.doesNotMatch(flat, /T\d\d:\d\d:\d\d\.\d+Z/, 'لا تواريخ ISO في القوائم');
});

test('مبالغ طابور قديمة بأرقام عربية تُقرأ بقيمتها', async () => {
  // normalizeRecord داخلية — تُختبر عبر list() بمحاكاة IndexedDB
  // بسيطة: سجل واحد بمبالغ عربية.
  const record = { clientOperationId: 'op1', status: 'pending',
    attempts: 0, createdAt: 1000, seq: 1000,
    payload: { total: '١٠٠٫٥', subtotal: '١٠٠', discount: '٠',
      items: [{ productId: 'p1', qty: '٢', price: '٥٠' }],
      paymentParts: [{ method: 'نقدي', amount: '١٠٠٫٥' }] } };
  const context = { console, window: {}, navigator: {} };
  context.globalThis = context;
  context.window.indexedDB = {
    open() {
      const request = {};
      const db = { objectStoreNames: { contains: () => true },
        transaction: () => { const tx = { objectStore: () => ({
          getAll: () => { const r = { result: [record] };
            queueMicrotask(() => r.onsuccess()); return r; }
        }) }; return tx; } };
      queueMicrotask(() => { request.result = db; request.onsuccess(); });
      return request;
    }
  };
  vm.createContext(context);
  vm.runInContext(read('src/offline-queue.js'), context);
  const list = await context.window.MatgarOfflineQueue.list();
  assert.equal(list[0].payload.total, 100.5);
  assert.equal(list[0].payload.items[0].qty, 2);
  assert.equal(list[0].payload.paymentParts[0].amount, 100.5);
});

test('قواعد: طلب استرجاع مربوط بفاتورة، أسماء للمدير، تصحيح عميل بلا تضخيم', () => {
  assert.match(rules, /طلب الاسترجاع مربوط بفاتورة موجودة/);
  assert.match(rules, /exists\(docRef\(storeId, 'sales', request\.resource\.data\.saleId\)\)/);
  assert.match(rules, /match \/usernames\/\{username\} \{[\s\S]{0,300}allow get: if isAdmin/);
  assert.match(rules, /تصحيح قديم فاسد لا يتجاوز قيمته/);
  assert.match(rules, /details\.keys\(\)\.size\(\) <= 30/);
});

test('مستودع: stockProductIds تُكتب للتدقيق ولا تُفحص بقراءة لكل صنف (ح-1)', () => {
  // دمج A+D: فحص العضوية في القواعد كان يقرأ الفاتورة لكل صنف
  // مخصوم فيعيد كسر حد 20 وصولًا الذي أصلحه ح-1 (بيع 12 صنفًا).
  // الحقل يبقى مكتوبًا ومحدود الشكل في validSale للتدقيق، والربط
  // القواعدي بمعرّف الحركة الحتمي بلا قراءة مستند.
  assert.match(repoSrc, /stockProductIds: stockDeductions\.map/);
  assert.match(rules, /data\.stockProductIds\.size\(\) <= 200/);
  assert.doesNotMatch(rules, /productId in sale\.stockProductIds/);
});

test('حركة بلا تغيير كمية للاستيراد فقط', () => {
  assert.match(repoSrc, /تسجيل حركة بلا تغيير كمية للاستيراد فقط/);
  assert.doesNotMatch(repoSrc, /source: source === 'import' \? 'import' : 'manual'/);
});

test('واجهة: طاولة بلا رقم، نسخة كاشير ليست كاملة، مقارنة شهرية معلنة', () => {
  assert.match(appSrc, /esc\(table\.invoiceNo \?\? '—'\)/);
  assert.match(appSrc, /esc\(sale\.invoiceNo \?\? '—'\)/);
  assert.match(appSrc, /نسخة كاشير لا تُوسم كاملة أبدًا/);
  assert.match(appSrc, /comparisonPartial: !isHistoryCompleteFromMs\(previous\.startMs\)/);
  assert.match(appSrc, /من على الأقل \$\{report\.returnAdjustments\.totalKnown\}/);
  assert.match(cashierSrc, /restaurantOrder: \{ \.\.\.restaurantOrder \}/);
});

test('CSP لا يدّعي منع التضمين', () => {
  const index = read('index.html');
  assert.match(index, /frame-ancestors لا يعمل في meta/);
  assert.doesNotMatch(index, /وتمنع\s+التضمين الخارجي/);
});

test('قديم ميت أُزيل: قواعد انتقالية وسكربتات ترحيل منتهٍ', () => {
  for (const file of ['firestore.rules.legacy',
    'scripts/migrate-store-data.cjs', 'scripts/compare-store-data.cjs',
    'scripts/activate-collections-production.cjs',
    '.github/workflows/migrate-firestore.yml',
    '.github/workflows/compare-firestore-counts.yml',
    '.github/workflows/validate-collections-staging.yml',
    '.github/workflows/audit-legacy-data.yml']) {
    assert.equal(fs.existsSync(path.join(root, file)), false, file);
  }
  // أداة تدقيق البيانات القديمة باقية يدويًا حتى تنظيف البيانات.
  assert.equal(fs.existsSync(path.join(root, 'scripts/audit-legacy-data.cjs')), true);
});
