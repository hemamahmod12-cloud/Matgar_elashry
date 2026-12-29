/* محاكاة سلوكية لوحدة الكاشير: تُستخرج الدوال الحقيقية من
   src/cashier.js وتُشغَّل في vm بمحاكاة للواجهة/الطابور/الخادم،
   فالاختبار يفشل بلا الإصلاح فعلًا لا بمطابقة نص. */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const cashierSource = fs.readFileSync(path.join(root, 'src/cashier.js'), 'utf8');
const utilsSource = fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8');

function extractFunction(name) {
  const start = cashierSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`function ${name} not found in cashier.js`);
  const rest = cashierSource.slice(start + 10);
  const next = rest.search(/\n(?:async function |function |window\.addEventListener|let pendingOnlineSaleOperation|let offlineRetryTimer)/);
  return cashierSource.slice(start, next < 0 ? undefined : start + 10 + next);
}

function sliceTopFunction(name) {
  const start = cashierSource.search(new RegExp(`(?:async )?function ${name}\\(`));
  if (start < 0) return '';
  const rest = cashierSource.slice(start);
  const end = rest.indexOf('\n}\n');
  return end < 0 ? rest : rest.slice(0, end + 3);
}
/* حارس السلة (بند 9) جزء من كل استخراج يمسّ السلة: دوال الإضافة
   والكمية تستدعيه، فتضمّنه المحاكاة دائمًا من المصدر الحقيقي. */
const CART_GUARD_SRC = [sliceTopFunction('cartEditLocked'), sliceTopFunction('guardCartEdit')]
  .filter(Boolean).join('\n');
/* دفعة ب (5): قرار وردية المزامنة يستدعي freshShiftStatus —
   تُضمَّن دائمًا حتى لا يرمي الاستخراج ReferenceError في مسار
   المدير اليدوي فيُفشل مزامنة سليمة. */
const FRESH_SHIFT_SRC = sliceTopFunction('freshShiftStatus');
/* دفعة ب (7): confirmSale يطبّع كميات السلة بـ normalizeCartQtys —
   تُضمَّن دائمًا حتى لا يرمي الاستخراج ReferenceError في أول
   تأكيد بيع حي/أوفلاين. */
const NORMALIZE_QTY_SRC = sliceTopFunction('normalizeCartQtys');
/* د-تحسين (ح-1): معرّف التبويب من المصدر الحقيقي — onlineSaleOperationId
   يستدعي storageFingerprint/currentTabId، وبلا هما يفشل كل بيع
   في المحاكاة بـ ReferenceError. النبضة (setInterval) ليست هنا. */
const TAB_ID_SRC = 'let tabInstanceId = null;\n' + [sliceTopFunction('currentTabId'), sliceTopFunction('storageFingerprint')]
  .filter(Boolean).join('\n');
/* 23: لقطة/طابور الأوفلاين يستدعيان offlineLineFactor — تُضمَّن
   دائمًا حتى لا يرمي الاستخراج ReferenceError فيعلق اختبار مزامنة. */
const OFFLINE_FACTOR_SRC = sliceTopFunction('offlineLineFactor');

function stubElement(id) {
  return {
    id, value: '', textContent: '', disabled: false, hidden: false,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    setAttribute() {}, addEventListener() {}, click() {}, focus() {}
  };
}

/* خيارات: extract أسماء دوال، queue كائن طابور، currentUser،
   confirmSaleImpl بديل confirmSale عند عدم استخراجها،
   collections بديل MatgarCollections، state، openShift. */
