/* إصلاحات المراجعة الحية 2026-12-20 فوق v60 (كاش v61):
   (أ) المنيو كله «أكل» (هـ) المخزون حركات فقط (ب) مطبخ قديم عالق
   (ج) تناقض الورديات (د) IndexedDB connection closing
   (و) تسوية التقارير. كل بند مختبر على بيانات قديمة ناقصة/نصية. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const U = context.window.MatgarUtils;
const plain = value => JSON.parse(JSON.stringify(value));

/* ---------- (أ) المنيو ---------- */

test('أ: فئة بشرطة/شرطة سفلية + ختم food تذهب لقسمها، وبلا type كذلك', () => {
  assert.equal(U.menuSectionOf({ type: 'food', category: 'مشروبات-باردة' }), 'drinks');
  assert.equal(U.menuSectionOf({ type: 'food', category: 'مشروبات_ساخنة' }), 'drinks');
  assert.equal(U.menuSectionOf({ category: 'حلويات-شرقية' }), 'desserts');
  assert.equal(U.menuSectionOf({ type: 'food', category: 'إضافات' }), 'food');
  assert.equal(U.menuSectionOf({ type: 'drink', category: 'وجبات' }), 'drinks');
  assert.equal(U.menuTypeOf({ type: 'food', category: 'مشروبات باردة' }), 'drink');
  assert.equal(U.menuTypeOf({ type: 'addon', category: 'إضافات' }), 'addon');
});

test('أ: الاستيراد يشتق type من الفئة ولا يعيد ختم food', () => {
  let seq = 0;
  const entry = (rowNumber, values) => ({ rowNumber, values, presentFields: Object.keys(values) });
  const created = U.prepareMenuImport([
    entry(2, { name: 'عصير مانجو', category: 'مشروبات باردة', type: 'food', sellPrice: '50' }),
    entry(3, { name: 'كنافة', category: 'حلويات', sellPrice: '60' }),
    entry(4, { name: 'برجر', category: 'وجبات', sellPrice: '90' })
  ], [], () => 'new-' + (++seq));
  const byName = Object.fromEntries(created.merged.map(p => [p.name, p.type]));
  assert.deepEqual(byName, { 'عصير مانجو': 'drink', 'كنافة': 'dessert', 'برجر': 'food' });
  // تحديث صنف موجود مختوم food بفئة مشروبات يصحح النوع في الكتابة.
  const updated = U.prepareMenuImport([
    entry(2, { name: 'عصير مانجو', category: 'مشروبات باردة', sellPrice: '55' })
  ], [{ id: 'p1', name: 'عصير مانجو', category: 'مشروبات باردة', type: 'food', qty: 3, sellPrice: 50, deleted: false }],
  () => 'x');
  assert.equal(updated.merged[0].type, 'drink');
});

