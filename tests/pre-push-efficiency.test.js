/* قياس كفاءة المسارات الحرجة قبل الدفع — بأرقام وسيط (median) لا انطباعات.
 *
 * المنهج (نفس منهج performance-response.test.js: vm + واجهات حقيقية):
 * - كل مسار يُحمّى أولًا (warmup) ثم يُقاس بعينات متكررة، والحكم على
 *   الوسيط لا على أسرع/أبطأ عينة. المسارات الخفيفة تُقاس دفعاتٍ
 *   (batch) ويُقسم زمن الدفعة على عدد العمليات، حتى لا يبتلع ضجيج
 *   المؤقّت قياسَ عملية دون الميلي ثانية.
 * - البيانات واقعية الحجم والشكل وحتمية (بذرة ثابتة): 1000 فاتورة،
 *   منيو 1000 صنف، 500 عميل (سقف قائمة العملاء في src/app.js)،
 *   وتحميل الحالة عند سقفَي الواجهة الفعليين (3000 فاتورة و6000 حركة،
 *   SALES/MOVES_HISTORY_LIMIT) لأنه أكبر حجم واقعي تتيحه الواجهات.
 * - حدود القياس: لا شبكة ولا Firebase حقيقي هنا. تحميل الحالة يمر
 *   بـ MatgarCollections.readState الحقيقي فوق Firestore وهمي في
 *   الذاكرة، فيقيس المعالجة المحلية بعد وصول المستندات (دمج وفرز
 *   وبذر لقطات الحفظ التفاضلي) ولا يقيس زمن الشبكة ولا فك ترميز SDK.
 *   بحث الأصناف يستخرج rebuildProductIndex/searchProducts كما هي من
 *   src/app.js (ليستا وحدة نقية)، وفلتر العملاء هو نفس محمول
 *   renderCustomers حرفيًا. لا DOM ولا رسم شاشة في أي قياس.
 *
 * السقوف: ثقيل < 2000ms، خفيف < 50ms، وبينهما سقوف أضيق حيث المسار
 * تفاعلي (حساب بيع < 5ms كما في performance-response، تقرير < 1000ms).
 * السقف حارس انحدار لا هدف أداء: الوسيط المقاس يُطبع ليُقارن عبر الدفعات. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const root = path.resolve(__dirname, '..');
const source = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadWindow(file, extras = {}) {
  const context = { window: { ...extras }, console };
  vm.createContext(context);
  vm.runInContext(source(file), context);
  return context.window;
}

const { MatgarUtils } = loadWindow('src/shared-utils.js');
const { MatgarSales } = loadWindow('src/sale-calculator.js');
const { MatgarPrint } = loadWindow('src/thermal-print.js');

/* ---------------- أدوات القياس ---------------- */

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// عينات متكررة × دفعة عمليات؛ يعيد الوسيط لكل عملية واحدة بالميلي ثانية.
function measureSync(run, { samples = 31, batch = 1, warmup = 3 } = {}) {
  for (let i = 0; i < warmup; i += 1) run(i);
  const perOp = [];
  for (let s = 0; s < samples; s += 1) {
    const start = performance.now();
    for (let i = 0; i < batch; i += 1) run(s * batch + i);
    perOp.push((performance.now() - start) / batch);
  }
  return { medianMs: median(perOp), samples, batch };
}

async function measureAsync(run, { samples = 15, warmup = 2 } = {}) {
  for (let i = 0; i < warmup; i += 1) await run(i);
  const values = [];
  for (let s = 0; s < samples; s += 1) {
    const start = performance.now();
    await run(s);
    values.push(performance.now() - start);
  }
  return { medianMs: median(values), samples, batch: 1 };
}

const results = [];
function record(name, size, measured, ceilingMs) {
  const row = {
    المسار: name,
    الحجم: size,
    'الوسيط_ms': Number(measured.medianMs.toFixed(3)),
    'السقف_ms': ceilingMs,
    العينات: `${measured.samples}×${measured.batch}`,
    ناجح: measured.medianMs < ceilingMs
  };
  results.push(row);
  console.log(`[efficiency] ${name} | ${size} | median=${row['الوسيط_ms']}ms`
    + ` | ceiling=${ceilingMs}ms | samples=${row.العينات} | ${row.ناجح ? 'PASS' : 'FAIL'}`);
  assert.ok(measured.medianMs < ceilingMs,
    `${name}: الوسيط ${measured.medianMs.toFixed(3)}ms تجاوز السقف ${ceilingMs}ms`);
  return row;
}

