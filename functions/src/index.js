'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { setGlobalOptions } = require('firebase-functions/v2');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');

initializeApp();
setGlobalOptions({ region: 'europe-west1', maxInstances: 10 });

const db = getFirestore();
const MONEY_EPSILON = 0.01;

function storeRef(storeId) {
  return db.collection('stores').doc(storeId);
}

function numberOrZero(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function roundCents(value) {
  return Math.round(numberOrZero(value) * 100) / 100;
}

function assertRequestAuth(request) {
  if (!request.auth) {
    throw new HttpsError('unauthenticated', 'يجب تسجيل الدخول أولًا');
  }
}

function assertText(value, message) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new HttpsError('invalid-argument', message);
  }
}

async function assertActiveStaff(uid, storeId) {
  const snapshot = await storeRef(storeId).collection('users').doc(uid).get();
  if (!snapshot.exists || snapshot.data().active !== true) {
    throw new HttpsError('permission-denied', 'المستخدم غير نشط أو غير مسجل');
  }
  const role = snapshot.data().role;
  if (!['admin', 'cashier'].includes(role)) {
    throw new HttpsError('permission-denied', 'الدور غير مسموح');
  }
  return snapshot.data();
}

// عيب 28 — مرآة منطق العميل (resolveSalePayment في
// collections-repository.js وvalidatePayment في sale-calculator.js):
// الدفع المقسّم «تقسيم» بأجزاء paymentParts، لا طريقة واحدة فقط.
// لا تُنشر هذه الدوال (خطة Spark) — العميل يستخدم معاملة المتصفح،
// لكن أي استدعاء مستقبلي لـ processSaleRequest يجب أن يقبل التقسيم
// ويتحقق منه بنفس قواعد العميل بالقرش: أجزاء 1–3 بطرق معروفة غير
// مكررة، موجبة عند تعددها، مجموعها الإجمالي تمامًا، والطريقة مطابقة
// لها («تقسيم» لأكثر من جزء). النقدي المسلَّم cashReceived — لا
// received التي تساوي الإجمالي + الباقي تاريخيًا — هو ما يُقارن بجزء
// النقدي؛ وطلب قديم بلا cashReceived يُشتق منه كما في العميل.
const SPLIT_METHODS = ['نقدي', 'بطاقة', 'محفظة'];

function centsOf(value) {
  return Math.round(numberOrZero(value) * 100);
}

