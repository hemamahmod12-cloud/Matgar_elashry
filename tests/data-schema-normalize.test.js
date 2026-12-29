// سجل واحد محترف: تطبيع شامل على بيانات قديمة مخلوطة (ناقصة
// وخاطئة النوع) أولًا — لا حذف، لا تغيير مبلغ/كمية حقيقية،
// إعادة تشغيل بلا كتابة، وما لا يُصلح دون اختراع يُبلَّغ ويُترك.
// مرايا دوال قواعد Firestore تثبت أن ناتج التطبيع يمر بها.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const Schema = require(path.join(root, 'src/data-schema.js'));

const NOW = 1766000000000;
const legacy = {
  products: [
    { id: 'p1', name: 'قهوة تركي', qty: '10', sellPrice: '25.50', barcode: 1002, active: 'yes' },
    { id: 'p2', qty: -3, category: null, sizes: 'كبير', recipe: [{ productId: 'p1', qty: '0.5' }, { productId: 'p1', qty: 0.5 }] },
    { id: 'p3', name: 'صنف محذوف', qty: 5, sellPrice: 10, deleted: true },
    { id: 'p4', name: 'س'.repeat(250), qty: 2000000, sellPrice: 'abc', buyPrice: '30' }
  ],
  categories: [{ id: 'drinks' }, { id: 'food', name: 'أكل', deleted: 'false' }],
  suppliers: [{ id: 'sup1' }],
  productCosts: [{ id: 'p1', buyPrice: '8.25' }],
  customers: [
    { id: '01001234567', name: 'ع'.repeat(150), points: '12.9', ordersCount: 3.7, totalSpent: '500.25' },
    { id: '01009998877', name: 'سارة', phone: 'wrong', address: 'العنوان', points: -5, ordersCount: 2, totalSpent: 100, lastSaleId: 'a1', createdBy: 'u1', updatedBy: 'u1', createdAt: { seconds: 1700000000 }, updatedAt: { seconds: 1700001000 } },
    { id: '01007776655', name: 'عميل بلا نقاط', ordersCount: 1, totalSpent: 50 }
  ],
  users: [
    { id: 'admin1', username: 'manager1', role: 'admin', passwordHash: 'x' },
    { id: 'u2', name: 'كاشير قديم' },
    { id: 'u3', name: 'موقوف', username: 'stopped', role: 'cashier', active: false, deleted: false }
  ],
  shifts: [
    { id: 's1', status: 'open', totalSales: '1000.50', cashSales: '800', salesCount: 3.7, openingCash: '200' },
    { id: 's2', shiftNo: '5', status: 'closed', openedAt: '1700000000000', openedById: 42, openingCash: -10, closingCash: '450', cashDifference: '-5.25' },
    { id: 's3', shiftNo: 6, status: 'weird', openedAt: 1700002000000, openedById: 'u2', openingCash: 100, deleted: false }
  ],
  sales: [
    { id: 'a1', invoiceNo: '1005', cashierId: 7, items: [{ name: 'قهوة', qty: '2', price: '25.50' }], subtotal: '51', discount: 0, tax: 0, total: '51', paymentMethod: 'نقدي', received: '100', change: '49', date: 1700000000000 },
    { id: 'a2', invoiceNo: 1006, cashierId: 'u2', items: [{ name: 'برجر', qty: 1, price: 110 }], total: 110, paymentMethod: 'كاش', returned: 'false', createdAt: { seconds: 1700003000 }, kitchenStatus: 'done', customerName: 'ن'.repeat(120) },
    { id: 'a3', items: [], total: 0 }
  ],
  expenses: [
    { id: 'e1', amount: '75.50', title: 'غاز', date: '1700000000000' },
    { id: 'e2', amount: -50 },
    { id: 'e3', title: 'بلا مبلغ ولا تاريخ' }
  ],
  parkedOrders: [{ id: 'pk1', items: [{ name: 'شاي', qty: '1', price: '15' }], total: '15' }],
  purchaseOrders: [
    { id: 'po1', items: [{ name: 'بن', qty: '5', unitCost: '100' }], status: 'sent', totalCost: '500' },
    { id: 'po2', items: [], status: 'x' }
  ],
  stockCounts: [
    { id: 'sc1', status: 'confirmed', lines: [{ name: 'بن', systemQty: '10', countedQty: '9.5' }] },
    { id: 'sc2', lines: [] }
  ],
  invoiceCounters: [{ id: 'main', nextInvoiceNo: '1002' }]
};

