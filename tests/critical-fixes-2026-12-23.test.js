/* إصلاحات الأخطاء الحرجة 2026-12-23 (ح-2..ح-15 + أس-2).
   كل مجموعة ببيانات قديمة/ناقصة/خاطئة النوع، لا نظيفة فقط. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const { MatgarUtils } = context.window;
const cashierSrc = read('src/cashier.js');
const appSrc = read('src/app.js');

/* ح-6: بيع أوفلاين متكرر لنفس آخر قطعة */
test('ح-6: فاتورة معلّقة تحجز آخر قطعة فلا تُباع ثانية', () => {
  const products = [{ id: 'p1', name: 'آخر قطعة', qty: 1 }];
  const queued = [{ status: 'pending', payload: { items: [{ productId: 'p1', qty: 1 }] } }];
  const adjusted = MatgarUtils.productsWithQueuedReservations(products, queued);
  assert.equal(adjusted[0].qty, 0);
  assert.equal(products[0].qty, 1); // الأصل لا يُمس
  assert.equal(
    MatgarUtils.checkLocalSaleStock([{ productId: 'p1', qty: 1 }], adjusted),
    'المخزون غير كافٍ للمنتج: آخر قطعة');
});

test('ح-6: حجز مكونات الوصفة، وسجل قديم بلا حالة، وفاشل لا يحجز', () => {
  const records = [
    // سجل قديم بلا status وبلا factor: وصفة مجمدة تحجز المكون.
    { payload: { items: [{ productId: 'drink', qty: 2, recipe: [{ productId: 'beans', qty: 0.05 }] }] } },
    { status: 'failed', payload: { items: [{ productId: 'beans', qty: 99 }] } },
    { status: 'done', payload: { items: [{ productId: 'sugar', qty: 5 }] } },
    // سجل فاسد بلا items/كمية نصية: يُتجاهل بلا انهيار.
    { status: 'pending', payload: {} },
    { status: 'syncing', payload: { items: [{ productId: 'sugar', qty: '2' }, { qty: 3 }] } }
  ];
  const reserved = MatgarUtils.queuedReservedQuantities(records);
  assert.equal(reserved.get('beans'), 0.1);
  assert.equal(reserved.get('sugar'), 2);
  assert.equal(reserved.has('drink'), false);
  // كمية قديمة غير رقمية تبقى كما هي ليُبلَّغ سببها الصحيح.
  const adjusted = MatgarUtils.productsWithQueuedReservations(
    [{ id: 'sugar', name: 'سكر' }, { id: 'beans', name: 'بن', qty: 0.4 }], records);
  assert.equal(adjusted[0].qty, undefined);
  assert.equal(adjusted[1].qty, 0.3);
});

test('ح-6: مسار البيع الأوفلاين والمتاح في السلة يستعملان الحجز', () => {
  assert.match(cashierSrc, /productsWithQueuedReservations\(/);
  assert.match(appSrc, /offlineReservedCache/);
  assert.match(appSrc, /refreshOfflineReservations\(\);\n  window\.dispatchEvent/);
});

/* ح-3: أنواع legacy للأعلام والدور */
test('ح-3: تطبيع الدور يوحد الصيغ القديمة', () => {
  assert.equal(MatgarUtils.normalizeRole('Admin'), 'admin');
  assert.equal(MatgarUtils.normalizeRole(' مدير '), 'admin');
  assert.equal(MatgarUtils.normalizeRole('manager'), 'admin');
  assert.equal(MatgarUtils.normalizeRole('كاشير'), 'cashier');
  assert.equal(MatgarUtils.normalizeRole(' cashier '), 'cashier');
  assert.equal(MatgarUtils.normalizeRole(''), '');
  assert.equal(MatgarUtils.normalizeRole(null), '');
  assert.equal(MatgarUtils.normalizeRole(5), '');
});

test('ح-3: قرار الدخول يقرأ الأعلام كما تقرأها القواعد', () => {
  const base = { username: 'ahmed', role: 'cashier', active: true };
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, deleted: '1' }, 'ahmed'), 'deleted');
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, deleted: ' TRUE ' }, 'ahmed'), 'deleted');
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, active: '1' }, 'ahmed'), 'ok');
  assert.equal(MatgarUtils.loginRecordDecision({ ...base, active: 'yes' }, 'ahmed'), 'inactive');
  assert.equal(MatgarUtils.loginRecordDecision({ username: 'ahmed', role: ' كاشير ' }, 'ahmed'), 'ok');
  const noActive = { username: 'ahmed', role: 'cashier' };
  assert.equal(MatgarUtils.loginRecordDecision(noActive, 'ahmed'), 'ok');
});