function resolveSalePayment(saleRequest, total) {
  let parts;
  if (Array.isArray(saleRequest.paymentParts)) {
    const raw = saleRequest.paymentParts;
    if (raw.length < 1 || raw.length > 3) {
      throw new HttpsError('invalid-argument', 'أجزاء الدفع غير صالحة');
    }
    const seen = new Set();
    parts = raw.map(part => {
      const method = part && String(part.method || '');
      const amount = Number(part && part.amount);
      if (!SPLIT_METHODS.includes(method) || seen.has(method)
        || !Number.isFinite(amount) || amount < 0
        || (raw.length > 1 && amount <= 0)) {
        throw new HttpsError('invalid-argument', 'أجزاء الدفع غير صالحة');
      }
      seen.add(method);
      return { method, amount: roundCents(amount) };
    });
    parts = SPLIT_METHODS
      .filter(method => seen.has(method))
      .map(method => parts.find(part => part.method === method));
    const partsTotal = parts.reduce((sum, part) => sum + part.amount, 0);
    if (centsOf(partsTotal) !== centsOf(total)) {
      throw new HttpsError('failed-precondition', 'مجموع أجزاء الدفع لا يساوي إجمالي الفاتورة');
    }
  } else if (SPLIT_METHODS.includes(saleRequest.paymentMethod)) {
    parts = [{ method: saleRequest.paymentMethod, amount: roundCents(total) }];
  } else {
    throw new HttpsError('invalid-argument', 'طريقة الدفع غير صالحة');
  }
  const paymentMethod = parts.length > 1 ? 'تقسيم' : parts[0].method;
  if (saleRequest.paymentMethod && saleRequest.paymentMethod !== paymentMethod) {
    throw new HttpsError('invalid-argument', 'طريقة الدفع لا تطابق أجزاء الدفع');
  }
  const amountOf = method => {
    const part = parts.find(item => item.method === method);
    return part ? part.amount : 0;
  };
  const cashAmount = amountOf('نقدي');
  const walletAmount = amountOf('محفظة');
  const nonCashAmount = roundCents(total - cashAmount);
  let cashReceived;
  if (saleRequest.cashReceived !== undefined && saleRequest.cashReceived !== null) {
    cashReceived = roundCents(saleRequest.cashReceived);
    if (!(cashReceived >= 0)) {
      throw new HttpsError('invalid-argument', 'المبلغ المستلم غير صالح');
    }
  } else {
    const legacyReceived = roundCents(saleRequest.received);
    cashReceived = cashAmount > 0
      ? roundCents(Math.max(0, legacyReceived - nonCashAmount))
      : 0;
    if (cashAmount === 0 && saleRequest.received !== undefined
      && Math.abs(legacyReceived - total) > MONEY_EPSILON) {
      throw new HttpsError('invalid-argument', 'مبلغ البطاقة/المحفظة يجب أن يساوي الإجمالي');
    }
  }
  if (cashAmount > 0 && centsOf(cashReceived) < centsOf(cashAmount)) {
    throw new HttpsError('failed-precondition', 'المبلغ المستلم أقل من جزء النقدي');
  }
  if (cashAmount === 0 && total > 0 && cashReceived > 0) {
    throw new HttpsError('invalid-argument', 'لا باقي نقدي بلا جزء نقدي في الفاتورة');
  }
  if (walletAmount > 0 && saleRequest.walletBalance !== undefined
    && saleRequest.walletBalance !== null
    && centsOf(saleRequest.walletBalance) < centsOf(walletAmount)) {
    throw new HttpsError('failed-precondition', 'رصيد المحفظة أقل من جزء المحفظة');
  }
  const change = roundCents(cashReceived - cashAmount);
  return {
    parts,
    paymentMethod,
    cashAmount,
    cashReceived,
    received: roundCents(total + change),
    change
  };
}

function validatePayment(saleRequest, total) {
  return resolveSalePayment(saleRequest, total);
}

