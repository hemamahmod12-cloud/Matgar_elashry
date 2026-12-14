/* واجهة العميل للهيكل الجديد؛ كل عنصر يُحفظ كمستند مستقل داخل stores/{storeId}. */
(function (global) {
  'use strict';

  const queryStore = global.location && typeof global.location.search === 'string'
    ? new URLSearchParams(global.location.search).get('store')
    : '';
  const STORE_ID = String(global.__MATGAR_STORE_ID__ || queryStore || 'main').trim() || 'main';
  const TIMEOUT_MS = 30000;

  function db() {
    if (!global.firebase || !global.firebase.firestore) {
      throw new Error('Firebase Firestore غير متاح');
    }
    return global.firebase.firestore();
  }

  function functionsApi() {
    if (!global.firebase || !global.firebase.app || !global.firebase.functions) {
      throw new Error('Firebase Functions غير متاحة');
    }
    return global.firebase.app().functions('europe-west1');
  }

  function collection(name) {
    return db().collection('stores').doc(STORE_ID).collection(name);
  }

  function createId() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function documentId(value, fallback) {
    const id = String(value ?? '').trim();
    return id || fallback || createId();
  }

  async function readCollection(name) {
    const snapshot = await collection(name).get();
    return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
  }

  // قراءة بفلتر — للكاشير: مبيعاته هو فقط (القواعد تمنع قراءة مبيعات غيره).
  async function readFiltered(name, field, op, value) {
    const snapshot = await collection(name).where(field, op, value).get();
    return snapshot.docs.map(item => ({ id: item.id, ...item.data() }));
  }

  // الكاشير يقرأ سجله هو فقط + مبيعاته هو فقط؛ المدير يقرأ كل شيء.
  // currentUser اختياري: قبل تسجيل الدخول يُقرأ كل شيء (وأي رفض من القواعد
  // يلتقطه loadAll كالمعتاد ويحوّل للوضع الاحتياطي).
  async function readState(currentUser) {
    const isCashier = !!(currentUser && currentUser.role === 'cashier');
    const usersPromise = isCashier
      ? collection('users').doc(String(currentUser.id)).get()
        .then(snap => (snap.exists ? [{ id: snap.id, ...snap.data() }] : []))
      : readCollection('users');
    const salesPromise = isCashier
      ? readFiltered('sales', 'cashierId', '==', String(currentUser.id))
      : readCollection('sales');
    const [products, sales, stockMoves, categories, settings, users, suppliers, parkedOrders, expenses] = await Promise.all([
      readCollection('products'),
      salesPromise,
      readCollection('stockMoves'),
      readCollection('categories'),
      collection('settings').doc('main').get(),
      usersPromise,
      readCollection('suppliers'),
      readCollection('parkedOrders'),
      readCollection('expenses')
    ]);
    return {
      products: products.filter(item => item.deleted !== true),
      sales: sales.sort((a, b) => Number(b.date || b.createdAt?.toMillis?.() || 0) - Number(a.date || a.createdAt?.toMillis?.() || 0)),
      moves: stockMoves.sort((a, b) => Number(b.date || b.createdAt?.toMillis?.() || 0) - Number(a.date || a.createdAt?.toMillis?.() || 0)),
      categories: categories.filter(item => item.deleted !== true).map(item => String(item.name || '')).filter(Boolean),
      settings: settings.exists ? settings.data() : {},
      // أي مستخدم قديم من غير حقل active يُعامل كنشط (active: true) — الحقل ده
      // إلزامي عند السيرفر (assertActiveStaff)، والمستخدمون المهاجرون من storeData
      // اتنقلوا من غيره. قيمة false الصريحة محفوظة زي ما هي (إيقاف متعمَّد).
      users: users.filter(item => item.deleted !== true).map(item => ({ ...item, active: item.active !== false })),
      suppliers: suppliers.filter(item => item.deleted !== true).map(item => typeof item === 'string' ? { name: item } : item),
      parked: parkedOrders.filter(item => item.deleted !== true),
      expenses: expenses.filter(item => item.deleted !== true)
    };
  }

  function normalizeCategoryId(value, index) {
    return String(value || '')
      .trim()
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '-')
      .replace(/^-+|-+$/g, '') || `category-${index + 1}`;
  }

  async function writeState(name, value) {
    if (name === 'settings') {
      await collection('settings').doc('main').set(value || {}, { merge: true });
      return true;
    }
    const entries = Array.isArray(value) ? value : [];
    const writer = db().bulkWriter();
    entries.forEach((item, index) => {
      const id = name === 'categories'
        ? normalizeCategoryId(item, index)
        : documentId(item && item.id, `${name}-${index + 1}`);
      const data = name === 'categories'
        ? { name: String(item || ''), deleted: false }
        : (name === 'suppliers' && typeof item === 'string' ? { name: item, deleted: false } : { ...item });
      writer.set(collection(name === 'moves' ? 'stockMoves' : name === 'parked' ? 'parkedOrders' : name).doc(id), data, { merge: true });
    });
    await writer.close();
    return true;
  }

  function subscribeCollection(name, onChange, onError) {
    return collection(name).onSnapshot(snapshot => {
      onChange(snapshot.docs.map(item => ({ id: item.id, ...item.data() })));
    }, onError);
  }

  // اشتراك الكاشير في مبيعاته هو فقط (اشتراك غير مفلتر مرفوض من القواعد).
  function subscribeOwnSales(cashierId, onChange, onError) {
    return collection('sales').where('cashierId', '==', String(cashierId)).onSnapshot(snapshot => {
      onChange(snapshot.docs.map(item => ({ id: item.id, ...item.data() })));
    }, onError);
  }

  // تحديث حالة المطبخ فقط — القواعد تسمح للموظف بتغيير حقول المطبخ فقط على الفاتورة.
  async function updateSaleKitchenStatus(saleId, patch) {
    const allowed = {};
    if (patch.kitchenStatus !== undefined) allowed.kitchenStatus = patch.kitchenStatus;
    if (patch.kitchenUpdatedAt !== undefined) allowed.kitchenUpdatedAt = patch.kitchenUpdatedAt;
    if (patch.kitchenCreatedAt !== undefined) allowed.kitchenCreatedAt = patch.kitchenCreatedAt;
    await collection('sales').doc(String(saleId)).update(allowed);
    return true;
  }

  function subscribeProducts(onChange, onError) {
    return subscribeCollection('products', items => {
      onChange(items.filter(item => item.deleted !== true).sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar')));
    }, onError);
  }

  async function createSaleRequest(payload, providedRequestId) {
    const requestId = providedRequestId || createId();
    await collection('saleRequests').doc(requestId).set({
      ...payload,
      status: 'pending',
      createdAt: global.firebase.firestore.FieldValue.serverTimestamp()
    });
    return requestId;
  }

  async function processSaleRequest(requestId) {
    try {
      const result = await Promise.race([
        functionsApi().httpsCallable('processSaleRequest')({ storeId: STORE_ID, requestId }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS))
      ]);
      return result.data;
    } catch (err) {
      console.error('خطأ معالجة طلب البيع:', err);
      throw err;
    }
  }

  async function createReturnRequest(payload) {
    const requestId = createId();
    await collection('returnRequests').doc(requestId).set({
      ...payload,
      status: 'pending',
      createdAt: global.firebase.firestore.FieldValue.serverTimestamp()
    });
    return requestId;
  }

  async function processReturnRequest(requestId) {
    try {
      const result = await Promise.race([
        functionsApi().httpsCallable('processReturnRequest')({ storeId: STORE_ID, requestId }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS))
      ]);
      return result.data;
    } catch (err) {
      console.error('خطأ معالجة طلب الاسترجاع:', err);
      throw err;
    }
  }

  // حذف مستخدم نهائيًا من السيرفر (حساب Auth + سجل الموظف). السيرفر بيرفض لو
  // اللي بيحذف مش مدير، أو الهدف هو نفسه، أو الهدف آخر مدير في المتجر.
  async function adminDeleteUserAccount(targetUid) {
    try {
      const result = await Promise.race([
        functionsApi().httpsCallable('adminDeleteUserAccount')({ storeId: STORE_ID, targetUid }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS))
      ]);
      return result.data;
    } catch (err) {
      console.error('خطأ حذف المستخدم:', err);
      throw err;
    }
  }

  // مسح بيانات التجربة نهائيًا من السحابة (مدير فقط، بتأكيد صريح من السيرفر).
  async function wipeTestData() {
    try {
      const result = await Promise.race([
        functionsApi().httpsCallable('wipeTestData')({ storeId: STORE_ID, confirm: 'WIPE-ALL-TEST-DATA' }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), TIMEOUT_MS))
      ]);
      return result.data;
    } catch (err) {
      console.error('خطأ مسح بيانات التجربة:', err);
      throw err;
    }
  }

  global.MatgarCollections = Object.freeze({
    collection,
    readCollection,
    readState,
    writeState,
    subscribeCollection,
    subscribeProducts,
    createSaleRequest,
    processSaleRequest,
    createReturnRequest,
    processReturnRequest,
    adminDeleteUserAccount,
    wipeTestData,
    subscribeOwnSales,
    updateSaleKitchenStatus
  });
}(window));
