// محاكاة معاملة البيع مقابل firestore.rules سطرًا سطرًا.
// العيب الحي: بيع نقدي بسيط (إجمالي 145، مستلم 150، باقي 5) رُفض
// بـ permission-denied للمدير نفسه. السبب الجذري المثبت بالمحاكاة
// أدناه: قاعدة تحديث المنتج/الوردية كانت تشترط validProduct/
// validShift على المستند بعد التحديث، وكلاهما يشترط حقل deleted —
// مستند قديم بلا deleted يُرفض تحديث كميته/مجاميعه حتى للمدير،
// وتحديث معاملة البيع لا يكتب deleted فلا يُشفى المستند أبدًا.
// نفس فئة خطأ isStaff (حقل غائب يُبطل الشرط) لكن في مسار الكتابة.
// الإصلاح: validProductUpdate/validShiftUpdate تتسامحان مع غياب
// deleted عند التحديث فقط (الإنشاء يبقى صارمًا)، والعميل يكتب
// deleted:false فيشفى المستند، وهامش فاصلة عائمة لحركة كسرية.
// المحاكاة هنا مرآة أمينة لشروط القواعد على حمولات العميل الحقيقية
// (أشكال processSaleRequest) — لا محاكي Firestore متاح محليًا (Java).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const rules = read('firestore.rules');
const repo = read('src/collections-repository.js');

const money = (v) => typeof v === 'number' && v >= 0 && v <= 100000000;
const hasAll = (data, keys) => keys.every((k) => k in data);
const isInt = (v) => Number.isInteger(v);

// --- مرايا شروط القواعد (قبل الإصلاح وبعده) ---
function validProductOld(data) {
  return hasAll(data, ['name', 'qty', 'sellPrice', 'deleted'])
    && typeof data.name === 'string' && data.name.length > 0 && data.name.length <= 200
    && typeof data.qty === 'number' && data.qty >= 0 && data.qty <= 1000000
    && (!('buyPrice' in data) || money(data.buyPrice))
    && money(data.sellPrice)
    && typeof data.deleted === 'boolean'
    && (!('active' in data) || typeof data.active === 'boolean')
    && (!('category' in data) || typeof data.category === 'string')
    && (!('barcode' in data) || typeof data.barcode === 'string')
    && (!('sizes' in data) || Array.isArray(data.sizes))
    && (!('modifiers' in data) || Array.isArray(data.modifiers))
    && (!('recipe' in data) || (Array.isArray(data.recipe) && data.recipe.length <= 50));
}
function validProductUpdate(data) {
  return hasAll(data, ['name', 'qty', 'sellPrice'])
    && typeof data.name === 'string' && data.name.length > 0 && data.name.length <= 200
    && typeof data.qty === 'number' && data.qty >= 0 && data.qty <= 1000000
    && (!('buyPrice' in data) || money(data.buyPrice))
    && money(data.sellPrice)
    && (!('deleted' in data) || typeof data.deleted === 'boolean')
    && (!('active' in data) || typeof data.active === 'boolean')
    && (!('category' in data) || typeof data.category === 'string')
    && (!('barcode' in data) || typeof data.barcode === 'string')
    && (!('sizes' in data) || Array.isArray(data.sizes))
    && (!('modifiers' in data) || Array.isArray(data.modifiers))
    && (!('recipe' in data) || (Array.isArray(data.recipe) && data.recipe.length <= 50));
}
function validShiftOld(data) {
  return hasAll(data, ['shiftNo', 'status', 'openedAt', 'openedById', 'openingCash', 'deleted'])
    && isInt(data.shiftNo) && data.shiftNo >= 1
    && ['open', 'closed'].includes(data.status)
    && typeof data.openedAt === 'number'
    && typeof data.openedById === 'string'
    && money(data.openingCash)
    && typeof data.deleted === 'boolean';
}
function validShiftUpdate(data) {
  return hasAll(data, ['shiftNo', 'status', 'openedAt', 'openedById', 'openingCash'])
    && isInt(data.shiftNo) && data.shiftNo >= 1
    && ['open', 'closed'].includes(data.status)
    && typeof data.openedAt === 'number'
    && typeof data.openedById === 'string'
    && money(data.openingCash)
    && (!('deleted' in data) || typeof data.deleted === 'boolean');
}
function productQtyChangeHasMove(oldQty, newQty, move, uid, productId, tolerant) {
  if (typeof newQty !== 'number' || newQty === oldQty) return false;
  if (!move || move.productId !== productId || move.byUserId !== uid
      || typeof move.qty !== 'number') return false;
  if (move.type === 'in') {
    return tolerant ? Math.abs(newQty - (oldQty + move.qty)) <= 0.000001
      : newQty === oldQty + move.qty;
  }
  if (move.type === 'out') {
    return tolerant ? Math.abs(newQty - (oldQty - move.qty)) <= 0.000001
      : newQty === oldQty - move.qty;
  }
  return false;
}
function validPaymentParts(data) {
  const parts = data.paymentParts;
  const partOk = (p) => p && typeof p === 'object'
    && Object.keys(p).every((k) => ['method', 'amount'].includes(k))
    && hasAll(p, ['method', 'amount'])
    && ['نقدي', 'بطاقة', 'محفظة'].includes(p.method) && money(p.amount);
  const sum = parts.reduce((s, p) => s + p.amount, 0);
  return Array.isArray(parts) && parts.length >= 1 && parts.length <= 3
    && partOk(parts[0])
    && (parts.length < 2 || (partOk(parts[1]) && parts[1].method !== parts[0].method))
    && (parts.length < 3 || (partOk(parts[2])
        && parts[2].method !== parts[0].method && parts[2].method !== parts[1].method))
    && (parts.length === 1 || parts.every((p) => p.amount > 0))
    && Math.abs(sum - data.total) <= 0.011
    && ((parts.length === 1 && data.paymentMethod === parts[0].method)
        || (parts.length > 1 && data.paymentMethod === 'تقسيم'));
}
const cashAmount = (data) => data.paymentParts
  .filter((p) => p.method === 'نقدي').reduce((s, p) => s + p.amount, 0);