const applyPatch = (doc, patch) => {
  const out = { ...doc };
  Object.entries(patch).forEach(([field, value]) => {
    if (value === Schema.DELETE_FIELD) delete out[field];
    else out[field] = value;
  });
  return out;
};
const applyAll = (docs, patches) => {
  const out = {};
  Object.entries(docs).forEach(([name, list]) => {
    out[name] = list.map(doc => {
      const entry = patches.find(p => p.collection === name && p.id === String(doc.id));
      return entry ? applyPatch(doc, entry.patch) : doc;
    });
  });
  return out;
};

const { report, patches } = Schema.normalizeAll(legacy, { now: NOW, adminUid: 'admin1' });
const normalized = applyAll(legacy, patches);
const byId = (name, id) => normalized[name].find(doc => String(doc.id) === id);

// لا حذف: نفس عدد السجلات في كل مجموعة.
Object.entries(legacy).forEach(([name, list]) => {
  assert.equal(normalized[name].length, list.length, `${name}: لا سجل يُحذف`);
  assert.equal(report.collections[name].total, list.length);
});

// مبالغ وكميات حقيقية لا تتغير: النصي يصبح رقمًا بنفس القيمة.
assert.equal(byId('products', 'p1').qty, 10);
assert.equal(byId('products', 'p1').sellPrice, 25.5);
assert.equal(byId('products', 'p1').barcode, '1002');
assert.equal(byId('productCosts', 'p1').buyPrice, 8.25);
assert.equal(byId('customers', '01001234567').totalSpent, 500.25);
assert.equal(byId('shifts', 's1').totalSales, 1000.5);
assert.equal(byId('shifts', 's1').openingCash, 200);
assert.equal(byId('shifts', 's2').cashDifference, -5.25, 'فارق الدرج السالب قيمة حقيقية لا تُمس');
assert.equal(byId('sales', 'a1').total, 51);
assert.equal(byId('sales', 'a1').items[0].qty, 2);
assert.equal(byId('expenses', 'e1').amount, 75.5);
assert.equal(byId('purchaseOrders', 'po1').totalCost, 500);

// الحقول الناقصة تُكمل بالافتراضي الموثق.
assert.equal(byId('products', 'p1').deleted, false);
assert.equal(byId('products', 'p1').active, false, 'قيمة منطقية مجهولة تذهب للاتجاه الآمن لا تنقلب نشطًا');
assert.equal(byId('products', 'p2').name, 'صنف بدون اسم');
assert.equal(byId('products', 'p2').needsPrice, true, 'بلا سعر لا يُباع مجانًا');
assert.deepEqual(byId('products', 'p2').recipe, [{ productId: 'p1', qty: 1 }], 'وصفة مدمجة التكرار');
assert.equal(byId('products', 'p3').deleted, true, 'المحذوف يبقى محذوفًا');
assert.equal(byId('users', 'admin1').active, true);
assert.equal(byId('users', 'admin1').name, 'manager1');
// دفعة 3 (29): مستخدم قديم بلا Auth يُبقي هاشه ويُبلَّغ
// unfixable — حذفه يقفل دخوله نهائيًا.
assert.ok('passwordHash' in byId('users', 'admin1'), 'بلا Auth يُبقي الهاش');
assert.ok(report.collections.users.unfixable.some(e => e.id === 'admin1'), 'بلا Auth يُبلَّغ في unfixable');
assert.equal(byId('users', 'u2').role, undefined, 'دور غائب لا يُختم «كاشير» بصمت — يبقى غائبًا ويُبلَّغ ليحدّده المدير صراحةً');
assert.equal(byId('users', 'u3').active, false, 'الإيقاف الصريح يبقى');
assert.equal(byId('customers', '01009998877').phone, '01009998877', 'الهاتف يساوي المعرّف');
assert.equal(byId('customers', '01001234567').points, 12, 'نقاط تاريخية كسرية تُقرّب لأسفل');
assert.equal(byId('customers', '01009998877').points, 0, 'نقاط تاريخية سالبة تُظبط ولا تُحذف');
assert.ok(!('points' in byId('customers', '01007776655')), 'عميل بلا نقاط يبقى بلا حقل نقاط');
assert.equal(byId('shifts', 's1').salesCount, 3);
assert.ok(!('loyaltyPointsEarned' in byId('shifts', 's1')), 'وردية بلا عدّاد نقاط مكتسبة تبقى بدونه');
assert.ok(!('loyaltyPointsRedeemed' in byId('shifts', 's1')), 'وردية بلا عدّاد نقاط مستبدلة تبقى بدونه');
assert.ok(byId('shifts', 's1').shiftNo > 6, 'رقم وردية ناقص يُسند فوق أعلى موجود');
assert.equal(byId('shifts', 's3').status, 'closed', 'حالة وردية مجهولة تُغلق بالاتجاه الآمن وتُبلَّغ');
assert.equal(byId('sales', 'a1').returned, false);
assert.equal(byId('sales', 'a1').createdAt, 1700000000000, 'createdAt يُكمل من date لا من اليوم');
assert.equal(byId('sales', 'a2').date, 1700003000000, 'date يُكمل من createdAt');
assert.equal(byId('sales', 'a2').kitchenStatus, 'served', 'حالة مطبخ مجهولة تُغلق لا تُفتح');
assert.ok(!('kitchenStatus' in byId('sales', 'a1')), 'حالة غائبة على فاتورة تاريخية تبقى غائبة');
assert.equal(byId('invoiceCounters', 'main').nextInvoiceNo, 1007, 'العدّاد يُرفع فوق أعلى فاتورة');