function createCashier(options = {}) {
  const elements = new Map();
  const calls = {
    toasts: [], healthErrors: [], healthSuccess: [], dispatched: [], timers: [],
    confirmSale: [], renders: 0, cloudSyncSuccess: 0, deletedParked: []
  };
  let timerSeq = 0;
  const context = {
    console,
    navigator: { onLine: options.online !== false },
    document: {
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, stubElement(id));
        return elements.get(id);
      },
      querySelector: () => null
    },
    localStorage: options.localStorage || {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); }
    },
    // ح-1: sessionStorage لكل تبويب على حدة (لا يُشارك بين
    // التبويبات كـ localStorage)؛ غيابه يعني ذاكرة فقط.
    sessionStorage: options.sessionStorage || undefined,
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    setTimeout(fn, ms) {
      const id = ++timerSeq;
      calls.timers.push({ id, fn, ms, cleared: false });
      return { id, unref() {} };
    },
    clearTimeout(timer) {
      const found = calls.timers.find(t => timer && t.id === timer.id);
      if (found) found.cleared = true;
    },
    __calls: calls,
    __queue: options.queue || null,
    __currentUser: options.currentUser || { id: 'cashier-1', name: 'كاشير', role: 'cashier' },
    __state: options.state || {
      products: [], deletedProducts: [], sales: [], moves: [],
      shifts: [], settings: { taxRate: 0 }
    },
    __openShift: options.openShift || null,
    __confirmSaleImpl: options.confirmSaleImpl || (async () => ({ id: 'sale-1' })),
    __collections: options.collections || {},
    __collectionsEnabled: options.collectionsEnabled !== false,
    __calculateModalPayment: options.calculateModalPayment || null,
    __paymentErrorMessage: options.paymentErrorMessage || null,
    __readRestaurantOrder: options.readRestaurantOrder || null,
    __validateCustomer: options.validateCustomer || null,
    __frozenRecipeFor: options.frozenRecipeFor || (() => []),
    __createClientOperationId: options.createClientOperationId || (() => 'op-generated'),
    __requireCloud: options.requireCloud !== false
  };
  context.window = {
    navigator: context.navigator,
    MatgarOfflineQueue: context.__queue,
    dispatchEvent(ev) { calls.dispatched.push(ev.type); return true; },
    addEventListener() {}
  };
  vm.createContext(context);
  vm.runInContext(utilsSource, context);
  context.MatgarUtils = context.window.MatgarUtils;
  context.MatgarCollections = context.__collections;
  context.MatgarSales = options.matgarSales || {
    validatePayment() {},
    calculateSale: () => ({})
  };

  const extracted = (options.extract || []).map(extractFunction).join('\n');
  // extra: مقاطع مصدر إضافية حرفية (دوال مساعدة لا يلتقطها
  // extractFunction بأمان لأن ما بعدها ليس دالة عادية).
  const extraSrc = (options.extra || []).join('\n');
  const preamble = `
    let cart = [];
    let restaurantOrder = { orderType: 'dine_in', reference: '', note: '' };
    let pendingOnlineSaleOperation = null;
    let activeOfflineOperationId = null;
    let saleInProgress = false;
    let offlineSyncInProgress = false;
    let offlineRetryTimer = null;
    // بند 5: معلّقة مفتوحة في السلة — تُحذف بعد نجاح بيعها فقط.
    let resumedParkedId = null;
    async function deleteParkedAfterSale(id) { globalThis.__calls.deletedParked.push(id); }
    // ح-8: مرآة clearParkedAfterQueueing — فك الارتباط وحذف المعلّقة.
    function clearParkedAfterQueueing(id) {
      if (!id) return;
      if (String(resumedParkedId || '') === String(id)) resumedParkedId = null;
      deleteParkedAfterSale(id);
    }
    const SPLIT_PART_FIELDS = [['نقدي','splitCashAmount'],['بطاقة','splitCardAmount'],['محفظة','splitWalletAmount']];
    const state = globalThis.__state;
    const currentUser = globalThis.__currentUser;
    const COLLECTIONS_BACKEND_ENABLED = globalThis.__collectionsEnabled;
    const storageMode = COLLECTIONS_BACKEND_ENABLED ? 'firebase' : 'local';
    function toast(msg) { globalThis.__calls.toasts.push(String(msg)); }
    function recordHealthError(where, error) {
      globalThis.__calls.healthErrors.push([where, String(error && error.message || error)]);
    }
    // دفعة 7 (v103): confirmSale/syncOfflineSales في src/cashier.js
    // يسجّلان نجاحهما بـ recordHealthSuccess من src/app.js — بلا
    // هذا الـ stub يرمي الاستخراج ReferenceError فيعلق الاختبار.
    function recordHealthSuccess(source) {
      globalThis.__calls.healthSuccess.push(String(source));
    }
    function setSaleInProgress(v) { saleInProgress = v; }
    function setOfflineSyncInProgress(v) { offlineSyncInProgress = v; }
    function setActiveOfflineOperationId(v) { activeOfflineOperationId = v; }
    // ح-1: مرآة pendingOnlineSaleStorage() في src/cashier.js —
    // تخزين المعرّف المعلق لكل تبويب (sessionStorage) لا المشترك.
    function pendingOnlineSaleStorage() {
      try { return typeof sessionStorage !== 'undefined' ? sessionStorage : null; }
      catch (_e) { return null; }
    }
    function currentOpenShift() { return globalThis.__openShift; }
    function scheduleRender() { globalThis.__calls.renders += 1; }
    function dispatchOfflineQueueChanged() { globalThis.__calls.dispatched.push('offline-queue-changed'); }
    function markCloudSyncSuccess() { globalThis.__calls.cloudSyncSuccess += 1; }
    function updateShiftBadge() {}
    function closeModal() {}
    function openModal(html) { globalThis.__calls.dispatched.push('open-modal'); }
    function esc(v) { return String(v ?? ''); }
    function money(v) { return String(v ?? 0); }
    function renderCart() {}
    function clearCustomerAfterSale() {}
    function showReceipt() {}
    function autoPrintAfterSale() {}
    function printKitchenTicket() {}
    async function ensurePrintModule() { return false; }
    async function refreshOwnShifts() {}
    function paymentErrorMessage(e) {
      return globalThis.__paymentErrorMessage ? globalThis.__paymentErrorMessage(e) : '';
    }
    function createClientOperationId() { return globalThis.__createClientOperationId(); }
    function requireCloudForSensitiveWrite() { return globalThis.__requireCloud; }
    function frozenRecipeFor(line) { return globalThis.__frozenRecipeFor(line); }
    function calculateModalPayment(lines) {
      if (globalThis.__calculateModalPayment) return globalThis.__calculateModalPayment(lines);
      const total = lines.reduce((n, l) => n + Number(l.price || 0) * Number(l.qty || 0), 0);
      return {
        subtotal: total, discount: 0, tax: 0, total, paymentMethod: 'نقدي',
        paymentParts: [{ method: 'نقدي', amount: total }],
        cashReceived: total, received: total, walletBalance: 0, change: 0, deliveryFee: 0
      };
    }
    function validateCustomer(meta) {
      if (globalThis.__validateCustomer) return globalThis.__validateCustomer(meta);
      return { name: meta.customerName || '', phone: meta.customerPhone || '', address: meta.customerAddress || '' };
    }
    function readRestaurantOrder() {
      if (globalThis.__readRestaurantOrder) return globalThis.__readRestaurantOrder();
      return { orderType: 'dine_in', reference: '', note: '' };
    }
    function saleItemsFromCart(lines) { return lines.map(l => ({ ...l })); }
    function saleCustomerFields() { return {}; }
    function stockDeductionsForCart() { return new Map(); }
    function findProduct() { return null; }
    function availableServingsFor() { return 999999; }
    function scheduleCartRender() { globalThis.__calls.renders += 1; }
    function uid() { return 'uid-1'; }
    async function save() { return true; }
    function logAudit() {}
    // بند 8 (إصلاح C): إعادة تحقق الدور عند المزامنة — من app.js
    // في الإنتاج؛ هنا مسار الكاشير العادي (ليس جلسة أوفلاين)
    // فيُعطَّل التحقق، واختبار بند 8 نفسه له محاكاته الخاصة.
    function isOfflineSessionUser() { return false; }
    async function revalidateOfflineSessionRole() { return true; }
    ${options.extract && options.extract.includes('confirmSale') ? '' : `
    async function confirmSale(opts) {
      globalThis.__calls.confirmSale.push(opts);
      return globalThis.__confirmSaleImpl(opts);
    }`}
  `;
  const epilogue = `
    globalThis.__api = {
      get cart() { return cart; },
      set cart(v) { cart = v; },
      get restaurantOrder() { return restaurantOrder; },
      set restaurantOrder(v) { restaurantOrder = v; },
      get pendingOnlineSaleOperation() { return pendingOnlineSaleOperation; },
      get activeOfflineOperationId() { return activeOfflineOperationId; },
      get offlineSyncInProgress() { return offlineSyncInProgress; },
      setActiveOfflineOperationId,
      setSaleInProgress,
      setOfflineSyncInProgress,
      ${(options.extract || []).map(name => `${name}`).join(', ')}
    };
  `;
  vm.runInContext(preamble + extracted + '\n' + extraSrc + '\n' + CART_GUARD_SRC + '\n' + FRESH_SHIFT_SRC + '\n' + NORMALIZE_QTY_SRC + '\n' + TAB_ID_SRC + '\n' + OFFLINE_FACTOR_SRC + epilogue, context);
  return { api: context.__api, calls, context, elements };
}

