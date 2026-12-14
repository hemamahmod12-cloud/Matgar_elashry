/* اختبار تنفيذي لقواعد النموذج الجديد stores/{storeId}.
   التشغيل: npx firebase emulators:exec --only firestore --project demo-matgar-staging "node tests/firestore-rules-emulator.test.cjs"
   (يحتاج Java للمحاكي؛ يعمل في CI عبر .github/workflows/firestore-rules-emulator.yml) */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment
} = require('@firebase/rules-unit-testing');
const { doc, getDoc, setDoc, collection, getDocs, query, where, serverTimestamp } = require('firebase/firestore');

const PROJECT_ID = process.env.FIRESTORE_TEST_PROJECT || 'demo-matgar-staging';
const ADMIN_UID = 'admin-uid-001';
const CASHIER_UID = 'cashier-uid-001';
const OTHER_CASHIER_UID = 'cashier-uid-002';

(async () => {
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: fs.readFileSync('firestore.rules', 'utf8') }
  });
  try {
    // تجهيز بيانات بلا قواعد: مستخدمون نشطون + فاتورة للكاشير الأول.
    await testEnv.withSecurityRulesDisabled(async context => {
      const db = context.firestore();
      await setDoc(doc(db, 'stores/main/users', ADMIN_UID), { name: 'Admin', username: 'admin', role: 'admin', active: true });
      await setDoc(doc(db, 'stores/main/users', CASHIER_UID), { name: 'Cashier', username: 'cashier', role: 'cashier', active: true });
      await setDoc(doc(db, 'stores/main/users', OTHER_CASHIER_UID), { name: 'Cashier2', username: 'cashier2', role: 'cashier', active: true });
      await setDoc(doc(db, 'stores/main/sales', 'sale-1'), {
        invoiceNo: 1001, cashierId: CASHIER_UID, cashierName: 'Cashier',
        items: [{ productId: 'p1', qty: 1 }], subtotal: 10, discount: 0, tax: 0, total: 10,
        paymentMethod: 'نقدي', returned: false, kitchenStatus: 'new'
      });
      await setDoc(doc(db, 'stores/main/invoiceCounters', 'main'), { nextInvoiceNo: 1000 });
    });

    const unauthenticated = testEnv.unauthenticatedContext().firestore();
    const admin = testEnv.authenticatedContext(ADMIN_UID).firestore();
    const cashier = testEnv.authenticatedContext(CASHIER_UID).firestore();
    const otherCashier = testEnv.authenticatedContext(OTHER_CASHIER_UID).firestore();

    // غير المسجّل: كل شيء مرفوض.
    await assertFails(getDoc(doc(unauthenticated, 'stores/main/products', 'p1')));
    // النموذج القديم مرفوض تمامًا حتى للمدير.
    await assertFails(getDoc(doc(admin, 'storeData/products')));
    await assertFails(getDoc(doc(admin, 'auditLog', 'x')));

    // المنتجات: قراءة للموظفين، كتابة كاملة للمدير فقط؛ والكاشير ينقص
    // الكمية فقط وقت البيع (لا يغيّر السعر أو الاسم).
    const product = { name: 'شاي', buyPrice: 5, sellPrice: 10, qty: 20, minQty: 5, deleted: false };
    await assertSucceeds(setDoc(doc(admin, 'stores/main/products', 'p1'), product));
    await assertSucceeds(getDoc(doc(cashier, 'stores/main/products', 'p1')));
    await assertFails(setDoc(doc(cashier, 'stores/main/products', 'p2'), product));
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/products', 'p1'), { qty: 19, updatedAt: serverTimestamp(), updatedBy: CASHIER_UID }, { merge: true }));
    await assertFails(setDoc(doc(cashier, 'stores/main/products', 'p1'), { sellPrice: 99 }, { merge: true }));

    // الفواتير: الكاشير يقرأ فواتيره فقط، وينشئ فاتورة صحيحة كاملة من
    // المتصفح (معاملة البيع)؛ وفاتورة ناقصة أو بإجمالي خاطئ تُرفض.
    await assertSucceeds(getDoc(doc(cashier, 'stores/main/sales', 'sale-1')));
    await assertFails(getDoc(doc(otherCashier, 'stores/main/sales', 'sale-1')));
    await assertSucceeds(getDoc(doc(admin, 'stores/main/sales', 'sale-1')));
    await assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-2'), { invoiceNo: 1002, cashierId: CASHIER_UID, total: 5 }));
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-2'), {
      invoiceNo: 1002, cashierId: CASHIER_UID, cashierName: 'Cashier',
      items: [{ productId: 'p1', qty: 1 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي', received: 10, returned: false, createdAt: serverTimestamp()
    }));
    await assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-3'), {
      invoiceNo: 1003, cashierId: CASHIER_UID, cashierName: 'Cashier',
      items: [{ productId: 'p1', qty: 1 }], subtotal: 10, discount: 0, tax: 0, total: 999,
      paymentMethod: 'نقدي', received: 999, returned: false, createdAt: serverTimestamp()
    }));
    // ... لكن يحدّث حالة المطبخ فقط.
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-1'), { kitchenStatus: 'preparing' }, { merge: true }));
    await assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-1'), { total: 999 }, { merge: true }));
    // ... ويعلّم فاتورته مرتجعة (مرة واحدة فقط).
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/sales', 'sale-1'), { returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID }, { merge: true }));
    await assertFails(setDoc(doc(cashier, 'stores/main/sales', 'sale-1'), { returned: true, returnedAt: serverTimestamp(), returnedBy: CASHIER_UID }, { merge: true }));
    // استعلام مبيعات الكاشير بفلتر cashierId يعمل؛ وبدون فلتر يُرفض.
    await assertSucceeds(getDocs(query(collection(cashier, 'stores/main/sales'), where('cashierId', '==', CASHIER_UID))));
    await assertFails(getDocs(collection(cashier, 'stores/main/sales')));

    // المستخدمون: الكاشير يقرأ سجله فقط؛ المدير يقرأ الكل ويعدّل.
    await assertSucceeds(getDoc(doc(cashier, 'stores/main/users', CASHIER_UID)));
    await assertFails(getDoc(doc(cashier, 'stores/main/users', ADMIN_UID)));
    await assertSucceeds(setDoc(doc(admin, 'stores/main/users', 'new-uid'), { name: 'N', username: 'n', role: 'cashier', active: true }));
    await assertFails(setDoc(doc(cashier, 'stores/main/users', 'new-uid-2'), { name: 'N', username: 'n2', role: 'cashier', active: true }));

    // طلب بيع صحيح من الكاشير يُقبل؛ وطلب بإجمالي خاطئ يُرفض.
    const saleRequest = {
      cashierId: CASHIER_UID, status: 'pending',
      items: [{ productId: 'p1', qty: 1 }], subtotal: 10, discount: 0, tax: 0, total: 10,
      paymentMethod: 'نقدي'
    };
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-1'), saleRequest));
    await assertFails(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-2'), { ...saleRequest, total: 999 }));
    // إكمال طلب البيع: صاحبه فقط، من pending إلى completed.
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/saleRequests', 'req-1'), { status: 'completed', saleId: 'sale-2', invoiceNo: 1002, completedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(otherCashier, 'stores/main/saleRequests', 'req-1'), { status: 'completed', saleId: 'sale-2', invoiceNo: 1002, completedAt: serverTimestamp() }, { merge: true }));

    // حركات المخزون: الكاشير ينشئ حركة صحيحة باسمه فقط.
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/stockMoves', 'm1'), { type: 'out', productId: 'p1', qty: 1, saleId: 'sale-1', source: 'sale', byUserId: CASHIER_UID, createdAt: serverTimestamp() }));
    await assertFails(setDoc(doc(cashier, 'stores/main/stockMoves', 'm2'), { type: 'out', productId: 'p1', qty: 1, saleId: 'sale-1', source: 'sale', byUserId: OTHER_CASHIER_UID, createdAt: serverTimestamp() }));
    // حركة يدوية (توريد/هالك/تسوية/رصيد افتتاحي): بلا فاتورة، لكن بمصدر manual.
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/stockMoves', 'm3'), { type: 'in', productId: 'p1', qty: 5, saleId: '', source: 'manual', byUserId: CASHIER_UID, createdAt: serverTimestamp() }));
    // حركة بيع بلا saleId تُرفض؛ وحركة بلا مصدر تُرفض.
    await assertFails(setDoc(doc(cashier, 'stores/main/stockMoves', 'm4'), { type: 'out', productId: 'p1', qty: 1, saleId: '', source: 'sale', byUserId: CASHIER_UID, createdAt: serverTimestamp() }));
    await assertFails(setDoc(doc(cashier, 'stores/main/stockMoves', 'm5'), { type: 'out', productId: 'p1', qty: 1, saleId: 'sale-1', byUserId: CASHIER_UID, createdAt: serverTimestamp() }));

    // عدّاد الفواتير: الكاشير يزيده بمقدار 1 فقط.
    await assertSucceeds(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'main'), { nextInvoiceNo: 1001, updatedAt: serverTimestamp() }, { merge: true }));
    await assertFails(setDoc(doc(cashier, 'stores/main/invoiceCounters', 'main'), { nextInvoiceNo: 1003, updatedAt: serverTimestamp() }, { merge: true }));

    console.log('firestore rules emulator tests: OK');
  } finally {
    await testEnv.clearFirestore();
    await testEnv.cleanup();
  }
})().catch(error => {
  console.error(error);
  process.exit(1);
});