/* ---------------- بيانات واقعية حتمية ---------------- */

// مولّد حتمي حتى تكون الأرقام قابلة للمقارنة بين تشغيلة وأخرى.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261218);
const pick = list => list[Math.floor(rand() * list.length)];

const MENU_SIZE = 1000;
const INVOICE_COUNT = 1000;
const CUSTOMER_COUNT = 500; // سقف قائمة العملاء المحمّلة في الواجهة
const DAY_MS = 24 * 60 * 60 * 1000;

const sectionSpecs = [
  { type: 'food', category: 'وجبات', names: ['برجر لحم', 'شاورما فراخ', 'بيتزا مارجريتا', 'ساندوتش كبدة'] },
  { type: 'drink', category: 'مشروبات ساخنة', names: ['كابتشينو', 'لاتيه', 'قهوة تركي', 'شاي نعناع'] },
  { type: 'dessert', category: 'حلويات', names: ['تشيز كيك', 'كنافة نابلسية', 'بسبوسة', 'دونات شوكولاتة'] },
  { type: 'other', category: 'إضافات', names: ['صوص جبنة', 'بطاطس إضافية', 'خبز إضافي', 'مخلل'] }
];

const products = Array.from({ length: MENU_SIZE }, (_, i) => {
  const spec = sectionSpecs[i % sectionSpecs.length];
  const product = {
    id: `p${i + 1}`,
    name: `${pick(spec.names)} ${i + 1}`,
    category: spec.category,
    sellPrice: 15 + Math.floor(rand() * 185) + (i % 4) * 0.25,
    qty: Math.floor(rand() * 120),
    minQty: 5,
    unit: 'قطعة',
    barcode: `00${629100000000 + i}`,
    active: i % 37 !== 0,
    deleted: false
  };
  // كل خامس صنف بلا type (بيانات قديمة مستوردة): التصنيف يقع على
  // كلمات الفئة العربية في menuSectionOf، وهو المسار الأثقل.
  if (i % 5 !== 4) product.type = spec.type;
  if (i % 4 === 0) product.sizes = [{ name: 'وسط', price: product.sellPrice }, { name: 'كبير', price: product.sellPrice + 20 }];
  if (i % 6 === 0) product.modifiers = [{ name: 'سكر زيادة', price: 0 }, { name: 'حليب إضافي', price: 10 }];
  if (i % 5 === 0 && i > 0) product.recipe = [{ productId: `p${i}`, qty: 0.25 }, { productId: 'p1', qty: 0.1 }];
  return product;
});
const deletedProducts = Array.from({ length: 50 }, (_, i) => ({
  id: `gone${i + 1}`, name: `صنف قديم ${i + 1}`, category: 'وجبات',
  type: 'food', sellPrice: 40, qty: 0, active: false, deleted: true,
  deletedAt: Date.now() - i * DAY_MS
}));
const productCosts = products.map(p => ({ id: p.id, buyPrice: Math.round(p.sellPrice * 0.45 * 100) / 100 }));

const customers = Array.from({ length: CUSTOMER_COUNT }, (_, i) => ({
  id: `010${String(10000000 + i * 137).slice(0, 8)}`,
  name: `${pick(['أحمد', 'سارة', 'محمود', 'نور', 'خالد', 'منى'])} ${pick(['حسن', 'علي', 'إبراهيم', 'سعيد'])} ${i + 1}`,
  phone: `010${String(10000000 + i * 137).slice(0, 8)}`,
  points: Math.floor(rand() * 900),
  ordersCount: Math.floor(rand() * 60),
  totalSpent: Math.floor(rand() * 20000)
}));

// فترة التقرير: آخر 60 يومًا كما يحسبها periodReportRange في الواجهة.
const reportEndMs = MatgarUtils.cairoNextDayStartMs(Date.now());
const reportStartMs = MatgarUtils.cairoDayStartMs(reportEndMs - 60 * DAY_MS);