exports.processSaleRequest = onCall(async request => {
  assertRequestAuth(request);
  const storeId = String(request.data?.storeId || 'main');
  const requestId = String(request.data?.requestId || '');
  assertText(requestId, 'رقم طلب البيع مطلوب');
  await assertActiveStaff(request.auth.uid, storeId);

  const store = storeRef(storeId);
  const requestRef = store.collection('saleRequests').doc(requestId);

  return db.runTransaction(async transaction => {
    const requestSnapshot = await transaction.get(requestRef);
    if (!requestSnapshot.exists) {
      throw new HttpsError('not-found', 'طلب البيع غير موجود');
    }

    const saleRequest = requestSnapshot.data();
    if (saleRequest.cashierId !== request.auth.uid) {
      throw new HttpsError('permission-denied', 'طلب البيع لا يخص المستخدم الحالي');
    }
    if (saleRequest.status === 'completed') {
      return { status: 'completed', saleId: saleRequest.saleId, invoiceNo: saleRequest.invoiceNo };
    }
    if (saleRequest.status !== 'pending') {
      throw new HttpsError('failed-precondition', 'حالة طلب البيع غير صالحة');
    }
    if (!Array.isArray(saleRequest.items) || saleRequest.items.length === 0) {
      throw new HttpsError('invalid-argument', 'لا توجد أصناف في الطلب');
    }

    const counterRef = store.collection('invoiceCounters').doc('main');
    const counterSnapshot = await transaction.get(counterRef);
    const productRefs = saleRequest.items.map(item => {
      const productId = String(item.productId || '');
      if (!productId) throw new HttpsError('invalid-argument', 'معرف المنتج مطلوب');
      return store.collection('products').doc(productId);
    });
    const productSnapshots = await Promise.all(productRefs.map(ref => transaction.get(ref)));

    const items = [];
    let subtotal = 0;
    productSnapshots.forEach((snapshot, index) => {
      if (!snapshot.exists) throw new HttpsError('failed-precondition', 'أحد المنتجات غير موجود');
      const product = snapshot.data();
      const requested = saleRequest.items[index];
      const qty = Number(requested.qty);
      if (!Number.isInteger(qty) || qty <= 0) {
        throw new HttpsError('invalid-argument', 'كمية المنتج غير صالحة');
      }
      if (product.deleted === true || numberOrZero(product.qty) < qty) {
        throw new HttpsError('failed-precondition', `المخزون غير كافٍ للمنتج: ${product.name}`);
      }
      const unitPrice = roundCents(product.sellPrice);
      const lineDiscount = roundCents(Math.max(0, Math.min(numberOrZero(requested.lineDiscount), unitPrice * qty)));
      subtotal = roundCents(subtotal + (unitPrice * qty) - lineDiscount);
      items.push({
        ref: productRefs[index],
        product,
        qty,
        unitPrice,
        lineDiscount
      });
    });

    const discount = roundCents(Math.max(0, Math.min(numberOrZero(saleRequest.discount), subtotal)));
    const tax = roundCents(Math.max(0, numberOrZero(saleRequest.tax)));
    const total = roundCents(subtotal - discount + tax);
    if (Math.abs(numberOrZero(saleRequest.total) - total) > MONEY_EPSILON) {
      throw new HttpsError('failed-precondition', 'إجمالي الطلب لا يطابق الأسعار الحالية');
    }
    const payment = validatePayment(saleRequest, total);

    const invoiceNo = counterSnapshot.exists ? numberOrZero(counterSnapshot.data().nextInvoiceNo) : 1000;
    const now = FieldValue.serverTimestamp();
    const saleRef = store.collection('sales').doc();
    const sale = {
      invoiceNo,
      cashierId: request.auth.uid,
      cashierName: String(saleRequest.cashierName || ''),
      shiftId: saleRequest.shiftId ? String(saleRequest.shiftId) : null,
      items: items.map(item => ({
        productId: item.ref.id,
        nameSnapshot: String(item.product.name || ''),
        qty: item.qty,
        unitPrice: item.unitPrice,
        buyPrice: roundCents(item.product.buyPrice),
        lineDiscount: item.lineDiscount
      })),
      subtotal,
      discount,
      tax,
      total,
      paymentMethod: payment.paymentMethod,
      paymentParts: payment.parts,
      cashReceived: payment.cashReceived,
      received: payment.received,
      change: payment.change,
      returned: false,
      createdAt: now
    };

    transaction.create(saleRef, sale);
    transaction.set(counterRef, { nextInvoiceNo: invoiceNo + 1, updatedAt: now }, { merge: true });
    items.forEach(item => {
      transaction.update(item.ref, {
        qty: numberOrZero(item.product.qty) - item.qty,
        updatedAt: now,
        updatedBy: request.auth.uid
      });
      transaction.create(store.collection('stockMoves').doc(), {
        type: 'out',
        productId: item.ref.id,
        productName: String(item.product.name || ''),
        qty: item.qty,
        saleId: saleRef.id,
        source: 'sale',
        reason: `بيع فاتورة #${invoiceNo}`,
        byUserId: request.auth.uid,
        createdAt: now
      });
    });
    transaction.update(requestRef, { status: 'completed', saleId: saleRef.id, invoiceNo, completedAt: now });
    transaction.create(store.collection('auditLog').doc(), {
      action: 'بيع فاتورة',
      targetType: 'sales',
      targetId: saleRef.id,
      invoiceNo,
      total,
      byUserId: request.auth.uid,
      createdAt: now
    });

    return { status: 'completed', saleId: saleRef.id, invoiceNo };
  });
});