/* طابور ذاكرة بسلوك offline-queue.js الحقيقي (pending/count/update)
   مع حقن فشل اختياري في update/remove. */
function createQueue(records, faults = {}) {
  const store = new Map(records.map(r => [r.clientOperationId, { ...r }]));
  return {
    store,
    async list() { return [...store.values()]; },
    async pending() {
      const now = Date.now();
      return [...store.values()].filter(item =>
        (item.status === 'pending' || !item.status)
        && Number(item.attempts || 0) < 5
        && Number(item.nextAttemptAt || 0) <= now);
    },
    async count() { return [...store.values()].filter(i => i.status === 'pending' || !i.status).length; },
    async failedCount() { return [...store.values()].filter(i => i.status === 'failed').length; },
    async enqueue(payload, opts) {
      if (store.has(payload.clientOperationId)) {
        return { ...store.get(payload.clientOperationId), duplicate: true };
      }
      const record = {
        clientOperationId: payload.clientOperationId, type: 'SALE', status: 'pending',
        createdAt: Date.now(), attempts: 0, lastError: null,
        nextAttemptAt: (opts && opts.nextAttemptAt) || 0, payload
      };
      store.set(record.clientOperationId, record);
      return record;
    },
    async update(id, patch) {
      if (faults.update) throw faults.update;
      const item = store.get(id);
      if (!item) return null;
      Object.assign(item, patch);
      return item;
    },
    async remove(id) {
      if (faults.remove) throw faults.remove;
      store.delete(id);
      return true;
    },
    async recoverStaleSyncing() { return 0; },
    async requestBackgroundSync() {}
  };
}

module.exports = { createCashier, createQueue, extractFunction };
