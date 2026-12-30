// دفعة التنظيف والاختصار (SW v57 محليًا): الكود الميت المحذوف لا
// يرجع، التوثيق ثلاثة ملفات حية، والتطبيع على بيانات قديمة ناقصة/
// خاطئة النوع في كل مجموعة ثم إعادة تشغيل بلا كتابة (idempotent).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const Schema = require(path.join(root, 'src/data-schema.js'));

test('لا بقايا للميت المحذوف ولا وثائق منتهية', () => {
  assert.doesNotMatch(read('firestore.rules'), /function createdOnly/);
  assert.doesNotMatch(read('style.css'), /topbar-logo-fallback/);
  assert.doesNotMatch(read('src/cashier.js'), /saleItemName/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'docs')).sort(),
    ['DATA-SCHEMA.md', 'DESIGN.md', 'LEGACY-DATA-CLEANUP.md', 'OFFLINE-SYNC.md', 'PLATFORM-MAP.md', 'PRE-PUSH-GATE.md', 'SECURITY-LIMITS.md']);
  assert.match(read('sw.js'), /matgar-elashry-shell-v115/);
});

test('التكرار الموحّد: مساعد واحد لكل نمط', () => {
  const collections = read('src/collections-repository.js');
  assert.equal((collections.match(/snapshot\.docs\.map/g) || []).length, 3,
    'docsFromSnapshot + withDate×2 فقط (v59: listCustomers يستخدم مساعدًا موحدًا)');
  const app = read('src/app.js');
  assert.equal((app.match(/#periodReportChips \.chip/g) || []).length, 1);
  assert.equal((app.match(/clearPeriodChips\(\);/g) || []).length, 5);
  const shared = read('src/shared-utils.js');
  assert.equal((shared.match(/٠-٩/g) || []).length, 1, 'تحويل الأرقام العربية في مكان واحد');
});

test('أرقام عربية وباركود وتليفون بعد التوحيد (بيانات قديمة)', () => {
  const context = { window: {} };
  vm.createContext(context);
  vm.runInContext(read('src/shared-utils.js'), context);
  const U = context.window.MatgarUtils;
  assert.equal(U.normalizeBarcode('٠٠١٢٣٤'), '001234');
  assert.equal(U.normalizeCustomerPhone('٠١٠٠١٢٣٤٥٦٧'), '01001234567');
  assert.equal(U.importNumber('١٢٥٫٥'), 125.5);
  assert.equal(U.normalizeWhatsappNumber('٠١٠٠١٢٣٤٥٦٧'), '201001234567');
});

test('تطبيع كل المجموعات: ناقص وخاطئ النوع وكسري ونصي، ثم ثبات', () => {
  const legacy = {
    products: [{ id: 'p1', qty: '٣', sellPrice: '١٠٫٥' }],
    categories: [{ id: 'c1' }],
    suppliers: [{ id: 's1', phone: 123 }],
    productCosts: [{ id: 'p1', buyPrice: '2.5' }],
    customers: [{ id: '01001234567', ordersCount: 2.9, totalSpent: '50' }],
    users: [{ id: 'u1', password: 'x' }],
    shifts: [{ id: 'sh1', salesCount: '4', totalSales: '100', cashDifference: '-5' }],
    sales: [{ id: 'a1', invoiceNo: '7', items: [{ name: 'شاي', qty: '1', price: '10' }], total: '10', date: '1700000000000' }],
    expenses: [{ id: 'e1', amount: '30', date: 1700000000000 }],
    parkedOrders: [{ id: 'pk1', items: [] }],
    purchaseOrders: [{ id: 'po1', items: [{ productId: 'p1', qty: '2', unitCost: '3' }] }],
    stockCounts: [{ id: 'sc1', lines: [{ productId: 'p1', countedQty: '5' }] }],
    invoiceCounters: [{ id: 'main', nextInvoiceNo: '8' }]
  };
  const ctx = { now: 1766000000000, adminUid: 'admin1' };
  const first = Schema.normalizeAll(structuredClone(legacy), ctx);
  assert.ok(first.patches.length > 0, 'سجلات قديمة تحتاج رقعًا فعلًا');
  // طبّق الرقع ثم أعد التشغيل: لا كتابة ثانية
  const healed = structuredClone(legacy);
  for (const { collection, id, patch } of first.patches) {
    const doc = healed[collection].find(d => d.id === id);
    for (const [field, value] of Object.entries(patch)) {
      if (value === Schema.DELETE_FIELD) delete doc[field];
      else doc[field] = value;
    }
  }
  const second = Schema.normalizeAll(healed, ctx);
  assert.deepEqual(second.patches, [], 'إعادة التطبيع بلا رقع');
  const product = healed.products[0];
  assert.equal(product.qty, 3);
  assert.equal(product.sellPrice, 10.5);
  assert.equal(healed.users[0].role, undefined, 'دور غائب لا يُختم «كاشير» بصمت — يبقى غائبًا ويُبلَّغ');
  assert.ok(first.report.collections.users.unfixable.some(u => u.id === 'u1' && /دور/.test(u.reason)),
    'دور غائب يُبلَّغ في unfixable ليُحدَّد صراحةً');
  // دفعة 3 (29): مستخدم بلا Auth يُبقي كلمة مروره (اعتماده
  // الوحيد) ويُبلَّغ — حذفها يقفل دخوله نهائيًا.
  assert.equal('password' in healed.users[0], true);
  assert.ok(first.report.collections.users.unfixable.some(u => u.id === 'u1' && /Auth/.test(u.reason)),
    'بلا Auth يُبلَّغ في unfixable');
  assert.equal(healed.sales[0].total, 10, 'المبلغ الحقيقي لا يتغير');
});