exports.processReturnRequest = onCall(async request => {
  assertRequestAuth(request);
  const storeId = String(request.data?.storeId || 'main');
  const requestId = String(request.data?.requestId || '');
  assertText(requestId, 'رقم طلب الاسترجاع مطلوب');
  await assertActiveStaff(request.auth.uid, storeId);

  const store = storeRef(storeId);
  const requestRef = store.collection('returnRequests').doc(requestId);

  return db.runTransaction(async transaction => {
    const requestSnapshot = await transaction.get(requestRef);
    if (!requestSnapshot.exists) throw new HttpsError('not-found', 'طلب الاسترجاع غير موجود');
    const returnRequest = requestSnapshot.data();
    if (returnRequest.cashierId !== request.auth.uid) throw new HttpsError('permission-denied', 'طلب الاسترجاع لا يخص المستخدم الحالي');
    if (returnRequest.status === 'completed') return { status: 'completed', saleId: returnRequest.saleId };
    if (returnRequest.status !== 'pending') throw new HttpsError('failed-precondition', 'حالة طلب الاسترجاع غير صالحة');

    const saleRef = store.collection('sales').doc(String(returnRequest.saleId || ''));
    const saleSnapshot = await transaction.get(saleRef);
    if (!saleSnapshot.exists) throw new HttpsError('not-found', 'الفاتورة الأصلية غير موجودة');
    const sale = saleSnapshot.data();
    if (sale.returned === true) throw new HttpsError('already-exists', 'الفاتورة مرتجعة بالفعل');

    const requestedItems = Array.isArray(returnRequest.items) && returnRequest.items.length
      ? returnRequest.items
      : sale.items;
    const soldQuantities = new Map();
    for (const soldItem of sale.items || []) {
      const productId = String(soldItem.productId || '');
      soldQuantities.set(productId, (soldQuantities.get(productId) || 0) + Number(soldItem.qty || 0));
    }
    const requestedQuantities = new Map();
    for (const requestedItem of requestedItems) {
      const productId = String(requestedItem.productId || '');
      const qty = Number(requestedItem.qty);
      if (!productId || !Number.isInteger(qty) || qty <= 0) {
        throw new HttpsError('invalid-argument', 'بيانات الاسترجاع غير صالحة');
      }
      requestedQuantities.set(productId, (requestedQuantities.get(productId) || 0) + qty);
    }
    for (const [productId, qty] of requestedQuantities) {
      if (!soldQuantities.has(productId) || qty > soldQuantities.get(productId)) {
        throw new HttpsError('failed-precondition', 'كمية الاسترجاع تتجاوز الكمية المباعة');
      }
    }
    const productRefs = requestedItems.map(item => store.collection('products').doc(String(item.productId || '')));
    const productSnapshots = await Promise.all(productRefs.map(ref => transaction.get(ref)));
    const now = FieldValue.serverTimestamp();

    productSnapshots.forEach((snapshot, index) => {
      if (!snapshot.exists) throw new HttpsError('failed-precondition', 'منتج الاسترجاع غير موجود');
      const item = requestedItems[index];
      const qty = Number(item.qty);
      if (!Number.isInteger(qty) || qty <= 0) throw new HttpsError('invalid-argument', 'كمية الاسترجاع غير صالحة');
      const product = snapshot.data();
      transaction.update(productRefs[index], { qty: numberOrZero(product.qty) + qty, updatedAt: now, updatedBy: request.auth.uid });
      transaction.create(store.collection('stockMoves').doc(), {
        type: 'in',
        productId: productRefs[index].id,
        productName: String(product.name || ''),
        qty,
        saleId: saleRef.id,
        source: 'return',
        reason: `استرجاع فاتورة #${sale.invoiceNo}`,
        byUserId: request.auth.uid,
        createdAt: now
      });
    });

    transaction.update(saleRef, { returned: true, returnedAt: now, returnedBy: request.auth.uid });
    transaction.update(requestRef, { status: 'completed', completedAt: now });
    transaction.create(store.collection('auditLog').doc(), {
      action: 'استرجاع فاتورة',
      targetType: 'sales',
      targetId: saleRef.id,
      invoiceNo: sale.invoiceNo,
      byUserId: request.auth.uid,
      createdAt: now
    });
    return { status: 'completed', saleId: saleRef.id };
  });
});

