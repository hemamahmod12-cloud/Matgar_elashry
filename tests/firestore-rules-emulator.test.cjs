/* اختبار تنفيذي لقواعد النموذج stores/{storeId} على محاكي Firestore.
   التشغيل: npx firebase emulators:exec --only firestore --project demo-matgar-staging "node tests/firestore-rules-emulator.test.cjs"
   (يحتاج Java للمحاكي؛ يعمل في CI عبر .github/workflows/firestore-rules-emulator.yml)
   يغطي شكل معاملة البيع الحالي: طلب pending أولًا، ثم معاملة واحدة
   تُكمل الطلب وتنشئ الفاتورة وتقدّم العدّاد وتخصم المخزون بحركة
   حتمية وتحدّث مجاميع الوردية — إضافة إلى بيانات قديمة ناقصة
   الحقول (بلا active/deleted/role) ومسارات الرفض الحرجة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} = require('@firebase/rules-unit-testing');
const {
  doc, getDoc, setDoc, deleteDoc, collection, getDocs, query, where,
  writeBatch, serverTimestamp, updateDoc, deleteField
} = require('firebase/firestore');

const PROJECT_ID = process.env.FIRESTORE_TEST_PROJECT || 'demo-matgar-staging';
const ADMIN_UID = 'admin-uid-001';
const LEGACY_ADMIN_UID = 'legacy-admin-uid';
const CASHIER_UID = 'cashier-uid-001';
const LEGACY_CASHIER_UID = 'legacy-cashier-uid';
const OTHER_CASHIER_UID = 'cashier-uid-002';
const NO_ROLE_UID = 'norole-uid';
const INACTIVE_UID = 'inactive-uid';

let passed = 0;
async function ok(name, promise) { await promise; passed++; console.log('OK  ', name); }

(async () => {
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') }
  });
  try {
    // تجهيز بيانات بلا قواعد: مستخدمون (منهم قديم ناقص الحقول) +
    // منتجات + عدّادان + وردية مفتوحة للكاشير + فاتورة سابقة له.
    await testEnv.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      const u = (id, data) => setDoc(doc(db, 'stores/main/users', id), data);
      await u(ADMIN_UID, { name: 'Admin', username: 'manager1', role: 'admin', active: true, activeShiftId: null });
      // مدير قديم: دور manager وبلا active وبلا deleted (حالة حية).
      await u(LEGACY_ADMIN_UID, { name: 'abo mahmoud', username: 'manager1', role: 'manager' });
      await u(CASHIER_UID, { name: 'Cashier', username: 'ahmed', role: 'cashier', active: true, activeShiftId: 'shift-1' });
      await u(LEGACY_CASHIER_UID, { name: 'Old', username: 'old', role: 'cashier' }); // بلا active/deleted
      await u(OTHER_CASHIER_UID, { name: 'Cashier2', username: 'cashier2', role: 'cashier', active: true });
      await u(NO_ROLE_UID, { name: 'X', username: 'x', active: true });               // بلا role
      await u(INACTIVE_UID, { name: 'Y', username: 'y', role: 'cashier', active: false });
      // ح-3: صيغ legacy للأعلام والدور كما يقرأها العميل.
      await u('flag-cashier-uid', { name: 'F', username: 'f', role: ' كاشير ', active: '1' });
      await u('deleted-flag-uid', { name: 'D', username: 'd', role: 'cashier', active: true, deleted: '1' });
      await u('garbage-active-uid', { name: 'G', username: 'g', role: 'cashier', active: 'yes' });
      // إعادة مراجعة ح-3: حالة أحرف الدور وعلم بمسافات.
      await u('upper-admin-uid', { name: 'UA', username: 'ua', role: 'ADMIN', active: ' 1 ' });
      await u('upper-cashier-uid', { name: 'UC', username: 'uc', role: 'Cashier', active: ' 1 ' });
      await u('upper-manager-uid', { name: 'UM', username: 'um', role: 'MANAGER', active: true });
      await setDoc(doc(db, 'stores/main/settings', 'main'), { storeName: 'مطعم وكافيه العشري' });
      await setDoc(doc(db, 'stores/main/products', 'p1'),
        { name: 'شاي', qty: 20, sellPrice: 10, deleted: false, category: 'مشروبات-ساخنة' });
      // منتج قديم بلا deleted.
      await setDoc(doc(db, 'stores/main/products', 'p-old'),
        { name: 'قهوة', qty: 10, sellPrice: 25, category: 'مشروبات-ساخنة' });
      await setDoc(doc(db, 'stores/main/invoiceCounters', 'main'), { nextInvoiceNo: 1000 });
      await setDoc(doc(db, 'stores/main/invoiceCounters', 'shift'), { nextShiftNo: 2 });
      await setDoc(doc(db, 'stores/main/shifts', 'shift-1'), {
        shiftNo: 1, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 500, deleted: false, totalSales: 0, cashSales: 0,
        cardSales: 0, walletSales: 0, salesCount: 0
      });
      // ح-2: عميل قديم هاتفه بصيغة +20 ومعرّفه الرقم المطبّع.
      await setDoc(doc(db, 'stores/main/customers', '01001234567'), {
        name: 'عميل قديم', phone: '+201001234567', address: 'عنوان',
        ordersCount: 1, totalSpent: 50, lastSaleId: 'sale-0',
        createdAt: serverTimestamp(), createdBy: CASHIER_UID,
        updatedAt: serverTimestamp(), updatedBy: CASHIER_UID
      });
      // ح-4/ح-5: سجلات قديمة بمجاميع/إجمالي نصي كما وُجدت
      // تاريخيًا — تُبذر بلا قواعد لأن إنشاءها اليوم مرفوض بحق.
      await setDoc(doc(db, 'stores/main/shifts', 'shift-legacy'), {
        shiftNo: 9, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: '200', cashSales: '800', deleted: false
      });
      // ح-4 (دفعة A): مجاميع نصية بمسافات وبأرقام عربية.
      await setDoc(doc(db, 'stores/main/shifts', 'shift-legacy-spaces'), {
        shiftNo: 13, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: ' 200 ', cashSales: ' 800 ', deleted: false
      });
      await setDoc(doc(db, 'stores/main/shifts', 'shift-legacy-arabic'), {
        shiftNo: 14, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: '٢٠٠', cashSales: '٨٠٠', deleted: false
      });
      await setDoc(doc(db, 'stores/main/shifts', 'shift-text-sale'), {
        shiftNo: 11, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 500, deleted: false, totalSales: '1000', cashSales: '800',
        cardSales: '200', walletSales: '0', deliveryFees: '0', salesCount: 5
      });
      await setDoc(doc(db, 'stores/main/shifts', 'shift-text-return'), {
        shiftNo: 12, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 500, deleted: false, totalSales: '1125.50', cashSales: '925.50',
        cardSales: 200, walletSales: 0, deliveryFees: 0, salesCount: 6,
        lastSaleId: 'sale-text-return'
      });
      await setDoc(doc(db, 'stores/main/sales', 'sale-text-return'), {
        invoiceNo: 998, cashierId: CASHIER_UID, cashierName: 'Cashier',
        items: [{ productId: 'p1', qty: 1 }], subtotal: '125.50', discount: 0, tax: 0,
        total: '125.50', paymentMethod: 'نقدي', received: '125.50', change: 0,
        returned: false, shiftId: 'shift-text-return', createdAt: serverTimestamp()
      });
      // ح-3: وردية مغلقة بمجاميع نصية قديمة وفاتورة نقدية 60 عليها.
      await setDoc(doc(db, 'stores/main/shifts', 'shift-closed-return'), {
        shiftNo: 14, status: 'closed', openedAt: 1700000000000, closedAt: 1700003600000,
        openedById: CASHIER_UID, openingCash: 100, deleted: false,
        totalSales: '500.00', cashSales: '500', cardSales: 0, walletSales: 0,
        deliveryFees: 0, salesCount: 5, lastSaleId: 'sale-closed-return'
      });
      await setDoc(doc(db, 'stores/main/sales', 'sale-closed-return'), {
        invoiceNo: 997, cashierId: CASHIER_UID, cashierName: 'Cashier',
        items: [{ productId: 'p1', qty: 1 }], subtotal: 60, discount: 0, tax: 0,
        total: 60, paymentMethod: 'نقدي', received: 60, change: 0,
        returned: false, shiftId: 'shift-closed-return', createdAt: serverTimestamp()
      });
      // 8 (فحص v82): وردية مغلقة برقم نصي '5' وفاتورتان قديمتان
      // عليها — إحداهما returned نصي 'false' ورقم فاتورة نصي
      // '1005'، والأخرى بلا invoiceNo أصلًا. تُبذران بلا قواعد.
      await setDoc(doc(db, 'stores/main/shifts', 'shift-legacy-closed'), {
        shiftNo: '5', status: 'closed', openedAt: 1700000000000, closedAt: 1700003600000,
        openedById: CASHIER_UID, openingCash: 100, deleted: false,
        totalSales: 100, cashSales: 100, cardSales: 0, walletSales: 0,
        deliveryFees: 0, salesCount: 2, lastSaleId: 'sale-legacy-text'
      });
      await setDoc(doc(db, 'stores/main/sales', 'sale-legacy-text'), {
        invoiceNo: '1005', cashierId: CASHIER_UID, cashierName: 'Cashier',
        items: [{ productId: 'p1', qty: 1 }], subtotal: 60, discount: 0, tax: 0,
        total: 60, paymentMethod: 'نقدي', received: 60, change: 0,
        returned: 'false', shiftId: 'shift-legacy-closed', createdAt: serverTimestamp()
      });
      await setDoc(doc(db, 'stores/main/sales', 'sale-legacy-noinv'), {
        cashierId: CASHIER_UID, cashierName: 'Cashier',
        items: [{ productId: 'p1', qty: 1 }], subtotal: 40, discount: 0, tax: 0,
        total: 40, paymentMethod: 'نقدي', received: 40, change: 0,
        returned: false, shiftId: 'shift-legacy-closed', createdAt: serverTimestamp()
      });
      // ح-4: فاتورة زامَنها المدير عن صاحبها (بلا وردية): cashierId
      // المدير وoriginalCashierId صاحبها الأصلي.
      await setDoc(doc(db, 'stores/main/sales', 'sale-admin-synced'), {
        invoiceNo: 996, cashierId: ADMIN_UID, originalCashierId: CASHIER_UID,
        originalCashierName: 'Cashier',
        items: [{ productId: 'p1', qty: 1 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي', received: 10, change: 0,
        returned: false, createdAt: serverTimestamp()
      });
      // وردية قديمة بلا openedById (طاولة مفتوحة): بيع الكاشير عليها
      // كان يُرفض رغم أن الواجهة تعتبرها وردية المشغّل الحالي.
      await setDoc(doc(db, 'stores/main/shifts', 'shift-no-owner'), {
        shiftNo: 13, status: 'open', openedAt: 1700000000000,
        openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
        cardSales: 0, walletSales: 0, salesCount: 0
      });
      await setDoc(doc(db, 'stores/main/sales', 'sale-1'), {
        invoiceNo: 999, cashierId: CASHIER_UID, cashierName: 'Cashier',
        items: [{ productId: 'p1', qty: 1 }], subtotal: 10, discount: 0, tax: 0, total: 10,
        paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
        kitchenStatus: 'new', createdAt: serverTimestamp()
      });
      // خطوة 2 (بند 7): متجر آخر قديم بمديره ومنتجه — بعد التثبيت
      // على main لا يُقرأ ولا يُكتب ولو كان مديره شرعيًا فيه.
      await setDoc(doc(db, 'stores/evil/users', 'evil-admin-uid'),
        { name: 'Evil', username: 'evil', role: 'admin', active: true });
      await setDoc(doc(db, 'stores/evil/products', 'p1'),
        { name: 'شاي', qty: 5, sellPrice: 10, deleted: false });
      await setDoc(doc(db, 'stores/evil/settings', 'main'), { storeName: 'آخر' });
    });

    const ctx = id => testEnv.authenticatedContext(id).firestore();
    const unauthenticated = testEnv.unauthenticatedContext().firestore();
    const admin = ctx(ADMIN_UID);
    const legacyAdmin = ctx(LEGACY_ADMIN_UID);
    const cashier = ctx(CASHIER_UID);
    const legacyCashier = ctx(LEGACY_CASHIER_UID);
    const otherCashier = ctx(OTHER_CASHIER_UID);
    const P = 'stores/main/products/p1';

    // غير المسجّل والنموذج القديم: كل شيء مرفوض.
    await ok('anonymous is denied', assertFails(getDoc(doc(unauthenticated, P))));
    await ok('legacy model storeData denied for admin',
      assertFails(getDoc(doc(admin, 'storeData/products'))));
    await ok('legacy model root auditLog denied for admin',
      assertFails(getDoc(doc(admin, 'auditLog', 'x'))));

    // خطوة 2 (بند 7): متجر واحد main — متجر آخر قديم بمديره لا
    // يُقرأ، وحساب جديد لا ينشئ متجرًا ويصبح مديره (bootstrap)،
    // وmain يعمل كما كان.
    const evilAdmin = ctx('evil-admin-uid');
    await ok('other store admin cannot read own product',
      assertFails(getDoc(doc(evilAdmin, 'stores/evil/products/p1'))));
    await ok('other store admin cannot read own user doc',
      assertFails(getDoc(doc(evilAdmin, 'stores/evil/users/evil-admin-uid'))));
    await ok('main admin cannot read other store',
      assertFails(getDoc(doc(admin, 'stores/evil/products/p1'))));
    await ok('new account cannot bootstrap another store', assertFails((async () => {
      const newcomer = ctx('newcomer-uid');
      const batch = writeBatch(newcomer);
      batch.set(doc(newcomer, 'stores/fresh/users/newcomer-uid'),
        { name: 'New', username: 'new', role: 'admin', active: true });
      batch.set(doc(newcomer, 'stores/fresh/settings/bootstrap'),
        { initialized: true, adminUid: 'newcomer-uid' });
      batch.set(doc(newcomer, 'stores/fresh/settings/main'),
        { storeName: 'جديد', taxRate: 0 });
      await batch.commit();
    })()));
    await ok('main store still works for admin',
      assertSucceeds(getDoc(doc(admin, P))));

    // بيانات قديمة: غياب deleted/active لا يقفل، غياب role يرفض بأمان.
    await ok('legacy admin (manager, no active/deleted) reads products',
      assertSucceeds(getDoc(doc(legacyAdmin, P))));
    await ok('legacy cashier (no active/deleted) reads products',
      assertSucceeds(getDoc(doc(legacyCashier, P))));
    await ok('user without role is denied',
      assertFails(getDoc(doc(ctx(NO_ROLE_UID), P))));
    await ok('inactive user is denied',
      assertFails(getDoc(doc(ctx(INACTIVE_UID), P))));

    // الإعدادات/التطبيع والتكلفة السرية للمدير فقط.
    await ok('admin updates settings (normalization stamp)',
      assertSucceeds(setDoc(doc(admin, 'stores/main/settings', 'main'),
        { schemaVersion: 1, recordsNormalizedAt: 1700000000000 }, { merge: true })));
    await ok('legacy admin updates settings',
      assertSucceeds(setDoc(doc(legacyAdmin, 'stores/main/settings', 'main'),
        { schemaVersion: 1 }, { merge: true })));
    await ok('cashier cannot update settings',
      assertFails(setDoc(doc(cashier, 'stores/main/settings', 'main'),
        { schemaVersion: 99 }, { merge: true })));
    await ok('cashier cannot write productCosts (secret cost)',
      assertFails(setDoc(doc(cashier, 'stores/main/productCosts', 'p1'), { buyPrice: 3 })));
    await ok('admin writes productCosts',
      assertSucceeds(setDoc(doc(admin, 'stores/main/productCosts', 'p1'), { buyPrice: 3 })));

    // مفتاح Gemini: المدير يكتبه مرة، وكل موظف مسجل يقرأه ليعمل
    // المساعد للكل؛ الكتابة للمدير فقط وغير المسجل مرفوض.
    const AIK = 'stores/main/adminSecrets/aiKey';
    await ok('admin reads aiKey doc (absent)',
      assertSucceeds(getDoc(doc(admin, AIK))));
    await ok('admin writes aiKey doc',
      assertSucceeds(setDoc(doc(admin, AIK),
        { key: 'test-key-123', updatedAt: 1700000000000, updatedBy: ADMIN_UID })));
    await ok('admin reads aiKey doc (present)',
      assertSucceeds(getDoc(doc(admin, AIK))));
    await ok('admin cannot write other secret doc',
      assertFails(setDoc(doc(admin, 'stores/main/adminSecrets/other'),
        { key: 'x' })));
    await ok('admin cannot write empty aiKey',
      assertFails(setDoc(doc(admin, AIK), { key: '' })));
    await ok('cashier reads aiKey doc (assistant for all)',
      assertSucceeds(getDoc(doc(cashier, AIK))));
    await ok('legacy cashier reads aiKey doc',
      assertSucceeds(getDoc(doc(legacyCashier, AIK))));
    await ok('cashier cannot write aiKey doc',
      assertFails(setDoc(doc(cashier, AIK), { key: 'x' })));
    await ok('unauthenticated cannot read aiKey doc',
      assertFails(getDoc(doc(unauthenticated, AIK))));
    await ok('admin deletes aiKey doc',
      assertSucceeds(deleteDoc(doc(admin, AIK))));

    // المنتجات: إنشاء للمدير فقط؛ الكاشير لا يغيّر سعرًا ولا كمية وحدها
    // (تغيير الكمية يجب أن يرتبط بحركة مخزون في نفس المعاملة).
    const product = { name: 'عصير', sellPrice: 40, qty: 30, deleted: false };
    await ok('admin creates product',
      assertSucceeds(setDoc(doc(admin, 'stores/main/products', 'p2'), product)));
    await ok('cashier cannot create product',
      assertFails(setDoc(doc(cashier, 'stores/main/products', 'p3'), product)));
    await ok('cashier cannot change price',
      assertFails(setDoc(doc(cashier, P), { sellPrice: 99 }, { merge: true })));
    await ok('cashier cannot change qty without a stock move',
      assertFails(setDoc(doc(cashier, P),
        { qty: 19, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID }, { merge: true })));

    // المستخدمون: الكاشير يقرأ سجله فقط؛ المدير يقرأ وينشئ.
    await ok('cashier reads own user record',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/users', CASHIER_UID))));
    await ok('cashier cannot read admin record',
      assertFails(getDoc(doc(cashier, 'stores/main/users', ADMIN_UID))));
    await ok('admin creates user',
      assertSucceeds(setDoc(doc(admin, 'stores/main/users', 'new-uid'),
        { name: 'N', username: 'n', role: 'cashier', active: true })));
    await ok('cashier cannot create user',
      assertFails(setDoc(doc(cashier, 'stores/main/users', 'new-uid-2'),
        { name: 'N', username: 'n2', role: 'cashier', active: true })));

    // طلب بيع: يُنشأ pending فقط؛ أجزاء دفع مزوَّرة المجموع تُرفض من
    // لحظة الإنشاء، وإنشاء طلب مكتمل مباشرة مرفوض.
    const saleId = 'sale-req-1';
    const pendingRequest = {
      cashierId: CASHIER_UID, status: 'pending',
      items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي'
    };
    // فحص الوجود قبل الإنشاء (get-first في createSaleRequest منذ
    // 2026-12-17): الكاشير يقرأ طلبًا غير موجود بعد — بدون حارس
    // resource == null في القواعد تُرفض القراءة ويقف كل بيع كاشير
    // قبل أن يبدأ (المدير يعدّي بـ isAdmin فلا يظهر العيب عنده).
    await ok('cashier get-first on missing sale request succeeds',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/saleRequests', saleId))));
    await ok('cashier get-first on missing return request succeeds',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/returnRequests', 'ret-missing'))));
    await ok('cashier get-first on missing sale succeeds',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/sales', 'sale-missing'))));
    await ok('cashier creates pending sale request',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', saleId), pendingRequest)));
    await ok('other cashier cannot read existing sale request',
      assertFails(getDoc(doc(otherCashier, 'stores/main/saleRequests', saleId))));

    // نفس فخ المستند الغائب في الورديات/المعلّقات (ح-1/أس-3):
    // activeShiftId قد يشير لوردية محذوفة فيقرأها العميل متوقعًا
    // غيابها — بدون الحارس تُرفض ولا يفتح الكاشير ولا يبيع.
    await ok('cashier get on missing shift succeeds',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/shifts', 'shift-deleted'))));
    await ok('cashier get on missing parked order succeeds',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/parkedOrders', 'parked-deleted'))));
    await ok('other cashier cannot read existing shift',
      assertFails(getDoc(doc(otherCashier, 'stores/main/shifts', 'shift-1'))));

    // آخر دخول الكاشير (أس-1): recordLastLogin يكتب lastLoginAt في
    // سجله — كان يُرفض فيسجّل خطأ صحة بعد كل دخول. الحقل وحده
    // مسموح؛ الدور والتفعيل يبقيان مقفلين، والقديم ناقص الحقول
    // (بلا active/deleted) يمر أيضًا.
    await ok('cashier updates own lastLoginAt',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/users', CASHIER_UID),
        { lastLoginAt: 1700000000000 }, { merge: true })));
    await ok('legacy cashier updates own lastLoginAt',
      assertSucceeds(setDoc(doc(legacyCashier, 'stores/main/users', LEGACY_CASHIER_UID),
        { lastLoginAt: 1700000000000 }, { merge: true })));
    await ok('cashier still cannot change own role',
      assertFails(setDoc(doc(cashier, 'stores/main/users', CASHIER_UID),
        { role: 'admin' }, { merge: true })));
    await ok('cashier still cannot change own active',
      assertFails(setDoc(doc(cashier, 'stores/main/users', CASHIER_UID),
        { active: false }, { merge: true })));
    await ok('forged payment parts request is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-forged'), {
        ...pendingRequest, paymentMethod: 'تقسيم',
        paymentParts: [{ method: 'نقدي', amount: 4 }], cashReceived: 4
      })));
    await ok('direct completed request creation is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-direct'),
        { ...pendingRequest, status: 'completed', saleId: 'req-direct', invoiceNo: 1000 })));
    await ok('direct sale without completed request is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-direct'), {
        invoiceNo: 1000, cashierId: CASHIER_UID, saleRequestId: 'sale-direct',
        items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 10,
        paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
        createdAt: serverTimestamp()
      })));

    // بيع كاشير كامل كمعاملة واحدة: إكمال الطلب + فاتورة + عدّاد +
    // خصم مخزون + حركة حتمية + مجاميع وردية.
    const batch = writeBatch(cashier);
    batch.set(doc(cashier, 'stores/main/saleRequests', saleId), {
      status: 'completed', saleId, invoiceNo: 1000, completedAt: serverTimestamp()
    }, { merge: true });
    batch.set(doc(cashier, 'stores/main/sales', saleId), {
      invoiceNo: 1000, cashierId: CASHIER_UID, cashierName: 'Cashier', saleRequestId: saleId,
      items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
      shiftId: 'shift-1', kitchenStatus: 'new', createdAt: serverTimestamp()
    });
    batch.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 1001, lastSaleId: saleId, lastCashierId: CASHIER_UID }, { merge: true });
    batch.set(doc(cashier, P),
      { qty: 19, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID, lastStockMoveId: saleId + '_p1', lastSaleId: saleId },
      { merge: true });
    batch.set(doc(cashier, 'stores/main/stockMoves', saleId + '_p1'), {
      productId: 'p1', productName: 'شاي', type: 'out', qty: 1, reason: 'بيع',
      saleId, source: 'sale', byUserId: CASHIER_UID, createdAt: serverTimestamp()
    });
    batch.set(doc(cashier, 'stores/main/shifts', 'shift-1'), {
      totalSales: 10, cashSales: 10, cardSales: 0, walletSales: 0, salesCount: 1,
      lastSaleId: saleId, updatedAt: serverTimestamp()
    }, { merge: true });
    await ok('cashier full sale transaction (request+sale+counter+stock+move+shift)',
      assertSucceeds(batch.commit()));

    // عدّاد الفواتير: لا رجوع ولا قفز بلا فاتورة مرتبطة.
    await ok('counter cannot go backwards',
      assertFails(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'main'),
        { nextInvoiceNo: 1000, lastSaleId: saleId, lastCashierId: CASHIER_UID }, { merge: true })));
    await ok('counter cannot jump without a sale',
      assertFails(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'main'),
        { nextInvoiceNo: 1003, updatedAt: serverTimestamp() }, { merge: true })));
    await ok('cashier cannot forge sale total (equation)',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-forged'), {
        invoiceNo: 1001, cashierId: CASHIER_UID, saleRequestId: 'sale-forged',
        items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 999,
        paymentMethod: 'نقدي', received: 999, change: 0, returned: false,
        createdAt: serverTimestamp()
      })));
    await ok('cashier cannot give manual discount (admin only)',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-disc'), {
        invoiceNo: 1001, cashierId: CASHIER_UID, saleRequestId: 'sale-disc',
        items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 5, tax: 0, total: 5,
        paymentMethod: 'نقدي', received: 5, change: 0, returned: false,
        createdAt: serverTimestamp()
      })));

    // الفواتير: صاحبها والمدير يقرآن؛ طلب مطبخ مفتوح يراه كل
    // موظف تشغيليًا (بند 1)، والمنتهي/المرتجع تاريخ لصاحبه فقط.
    await ok('cashier reads own sale',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/sales', 'sale-1'))));
    await ok('other cashier reads open kitchen sale (operational)',
      assertSucceeds(getDoc(doc(otherCashier, 'stores/main/sales', 'sale-1'))));
    await ok('admin reads any sale',
      assertSucceeds(getDoc(doc(admin, 'stores/main/sales', 'sale-1'))));
    await ok('cashier lists own sales with filter',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/sales'),
        where('cashierId', '==', CASHIER_UID)))));
    await ok('cashier cannot list all sales',
      assertFails(getDocs(collection(cashier, 'stores/main/sales'))));

    // المطبخ: انتقال للأمام لصاحب الفاتورة فقط، ولا تعديل إجمالي.
    await ok('owner advances kitchen status',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-1'),
        { kitchenStatus: 'preparing' }, { merge: true })));
    await ok('owner cannot change sale total',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-1'),
        { total: 999 }, { merge: true })));

    // حركات المخزون: لا حركة يدوية للكاشير، ولا حركة باسم غيره،
    // ولا تكرار لحركة بيع حتمية.
    await ok('cashier cannot create manual stock move',
      assertFails(setDoc(doc(cashier, 'stores/main/stockMoves', 'm-manual'), {
        productId: 'p1', productName: 'شاي', type: 'in', qty: 5, reason: 'توريد',
        saleId: '', source: 'manual', byUserId: CASHIER_UID, createdAt: serverTimestamp()
      })));
    await ok('cashier cannot create move for another user',
      assertFails(setDoc(doc(cashier, 'stores/main/stockMoves', 'm-other'), {
        productId: 'p1', productName: 'شاي', type: 'out', qty: 1, reason: 'بيع',
        saleId, source: 'sale', byUserId: OTHER_CASHIER_UID, createdAt: serverTimestamp()
      })));
    await ok('sale stock move cannot be rewritten',
      assertFails(setDoc(doc(cashier, 'stores/main/stockMoves', saleId + '_p1'), {
        productId: 'p1', productName: 'شاي', type: 'out', qty: 2, reason: 'بيع',
        saleId, source: 'sale', byUserId: CASHIER_UID, createdAt: serverTimestamp()
      })));

    // الاسترجاع: تعليم الفاتورة وحده مرفوض؛ يمر فقط مع طلب استرجاع
    // مكتمل في نفس المعاملة، ومرة واحدة فقط.
    await ok('marking returned alone is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-1'),
        { returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID },
        { merge: true })));
    await ok('cashier creates pending return request',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-1'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'sale-1',
        items: [{ productId: 'p1', qty: 1 }]
      })));
    const returnBatch = writeBatch(cashier);
    returnBatch.set(doc(cashier, 'stores/main/returnRequests', 'ret-1'),
      { status: 'completed', completedAt: serverTimestamp() }, { merge: true });
    returnBatch.set(doc(cashier, 'stores/main/sales', 'sale-1'), {
      returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID,
      returnRequestId: 'ret-1'
    }, { merge: true });
    await ok('return transaction (request + sale marking)',
      assertSucceeds(returnBatch.commit()));
    await ok('second return marking is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-1'),
        { returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID, returnRequestId: 'ret-1' },
        { merge: true })));

    // سجل المراجعة: details خريطة دائمًا، وإجراء الكاشير مقيد.
    await ok('cashier audit entry with map details bound to own sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-1'), {
        action: 'بيع فاتورة', targetType: 'sales', targetId: saleId,
        byUserId: CASHIER_UID, details: { invoiceNo: 1000 }
      })));
    await ok('audit entry with string details is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-2'), {
        action: 'بيع فاتورة', byUserId: CASHIER_UID, details: 'نص مشوه'
      })));

    // إغلاق الوردية: صاحبها فقط، بمعادلة فارق صحيحة وإخلاء المؤشر.
    await ok('other cashier cannot close shift',
      assertFails(setDoc(doc(legacyCashier, 'stores/main/shifts', 'shift-1'),
        { status: 'closed', closedAt: serverTimestamp(), closingCash: 510, expectedCash: 510, cashDifference: 0 },
        { merge: true })));
    const closeBatch = writeBatch(cashier);
    closeBatch.set(doc(cashier, 'stores/main/shifts', 'shift-1'), {
      status: 'closed', closedAt: serverTimestamp(), closingCash: 510,
      expectedCash: 510, cashDifference: 0, updatedAt: serverTimestamp()
    }, { merge: true });
    closeBatch.set(doc(cashier, 'stores/main/users', CASHIER_UID),
      { activeShiftId: null }, { merge: true });
    await ok('owner closes shift with correct cash equation',
      assertSucceeds(closeBatch.commit()));

    // سبب فرق الوردية (2026-12-21): يُكتب مع الإغلاق نصًا قصيرًا،
    // وإجباري عند فرق غير صفر؛ ولا يفتح تعديل حقول أخرى.
    await ok('admin creates second open shift for cashier',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-2'), {
        shiftNo: 2, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 500, deleted: false
      })));
    await ok('owner closes shift with difference + note',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/shifts', 'shift-2'), {
        status: 'closed', closedAt: serverTimestamp(), closingCash: 510,
        expectedCash: 500, cashDifference: 10, cashDifferenceNote: 'فرق عدّ',
        updatedAt: serverTimestamp()
      }, { merge: true })));
    await ok('admin creates third open shift for cashier',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-3'), {
        shiftNo: 3, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 500, deleted: false
      })));
    await ok('close with difference but no note is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/shifts', 'shift-3'), {
        status: 'closed', closedAt: serverTimestamp(), closingCash: 510,
        expectedCash: 500, cashDifference: 10, updatedAt: serverTimestamp()
      }, { merge: true })));
    await ok('admin creates fourth open shift for cashier',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-4'), {
        shiftNo: 4, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 500, deleted: false
      })));
    await ok('close cannot change other fields (openedById)',
      assertFails(setDoc(doc(cashier, 'stores/main/shifts', 'shift-4'), {
        status: 'closed', closedAt: serverTimestamp(), closingCash: 500,
        expectedCash: 500, cashDifference: 0, openedById: OTHER_CASHIER_UID,
        updatedAt: serverTimestamp()
      }, { merge: true })));

    // ح-3: active:'1' ودور ' كاشير ' موظف صالح؛ deleted:'1' محذوف؛
    // active:'yes' إيقاف — نفس قراءة العميل تمامًا.
    await ok('legacy flag cashier (active 1, arabic role) reads product',
      assertSucceeds(getDoc(doc(ctx('flag-cashier-uid'), P))));
    await ok('deleted flag 1 account is denied',
      assertFails(getDoc(doc(ctx('deleted-flag-uid'), P))));
    await ok('garbage active value is denied',
      assertFails(getDoc(doc(ctx('garbage-active-uid'), P))));
    await ok('role ADMIN + active spaced 1 reads product',
      assertSucceeds(getDoc(doc(ctx('upper-admin-uid'), P))));
    await ok('role Cashier + active spaced 1 reads product',
      assertSucceeds(getDoc(doc(ctx('upper-cashier-uid'), P))));
    await ok('role MANAGER reads product (admin)',
      assertSucceeds(getDoc(doc(ctx('upper-manager-uid'), P))));
    await ok('role Cashier minimal lastLoginAt update succeeds',
      assertSucceeds(setDoc(doc(ctx('upper-cashier-uid'), 'stores/main/users', 'upper-cashier-uid'),
        { lastLoginAt: 1700000000000 }, { merge: true })));
    // فرع المدير كان مرفوضًا بالسبب نفسه: validUserUpdate يفحص
    // المستند بعد التحديث، فعلم ' 1 ' النصي كان يرفض أي لمس للسجل.
    await ok('admin updates legacy spaced-flag cashier name succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/users', 'upper-cashier-uid'),
        { name: 'UC2' }, { merge: true })));
    // أس-1: كاشير قديم role:' كاشير '/active:'1' — الحفظ
    // الكامل المطبَّع مرفوض من changedOnly، والمصغّر يمرّ.
    await ok('legacy arabic-role cashier full normalized merge is denied',
      assertFails(setDoc(doc(ctx('flag-cashier-uid'), 'stores/main/users', 'flag-cashier-uid'),
        { role: 'cashier', active: true, deleted: false, lastLoginAt: 1700000000000 },
        { merge: true })));
    await ok('legacy arabic-role cashier minimal lastLoginAt succeeds',
      assertSucceeds(setDoc(doc(ctx('flag-cashier-uid'), 'stores/main/users', 'flag-cashier-uid'),
        { lastLoginAt: 1700000000000 }, { merge: true })));
    await ok('admin creates orphan open shift for pointer heal',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-orphan-flag'), {
        shiftNo: 15, status: 'open', openedAt: 1700000000000, openedById: '',
        openingCash: 0, deleted: false
      })));
    await ok('legacy arabic-role cashier minimal activeShiftId succeeds',
      assertSucceeds(setDoc(doc(ctx('flag-cashier-uid'), 'stores/main/users', 'flag-cashier-uid'),
        { activeShiftId: 'shift-orphan-flag' }, { merge: true })));

    // ح-2: تصحيح هاتف العميل القديم إلى معرّفه يمرّ.
    await ok('legacy customer phone corrected to doc id',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/customers', '01001234567'),
        { phone: '01001234567', updatedBy: CASHIER_UID }, { merge: true })));

    // ح-4: وردية قديمة مبيعاتها النقدية نصية تُقفل بمتوقع صحيح،
    // ومتوقع سالب (مصروفات فوق الدرج) يمرّ مع سبب الفارق.
    // shift-legacy مبذورة بلا قواعد أعلاه (سجل تاريخي نصي).
    const legacyClose = writeBatch(cashier);
    legacyClose.set(doc(cashier, 'stores/main/shifts', 'shift-legacy'), {
      status: 'closed', closedAt: serverTimestamp(), closingCash: 1000,
      expectedCash: 1000, cashDifference: 0, updatedAt: serverTimestamp()
    }, { merge: true });
    legacyClose.set(doc(cashier, 'stores/main/users', CASHIER_UID),
      { activeShiftId: null }, { merge: true });
    await ok('cashier closes legacy text-totals shift at true expected',
      assertSucceeds(legacyClose.commit()));
    // ح-4 (دفعة A): نفس الإغلاق بمجاميع بمسافات وبأرقام عربية —
    // oldNum يقصّ ويحوّل كما العميل فلا يتجاوز المتوقع سقفه.
    for (const legacyId of ['shift-legacy-spaces', 'shift-legacy-arabic']) {
      const batch = writeBatch(cashier);
      batch.set(doc(cashier, 'stores/main/shifts', legacyId), {
        status: 'closed', closedAt: serverTimestamp(), closingCash: 1000,
        expectedCash: 1000, cashDifference: 0, updatedAt: serverTimestamp()
      }, { merge: true });
      batch.set(doc(cashier, 'stores/main/users', CASHIER_UID),
        { activeShiftId: null }, { merge: true });
      await ok('h4 cashier closes ' + legacyId + ' at true expected',
        assertSucceeds(batch.commit()));
    }
    await ok('admin creates negative-expected shift',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-neg'), {
        shiftNo: 10, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 100, cashSales: 50, deleted: false
      })));
    const negClose = writeBatch(cashier);
    negClose.set(doc(cashier, 'stores/main/shifts', 'shift-neg'), {
      status: 'closed', closedAt: serverTimestamp(), closingCash: 0,
      expectedCash: -30, cashDifference: 30, expensesTotal: 180,
      cashDifferenceNote: 'مصروفات فوق الدرج', updatedAt: serverTimestamp()
    }, { merge: true });
    negClose.set(doc(cashier, 'stores/main/users', CASHIER_UID),
      { activeShiftId: null }, { merge: true });
    await ok('cashier closes shift with negative expected + note',
      assertSucceeds(negClose.commit()));

    // ح-4: بيع كاشير على وردية مفتوحة مجاميعها نصية
    // (cashSales:'800') — العميل يكتب الأساس النصي بقيمته
    // + نصيب الفاتورة (810) فيطابق deltaEq في القواعد.
    await ok('cashier creates pending request for text-totals shift sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-req-text'), {
        cashierId: CASHIER_UID, status: 'pending',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0, total: 10,
        paymentMethod: 'نقدي'
      })));
    const textSaleBatch = writeBatch(cashier);
    textSaleBatch.set(doc(cashier, 'stores/main/saleRequests', 'sale-req-text'), {
      status: 'completed', saleId: 'sale-req-text', invoiceNo: 1001,
      completedAt: serverTimestamp()
    }, { merge: true });
    textSaleBatch.set(doc(cashier, 'stores/main/sales', 'sale-req-text'), {
      invoiceNo: 1001, cashierId: CASHIER_UID, cashierName: 'Cashier',
      saleRequestId: 'sale-req-text',
      items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
      shiftId: 'shift-text-sale', kitchenStatus: 'new', createdAt: serverTimestamp()
    });
    textSaleBatch.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 1002, lastSaleId: 'sale-req-text', lastCashierId: CASHIER_UID },
      { merge: true });
    textSaleBatch.set(doc(cashier, P),
      { qty: 18, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID,
        lastStockMoveId: 'sale-req-text_p1', lastSaleId: 'sale-req-text' },
      { merge: true });
    textSaleBatch.set(doc(cashier, 'stores/main/stockMoves', 'sale-req-text_p1'), {
      productId: 'p1', productName: 'شاي', type: 'out', qty: 1, reason: 'بيع',
      saleId: 'sale-req-text', source: 'sale', byUserId: CASHIER_UID,
      createdAt: serverTimestamp()
    });
    textSaleBatch.set(doc(cashier, 'stores/main/shifts', 'shift-text-sale'), {
      totalSales: 1010, cashSales: 810, cardSales: 200, walletSales: 0,
      deliveryFees: 0, salesCount: 6, deleted: false,
      lastSaleId: 'sale-req-text', updatedAt: serverTimestamp()
    }, { merge: true });
    await ok('cashier sale on open shift with text cashSales 800',
      assertSucceeds(textSaleBatch.commit()));

    // بيع كاشير على طاولة بوردية قديمة بلا openedById: تُشفى باسمه.
    await ok('cashier creates pending table request (ownerless shift)',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-table3'), {
        cashierId: CASHIER_UID, status: 'pending', shiftId: 'shift-no-owner',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0, total: 10,
        paymentMethod: 'نقدي',
        restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
      })));
    const tableBatch = writeBatch(cashier);
    tableBatch.set(doc(cashier, 'stores/main/saleRequests', 'sale-table3'), {
      status: 'completed', saleId: 'sale-table3', invoiceNo: 1002,
      completedAt: serverTimestamp()
    }, { merge: true });
    tableBatch.set(doc(cashier, 'stores/main/sales', 'sale-table3'), {
      invoiceNo: 1002, cashierId: CASHIER_UID, cashierName: 'Cashier',
      saleRequestId: 'sale-table3',
      items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
      shiftId: 'shift-no-owner', kitchenStatus: 'new', createdAt: serverTimestamp(),
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
    });
    tableBatch.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 1003, lastSaleId: 'sale-table3', lastCashierId: CASHIER_UID },
      { merge: true });
    tableBatch.set(doc(cashier, P),
      { qty: 17, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID,
        lastStockMoveId: 'sale-table3_p1', lastSaleId: 'sale-table3' },
      { merge: true });
    tableBatch.set(doc(cashier, 'stores/main/stockMoves', 'sale-table3_p1'), {
      productId: 'p1', productName: 'شاي', type: 'out', qty: 1, reason: 'بيع',
      saleId: 'sale-table3', source: 'sale', byUserId: CASHIER_UID,
      createdAt: serverTimestamp()
    });
    tableBatch.set(doc(cashier, 'stores/main/shifts', 'shift-no-owner'), {
      totalSales: 10, cashSales: 10, cardSales: 0, walletSales: 0,
      deliveryFees: 0, salesCount: 1, deleted: false, openedById: CASHIER_UID,
      lastSaleId: 'sale-table3', updatedAt: serverTimestamp()
    }, { merge: true });
    await ok('cashier table sale on ownerless legacy shift heals owner',
      assertSucceeds(tableBatch.commit()));

    // ح-5: استرجاع فاتورة إجماليها نصي ('125.50') من وردية
    // مجاميعها نصية — الفرق السالب يطابق oldNum في القواعد.
    await ok('cashier creates pending return request for text-total sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-text'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'sale-text-return',
        items: [{ productId: 'p1', qty: 1 }]
      })));
    const textReturnBatch = writeBatch(cashier);
    textReturnBatch.set(doc(cashier, 'stores/main/returnRequests', 'ret-text'),
      { status: 'completed', completedAt: serverTimestamp() }, { merge: true });
    textReturnBatch.set(doc(cashier, 'stores/main/sales', 'sale-text-return'), {
      returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID,
      returnRequestId: 'ret-text'
    }, { merge: true });
    textReturnBatch.set(doc(cashier, 'stores/main/shifts', 'shift-text-return'), {
      totalSales: 1000, cashSales: 800, cardSales: 200, walletSales: 0,
      deliveryFees: 0, salesCount: 5, deleted: false,
      lastSaleId: 'sale-text-return', lastReturnSaleId: 'sale-text-return',
      updatedAt: serverTimestamp()
    }, { merge: true });
    await ok('cashier return of text-total 125.50 invoice on text shift',
      assertSucceeds(textReturnBatch.commit()));

    // ح-3: استرجاع فاتورة على وردية مغلقة — قيد مردود بدل عكس
    // مجاميعها المغلقة؛ الوردية نفسها لا تُمس في المعاملة.
    await ok('cashier creates pending return request for closed-shift sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-closed'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'sale-closed-return',
        items: [{ productId: 'p1', qty: 1 }]
      })));
    const closedReturnBatch = writeBatch(cashier);
    closedReturnBatch.set(doc(cashier, 'stores/main/returnRequests', 'ret-closed'),
      { status: 'completed', completedAt: serverTimestamp() }, { merge: true });
    closedReturnBatch.set(doc(cashier, 'stores/main/sales', 'sale-closed-return'), {
      returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID,
      returnRequestId: 'ret-closed'
    }, { merge: true });
    closedReturnBatch.set(doc(cashier, 'stores/main/returnAdjustments', 'sale-closed-return_return'), {
      saleId: 'sale-closed-return', invoiceNo: 997, originalShiftId: 'shift-closed-return',
      shiftNo: 14, total: 60, cash: 60, card: 0, wallet: 0, deliveryFee: 0,
      salesCountDelta: -1, cashierId: CASHIER_UID, returnedBy: CASHIER_UID,
      status: 'recorded', createdAt: serverTimestamp()
    });
    await ok('cashier return on closed shift records return adjustment',
      assertSucceeds(closedReturnBatch.commit()));
    await ok('original cashier reads own return adjustment',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/returnAdjustments', 'sale-closed-return_return'))));
    await ok('other cashier cannot read return adjustment',
      assertFails(getDoc(doc(otherCashier, 'stores/main/returnAdjustments', 'sale-closed-return_return'))));
    await ok('return adjustment with wrong amount is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/returnAdjustments', 'sale-1_return'), {
        saleId: 'sale-1', invoiceNo: 999, originalShiftId: null, shiftNo: null,
        total: 999, cash: 999, card: 0, wallet: 0, deliveryFee: 0, salesCountDelta: -1,
        cashierId: CASHIER_UID, returnedBy: CASHIER_UID, status: 'recorded',
        createdAt: serverTimestamp()
      })));

    // 8 (فحص v82): استرجاع فاتورة قديمة returned نصي 'false'
    // ورقم فاتورة نصي '1005' على وردية مغلقة برقم نصي '5' —
    // العميل يكتب القيد برقم مطبَّع (1005) ورقم وردية null، وقيد
    // المراجعة بالرقم المطبَّع نفسه؛ الدفعة كلها تمر.
    await ok('cashier creates pending return request for legacy text sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-legacy-text'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'sale-legacy-text',
        items: [{ productId: 'p1', qty: 1 }]
      })));
    const legacyTextBatch = writeBatch(cashier);
    legacyTextBatch.set(doc(cashier, 'stores/main/returnRequests', 'ret-legacy-text'),
      { status: 'completed', completedAt: serverTimestamp() }, { merge: true });
    legacyTextBatch.set(doc(cashier, 'stores/main/sales', 'sale-legacy-text'), {
      returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID,
      returnRequestId: 'ret-legacy-text'
    }, { merge: true });
    legacyTextBatch.set(doc(cashier, 'stores/main/returnAdjustments', 'sale-legacy-text_return'), {
      saleId: 'sale-legacy-text', invoiceNo: 1005, originalShiftId: 'shift-legacy-closed',
      shiftNo: null, total: 60, cash: 60, card: 0, wallet: 0, deliveryFee: 0,
      salesCountDelta: -1, cashierId: CASHIER_UID, returnedBy: CASHIER_UID,
      status: 'recorded', createdAt: serverTimestamp()
    });
    legacyTextBatch.set(doc(cashier, 'stores/main/auditLog', 'sale-legacy-text_return'), {
      action: 'استرجاع فاتورة', targetType: 'sales', targetId: 'sale-legacy-text',
      invoiceNo: 1005, total: 60, byUserId: CASHIER_UID, byUserName: 'Cashier',
      details: { invoiceNo: 1005, total: 60, customerId: null, skippedRestockProductIds: [] },
      createdAt: serverTimestamp()
    });
    await ok('cashier return of legacy text returned/invoiceNo on text shiftNo',
      assertSucceeds(legacyTextBatch.commit()));

    // 8 (فحص v82): فاتورة قديمة بلا invoiceNo أصلًا — القيد
    // والمراجعة برقم صفر المطبَّع، والاسترجاع كله يمر.
    await ok('cashier creates pending return request for legacy no-invoiceNo sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-legacy-noinv'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'sale-legacy-noinv',
        items: [{ productId: 'p1', qty: 1 }]
      })));
    const legacyNoInvBatch = writeBatch(cashier);
    legacyNoInvBatch.set(doc(cashier, 'stores/main/returnRequests', 'ret-legacy-noinv'),
      { status: 'completed', completedAt: serverTimestamp() }, { merge: true });
    legacyNoInvBatch.set(doc(cashier, 'stores/main/sales', 'sale-legacy-noinv'), {
      returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID,
      returnRequestId: 'ret-legacy-noinv'
    }, { merge: true });
    legacyNoInvBatch.set(doc(cashier, 'stores/main/returnAdjustments', 'sale-legacy-noinv_return'), {
      saleId: 'sale-legacy-noinv', invoiceNo: 0, originalShiftId: 'shift-legacy-closed',
      shiftNo: null, total: 40, cash: 40, card: 0, wallet: 0, deliveryFee: 0,
      salesCountDelta: -1, cashierId: CASHIER_UID, returnedBy: CASHIER_UID,
      status: 'recorded', createdAt: serverTimestamp()
    });
    legacyNoInvBatch.set(doc(cashier, 'stores/main/auditLog', 'sale-legacy-noinv_return'), {
      action: 'استرجاع فاتورة', targetType: 'sales', targetId: 'sale-legacy-noinv',
      invoiceNo: 0, total: 40, byUserId: CASHIER_UID, byUserName: 'Cashier',
      details: { invoiceNo: 0, total: 40, customerId: null, skippedRestockProductIds: [] },
      createdAt: serverTimestamp()
    });
    await ok('cashier return of legacy sale without invoiceNo',
      assertSucceeds(legacyNoInvBatch.commit()));

    // ح-4: فاتورة زامَنها المدير عن صاحبها — صاحبها الأصلي يراها
    // ويرجعها (بلا وردية: قيد مردود أيضًا في المعاملة نفسها).
    await ok('original cashier reads admin-synced sale',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/sales', 'sale-admin-synced'))));
    await ok('other cashier cannot read admin-synced sale of someone else',
      assertFails(getDoc(doc(otherCashier, 'stores/main/sales', 'sale-admin-synced'))));
    await ok('original cashier creates pending return request for admin-synced sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-orig'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'sale-admin-synced',
        items: [{ productId: 'p1', qty: 1 }]
      })));
    const origReturnBatch = writeBatch(cashier);
    origReturnBatch.set(doc(cashier, 'stores/main/returnRequests', 'ret-orig'),
      { status: 'completed', completedAt: serverTimestamp() }, { merge: true });
    origReturnBatch.set(doc(cashier, 'stores/main/sales', 'sale-admin-synced'), {
      returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID,
      returnRequestId: 'ret-orig'
    }, { merge: true });
    origReturnBatch.set(doc(cashier, 'stores/main/returnAdjustments', 'sale-admin-synced_return'), {
      saleId: 'sale-admin-synced', invoiceNo: 996, originalShiftId: '',
      shiftNo: null, total: 10, cash: 10, card: 0, wallet: 0, deliveryFee: 0,
      salesCountDelta: -1, cashierId: ADMIN_UID, returnedBy: CASHIER_UID,
      status: 'recorded', createdAt: serverTimestamp()
    });
    await ok('original cashier returns admin-synced sale (no permission-denied)',
      assertSucceeds(origReturnBatch.commit()));

    // م-2: عدّادات legacy — كاشير بمعاملة بيع حقيقية فوق عدّاد
    // فواتير كسري، وشفاء عدّاد ورديات نصي/كسري/فاسد قبل الفتح.
    const seed = async (path, data) => testEnv.withSecurityRulesDisabled(async context => {
      await setDoc(doc(context.firestore(), path), data);
    });
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 5000.7 });
    await ok('admin creates open shift for fractional-counter sale',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-m2'), {
        shiftNo: 20, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
        cardSales: 0, walletSales: 0, salesCount: 0
      })));
    await ok('cashier creates pending request (fractional counter)',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-m2'), {
        cashierId: CASHIER_UID, status: 'pending', shiftId: 'shift-m2',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي'
      })));
    // الكمية مشتقة من الحالة الحالية لا رقم ثابت: فحوص بيع سابقة
    // (نصي/طاولة) خصمت من p1، ورقم ثابت يساوي الحالي يجعل
    // productQtyChangeHasMove يرفض (qty != oldQty) فيفشل البيع كله.
    const p1QtyBeforeM2 = (await getDoc(doc(cashier, P))).data().qty;
    const m2Batch = writeBatch(cashier);
    m2Batch.set(doc(cashier, 'stores/main/saleRequests', 'sale-m2'),
      { status: 'completed', saleId: 'sale-m2', invoiceNo: 5001, completedAt: serverTimestamp() },
      { merge: true });
    m2Batch.set(doc(cashier, 'stores/main/sales', 'sale-m2'), {
      invoiceNo: 5001, cashierId: CASHIER_UID, saleRequestId: 'sale-m2',
      items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
      shiftId: 'shift-m2', kitchenStatus: 'new', createdAt: serverTimestamp()
    });
    m2Batch.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 5002, lastSaleId: 'sale-m2', lastCashierId: CASHIER_UID }, { merge: true });
    m2Batch.set(doc(cashier, P),
      { qty: p1QtyBeforeM2 - 1, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID,
        lastStockMoveId: 'sale-m2_p1', lastSaleId: 'sale-m2' }, { merge: true });
    m2Batch.set(doc(cashier, 'stores/main/stockMoves', 'sale-m2_p1'), {
      productId: 'p1', productName: 'شاي', type: 'out', qty: 1, reason: 'بيع',
      saleId: 'sale-m2', source: 'sale', byUserId: CASHIER_UID, createdAt: serverTimestamp()
    });
    m2Batch.set(doc(cashier, 'stores/main/shifts', 'shift-m2'), {
      totalSales: 10, cashSales: 10, cardSales: 0, walletSales: 0, salesCount: 1,
      lastSaleId: 'sale-m2', updatedAt: serverTimestamp()
    }, { merge: true });
    await ok('cashier sale at ceil 5001 over fractional counter 5000.7',
      assertSucceeds(m2Batch.commit()));
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 6000.7 });
    await ok('cashier creates pending request (floor attempt)',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-m2-floor'), {
        cashierId: CASHIER_UID, status: 'pending', shiftId: 'shift-m2',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي'
      })));
    const floorBatch = writeBatch(cashier);
    floorBatch.set(doc(cashier, 'stores/main/saleRequests', 'sale-m2-floor'),
      { status: 'completed', saleId: 'sale-m2-floor', invoiceNo: 6000, completedAt: serverTimestamp() },
      { merge: true });
    floorBatch.set(doc(cashier, 'stores/main/sales', 'sale-m2-floor'), {
      invoiceNo: 6000, cashierId: CASHIER_UID, saleRequestId: 'sale-m2-floor',
      items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
      shiftId: 'shift-m2', kitchenStatus: 'new', createdAt: serverTimestamp()
    });
    floorBatch.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 6001, lastSaleId: 'sale-m2-floor', lastCashierId: CASHIER_UID }, { merge: true });
    await ok('floor invoice 6000 under fractional counter 6000.7 is denied',
      assertFails(floorBatch.commit()));
    // شفاء عدّاد الورديات: قفز/مساس بحقول أخرى/عدّاد سليم = مرفوض؛
    // القيمة المشتقة (نصي/كسري لأعلى/فاسد إلى 1) تمرّ ثم الفتح الحقيقي.
    await seed('stores/main/invoiceCounters/shift', { nextShiftNo: '7' });
    await ok('cashier cannot heal shift counter by jumping',
      assertFails(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'shift'),
        { nextShiftNo: 99, updatedAt: serverTimestamp() }, { merge: true })));
    await ok('cashier heal cannot touch lastShiftId',
      assertFails(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'shift'),
        { nextShiftNo: 7, lastShiftId: 'forged', updatedAt: serverTimestamp() }, { merge: true })));
    await ok('cashier heals text shift counter 7',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'shift'),
        { nextShiftNo: 7, updatedAt: serverTimestamp() }, { merge: true })));
    await ok('cashier cannot standalone-bump a healthy shift counter',
      assertFails(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'shift'),
        { nextShiftNo: 8, updatedAt: serverTimestamp() }, { merge: true })));
    const openBatch = writeBatch(cashier);
    openBatch.set(doc(cashier, 'stores/main/shifts', 'shift-m2-open'), {
      shiftNo: 7, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
      openedByName: 'Cashier', openingCash: 100, openingNote: '', totalSales: 0,
      cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0, deleted: false,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    openBatch.set(doc(cashier, 'stores/main/invoiceCounters', 'shift'),
      { nextShiftNo: 8, lastShiftId: 'shift-m2-open', lastCashierId: CASHIER_UID,
        updatedAt: serverTimestamp() }, { merge: true });
    openBatch.set(doc(cashier, 'stores/main/users', CASHIER_UID),
      { activeShiftId: 'shift-m2-open' }, { merge: true });
    await ok('cashier opens shift 7 after healing text counter',
      assertSucceeds(openBatch.commit()));
    await seed('stores/main/invoiceCounters/shift', { nextShiftNo: 9.7 });
    await ok('cashier heals fractional shift counter 9.7 up to 10',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'shift'),
        { nextShiftNo: 10, updatedAt: serverTimestamp() }, { merge: true })));
    await seed('stores/main/invoiceCounters/shift', { nextShiftNo: 'abc' });
    await ok('legacy cashier cannot heal garbage counter to 50',
      assertFails(setDoc(doc(legacyCashier, 'stores/main/invoiceCounters', 'shift'),
        { nextShiftNo: 50, updatedAt: serverTimestamp() }, { merge: true })));
    await ok('legacy cashier heals garbage shift counter to 1',
      assertSucceeds(setDoc(doc(legacyCashier, 'stores/main/invoiceCounters', 'shift'),
        { nextShiftNo: 1, updatedAt: serverTimestamp() }, { merge: true })));
    await seed('stores/main/invoiceCounters/shift', {});
    await ok('cashier heals missing-field shift counter to 1',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'shift'),
        { nextShiftNo: 1, updatedAt: serverTimestamp() }, { merge: true })));

    // م-3: صلاحيات كاشير أوسع مما يجب — منشأ عميل، تدقيق مربوط،
    // توصيل لطلب توصيل غير مرتجع، closingCash بحدود money، سقف
    // قفزة رقم الفاتورة، ومنتج deleted نصي لا تُخصم كميته.
    const custRef = 'stores/main/customers/01001234567';
    await ok('cashier profile edit keeps customer origin',
      assertSucceeds(setDoc(doc(cashier, custRef),
        { name: 'عميل قديم', address: 'عنوان جديد', updatedBy: CASHIER_UID },
        { merge: true })));
    await ok('cashier cannot rewrite customer createdBy',
      assertFails(setDoc(doc(cashier, custRef),
        { createdBy: OTHER_CASHIER_UID, updatedBy: CASHIER_UID }, { merge: true })));
    await ok('cashier cannot rewrite customer createdAt',
      assertFails(setDoc(doc(cashier, custRef),
        { createdAt: serverTimestamp(), updatedBy: CASHIER_UID }, { merge: true })));
    await ok('cashier cannot rewrite customer lastSaleId in profile edit',
      assertFails(setDoc(doc(cashier, custRef),
        { lastSaleId: 'forged-sale', updatedBy: CASHIER_UID }, { merge: true })));
    await seed('stores/main/customers/01009998877', {
      name: 'ناقص', phone: '01009998877', address: '', ordersCount: 0, totalSpent: 0
    });
    await ok('cashier backfills missing customer origin fields',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/customers/01009998877'), {
        name: 'ناقص', phone: '01009998877', address: 'عنوان', ordersCount: 0,
        totalSpent: 0, lastSaleId: '', createdAt: serverTimestamp(),
        createdBy: CASHIER_UID, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID
      }, { merge: true })));
    // خطة D: طلب استرجاع يتيم/لفاتورة زميل مرفوض من الإنشاء،
    // وحجز الأسماء لا يقرأه كاشير، وتصحيح عميل قديم فاسد
    // العدّادين لا يضخّمهما فوق قيمتهما المقروءة.
    await ok('cashier return request for missing sale is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-orphan-d'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'no-such-sale',
        items: [{ productId: 'p1', qty: 1 }]
      })));
    await ok('other cashier return request for own sale is denied',
      assertFails(setDoc(doc(otherCashier, 'stores/main/returnRequests', 'ret-other-d'), {
        cashierId: OTHER_CASHIER_UID, status: 'pending', saleId: 'sale-m2',
        items: [{ productId: 'p1', qty: 1 }]
      })));
    await ok('admin reserves username',
      assertSucceeds(setDoc(doc(admin, 'stores/main/usernames', 'reserved-d'),
        { uid: 'some-uid' })));
    await ok('cashier cannot read username reservation',
      assertFails(getDoc(doc(cashier, 'stores/main/usernames', 'reserved-d'))));
    await seed('stores/main/customers/01007776655', {
      name: 'قديم فاسد', phone: '01007776655', address: '',
      ordersCount: 2.7, totalSpent: '800', lastSaleId: 'sale-0',
      createdAt: serverTimestamp(), createdBy: CASHIER_UID,
      updatedAt: serverTimestamp(), updatedBy: CASHIER_UID
    });
    await ok('cashier cannot inflate legacy customer totals',
      assertFails(setDoc(doc(cashier, 'stores/main/customers/01007776655'), {
        ordersCount: 99, totalSpent: 99999, updatedBy: CASHIER_UID
      }, { merge: true })));
    await ok('cashier corrects legacy customer totals to read values',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/customers/01007776655'), {
        ordersCount: 2, totalSpent: 800, updatedBy: CASHIER_UID
      }, { merge: true })));
    await ok('cashier audit sale entry bound to real own sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-m3-sale'), {
        action: 'بيع فاتورة', targetType: 'sales', targetId: 'sale-m2',
        byUserId: CASHIER_UID, details: { invoiceNo: 5001, total: 10 }
      })));
    await ok('cashier audit sale entry without target is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-m3-none'), {
        action: 'بيع فاتورة', byUserId: CASHIER_UID, details: { invoiceNo: 5001 }
      })));
    await ok('cashier audit sale entry for missing sale is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-m3-missing'), {
        action: 'بيع فاتورة', targetId: 'no-such-sale',
        byUserId: CASHIER_UID, details: { invoiceNo: 1 }
      })));
    await seed('stores/main/sales/sale-other', {
      invoiceNo: 700, cashierId: OTHER_CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, returned: false, createdAt: serverTimestamp()
    });
    await ok('cashier audit sale entry for other cashier sale is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-m3-other'), {
        action: 'بيع فاتورة', targetId: 'sale-other',
        byUserId: CASHIER_UID, details: { invoiceNo: 700 }
      })));
    await ok('cashier audit sale entry with wrong invoiceNo is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-m3-num'), {
        action: 'بيع فاتورة', targetId: 'sale-m2',
        byUserId: CASHIER_UID, details: { invoiceNo: 9999 }
      })));
    await ok('cashier audit return entry bound to returned own sale',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-m3-ret'), {
        action: 'استرجاع فاتورة', targetType: 'sales', targetId: 'sale-1',
        byUserId: CASHIER_UID, details: { invoiceNo: 999 }
      })));
    await ok('cashier audit return entry for non-returned sale is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-m3-ret2'), {
        action: 'استرجاع فاتورة', targetId: 'sale-m2',
        byUserId: CASHIER_UID, details: { invoiceNo: 5001 }
      })));
    const deliverySale = (id, extra) => seed('stores/main/sales/' + id, {
      invoiceNo: 800, cashierId: CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, returned: false, createdAt: serverTimestamp(), ...extra
    });
    await deliverySale('sale-dinein', {
      deliveryStatus: null, restaurantOrder: { orderType: 'dine_in' } });
    await ok('dine-in sale cannot become on_way',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-dinein'),
        { deliveryStatus: 'on_way' }, { merge: true })));
    await deliverySale('sale-delivery', {
      deliveryStatus: 'new', restaurantOrder: { orderType: 'delivery' } });
    await ok('delivery sale new to on_way',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-delivery'),
        { deliveryStatus: 'on_way' }, { merge: true })));
    await ok('delivery sale on_way to delivered',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-delivery'),
        { deliveryStatus: 'delivered' }, { merge: true })));
    await deliverySale('sale-delivery-returned', {
      deliveryStatus: 'new', returned: true,
      restaurantOrder: { orderType: 'delivery' } });
    await ok('returned delivery sale cannot become on_way',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-delivery-returned'),
        { deliveryStatus: 'on_way' }, { merge: true })));
    await deliverySale('sale-delivery-legacy', {
      restaurantOrder: { orderType: 'delivery' } });
    await ok('legacy delivery sale without status to on_way',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-delivery-legacy'),
        { deliveryStatus: 'on_way' }, { merge: true })));
    await deliverySale('sale-delivery-noro', { deliveryStatus: 'new' });
    await ok('legacy delivery sale without restaurantOrder to on_way',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-delivery-noro'),
        { deliveryStatus: 'on_way' }, { merge: true })));
    await ok('admin creates shift for closingCash bounds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-m3'), {
        shiftNo: 30, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 100, cashSales: 0, deleted: false
      })));
    await ok('close with negative closingCash is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/shifts', 'shift-m3'), {
        status: 'closed', closedAt: serverTimestamp(), closingCash: -5,
        expectedCash: 100, cashDifference: -105, cashDifferenceNote: 'فرق',
        updatedAt: serverTimestamp()
      }, { merge: true })));
    await ok('close with closingCash above money cap is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/shifts', 'shift-m3'), {
        status: 'closed', closedAt: serverTimestamp(), closingCash: 100000001,
        expectedCash: 100, cashDifference: 99999901, cashDifferenceNote: 'فرق',
        updatedAt: serverTimestamp()
      }, { merge: true })));
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 7000 });
    await ok('cashier creates pending request (jump attempt)',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-m3-jump'), {
        cashierId: CASHIER_UID, status: 'pending',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي'
      })));
    const jumpBatch = writeBatch(cashier);
    jumpBatch.set(doc(cashier, 'stores/main/saleRequests', 'sale-m3-jump'),
      { status: 'completed', saleId: 'sale-m3-jump', invoiceNo: 999999, completedAt: serverTimestamp() },
      { merge: true });
    jumpBatch.set(doc(cashier, 'stores/main/sales', 'sale-m3-jump'), {
      invoiceNo: 999999, cashierId: CASHIER_UID, saleRequestId: 'sale-m3-jump',
      items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
      createdAt: serverTimestamp()
    });
    jumpBatch.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 1000000, lastSaleId: 'sale-m3-jump', lastCashierId: CASHIER_UID },
      { merge: true });
    await ok('invoice number jump far above counter is denied',
      assertFails(jumpBatch.commit()));
    await seed('stores/main/products/p-del-text',
      { name: 'محذوف نصي', qty: 10, sellPrice: 10, deleted: 'true' });
    const delBatch = writeBatch(cashier);
    delBatch.set(doc(cashier, 'stores/main/products', 'p-del-text'),
      { qty: 9, deleted: false, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID,
        lastStockMoveId: 'sale-m2_p-del-text', lastSaleId: 'sale-m2' }, { merge: true });
    delBatch.set(doc(cashier, 'stores/main/stockMoves', 'sale-m2_p-del-text'), {
      productId: 'p-del-text', productName: 'محذوف نصي', type: 'out', qty: 1,
      reason: 'بيع', saleId: 'sale-m2', source: 'sale', byUserId: CASHIER_UID,
      createdAt: serverTimestamp()
    });
    await ok('qty update on deleted text-true product is denied',
      assertFails(delBatch.commit()));

    // م-4: الحذف الناعم على معلّقة غائبة مرفوض في القواعد (لهذا
    // يتجاهله العميل قبل الـ batch)، وعلى موجودة لصاحبها يمرّ.
    await ok('soft-delete merge on missing parked order is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/parkedOrders', 'park-gone'),
        { deleted: true }, { merge: true })));
    await ok('cashier creates own parked order',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/parkedOrders', 'park-m4'), {
        createdById: CASHIER_UID, deleted: false,
        items: [{ productId: 'p1', qty: 1 }]
      })));
    // حرجة5: حجز معلّقة زميل بحقول الحجز فقط يمر، وتعديل أصنافها لا.
    await ok('cashier claims colleague parked order (claim fields only)',
      assertSucceeds(setDoc(doc(otherCashier, 'stores/main/parkedOrders', 'park-m4'),
        { resumedById: OTHER_CASHIER_UID, resumedAtMs: Date.now(), resumedByName: 'Cashier' }, { merge: true })));
    await ok('cashier soft-deletes own existing parked order',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/parkedOrders', 'park-m4'),
        { deleted: true }, { merge: true })));

    // ت-1: سقوف 200 — معلّقة/استرجاع/تفاصيل تدقيق/طلب بيع.
    const items201 = Array.from({ length: 201 }, () => ({ productId: 'p1', qty: 1 }));
    const items200 = items201.slice(0, 200);
    await ok('cashier parked order with 201 items is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/parkedOrders', 'park-big'), {
        createdById: CASHIER_UID, deleted: false, items: items201
      })));
    await ok('cashier parked order with 200 items succeeds',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/parkedOrders', 'park-200'), {
        createdById: CASHIER_UID, deleted: false, items: items200
      })));
    await ok('cashier parked update to 201 items is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/parkedOrders', 'park-200'),
        { items: items201 }, { merge: true })));
    await ok('cashier return request with 201 items is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-big'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'sale-m2', items: items201
      })));
    await ok('cashier sale request with 201 items is denied (existing cap)',
      assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-big'), {
        cashierId: CASHIER_UID, status: 'pending', items: items201,
        subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي'
      })));
    const details201 = {};
    for (let i = 0; i < 201; i++) details201['k' + i] = i;
    await ok('audit entry with 201 detail keys is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-big'), {
        action: 'تسجيل دخول', byUserId: CASHIER_UID, details: details201
      })));
    await ok('audit entry with normal details succeeds',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/auditLog', 'audit-login'), {
        action: 'تسجيل دخول', byUserId: CASHIER_UID, details: { username: 'ahmed' }
      })));

    // ت-3: الكاشير لا يغيّر اسم مستخدمه؛ الاسم وآخر دخول يمران،
    // والمدير يغيّر اسم مستخدمه هو.
    await ok('cashier cannot change own username',
      assertFails(setDoc(doc(cashier, 'stores/main/users', CASHIER_UID),
        { username: 'manager1' }, { merge: true })));
    await ok('legacy cashier cannot change own username',
      assertFails(setDoc(doc(legacyCashier, 'stores/main/users', LEGACY_CASHIER_UID),
        { username: 'ahmed' }, { merge: true })));
    await ok('cashier still changes own display name',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/users', CASHIER_UID),
        { name: 'Cashier Ahmed' }, { merge: true })));
    await ok('admin changes own username',
      assertSucceeds(setDoc(doc(admin, 'stores/main/users', ADMIN_UID),
        { username: 'manager2' }, { merge: true })));

    // ت-4: إنشاء وردية بحقل إضافي حر مرفوض، وعدّاد نقاط تاريخي
    // ضخم في تحديث مجاميع بيع حقيقي مرفوض والمحدود يمرّ.
    await seed('stores/main/invoiceCounters/shift', { nextShiftNo: 40 });
    const evilOpen = writeBatch(cashier);
    evilOpen.set(doc(cashier, 'stores/main/shifts', 'shift-evil'), {
      id: 'shift-evil', shiftNo: 40, status: 'open', openedAt: 1700000000000,
      openedById: CASHIER_UID, openedByName: 'Cashier', openingCash: 0,
      openingNote: '', totalSales: 0, cashSales: 0, cardSales: 0,
      walletSales: 0, salesCount: 0, deleted: false, evilField: true,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp()
    });
    evilOpen.set(doc(cashier, 'stores/main/invoiceCounters', 'shift'),
      { nextShiftNo: 41, lastShiftId: 'shift-evil', lastCashierId: CASHIER_UID,
        updatedAt: serverTimestamp() }, { merge: true });
    evilOpen.set(doc(cashier, 'stores/main/users', CASHIER_UID),
      { activeShiftId: 'shift-evil' }, { merge: true });
    await ok('cashier shift create with extra free field is denied',
      assertFails(evilOpen.commit()));
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 8000 });
    await ok('cashier creates pending request (loyalty bound)',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-t4'), {
        cashierId: CASHIER_UID, status: 'pending', shiftId: 'shift-m2',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي'
      })));
    const loyaltyBatch = async (points) => {
      // كمية مشتقة كفحص العدّاد الكسري أعلاه — رقم ثابت ينكسر
      // كلما أُضيف بيع ناجح قبله في هذا الملف.
      const p1QtyBefore = (await getDoc(doc(cashier, P))).data().qty;
      const b = writeBatch(cashier);
      b.set(doc(cashier, 'stores/main/saleRequests', 'sale-t4'),
        { status: 'completed', saleId: 'sale-t4', invoiceNo: 8000, completedAt: serverTimestamp() },
        { merge: true });
      b.set(doc(cashier, 'stores/main/sales', 'sale-t4'), {
        invoiceNo: 8000, cashierId: CASHIER_UID, saleRequestId: 'sale-t4',
        items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }], subtotal: 10, discount: 0, tax: 0, total: 10,
        paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
        shiftId: 'shift-m2', kitchenStatus: 'new', createdAt: serverTimestamp()
      });
      b.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
        { nextInvoiceNo: 8001, lastSaleId: 'sale-t4', lastCashierId: CASHIER_UID },
        { merge: true });
      b.set(doc(cashier, P),
        { qty: p1QtyBefore - 1, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID,
          lastStockMoveId: 'sale-t4_p1', lastSaleId: 'sale-t4' }, { merge: true });
      b.set(doc(cashier, 'stores/main/stockMoves', 'sale-t4_p1'), {
        productId: 'p1', productName: 'شاي', type: 'out', qty: 1, reason: 'بيع',
        saleId: 'sale-t4', source: 'sale', byUserId: CASHIER_UID,
        createdAt: serverTimestamp()
      });
      b.set(doc(cashier, 'stores/main/shifts', 'shift-m2'), {
        totalSales: 20, cashSales: 20, cardSales: 0, walletSales: 0, salesCount: 2,
        loyaltyPointsEarned: points, lastSaleId: 'sale-t4',
        updatedAt: serverTimestamp()
      }, { merge: true });
      return b.commit();
    };
    await ok('sale with huge historical loyalty counter on shift is denied',
      assertFails(loyaltyBatch(999999999)));
    await ok('sale with bounded historical loyalty counter succeeds',
      assertSucceeds(loyaltyBatch(5)));

    // ت-5: مستند bootstrap للمدير فقط؛ الكاشير يقرأ main كالمعتاد
    // (العميل لا يقرأ bootstrap في أي مسار دخول).
    await seed('stores/main/settings/bootstrap',
      { initialized: true, adminUid: ADMIN_UID });
    await ok('cashier cannot read bootstrap doc',
      assertFails(getDoc(doc(cashier, 'stores/main/settings', 'bootstrap'))));
    await ok('legacy cashier cannot read bootstrap doc',
      assertFails(getDoc(doc(legacyCashier, 'stores/main/settings', 'bootstrap'))));
    await ok('signed-in non-staff cannot read bootstrap doc',
      assertFails(getDoc(doc(ctx(NO_ROLE_UID), 'stores/main/settings', 'bootstrap'))));
    await ok('admin reads bootstrap doc',
      assertSucceeds(getDoc(doc(admin, 'stores/main/settings', 'bootstrap'))));
    await ok('cashier still reads settings main',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/settings', 'main'))));


    // م-18: مصروفات الوردية — الكاشير يقرأ مربوط ورديته فقط.
    await seed('stores/main/expenses/exp-own',
      { amount: 70, date: 1700000000000, shiftId: 'shift-1', deleted: false });
    await seed('stores/main/expenses/exp-unbound',
      { amount: 55, date: 1700000000000, deleted: false });
    await seed('stores/main/shifts/shift-other', {
      shiftNo: 99, status: 'open', openedAt: 1700000000000,
      openedById: OTHER_CASHIER_UID, openingCash: 0, deleted: false,
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    });
    await seed('stores/main/expenses/exp-other',
      { amount: 88, date: 1700000000000, shiftId: 'shift-other', deleted: false });
    await ok('cashier reads expense bound to own shift',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/expenses', 'exp-own'))));
    await ok('cashier lists expenses of own shift',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/expenses'),
        where('shiftId', '==', 'shift-1')))));
    await ok('cashier cannot read unbound expense',
      assertFails(getDoc(doc(cashier, 'stores/main/expenses', 'exp-unbound'))));
    await ok('cashier cannot read other shift expense',
      assertFails(getDoc(doc(cashier, 'stores/main/expenses', 'exp-other'))));
    await ok('other cashier cannot read this shift expense',
      assertFails(getDoc(doc(ctx(OTHER_CASHIER_UID), 'stores/main/expenses', 'exp-own'))));
    await ok('admin reads any expense',
      assertSucceeds(getDoc(doc(admin, 'stores/main/expenses', 'exp-unbound'))));

    // ===== فحص v82: بنود 13/14/1/2 + لقطة البيع الحي 235/300 =====
    // 13: نسبة فاتورة لزميل بيد كاشير مرفوضة؛ مزامنة مدير تمرّ.
    await ok('13 cashier cannot forge originalCashierId in sale request',
      assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-forge-orig'), {
        cashierId: CASHIER_UID, status: 'pending',
        originalCashierId: OTHER_CASHIER_UID, originalCashierName: 'Cashier2',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي'
      })));
    await ok('13 admin manager-sync request with original cashier succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/saleRequests', 'req-admin-sync'), {
        cashierId: ADMIN_UID, status: 'pending',
        originalCashierId: CASHIER_UID, originalCashierName: 'Cashier',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي'
      })));

    // 14: قيد مردود منفرد بعد استرجاع سابق (sale-1 مرتجعة أعلاه)
    // مرفوض حتى بمبالغ صحيحة — لا داخل معاملة الاسترجاع نفسها.
    await ok('14 standalone return adjustment after prior return is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/returnAdjustments', 'sale-1_return'), {
        saleId: 'sale-1', invoiceNo: 999, originalShiftId: '', shiftNo: null,
        total: 10, cash: 10, card: 0, wallet: 0, deliveryFee: 0,
        salesCountDelta: -1, cashierId: CASHIER_UID, returnedBy: CASHIER_UID,
        status: 'recorded', createdAt: serverTimestamp()
      })));

    // 1: رؤية تشغيلية — قائمة مطبخ/توصيل زميل، معلّقة زميل،
    // تقديم حالة زميل، ورفض المنتهي/المرتجع/التكلفة.
    await seed('stores/main/sales/sale-op-kitchen', {
      invoiceNo: 810, cashierId: OTHER_CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, returned: false, kitchenStatus: 'new',
      deliveryStatus: null, createdAt: serverTimestamp(),
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
    });
    await seed('stores/main/sales/sale-op-delivery', {
      invoiceNo: 811, cashierId: OTHER_CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, returned: false, kitchenStatus: 'ready',
      deliveryStatus: 'new', createdAt: serverTimestamp(),
      restaurantOrder: { orderType: 'delivery', reference: '', note: '' }
    });
    await seed('stores/main/sales/sale-op-served', {
      invoiceNo: 812, cashierId: OTHER_CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, returned: false, kitchenStatus: 'served',
      deliveryStatus: null, createdAt: serverTimestamp(),
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2', note: '' }
    });
    await ok('1 cashier lists colleague open kitchen sales',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/sales'),
        where('returned', '==', false),
        where('kitchenStatus', 'in', ['new', 'preparing', 'ready'])))));
    await ok('1 cashier lists colleague open delivery sales',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/sales'),
        where('returned', '==', false),
        where('deliveryStatus', 'in', ['new', 'on_way'])))));
    // ح-2: قديم زميل بلا returned/kitchenStatus (صالة) وبلا
    // deliveryStatus (توصيل) — العميل يجلب بنوع الطلب ويصفّي
    // محليًا. هذا الاختبار يحسم في CI إن كانت القواعد تقبل قائمة
    // نوع الطلب (القواعد ليست مرشحًا)؛ فشله يعني قرار توسيع
    // قائمة في القواعد أو شفاء بيانات، لا ترقيع عميل.
    await seed('stores/main/sales/sale-op-legacy-table', {
      invoiceNo: 813, cashierId: OTHER_CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0,
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 1', note: '' }
    });
    await seed('stores/main/sales/sale-op-legacy-delivery', {
      invoiceNo: 814, cashierId: OTHER_CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, kitchenStatus: 'ready',
      restaurantOrder: { orderType: 'delivery', reference: '', note: '' }
    });
    // مقايضة ح-2 مثبتة لا مخفية: مرتجع زميل داخل نتيجة قائمة نوع
    // الطلب لا يكسرها (boardListSale للقائمة فقط)، والعميل يصفّيه
    // محليًا؛ قراءته المباشرة get تبقى مرفوضة أسفل.
    await seed('stores/main/sales/sale-op-returned-table', {
      invoiceNo: 816, cashierId: OTHER_CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, returned: true, kitchenStatus: 'served',
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 2', note: '' }
    });
    await ok('h2 cashier lists legacy dine-in sales by order type',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/sales'),
        where('restaurantOrder.orderType', '==', 'dine_in')))));
    await ok('h2 cashier lists legacy delivery sales by order type',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/sales'),
        where('restaurantOrder.orderType', '==', 'delivery')))));
    // ح-5: استرجاع ثانٍ لفاتورة مرتجعة بصيغة قديمة (status أو
    // returnedAt بلا علم) مرفوض في القواعد نفسها — لا مضاعفة
    // مخزون حتى لو تجاوز عميلٌ فحص الواجهة والمستودع.
    for (const [saleId, extra] of [
      ['sale-h5-status', { status: 'returned' }],
      ['sale-h5-returnedat', { returnedAt: 1700000000000 }]
    ]) {
      await seed('stores/main/sales/' + saleId, {
        invoiceNo: 815, cashierId: CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
        subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
        received: 10, change: 0, createdAt: serverTimestamp(), ...extra
      });
      await seed('stores/main/returnRequests/ret-' + saleId, {
        cashierId: CASHIER_UID, status: 'pending', saleId,
        items: [{ productId: 'p1', qty: 1 }]
      });
      const batch = writeBatch(cashier);
      batch.set(doc(cashier, 'stores/main/returnRequests', 'ret-' + saleId),
        { status: 'completed', completedAt: serverTimestamp() }, { merge: true });
      batch.set(doc(cashier, 'stores/main/sales', saleId), {
        returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID,
        returnRequestId: 'ret-' + saleId
      }, { merge: true });
      await ok('h5 second return of legacy-returned ' + saleId + ' is denied',
        assertFails(batch.commit()));
    }
    await ok('1 colleague advances kitchen status',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-op-kitchen'),
        { kitchenStatus: 'preparing' }, { merge: true })));
    await ok('1 colleague advances delivery status',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-op-delivery'),
        { deliveryStatus: 'on_way' }, { merge: true })));
    await ok('1 colleague cannot change colleague sale total',
      assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-op-kitchen'),
        { total: 999 }, { merge: true })));
    // ح-2: توسيع القائمة فقط لا القراءة المباشرة — served/returned
    // زميل يمران في قائمة نوع الطلب ويُصفَّيان محليًا، لكن get
    // المباشر يبقى مرفوضًا لأن operationalSale ضيقة كما كانت.
    await ok('1 served colleague sale is not directly readable',
      assertFails(getDoc(doc(cashier, 'stores/main/sales', 'sale-op-served'))));
    await ok('1 returned colleague sale is not directly readable',
      assertFails(getDoc(doc(cashier, 'stores/main/sales', 'sale-op-returned-table'))));
    await seed('stores/main/parkedOrders/park-colleague', {
      name: 'طاولة 3', deleted: false, createdById: OTHER_CASHIER_UID,
      createdByName: 'Cashier2', items: [{ productId: 'p1', qty: 1 }]
    });
    await ok('1 cashier lists colleague parked orders',
      assertSucceeds(getDocs(collection(cashier, 'stores/main/parkedOrders'))));
    await ok('1 colleague cannot update colleague parked order',
      assertFails(setDoc(doc(cashier, 'stores/main/parkedOrders', 'park-colleague'),
        { name: 'مزوّرة' }, { merge: true })));
    await ok('1 cashier still cannot read product costs',
      assertFails(getDoc(doc(cashier, 'stores/main/productCosts', 'p1'))));

    // 2: وردية يتيمة بلا مالك وبلا openedAt تُغلق مع الشفاء،
    // وتاريخ صالح لا يُعاد كتابته.
    await seed('stores/main/shifts/shift-orphan-close', {
      shiftNo: 21, status: 'open', openingCash: 0, deleted: false,
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    });
    // 11: المؤشر لليتيمة نفسها قبل إغلاقها (كما closeShift الحقيقي)
    // — مسحه ووردية أخرى مفتوحة صار مرفوضًا.
    await seed('stores/main/users/' + CASHIER_UID, {
      name: 'Cashier', username: 'ahmed', role: 'cashier', active: true,
      activeShiftId: 'shift-orphan-close'
    });
    const orphanClose = writeBatch(cashier);
    orphanClose.set(doc(cashier, 'stores/main/shifts', 'shift-orphan-close'), {
      status: 'closed', closedAt: 1700003600000, closingCash: 0, expectedCash: 0,
      cashDifference: 0, openedById: CASHIER_UID, openedAt: 1700000000000,
      deleted: false, updatedAt: serverTimestamp()
    }, { merge: true });
    orphanClose.set(doc(cashier, 'stores/main/users', CASHIER_UID),
      { activeShiftId: null }, { merge: true });
    await ok('2 cashier closes orphan undated shift with healing',
      assertSucceeds(orphanClose.commit()));
    await seed('stores/main/shifts/shift-dated', {
      shiftNo: 22, status: 'open', openedAt: 1700000000000,
      openedById: CASHIER_UID, openingCash: 0, deleted: false,
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    });
    await ok('2 valid openedAt cannot be rewritten',
      assertFails(setDoc(doc(cashier, 'stores/main/shifts', 'shift-dated'), {
        totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0,
        openedAt: 1700009999000, lastSaleId: 'nope', updatedAt: serverTimestamp()
      }, { merge: true })));

    // لقطة حية بالضبط: إجمالي 235، مستلم 300، طاولة 3، 12 صنفًا
    // مخصومًا (أحدهما sellPrice نصي كمكون وصفة)، عميل totalSpent
    // فوق السقف، وردية يتيمة بلا مالك وبلا openedAt — معاملة
    // واحدة كاملة كما يكتبها العميل (طلب/فاتورة/عدّاد/عميل/وردية/
    // خصومات/حركات/إكمال طلب/تدقيق). قبل الإصلاح: حد 20 وصول
    // مستند في القواعد يقتلها من نحو 9 أصناف.
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 5000 });
    await seed('stores/main/shifts/shift-live-orphan', {
      shiftNo: 23, status: 'open', openingCash: 0, deleted: false,
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0,
      deliveryFees: 0, salesCount: 0
    });
    const liveItems = [];
    for (let i = 1; i <= 12; i++) {
      await seed('stores/main/products/lp' + i, {
        name: 'صنف ' + i, qty: 100, sellPrice: i === 12 ? '15' : 20,
        deleted: false, active: true
      });
      liveItems.push({ productId: 'lp' + i, qty: 1, price: i === 12 ? 15 : 20 });
    }
    await seed('stores/main/customers/01012345678', {
      name: 'عميل', phone: '01012345678', address: '', ordersCount: 2,
      totalSpent: 200000000, lastSaleId: 'old', createdAt: serverTimestamp(),
      createdBy: CASHIER_UID, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID
    });
    await ok('live 235/300 request created (12 items, orphan shift)',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-live-235'), {
        cashierId: CASHIER_UID, status: 'pending', shiftId: 'shift-live-orphan',
        items: liveItems, subtotal: 235, discount: 0, tax: 0, total: 235,
        paymentMethod: 'نقدي', paymentParts: [{ method: 'نقدي', amount: 235 }],
        cashReceived: 300, received: 300, change: 65, deliveryFee: 0,
        customer: { name: 'عميل', phone: '01012345678', address: '' },
        restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
      })));
    const liveBatch = writeBatch(cashier);
    liveBatch.set(doc(cashier, 'stores/main/sales', 'sale-live-235'), {
      invoiceNo: 5000, cashierId: CASHIER_UID, cashierName: 'Cashier',
      saleRequestId: 'sale-live-235', date: 1700000000000,
      soldAt: serverTimestamp(), shiftId: 'shift-live-orphan',
      items: liveItems.map((item, idx) => ({
        ...item, nameSnapshot: 'صنف ' + (idx + 1),
        unitPrice: idx === 11 ? 15 : 20, lineDiscount: 0, size: '',
        modifiers: [], recipe: []
      })),
      subtotal: 235, discount: 0, deliveryFee: 0, deliveryStatus: null,
      customerId: '01012345678', customerName: 'عميل',
      customerPhone: '01012345678', customerAddress: '',
      tax: 0, total: 235, paymentMethod: 'نقدي',
      paymentParts: [{ method: 'نقدي', amount: 235 }],
      cashReceived: 300, received: 300, change: 65,
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' },
      kitchenStatus: 'new', kitchenCreatedAt: serverTimestamp(),
      returned: false, createdAt: serverTimestamp()
    });
    liveBatch.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 5001, lastSaleId: 'sale-live-235', lastCashierId: CASHIER_UID, updatedAt: serverTimestamp() },
      { merge: true });
    liveBatch.set(doc(cashier, 'stores/main/customers', '01012345678'), {
      name: 'عميل', phone: '01012345678', address: '', ordersCount: 3,
      totalSpent: 200000235, lastOrderAt: serverTimestamp(),
      lastSaleId: 'sale-live-235', updatedAt: serverTimestamp(), updatedBy: CASHIER_UID
    }, { merge: true });
    liveBatch.set(doc(cashier, 'stores/main/shifts', 'shift-live-orphan'), {
      totalSales: 235, cashSales: 235, cardSales: 0, walletSales: 0,
      deliveryFees: 0, salesCount: 1, openedById: CASHIER_UID,
      openedAt: 1700000000000, deleted: false, lastSaleId: 'sale-live-235',
      updatedAt: serverTimestamp()
    }, { merge: true });
    for (let i = 1; i <= 12; i++) {
      liveBatch.set(doc(cashier, 'stores/main/products', 'lp' + i), {
        qty: 99, deleted: false, updatedAt: serverTimestamp(),
        updatedBy: CASHIER_UID, lastStockMoveId: 'sale-live-235_lp' + i,
        lastSaleId: 'sale-live-235'
      }, { merge: true });
      liveBatch.set(doc(cashier, 'stores/main/stockMoves', 'sale-live-235_lp' + i), {
        type: 'out', productId: 'lp' + i, productName: 'صنف ' + i, qty: 1,
        saleId: 'sale-live-235', source: 'sale', reason: 'بيع فاتورة #5000',
        byUserId: CASHIER_UID, createdAt: serverTimestamp()
      });
    }
    liveBatch.set(doc(cashier, 'stores/main/saleRequests', 'sale-live-235'), {
      status: 'completed', saleId: 'sale-live-235', invoiceNo: 5000,
      completedAt: serverTimestamp(), customerId: '01012345678', deliveryFee: 0
    }, { merge: true });
    liveBatch.set(doc(cashier, 'stores/main/auditLog', 'sale-live-235_sale'), {
      action: 'بيع فاتورة', targetType: 'sales', targetId: 'sale-live-235',
      invoiceNo: 5000, total: 235, byUserId: CASHIER_UID, byUserName: 'Cashier',
      details: { invoiceNo: 5000, total: 235, shiftId: 'shift-live-orphan', deliveryFee: 0, customerId: '01012345678' },
      createdAt: serverTimestamp()
    });
    await ok('live 235/300 sale transaction (12 deductions, orphan shift, customer)',
      assertSucceeds(liveBatch.commit()));

    // ===== فحص v82: بنود 11/12/3 =====
    // 11: استعادة مدير لقيد مردود تاريخي غير موجود تنجح بشكل
    // صارم ومعرّف حتمي؛ الكاشير بنفس الشكل مرفوض (14 يبقى)،
    // ومبالغ غير متطابقة/معرّف غريب مرفوضان حتى للمدير.
    const restoreAdjustment = {
      saleId: 'sale-restored', invoiceNo: 700, originalShiftId: 'shift-closed-return',
      shiftNo: 14, total: 60, cash: 60, card: 0, wallet: 0, deliveryFee: 0,
      salesCountDelta: -1, cashierId: CASHIER_UID, returnedBy: CASHIER_UID,
      status: 'recorded', createdAt: serverTimestamp()
    };
    await ok('11 admin restores historical return adjustment',
      assertSucceeds(setDoc(doc(admin, 'stores/main/returnAdjustments', 'sale-restored_return'),
        restoreAdjustment)));
    await ok('11 cashier cannot create restore-shaped adjustment',
      assertFails(setDoc(doc(cashier, 'stores/main/returnAdjustments', 'sale-cashier-restore_return'),
        { ...restoreAdjustment, saleId: 'sale-cashier-restore' })));
    await ok('11 admin restore adjustment with mismatched amounts is denied',
      assertFails(setDoc(doc(admin, 'stores/main/returnAdjustments', 'sale-bad-amount_return'),
        { ...restoreAdjustment, saleId: 'sale-bad-amount', cash: 999 })));
    await ok('11 admin restore adjustment with non-canonical id is denied',
      assertFails(setDoc(doc(admin, 'stores/main/returnAdjustments', 'weird-id'),
        { ...restoreAdjustment, saleId: 'sale-weird' })));

    // 12: مدير بدور قديم يحدّث مؤشر ورديته بنفسه؛ خفض دوره
    // بنفسه يبقى ممنوعًا.
    await ok('12 legacy admin (manager) updates own shift pointer',
      assertSucceeds(setDoc(doc(legacyAdmin, 'stores/main/users', LEGACY_ADMIN_UID),
        { activeShiftId: 'shift-1' }, { merge: true })));
    await ok('12 upper ADMIN with flag active updates own shift pointer',
      assertSucceeds(setDoc(doc(ctx('upper-admin-uid'), 'stores/main/users', 'upper-admin-uid'),
        { activeShiftId: null }, { merge: true })));
    await ok('12 legacy admin cannot demote self',
      assertFails(setDoc(doc(legacyAdmin, 'stores/main/users', LEGACY_ADMIN_UID),
        { role: 'cashier' }, { merge: true })));

    // 3: استعلامات الورديات المفتوحة (مالك/يتيمة فارغة/null)
    // تمر للكاشير، وإغلاق الأحدث مع إعادة المؤشر للأقدم يمر.
    await seed('stores/main/shifts/shift-dup-old', {
      shiftNo: 31, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
      openingCash: 50, deleted: false, totalSales: 0, cashSales: 0,
      cardSales: 0, walletSales: 0, salesCount: 0
    });
    await seed('stores/main/shifts/shift-dup-new', {
      shiftNo: 32, status: 'open', openedAt: 1700003600000, openedById: CASHIER_UID,
      openingCash: 100, deleted: false, totalSales: 0, cashSales: 0,
      cardSales: 0, walletSales: 0, salesCount: 0
    });
    await seed('stores/main/shifts/shift-orphan-empty', {
      shiftNo: 33, status: 'open', openedAt: 1700000000000, openedById: '',
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
      cardSales: 0, walletSales: 0, salesCount: 0
    });
    await seed('stores/main/shifts/shift-orphan-null', {
      shiftNo: 34, status: 'open', openedAt: 1700000000000, openedById: null,
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
      cardSales: 0, walletSales: 0, salesCount: 0
    });
    await seed('stores/main/users/' + CASHIER_UID, {
      name: 'Cashier', username: 'ahmed', role: 'cashier', active: true,
      activeShiftId: 'shift-dup-new'
    });
    await ok('3 cashier lists own open shifts',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/shifts'),
        where('openedById', '==', CASHIER_UID), where('status', '==', 'open')))));
    await ok('3 cashier lists orphan empty-owner open shifts',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/shifts'),
        where('openedById', '==', ''), where('status', '==', 'open')))));
    await ok('3 cashier lists orphan null-owner open shifts',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/shifts'),
        where('openedById', '==', null), where('status', '==', 'open')))));
    const dupClose = writeBatch(cashier);
    dupClose.set(doc(cashier, 'stores/main/shifts', 'shift-dup-new'), {
      status: 'closed', closedAt: 1700007200000, closingCash: 100,
      expectedCash: 100, cashDifference: 0, deleted: false,
      updatedAt: serverTimestamp()
    }, { merge: true });
    dupClose.set(doc(cashier, 'stores/main/users', CASHIER_UID),
      { activeShiftId: 'shift-dup-old' }, { merge: true });
    await ok('3 closing newest repoints to oldest remaining open shift',
      assertSucceeds(dupClose.commit()));

    // بنود dl.new 10-13: معادلة متوقع كاملة، مؤشر مربوط بالحالة،
    // هوية وردية لا تتغير، ومجموع محذوف من تحديث المجاميع مرفوض.
    await seed('stores/main/shifts/shift-eq', {
      shiftNo: 41, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
      openingCash: 500, cashSales: 100, deleted: false
    });
    await ok('10 close with expected ignoring claimed expenses is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/shifts', 'shift-eq'), {
        status: 'closed', closedAt: 1700007200000, closingCash: 600,
        expectedCash: 600, expensesTotal: 50, cashReturnsOtherShift: 0,
        cashDifference: 0, deleted: false, updatedAt: serverTimestamp()
      }, { merge: true })));
    await ok('10 close with full expected equation succeeds',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/shifts', 'shift-eq'), {
        status: 'closed', closedAt: 1700007200000, closingCash: 530,
        expectedCash: 530, expensesTotal: 50, cashReturnsOtherShift: 20,
        cashDifference: 0, deleted: false, updatedAt: serverTimestamp()
      }, { merge: true })));
    await ok('11 clearing pointer while shift open is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/users', CASHIER_UID),
        { activeShiftId: null }, { merge: true })));
    await ok('11 pointing to closed shift is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/users', CASHIER_UID),
        { activeShiftId: 'shift-eq' }, { merge: true })));
    await seed('stores/main/shifts/shift-other-open', {
      shiftNo: 42, status: 'open', openedAt: 1700000000000,
      openedById: OTHER_CASHIER_UID, openingCash: 0, deleted: false
    });
    await ok('11 pointing to colleague open shift is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/users', CASHIER_UID),
        { activeShiftId: 'shift-other-open' }, { merge: true })));
    await ok('12 admin cannot change valid openingCash',
      assertFails(setDoc(doc(admin, 'stores/main/shifts', 'shift-dup-old'),
        { openingCash: 999 }, { merge: true })));
    await ok('12 admin cannot change valid shiftNo',
      assertFails(setDoc(doc(admin, 'stores/main/shifts', 'shift-dup-old'),
        { shiftNo: 99 }, { merge: true })));
    await ok('12 admin cannot change valid openedById',
      assertFails(setDoc(doc(admin, 'stores/main/shifts', 'shift-dup-old'),
        { openedById: OTHER_CASHIER_UID }, { merge: true })));
    await seed('stores/main/shifts/shift-heal', {
      shiftNo: '5', status: 'open', openedAt: 1700000000000, openedById: '',
      openingCash: '200', deleted: false
    });
    await ok('12 legacy identity fields heal to valid values',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-heal'), {
        shiftNo: 5, openedById: CASHIER_UID, openingCash: 200
      }, { merge: true })));
    await seed('stores/main/shifts/shift-delta', {
      shiftNo: 43, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0,
      walletSales: 0, deliveryFees: 0, salesCount: 0, lastSaleId: ''
    });
    await seed('stores/main/sales/sale-delta', {
      cashierId: CASHIER_UID, shiftId: 'shift-delta', total: 10,
      paymentMethod: 'نقدي', returned: false
    });
    await ok('13 deleting totalSales from totals update is denied',
      assertFails(updateDoc(doc(cashier, 'stores/main/shifts', 'shift-delta'), {
        totalSales: deleteField(), cashSales: 10, cardSales: 0, walletSales: 0,
        deliveryFees: 0, salesCount: 1, lastSaleId: 'sale-delta',
        updatedAt: serverTimestamp()
      })));
    await ok('13 full totals update succeeds',
      assertSucceeds(updateDoc(doc(cashier, 'stores/main/shifts', 'shift-delta'), {
        totalSales: 10, cashSales: 10, cardSales: 0, walletSales: 0,
        deliveryFees: 0, salesCount: 1, lastSaleId: 'sale-delta',
        updatedAt: serverTimestamp()
      })));

    // ح-1: بيع كاشير كامل من 12 صنفًا في معاملة واحدة (لقطة حية
    // 235/300) — قبل الإصلاح يُرفض بـ permission-denied لأن كل
    // صنف مخصوم كان يضيف 4 وصولات getAfter/existsAfter على
    // الفاتورة (2 في تحديث المنتج + 2 في إنشاء الحركة) فوق أساس
    // المعاملة 12، فالمجموع 60 > حد 20 وصولًا للمعاملة. بعد
    // الإصلاح وصولات كل صنف صفر (معرّف حركة حتمي بلا قراءة
    // مستند) فيبقى الأساس 12. منتجات ووردية وعدّاد خاصة بهذا
    // الفحص حتى لا تمسّ أرقام الفحوص السابقة.
    const h1Products = Array.from({ length: 12 }, (_, i) => 'p-h1-' + String(i + 1).padStart(2, '0'));
    for (const pid of h1Products) {
      await ok('h1 admin creates product ' + pid,
        assertSucceeds(setDoc(doc(admin, 'stores/main/products', pid),
          { name: 'صنف ' + pid, qty: 20, sellPrice: 10, deleted: false })));
    }
    await ok('h1 admin creates open shift for 12-item sale',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-h1'), {
        shiftNo: 90, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
        openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
        cardSales: 0, walletSales: 0, salesCount: 0
      })));
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 9000 });
    const h1Items = h1Products.map(pid => ({ productId: pid, qty: 1, unitPrice: 10, lineDiscount: 0 }));
    await ok('h1 cashier creates pending request with 12 items',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-h1-12'), {
        cashierId: CASHIER_UID, status: 'pending', shiftId: 'shift-h1',
        items: h1Items, subtotal: 120, discount: 0, tax: 0, total: 120,
        paymentMethod: 'نقدي'
      })));
    const h1Batch = writeBatch(cashier);
    h1Batch.set(doc(cashier, 'stores/main/saleRequests', 'sale-h1-12'),
      { status: 'completed', saleId: 'sale-h1-12', invoiceNo: 9000, completedAt: serverTimestamp() },
      { merge: true });
    h1Batch.set(doc(cashier, 'stores/main/sales', 'sale-h1-12'), {
      invoiceNo: 9000, cashierId: CASHIER_UID, cashierName: 'Cashier', saleRequestId: 'sale-h1-12',
      items: h1Items, subtotal: 120, discount: 0, tax: 0, total: 120,
      paymentMethod: 'نقدي', received: 120, change: 0, returned: false,
      shiftId: 'shift-h1', kitchenStatus: 'new', createdAt: serverTimestamp()
    });
    h1Batch.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 9001, lastSaleId: 'sale-h1-12', lastCashierId: CASHIER_UID },
      { merge: true });
    for (const pid of h1Products) {
      h1Batch.set(doc(cashier, 'stores/main/products', pid),
        { qty: 19, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID,
          lastStockMoveId: 'sale-h1-12_' + pid, lastSaleId: 'sale-h1-12' },
        { merge: true });
      h1Batch.set(doc(cashier, 'stores/main/stockMoves', 'sale-h1-12_' + pid), {
        productId: pid, productName: 'صنف ' + pid, type: 'out', qty: 1, reason: 'بيع',
        saleId: 'sale-h1-12', source: 'sale', byUserId: CASHIER_UID,
        createdAt: serverTimestamp()
      });
    }
    h1Batch.set(doc(cashier, 'stores/main/shifts', 'shift-h1'), {
      totalSales: 120, cashSales: 120, cardSales: 0, walletSales: 0, deliveryFees: 0,
      salesCount: 1, deleted: false, lastSaleId: 'sale-h1-12',
      updatedAt: serverTimestamp()
    }, { merge: true });
    h1Batch.set(doc(cashier, 'stores/main/auditLog', 'sale-h1-12_sale'), {
      action: 'بيع فاتورة', targetType: 'sales', targetId: 'sale-h1-12',
      invoiceNo: 9000, total: 120, byUserId: CASHIER_UID, byUserName: 'Cashier',
      details: { invoiceNo: 9000, total: 120, shiftId: 'shift-h1' },
      createdAt: serverTimestamp()
    });
    await ok('h1 cashier full 12-item sale transaction succeeds (read limit)',
      assertSucceeds(h1Batch.commit()));
    await ok('h1 last product deducted to 19',
      getDoc(doc(cashier, 'stores/main/products', 'p-h1-12')).then(snap => {
        assert.equal(snap.data().qty, 19);
      }));

    // ===== المرحلة 2أ (2026-12-27): تزوير البيع + إغلاق تعديل/حذف الفاتورة والتدقيق والقيود والعدّادات =====
    // ملاحظة التحقق: المحاكي المحلي محظور في هذا الجهاز (حاجز TCP في وضع الحماية — راجع LESSONS.md)؛
    // تُنفَّذ هذه الكتلة في CI عبر .github/workflows/firestore-rules-emulator.yml.
    // خاصية «يفشل قبل»: حُلّلت كل حالة ضد فرع النسخة الاحتياطية backup/phase2a-before-rules
    // (قواعد ما قبل الإصلاح) نصيًا — لم تُنفَّذ محليًا لأن المحاكي لا يعمل هنا.
    await seed('stores/main/products/p2a', {
      name: 'قهوة 2أ', nameEn: 'Coffee 2A', sellPrice: 25, costPrice: 10, category: 'drinks',
      unit: 'قطعة', qty: 50, active: true, deleted: false, createdAt: serverTimestamp()
    });
    await seed('stores/main/shifts/shift-phase2a', {
      shiftNo: 95, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
      openingCash: 0, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0,
      salesCount: 0, deliveryFees: 0, deleted: false
    });
    // p1 عند 15 بعد بيع اليوم؛ ارفعها إلى 40 لتكفي خصومات هذه الكتلة (1+2+7+7).
    await seed(P, { qty: 40 });
    // مساعد محلي: معاملة بيع كاملة (طلب + فاتورة + عدّاد + خصم مخزون +
    // حركة لكل منتج + مجاميع وردية) برقم فاتورة صريح؛ يضبط العدّاد أولًا.
    // مجاميع الوردية running تُحدَّث بعد النجاح فقط — الفشل لا يكتب شيئًا.
    let shift2a = { totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 };
    const sale2a = async (id, inv, lines, money) => {
      await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: inv });
      const p1q = (await getDoc(doc(cashier, P))).data().qty;
      const p2aq = (await getDoc(doc(cashier, 'stores/main/products', 'p2a'))).data().qty;
      const qtys = { p1: p1q, p2a: p2aq };
      const parts = money.paymentParts || null;
      const method = money.paymentMethod || 'نقدي';
      const cashPart = parts
        ? parts.filter(p => p.method === 'نقدي').reduce((s, p) => s + p.amount, 0)
        : (method === 'نقدي' ? money.total : 0);
      const walletPart = parts
        ? parts.filter(p => p.method === 'محفظة').reduce((s, p) => s + p.amount, 0)
        : (method === 'محفظة' ? money.total : 0);
      const nextTotals = {
        totalSales: shift2a.totalSales + money.total,
        cashSales: shift2a.cashSales + cashPart,
        // اتفاقية المنصة والقواعد: البطاقة = الإجمالي − النقدي
        // (المحفظة داخلة في غير النقدي، وتُتتبَّع وحدها أيضًا).
        cardSales: shift2a.cardSales + (money.total - cashPart),
        walletSales: shift2a.walletSales + walletPart,
        salesCount: shift2a.salesCount + 1
      };
      await setDoc(doc(cashier, 'stores/main/saleRequests', id), {
        cashierId: CASHIER_UID, status: 'pending', shiftId: 'shift-phase2a',
        items: lines, subtotal: money.subtotal, discount: money.discount || 0,
        tax: money.tax || 0, total: money.total, paymentMethod: money.paymentMethod || 'نقدي',
        ...(parts ? { paymentParts: parts, cashReceived: money.cashReceived } : {})
      });
      const b = writeBatch(cashier);
      b.set(doc(cashier, 'stores/main/saleRequests', id),
        { status: 'completed', saleId: id, invoiceNo: inv, completedAt: serverTimestamp() },
        { merge: true });
      b.set(doc(cashier, 'stores/main/sales', id), {
        invoiceNo: inv, cashierId: CASHIER_UID, cashierName: 'Cashier', saleRequestId: id,
        items: lines, subtotal: money.subtotal, discount: money.discount || 0,
        tax: money.tax || 0, total: money.total,
        paymentMethod: money.paymentMethod || 'نقدي',
        ...(parts ? { paymentParts: parts, cashReceived: money.cashReceived } : {}),
        received: money.received, change: money.change || 0, returned: false,
        shiftId: 'shift-phase2a', kitchenStatus: 'new', createdAt: serverTimestamp()
      });
      b.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
        { nextInvoiceNo: inv + 1, lastSaleId: id, lastCashierId: CASHIER_UID }, { merge: true });
      const byProduct = {};
      for (const line of lines) byProduct[line.productId] = (byProduct[line.productId] || 0) + line.qty;
      for (const [pid, qty] of Object.entries(byProduct)) {
        b.set(doc(cashier, 'stores/main/products', pid),
          { qty: qtys[pid] - qty, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID,
            lastStockMoveId: id + '_' + pid, lastSaleId: id }, { merge: true });
        b.set(doc(cashier, 'stores/main/stockMoves', id + '_' + pid), {
          productId: pid, productName: pid === 'p1' ? 'شاي' : 'قهوة 2أ', type: 'out',
          qty, reason: 'بيع', saleId: id, source: 'sale', byUserId: CASHIER_UID,
          createdAt: serverTimestamp()
        });
      }
      b.set(doc(cashier, 'stores/main/shifts', 'shift-phase2a'), {
        ...nextTotals, deliveryFees: 0, deleted: false,
        lastSaleId: id, updatedAt: serverTimestamp()
      }, { merge: true });
      const res = await b.commit();
      shift2a = nextTotals;
      return res;
    };
    // أ: إجمالي فرعي مزيّف (البنود Σ20 والمكتوب 10) — يفشل قبل الإصلاح.
    await ok('2a forged subtotal (items sum 20, written 10) is denied',
      assertFails(sale2a('sale-2a-a', 20000,
        [{ productId: 'p1', qty: 2, unitPrice: 10, lineDiscount: 0 }],
        { subtotal: 10, total: 10, received: 10 })));
    // ب: سعر وحدة مزيّف لكن متسق داخليًا (1 بدل سعر القائمة 10) — يمرّ:
    // حدّ موثَّق، لا فحص لسعر المنتج في القواعد (Spark + حد القراءات).
    await ok('2a internally-consistent low unit price succeeds (documented residual)',
      assertSucceeds(sale2a('sale-2a-b', 20001,
        [{ productId: 'p1', qty: 1, unitPrice: 1, lineDiscount: 0 }],
        { subtotal: 1, total: 1, received: 1 })));
    // ج: سعر سالب معزول — سطران مجموعُهما 15 والمكتوب 15، فيفشل السطر وحده.
    await ok('2a negative unit price (sum-consistent) is denied',
      assertFails(sale2a('sale-2a-c', 20002,
        [{ productId: 'p1', qty: 1, unitPrice: 20, lineDiscount: 0 },
         { productId: 'p1', qty: 1, unitPrice: -5, lineDiscount: 0 }],
        { subtotal: 15, total: 15, received: 15 })));
    // د: كمية صفر — مرفوضة في السطر نفسه (وأيضًا في حركة المخزون: qty > 0).
    await ok('2a zero-quantity line is denied',
      assertFails(sale2a('sale-2a-d', 20003,
        [{ productId: 'p1', qty: 0, unitPrice: 10, lineDiscount: 0 }],
        { subtotal: 0, total: 0, received: 0 })));
    // هـ: خصم سطر أكبر من قيمة السطر معزول — سطران مجموعُهما 15 والمكتوب 15.
    await ok('2a line discount above line value (sum-consistent) is denied',
      assertFails(sale2a('sale-2a-e', 20004,
        [{ productId: 'p1', qty: 2, unitPrice: 10, lineDiscount: 0 },
         { productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 15 }],
        { subtotal: 15, total: 15, received: 15 })));
    // خطوة 1 (2026-12-29): خصم سطر الكاشير مرفوض ولو متسقًا (كان يمرّ: بيع مجاني عبر API).
    await ok('step1 cashier line discount (consistent) is denied',
      assertFails(sale2a('sale-step1-a', 20004,
        [{ productId: 'p1', qty: 2, unitPrice: 10, lineDiscount: 0 },
         { productId: 'p2a', qty: 1, unitPrice: 25, lineDiscount: 5 }],
        { subtotal: 40, total: 40, received: 40 })));
    // خصم سطر سالب يضخّم الفرعي — مرفوض لأي دور.
    await ok('step1 negative line discount is denied',
      assertFails(sale2a('sale-step1-b', 20004,
        [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: -5 }],
        { subtotal: 15, total: 15, received: 15 })));
    // خصم سطر المدير شرعي (العميل يسمحه للمدير فقط): طلب مدير يُكمل بخصم سطر.
    await seed('stores/main/sales/sale-step1-admin',
      { invoiceNo: 20004, cashierId: ADMIN_UID, returned: false });
    await setDoc(doc(admin, 'stores/main/saleRequests', 'sale-step1-admin'), {
      cashierId: ADMIN_UID, status: 'pending', shiftId: 'shift-phase2a',
      items: [{ productId: 'p2a', qty: 1, unitPrice: 25, lineDiscount: 5 }],
      subtotal: 20, discount: 0, tax: 0, total: 20, paymentMethod: 'نقدي'
    });
    await ok('step1 admin line discount completion succeeds',
      assertSucceeds(updateDoc(doc(admin, 'stores/main/saleRequests', 'sale-step1-admin'),
        { status: 'completed', saleId: 'sale-step1-admin', invoiceNo: 20004,
          completedAt: serverTimestamp() })));
    // و: بيع صحيح بضريبة 14% — ضبط الإعدادات أولًا ثم التحقق من المعادلة كاملة.
    await ok('2a admin sets settings taxRate 14',
      assertSucceeds(setDoc(doc(admin, 'stores/main/settings', 'main'),
        { taxRate: 14 }, { merge: true })));
    await ok('2a correct 2-item sale with 14% tax succeeds',
      assertSucceeds(sale2a('sale-2a-f', 20005,
        [{ productId: 'p1', qty: 2, unitPrice: 10, lineDiscount: 0 },
         { productId: 'p2a', qty: 1, unitPrice: 25, lineDiscount: 0 }],
        { subtotal: 45, tax: 6.3, total: 51.3,
          paymentParts: [{ method: 'نقدي', amount: 51.3 }], cashReceived: 51.3,
          received: 51.3, change: 0 })));
    // ز: نفس البيع بضريبة 0 بدل 6.3 — يفشل قبل الإصلاح.
    await ok('2a forged tax (0 instead of 6.3) is denied',
      assertFails(sale2a('sale-2a-g', 20006,
        [{ productId: 'p1', qty: 2, unitPrice: 10, lineDiscount: 0 },
         { productId: 'p2a', qty: 1, unitPrice: 25, lineDiscount: 0 }],
        { subtotal: 45, tax: 0, total: 45,
          paymentParts: [{ method: 'نقدي', amount: 45 }], cashReceived: 45,
          received: 45, change: 0 })));
    // dl-critical: لقطة بضريبة 0 لا تتجاوز نسبة الإعدادات 14.
    await ok('dl request with snapshot taxRate 0 under settings 14 is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-snap-tax'), {
        ...pendingRequest, tax: 0, total: 10,
        offlineSnapshot: { taxRate: 0, soldAtMs: Date.now(), items: [] }
      })));
    // dl-critical: طلب جديد باستبدال نقاط بلا لقطة أوفلاين مرفوض
    // (الضريبة والإجمالي هنا صحيحان فيعزل الرفض على النقاط وحدها).
    await ok('dl new request redeeming loyalty points without snapshot is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-loyal-new'), {
        ...pendingRequest, loyaltyRedeemPoints: 10, loyaltyDiscount: 0,
        tax: 1.4, total: 11.4
      })));
    await ok('2a admin resets settings taxRate to 0',
      assertSucceeds(setDoc(doc(admin, 'stores/main/settings', 'main'),
        { taxRate: 0 }, { merge: true })));
    // dl-critical: معادلة إجمالي الطلب — إجمالي 100 على فرعي 10 مرفوض.
    await ok('dl request with inconsistent total is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-total'), {
        ...pendingRequest, tax: 0, total: 100
      })));
    // 2أ-نقل: ربط مالية الفاتورة بطلبها — طلب صادق ثم فاتورة
    // بفرعي/ضريبة مخالفين تُرفض، ولو معادلتها الداخلية متسقة.
    // (الفحص كان في الفاتورة أولًا فتجاوز حد 1000 تعبير.)
    const saleTieBatch = async (id, inv, saleMoney) => {
      await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: inv });
      await setDoc(doc(cashier, 'stores/main/saleRequests', id), {
        cashierId: CASHIER_UID, status: 'pending', shiftId: 'shift-phase2a',
        items: [{ productId: 'p1', qty: 1, price: 10 }],
        subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي'
      });
      const b = writeBatch(cashier);
      b.set(doc(cashier, 'stores/main/saleRequests', id),
        { status: 'completed', saleId: id, invoiceNo: inv, completedAt: serverTimestamp() },
        { merge: true });
      b.set(doc(cashier, 'stores/main/sales', id), {
        invoiceNo: inv, cashierId: CASHIER_UID, cashierName: 'Cashier', saleRequestId: id,
        items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }],
        subtotal: saleMoney.subtotal, discount: 0, tax: saleMoney.tax,
        total: saleMoney.total, paymentMethod: 'نقدي',
        received: saleMoney.total, change: 0, returned: false,
        shiftId: 'shift-phase2a', kitchenStatus: 'new', createdAt: serverTimestamp()
      });
      b.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
        { nextInvoiceNo: inv + 1, lastSaleId: id, lastCashierId: CASHIER_UID }, { merge: true });
      return b.commit();
    };
    await ok('2a sale subtotal differing from its request is denied',
      assertFails(saleTieBatch('sale-2a-tie1', 20010, { subtotal: 11, tax: 0, total: 11 })));
    await ok('2a sale tax differing from its request is denied',
      assertFails(saleTieBatch('sale-2a-tie2', 20011, { subtotal: 10, tax: 5, total: 15 })));
    // ح/ق1 بند2: 13 بندًا — سقف 12 في validRequest/validSale:
    // المزيّف والصحيح حسابيًا كلاهما مرفوض (كانا يمران قبل ق1).
    const lines13 = [
      ...Array.from({ length: 7 }, () => ({ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 })),
      ...Array.from({ length: 6 }, () => ({ productId: 'p2a', qty: 1, unitPrice: 25, lineDiscount: 0 }))
    ];
    await ok('p1 13-line forged subtotal is denied (12 cap)',
      assertFails(sale2a('sale-2a-h1', 20007, lines13,
        { subtotal: 100, total: 100, received: 100 })));
    await ok('p1 13-line correct sale is denied (12 cap)',
      assertFails(sale2a('sale-2a-h2', 20008, lines13,
        { subtotal: 220, total: 220, received: 220 })));
    // ق1: بيع 12 صنفًا المرجعي يمرّ بمجموع مفحوص (7×10 + 5×25).
    const lines12 = [
      ...Array.from({ length: 7 }, () => ({ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 })),
      ...Array.from({ length: 5 }, () => ({ productId: 'p2a', qty: 1, unitPrice: 25, lineDiscount: 0 }))
    ];
    await ok('p1 12-line reference sale succeeds',
      assertSucceeds(sale2a('sale-p1-12', 20012, lines12,
        { subtotal: 195, total: 195, received: 195 })));
    // ط: المدير يعدّل إجمالي فاتورة قائمة — يفشل قبل الإصلاح.
    await ok('2a admin merge-edit of sale total is denied',
      assertFails(setDoc(doc(admin, 'stores/main/sales', 'sale-2a-f'),
        { total: 1 }, { merge: true })));
    // ي: المدير ينشئ فاتورة بصيغة الاستعادة (بنود قديمة بصيغة price) — ينجح.
    await ok('2a admin restore-shaped sale create succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/sales', 'sale-restore-2a'), {
        invoiceNo: 30000, cashierId: ADMIN_UID,
        items: [{ productId: 'p1', qty: 1, price: 10 }],
        subtotal: 10, discount: 0, tax: 0, total: 10,
        paymentMethod: 'نقدي', returned: false, createdAt: serverTimestamp()
      })));
    // ك: المدير يستبدل فاتورة الاستعادة كلها بصيغة صحيحة — ينجح؛ وبصيغة متناقضة — يُرفض.
    await ok('2a admin full-replace update of restored sale succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/sales', 'sale-restore-2a'), {
        invoiceNo: 30000, cashierId: ADMIN_UID,
        items: [{ productId: 'p1', qty: 2, price: 10 }],
        subtotal: 20, discount: 0, tax: 0, total: 20,
        paymentMethod: 'نقدي', returned: false, createdAt: serverTimestamp()
      })));
    await ok('2a admin full-replace update with inconsistent money is denied',
      assertFails(setDoc(doc(admin, 'stores/main/sales', 'sale-restore-2a'),
        { total: 999 }, { merge: true })));
    // ل: سجل التدقيق ملحق فقط — تعديل المدير وحذفه مرفوضان (كانا ينجحان قبل الإصلاح).
    await ok('2a admin update of audit entry is denied',
      assertFails(setDoc(doc(admin, 'stores/main/auditLog', 'audit-1'),
        { action: 'مزوّرة' }, { merge: true })));
    await ok('2a admin delete of audit entry is denied',
      assertFails(deleteDoc(doc(admin, 'stores/main/auditLog', 'audit-1'))));
    // م: حذف العدّاد مرفوض (كان ينجح قبل الإصلاح).
    await ok('2a admin delete of invoice counter is denied',
      assertFails(deleteDoc(doc(admin, 'stores/main/invoiceCounters', 'main'))));
    // ن: الكاشير لا يحذف فاتورة — قفل انحدار.
    await ok('2a cashier delete of sale is denied',
      assertFails(deleteDoc(doc(cashier, 'stores/main/sales', 'sale-2a-f'))));
    // س: قيد مردود — تعديل المدير بصيغة عشوائية مرفوض؛ وبالصيغة الصحيحة ينجح.
    await ok('2a admin update of returnAdjustment with garbage shape is denied',
      assertFails(setDoc(doc(admin, 'stores/main/returnAdjustments', 'sale-closed-return_return'),
        { total: 999 }, { merge: true })));
    await ok('2a admin full-replace update of returnAdjustment with restore shape succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/returnAdjustments', 'sale-closed-return_return'), {
        saleId: 'sale-closed-return', invoiceNo: 997, originalShiftId: 'shift-closed-return',
        shiftNo: 14, total: 60, cash: 60, card: 0, wallet: 0, deliveryFee: 0,
        salesCountDelta: -1, cashierId: CASHIER_UID, returnedBy: CASHIER_UID,
        status: 'recorded', createdAt: serverTimestamp()
      })));
    // ع: بقايا موثَّقة — حذف المدير للفاتورة والحركة يبقى مسموحًا لمسار الاستعادة.
    await seed('stores/main/sales/sale-del-2a', {
      invoiceNo: 30001, cashierId: ADMIN_UID,
      items: [{ productId: 'p1', qty: 1, price: 10 }],
      subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', returned: false, createdAt: serverTimestamp()
    });
    await ok('2a admin delete of sale succeeds (documented restore residual)',
      assertSucceeds(deleteDoc(doc(admin, 'stores/main/sales', 'sale-del-2a'))));
    await seed('stores/main/stockMoves/move-del-2a', {
      productId: 'p1', productName: 'شاي', type: 'out', qty: 1, reason: 'بيع',
      saleId: 'sale-del-2a', source: 'sale', byUserId: ADMIN_UID, createdAt: serverTimestamp()
    });
    await ok('2a admin delete of stockMove succeeds (documented restore residual)',
      assertSucceeds(deleteDoc(doc(admin, 'stores/main/stockMoves', 'move-del-2a'))));

    // ===== ق1 (2026-12-29): تثبيت هوية الفاتورة ومجاميع الوردية على المدير =====
    await seed('stores/main/sales/sale-pin', {
      invoiceNo: 31000, cashierId: CASHIER_UID, shiftId: 'shift-phase2a',
      items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
      total: 10, paymentMethod: 'نقدي', returned: true, createdAt: serverTimestamp()
    });
    await ok('p1 admin un-returning a sale is denied',
      assertFails(setDoc(doc(admin, 'stores/main/sales', 'sale-pin'),
        { returned: false }, { merge: true })));
    await ok('p1 admin renumbering a sale is denied',
      assertFails(setDoc(doc(admin, 'stores/main/sales', 'sale-pin'),
        { invoiceNo: 31001 }, { merge: true })));
    await ok('p1 admin reassigning sale cashier is denied',
      assertFails(setDoc(doc(admin, 'stores/main/sales', 'sale-pin'),
        { cashierId: ADMIN_UID }, { merge: true })));
    await ok('p1 admin moving sale to another shift is denied',
      assertFails(setDoc(doc(admin, 'stores/main/sales', 'sale-pin'),
        { shiftId: 'shift-other' }, { merge: true })));
    await ok('p1 admin full-replace keeping identity succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/sales', 'sale-pin'), {
        invoiceNo: 31000, cashierId: CASHIER_UID, shiftId: 'shift-phase2a',
        items: [{ productId: 'p1', qty: 2, price: 10 }], subtotal: 20, discount: 0, tax: 0,
        total: 20, paymentMethod: 'نقدي', returned: true, createdAt: serverTimestamp()
      })));
    // شفاء قديم: returned نصي ورقم نصي وكاشير فارغ وبلا وردية.
    await seed('stores/main/sales/sale-pin-legacy', {
      invoiceNo: '31002', cashierId: '',
      items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
      total: 10, paymentMethod: 'نقدي', returned: 'false', createdAt: serverTimestamp()
    });
    await ok('p1 admin healing legacy sale identity succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/sales', 'sale-pin-legacy'), {
        invoiceNo: 31002, cashierId: ADMIN_UID, shiftId: 'shift-phase2a',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي', returned: false, createdAt: serverTimestamp()
      })));
    // استعادة قديم فوق 12: إنشاء مدير بشكل الاستعادة يمرّ (حتى 200).
    await ok('p1 admin restore create of 13-line legacy sale succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/sales', 'sale-restore-13'), {
        invoiceNo: 32000, cashierId: ADMIN_UID,
        items: lines13.map(line => ({ productId: line.productId, qty: 1, price: line.unitPrice })),
        subtotal: 220, discount: 0, tax: 0, total: 220,
        paymentMethod: 'نقدي', returned: false, createdAt: serverTimestamp()
      })));
    // وردية: مجاميع حرة بيد المدير مرفوضة، والإغلاق بمعادلته يمرّ.
    await seed('stores/main/shifts/shift-admin-pin', {
      shiftNo: 97, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
      openingCash: 0, deleted: false, totalSales: 100, cashSales: 100,
      cardSales: 0, walletSales: 0, salesCount: 1, deliveryFees: 0
    });
    await ok('p1 admin free shift totalSales edit is denied',
      assertFails(setDoc(doc(admin, 'stores/main/shifts', 'shift-admin-pin'),
        { totalSales: 999 }, { merge: true })));
    await ok('p1 admin free shift cashSales edit is denied',
      assertFails(setDoc(doc(admin, 'stores/main/shifts', 'shift-admin-pin'),
        { cashSales: 0 }, { merge: true })));
    await ok('p1 admin closes cashier shift with equation succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-admin-pin'), {
        status: 'closed', closedAt: 1700003600000, closingCash: 100, expectedCash: 100,
        expensesTotal: 0, cashReturnsOtherShift: 0, cashDifference: 0, deleted: false
      }, { merge: true })));
    await ok('p1 admin reopening a closed shift is denied',
      assertFails(setDoc(doc(admin, 'stores/main/shifts', 'shift-admin-pin'),
        { status: 'open' }, { merge: true })));
    await seed('stores/main/shifts/shift-admin-del', {
      shiftNo: 98, status: 'closed', openedAt: 1700000000000, openedById: CASHIER_UID,
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
      cardSales: 0, walletSales: 0, salesCount: 0
    });
    await ok('p1 admin soft-delete of shift succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/shifts', 'shift-admin-del'),
        { deleted: true }, { merge: true })));
    // مدير يبيع على وردية كاشير: مجاميع بفرق فاتورته تمرّ.
    await seed('stores/main/shifts/shift-admin-sale', {
      shiftNo: 99, status: 'open', openedAt: 1700000000000, openedById: CASHIER_UID,
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
      cardSales: 0, walletSales: 0, salesCount: 0, deliveryFees: 0
    });
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 33000 });
    await ok('p1 admin creates pending request on cashier shift',
      assertSucceeds(setDoc(doc(admin, 'stores/main/saleRequests', 'sale-admin-other'), {
        cashierId: ADMIN_UID, status: 'pending', shiftId: 'shift-admin-sale',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي'
      })));
    const adminSaleBatch = writeBatch(admin);
    adminSaleBatch.set(doc(admin, 'stores/main/saleRequests', 'sale-admin-other'),
      { status: 'completed', saleId: 'sale-admin-other', invoiceNo: 33000, completedAt: serverTimestamp() },
      { merge: true });
    adminSaleBatch.set(doc(admin, 'stores/main/sales', 'sale-admin-other'), {
      invoiceNo: 33000, cashierId: ADMIN_UID, cashierName: 'Admin', saleRequestId: 'sale-admin-other',
      items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, returned: false, shiftId: 'shift-admin-sale',
      kitchenStatus: 'new', createdAt: serverTimestamp()
    });
    adminSaleBatch.set(doc(admin, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 33001, lastSaleId: 'sale-admin-other', lastCashierId: ADMIN_UID }, { merge: true });
    const p1QtyNow = (await getDoc(doc(admin, P))).data().qty;
    adminSaleBatch.set(doc(admin, P),
      { qty: p1QtyNow - 1, updatedAt: serverTimestamp(), updatedBy: ADMIN_UID,
        lastStockMoveId: 'sale-admin-other_p1', lastSaleId: 'sale-admin-other' }, { merge: true });
    adminSaleBatch.set(doc(admin, 'stores/main/stockMoves', 'sale-admin-other_p1'), {
      productId: 'p1', productName: 'شاي', type: 'out', qty: 1, reason: 'بيع',
      saleId: 'sale-admin-other', source: 'sale', byUserId: ADMIN_UID, createdAt: serverTimestamp()
    });
    adminSaleBatch.set(doc(admin, 'stores/main/shifts', 'shift-admin-sale'), {
      totalSales: 10, cashSales: 10, cardSales: 0, walletSales: 0, salesCount: 1,
      deliveryFees: 0, deleted: false, lastSaleId: 'sale-admin-other', updatedAt: serverTimestamp()
    }, { merge: true });
    await ok('p1 admin sale on cashier shift (totals by delta) succeeds',
      assertSucceeds(adminSaleBatch.commit()));

    // ===== خطوة 6: بنود 10/11/20/21/23 =====
    // 10: buyPrice لا تُكتب على منتج؛ القديمة تبقى بلا تغيير
    // أثناء الترحيل وتُحذف، ولا تُستبدل بقيمة جديدة.
    await ok('step6 admin cannot create product with buyPrice',
      assertFails(setDoc(doc(admin, 'stores/main/products', 'p-step6-cost'), {
        name: 'صنف', qty: 1, sellPrice: 10, buyPrice: 7, deleted: false
      })));
    await ok('step6 admin creates product without buyPrice',
      assertSucceeds(setDoc(doc(admin, 'stores/main/products', 'p-step6'), {
        name: 'صنف', qty: 1, sellPrice: 10, deleted: false
      })));
    await seed('stores/main/products/p-step6-legacy',
      { name: 'قديم', qty: 5, sellPrice: 10, buyPrice: 7, deleted: false });
    await ok('step6 admin cannot change legacy buyPrice on product',
      assertFails(setDoc(doc(admin, 'stores/main/products', 'p-step6-legacy'),
        { buyPrice: 9 }, { merge: true })));
    await ok('step6 admin updates legacy product keeping buyPrice unchanged',
      assertSucceeds(setDoc(doc(admin, 'stores/main/products', 'p-step6-legacy'),
        { name: 'قديم محدث' }, { merge: true })));
    await ok('step6 admin deletes legacy buyPrice (migration)',
      assertSucceeds(updateDoc(doc(admin, 'stores/main/products', 'p-step6-legacy'),
        { buyPrice: deleteField() })));
    // 23: حدود منتج/فئة/مورّد/مصروف.
    await ok('step6 product with 51 sizes is denied',
      assertFails(setDoc(doc(admin, 'stores/main/products', 'p-step6-sizes'), {
        name: 'صنف', qty: 1, sellPrice: 10, deleted: false,
        sizes: Array.from({ length: 51 }, (_, i) => ({ name: 'حجم' + i, price: 10 }))
      })));
    await ok('step6 product with 101-char category is denied',
      assertFails(setDoc(doc(admin, 'stores/main/products', 'p-step6-cat'), {
        name: 'صنف', qty: 1, sellPrice: 10, deleted: false, category: 'ف'.repeat(101)
      })));
    await ok('step6 category with 201-char name is denied',
      assertFails(setDoc(doc(admin, 'stores/main/categories', 'cat-step6'),
        { name: 'ف'.repeat(201), deleted: false })));
    await ok('step6 supplier with 201-char name is denied',
      assertFails(setDoc(doc(admin, 'stores/main/suppliers', 'sup-step6'),
        { name: 'م'.repeat(201), deleted: false })));
    await ok('step6 expense above money cap is denied',
      assertFails(setDoc(doc(admin, 'stores/main/expenses', 'exp-step6'),
        { amount: 100000001, deleted: false })));
    await ok('step6 expense at money cap succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/expenses', 'exp-step6'),
        { amount: 100000000, deleted: false })));
    // 11: سقف رسوم التوصيل في الإعدادات والطلب والفاتورة.
    await ok('step6 settings deliveryFee above 100000 is denied',
      assertFails(setDoc(doc(admin, 'stores/main/settings', 'main'),
        { deliveryFee: 100001 }, { merge: true })));
    await ok('step6 settings 31 delivery zones is denied',
      assertFails(setDoc(doc(admin, 'stores/main/settings', 'main'), {
        deliveryZones: Array.from({ length: 31 }, (_, i) => ({ name: 'منطقة' + i, fee: 10 }))
      }, { merge: true })));
    await ok('step6 settings deliveryFee at cap succeeds',
      assertSucceeds(setDoc(doc(admin, 'stores/main/settings', 'main'),
        { deliveryFee: 100000 }, { merge: true })));
    await ok('step6 sale request deliveryFee above cap is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-step6-fee'), {
        cashierId: CASHIER_UID, status: 'pending',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        deliveryFee: 100001, total: 100011, paymentMethod: 'نقدي'
      })));
    // بيع توصيل شرعي عند السقف، ثم محاولة تجاوزه في الفاتورة وحدها.
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 50000 });
    for (const [id, invoiceNo, subtotal, fee] of [
      ['sale-step6-delivery', 50000, 10, 100000],
      ['sale-step6-delivery-over', 50001, 9, 100001]
    ]) {
      await ok('step6 delivery request at fee cap ' + id,
        assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', id), {
          cashierId: CASHIER_UID, status: 'pending',
          items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
          deliveryFee: 100000, total: 100010, paymentMethod: 'نقدي',
          restaurantOrder: { orderType: 'delivery', reference: '', note: '' },
          customer: { name: 'عميل', phone: '01001234567', address: 'عنوان' }
        })));
      const b = writeBatch(cashier);
      b.set(doc(cashier, 'stores/main/saleRequests', id),
        { status: 'completed', saleId: id, invoiceNo, completedAt: serverTimestamp() }, { merge: true });
      b.set(doc(cashier, 'stores/main/sales', id), {
        invoiceNo, cashierId: CASHIER_UID, saleRequestId: id,
        items: [{ productId: 'p1', qty: 1, unitPrice: subtotal, lineDiscount: 0 }],
        subtotal, discount: 0, tax: 0, deliveryFee: fee, total: 100010,
        paymentMethod: 'نقدي', received: 100010, change: 0, returned: false,
        deliveryStatus: 'new', kitchenStatus: 'new',
        customerId: '01001234567', customerName: 'عميل', customerAddress: 'عنوان',
        restaurantOrder: { orderType: 'delivery', reference: '', note: '' },
        createdAt: serverTimestamp()
      });
      b.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
        { nextInvoiceNo: invoiceNo + 1, lastSaleId: id, lastCashierId: CASHIER_UID }, { merge: true });
      await ok('step6 delivery sale fee ' + fee + (fee > 100000 ? ' denied' : ' succeeds'),
        fee > 100000 ? assertFails(b.commit()) : assertSucceeds(b.commit()));
    }
    // 20: يتيمة مغلقة لا تُقرأ، والمفتوحة تُقرأ وتُدرج، ومصروفها كذلك.
    await seed('stores/main/shifts/shift-orphan-closed', {
      shiftNo: 500, status: 'closed', openedAt: 1700000000000, openedById: '',
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
      cardSales: 0, walletSales: 0, salesCount: 0
    });
    await seed('stores/main/shifts/shift-orphan-open', {
      shiftNo: 501, status: 'open', openedAt: 1700000000000, openedById: '',
      openingCash: 0, deleted: false, totalSales: 0, cashSales: 0,
      cardSales: 0, walletSales: 0, salesCount: 0
    });
    await seed('stores/main/expenses/exp-orphan-closed',
      { amount: 10, date: 1700000000000, shiftId: 'shift-orphan-closed', deleted: false });
    await seed('stores/main/expenses/exp-orphan-open',
      { amount: 10, date: 1700000000000, shiftId: 'shift-orphan-open', deleted: false });
    await ok('step6 cashier cannot read closed orphan shift',
      assertFails(getDoc(doc(cashier, 'stores/main/shifts', 'shift-orphan-closed'))));
    await ok('step6 cashier reads open orphan shift',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/shifts', 'shift-orphan-open'))));
    await ok('step6 cashier lists open orphan shifts',
      assertSucceeds(getDocs(query(collection(cashier, 'stores/main/shifts'),
        where('openedById', '==', ''), where('status', '==', 'open')))));
    await ok('step6 cashier cannot read expense of closed orphan shift',
      assertFails(getDoc(doc(cashier, 'stores/main/expenses', 'exp-orphan-closed'))));
    await ok('step6 cashier reads expense of open orphan shift',
      assertSucceeds(getDoc(doc(cashier, 'stores/main/expenses', 'exp-orphan-open'))));
    // 21: قفزة صغيرة فوق العدّاد (كانت تمر حتى +10000) مرفوضة.
    await seed('stores/main/invoiceCounters/main', { nextInvoiceNo: 40000 });
    await ok('step6 pending request for small counter jump',
      assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'sale-step6-jump'), {
        cashierId: CASHIER_UID, status: 'pending',
        items: [{ productId: 'p1', qty: 1, price: 10 }], subtotal: 10, discount: 0, tax: 0,
        total: 10, paymentMethod: 'نقدي'
      })));
    const jump6 = writeBatch(cashier);
    jump6.set(doc(cashier, 'stores/main/saleRequests', 'sale-step6-jump'),
      { status: 'completed', saleId: 'sale-step6-jump', invoiceNo: 40005, completedAt: serverTimestamp() },
      { merge: true });
    jump6.set(doc(cashier, 'stores/main/sales', 'sale-step6-jump'), {
      invoiceNo: 40005, cashierId: CASHIER_UID, saleRequestId: 'sale-step6-jump',
      items: [{ productId: 'p1', qty: 1, unitPrice: 10, lineDiscount: 0 }],
      subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', received: 10, change: 0, returned: false,
      createdAt: serverTimestamp()
    });
    jump6.set(doc(cashier, 'stores/main/invoiceCounters', 'main'),
      { nextInvoiceNo: 40006, lastSaleId: 'sale-step6-jump', lastCashierId: CASHIER_UID }, { merge: true });
    await ok('step6 small invoice jump above counter is denied',
      assertFails(jump6.commit()));
    // 23: طلب استرجاع لفاتورة مرتجعة بصيغة قديمة مرفوض من الإنشاء.
    await seed('stores/main/sales/sale-step6-returned-legacy', {
      invoiceNo: 700, cashierId: CASHIER_UID, items: [{ productId: 'p1', qty: 1 }],
      subtotal: 10, discount: 0, tax: 0, total: 10, paymentMethod: 'نقدي',
      received: 10, change: 0, status: 'returned', createdAt: serverTimestamp()
    });
    await ok('step6 return request for legacy-returned sale is denied',
      assertFails(setDoc(doc(cashier, 'stores/main/returnRequests', 'ret-step6'), {
        cashierId: CASHIER_UID, status: 'pending', saleId: 'sale-step6-returned-legacy',
        items: [{ productId: 'p1', qty: 1 }]
      })));

    assert.ok(passed >= 40, `expected at least 40 checks, got ${passed}`);
    console.log(`firestore rules emulator tests: OK (${passed} checks)`);
  } finally {
    await testEnv.clearFirestore();
    await testEnv.cleanup();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
