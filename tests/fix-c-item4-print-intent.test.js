/* إصلاح C — بند 4: الطباعة التلقائية بعد البيع تُحجب غالبًا
   (window.open خارج إيماءة المستخدم) فتفشل بصمت، والبيع
   الأوفلاين بلا إيصال أصلًا. بعد الإصلاح:
   - نية طباعة محجوبة تُحفظ في طابور محلي وتظهر زر «طباعة
     معلّقة» واضح في شاشة الكاشير بدل الفشل الصامت.
   - البيع الأوفلاين يعرض نافذة نجاح بإيصال وزر طباعة (إيماءة
     مستخدم فلا حجب)، برقم مؤقت حتى تتزامن الفاتورة.
   - لقطة إيصال مصغّرة آمنة: حقول الإيصال فقط، بلا بيانات زائدة.
   سجلات قديمة: لقطة بلا حقول، تخزين فاسد، نية بلا بيع. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const printSrc = read('src/thermal-print.js');
const cashierSrc = read('src/cashier.js');
const indexHtml = read('index.html');

function loadPrint() {
  const context = { console, window: {} };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(printSrc, context);
  return context.window.MatgarPrint;
}

function memStorage(initial) {
  const store = new Map(Object.entries(initial || {}));
  return {
    getItem: k => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k),
    _store: store
  };
}

const sale = {
  invoiceNo: 1007, clientOperationId: 'op-12345678', date: 1766570000000,
  cashierName: 'أحمد',
  items: [
    { name: 'شاي', qty: 2, price: 10, discount: 0 },
    { name: 'قهوة', qty: 1, price: 20, lineDiscount: 5, size: 'كبير', modifiers: [{ name: 'سكر زيادة' }] }
  ],
  subtotal: 40, discount: 0, tax: 0, deliveryFee: 0, total: 35,
  paymentMethod: 'نقدي', received: 50, change: 15,
  customerName: 'عميل', customerPhone: '01000000000',
  restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' },
  // حقول زائدة يجب ألا تُحفظ في اللقطة
  internalNotes: 'سرّي', hugeBlob: 'x'.repeat(5000)
};

test('بند 4: نية طباعة محجوبة تُحفظ وتُقرأ، ولقطتها مصغّرة آمنة', () => {
  const print = loadPrint();
  const storage = memStorage();
  const intent = print.queuePrintIntent(storage, sale, 'receipt');
  assert.ok(intent && intent.id, 'نية بمعرّف');
  assert.equal(intent.kind, 'receipt');
  const list = print.listPrintIntents(storage);
  assert.equal(list.length, 1);
  assert.equal(list[0].sale.invoiceNo, 1007);
  assert.equal(list[0].sale.internalNotes, undefined, 'لا حقول زائدة في اللقطة');
  assert.equal(list[0].sale.hugeBlob, undefined, 'لا بيانات ضخمة في اللقطة');
  assert.equal(list[0].sale.items.length, 2);
  assert.equal(list[0].sale.items[1].lineDiscount, 5);
  // اللقطة تكفي لإيصال حقيقي
  const doc = print.receiptDocument(list[0].sale, { settings: { printPaperWidth: 80 }, currency: 'ج.م' });
  assert.match(doc, /1007/);
  assert.match(doc, /35\.00/);
});

test('بند 4: الطابور سقف 5 والأحدث أولًا، والتخزين الفاسد لا يكسر', () => {
  const print = loadPrint();
  const storage = memStorage();
  for (let i = 0; i < 7; i++) {
    print.queuePrintIntent(storage, { ...sale, invoiceNo: 2000 + i }, 'receipt');
  }
  const list = print.listPrintIntents(storage);
  assert.equal(list.length, 5, 'سقف 5 نوايا');
  assert.equal(list[0].sale.invoiceNo, 2006, 'الأحدث أولًا');
  const bad = memStorage({ 'matgar-pending-print-v1': '{فساد' });
  assert.equal(print.listPrintIntents(bad).length, 0);
  const notArray = memStorage({ 'matgar-pending-print-v1': '{"a":1}' });
  assert.equal(print.listPrintIntents(notArray).length, 0);
  const noSale = memStorage({ 'matgar-pending-print-v1': JSON.stringify([{ id: 'x', kind: 'receipt' }]) });
  assert.equal(print.listPrintIntents(noSale).length, 0, 'نية بلا بيع تُحذف من العرض');
});

test('بند 4: مسح نية واحدة وأخذ نية يزيلها', () => {
  const print = loadPrint();
  const storage = memStorage();
  const a = print.queuePrintIntent(storage, sale, 'receipt');
  const b = print.queuePrintIntent(storage, { ...sale, invoiceNo: 1008 }, 'kitchen');
  assert.equal(print.listPrintIntents(storage).length, 2);
  const taken = print.takePrintIntent(storage, a.id);
  assert.equal(taken.sale.invoiceNo, 1007);
  assert.equal(print.listPrintIntents(storage).length, 1);
  assert.equal(print.clearPrintIntent(storage, b.id), true);
  assert.equal(print.listPrintIntents(storage).length, 0);
  assert.equal(print.clearPrintIntent(storage, 'غير-موجود'), false);
  assert.equal(print.takePrintIntent(storage, 'غير-موجود'), null);
});

test('بند 4: لقطة قديمة بلا حقول تُحفظ وتُطبع بلا كسر', () => {
  const print = loadPrint();
  const storage = memStorage();
  const legacy = { total: '25', items: [{ name: 'شاي', qty: 1 }] }; // بلا invoiceNo وتاريخ وطريقة دفع
  const intent = print.queuePrintIntent(storage, legacy, 'receipt');
  assert.ok(intent.id);
  const doc = print.receiptDocument(print.listPrintIntents(storage)[0].sale,
    { settings: { printPaperWidth: 58 }, currency: 'ج.م' });
  assert.match(doc, /25\.00/);
});

test('بند 4: ربط الكاشير — حجب النافذة يحفظ نية، والبيع الأوفلاين يعرض الإيصال', () => {
  // الطباعة التلقائية المحجوبة تحفظ نية بدل الصمت
  assert.match(cashierSrc, /queuePrintIntent\(/, 'doPrintSale/printKitchenTicket تحفظ نية عند الحجب');
  assert.match(cashierSrc, /pending-print|طباعة معلّقة/, 'زر طباعة معلّقة ظاهر في شاشة الكاشير');
  assert.match(cashierSrc, /renderPendingPrintSection/, 'دالة رسم قسم الطباعة المعلّقة');
  assert.match(cashierSrc, /showReceipt\(offlineSale\)|showReceipt\(\{[^}]*clientOperationId/,
    'البيع الأوفلاين يعرض نافذة نجاح بإيصال');
  assert.match(indexHtml, /id="pendingPrintSection"/, 'حاوية ثابتة للطباعة المعلّقة في index.html');
  // لا طباعة تلقائية صامتة من مسار الأوفلاين (بلا إيماءة)
  assert.doesNotMatch(cashierSrc, /queued: true, clientOperationId \};[\s\S]{0,200}autoPrintAfterSale/,
    'مسار الأوفلاين لا يستدعي طباعة تلقائية محجوبة');
});