// حذف مستخدم من المتجر نهائيًا: حساب Firebase Auth + سجل الموظف في stores/{storeId}/users.
// الحماية: اللي بيحذف لازم يكون مدير نشط، وممنوع يحذف نفسه، وممنوع حذف آخر مدير في المتجر.
// الترتيب مقصود: حذف Auth أولًا ثم السجل — لو حذف السجل فشل بعد حذف Auth، المستخدم
// مقفول عليه الدخول أصلًا، وإعادة المحاولة بتنجح لأن غياب حساب Auth بيتعامل كأنه محذوف.
exports.adminDeleteUserAccount = onCall(async request => {
  assertRequestAuth(request);
  const storeId = String(request.data?.storeId || 'main');
  const targetUid = String(request.data?.targetUid || '');
  assertText(targetUid, 'معرف المستخدم المطلوب حذفه مطلوب');
  if (targetUid === request.auth.uid) {
    throw new HttpsError('failed-precondition', 'لا يمكنك حذف حسابك أنت');
  }

  const caller = await assertActiveStaff(request.auth.uid, storeId);
  if (caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'حذف المستخدمين للمدير فقط');
  }

  const store = storeRef(storeId);
  const targetRef = store.collection('users').doc(targetUid);
  const targetSnapshot = await targetRef.get();
  if (!targetSnapshot.exists) {
    throw new HttpsError('not-found', 'المستخدم غير موجود');
  }
  const target = targetSnapshot.data();

  if (target.role === 'admin') {
    const adminsSnapshot = await store.collection('users').where('role', '==', 'admin').limit(2).get();
    if (adminsSnapshot.size <= 1) {
      throw new HttpsError('failed-precondition', 'لا يمكن حذف آخر مدير في المتجر');
    }
  }

  try {
    await getAuth().deleteUser(targetUid);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  await targetRef.delete();
  await store.collection('auditLog').add({
    action: 'حذف مستخدم',
    targetType: 'users',
    targetId: targetUid,
    name: String(target.name || ''),
    username: String(target.username || ''),
    byUserId: request.auth.uid,
    createdAt: FieldValue.serverTimestamp()
  });

  return { status: 'deleted', targetUid };
});

// ترحيل v2 (لمرة واحدة): إعادة ترحيل بيانات storeData القديمة إلى stores/{storeId}.
// المصدر الوحيد للحقيقة هو storeData — النموذج الجديد كان لقطة قديمة من 4 أكتوبر 2026
// وتوقفت الكتابة فيه، بينما استمر المتجر يعمل على storeData (فواتير حتى 1063، مخزون أحدث).
// آمنة لإعادة التشغيل: تستبدل المستندات من المصدر، وتسجّل اكتمالها في
// _migrations/legacy-store-data-v2؛ بدون force تعيد تقرير الاكتمال فقط.
// ملاحظات: مستخدمون يُرحَّلون active: true (ما لم يكن false صراحة)؛ مبيعات قديمة
// بلا cashierId تُطابَق كاشيرها بالاسم حيث أمكن، وإلا تبقى للمدير فقط؛ storeData لا تُحذف.
function slugCategoryId(value, index) {
  const slug = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '');
  return slug || `category-${index + 1}`;
}

function parseStoreDataArray(doc, label) {
  if (!doc.exists) return [];
  const value = doc.data().value;
  if (typeof value !== 'string' || value.trim() === '') return [];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) throw new Error('not an array');
    return parsed;
  } catch (error) {
    throw new HttpsError('failed-precondition', `بيانات ${label} القديمة تالفة ولا يمكن ترحيلها`);
  }
}