const shifts = Array.from({ length: 120 }, (_, i) => {
  const openedAt = reportStartMs + Math.floor(i / 2) * DAY_MS + (i % 2) * 8 * 60 * 60 * 1000;
  return {
    id: `sh${i + 1}`, shiftNo: i + 1, status: i === 119 ? 'open' : 'closed',
    openedAt, closedAt: i === 119 ? null : openedAt + 7 * 60 * 60 * 1000,
    openedById: `u${(i % 4) + 1}`, openedByName: `كاشير ${(i % 4) + 1}`,
    openingCash: 500, closingCash: 500 + Math.floor(rand() * 4000),
    expectedCash: 500 + Math.floor(rand() * 4000), cashDifference: Math.floor(rand() * 41) - 20,
    salesCount: 0, deleted: false
  };
});

const paymentMethods = ['نقدي', 'نقدي', 'بطاقة', 'محفظة', 'تقسيم'];
function makeSale(i, dateMs) {
  const itemCount = 2 + (i % 3); // 2–4 أصناف، متوسط 3
  const items = Array.from({ length: itemCount }, (_, k) => {
    const product = products[(i * 7 + k * 131) % MENU_SIZE];
    const qty = 1 + ((i + k) % 3);
    return {
      productId: product.id, name: product.name, qty,
      price: product.sellPrice, buyPrice: Math.round(product.sellPrice * 0.45 * 100) / 100,
      discount: (i + k) % 11 === 0 ? 5 : 0
    };
  });
  const subtotal = items.reduce((sum, item) => sum + item.qty * item.price - item.discount, 0);
  const discount = i % 9 === 0 ? 10 : 0;
  const tax = Math.round((subtotal - discount) * 0.14 * 100) / 100;
  const deliveryFee = i % 6 === 0 ? 25 : 0;
  const total = Math.round((subtotal - discount + tax + deliveryFee) * 100) / 100;
  const paymentMethod = paymentMethods[i % paymentMethods.length];
  const sale = {
    id: `s${i + 1}`, invoiceNo: i + 1, date: dateMs, total,
    subtotal: Math.round(subtotal * 100) / 100, discount, tax, deliveryFee,
    paymentMethod, returned: i % 33 === 32,
    shiftId: `sh${Math.min(120, Math.floor((dateMs - reportStartMs) / DAY_MS) * 2 + (i % 2) + 1)}`,
    cashierId: `u${(i % 4) + 1}`, cashierName: `كاشير ${(i % 4) + 1}`,
    kitchenStatus: i < 20 ? 'new' : 'done',
    customerId: i % 3 === 0 ? customers[i % CUSTOMER_COUNT].id : '',
    loyaltyPointsEarned: Math.floor(total / 50), loyaltyPointsRedeemed: i % 12 === 0 ? 20 : 0,
    items, deleted: false
  };
  if (paymentMethod === 'تقسيم') {
    const cash = Math.round(total * 0.5 * 100) / 100;
    const card = Math.round(total * 0.3 * 100) / 100;
    sale.paymentParts = [
      { method: 'نقدي', amount: cash },
      { method: 'بطاقة', amount: card },
      { method: 'محفظة', amount: Math.round((total - cash - card) * 100) / 100 }
    ];
    sale.cashReceived = cash + 50;
    sale.received = total + 50;
    sale.change = 50;
  } else {
    sale.received = paymentMethod === 'نقدي' ? Math.ceil(total / 50) * 50 : total;
    sale.change = Math.round((sale.received - total) * 100) / 100;
  }
  return sale;
}

const sales = Array.from({ length: INVOICE_COUNT }, (_, i) =>
  makeSale(i, reportStartMs + Math.floor((i / INVOICE_COUNT) * 59) * DAY_MS + (i % 12) * 3600000));
// فواتير إضافية أقدم (حتى 90 يومًا) لقياس تحميل الحالة عند سقفها
// الفعلي 3000، بينما يبقى تقرير الستين يومًا على 1000 كما هو محدد.
const olderSales = Array.from({ length: 2000 }, (_, i) =>
  makeSale(INVOICE_COUNT + i, reportStartMs - (1 + (i % 29)) * DAY_MS + (i % 12) * 3600000));
const expenses = Array.from({ length: 300 }, (_, i) => ({
  id: `e${i + 1}`, date: reportStartMs + (i % 60) * DAY_MS + 3600000,
  amount: 50 + Math.floor(rand() * 950),
  category: pick(['إيجار', 'كهرباء ومياه', 'خامات', 'صيانة', 'رواتب']),
  note: '', deleted: false, shiftId: `sh${(i % 120) + 1}`
}));