// ما لا يُصلح دون اختراع يبقى ويُبلَّغ.
assert.equal(byId('expenses', 'e2').amount, -50);
assert.ok(report.collections.expenses.unfixable.some(u => u.id === 'e2'));
assert.ok(report.collections.purchaseOrders.unfixable.some(u => u.id === 'po2'));
assert.ok(report.collections.stockCounts.unfixable.some(u => u.id === 'sc2'));
assert.ok(report.collections.sales.unfixable.some(u => u.id === 'a3'));
assert.ok(report.collections.users.unfixable.some(u => u.id === 'u2'));
assert.ok(report.collections.products.unfixable.some(u => u.id === 'p4'), 'تعارض تكلفة يُبلَّغ');

// إعادة التشغيل: صفر كتابة (idempotent).
const second = Schema.normalizeAll(normalized, { now: NOW + 1000, adminUid: 'admin1' });
assert.equal(second.report.totalChanged, 0,
  `تشغيل ثانٍ يجب ألا يكتب: ${JSON.stringify(second.patches.map(p => p.collection + '/' + p.id + ':' + p.fields))}`);

// مرايا قواعد Firestore: ناتج التطبيع يمر بدوال valid* نفسها.
const money = v => typeof v === 'number' && v >= 0 && v <= 100000000;
const validProduct = d => ['name', 'qty', 'sellPrice', 'deleted'].every(k => k in d)
  && typeof d.name === 'string' && d.name.length > 0 && d.name.length <= 200
  && typeof d.qty === 'number' && d.qty >= 0 && d.qty <= 1000000
  && money(d.sellPrice) && typeof d.deleted === 'boolean'
  && (!('active' in d) || typeof d.active === 'boolean')
  && (!('category' in d) || typeof d.category === 'string')
  && (!('barcode' in d) || typeof d.barcode === 'string')
  && (!('sizes' in d) || Array.isArray(d.sizes))
  && (!('modifiers' in d) || Array.isArray(d.modifiers))
  && (!('recipe' in d) || (Array.isArray(d.recipe) && d.recipe.length <= 50));
normalized.products.forEach(d => assert.ok(validProduct(d), `منتج ${d.id} يمر بـ validProduct`));
const validUser = d => ['name', 'username', 'role', 'active'].every(k => k in d)
  && typeof d.name === 'string' && d.name.length > 0 && d.name.length <= 100
  && typeof d.username === 'string' && d.username.length > 0 && d.username.length <= 100
  && ['admin', 'cashier'].includes(d.role) && typeof d.active === 'boolean';
normalized.users.forEach(d => {
  if (d.id === 'u2') {
    // دور غائب لا يُختم بصمت: لا يمر بـ validUser عمدًا، ويُبلَّغ
    // في unfixable ليحدّده المدير صراحةً بدل منحه صلاحية موهومة.
    assert.ok(!validUser(d), 'مستخدم بلا دور لا يمر بـ validUser حتى يُحدَّد دوره');
    return;
  }
  assert.ok(validUser(d), `مستخدم ${d.id} يمر بـ validUser`);
});
const validCustomer = (d, id) => ['name', 'phone', 'address', 'ordersCount',
  'totalSpent', 'lastSaleId', 'createdAt', 'createdBy', 'updatedAt', 'updatedBy'].every(k => k in d)
  && typeof d.name === 'string' && d.name.length <= 100 && d.phone === id
  && typeof d.address === 'string' && d.address.length <= 300
  && (!('points' in d) || (Number.isInteger(d.points) && d.points >= 0))
  && Number.isInteger(d.ordersCount) && d.ordersCount >= 0
  && money(d.totalSpent) && typeof d.lastSaleId === 'string'
  && typeof d.createdBy === 'string' && typeof d.updatedBy === 'string';