exports.migrateLegacyStoreData = onCall(async request => {
  assertRequestAuth(request);
  const storeId = String(request.data?.storeId || 'main');
  const force = request.data?.force === true;

  const caller = await assertActiveStaff(request.auth.uid, storeId);
  if (caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'الترحيل للمدير فقط');
  }

  const store = storeRef(storeId);
  const migrationRef = store.collection('_migrations').doc('legacy-store-data-v2');
  if (!force) {
    const existing = await migrationRef.get();
    if (existing.exists && existing.data().status === 'completed') {
      return { status: 'already-migrated', storeId, completedAt: existing.data().completedAt || null };
    }
  }

  const docIds = ['products', 'sales', 'moves', 'categories', 'suppliers', 'users', 'settings', 'expenses', 'parked', 'shifts', 'invoiceCounter', 'lastAutoBackupAt'];
  const snapshots = {};
  for (const docId of docIds) {
    snapshots[docId] = await db.collection('storeData').doc(docId).get();
  }
  if (!snapshots.products.exists && !snapshots.sales.exists) {
    throw new HttpsError('not-found', 'لا توجد بيانات قديمة للترحيل');
  }

  const now = FieldValue.serverTimestamp();
  const counts = {};
  const skipped = {};
  const writer = db.bulkWriter();
  const migrationMeta = source => ({ migratedAt: now, migration: { source, version: 2 } });

  const writeDoc = (collectionName, id, data, source) => {
    if (!id) { skipped[collectionName] = (skipped[collectionName] || 0) + 1; return; }
    writer.set(store.collection(collectionName).doc(String(id)), { ...data, ...migrationMeta(source) });
    counts[collectionName] = (counts[collectionName] || 0) + 1;
  };

  // المستخدمون أولًا: خريطة الاسم ← UID لمطابقة مبيعات قديمة بلا cashierId.
  const legacyUsers = parseStoreDataArray(snapshots.users, 'المستخدمين');
  const userIdByName = new Map();
  for (const user of legacyUsers) {
    const name = String(user.name || '').trim();
    if (name && user.id) userIdByName.set(name, String(user.id));
    if (!user.id || !['admin', 'cashier'].includes(user.role)) { skipped.users = (skipped.users || 0) + 1; continue; }
    writeDoc('users', user.id, {
      name: String(user.name || ''),
      username: String(user.username || ''),
      role: user.role,
      authEmail: String(user.authEmail || ''),
      active: user.active === false ? false : true
    }, `storeData/users/${user.id}`);
  }

  const products = parseStoreDataArray(snapshots.products, 'المنتجات');
  for (const product of products) {
    writeDoc('products', product.id, {
      name: String(product.name || ''),
      barcode: String(product.barcode || ''),
      category: String(product.category || 'عام'),
      buyPrice: numberOrZero(product.buyPrice),
      sellPrice: numberOrZero(product.sellPrice),
      qty: numberOrZero(product.qty),
      minQty: numberOrZero(product.minQty),
      unit: String(product.unit || 'قطعة'),
      type: String(product.type || 'food'),
      description: String(product.description || ''),
      sizes: Array.isArray(product.sizes) ? product.sizes : [],
      modifiers: Array.isArray(product.modifiers) ? product.modifiers : [],
      preparationTime: numberOrZero(product.preparationTime),
      kitchenStation: String(product.kitchenStation || 'main'),
      active: product.active === false ? false : true,
      deleted: product.deleted === true
    }, `storeData/products/${product.id}`);
  }

  const sales = parseStoreDataArray(snapshots.sales, 'المبيعات');
  for (const sale of sales) {
    const cashierId = userIdByName.get(String(sale.cashierName || '').trim()) || '';
    writeDoc('sales', sale.id, {
      invoiceNo: numberOrZero(sale.invoiceNo),
      date: numberOrZero(sale.date),
      cashierId,
      cashierName: String(sale.cashierName || ''),
      items: Array.isArray(sale.items) ? sale.items : [],
      subtotal: numberOrZero(sale.subtotal),
      discount: numberOrZero(sale.discount),
      tax: numberOrZero(sale.tax),
      total: numberOrZero(sale.total),
      paymentMethod: String(sale.paymentMethod || 'نقدي'),
      received: numberOrZero(sale.received),
      change: numberOrZero(sale.change),
      shiftId: String(sale.shiftId || ''),
      returned: sale.returned === true,
      returnedAt: sale.returnedAt || null,
      returnedBy: String(sale.returnedBy || '')
    }, `storeData/sales/${sale.id}`);
  }

  const moves = parseStoreDataArray(snapshots.moves, 'حركات المخزون');
  for (const move of moves) {
    writeDoc('stockMoves', move.id, {
      type: move.type === 'in' ? 'in' : 'out',
      productId: String(move.productId || ''),
      productName: String(move.productName || ''),
      qty: numberOrZero(move.qty),
      saleId: String(move.saleId || ''),
      reason: String(move.reason || ''),
      byUserId: String(move.byUserId || ''),
      date: numberOrZero(move.date),
      createdAt: move.createdAt || null
    }, `storeData/moves/${move.id}`);
  }

  const categories = parseStoreDataArray(snapshots.categories, 'الفئات');
  categories.forEach((category, index) => {
    const name = typeof category === 'string' ? category : String(category.name || '');
    if (!name.trim()) { skipped.categories = (skipped.categories || 0) + 1; return; }
    writeDoc('categories', slugCategoryId(name, index), {
      name: name.trim(),
      deleted: category.deleted === true
    }, 'storeData/categories');
  });

  const suppliers = parseStoreDataArray(snapshots.suppliers, 'الموردين');
  suppliers.forEach((supplier, index) => {
    const name = typeof supplier === 'string' ? supplier : String(supplier.name || '');
    if (!name.trim()) { skipped.suppliers = (skipped.suppliers || 0) + 1; return; }
    writeDoc('suppliers', supplier.id || `supplier-${index + 1}`, {
      name: name.trim(),
      deleted: supplier.deleted === true
    }, 'storeData/suppliers');
  });

  const expenses = parseStoreDataArray(snapshots.expenses, 'المصروفات');
  for (const expense of expenses) {
    writeDoc('expenses', expense.id, {
      title: String(expense.title || expense.name || ''),
      amount: numberOrZero(expense.amount),
      date: numberOrZero(expense.date),
      deleted: expense.deleted === true
    }, `storeData/expenses/${expense.id}`);
  }

  const parked = parseStoreDataArray(snapshots.parked, 'الطلبات المعلقة');
  for (const order of parked) {
    writeDoc('parkedOrders', order.id, {
      items: Array.isArray(order.items) ? order.items : [],
      total: numberOrZero(order.total),
      cashierName: String(order.cashierName || ''),
      date: numberOrZero(order.date),
      deleted: order.deleted === true
    }, `storeData/parked/${order.id}`);
  }

  const shifts = parseStoreDataArray(snapshots.shifts, 'الورديات');
  for (const shift of shifts) {
    writeDoc('shifts', shift.id, {
      shiftNo: numberOrZero(shift.shiftNo),
      status: shift.status === 'open' ? 'open' : 'closed',
      openedAt: numberOrZero(shift.openedAt),
      openedById: String(shift.openedById || ''),
      openedByName: String(shift.openedByName || ''),
      openingCash: numberOrZero(shift.openingCash),
      openingNote: String(shift.openingNote || ''),
      totalSales: numberOrZero(shift.totalSales),
      cashSales: numberOrZero(shift.cashSales),
      cardSales: numberOrZero(shift.cardSales),
      salesCount: numberOrZero(shift.salesCount),
      closedAt: shift.closedAt || null
    }, `storeData/shifts/${shift.id}`);
  }

  let settingsValue = {};
  if (snapshots.settings.exists && typeof snapshots.settings.data().value === 'string') {
    try {
      const parsed = JSON.parse(snapshots.settings.data().value || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) settingsValue = parsed;
    } catch (error) {
      throw new HttpsError('failed-precondition', 'بيانات الإعدادات القديمة تالفة ولا يمكن ترحيلها');
    }
  }
  const existingSettings = await store.collection('settings').doc('main').get();
  const nextInvoiceNo = snapshots.invoiceCounter.exists
    ? numberOrZero(snapshots.invoiceCounter.data().value) || 1000
    : 1000;
  writer.set(store.collection('settings').doc('main'), {
    ...(existingSettings.exists ? existingSettings.data() : {}),
    ...settingsValue,
    invoiceCounter: nextInvoiceNo,
    lastAutoBackupAt: snapshots.lastAutoBackupAt.exists
      ? numberOrZero(snapshots.lastAutoBackupAt.data().value)
      : (existingSettings.exists ? numberOrZero(existingSettings.data().lastAutoBackupAt) : 0),
    ...migrationMeta('storeData/settings')
  }, { merge: true });
  counts.settings = 1;
  writer.set(store.collection('invoiceCounters').doc('main'), {
    nextInvoiceNo,
    updatedAt: now,
    ...migrationMeta('storeData/invoiceCounter')
  }, { merge: true });
  counts.invoiceCounters = 1;

  await writer.close();
  await migrationRef.set({
    status: 'completed',
    source: 'storeData',
    version: 2,
    counts,
    skipped,
    byUserId: request.auth.uid,
    completedAt: now
  });

  return { status: 'completed', storeId, counts, skipped };
});