/* ---------------- Firestore وهمي في الذاكرة ----------------
   يدعم فقط ما يستعمله readState: where/orderBy/limit/limitToLast/doc/get.
   القيم Timestamp-like تُقارن بمللي ثانية؛ الحقل الغائب لا يطابق أي where
   (كما في Firestore)، فاستعلام date القديم لا يرى مستندات createdAt. */

function comparable(value) {
  if (value && typeof value.toMillis === 'function') return value.toMillis();
  return value;
}

function createFakeFirestore(collections) {
  function makeQuery(docs, filters = [], order = null, limitN = null, limitLastN = null) {
    const query = {
      where(field, op, value) {
        return makeQuery(docs, [...filters, { field, op, value }], order, limitN, limitLastN);
      },
      orderBy(field, direction = 'asc') {
        return makeQuery(docs, filters, { field, direction }, limitN, limitLastN);
      },
      limit(n) { return makeQuery(docs, filters, order, n, limitLastN); },
      limitToLast(n) { return makeQuery(docs, filters, order, limitN, n); },
      doc(id) {
        const found = docs.find(doc => doc.id === String(id));
        return {
          id: String(id),
          collection: name => makeQuery(collections[name] || []),
          async get() {
            return found
              ? { exists: true, id: found.id, data: () => found.data }
              : { exists: false, id: String(id), data: () => undefined };
          }
        };
      },
      async get() {
        let rows = docs.filter(doc => filters.every(({ field, op, value }) => {
          if (!(field in doc.data)) return false;
          const actual = comparable(doc.data[field]);
          const expected = comparable(value);
          if (op === '==') return actual === expected;
          if (op === '>=') return actual >= expected;
          if (op === '<') return actual < expected;
          if (op === 'in') return value.includes(actual);
          throw new Error(`fake firestore: op ${op} غير مدعوم`);
        }));
        if (order) {
          const sign = order.direction === 'desc' ? -1 : 1;
          rows = [...rows].sort((a, b) =>
            sign * (comparable(a.data[order.field]) - comparable(b.data[order.field])));
        }
        if (limitLastN !== null) rows = rows.slice(-limitLastN);
        else if (limitN !== null) rows = rows.slice(0, limitN);
        const snapshotDocs = rows.map(doc => ({ id: doc.id, data: () => doc.data }));
        return { docs: snapshotDocs, size: snapshotDocs.length, empty: snapshotDocs.length === 0 };
      }
    };
    return query;
  }
  const db = { collection: name => makeQuery(name === 'stores' ? [{ id: 'main', data: {} }] : (collections[name] || [])) };
  return {
    firestore: Object.assign(() => db, {
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms }) }
    })
  };
}

const asDocs = items => items.map(item => ({ id: String(item.id), data: item }));
const timestampOf = ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms });

// مستندات الحالة كما في النموذج الجديد: المبيعات والحركات بـ createdAt
// (Timestamp) بلا date عددي، وباقي المجموعات بأحجام سقوف الدخول المعتادة.
const stateCollections = {
  products: asDocs([...products, ...deletedProducts]),
  categories: asDocs(['وجبات', 'مشروبات ساخنة', 'حلويات', 'إضافات']
    .map((name, i) => ({ id: `cat${i + 1}`, name, deleted: false }))),
  settings: [{ id: 'main', data: { storeName: 'مطعم وكافيه العشري', taxRate: 14, invoiceCounter: INVOICE_COUNT + 1 } }],
  users: asDocs(Array.from({ length: 10 }, (_, i) => ({
    id: `u${i + 1}`, name: `مستخدم ${i + 1}`, role: i === 0 ? 'admin' : 'cashier', active: true, deleted: false
  }))),
  suppliers: asDocs(Array.from({ length: 50 }, (_, i) => ({ id: `sup${i + 1}`, name: `مورد ${i + 1}`, deleted: false }))),
  parkedOrders: asDocs(Array.from({ length: 200 }, (_, i) => ({
    id: `park${i + 1}`, createdById: 'u2', createdAt: timestampOf(Date.now() - i * 3600000),
    items: [{ productId: 'p1', qty: 1 }], deleted: false
  }))),
  expenses: asDocs(expenses),
  shifts: asDocs(shifts),
  productCosts: asDocs(productCosts),
  purchaseOrders: asDocs(Array.from({ length: 200 }, (_, i) => ({
    id: `po${i + 1}`, createdAt: timestampOf(Date.now() - i * DAY_MS),
    status: 'received', items: [{ productId: `p${(i % MENU_SIZE) + 1}`, qty: 10, unitCost: 30 }], deleted: false
  }))),
  stockCounts: asDocs(Array.from({ length: 100 }, (_, i) => ({
    id: `count${i + 1}`, createdAt: timestampOf(Date.now() - i * 7 * DAY_MS),
    status: 'confirmed', lines: [{ productId: 'p1', counted: 10 }], deleted: false
  }))),
  sales: [...sales, ...olderSales].map(sale => {
    const { date, ...rest } = sale;
    return { id: sale.id, data: { ...rest, createdAt: timestampOf(date) } };
  }),
  stockMoves: asDocs(Array.from({ length: 6000 }, (_, i) => ({
    id: `mv${i + 1}`, productId: `p${(i % MENU_SIZE) + 1}`, type: i % 3 === 0 ? 'in' : 'out',
    qty: 1 + (i % 5), reason: 'بيع', createdAt: timestampOf(reportStartMs - (i % 30) * DAY_MS + (i % 60) * 3600000)
  })))
};