// حمولات العميل الحقيقية (أشكال processSaleRequest) لبيع نقدي 145/150.
const UID = 'manager-uid';
const legacyProduct = { name: 'برجر', qty: 10, sellPrice: 145, category: 'وجبات', active: true };
const healedProduct = { ...legacyProduct, deleted: false };
const legacyShift = {
  shiftNo: 3, status: 'open', openedAt: Date.now(), openedById: UID,
  openingCash: 500, totalSales: 0, cashSales: 0, cardSales: 0,
  walletSales: 0, salesCount: 0
};
const saleDoc = {
  invoiceNo: 1001, cashierId: UID, items: [{ productId: 'p1', qty: 1 }],
  subtotal: 145, discount: 0, loyaltyDiscount: 0, loyaltyPointsRedeemed: 0,
  loyaltyPointsEarned: 0, loyaltyBalanceAfter: null, deliveryFee: 0,
  deliveryStatus: null, customerId: null, customerName: '', customerPhone: '',
  customerAddress: '', tax: 0, total: 145, paymentMethod: 'نقدي',
  paymentParts: [{ method: 'نقدي', amount: 145 }],
  cashReceived: 150, received: 150, change: 5,
  restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
  kitchenStatus: 'new', returned: false, saleRequestId: 'req-1',
  shiftId: 'shift-1', createdAt: 'ts'
};
const moveDoc = {
  type: 'out', productId: 'p1', productName: 'برجر', qty: 1,
  saleId: 'req-1', source: 'sale', reason: 'بيع فاتورة #1001',
  byUserId: UID, createdAt: 'ts'
};