test('ح-3: القواعد تستعمل flagOn والدور المقصوص، والعميل يطبع عند القراءة', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /function flagOn\(v\)/);
  assert.match(rules, /v\.trim\(\)\.lower\(\) in \['true', '1'\]/);
  assert.match(read('src/collections-repository.js'), /role: normalizeRole\(item\.role\)/);
  assert.match(appSrc, /normalizeRole\(u\.role\)==='admin'/);
});


/* ح-11: حفظ/مسح المفتاح في الإعدادات قبل فتح المساعد */
test('ح-11: زرا المفتاح يحمّلان وحدة المساعد كسولة التحميل أولًا', () => {
  const saveAt = appSrc.indexOf("getElementById('aiSaveKeyBtn')");
  const clearAt = appSrc.indexOf("getElementById('aiClearKeyBtn')");
  assert.ok(saveAt > 0 && clearAt > saveAt);
  assert.match(appSrc.slice(saveAt, clearAt), /await ensureAiAssistant\(\)/);
  assert.match(appSrc.slice(clearAt, clearAt + 400), /await ensureAiAssistant\(\)/);
});

/* ح-9: التطبيع لا يصفّر مبلغًا غير مقروء */
const Schema = require(path.join(root, 'src/data-schema.js'));
test('ح-9: إجمالي نصي بعملة يُترك ويُبلَّغ، وتاريخ ISO يُقرأ', () => {
  const sale = { id: 's1', invoiceNo: 1001, cashierId: 'u1',
    items: [{ name: 'شاي', qty: 1, price: 15 }],
    total: '125.50 ج.م', subtotal: '100', date: '2026-12-20T10:00:00Z' };
  const { patch, unfixable } = Schema.normalizeRecord('sales', 's1', sale, {});
  assert.equal('total' in patch, false);
  assert.equal(patch.subtotal, 100);
  assert.ok(unfixable.some(r => r.includes('total')));
  assert.equal(patch.date, Date.parse('2026-12-20T10:00:00Z'));
  // مبلغ غائب يأخذ صفر الافتراضي، والسالب الحاضر يُترك ويُبلَّغ.
  const shift = Schema.normalizeRecord('shifts', 'sh1',
    { id: 'sh1', shiftNo: 1, status: 'closed', cashSales: -50 }, {});
  assert.equal(shift.patch.cashSales, 0); // مجاميع الوردية: صفر مع بلاغ، لا صمت
  assert.equal(shift.patch.totalSales, 0);
  assert.ok(shift.unfixable.some(r => r.includes('cashSales')));
});

/* ح-5: استرجاع فاتورة إجماليها نصي */
test('ح-5: لا حساب مباشر على sale.total أو amount قديم في القواعد', () => {
  const rules = read('firestore.rules');
  assert.doesNotMatch(rules, /sale\.total/);
  // مسارا النقد/المحفظة لفاتورة قديمة يبقيان oldNum للنصي؛
  // الجمع المباشر مسموح فقط داخل validPaymentParts بعد money.
  const legacyAmounts = rules.slice(
    rules.indexOf('function paymentCashAmount(data)'),
    rules.indexOf('function validPaymentParts(data)'));
  assert.doesNotMatch(legacyAmounts, /paymentParts\[\d\]\.amount/);
  assert.match(legacyAmounts, /oldNum\(data\.paymentParts\[0\], 'amount'\)/);
  assert.match(rules, /oldNum\(sale, 'total'\)/);
});

/* ح-7: إعادة المحاولة اليدوية تُحيي المستنفدة — عبر المسار الموحد
   (بند 6، إصلاح C): retryOfflineQueue مندوب لـ syncAllOfflineQueues،
   والإحياء (pending + تصفير attempts) في reviveFailedOfflineSales. */
test('ح-7: retryOfflineQueue يصفّر attempts', () => {
  const at = cashierSrc.indexOf('async function retryOfflineQueue()');
  assert.match(cashierSrc.slice(at, at + 400), /await syncAllOfflineQueues\(true\)/);
  const reviveAt = cashierSrc.indexOf('async function reviveFailedOfflineSales()');
  assert.ok(reviveAt > 0, 'reviveFailedOfflineSales غائبة من الكاشير');
  assert.match(cashierSrc.slice(reviveAt, reviveAt + 1600), /status:'pending', attempts:0/);
});