const { MatgarCollections } = loadWindow('src/collections-repository.js', {
  firebase: createFakeFirestore(stateCollections)
});

/* ---------------- 1) تحميل/تهيئة حالة عند سقف الواجهة ---------------- */

test('كفاءة: تحميل حالة 3000 فاتورة (سقف الواجهة، readState فوق Firestore وهمي)', async () => {
  let state = null;
  const measured = await measureAsync(async () => {
    state = await MatgarCollections.readState({ id: 'u1', role: 'admin' });
  }, { samples: 7, warmup: 1 });
  assert.equal(state.sales.length, 3000);
  assert.equal(state.products.length, MENU_SIZE);
  assert.equal(state.deletedProducts.length, deletedProducts.length);
  // المرحلة 3-8: الدخول لا يجلب الحركات (0 قراءة زائدة)؛ أول فتح
  // لشاشة المخزون يجلبها كاملة عبر fetchMovesWindow.
  assert.equal(state.moves.length, 0);
  assert.equal(state.movesLoaded, false);
  const lazyMoves = await MatgarCollections.fetchMovesWindow();
  assert.equal(lazyMoves.length, 6000);
  assert.ok(state.sales.every(sale => Number(sale.date) > 0), 'كل فاتورة مؤرخة بعد التطبيع');
  record('تحميل/تهيئة الحالة readState',
    '3000 فاتورة + 1000 صنف + باقي المجموعات بسقوفها (بلا حركات عند الدخول)',
    measured, 2000);
});

/* ---------------- 2) حساب بيع واحد: سلة + تقسيم ---------------- */

test('كفاءة: حساب بيع واحد (24 صنفًا، تقسيم دفع، توصيل)', () => {
  const lines = Array.from({ length: 24 }, (_, i) => ({
    productId: products[i * 41].id,
    price: products[i * 41].sellPrice,
    qty: (i % 4) + 1,
    discount: i % 5 === 0 ? 5 : 0
  }));
  const base = {
    lines, discount: 30, taxRate: 14, deliveryFee: 25,
    walletBalance: 10000
  };
  // أجزاء التقسيم تُشتق من الإجمالي الحقيقي حتى يطابق مجموعها بالقرش.
  const probe = MatgarSales.calculateSale(base);
  const cash = Math.round(probe.total * 0.4 * 100) / 100;
  const card = Math.round(probe.total * 0.35 * 100) / 100;
  const input = {
    ...base, paymentMethod: 'تقسيم', cashReceived: cash + 100,
    // دفعة ب (3): جزء المحفظة يحتاج تأكيد الرصيد الصريح
    // حتى يُقبل في التحقق.
    walletBalanceVerified: true,
    paymentParts: [
      { method: 'نقدي', amount: cash },
      { method: 'بطاقة', amount: card },
      { method: 'محفظة', amount: Math.round((probe.total - cash - card) * 100) / 100 }
    ]
  };
  let sale = null;
  const measured = measureSync(() => {
    sale = MatgarSales.calculateSale(input);
    MatgarSales.validatePayment(sale);
  }, { samples: 21, batch: 200, warmup: 3 });
  assert.equal(sale.paymentMethod, 'تقسيم');
  assert.equal(sale.partsRemaining, 0);
  assert.equal('loyaltyDiscount' in sale, false);
  assert.equal(sale.change, 100);
  record('حساب بيع واحد calculateSale+validate', 'سلة 24 صنفًا + تقسيم ثلاثي',
    measured, 5);
});