// 1) البيع النقدي البسيط: الأجزاء والمجموع والباقي سليمة أصلًا.
assert.equal(validPaymentParts(saleDoc), true);
assert.equal(cashAmount(saleDoc), 145);
assert.ok(saleDoc.cashReceived >= cashAmount(saleDoc));
assert.ok(Math.abs(saleDoc.change - (saleDoc.cashReceived - cashAmount(saleDoc))) <= 0.011);
assert.ok(Math.abs(saleDoc.received - (saleDoc.total + saleDoc.change)) <= 0.011);
assert.ok(Math.abs(saleDoc.total - (saleDoc.subtotal - saleDoc.discount
  - saleDoc.loyaltyDiscount + saleDoc.tax + saleDoc.deliveryFee)) <= 0.011);

// 2) السبب الجذري: تحديث كمية صنف قديم بلا deleted كان يُرفض حتى
// للمدير (validProduct على المستند بعد التحديث)، والعميل لا يكتبه.
const qtyPatchOldClient = { qty: 9, updatedAt: 'ts', updatedBy: UID, lastStockMoveId: 'req-1_p1', lastSaleId: 'req-1' };
const productAfterOld = { ...legacyProduct, ...qtyPatchOldClient };
assert.equal(validProductOld(productAfterOld), false, 'القاعدة القديمة ترفض صنفًا قديمًا بلا deleted');
assert.equal(validProductUpdate(productAfterOld), true, 'القاعدة الجديدة تتسامح مع غياب deleted عند التحديث');
const qtyPatchNewClient = { ...qtyPatchOldClient, deleted: false };
assert.equal(validProductUpdate({ ...legacyProduct, ...qtyPatchNewClient }), true);
assert.equal(validProductOld({ ...legacyProduct, ...qtyPatchNewClient }), true, 'العميل الجديد يشفي المستند');
// الإنشاء يبقى صارمًا: منتج جديد بلا deleted مرفوض.
assert.equal(validProductOld(legacyProduct), false);
assert.equal(validProductOld(healedProduct), true);

// 3) نفس الفخ في الوردية: مجاميع وردية قديمة بلا deleted.
const shiftPatchOldClient = {
  totalSales: 145, cashSales: 145, cardSales: 0, walletSales: 0,
  deliveryFees: 0, loyaltyPointsEarned: 0, loyaltyPointsRedeemed: 0,
  salesCount: 1, lastSaleId: 'req-1', updatedAt: 'ts'
};
assert.equal(validShiftOld({ ...legacyShift, ...shiftPatchOldClient }), false,
  'القاعدة القديمة ترفض مجاميع وردية قديمة بلا deleted');
assert.equal(validShiftUpdate({ ...legacyShift, ...shiftPatchOldClient }), true);
assert.equal(validShiftUpdate({ ...legacyShift, ...shiftPatchOldClient, deleted: false }), true);
assert.equal(validShiftOld(legacyShift), false, 'إنشاء وردية بلا deleted يبقى مرفوضًا');

// 4) حركة مخزون كسرية (مكون وصفة): مساواة تامة كانت ترفض، والهامش يمر.
const fractionalMove = { ...moveDoc, qty: 0.3 };
assert.equal(productQtyChangeHasMove(10.1, 9.8, fractionalMove, UID, 'p1', false), false,
  '10.1 − 0.3 ≠ 9.8 بايتًا — المساواة التامة ترفض خصمًا شرعيًا');
assert.equal(productQtyChangeHasMove(10.1, 9.8, fractionalMove, UID, 'p1', true), true);
assert.equal(productQtyChangeHasMove(10, 9, moveDoc, UID, 'p1', true), true);

// 5) بيع بتقسيم: نقدي 100 + بطاقة 45 = 145، مستلم نقدي 100 بلا باقي.
const splitDoc = {
  ...saleDoc, paymentMethod: 'تقسيم',
  paymentParts: [{ method: 'نقدي', amount: 100 }, { method: 'بطاقة', amount: 45 }],
  cashReceived: 100, received: 145, change: 0
};
assert.equal(validPaymentParts(splitDoc), true);
assert.equal(cashAmount(splitDoc), 100);
assert.ok(Math.abs(splitDoc.received - (splitDoc.total + splitDoc.change)) <= 0.011);