/* ح-8: بصمة جوهر البيع وخانة لكل عملية */
test('ح-8: خريطة معلّقات متعددة وتوافق الصيغة القديمة', () => {
  const store = { data: {}, getItem(k) { return this.data[k] || null; },
    setItem(k, v) { this.data[k] = v; }, removeItem(k) { delete this.data[k]; } };
  MatgarUtils.writePendingOnlineSaleOperation(store, 'fp1', 'id1');
  MatgarUtils.writePendingOnlineSaleOperation(store, 'fp2', 'id2');
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(store, 'fp1'), 'id1');
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(store, 'fp2'), 'id2');
  MatgarUtils.clearPendingOnlineSaleOperation(store, 'fp1');
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(store, 'fp1'), null);
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(store, 'fp2'), 'id2');
  // صيغة قديمة بخانة واحدة تُقرأ.
  store.data[MatgarUtils.PENDING_ONLINE_SALE_KEY] = JSON.stringify({ fingerprint: 'old', id: 'old-id' });
  assert.equal(MatgarUtils.readPendingOnlineSaleOperation(store, 'old'), 'old-id');
  // البصمة بلا مستلم/ملاحظة/طلب مطعم.
  const at = cashierSrc.indexOf('function onlineSaleOperationId');
  const fp = cashierSrc.slice(at, at + 900);
  assert.doesNotMatch(fp, /cashReceived|restaurantOrder|paymentParts/);
});

/* ح-12: سباق الحفظ */
test('ح-12: كتابات نفس المفتاح متسلسلة بسلسلة انتظار', () => {
  assert.match(appSrc, /const saveChains = new Map\(\);/);
  const at = appSrc.indexOf('function save(which)');
  const body = appSrc.slice(at, at + 2200);
  assert.match(body, /if\(previous\) await previous;/);
  assert.ok(body.indexOf('await previous') < body.indexOf('writeState(which'));
});

/* ح-13: فشل loadAll لا يترك بيانات جلسة سابقة */
test('ح-13: catch يصفّر كل المجموعات ونتيجة متأخرة تُلغى بمعرّف جلسة', () => {
  const at = appSrc.indexOf('async function loadAll()');
  // نافذة 9000: فرع السحابة نما (أعلام قصّ المردود وحجز طابور D)
  // فدفع فرع catch خلف حد أضيق — النافذة تغطي الدالة لا سطرًا بعينه.
  const body = appSrc.slice(at, at + 9000);
  for (const field of ['sales', 'users', 'expenses', 'shifts', 'productCosts', 'parked']) {
    assert.match(body, new RegExp(`state\\.${field} = \\[\\];`));
  }
  assert.match(body, /loadSessionStale\(\)/);
  assert.match(body, /state\.settings = \{ \.\.\.DEFAULT_SETTINGS \};/);
});

/* ح-14: استعادة محلية بتراجع عند الفشل */
test('ح-14: لقطة قبل الاستبدال واستعادتها عند فشل الحفظ', () => {
  const at = appSrc.indexOf('restoreSnapshot');
  assert.ok(at > 0);
  const body = appSrc.slice(at, at + 3500);
  assert.match(body, /Object\.assign\(state, restoreSnapshot\);/);
  assert.ok(body.indexOf('restoreSnapshot') < body.indexOf('mergeLocalBackupRestore(state, data)'));
});

/* ح-15: تكلفة الصنف تتراجع عند فشل حفظ الصنف */
test('ح-15: previousCost محفوظة وتُستعاد عند فشل المنتج، والمورد بعد النجاح', () => {
  assert.match(appSrc, /const previousCost = state\.productCosts\.find/);
  const at = appSrc.indexOf('const productsSaved = await save');
  const body = appSrc.slice(at, at + 1600);
  assert.match(body, /if\(previousCost\) state\.productCosts\.push\(previousCost\);/);
  assert.ok(appSrc.indexOf("save('suppliers')") > at);
});

/* أس-2: currentUser.id يساوي uid المصادقة دائمًا */
test('أس-2: سجل قديم بمعرّف مختلف لا يسرّب id غير uid', () => {
  assert.match(appSrc, /if\(user && user\.id !== cred\.user\.uid\) user = \{ \.\.\.user, id: cred\.user\.uid \};/);
  assert.match(appSrc, /state\.users\.find\(u => u\.id === cred\.user\.uid\) \|\| user/);
});