// مسح بيانات التجربة — بداية نظيفة (لمرة واحدة، للمدير فقط).
// يمسح كل بيانات التشغيل التجريبية من النموذجين القديم والجديد، ويُبقي:
//   - المستخدمين الخمسة (stores/{storeId}/users) — حسابات حقيقية.
//   - الإعدادات (settings/main) — اسم المتجر واللوجو، مع إعادة عدّاد الفواتير إلى 1000.
//   - سجل الترحيلات (_migrations) — ويُضاف إليه سجل المسح نفسه.
// يتطلب تأكيدًا صريحًا: { storeId, confirm: 'WIPE-ALL-TEST-DATA' }.
// لا يمسح storeData كمصدر احتياطي فحسب، بل كل شيء — لا رجوع بعد التنفيذ.
exports.wipeTestData = onCall(async request => {
  assertRequestAuth(request);
  const storeId = String(request.data?.storeId || 'main');

  const caller = await assertActiveStaff(request.auth.uid, storeId);
  if (caller.role !== 'admin') {
    throw new HttpsError('permission-denied', 'مسح البيانات للمدير فقط');
  }
  if (request.data?.confirm !== 'WIPE-ALL-TEST-DATA') {
    throw new HttpsError('failed-precondition', 'التأكيد مطلوب: أرسل confirm بقيمة WIPE-ALL-TEST-DATA');
  }

  const store = storeRef(storeId);
  const now = FieldValue.serverTimestamp();
  const counts = {};
  const writer = db.bulkWriter();

  const deleteCollection = async (collectionRef, label) => {
    const docs = await collectionRef.listDocuments();
    for (const docRef of docs) writer.delete(docRef);
    counts[label] = docs.length;
  };

  const storeCollections = ['products', 'sales', 'stockMoves', 'categories', 'suppliers', 'expenses', 'shifts', 'parkedOrders', 'saleRequests', 'returnRequests', 'auditLog', 'backups'];
  for (const name of storeCollections) {
    await deleteCollection(store.collection(name), `stores/${storeId}/${name}`);
  }
  await deleteCollection(db.collection('auditLog'), 'auditLog');
  await deleteCollection(db.collection('backups'), 'backups');

  const legacyDocIds = ['products', 'sales', 'moves', 'categories', 'suppliers', 'users', 'expenses', 'parked', 'shifts', 'invoiceCounter', 'lastAutoBackupAt'];
  for (const docId of legacyDocIds) {
    const snap = await db.collection('storeData').doc(docId).get();
    if (snap.exists) {
      writer.delete(snap.ref);
      counts[`storeData/${docId}`] = 1;
    } else {
      counts[`storeData/${docId}`] = 0;
    }
  }

  // عدّاد الفواتير يرجع إلى 1000 — أول فاتورة حقيقية برقم 1000.
  writer.set(store.collection('invoiceCounters').doc('main'), {
    nextInvoiceNo: 1000,
    updatedAt: now,
    resetBy: request.auth.uid
  }, { merge: true });
  writer.set(store.collection('settings').doc('main'), {
    invoiceCounter: 1000,
    lastAutoBackupAt: FieldValue.delete()
  }, { merge: true });

  await writer.close();
  await store.collection('_migrations').doc('test-data-wipe').set({
    status: 'completed',
    scope: 'all-test-data',
    counts,
    byUserId: request.auth.uid,
    completedAt: now
  });

  return { status: 'completed', storeId, counts };
});