normalized.customers.forEach(d => assert.ok(validCustomer(d, d.id), `عميل ${d.id} يمر بـ validCustomer`));
const validShift = d => ['shiftNo', 'status', 'openedAt', 'openedById', 'openingCash', 'deleted']
  .every(k => k in d)
  && Number.isInteger(d.shiftNo) && d.shiftNo >= 1
  && ['open', 'closed'].includes(d.status)
  && typeof d.openedAt === 'number' && typeof d.openedById === 'string'
  && money(d.openingCash) && typeof d.deleted === 'boolean';
normalized.shifts.forEach(d => assert.ok(validShift(d), `وردية ${d.id} تمر بـ validShift`));
const validPurchaseOrder = d => ['supplierName', 'items', 'status', 'totalCost', 'deleted']
  .every(k => k in d)
  && typeof d.supplierName === 'string' && d.supplierName.length > 0 && d.supplierName.length <= 200
  && Array.isArray(d.items) && d.items.length > 0 && d.items.length <= 200
  && ['draft', 'sent', 'partial', 'received'].includes(d.status)
  && money(d.totalCost) && typeof d.deleted === 'boolean';
assert.ok(validPurchaseOrder(byId('purchaseOrders', 'po1')));
const validStockCount = d => ['status', 'lines', 'deleted'].every(k => k in d)
  && ['draft', 'confirmed'].includes(d.status)
  && Array.isArray(d.lines) && d.lines.length > 0 && d.lines.length <= 500
  && typeof d.deleted === 'boolean';
assert.ok(validStockCount(byId('stockCounts', 'sc1')));

// إنشاء جديد يمر بالمخطط فلا يولد ناقصًا.
const newProduct = Schema.withDefaults('products', { id: 'new1', name: 'عصير', qty: '5', sellPrice: '40' });
assert.ok(validProduct(newProduct));
assert.equal(newProduct.deleted, false);
assert.equal(newProduct.active, true);
const newUser = Schema.withDefaults('users', { id: 'new2', username: 'ahmed', role: 'cashier' });
assert.ok(validUser(newUser));
const newCustomer = Schema.withDefaults('customers', { id: '01000000000', name: 'جديد' });
assert.ok(validCustomer(newCustomer, '01000000000'));
assert.ok(!('points' in newCustomer), 'عميل جديد بلا حقل نقاط');
const newShift = Schema.withDefaults('shifts', { id: 'new-shift', openedById: 'u1' });
assert.ok(!('loyaltyPointsEarned' in newShift), 'وردية جديدة بلا عدّاد نقاط مكتسبة');
assert.ok(!('loyaltyPointsRedeemed' in newShift), 'وردية جديدة بلا عدّاد نقاط مستبدلة');

// بيع/إغلاق/تقارير على البيانات المطبَّعة: مجاميع الوردية أرقام
// قابلة للجمع، وإجمالي الفواتير محفوظ كما كان.
const shift = byId('shifts', 's1');
assert.equal(shift.totalSales + 51, 1051.5, 'مجموع وردية مطبَّع يقبل إضافة بيع جديد');
const salesTotal = normalized.sales.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
assert.equal(salesTotal, 161, 'إجمالي الفواتير لم يتغير بالتطبيع');

// ربط الواجهة والمستودع والتوثيق.
const app = read('src/app.js');
const repo = read('src/collections-repository.js');
const indexHtml = read('index.html');
const sw = read('sw.js');
assert.match(app, /normalizeRecordsBtn/, 'زر التطبيع في الإعدادات');
assert.match(app, /downloadBackupJsonFile\(backup\)[\s\S]{0,400}normalizeAllRecords/,
  'نسخة JSON تُنزَّل قبل التنفيذ');
assert.match(repo, /async function normalizeAllRecords/, 'دالة التطبيع في المستودع');
assert.match(repo, /normalizeAllRecords\s*\n?\s*\}\);/, 'مصدَّرة من المستودع');
assert.match(repo, /schemaVersion: global\.MatgarSchema\.SCHEMA_VERSION/, 'ختم إصدار المخطط');
assert.match(repo, /withDefaults\(schemaName/, 'إنشاء/حفظ يمر بالمخطط في entryFor');
assert.match(indexHtml, /src\/data-schema\.min\.js/, 'وحدة المخطط محملة في الصفحة');
assert.match(sw, /matgar-elashry-shell-v108/);
assert.match(sw, /data-schema\.min\.js/, 'وحدة المخطط في كاش العمل دون إنترنت');
assert.ok(fs.existsSync(path.join(root, 'docs/DATA-SCHEMA.md')), 'توثيق المخطط موجود');

console.log('data-schema-normalize: كل التأكيدات ناجحة');