// 6) بيع توصيل: رسوم 20 فوق 145 = 165، وبيانات العميل كاملة.
const deliveryDoc = {
  ...saleDoc, total: 165, deliveryFee: 20, deliveryStatus: 'new',
  customerId: '01000000000', customerName: 'محمد', customerPhone: '01000000000',
  customerAddress: 'شارع التحرير',
  restaurantOrder: { orderType: 'delivery', reference: '', note: '' },
  paymentParts: [{ method: 'نقدي', amount: 165 }],
  cashReceived: 200, received: 200, change: 35
};
assert.equal(validPaymentParts(deliveryDoc), true);
assert.ok(Math.abs(deliveryDoc.total - (deliveryDoc.subtotal - deliveryDoc.discount
  - deliveryDoc.loyaltyDiscount + deliveryDoc.tax + deliveryDoc.deliveryFee)) <= 0.011);
assert.equal(deliveryDoc.deliveryStatus, 'new');
assert.ok(deliveryDoc.customerName.length > 0 && deliveryDoc.customerAddress.length > 0);

// 7) بيع ولاء: استبدال 20 نقطة بقيمة 20، كسب 12، رصيد بعد 42.
const loyaltyDoc = {
  ...saleDoc, loyaltyDiscount: 20, loyaltyPointsRedeemed: 20,
  loyaltyPointsEarned: 12, loyaltyBalanceAfter: 42,
  customerId: '01000000000', customerName: 'محمد', customerPhone: '01000000000',
  total: 125, paymentParts: [{ method: 'نقدي', amount: 125 }],
  cashReceived: 125, received: 125, change: 0
};
assert.equal(validPaymentParts(loyaltyDoc), true);
assert.ok(Math.abs(loyaltyDoc.total - (loyaltyDoc.subtotal - loyaltyDoc.discount
  - loyaltyDoc.loyaltyDiscount + loyaltyDoc.tax + loyaltyDoc.deliveryFee)) <= 0.011);
assert.ok(isInt(loyaltyDoc.loyaltyBalanceAfter) && loyaltyDoc.loyaltyBalanceAfter >= 0);

// 8) التزوير ما زال مرفوضًا بعد الإصلاح:
// كمية بلا حركة مطابقة، حركة بفاعل آخر، أجزاء بمجموع خاطئ،
// وحذف صنف من مسار البيع (deleted:true لا يمر في فرع الكاشير).
assert.equal(productQtyChangeHasMove(10, 5, moveDoc, UID, 'p1', true), false);
assert.equal(productQtyChangeHasMove(10, 9, { ...moveDoc, byUserId: 'other' }, UID, 'p1', true), false);
assert.equal(validPaymentParts({ ...saleDoc, paymentParts: [{ method: 'نقدي', amount: 100 }] }), false);
assert.match(rules, /request\.resource\.data\.deleted == false/);

// 9) وجود الإصلاح في الملفات نفسها.
assert.match(rules, /function validProductUpdate\(data\)/);
assert.match(rules, /function validShiftUpdate\(data\)/);
assert.match(rules, /validProductUpdate\(request\.resource\.data\)/);
assert.match(rules, /validShiftUpdate\(request\.resource\.data\)/);
// ربط الخصم بالفاتورة لا بمستند الحركة (حد 20 وصولًا للمعاملة — بيع 235/300 الحي).
assert.match(rules, /request\.resource\.data\.qty < oldQty/);
assert.match(rules, /saleId \+ '_' \+ productId/);
assert.match(rules, /changedOnly\(\['qty', 'updatedAt', 'updatedBy', 'lastStockMoveId', 'lastSaleId', 'deleted'\]\)/);
assert.equal((repo.match(/deleted: false, \/\/ شفاء/g) || []).length >= 6, true,
  'شفاء deleted:false في تحديثات المعاملات');
assert.match(repo, /deleted: false, \/\/ شفاء صنف قديم/);
assert.match(repo, /deleted: false, \/\/ شفاء وردية قديمة/);