/* ---------------- 3) تقرير فترة 60 يومًا على 1000 فاتورة ---------------- */

test('كفاءة: تقرير فترة 60 يومًا (المسار المخزّن مؤقتًا، كاش بارد)', () => {
  const input = {
    sales, expenses, shifts, products, deletedProducts, productCosts,
    startMs: reportStartMs, endMs: reportEndMs,
    previousStartMs: reportStartMs - 60 * DAY_MS, previousEndMs: reportStartMs
  };
  let report = null;
  // كاش جديد كل عينة = أسوأ حالة (بصمة + حساب كامل) كما عند أول رسم.
  const measured = measureSync(() => {
    report = MatgarUtils.storePeriodReportCached(new Map(), input);
  }, { samples: 11, batch: 1, warmup: 1 });
  assert.equal(report.days, 60);
  assert.equal(report.daily.length, 60);
  assert.equal(report.totals.invoiceCount, sales.filter(s => !s.returned).length);
  assert.ok(report.totals.revenue > 0 && report.items.length >= MENU_SIZE);
  record('تقرير فترة storePeriodReportCached (بارد)',
    '60 يومًا × 1000 فاتورة + 300 مصروف + 120 وردية + منيو 1000',
    measured, 1000);
});

/* ---------------- 4) بحث صنف/عميل في منيو كبير ---------------- */

// rebuildProductIndex/searchProducts كما هي من src/app.js (ليستا وحدة نقية).
function loadProductSearch() {
  const app = source('src/app.js');
  const start = app.indexOf('function rebuildProductIndex()');
  const end = app.indexOf('function scheduleRender()');
  assert.ok(start >= 0 && end > start, 'تعذر استخراج بحث الأصناف من src/app.js');
  const context = {
    window: {}, console,
    __products: products, __utils: MatgarUtils
  };
  vm.createContext(context);
  vm.runInContext(`
    const MatgarUtils = __utils;
    const state = { products: __products };
    let productIndex = { source: null, all: [], active: [], byId: new Map(), names: [] };
    ${app.slice(start, end)}
    globalThis.__searchProducts = searchProducts;
    globalThis.__rebuildProductIndex = rebuildProductIndex;
  `, context);
  return context;
}

test('كفاءة: بحث صنف وعميل (منيو 1000، عملاء 500)', () => {
  const search = loadProductSearch();
  // بناء الفهرس مرة عند أول بحث بعد تغيّر المنيو — يُقاس منفصلًا عن البحث.
  const indexMeasured = measureSync(() => {
    // مرجع مصفوفة جديد كل مرة يجبر إعادة البناء الكاملة.
    search.__products = products.slice();
    vm.runInContext('state.products = __products; rebuildProductIndex();', search);
  }, { samples: 21, batch: 5, warmup: 2 });
  record('بناء فهرس بحث الأصناف rebuildProductIndex', 'منيو 1000 صنف',
    indexMeasured, 50);

  const lateProduct = products[MENU_SIZE - 2]; // الأخير مخفي (active:false) وبحث البيع يستبعده الآن
  const lateCustomer = customers[CUSTOMER_COUNT - 1];
  let productHits = null;
  let customerHits = null;
  const measured = measureSync(() => {
    // أسوأ حالة واقعية: مطابقة في آخر القائمة + باركود بأصفار بادئة،
    // بلا limit كما يناديها الكاشير فتُمسح القائمة كلها.
    productHits = search.__searchProducts(lateProduct.name);
    const barcodeHits = search.__searchProducts(lateProduct.barcode);
    assert.equal(barcodeHits.length, 1);
    // نفس محمول فلتر العملاء في renderCustomers (src/app.js) حرفيًا.
    const term = lateCustomer.phone.slice(-6);
    const phoneTerm = MatgarUtils.normalizeCustomerPhone(term);
    customerHits = customers.filter(c => String(c.name || '').includes(term)
      || String(c.phone || c.id).includes(phoneTerm || term));
  }, { samples: 21, batch: 50, warmup: 2 });
  assert.equal(productHits.length, 1);
  assert.equal(productHits[0].id, lateProduct.id);
  assert.ok(customerHits.some(c => c.id === lateCustomer.id));
  record('بحث صنف (اسم+باركود) وعميل (تليفون)', 'منيو 1000 + 500 عميل، مطابقة أخيرة',
    measured, 50);
});