test('أ: شارة الكاشير والتصدير والنموذج يشتقون من القسم لا من الختم', () => {
  const cashier = read('src/cashier.js');
  assert.match(cashier, /menuSectionOf\(p\)/);
  assert.doesNotMatch(cashier, /p\.type==='drink' \? '<span class="menu-badge">مشروب/);
  const app = read('src/app.js');
  assert.match(app, /MatgarUtils\.menuTypeOf\(p\)/);
  assert.doesNotMatch(app, /p\.type\|\|'food'/);
  assert.match(app, /type: editing\?MatgarUtils\.menuTypeOf\(p\)/);
});

/* ---------- (هـ) الكميات الحالية ---------- */

test('هـ: currentStockRows على بيانات قديمة — كمية نصية/غائبة ومكون محذوف تشير إليه وصفة', () => {
  const rows = U.currentStockRows([
    { id: 'milk', name: 'حليب', qty: '2.5', minQty: '1', unit: 'لتر', category: 'خامات', active: false },
    { id: 'coffee', name: 'قهوة', qty: 0, minQty: 5, unit: 'كوب', recipe: [{ productId: 'milk', qty: 0.5 }] },
    { id: 'gone', name: 'خامة محذوفة', qty: 9, deleted: 'true' },
    { id: 'tea', name: 'شاي', qty: 10, minQty: 2, recipe: [{ productId: 'gone', qty: 1 }] },
    { id: 'sugar', name: 'سكر', category: 'خامات' },
    { id: 'beans', name: 'بن', qty: '3', type: 'ingredient', unit: 'كيلو' },
    null, undefined
  ]);
  const byId = Object.fromEntries(rows.map(row => [row.id, row]));
  assert.equal(byId.gone, undefined, 'المحذوف بكل صيغه مستبعد');
  assert.equal(byId.milk.qty, 2.5);
  assert.equal(byId.milk.isIngredient, true);
  assert.equal(byId.milk.usedByCount, 1);
  assert.equal(byId.milk.hidden, true);
  assert.equal(byId.coffee.qty, 5, 'صنف بوصفة يعرض حصصه لا كميته صفر');
  assert.equal(byId.coffee.unit, 'حصة');
  assert.equal(byId.coffee.status, 'low');
  assert.equal(byId.tea.qty, 0, 'مكون محذوف = صفر حصص');
  assert.equal(byId.tea.status, 'out');
  assert.equal(byId.sugar.qty, 0, 'كمية غائبة صفر بلا كسر');
  assert.equal(byId.sugar.isIngredient, true, 'فئة خامات مكون');
  assert.equal(byId.beans.isIngredient, true, 'type ingredient مكون');
  assert.equal(byId.beans.qty, 3);
});

test('هـ: بطاقة الكميات بين البانر والحركات وتُرسم قبل الرجوع المبكر', () => {
  const html = read('index.html');
  const bannerAt = html.indexOf('id="lowStockBanner"');
  const stockAt = html.indexOf('id="currentStockList"');
  const movesAt = html.indexOf('id="movesList"');
  assert.ok(bannerAt > -1 && stockAt > bannerAt && movesAt > stockAt);
  assert.match(html, /الكميات الحالية/);
  const app = read('src/app.js');
  const renderAt = app.indexOf('function renderStockView()');
  const rowsAt = app.indexOf('currentStockRows(state.products)', renderAt);
  const earlyReturnAt = app.indexOf('لا توجد حركات مخزون بعد', renderAt);
  assert.ok(rowsAt > renderAt && rowsAt < earlyReturnAt);
});

/* ---------- (ب) المطبخ ---------- */

test('ب: عمر الطلب — بلا تاريخ بلا شارة، تاريخ نصي، مرتجع مستبعد من الجماعي', () => {
  const now = Date.now();
  const hour = 60 * 60 * 1000;
  assert.equal(U.kitchenOrderAge({ kitchenStatus: 'new' }, now), null);
  assert.equal(U.kitchenOrderAge({ date: 'ليس تاريخًا' }, now), null);
  const textDate = U.kitchenOrderAge({ date: String(now - 5 * hour) }, now);
  assert.equal(textDate.stale, true, 'تحذير بعد 4 ساعات');
  assert.equal(textDate.bulkEligible, false);
  assert.match(textDate.label, /منذ 5 ساعة/);
  const iso = U.kitchenOrderAge({ kitchenCreatedAt: new Date(now - 13 * hour).toISOString(), date: now }, now);
  assert.equal(iso.bulkEligible, true, 'kitchenCreatedAt يتقدم على date');
  const stale = U.staleKitchenOrders([
    { id: 'a', invoiceNo: 1, kitchenStatus: 'new', date: now - 13 * hour },
    { id: 'b', invoiceNo: 2, kitchenStatus: 'ready', date: now - 20 * hour, returned: 'true' },
    { id: 'c', invoiceNo: 3, kitchenStatus: 'served', date: now - 20 * hour },
    { id: 'd', invoiceNo: 4, kitchenStatus: 'preparing' },
    { id: 'e', invoiceNo: 5, kitchenStatus: 'preparing', date: now - 2 * hour }
  ], now);
  assert.deepEqual(plain(stale.map(sale => sale.id)), ['a']);
});

test('ب: زر تسليم القديم للمدير فقط بتأكيد أرقام وسجل تدقيق وبلا حذف', () => {
  const app = read('src/app.js');
  assert.match(app, /data-kitchen-bulk-serve/);
  assert.match(app, /تسليم القديم/);
  const fnAt = app.indexOf('async function serveStaleKitchenOrders()');
  const fn = app.slice(fnAt, app.indexOf("document.getElementById('kitchenBoard')", fnAt));
  assert.match(fn, /role !== 'admin'/);
  assert.match(fn, /invoiceNos\.join/);
  assert.match(fn, /for\(const sale of stale\)/, 'تنفيذ تسلسلي');
  assert.match(fn, /updateSaleKitchenStatus\(sale\.id, \{ kitchenStatus: 'served'/);
  assert.match(fn, /logAudit\('تسليم جماعي لطلبات مطبخ قديمة'/);
  assert.doesNotMatch(fn, /delete|remove\(/);
  assert.match(app, /kitchenOrderAge\(sale, nowMs\)/, 'شارة عمر على البطاقة');
});

/* ---------- (ج) الورديات ---------- */

test('ج: otherOpenShifts على بيانات قديمة — بلا openedById/shiftNo وopenedAt نصي وdeleted نصي', () => {
  const shifts = [
    { id: 'mine', shiftNo: 3, status: 'open', openedById: 'admin1', openedAt: 3000 },
    { id: 'other', status: 'open', openedById: 'cashier2', openedAt: '1000' },
    { id: 'legacy', status: 'open', openedAt: 2000 },
    { id: 'gone', shiftNo: 1, status: 'open', openedById: 'cashier3', openedAt: 500, deleted: 'true' },
    { id: 'closed', status: 'closed', openedById: 'cashier2', openedAt: 100 }
  ];
  const others = U.otherOpenShifts(shifts, 'admin1');
  assert.deepEqual(plain(others.map(shift => shift.id)), ['other', 'legacy'],
    'المحذوفة مستبعدة، والقديمة بلا مالك تظهر لأن للمدير ورديته');
  // بلا وردية خاصة للمدير: القديمة بلا مالك هي ورديته فلا تظهر للغير.
  const noOwn = U.otherOpenShifts(shifts.filter(shift => shift.id !== 'mine'), 'admin1');
  assert.deepEqual(plain(noOwn.map(shift => shift.id)), ['other']);
});

test('ج: شارة المدير وقسم ورديات الغير داخل مدير الوردية وترشيح المحذوف', () => {
  const app = read('src/app.js');
  assert.match(app, /ورديتك غير مفتوحة · \$\{otherCount\} للغير/);
  assert.match(app, /· \+\$\{otherCount\} للغير/);
  assert.match(app, /classList\.toggle\('warn', otherCount > 0 \|\| duplicateCount > 0\)/);
  const managerAt = app.indexOf('async function openShiftManager()');
  const manager = app.slice(managerAt, app.indexOf('async function closeOtherCashierShift', managerAt));
  assert.equal((manager.match(/otherShiftsSectionHtml\(\)/g) || []).length, 2,
    'القسم في فرعي فتح/إغلاق وردية المدير');
  assert.match(app, /ورديات مفتوحة لكاشير آخر/);
  const currentAt = app.indexOf('function currentOpenShift()');
  assert.match(app.slice(currentAt, currentAt + 600), /ownOpenShifts\(state\.shifts, currentUser\?\.id\)/);
  assert.match(read('src/shared-utils.js'), /function ownOpenShifts[\s\S]{0,600}isDeletedFlag\(shift\.deleted\)/);
  assert.match(read('style.css'), /\.shift-badge\.warn/);
});

/* ---------- (د) IndexedDB ---------- */

test('د: إصدار موحد 2 لكل الفاتحين الأربعة وبترقية محروسة وإغلاق بعد القراءة', () => {
  const files = {
    'src/splash-logo.js': read('src/splash-logo.js'), // خطوة 7: كان مضمّنًا في index
    'src/app.js': read('src/app.js'),
    'src/offline-queue.js': read('src/offline-queue.js'),
    'src/offline-status.js': read('src/offline-status.js')
  };
  for (const [file, text] of Object.entries(files)) {
    assert.doesNotMatch(text, /indexedDB\.open\('storeSystemDB_v1', 1\)/, file);
    assert.match(text, /objectStoreNames\.contains/, file);
  }
  assert.match(files['src/splash-logo.js'], /indexedDB\.open\('storeSystemDB_v1', 2\)/);
  assert.match(files['src/app.js'], /indexedDB\.open\('storeSystemDB_v1', 2\)/);
  assert.match(files['src/offline-queue.js'], /DB_VERSION = 2/);
  assert.match(files['src/offline-status.js'], /DB_VERSION = 2/);
  assert.match(files['src/offline-queue.js'], /db\.onclose = forget/);
  assert.match(files['src/offline-queue.js'], /dbPromise === promise/);
  assert.match(files['src/offline-status.js'], /db\.close\(\)/);
});

function fakeIndexedDb() {
  const stores = new Map();
  const control = { opens: 0, lastDb: null, failTransactions: 0 };
  function makeDb() {
    const db = {
      closed: false,
      onclose: null,
      onversionchange: null,
      objectStoreNames: { contains: name => stores.has(name) },
      createObjectStore(name) {
        if (!stores.has(name)) stores.set(name, new Map());
        return { createIndex() {} };
      },
      close() {
        if (db.closed) return;
        db.closed = true;
        if (typeof db.onclose === 'function') db.onclose();
      },
      transaction(storeName) {
        if (db.closed || control.failTransactions > 0) {
          if (control.failTransactions > 0) control.failTransactions -= 1;
          const error = new Error('The database connection is closing');
          error.name = 'InvalidStateError';
          throw error;
        }
        const records = stores.get(storeName) || new Map();
        const tx = { oncomplete: null, onerror: null, onabort: null, error: null };
        tx.objectStore = () => ({
          getAll() {
            const req = {};
            setTimeout(() => { req.result = [...records.values()]; req.onsuccess && req.onsuccess(); }, 0);
            return req;
          },
          get(key) {
            const req = {};
            setTimeout(() => { req.result = records.get(key); req.onsuccess && req.onsuccess(); }, 0);
            return req;
          },
          put(record) {
            records.set(record.clientOperationId, record);
            setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
          },
          delete(key) {
            records.delete(key);
            setTimeout(() => tx.oncomplete && tx.oncomplete(), 0);
          }
        });
        return tx;
      }
    };
    return db;
  }
  const indexedDB = {
    open() {
      control.opens += 1;
      const req = {};
      setTimeout(() => {
        req.result = makeDb();
        control.lastDb = req.result;
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      }, 0);
      return req;
    }
  };
  return { indexedDB, control };
}

test('د: إغلاق قسري ثم list() يعيد الفتح، وخطأ إغلاق يُعاد مرة بلا خطأ صحة', async () => {
  const { indexedDB, control } = fakeIndexedDb();
  const healthErrors = [];
  const queueContext = {
    window: {
      indexedDB,
      __matgarRecordHealthError: (source, message) => healthErrors.push([source, message])
    },
    console, setTimeout, clearTimeout
  };
  vm.createContext(queueContext);
  vm.runInContext(read('src/offline-queue.js'), queueContext);
  const queue = queueContext.window.MatgarOfflineQueue;

  await queue.enqueue({ clientOperationId: 'op-1', total: 50 });
  assert.equal((await queue.list()).length, 1);

  // إغلاق قسري للاتصال المخزن: الوعد الميت لا يبقى للأبد.
  control.lastDb.close();
  const afterClose = await queue.list();
  assert.equal(afterClose.length, 1, 'البيانات باقية بعد إعادة الفتح');
  assert.ok(control.opens >= 2);

  // معاملة ترمي InvalidStateError مرة: إعادة فتح ومحاولة واحدة تنجح
  // بلا تسجيل خطأ صحة.
  control.failTransactions = 1;
  assert.equal((await queue.list()).length, 1);
  assert.equal(healthErrors.length, 0);

  // فشل المحاولة وإعادتها معًا: خطأ صحة واحد فقط بعد إعادة المحاولة.
  control.failTransactions = 5;
  await assert.rejects(queue.list(), /closing/);
  assert.equal(healthErrors.length, 1);
});

/* ---------- (و) تسوية التقارير ---------- */

test('و: تسوية الفترة على بيانات قديمة — shiftId رقمي/فارغ ووردية محذوفة', () => {
  const day = 24 * 60 * 60 * 1000;
  const startMs = new Date(2026, 11, 11).getTime();
  const at = offset => startMs + offset;
  const report = U.storePeriodReport({
    startMs, endMs: startMs + 7 * day,
    sales: [
      { id: 's1', date: at(day), total: 50, shiftId: 7, items: [] },
      { id: 's2', date: at(day), total: 300, shiftId: 'open1', items: [] },
      { id: 's3', date: at(day), total: 100, shiftId: '', items: [] },
      { id: 's4', date: at(day), total: 25, shiftId: 'deletedShift', items: [] },
      { id: 's5', date: at(day), total: 999, shiftId: 'open1', returned: 'true', items: [] }
    ],
    expenses: [],
    shifts: [
      { id: '7', shiftNo: 7, status: 'closed', openedAt: at(0), closedAt: at(2 * day), openingCash: 0, closingCash: 50, expectedCash: 50 },
      { id: 'open1', shiftNo: 8, status: 'open', openedAt: at(day), openingCash: 0 },
      { id: 'deletedShift', shiftNo: 9, status: 'closed', openedAt: at(0), closedAt: at(day), deleted: 'true' }
    ],
    products: [], deletedProducts: []
  });
  assert.equal(report.totals.revenue, 475);
  assert.deepEqual(plain(report.reconciliation), {
    closed: { count: 1, total: 50 },
    open: { count: 1, total: 300 },
    unknown: { count: 2, total: 125 },
    total: 475,
    invoiceCount: 4
  });
  const parts = report.reconciliation;
  assert.equal(parts.closed.total + parts.open.total + parts.unknown.total,
    report.totals.revenue, 'مجموع التسوية = الإيراد حرفيًا');
  // shiftId الرقمي التقى بورديته النصية في قائمة الورديات أيضًا.
  const closed = report.shifts.find(shift => shift.id === '7');
  assert.equal(closed.invoiceCount, 1);
  assert.equal(closed.salesTotal, 50);
  assert.equal(report.shiftTotals.salesTotal, 350);
  assert.equal(report.shiftTotals.invoiceCount, 2);
  assert.equal(report.shiftTotals.closedSalesTotal, 50);
  assert.equal(report.shiftTotals.openSalesTotal, 300);
});

test('و: سطر التسوية ظاهر في شاشة التقارير', () => {
  const app = read('src/app.js');
  assert.match(app, /تسوية إيراد الفترة/);
  assert.match(app, /بلا وردية أو غير معروفة/);
  assert.match(app, /report\.reconciliation\.closed\.total/);
});

test('الكاش v61', () => {
  assert.match(read('sw.js'), /matgar-elashry-shell-v117/);
});