/* ---------------- 5) أقسام المنيو الجديدة على منيو كبير ---------------- */

test('كفاءة: تجميع أقسام المنيو أكل/مشروبات/حلويات/أخرى', () => {
  let groups = null;
  let drinksCount = 0;
  const measured = measureSync(() => {
    // ما تفعله شاشة الكاشير: عدّادات التبويبات + فلتر قسم + تجميع الكل
    // بعناوينه. التجميع هنا على المنيو كله (1000) لا على شريحة العرض
    // الأولى (60) — حد أعلى متعمد.
    const counts = new Map();
    for (const product of products) {
      const section = MatgarUtils.menuSectionOf(product);
      counts.set(section, (counts.get(section) || 0) + 1);
    }
    drinksCount = products.filter(p => MatgarUtils.menuSectionOf(p) === 'drinks').length;
    groups = MatgarUtils.groupMenuBySection(products);
    assert.equal(counts.get('drinks'), drinksCount);
  }, { samples: 21, batch: 20, warmup: 2 });
  assert.equal(groups.map(g => g.key).join(','), 'food,drinks,desserts,other');
  assert.equal(groups.reduce((sum, g) => sum + g.items.length, 0), MENU_SIZE);
  assert.ok(drinksCount > 0);
  record('أقسام المنيو menuSectionOf+groupMenuBySection',
    'منيو 1000 صنف (خُمسه بلا type: تصنيف بالفئة)', measured, 50);
});

/* ---------------- 6) توليد إيصال حراري ---------------- */

test('كفاءة: توليد إيصال حراري تاريخي 80مم (24 صنفًا، تقسيم وخصم نقاط وتوصيل)', () => {
  const items = Array.from({ length: 24 }, (_, i) => ({
    name: products[i * 41].name, qty: (i % 3) + 1,
    price: products[i * 41].sellPrice, discount: i % 5 === 0 ? 5 : 0
  }));
  const subtotal = items.reduce((sum, item) => sum + item.qty * item.price - item.discount, 0);
  const sale = {
    invoiceNo: 1001, date: Date.now(), cashierName: 'كاشير 1', items,
    subtotal, discount: 30, loyaltyDiscount: 100,
    tax: Math.round((subtotal - 130) * 0.14 * 100) / 100, deliveryFee: 25,
    customerName: 'أحمد حسن', customerPhone: '01012345678',
    customerAddress: 'شارع الجمهورية، بجوار الصيدلية',
    restaurantOrder: { orderType: 'delivery' },
    loyaltyPointsRedeemed: 200, loyaltyPointsEarned: 18, loyaltyBalanceAfter: 640,
    customerId: customers[0].id
  };
  sale.total = Math.round((subtotal - 130 + sale.tax + 25) * 100) / 100;
  const cash = Math.round(sale.total * 0.4 * 100) / 100;
  const card = Math.round(sale.total * 0.35 * 100) / 100;
  sale.paymentMethod = 'تقسيم';
  sale.paymentParts = [
    { method: 'نقدي', amount: cash },
    { method: 'بطاقة', amount: card },
    { method: 'محفظة', amount: Math.round((sale.total - cash - card) * 100) / 100 }
  ];
  sale.cashReceived = cash + 100;
  sale.received = sale.total + 100;
  sale.change = 100;

  let html = '';
  const measured = measureSync(() => {
    html = MatgarPrint.receiptDocument(sale, {
      storeName: 'مطعم وكافيه العشري', settings: { printPaperWidth: 80 }
    });
  }, { samples: 21, batch: 20, warmup: 2 });
  assert.ok(html.includes('فاتورة رقم #1001') && html.includes('تقسيم'));
  assert.ok(html.length > 2000, `إيصال قصير على غير المتوقع: ${html.length} حرفًا`);
  record('إيصال حراري receiptDocument', '24 صنفًا، 80مم، تقسيم+خصم تاريخي+توصيل',
    measured, 50);
});

test('ملخص الكفاءة: كل المسارات تحت سقوفها', () => {
  assert.equal(results.length, 7);
  console.log('[efficiency] summary');
  for (const row of results) console.log('[efficiency] row', JSON.stringify(row));
  assert.ok(results.every(row => row.ناجح));
});
