// ES module: was the inline <script> in index.html (IIFE removed;
// module scope replaces it). No logic changes, only import/export.
import { cart, toast, openModal, closeModal, renderPosChips, renderPosList, renderCart, renderParkedSection, resumeParkedInvoice, printSale, printKitchenTicket, restoreRestaurantOrder, openBarcodeScanner, barcodeSuccessFeedback, openOfflineSalesViewer, retryOfflineQueue, setCart, receiptCustomerLines, receiptTotalsLines } from './cashier.js';


/* ---------------- storage layer ---------------- */
// توافق كامل مع قاعدة البيانات القديمة — لا تغيّر أسماء هذه المفاتيح أو مساراتها.
// كل البيانات تظل داخل storeData/{key} كما هي في Firebase الحالي.
const KEYS = { products:'products', sales:'sales', moves:'moves', categories:'categories', settings:'settings', users:'users', suppliers:'suppliers', parked:'parked', expenses:'expenses', shifts:'shifts', productCosts:'productCosts', purchaseOrders:'purchaseOrders', stockCounts:'stockCounts', customers:'customers', returnAdjustments:'returnAdjustments', saleCosts:'saleCosts', ledgerMoves:'ledgerMoves' };
// productCosts/purchaseOrders/stockCounts للمدير فقط: الكاشير يستلمها
// فارغة دائمًا ولا يقرأها من Firestore (القواعد تمنعها عنه).
// القيم الافتراضية للإعدادات — مصدر واحد مجمّد: كانت مكررة حرفيًا في
// 5 مواضع (حالة أولية + قراءة سحابة + قراءة محلية + اشتراك لحظي)،
// فتعديل موضع دون الباقي كان يخلق سلوكًا مختلفًا. أي قيمة جديدة
// تُضاف هنا فقط، والمواضع تنسخ منها (لا تشاركها مباشرة حتى لا يعدّل
// موضع نسخة الآخر — الكائن مجمّد والنسخ بنشر {...} أو Object.assign
// على هدف جديد فارغ).
const DEFAULT_SETTINGS = Object.freeze({ storeName: 'مطعم وكافيه العشري', taxRate:0, currency:'ج.م', invoiceCounter:1000, startupNotice:'', contactPhone:'', contactWhatsapp:'', ownerWhatsapp:'', contactAddress:'', welcomeLanguage:'ar', deliveryFee:0, kitchenLateMinutes:15, kitchenSimpleMode:false, defaultMinQty:5, printPaperWidth:80, printAutoReceipt:false, printAutoKitchen:false, assistantIncludeCosts:false });
let state = { products: [], deletedProducts: [], sales: [], operationalSales: [], moves: [], categories: [], settings: { ...DEFAULT_SETTINGS }, users: [], suppliers: [], parked: [], expenses: [], shifts: [], customers: [], returnAdjustments: [], productCosts: [], purchaseOrders: [], stockCounts: [], saleCosts: [], ledgerMoves: [], ledgerMovesTruncated: false, purchaseOrdersTruncated: false, stockCountsTruncated: false, parkedOrdersTruncated: false, productsTruncated: false, productCostsTruncated: false };
window.MatgarAppState = state;
// مفاتيح نقاط الولاء في إعدادات تاريخية لا تدخل حالة التطبيق ولا
// تُعاد كتابتها؛ حفظ الإعدادات التالي يحذفها من المستند نفسه.
function stripLoyaltySettings(settings){
  const clean = { ...(settings || {}) };
  ['loyaltyEnabled','loyaltyEarnPerAmount','loyaltyPointValue','loyaltyMaxPercent','loyaltyRedeemRole']
    .forEach(key => delete clean[key]);
  return clean;
}
// يتحول إلى true فقط بعد اكتمال الترحيل واختبار Cloud Functions والـ Collections الجديدة.
const COLLECTIONS_BACKEND_ENABLED = true;
let storageOK = true;
let storageMode = 'none'; // 'firebase' | 'claude' | 'browser' | 'none'
let firebaseReadFailed = false;
let dataLoadFailed = false; // true عند فشل تحميل بيانات المتجر — لا تُعرض منتجات وهمية أبدًا
let currentUser = null;
let realtimeUnsubs = [];      // معالجات إيقاف الاستماع اللحظي لكل مستند
let saleInProgress = false;   // يمنع الضغط المزدوج على زر تأكيد البيع
let activeOfflineOperationId = null;
let offlineSyncInProgress = false;
const OFFLINE_SESSION_KEY = 'matgar-offline-session-v2';
const OFFLINE_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // دفعة C م-11: يوم واحد من آخر دخول ناجح بالإنترنت — حساب أُوقف لا يدخل أوفلاين أسبوعًا من جهاز آخر
// آخر استخدام ناجح أونلاين (يُختم عند كل دخول ناجح للتطبيق):
// lastSignInTime في Auth يتحدّث عند إدخال كلمة المرور فقط لا عند
// تجديد التوكن الصامت، فمستخدم يومي كان يُطرد بعد انتهاء الصلاحية من آخر
// إدخال كلمة مرور رغم استخدامه اليومي. الختم هنا هو الحكم.
const LAST_ONLINE_USE_KEY = 'matgar-last-online-use';
function stampLastOnlineUse(){
  try{ localStorage.setItem(LAST_ONLINE_USE_KEY, String(Date.now())); }catch(_e){}
}
function lastOnlineUseMs(){
  try{ const v = Number(localStorage.getItem(LAST_ONLINE_USE_KEY) || 0); return Number.isFinite(v) ? v : 0; }catch(_e){ return 0; }
}
// جلسة أوفلاين بمحقّق PBKDF2 موقّعة فقط (خطوة 7، بند 22):
// بلا WebCrypto لا تُحفظ جلسة أصلًا، وغير الموقّعة/بهاش قديم
// تُرفض وتُمسح. صلاحيتها 24 ساعة (OFFLINE_SESSION_TTL_MS).
let authAliases = {};
const storageReadCache = new Map();
const pendingSaves = new Map();
let renderFrame = null;
let productIndex = { source: null, all: [], active: [], byId: new Map(), names: [] };
function perfStart(name){ window.MatgarPerf?.start(name); }
function perfEnd(name){ window.MatgarPerf?.end(name); }
/* سجل أخطاء صحة النظام: أي خطأ ولو بسيطًا يُسجَّل محليًا (آخر 50 نوعًا،
   التكرار بعدّاد، بلا بيانات حساسة) ويظهر في لوحة صحة النظام للمدير
   بدل أن يضيع في console. الالتقاط العام (window.onerror و
   unhandledrejection) مثبّت مبكرًا في index.html قبل أي وحدة؛ هنا
   نسجّل أخطاء الحفظ والمزامنة والاشتراكات صراحة من مصادرها. */
const HEALTH_ERRORS_KEY = 'matgar-health-errors-v1';
let healthBadgeReady = false; // يصبح true بعد تعريف الشارة أسفل الوحدة
function readHealthErrorLog(){
  try{
    const parsed = JSON.parse(localStorage.getItem(HEALTH_ERRORS_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter(item => item && item.source && item.message) : [];
  }catch(_e){ return []; }
}
function recordHealthError(source, error){
  try{
    const message = error && typeof error === 'object'
      ? [error.code, error.message].filter(Boolean).join(' — ') || String(error)
      : String(error ?? '');
    if(typeof window.__matgarRecordHealthError === 'function'){
      window.__matgarRecordHealthError(source, message);
    }else{
      const next = MatgarUtils.addHealthError(readHealthErrorLog(), { source, message });
      localStorage.setItem(HEALTH_ERRORS_KEY, JSON.stringify(next));
    }
    if(healthBadgeReady) updateHealthBadge(true);
  }catch(_e){ /* سجل الأخطاء لا يجب أن يوقف النظام أبدًا */ }
}
function clearHealthErrorLog(){
  try{ localStorage.removeItem(HEALTH_ERRORS_KEY); }catch(_e){}
  if(healthBadgeReady) updateHealthBadge(true);
}
/* نجاح كل عملية بمصدرها (عيب أ): خريطة {مصدر الخطأ: آخر نجاح
   له بالمللي ثانية} في localStorage، تُسجَّل عند نجاح العملية
   نفسها لا عند مزامنة عامة — فخطأ مصدره غير الإعدادات يصبح
   قديمًا حين تنجح عمليته بعده. سقف 50 مصدرًا، والأقدم يُسقَط؛
   ومخنوقة 30 ثانية للمصدر نفسه حتى لا تكتب مع كل لقطة. */
const HEALTH_SUCCESS_KEY = 'matgar-health-success-v1';
const healthSuccessMarkedAt = {};
function readHealthSuccessMap(){
  try{
    const parsed = JSON.parse(localStorage.getItem(HEALTH_SUCCESS_KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  }catch(_e){ return {}; }
}
function recordHealthSuccess(source){
  try{
    const key = String(source || '').slice(0, 80);
    if(!key) return;
    const nowMs = Date.now();
    if(nowMs - (healthSuccessMarkedAt[key] || 0) < 30000) return;
    healthSuccessMarkedAt[key] = nowMs;
    const map = readHealthSuccessMap();
    map[key] = nowMs;
    const keys = Object.keys(map);
    if(keys.length > 50){
      keys.sort((a, b) => (Number(map[a]) || 0) - (Number(map[b]) || 0));
      keys.slice(0, keys.length - 50).forEach(k => delete map[k]);
    }
    localStorage.setItem(HEALTH_SUCCESS_KEY, JSON.stringify(map));
  }catch(_e){ /* تسجيل النجاح لا يوقف النظام أبدًا */ }
}
function rebuildProductIndex(){
  const products = Array.isArray(state.products) ? state.products : [];
  if(productIndex.source === products) return;
  const active = [], byId = new Map();
  products.forEach(product => {
    if(!product || !product.id) return;
    byId.set(String(product.id), product);
    // د-7: deleted/active موحّدة عبر isDeletedFlag/isActiveFlag —
    // نص 'false' ليست محذوفة ونص 'true' محذوفة في كل الشاشات.
    const isDeleted = MatgarUtils.isDeletedFlag(product.deleted);
    const isHidden = !MatgarUtils.isActiveFlag(product.active);
    if(!isDeleted && !isHidden) active.push(product);
  });
  productIndex = { source: products, all: products, active, byId,
    names: products.map(product => ({ product, name: String(product.name || '').toLowerCase(), barcode: MatgarUtils.normalizeBarcode(product.barcode).toLowerCase(), barcodeKey: MatgarUtils.barcodeKey(product.barcode) })) };
}
function invalidateProductIndex(){ productIndex.source = null; rebuildProductIndex(); }
function searchProducts(term, limit, options = false){
  // options: true قديمًا = includeDeleted، أو {includeDeleted, includeHidden}.
  // الافتراضي للبيع: لا محذوف ولا مخفي — البحث كان يبيع المخفي.
  const includeDeleted = options === true || options?.includeDeleted === true;
  const includeHidden = options?.includeHidden === true;
  rebuildProductIndex();
  const normalized = String(term || '').trim().toLowerCase();
  const normalizedBarcode = MatgarUtils.normalizeBarcode(term).toLowerCase();
  const termBarcodeKey = MatgarUtils.barcodeKey(term);
  if(!normalized) return limit ? productIndex.active.slice(0, limit) : productIndex.active.slice();
  const result = [];
  for(const entry of productIndex.names){
    const p = entry.product;
    const isDeleted = MatgarUtils.isDeletedFlag(p.deleted);
    const isHidden = !MatgarUtils.isActiveFlag(p.active);
    if((includeDeleted || !isDeleted) && (includeHidden || !isHidden) && (entry.name.includes(normalized) || entry.barcode.includes(normalizedBarcode) || (termBarcodeKey && entry.barcodeKey === termBarcodeKey))){
      result.push(entry.product);
      if(limit && result.length >= limit) break;
    }
  }
  return result;
}
function scheduleRender(){
  if(renderFrame !== null) return;
  const run = () => { renderFrame = null; if(currentUser) { applyRolePermissions(); renderAll(); } };
  renderFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 16);
}

/* ---------------- قفل تلقائي بعد عدم نشاط ----------------
   لو حد سايب الشاشة مفتوحة (كاشير نسي يقفل مثلًا)، النظام بيسجّل خروج
   تلقائي بعد 15 دقيقة من غير أي تفاعل، حماية لبيانات المتجر. */
let idleTimer = null;
let idleWarnTimer = null;
const IDLE_LIMIT_MS = 15 * 60 * 1000;
const IDLE_WARN_MS = 14 * 60 * 1000; // تحذير قبل الخروج التلقائي بدقيقة
function resetIdleTimer(){
  if(idleTimer) clearTimeout(idleTimer);
  if(idleWarnTimer) clearTimeout(idleWarnTimer);
  if(!currentUser) return;
  idleWarnTimer = setTimeout(() => { if(currentUser) showIdleWarning(); }, IDLE_WARN_MS);
  idleTimer = setTimeout(() => { if(currentUser) logout('idle'); }, IDLE_LIMIT_MS);
}
function stopIdleTimer(){
  if(idleTimer){ clearTimeout(idleTimer); idleTimer = null; }
  if(idleWarnTimer){ clearTimeout(idleWarnTimer); idleWarnTimer = null; }
}
// تحذير بمودال فقط إن لم يكن مودال آخر مفتوحًا، حتى لا نطيح بنافذة
// دفع أو فورم مفتوحة؛ والسلة محفوظة في كل الأحوال (أدناه).
function showIdleWarning(){
  if(document.getElementById('modalBack')?.classList.contains('open')) return;
  openModal(`
    <div class="modal-title">لسه موجود؟</div>
    <div class="muted" style="line-height:1.7; margin-bottom:12px;">مفيش تفاعل من 14 دقيقة، والجلسة هتتقفل تلقائيًا بعد دقيقة لحماية بيانات المتجر. السلة محفوظة وهترجع بعد الدخول تاني.</div>
    <button class="btn btn-primary btn-block" id="idleStayBtn">أنا هنا — استمر</button>
  `);
  document.getElementById('idleStayBtn')?.addEventListener('click', () => { closeModal(); resetIdleTimer(); });
}
// سلة الخروج التلقائي: تُحفظ محليًا وتُستعاد بعد الدخول التالي لنفس
// المستخدم على نفس الجهاز، حتى لا تضيع سلة مفتوحة بسبب الخمول.
const STASHED_CART_KEY = 'matgar-stashed-cart-v1';
function stashCartForIdleLogout(){
  try{
    if(!currentUser || !cart.length) return;
    localStorage.setItem(STASHED_CART_KEY, JSON.stringify({ username: normalizeUsername(currentUser.username), cart, savedAt: Date.now() }));
  }catch(_e){}
}
function restoreStashedCart(){
  try{
    const raw = localStorage.getItem(STASHED_CART_KEY);
    if(!raw) return;
    localStorage.removeItem(STASHED_CART_KEY);
    const stash = JSON.parse(raw);
    if(!stash || !Array.isArray(stash.cart) || !stash.cart.length) return;
    if(Date.now() - Number(stash.savedAt || 0) > 24 * 3600 * 1000) return;
    if(!currentUser || normalizeUsername(currentUser.username) !== normalizeUsername(stash.username)) return;
    if(cart.length) return;
    setCart(stash.cart);
    renderCart();
    toast('تمت استعادة سلّتك من قبل الخروج التلقائي');
  }catch(_e){}
}
['click','keydown','touchstart','mousemove'].forEach(evt => {
  document.addEventListener(evt, () => { if(currentUser) resetIdleTimer(); }, { passive: true });
});
let returnInProgress = false; // يمنع الضغط المزدوج على زر استرجاع الفاتورة
// نافذة التاريخ المحمّلة حاليًا (90 يومًا من المستودع): الأقدم منها يُجلب
// عند الطلب فقط (تقرير «الكل»)، والاشتراكات اللحظية لا تمسحه عند وصولها.
let historyWindowStartMs = 0;
let salesLoadedFromMs = 0;
let salesHistoryCompleteFromMs = 0;
let expensesHistoryCompleteFromMs = 0;
let shiftsHistoryTruncated = false;
let shiftsLoadedFromMs = 0;
let salesHistoryExpanded = false;
let reportHistoryIncomplete = false;
let shiftsHistoryCompleteFromMs = 0;
let olderHistoryLoader = null; // يُنشأ كسولًا من MatgarUtils (م-20)
let realtimeStartedFor = null; // معرّف المستخدم الذي تعمل اشتراكاته الآن
let lastMovesFetchAt = 0;
let movesLoaded = false; // المرحلة 3-8: الدخول لا يجلب الحركات؛ أول فتح لشاشة المخزون يجلبها كاملة مرة واحدة
let movesRefreshFailed = false; // ت-17: فشل تحديث الحركات يُعرض لا يُبتلع
let shiftsRefreshFailed = false; // ت-17: فشل تجديد الورديات يظهر على الشارة

/* ---- Firebase (shared, cross-device) ---- */
const firebaseConfig = {
  apiKey: "AIzaSyBqZRGwH4QcIbYlgzqLmmoz26Zmdog_6oA",
  authDomain: "story-market-35565.firebaseapp.com",
  projectId: "story-market-35565",
  storageBucket: "story-market-35565.firebasestorage.app",
  messagingSenderId: "670650453380",
  appId: "1:670650453380:web:0cd3af1a3b952ec57521d1",
  measurementId: "G-S2THL7E471"
};
let db = null;
let auth = null;
let secondaryAuth = null;
let firestoreRepository = null;
try{
  if(typeof firebase !== 'undefined'){
    firebase.initializeApp(firebaseConfig);
    // App Check (مراقبة، بلا إنفاذ بعد): مفتاح موقع reCAPTCHA Enterprise
    // (Fraud Defense) علني — سجّله أبو في Console؛ Classic مقفولة deprecated.
    // فشله أو غياب SDK لا يكسر الدخول أبدًا — try/catch ويكمل auth.
    try{
      if(firebase.appCheck) firebase.appCheck().activate(
        new firebase.appCheck.ReCaptchaEnterpriseProvider('6Ld2P1QuAAAAAEnAinWVFm_7qb8idpOTdZNd2aW6'), true);
    }catch(e){ console.warn('App Check غير مفعّلة:', e && (e.code || e.message)); }
    // auth أولًا: فشل firestore لا يحجب الدخول.
    auth = firebase.auth();
    auth.setPersistence(firebase.auth.Auth.Persistence.LOCAL).catch(err => {
      console.warn('تعذر تثبيت جلسة Firebase محليًا:', err.code || err.message);
      recordHealthError('جلسة تسجيل الدخول', err);
    });
    db = firebase.firestore();
    // تفعيل التخزين المحلي المدمج في Firestore (IndexedDB داخلي): بيخلي القراءة
    // شغالة حتى من غير إنترنت من آخر نسخة وصلت، وأي كتابة وإنت أوفلاين بتتصف
    // في طابور وتتبعت تلقائيًا لحظة رجوع الاتصال، من غير أي كود إضافي منّا.
    db.enablePersistence({ synchronizeTabs: true }).catch(err => {
      // failed-precondition = فاتح أكتر من تاب لنفس الموقع؛ unimplemented = متصفح قديم مش بيدعمها
      console.warn('Offline persistence غير مفعّلة:', err.code);
      recordHealthError('التخزين المحلي لقاعدة البيانات', err);
    });
    // تطبيق ثانوي منفصل: بيستخدم بس لحظة إنشاء مستخدم جديد من شاشة الإعدادات
    // عشان إنشاء حساب Firebase Auth لموظف جديد ميعملش تسجيل خروج تلقائي للمدير الحالي
    const secondaryApp = firebase.initializeApp(firebaseConfig, 'Secondary');
    secondaryAuth = secondaryApp.auth();
  }
}catch(e){ db = null; recordHealthError('تهيئة قاعدة البيانات', e); }
if(db) firestoreRepository = MatgarStore.createStoreRepository(db);

// بيحول اسم المستخدم لصيغة إيميل صالحة لـ Firebase Auth (مش محتاج يكون إيميل حقيقي)
function usernameToEmail(username){
  return MatgarUtils.internalEmailForUsername(username);
}
function authEmailCacheKey(username){
  return `matgar-auth-email:${normalizeUsername(username)}`;
}
function cachedAuthEmail(username){
  try{ return localStorage.getItem(authEmailCacheKey(username)) || ''; }catch(_e){ return ''; }
}
async function loadAuthAliases(){
  const cacheKey = 'matgar-auth-aliases-v1';
  if(window.__MATGAR_AUTH_ALIASES__ && typeof window.__MATGAR_AUTH_ALIASES__ === 'object'){
    authAliases = window.__MATGAR_AUTH_ALIASES__;
    try{ localStorage.setItem(cacheKey, JSON.stringify(authAliases)); }catch(_e){}
    return;
  }
  try{
    const response = await fetch(`./auth-aliases.json?v=${encodeURIComponent(location.pathname)}`, { cache:'no-store' });
    if(response.ok){
      const parsed = await response.json();
      if(parsed && typeof parsed === 'object'){
        authAliases = parsed;
        localStorage.setItem(cacheKey, JSON.stringify(parsed));
        return;
      }
    }
  }catch(_e){}
  try{
    const parsed = JSON.parse(localStorage.getItem(cacheKey) || '{}');
    if(parsed && typeof parsed === 'object') authAliases = parsed;
  }catch(_e){ authAliases = {}; }
}
function rememberAuthEmail(username, email){
  if(!username || !email) return;
  try{ localStorage.setItem(authEmailCacheKey(username), String(email).trim().toLowerCase()); }catch(_e){}
}
function isActiveUser(user){
  // ح-3: نفس حكم loginRecordDecision والقواعد — الغائب نشط
  // (سجل قديم)، والحاضر بغير قيمة «نعم» ('yes' مثلًا) إيقاف،
  // لا نشط ضمنيًا كما كان isActiveFlag يقرأه.
  return !!user && (user.active === undefined || MatgarUtils.isTrueFlag(user.active))
    && !MatgarUtils.isDeletedFlag(user.deleted);
}
// ح-3: دور currentUser يُطبَّع قبل loadAll حتى يرى readState
// 'Cashier'/'كاشير' كاشيرًا (مقارنته صارمة role==='cashier')،
// و'ADMIN'/'MANAGER' مديرًا في كل فحوص الواجهة الصارمة.
function withNormalizedRole(user){
  if(!user) return user;
  const role = MatgarUtils.normalizeRole(user.role);
  return role ? { ...user, role } : user;
}
// تسجيل آخر دخول للمستخدم في سجله — يظهر في بطاقة المستخدمين عند المدير.
// أفضل جهد: فشل الحفظ لا يمنع الدخول ولا يظهر رسالة.
function recordLastLogin(user){
  if(!user || !user.id) return;
  const record = MatgarUtils.findById(state.users, user.id);
  if(!record) return;
  record.lastLoginAt = Date.now();
  // أس-1: كتابة مصغّرة (lastLoginAt وحده) لا حفظ السجل
  // المطبَّع كاملًا — كاشير قديم role:'كاشير'/active:'1' كان
  // يُرفض من changedOnly في القواعد عند كل دخول.
  if(COLLECTIONS_BACKEND_ENABLED
    && window.MatgarCollections && MatgarCollections.updateOwnUserFields){
    MatgarCollections.updateOwnUserFields(
      { lastLoginAt: record.lastLoginAt }, record).catch(() => {});
  } else {
    save('users').catch(() => {});
  }
}
function clearOfflineSession(username){
  try{
    if(username){
      const session = JSON.parse(localStorage.getItem(OFFLINE_SESSION_KEY) || 'null');
      if(!session || session.username !== normalizeUsername(username)) return;
    }
    localStorage.removeItem(OFFLINE_SESSION_KEY);
  }catch(_e){}
}
async function cacheOfflineSession(username, password, user, savedAt = Date.now()){
  if(!isActiveUser(user)) return;
  try{
    // خطوة 7 (بند 22): محقّق PBKDF2 بملح فقط — بلا WebCrypto لا
    // جلسة أوفلاين (المنصة HTTPS فـ WebCrypto متاح؛ سياق غير آمن
    // يفقد الدخول الأوفلاين ولا يسقط لهاش ضعيف قابل للعكس).
    const verifier = await MatgarUtils.createPasswordVerifier(password).catch(() => null);
    if(!verifier){ console.warn('لا جلسة أوفلاين: WebCrypto غير متاح'); return; }
    const expiresAt = savedAt + OFFLINE_SESSION_TTL_MS;
    // بند 8 (إصلاح C): حمولة الجلسة (اسم/معرّف/دور/انتهاء)
    // موقّعة بمفتاح مشتق من كلمة المرور — تعديل الدور من
    // devtools يفشل التحقق عند القراءة. بلا WebCrypto لا توقيع
    // (جلسة 24 ساعة فقط كما أعلاه).
    const userSnapshot = { id:user.id, name:user.name, username:user.username, role:user.role, authEmail:user.authEmail || '', active:true, deleted:false };
    const sig = await MatgarUtils.createSessionSignature(password, {
      username: normalizeUsername(username), userId: user.id, role: user.role, expiresAt
    }).catch(() => null);
    if(!sig){ console.warn('لا جلسة أوفلاين: تعذّر توقيع الحمولة'); return; }
    localStorage.setItem(OFFLINE_SESSION_KEY, JSON.stringify({
      username: normalizeUsername(username),
      verifier, sig,
      user: userSnapshot,
      savedAt,
      expiresAt
    }));
  }catch(_e){}
}
// ترجع { user, reason }: reason فارغة عند النجاح، أو 'expired'/'inactive'
// لرسالة واضحة، وnull عند غياب الجلسة أو خطأ كلمة المرور.
// بند 8: reason 'tampered' عند فشل التحقق من التوقيع — الجلسة
// تُمسح فورًا ولا يُقبل دور معدَّل من devtools.
async function readOfflineSession(username, password){
  try{
    const raw = localStorage.getItem(OFFLINE_SESSION_KEY);
    const session = raw ? JSON.parse(raw) : null;
    if(!session || session.username !== normalizeUsername(username)) return null;
    if(!session.user || !session.user.id) return null;
    // خطوة 7 (بند 22): جلسة بلا محقّق PBKDF2 أو بلا توقيع
    // (قديمة قبل التوقيع أو بهاش simpleHash) تُرفض وتُمسح —
    // قبولها مرة واحدة انتهى؛ الدخول بالإنترنت مرة يجددها موقّعة.
    // عمرها الأقصى 24 ساعة أصلًا فلا جلسة شرعية حية تنكسر.
    if(!session.verifier || !session.sig){
      clearOfflineSession(username);
      return { user:null, reason:'tampered' };
    }
    const verified = await MatgarUtils.verifyPasswordVerifier(password, session.verifier);
    if(!verified) return null;
    const savedAt = Number(session.savedAt || 0);
    // جلسة قديمة بـ expiresAt أطول (قبل تقصير الصلاحية) تُقصّ
    // لليوم الواحد مهما قال المخزّن.
    const legacyCap = savedAt + OFFLINE_SESSION_TTL_MS;
    const expiresAt = Math.min(
      Number(session.expiresAt || (savedAt ? savedAt + OFFLINE_SESSION_TTL_MS : 0)),
      legacyCap);
    if(!savedAt || !expiresAt || Date.now() > expiresAt || savedAt > Date.now() + 5 * 60 * 1000){
      clearOfflineSession(username);
      return { user:null, reason:'expired' };
    }
    // بند 8: توقيع لا يتحقق = حمولة معدَّلة (دور مرفوع أو انتهاء
    // ممدَّد) — تُمسح الجلسة ولا تُقبل.
    const sigOk = await MatgarUtils.verifySessionSignature(password, {
      username: normalizeUsername(username), userId: session.user.id,
      role: session.user.role, expiresAt
    }, session.sig).catch(() => false);
    if(!sigOk){
      clearOfflineSession(username);
      return { user:null, reason:'tampered' };
    }
    if(!isActiveUser(session.user)){
      clearOfflineSession(username);
      return { user:null, reason:'inactive' };
    }
    // ترقية تكرارات PBKDF2 القديمة (120k) عند هذا الدخول دون تمديد المدة.
    const needsUpgrade = Number(session.verifier.iterations) < 600000
      || Number(session.sig.iterations) < 600000;
    return { user:{ ...session.user, active:true }, reason:'', savedAt, needsUpgrade };
  }catch(_e){ return null; }
}

// بند 8: إعادة تحقق من دور/نشاط المستخدم عند المزامنة — دور
// الخادم هو الحقيقة لا لقطة الجلسة المحلية.
// - بلا جلسة أوفلاين (دخول أونلاين عادي): لا شيء يُتحقق.
// - مطابقة: العلَم يُصفَّر (الجلسة الآن موثوقة) وتتم المزامنة.
// - دور مختلف: يُخفَّض الدور في الذاكرة لدور الخادم الحقيقي
//   (رفع مزوَّر يتبخر)، وتُمسح الجلسة المحلية، وتتم المزامنة
//   — فواتير حقيقية لا تُحبس بسبب دور قديم.
// - حساب موقوف/محذوف/بلا سجل على الخادم: المزامنة تتوقف
//   (return false) والفواتير تبقى في الطابور للمدير.
// - فشل القراءة (شبكة): تُسجَّل وتتم المزامنة — خطأ شبكة لا
//   يُعامل كرفع دور. الخطر المتبقي: من يعرف كلمة المرور يستطيع
//   توقيع جلسة معدَّلة، والتحقق هنا هو ما يكشف رفعه؛ والدور
//   دون اتصال استشاري حتى أول مزامنة؛ وقواعد Firestore على
//   الخادم هي الحكم النهائي على كل كتابة مهما قال المحلي.
let currentUserFromOfflineSession = false;
function isOfflineSessionUser(){ return currentUserFromOfflineSession; }
async function revalidateOfflineSessionRole(){
  if(!currentUserFromOfflineSession) return true;
  if(!navigator.onLine || !db || !currentUser) return true;
  let server = null;
  try{
    const snap = await MatgarUtils.withTimeout(
      MatgarCollections.collection('users').doc(String(currentUser.id)).get(),
      10000, 'انتهت مهلة التحقق من دور المستخدم');
    if(!snap || !snap.exists) return false;
    server = snap.data() || null;
  }catch(error){
    recordHealthError('التحقق من دور المستخدم قبل المزامنة', error);
    return true;
  }
  if(!server || !isActiveUser(server)) return false;
  const serverRole = MatgarUtils.normalizeRole(server.role);
  if(serverRole && serverRole !== MatgarUtils.normalizeRole(currentUser.role)){
    currentUser = withNormalizedRole({ ...currentUser, role: serverRole });
    clearOfflineSession(currentUser.username);
    toast('تغيّر دورك على الخادم — تم تحديث صلاحياتك لتطابق الخادم');
  }
  currentUserFromOfflineSession = false;
  return true;
}
function loginEmailCandidates(username, knownUser){
  // المرحلة 4: اتحاد كل البريدات المعروفة (انظر shared-utils) —
  // بريد محفوظ قديم خاطئ لا يحجب المشتق ولا admin2@ بعد الآن.
  return MatgarUtils.loginEmailCandidates(username,
    (knownUser && knownUser.authEmail) || '',
    cachedAuthEmail(username),
    authAliases[normalizeUsername(username)] || '');
}
// اسم المستخدم هو معرّف الدخول في الواجهة، لذلك توحّد المقارنة بين
// شاشة الإضافة وشاشة الدخول وبيانات Firestore القديمة.
function normalizeUsername(username){
  return String(username || '').trim().toLowerCase();
}
function findStoreUser(username){
  const normalized = normalizeUsername(username);
  // دفعة 3 (1): البحث ببريده أيضًا — كتابة البريد كانت لا تجد
  // المستخدم فتضيع مرشحات بريد السجل.
  return state.users.find(u => normalizeUsername(u.username) === normalized
    || (normalized.includes('@') && normalizeUsername(u.authEmail) === normalized));
}

// ت-10: نسخة storeData الأخيرة التي قرأناها/كتبناها لكل مفتاح؛
// الكتابة التالية مشروطة بها فلا تدهس كتابة جهاز آخر أحدث.
const storeDataVersions = new Map();
async function fsGet(key){
  if(typeof firestoreRepository.getMeta === 'function'){
    const meta = await firestoreRepository.getMeta(key);
    storeDataVersions.set(key, meta.exists ? meta.updatedAt : null);
    return meta.value;
  }
  return firestoreRepository.get(key);
}
async function fsSet(key, value, expectedUpdatedAt){
  const options = expectedUpdatedAt !== undefined
    ? { expectedUpdatedAt }
    : (storeDataVersions.has(key) ? { expectedUpdatedAt: storeDataVersions.get(key) } : undefined);
  const result = await firestoreRepository.set(key, value, options);
  if(typeof result === 'number') storeDataVersions.set(key, result);
  return result;
}

/* ---- IndexedDB fallback — used automatically when Firebase/Claude storage aren't reachable ---- */
function idbOpen(){
  // إصدار موحد 2 مع كل فاتحي storeSystemDB_v1 وبترقية محروسة:
  // فتح بإصدار 1 بعد ترقية الطابور لـ2 كان يغلق الاتصالات.
  return new Promise((resolve, reject) => {
    if(!('indexedDB' in window)){ reject(new Error('no indexedDB')); return; }
    const req = indexedDB.open('storeSystemDB_v1', 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if(!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if(!db.objectStoreNames.contains('outbox')){
        const outbox = db.createObjectStore('outbox', { keyPath: 'clientOperationId' });
        outbox.createIndex('status', 'status', { unique: false });
        outbox.createIndex('createdAt', 'createdAt', { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
  });
}
function idbGet(key){
  return idbOpen().then(db => new Promise((resolve, reject) => {
    const done = (fn, value) => { try { db.close(); } catch(_e) {} fn(value); };
    let tx;
    try { tx = db.transaction('kv', 'readonly'); } catch(e) { done(reject, e); return; }
    const req = tx.objectStore('kv').get(key);
    req.onsuccess = () => done(resolve, req.result === undefined ? null : req.result);
    req.onerror = () => done(reject, req.error);
  }));
}
function idbSet(key, value){
  return idbOpen().then(db => new Promise((resolve, reject) => {
    const done = (fn, value2) => { try { db.close(); } catch(_e) {} fn(value2); };
    let tx;
    try { tx = db.transaction('kv', 'readwrite'); } catch(e) { done(reject, e); return; }
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => done(resolve, true);
    tx.onerror = () => done(reject, tx.error);
    tx.onabort = () => done(reject, tx.error || new Error('indexeddb-write-aborted'));
  }));
}

const hasClaudeStorage = typeof window.storage !== 'undefined' && window.storage && typeof window.storage.get === 'function';
async function loadLocalUsersForLogin(){
  try{
    const raw = hasClaudeStorage
      ? (await window.storage.get(KEYS.users).catch(() => null))?.value
      : await idbGet(KEYS.users);
    if(raw){
      const parsed = JSON.parse(raw);
      if(Array.isArray(parsed)) state.users = parsed;
    }
  }catch(_e){ /* لا نمنع شاشة الدخول إذا لم توجد نسخة محلية */ }
}
async function storageGet(key){
  const cached = storageReadCache.get(key);
  if(cached && Date.now() - cached.at < 30000){
    window.MatgarPerf?.increment('storage.cacheHit');
    return cached.value;
  }
  window.MatgarPerf?.increment('storage.cacheMiss');
  if(db){
    try{
      const value = await fsGet(key);
      if(value != null){ storageReadCache.set(key, { value, at: Date.now() }); idbSet(key, value).catch(() => {}); }
      return value;
    }
    catch(e){
      // بعض المستندات الاختيارية (الإعدادات/المصروفات) قد تكون محمية
      // بقواعد أقدم؛ لا نسمح بفشلها أن يعطّل مزامنة المنيو والمبيعات.
      if(!['settings', 'expenses'].includes(key)){
        firebaseReadFailed = true;
        storageMode = 'firebase-fallback';
      }
      console.warn('تعذر قراءة مستند Firebase:', key, e);
      recordHealthError(`قراءة البيانات (${key})`, e);
    }
  }
  if(hasClaudeStorage){
    const r = await window.storage.get(key).catch(() => null);
    const value = r ? r.value : null;
    if(value != null) storageReadCache.set(key, { value, at: Date.now() });
    return value;
  }
  const value = await idbGet(key);
  if(value != null) storageReadCache.set(key, { value, at: Date.now() });
  return value;
}
async function storageSet(key, value){
  // أثناء انقطاع الإنترنت نكتب فورًا إلى IndexedDB بدل تعطيل العمل؛
  // Firestore سيحتفظ بما لديه من cache، وتبقى البيانات الجديدة على الجهاز.
  // بند 6 (إصلاح C): لا قائمة dirty بعد الآن — المسار القديم
  // (storeData) لا يملؤها في البناء المشحون، والكتابة هنا
  // ذاكرة محلية فقط حتى إعادة التحميل.
  if(!navigator.onLine){
    storageMode = 'browser-offline';
    const result = await idbSet(key, value);
    storageReadCache.set(key, { value, at: Date.now() });
    return result;
  }
  if(db){
    try{
      const result = await fsSet(key, value);
      // ت-10: تعارض نسخة = جهاز آخر كتب أحدث؛ لا ندهسه ولا نسمّم
      // كاش القراءة بقيمة لم تُحفظ.
      if(result === false){
        recordHealthError(`حفظ البيانات (${key})`, 'نسخة أحدث على جهاز آخر — لم يُدهس التعديل الأحدث');
        storageReadCache.delete(key);
        return false;
      }
      storageReadCache.set(key, { value, at: Date.now() });
      return result;
    }
    catch(e){
      firebaseReadFailed = true;
      storageMode = 'firebase-fallback';
      console.error('تعذر حفظ البيانات في Firebase:', key, e);
      recordHealthError(`حفظ البيانات (${key})`, e);
      if(currentUser) return false;
    }
  }
  if(hasClaudeStorage){
    await window.storage.set(key, value);
    const result = true;
    storageReadCache.set(key, { value, at: Date.now() });
    return result;
  }
  const result = await idbSet(key, value);
  storageReadCache.set(key, { value, at: Date.now() });
  return result;
}

/* ================= الكتابة الحساسة والطابور دون اتصال ================= */
function requireCloudForSensitiveWrite(){
  if(!navigator.onLine) return true;
  // وجود Firestore هو معيار السماح بمحاولة البيع؛ وضع firebase-fallback
  // قد ينتج عن مستند اختياري أو قراءة قديمة، ولا يعني أن معاملة البيع
  // نفسها غير متاحة. نترك Firestore يعيد الخطأ الحقيقي إن كانت الصلاحية
  // أو الشبكة غير متاحة بدل رفض الفاتورة مسبقًا برسالة مضللة.
  if(db) return true;
  if(!hasClaudeStorage && !window.indexedDB){
    toast('الاتصال السحابي غير متاح. لم يتم حفظ العملية حتى لا تختلف البيانات بين الأجهزة.');
    return false;
  }
  return true;
}

function createClientOperationId(){
  return (window.crypto && typeof window.crypto.randomUUID === 'function')
    ? window.crypto.randomUUID()
    : `offline-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function dispatchOfflineQueueChanged(){
  refreshOfflineReservations();
  window.dispatchEvent(new CustomEvent('offline-queue-changed'));
}
// ح-6: حجز كميات فواتير الطابور المعلّقة من «المتاح» عند الإضافة
// للسلة. يُحدَّث مع كل تغيير في الطابور وعند أول حساب.
let offlineReservedCache = null;
function refreshOfflineReservations(){
  if(!window.MatgarOfflineQueue || typeof window.MatgarOfflineQueue.list !== 'function') return;
  window.MatgarOfflineQueue.list()
    .then(records => { offlineReservedCache = MatgarUtils.queuedReservedQuantities(records); })
    .catch(() => {});
}

async function loadAll(){
  perfStart('loadAll');
  // دفعة D: حجز كميات الطابور يُحمَّل مع فتح المنصة لا عند أول
  // إضافة للسلة (كانت الأولى بلا حجز حتى يصل الرد).
  refreshOfflineReservations();
  dataLoadFailed = false;
  // ح-13: معرّف جلسة التحميل — نتيجة متأخرة بعد دخول مستخدم آخر
  // لا تستبدل حالته ببيانات جلسة سابقة.
  const loadSessionUserId = currentUser?.id || null;
  const loadSessionStale = () => (currentUser?.id || null) !== loadSessionUserId;
  try{
    // المسار الجديد يقرأ كل كيان من مستند مستقل؛ لا نخلط بينه وبين
    // مستندات storeData القديمة إلا إذا بقي العلم مغلقًا.
    if(COLLECTIONS_BACKEND_ENABLED){
      const next = await MatgarCollections.readState(currentUser);
      if(loadSessionStale()) return;
      historyWindowStartMs = next.historyWindowStart || 0;
      salesLoadedFromMs = next.salesLoadedFromMs || historyWindowStartMs;
      salesHistoryCompleteFromMs = next.salesHistoryCompleteFromMs ?? historyWindowStartMs;
      expensesHistoryCompleteFromMs = next.expensesHistoryCompleteFromMs ?? null;
      shiftsHistoryTruncated = next.shiftsHistoryTruncated === true;
      shiftsLoadedFromMs = next.shiftsLoadedFromMs || 0;
      shiftsHistoryCompleteFromMs = shiftsHistoryTruncated ? shiftsLoadedFromMs + 1 : 0;
      salesHistoryExpanded = false;
      reportHistoryIncomplete = false;
      lastMovesFetchAt = Date.now();
      movesLoaded = false;
      state.products = next.products || [];
      state.deletedProducts = next.deletedProducts || [];
      state.sales = next.sales || [];
      state.operationalSales = next.operationalSales || [];
      state.moves = next.moves || [];
      state.categories = next.categories?.length ? next.categories : [...MatgarUtils.MENU_CATEGORIES];
      state.settings = Object.assign({}, DEFAULT_SETTINGS, stripLoyaltySettings(next.settings));
      state.users = next.users || [];
      state.suppliers = next.suppliers || [];
      state.parked = next.parked || [];
      state.expenses = next.expenses || [];
      state.shifts = next.shifts || [];
      state.returnAdjustments = next.returnAdjustments || [];
      state.returnAdjustmentsTruncated = next.returnAdjustmentsTruncated === true;
      state.returnAdjustmentsTotalKnown = Number(next.returnAdjustmentsTotalKnown) || 0;
      state.productCosts = next.productCosts || [];
      state.purchaseOrders = next.purchaseOrders || [];
      state.stockCounts = next.stockCounts || [];
      state.saleCosts = next.saleCosts || [];
      state.purchaseOrdersTruncated = next.purchaseOrdersTruncated === true;
      state.stockCountsTruncated = next.stockCountsTruncated === true;
      state.parkedOrdersTruncated = next.parkedOrdersTruncated === true;
      state.productsTruncated = next.productsTruncated === true;
      state.productCostsTruncated = next.productCostsTruncated === true;
      // ترحيل التكلفة القديمة عند دخول المدير، وحذفها من حالة
      // الكاشير المحلية فورًا (لا تظهر ولا تُحفظ من جهازه).
      await migrateLegacyProductCosts();
      // دفعة C م-12: استكمال حجوزات أسماء القدامى مرة واحدة في
      // الجلسة عند دخول المدير، أفضل جهد لا يعطّل الدخول.
      if(currentUser?.role === 'admin' && !window.__usernameBackfillDone){
        window.__usernameBackfillDone = true;
        MatgarCollections.backfillUsernameReservations(state.users).catch(() => {});
      }
      // ح-13: إعادة فحص الجلسة بعد انتظار الترحيل — نتيجة
      // متأخرة لا تختم مزامنة جلسة مستخدم آخر ولا حالتها.
      if(loadSessionStale()) return;
      storageOK = true;
      storageMode = 'firebase';
      markCloudSyncSuccess();
      invalidateProductIndex();
      return;
    }
    // كل استدعاء يبدأ بفحص جديد؛ لا نُبقي تحذيرًا قديمًا إذا عادت القراءة
    // من Firebase للعمل في محاولة لاحقة.
    firebaseReadFailed = false;
    const results = await Promise.all(Object.values(KEYS).map(k => storageGet(k).catch(() => null)));
    if(loadSessionStale()) return;
    const [p, s, m, c, st, u, sup, pk, ex, sh, pc, po, sc, cu, ra, scost, lm] = results;
    const legacyProducts = p ? JSON.parse(p) : [];
    state.products   = legacyProducts.filter(item => !MatgarUtils.isDeletedFlag(item.deleted));
    state.deletedProducts = legacyProducts.filter(item => MatgarUtils.isDeletedFlag(item.deleted));
    state.sales       = s  ? JSON.parse(s)  : [];
    state.operationalSales = [];
    state.moves       = m  ? JSON.parse(m)  : [];
    state.categories = c  ? JSON.parse(c)  : [...MatgarUtils.MENU_CATEGORIES];
    state.settings   = st ? Object.assign({}, DEFAULT_SETTINGS, stripLoyaltySettings(JSON.parse(st))) : { ...DEFAULT_SETTINGS };
    state.users       = u  ? JSON.parse(u)  : [];
    state.suppliers   = sup ? JSON.parse(sup) : [];
    state.parked       = pk ? JSON.parse(pk) : [];
    state.expenses     = ex ? JSON.parse(ex) : [];
    state.shifts       = sh ? JSON.parse(sh) : [];
    // ح-3: عملاء وقيود مردود محلية تُقرأ كما حُفظت عند الاستعادة.
    state.customers    = cu ? JSON.parse(cu) : [];
    customersCache = state.customers;
    customersLoadedAt = state.customers.length ? Date.now() : 0;
    state.returnAdjustments = ra ? JSON.parse(ra) : [];
    state.returnAdjustmentsTruncated = false;
    state.returnAdjustmentsTotalKnown = state.returnAdjustments.length;
    // الوضع المحلي القديم: التكلفة والشراء والجرد للمدير فقط أيضًا.
    const localAdmin = currentUser?.role === 'admin';
    state.productCosts = localAdmin && pc ? JSON.parse(pc) : [];
    state.purchaseOrders = localAdmin && po ? JSON.parse(po) : [];
    state.stockCounts = localAdmin && sc ? JSON.parse(sc) : [];
    state.saleCosts = localAdmin && scost ? JSON.parse(scost) : [];
    state.ledgerMoves = localAdmin && lm ? JSON.parse(lm) : [];
    state.ledgerMovesTruncated = false;
    movesLoaded = true; // الوضع المحلي يقرأ المستندات كاملة فلا جلب كسول
    // الوضع المحلي يقرأ المستندات كاملة من التخزين المحلي فلا قصّ هنا.
    state.purchaseOrdersTruncated = false;
    state.stockCountsTruncated = false;
    state.parkedOrdersTruncated = false;
    state.productsTruncated = false;
    state.productCostsTruncated = false;
    if(localAdmin) await migrateLegacyProductCosts();
    else stripLegacyBuyPrice();
    if(loadSessionStale()) return;
    storageOK = true;
    // القراءة السحابية الأساسية تعمل حتى لو تعذر مستند اختياري.
    storageMode = !navigator.onLine ? 'browser-offline' : (firebaseReadFailed ? 'firebase-fallback' : (db ? 'firebase' : (hasClaudeStorage ? 'claude' : 'browser')));
    invalidateProductIndex();
    if(!p) await save('products');
    if(!c) await save('categories');
    // لا نحاول إنشاء مستند إعدادات محمي بقواعد قديمة؛ الإعداد الافتراضي
    // المحلي يكفي ولا يجب أن يوقف مزامنة البيانات التشغيلية.
    recordHealthSuccess('تحميل بيانات المحل');
  }catch(e){
    // ح-13: فشل متأخر من جلسة سابقة لا يصفّر حالة المستخدم
    // الحالي ولا يعلّم تحميله فاشلًا — الجلسة الجديدة تحكم.
    if(loadSessionStale()) return;
    storageOK = false;
    storageMode = 'none';
    dataLoadFailed = true;
    // ح-13: فشل التحميل يصفّر كل الحالة لا المنتجات فقط — بيانات
    // جلسة سابقة (مبيعات/مستخدمون/تكاليف/إعدادات) لا تبقى معروضة
    // لمستخدم جديد، والخطأ واضح.
    state.products = [];
    state.deletedProducts = [];
    state.sales = [];
    state.operationalSales = [];
    state.moves = [];
    state.users = [];
    state.suppliers = [];
    state.parked = [];
    state.expenses = [];
    state.shifts = [];
    state.returnAdjustments = [];
    state.returnAdjustmentsTruncated = false;
    state.returnAdjustmentsTotalKnown = 0;
    state.productCosts = [];
    state.purchaseOrders = [];
    state.stockCounts = [];
    state.saleCosts = [];
    state.ledgerMoves = [];
    state.ledgerMovesTruncated = false;
    state.settings = { ...DEFAULT_SETTINGS };
    state.categories = [...MatgarUtils.MENU_CATEGORIES];
    state.purchaseOrdersTruncated = false;
    state.stockCountsTruncated = false;
    state.parkedOrdersTruncated = false;
    state.productsTruncated = false;
    state.productCostsTruncated = false;
    // كاش العملاء ومتغيرات نافذة التاريخ من الجلسة السابقة
    // تُصفَّر مع الحالة، وإلا ظهر عملاء/اكتمال تاريخ قديم
    // فوق حالة فارغة فاشلة التحميل.
    customersCache = [];
    customersLoadedAt = 0;
    historyWindowStartMs = 0;
    salesLoadedFromMs = 0;
    salesHistoryCompleteFromMs = Date.now();
    expensesHistoryCompleteFromMs = null;
    shiftsHistoryTruncated = true;
    shiftsLoadedFromMs = Date.now();
    shiftsHistoryCompleteFromMs = Date.now();
    salesHistoryExpanded = false;
    reportHistoryIncomplete = true;
    lastMovesFetchAt = 0;
    invalidateProductIndex();
    recordHealthError('تحميل بيانات المحل', e);
    toast('تعذر تحميل بيانات المتجر — تحقق من الاتصال وحاول مرة أخرى');
  } finally {
    perfEnd('loadAll');
  }
}

// دمج عناصر أقدم/أحدث بلا تكرار مع الحفاظ على ترتيب الأحدث أولًا.
function mergeHistoryItems(existing, incoming){
  const byId = new Map();
  [...(existing || []), ...(incoming || [])].forEach(item => {
    if(item && item.id !== undefined) byId.set(String(item.id), item);
  });
  return [...byId.values()].sort((a,b) => MatgarUtils.overviewTimestamp(b.date) - MatgarUtils.overviewTimestamp(a.date));
}
// قرار صاحب المنصة: لا رسالة تحذير في المسار الطبيعي. النسخة الاحتياطية
// والتقارير تتم مباشرة عندما تكون البيانات صغيرة، وحتى عندما يتعذر
// التقدير (فشل العدّ لا يعني أن البيانات ضخمة). لا يظهر أي تنبيه إلا عند
// تقدير حقيقي مثبت بالأرقام فوق الحد، وبصياغة هادئة واضحة.
async function confirmLargeHistoryFetch(estimate, actionLabel){
  const threshold = MatgarCollections.LARGE_HISTORY_FETCH_THRESHOLD || 5000;
  if(!estimate || !Number.isFinite(estimate.documents)) return true;
  if(estimate.documents <= threshold) return true;
  return confirmInApp('جلب تاريخ كبير', `${actionLabel}: سيتم جلب حوالي ${estimate.documents.toLocaleString('ar-EG')} مستند (${estimate.estimatedReads.toLocaleString('ar-EG')} قراءة تقريبًا من حصة Firebase اليومية).\n\nالمتابعة الآن؟`, 'متابعة');
}

// جلب مبيعات فترة تقرير عند الطلب فقط إن قصّها السقف العددي عند الدخول.
// الجلب مقيد بالجزء الناقص من الفترة، لا بالتاريخ كله، ويُحذَّر منه قبل
// تنفيذه إن كان ضخمًا. الرفض لا يعرض أرقامًا ناقصة بصمت: تُعلَّم الفترة
// جزئية في عنوان التقرير.
async function ensureSalesHistoryForRange(startMs, label){
  const fromMs = Math.max(0, Number(startMs) || 0);
  if(!COLLECTIONS_BACKEND_ENABLED || !db || !currentUser) return true;
  const completeness = () => ({
    sales: salesHistoryCompleteFromMs <= fromMs,
    expenses: expensesHistoryCompleteFromMs !== null
      && expensesHistoryCompleteFromMs <= fromMs,
    shifts: shiftsHistoryCompleteFromMs <= fromMs
  });
  const initial = completeness();
  if(initial.sales && initial.expenses && initial.shifts){
    reportHistoryIncomplete = false;
    return true;
  }
  // م-20: الوعد مفتاح بالفترة — طلب أقدم أثناء جلب أضيق يُسلسل
  // بعده ويجلب فترته، لا يرث نتيجة الأضيق فيبقى التقرير جزئيًا.
  if(!olderHistoryLoader) olderHistoryLoader = MatgarUtils.createKeyedHistoryLoader();
  return olderHistoryLoader.run(fromMs, async () => {
    // إعادة فحص بعد انتظار جلب سابق: قد يكون أكمل هذه الفترة.
    const { sales: salesComplete, expenses: expensesComplete,
      shifts: shiftsComplete } = completeness();
    if(salesComplete && expensesComplete && shiftsComplete){
      reportHistoryIncomplete = false;
      return true;
    }
    try{
      const beforeMs = (salesLoadedFromMs || Date.now()) + 1;
      const shiftsBeforeMs = (shiftsLoadedFromMs || Date.now()) + 1;
      const estimate = await MatgarCollections.estimateHistoryFetch(currentUser, {
        startMs: fromMs, beforeMs, includeSales: !salesComplete,
        includeExpenses: !expensesComplete, includeShifts: !shiftsComplete
      });
      if(!await confirmLargeHistoryFetch(estimate, `تقرير ${label || 'الفترة المختارة'}`)){
        reportHistoryIncomplete = true;
        toast('لم يُجلب باقي الفترة — أرقام التقرير جزئية');
        return false;
      }
      toast('جاري جلب باقي بيانات الفترة...');
      if(!salesComplete){
        const missing = await MatgarCollections.fetchSalesBetween(currentUser, fromMs, beforeMs);
        state.sales = mergeHistoryItems(state.sales, missing);
        salesLoadedFromMs = Math.min(salesLoadedFromMs || beforeMs, fromMs);
        salesHistoryCompleteFromMs = fromMs;
      }
      if(!expensesComplete && currentUser.role === 'admin'){
        const missingExpenses = await MatgarCollections.fetchExpensesBetween(fromMs, beforeMs);
        const known = new Set((state.expenses || []).map(item => String(item.id)));
        state.expenses = [...(state.expenses || []),
          ...missingExpenses.filter(item => !MatgarUtils.isDeletedFlag(item.deleted) && !known.has(String(item.id)))];
        expensesHistoryCompleteFromMs = fromMs;
      }
      if(!shiftsComplete){
        const missingShifts = await MatgarCollections.fetchShiftsBetween(currentUser, fromMs, shiftsBeforeMs);
        const knownShifts = new Set((state.shifts || []).map(item => String(item.id)));
        state.shifts = [...(state.shifts || []),
          ...missingShifts.filter(item => !knownShifts.has(String(item.id)))]
          .sort((a, b) => MatgarUtils.shiftOpenedMs(b) - MatgarUtils.shiftOpenedMs(a));
        shiftsLoadedFromMs = Math.min(shiftsLoadedFromMs || shiftsBeforeMs, fromMs);
        shiftsHistoryCompleteFromMs = fromMs;
        if(fromMs === 0) shiftsHistoryTruncated = false;
      }
      salesHistoryExpanded = true;
      reportHistoryIncomplete = !isHistoryCompleteFromMs(fromMs);
      return !reportHistoryIncomplete;
    }catch(e){
      console.warn('تعذر جلب باقي تاريخ المبيعات:', e);
      recordHealthError('جلب باقي تاريخ المبيعات', e);
      reportHistoryIncomplete = true;
      toast('تعذر جلب باقي بيانات الفترة — أرقام التقرير جزئية');
      return false;
    }
  });
}


/* آخر خطأ حفظ فعلي (من save) ليُعرض سببه الصريح عند فشل حذف صنف،
   بدل رسالة عامة بلا سبب — يُصفَّر مع كل محاولة حفظ جديدة. */
let lastSaveError = null;
// ح-12: سلسلة كتابة لكل مفتاح — حفظة ثانية لا تبدأ كتابتها قبل
// انتهاء الأولى، فلا تكتب لقطة أقدم فوق الأحدث عند بطء الشبكة.
const saveChains = new Map();
/* ================= الحفظ المتسلسل والمزامنة اللحظية ================= */
function save(which){
  if(!storageOK){
    recordHealthError(`حفظ البيانات (${which})`, 'التخزين غير متاح — لم يُحفظ التعديل');
    return Promise.resolve(false);
  }
  if(which === 'products') invalidateProductIndex();
  const existing = pendingSaves.get(which);
  if(existing) return existing.promise;
  let resolvePromise;
  const promise = new Promise(resolve => { resolvePromise = resolve; });
  const timer = setTimeout(async () => {
    pendingSaves.delete(which);
    lastSaveError = null;
    perfStart(`save.${which}`);
    try{
      const previous = saveChains.get(which);
      let releaseChain;
      let result;
      saveChains.set(which, new Promise(resolve => { releaseChain = resolve; }));
      try{
        if(previous) await previous;
        const value = JSON.stringify(state[which]);
        result = COLLECTIONS_BACKEND_ENABLED
          ? await MatgarCollections.writeState(which, state[which])
          : await storageSet(KEYS[which], value);
      }finally{ releaseChain(); }
      if(result === false){
        recordHealthError(`حفظ البيانات (${which})`, 'رفضت قاعدة البيانات الحفظ');
      }else{
        recordHealthSuccess(`حفظ البيانات (${which})`);
        if(navigator.onLine && COLLECTIONS_BACKEND_ENABLED) markCloudSyncSuccess();
      }
      resolvePromise(result !== false);
    }catch(e){
      console.error('تعذر حفظ البيانات:', which, e);
      lastSaveError = e;
      recordHealthError(`حفظ البيانات (${which})`, e);
      resolvePromise(false);
    }finally{ perfEnd(`save.${which}`); }
  }, 40);
  pendingSaves.set(which, { timer, promise });
  return promise;
}

/* ---------------- مزامنة لحظية (real-time sync) ----------------
   بعد تسجيل الدخول، كل مستند بيانات بيتراقب لحظيًا. لو جهاز تاني (كاشير
   تاني أو المدير من موبايل مختلف) غيّر أي حاجة، الشاشة عندك بتتحدث فورًا
   من غير ما تحتاج تعمل تسجيل خروج/دخول. لو فيه مودال مفتوح وقت وصول
   تحديث (زي إنك بتضيف منتج)، بنأجل إعادة الرسم لحد ما تقفله عشان
   مايضيعش اللي بتكتبه. */
function stopRealtimeSync(){
  realtimeUnsubs.forEach(u => { try{ u(); }catch(e){} });
  realtimeUnsubs = [];
  realtimeStartedFor = null;
}
// دمج لقطة اشتراك نافذة مع الحالة: العناصر الأقدم من النافذة (جُلبت عند
// الطلب أو طلبات مطبخ قديمة) تبقى، وداخل النافذة اللقطة هي الحقيقة.
function mergeWindowedItems(existing, incoming){
  const incomingIds = new Set((incoming || []).map(item => String(item.id)));
  const openShiftIds = new Set((state.shifts || [])
    .filter(shift => shift.status === 'open' && !MatgarUtils.isDeletedFlag(shift.deleted))
    .map(shift => String(shift.id)));
  const keptOlder = (existing || []).filter(item =>
    !incomingIds.has(String(item.id))
    && (salesHistoryExpanded
      // ح-8: تاريخ ISO عبر overviewTimestamp لا Number() (كان NaN
      // فيُحفظ الكل كأقدم)؛ بلا تاريخ يُحفظ كأقدم ولا يُسقط.
      || MatgarUtils.overviewTimestamp(item.date || item.createdAt) < historyWindowStartMs
      || openShiftIds.has(String(item.shiftId || ''))
      || ['new','preparing','ready'].includes(item.kitchenStatus)));
  return mergeHistoryItems(keptOlder, incoming);
}
function startRealtimeSync(){
  if(!db || !currentUser) return;
  // اشتراكات هذا المستخدم تعمل أصلًا: إعادة الاشتراك تعيد قراءة اللقطة
  // الأولى كاملة بلا أي فائدة.
  if(realtimeStartedFor === String(currentUser.id) && realtimeUnsubs.length) return;
  stopRealtimeSync();
  realtimeStartedFor = String(currentUser.id);
  if(COLLECTIONS_BACKEND_ENABLED){
    const rerender = () => {
      if(!currentUser) return;
      const modalOpen = document.getElementById('modalBack').classList.contains('open');
      if(!modalOpen) scheduleRender();
    };
    // اشتراكان فقط: المنتجات (محدودة، وكمية المخزون لحظية) والمبيعات داخل
    // نافذة 90 يومًا. حركات المخزون بلا اشتراك: لقطتها الأولى كانت تعيد
    // قراءة آلاف الحركات بعد loadAll مباشرة، وحركات البيع/الاسترجاع
    // المحلية تُضاف فورًا، وحركات الأجهزة الأخرى تصل عند فتح شاشة
    // المخزون (تحديث نافذ عند الطلب) أو إعادة الدخول.
    const onSubscriptionError = label => error => recordHealthError(`الاشتراك اللحظي (${label})`, error);
    // إيقاف/حذف الحساب يسري على الجلسة القائمة فورًا، لا عند الدخول التالي.
    realtimeUnsubs.push(MatgarCollections.subscribeUser(currentUser.id, record => {
      if(!currentUser) return;
      if(!record || !isActiveUser(record)){
        toast('تم إيقاف أو حذف هذا الحساب — سيتم تسجيل الخروج');
        logout();
        return;
      }
      // 12: التطبيع قبل الكتابة فوق currentUser — دور خام
      // (مدير/manager/ADMIN) كان يسلب المدير صلاحيته فور
      // وصول أول لقطة رغم دخوله مديرًا مطبّعًا.
      const normalized = withNormalizedRole(record);
      const roleChanged = normalized.role !== currentUser.role;
      Object.assign(currentUser, normalized);
      recordHealthSuccess('الاشتراك اللحظي (حسابي)');
      if(roleChanged){ applyRolePermissions(); scheduleRender(); }
    }, onSubscriptionError('حسابي')));
    realtimeUnsubs.push(MatgarCollections.subscribeProducts((items, deletedItems) => {
      state.products = items; state.deletedProducts = deletedItems || [];
      if(currentUser?.role !== 'admin') stripLegacyBuyPrice();
      markCloudSyncSuccess(); recordHealthSuccess('الاشتراك اللحظي (المنتجات)'); invalidateProductIndex(); rerender();
    }, onSubscriptionError('المنتجات')));
    if(currentUser.role === 'cashier'){
      realtimeUnsubs.push(MatgarCollections.subscribeOwnSales(currentUser.id, items => {
        state.sales = mergeWindowedItems(state.sales, items); markCloudSyncSuccess(); recordHealthSuccess('الاشتراك اللحظي (مبيعاتي)'); rerender();
      }, onSubscriptionError('مبيعاتي'), historyWindowStartMs));
      // مطبخ/توصيل الزملاء المفتوح لحظيًا في قائمة تشغيلية
      // منفصلة — لا تدخل مبيعات التقارير/الوردية أبدًا.
      if(MatgarCollections.subscribeOperationalSales){
        realtimeUnsubs.push(MatgarCollections.subscribeOperationalSales(items => {
          state.operationalSales = items; markCloudSyncSuccess(); recordHealthSuccess('الاشتراك اللحظي (طلبات التشغيل)'); rerender();
        }, onSubscriptionError('طلبات التشغيل')));
      }
    } else {
      realtimeUnsubs.push(MatgarCollections.subscribeWindowedCollection('sales', historyWindowStartMs, items => {
        state.sales = mergeWindowedItems(state.sales, items); markCloudSyncSuccess(); recordHealthSuccess('الاشتراك اللحظي (المبيعات)'); rerender();
      }, onSubscriptionError('المبيعات')));
    }
    return;
  }
  Object.entries(KEYS).forEach(([stateKey, docKey]) => {
    const unsub = firestoreRepository.subscribe(docKey, (raw, snapshot) => {
      if(!currentUser) return;
      if(raw == null) return;
      // ت-10: الحالة استُبدلت بنسخة الاشتراك، فشرط الكتابة التالية
      // هو نسختها هي لا نسخة قراءة أقدم.
      const snapVersion = snapshot && snapshot.exists ? Number(snapshot.data()?.updatedAt) : NaN;
      storeDataVersions.set(docKey, Number.isFinite(snapVersion) && snapVersion > 0 ? snapVersion : 0);
      let parsed;
      try{ parsed = JSON.parse(raw); }catch(e){ return; }
      state[stateKey] = stateKey === 'settings'
        ? Object.assign({}, DEFAULT_SETTINGS, stripLoyaltySettings(parsed))
        : parsed;
      if(stateKey === 'settings') renderStartupNotice();
      const modalOpen = document.getElementById('modalBack').classList.contains('open');
      if(!modalOpen){
        scheduleRender();
      }
    }, error => { if(currentUser) recordHealthError(`الاشتراك اللحظي (${docKey})`, error); });
    realtimeUnsubs.push(unsub);
  });
}

/* ---------------- سجل المراجعة (audit log) ----------------
   بيسجل مين عمل إيه وإمتى (إضافة/تعديل/حذف منتج، تعديل مستخدم أو إعدادات...)
   عشان لو حصل خطأ أو نزاع تقدر ترجع تشوف مين عمل التعديل ده. */
function sanitizeAuditValue(value, depth = 0){
  if(value === undefined || typeof value === 'function') return null;
  // سلاسل ضخمة (شعار base64 داخل إعدادات قبل/بعد) قد تتجاوز حد مستند
  // Firestore فتفشل كتابة القيد كله بصمت — تُختصر هنا.
  if(typeof value === 'string') return value.length > 500 ? `${value.slice(0, 500)}…` : value;
  if(Array.isArray(value)) return value.slice(0, 20).map(item => sanitizeAuditValue(item, depth + 1));
  if(value && typeof value === 'object'){
    if(depth >= 3) return String(value).slice(0, 500);
    return Object.fromEntries(Object.entries(value).slice(0, 30)
      .map(([key, item]) => [key, sanitizeAuditValue(item, depth + 1)]));
  }
  return value;
}
async function logAudit(action, targetType, details){
  // 4: يرجع نجاح الكتابة فعلًا — مسارات لا تتم بلا تدقيق
  // (إلغاء فاتورة أوفلاين فاشلة) تنتظره وتتوقف عند فشله،
  // وبقية المستدعين يتجاهلون القيمة كما قبل.
  if(!db) return false;
  try{
    // سجل التدقيق تحت stores/{storeId}/auditLog (القواعد تمنع المجموعة القديمة على مستوى الجذر).
    const coll = (typeof MatgarCollections !== 'undefined' && MatgarCollections.collection)
      ? MatgarCollections.collection('auditLog')
      : db.collection('auditLog');
    await coll.add({
      action, targetType,
      details: sanitizeAuditValue(details || {}),
      // القواعد تشترط byUserId == uid حساب Auth الحالي، لا معرّف سجل
      // المتجر إن اختلفا في حسابات قديمة.
      byUserId: (auth && auth.currentUser && auth.currentUser.uid) || (currentUser ? currentUser.id : null),
      byUserName: currentUser ? currentUser.name : 'غير معروف',
      // القواعد تشترط وقت الخادم، وليس وقت الجهاز المحلي.
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    });
    return true;
  }catch(e){ /* عيب 23: فشل تسجيل المراجعة ما يوقفش العملية الأساسية،
    لكنه لا يُبتلع بصمت بعد الآن — يظهر في الكونسول للتشخيص. */ console.warn('تعذر تسجيل قيد المراجعة:', action, e); return false; }
}
async function loadAuditLog(limit){
  if(!db) return null;
  try{
    // القراءة من نفس مسار الكتابة تحت المتجر — قراءة مجموعة الجذر كانت
    // مرفوضة بالقواعد فظهر السجل فارغًا دائمًا.
    const coll = (typeof MatgarCollections !== 'undefined' && MatgarCollections.collection)
      ? MatgarCollections.collection('auditLog')
      : db.collection('auditLog');
    const snap = await coll.orderBy('createdAt','desc').limit(limit||50).get();
    return snap.docs.map(d => ({ id:d.id, ...d.data() }));
  }catch(e){ return null; }
}
// عند دخول المدير: مسح هاشات كلمات المرور القديمة ممن لديهم حساب Auth.
// فشل التنظيف لا يمنع الدخول؛ يُعاد في الدخول التالي.
async function cleanupLegacyPasswordHashes(){
  if(!db || !currentUser || currentUser.role !== 'admin') return;
  if(typeof MatgarCollections === 'undefined' || !MatgarCollections.cleanupLegacyPasswordHashes) return;
  try{
    const result = await MatgarCollections.cleanupLegacyPasswordHashes(state.users);
    const cleaned = new Set(result.cleanedIds || []);
    const removed = new Set(result.removedDuplicateIds || []);
    if(cleaned.size || removed.size){
      state.users = state.users
        .filter(user => !removed.has(String(user.id)))
        .map(user => {
          if(!cleaned.has(String(user.id))) return user;
          const copy = { ...user };
          delete copy.password;
          delete copy.passwordHash;
          return copy;
        });
      currentUser = withNormalizedRole(MatgarUtils.findById(state.users, currentUser.id)) || currentUser;
    }
  }catch(e){ console.warn('تعذر تنظيف هاشات كلمات المرور القديمة:', e); }
}

/* ===== التكلفة السرية والوصفات (واجهة المدير) =====
   buyPrice وتكلفة الوصفة في state.productCosts للمدير فقط؛ منتجات
   الحالة بلا buyPrice أبدًا بعد الترحيل، والكاشير لا يستلم القائمة
   أصلًا. تكلفة الوصفة تُحسب حيًا من تكاليف مكوناتها. */
function unitCostOf(product){ return MatgarUtils.productUnitCost(product, state.productCosts); }
function availableServingsFor(product){
  if(offlineReservedCache === null) refreshOfflineReservations();
  const all = [...state.products, ...(state.deletedProducts || [])];
  if(!offlineReservedCache || !offlineReservedCache.size){
    return MatgarUtils.availableServings(product, all);
  }
  const adjusted = all.map(item => {
    // دفعة 3 (9): كمية نصية عربية تُقرأ لا تُتخطى — تخطيها كان
    // يبقي المتاح كاملًا فتُباع آخر قطعة مرتين أوفلاين.
    if(!item) return item;
    const qty = MatgarUtils.parseArabicNumber(item.qty);
    if(qty === null || !Number.isFinite(qty)) return item;
    const held = offlineReservedCache.get(String(item.id)) || 0;
    return held > 0 ? { ...item, qty: qty - held } : { ...item, qty };
  });
  const self = product && adjusted.find(item => item && String(item.id) === String(product.id));
  return MatgarUtils.availableServings(self || product, adjusted);
}
// مجموعات إرجاع فاتورة: مكونات الوصفة المجمدة في السطر، أو كمية
// الصنف نفسه لسطر بلا وصفة أو فاتورة قديمة.
function returnGroupsOf(items){
  const groups = new Map();
  const add = (productId, qty, name) => {
    if(!productId || !(qty > 0)) return;
    const group = groups.get(String(productId)) || { qty: 0, name: name || '' };
    group.qty = Math.round((group.qty + qty) * 1000000) / 1000000;
    groups.set(String(productId), group);
  };
  (items || []).forEach(item => {
    const recipe = MatgarUtils.normalizeRecipe(item.recipe);
    if(recipe.length){
      // دفعة 5 (B5): معامل حجم السطر يمرّر للوصفة — بدونه كان
      // الاسترجاع المحلي يرجع كمية ناقصة لصنف بحجم (المعاملة
      // السحابية تضربه أصلًا، فالمحلي كان يخالفها).
      MatgarUtils.recipeDeductions([{ qty: item.qty, recipe, factor: item.factor }]).forEach(deduction =>
        add(deduction.productId, deduction.qty, findProduct(deduction.productId)?.name || deduction.productId));
    } else {
      // دفعة 3 (19): كمية عربية «١.٥» تُقرأ لا تُصفَّر بـ Number().
      // دفعة 5 (B5): معامل الحجم يُضرب كما في خصم البيع (بلا وصفة
      // أيضًا) — بدونه كان الاسترجاع المحلي يرجع كمية ناقصة لصنف
      // بحجم. المعاملة السحابية تضربه أصلًا، فالمحلي كان يخالفها.
      const factor = MatgarUtils.parseArabicNumber(item.factor);
      add(item.productId, (MatgarUtils.parseArabicNumber(item.qty) ?? 0) * (factor !== null && factor > 0 ? factor : 1), saleItemName(item));
    }
  });
  return groups;
}
function stripLegacyBuyPrice(){
  [...state.products, ...(state.deletedProducts || [])]
    .forEach(product => { if(product) delete product.buyPrice; });
}
// عند دخول المدير: أي buyPrice قديمة على مستند منتج تُنسخ للمجموعة
// السرية وتُحذف فعليًا من المستند (في المستودع)، ثم تُحذف من الحالة
// المحلية. فشل الترحيل لا يمنع الدخول ويُعاد في الدخول التالي،
// وبيع الكاشير لا يتأثر أثناءه لأنه لا يقرأ التكلفة أصلًا.
async function migrateLegacyProductCosts(){
  const legacy = [...state.products, ...(state.deletedProducts || [])]
    .filter(product => product && Object.prototype.hasOwnProperty.call(product, 'buyPrice'));
  if(!legacy.length){ stripLegacyBuyPrice(); return; }
  if(!currentUser || currentUser.role !== 'admin'){ stripLegacyBuyPrice(); return; }
  if(!COLLECTIONS_BACKEND_ENABLED || !db){
    // وضع محلي: انقلها لقائمة التكاليف المحلية واحفظ الطرفين.
    legacy.forEach(product => {
      if(!state.productCosts.some(cost => String(cost.id) === String(product.id))){
        state.productCosts.push({ id: product.id, buyPrice: Math.max(0, Number(product.buyPrice) || 0) });
      }
    });
    stripLegacyBuyPrice();
    await save('productCosts'); await save('products');
    return;
  }
  try{
    const result = await MatgarCollections.migrateProductCosts();
    const known = new Set(state.productCosts.map(cost => String(cost.id)));
    legacy.forEach(product => {
      if(!known.has(String(product.id))){
        state.productCosts.push({ id: product.id, buyPrice: Math.max(0, Number(product.buyPrice) || 0) });
      }
    });
    stripLegacyBuyPrice();
    if(result.conflicts?.length){
      toast(`نُقلت التكلفة للمجموعة السرية؛ ${result.conflicts.length} صنف كانت تكلفته السرية مختلفة فبقيت السرية كما هي`);
    }
  }catch(e){
    console.warn('تعذر ترحيل التكلفة القديمة:', e);
    recordHealthError('ترحيل التكلفة السرية', e);
    // لا نحذفها محليًا قبل نجاح النسخ، حتى لا تضيع من العرض والتقرير.
  }
}

/* ---------------- نسخة احتياطية سحابية عند الطلب ----------------
   لم تعد تلقائية يومية: النسخة الكاملة في مستند واحد كانت تقترب من حد
   1MB وتفشل بصمت، وتقليمها يقرأ كل النسخ. الآن ينشئها المدير بزر صريح:
   يُجلب التاريخ الكامل وقتها فقط، ويُفحص الحجم قبل الكتابة، والفشل
   مُعلن برسالة واضحة لا صامت. */
/* ================= النسخة السحابية ================= */
function backupsCollection(){
  return (typeof MatgarCollections !== 'undefined' && MatgarCollections.collection)
    ? MatgarCollections.collection('backups')
    : db.collection('backups');
}
async function createCloudBackup(){
  if(!db || !currentUser || currentUser.role !== 'admin'){
    toast('النسخة السحابية للمدير فقط');
    return;
  }
  try{
    toast('جاري تجهيز النسخة الاحتياطية الكاملة...');
    const backup = await buildFullBackupPayload();
    if(!backup){ toast('أُلغي إنشاء النسخة الاحتياطية'); return; }
    const bytes = MatgarUtils.estimateJsonBytes(backup);
    const decision = MatgarUtils.cloudBackupDecision(bytes);
    const sizeMb = (bytes / 1024 / 1024).toFixed(2);
    if(decision === 'too-large'){
      // المرحلة 3-6: تجزئة بدل الرفض — النسخة الكاملة أكبر من حد
      // المستند الواحد (1MB) فتُحفظ مُجزأة: بيان في المستند نفسه
      // بلا محتوى، وأجزاء 600KB في مجموعة parts الفرعية. التنزيل
      // يعيد تجميعها ملفًا واحدًا كما كانت.
      const chunks = MatgarUtils.splitBackupText(JSON.stringify(backup), MatgarUtils.BACKUP_CHUNK_MAX_BYTES);
      if(!await confirmInApp('حجم النسخة السحابية', `حجم النسخة ${sizeMb} ميجابايت ويتجاوز حد المستند الواحد (1 ميجابايت). تُحفظ مُجزأة في ${chunks.length} أجزاء وتُنزَّل كملف واحد عند الحاجة. المتابعة؟`, 'حفظ مُجزأة')) return;
      const manifest = {
        schemaVersion: backup.schemaVersion, exportedAt: backup.exportedAt,
        exportedBy: backup.exportedBy, complete: backup.complete, partial: backup.partial,
        windowStartMs: backup.windowStartMs || 0,
        chunked: true, chunkCount: chunks.length, totalBytes: bytes, sizeBytes: bytes,
        productsCount: (backup.products || []).length, salesCount: (backup.sales || []).length
      };
      const docRef = await MatgarUtils.withTimeout(backupsCollection().add(manifest), 30000,
        'انتهت مهلة رفع النسخة السحابية — تحقق من الاتصال وحاول مرة أخرى');
      try{
        for(let i = 0; i < chunks.length; i++){
          await MatgarUtils.withTimeout(docRef.collection('parts').doc(String(i)).set({ index: i, data: chunks[i] }), 30000,
            'انتهت مهلة رفع جزء من النسخة السحابية — تحقق من الاتصال وحاول مرة أخرى');
        }
      }catch(chunkError){
        // L2: حذف البيان وحده كان يُبقي أجزاءه يتيمة تستهلك الحصة
        // بلا وصول (Firestore لا يحذف المجموعة الفرعية تبعيًا) —
        // تُحذف الأجزاء المكتوبة أولًا ثم البيان.
        try{
          const partsSnap = await docRef.collection('parts').get();
          await Promise.all(partsSnap.docs.map(d => d.ref.delete()));
        }catch(_e){ /* بلا أجزاء مقروءة: يُحذف البيان نفسه أدناه */ }
        try{ await docRef.delete(); }catch(_e){}
        throw chunkError;
      }
      const settingsRef = (typeof MatgarCollections !== 'undefined' && MatgarCollections.collection)
        ? MatgarCollections.collection('settings').doc('main')
        : null;
      if(settingsRef) await MatgarUtils.withTimeout(
        settingsRef.set({ lastCloudBackupAt: Date.now(), lastAutoBackupAt: Date.now() }, { merge: true }),
        30000, 'انتهت مهلة تحديث وقت النسخة السحابية — تحقق من الاتصال وحاول مرة أخرى');
      await MatgarUtils.withTimeout(pruneOldBackups(30), 30000,
        'انتهت مهلة تقليم النسخ القديمة').catch(() => {});
      saveWeeklyBackupState({ lastSuccessAt: Date.now(), lastSizeBytes: bytes, lastSalesCount: backup.sales.length });
      saveCloudBackupState({ lastSuccessAt: Date.now(), lastSizeBytes: bytes, lastFailureAt: 0 });
      recordHealthSuccess('النسخة الاحتياطية السحابية');
      logAudit('إنشاء نسخة احتياطية سحابية', 'backups', { sizeBytes: bytes, sales: backup.sales.length, chunked: true, chunkCount: chunks.length });
      toast(`تم إنشاء النسخة السحابية بنجاح ✅ (${sizeMb} ميجابايت، مُجزأة في ${chunks.length} أجزاء)`);
      return;
    }
    if(decision === 'warn' && !await confirmInApp('حجم النسخة السحابية', `حجم النسخة ${sizeMb} ميجابايت ويقترب من حد المستند السحابي (1 ميجابايت). المتابعة؟`, 'متابعة')) return;
    backup.sizeBytes = bytes;
    // مهلة صريحة: كتابة عالقة كانت تترك «جاري تجهيز النسخة» بلا
    // نهاية ولا رسالة فشل. 30 ثانية كمهلة دفعات الحفظ.
    await MatgarUtils.withTimeout(backupsCollection().add(backup), 30000,
      'انتهت مهلة رفع النسخة السحابية — تحقق من الاتصال وحاول مرة أخرى');
    const settingsRef = (typeof MatgarCollections !== 'undefined' && MatgarCollections.collection)
      ? MatgarCollections.collection('settings').doc('main')
      : null;
    if(settingsRef) await MatgarUtils.withTimeout(
      settingsRef.set({ lastCloudBackupAt: Date.now(), lastAutoBackupAt: Date.now() }, { merge: true }),
      30000, 'انتهت مهلة تحديث وقت النسخة السحابية — تحقق من الاتصال وحاول مرة أخرى');
    // التقليم غير حرج: مهلته لا تُفشل نسخة نجحت فعلًا.
    await MatgarUtils.withTimeout(pruneOldBackups(30), 30000,
      'انتهت مهلة تقليم النسخ القديمة').catch(() => {});
    // النسخة السحابية نسخة ناجحة أيضًا — تُصفّر عدّاد الأسبوعية.
    saveWeeklyBackupState({ lastSuccessAt: Date.now(), lastSizeBytes: bytes, lastSalesCount: backup.sales.length });
    saveCloudBackupState({ lastSuccessAt: Date.now(), lastSizeBytes: bytes, lastFailureAt: 0 });
    recordHealthSuccess('النسخة الاحتياطية السحابية');
    logAudit('إنشاء نسخة احتياطية سحابية', 'backups', { sizeBytes: bytes, sales: backup.sales.length });
    toast(`تم إنشاء النسخة السحابية بنجاح ✅ (${sizeMb} ميجابايت)`);
  }catch(e){
    console.error('cloud backup failed', e);
    recordHealthError('النسخة الاحتياطية السحابية', e);
    saveCloudBackupState({ lastFailureAt: Date.now() });
    toast('فشل إنشاء النسخة السحابية — تحقق من الاتصال وحاول مرة أخرى');
  }
}
async function pruneOldBackups(keep){
  // حذف نسخة سحابية مع أجزائها (المُجزأة، المرحلة 3-6): حذف
  // المستند وحده لا يحذف مجموعته الفرعية في Firestore، فتبقى
  // أجزاء يتيمة تستهلك الحصة.
  const deleteBackupDocWithParts = async docRef => {
    try{
      const partsSnap = await docRef.collection('parts').get();
      await Promise.all(partsSnap.docs.map(d => d.ref.delete()));
    }catch(_e){ /* بلا أجزاء أو فشل قراءتها: يُحذف البيان نفسه أدناه */ }
    await docRef.delete();
  };
  try{
    // التقليم القديم كان يقرأ أحدث 100 نسخة فقط ويحذف ما بعد الـkeep
    // منها: مستند بلا exportedAt يستبعده orderBy أصلًا فلا يُطال
    // أبدًا، وما فوق الـ100 يبقى للأبد. الآن: صفحات متتالية
    // (startAfter) حتى لا يبقى زائد مؤرخ، ثم مستندات بلا تاريخ
    // (where == null تطابق الغائب أيضًا) تُعامل كالأقدم فتُحذف بعد
    // استيفاء الـkeep من المؤرخة. حد أمان 500 حذف لكل تشغيل حتى
    // لا تتحول دورة تقليم واحدة لعملية طويلة؛ الباقي يُستكمل في
    // الإنشاء التالي. أي خطأ هنا يُتجاهل — ليست عملية حرجة.
    const MAX_DELETE_PER_RUN = 500;
    let deleted = 0;
    let keptDated = 0;
    let lastDoc = null;
    for(let page = 0; page < 10 && deleted < MAX_DELETE_PER_RUN; page += 1){
      let query = backupsCollection().orderBy('exportedAt','desc').limit(100);
      if(lastDoc && typeof query.startAfter === 'function') query = query.startAfter(lastDoc);
      else if(lastDoc) break; // بلا startAfter لا ترقيم آمن — صفحة واحدة فقط
      const snap = await query.get();
      if(!snap.docs.length) break;
      lastDoc = snap.docs[snap.docs.length - 1];
      const extra = snap.docs.filter((doc, index) => {
        const globalIndex = page * 100 + index;
        if(globalIndex < keep){ keptDated += 1; return false; }
        return true;
      });
      const batch = extra.slice(0, MAX_DELETE_PER_RUN - deleted);
      await Promise.all(batch.map(d => deleteBackupDocWithParts(d.ref)));
      deleted += batch.length;
      if(snap.docs.length < 100) break;
    }
    // بلا تاريخ = الأقدم: يُحفظ منها فقط ما يكمل الـkeep بعد
    // المؤرخة المحفوظة، ويُحذف الباقي (ضمن حد الأمان). صفحات
    // متتالية لا صفحة واحدة — نسخة قديمة بلا تاريخ رقم 101 كانت
    // تبقى للأبد لأن حد الـ100 يوقف التقليم عند أول صفحة.
    const undatedAllowance = Math.max(0, keep - keptDated);
    try{
      let undatedLast = null;
      let undatedSeen = 0;
      for(let page = 0; page < 10 && deleted < MAX_DELETE_PER_RUN; page += 1){
        let undatedQuery = backupsCollection()
          .where('exportedAt', '==', null).limit(100);
        if(undatedLast && typeof undatedQuery.startAfter === 'function') undatedQuery = undatedQuery.startAfter(undatedLast);
        else if(undatedLast) break;
        const undatedSnap = await undatedQuery.get();
        if(!undatedSnap.docs.length) break;
        undatedLast = undatedSnap.docs[undatedSnap.docs.length - 1];
        const undatedExtra = undatedSnap.docs.filter((doc, index) => (undatedSeen + index) >= undatedAllowance);
        undatedSeen += undatedSnap.docs.length;
        const batch = undatedExtra.slice(0, Math.max(0, MAX_DELETE_PER_RUN - deleted));
        await Promise.all(batch.map(d => deleteBackupDocWithParts(d.ref)));
        deleted += batch.length;
        if(undatedSnap.docs.length < 100) break;
      }
    }catch(_e){ /* نسخة قديمة بلا دعم where-null: المؤرخة قُلّمت أعلاه */ }
  }catch(e){ /* تجاهل أي خطأ هنا، مش عملية حرجة */ }
}
async function loadAutoBackups(limit){
  if(!db) return null; // ت-17: لا اتصال ≠ لا نسخ
  try{
    // قائمة النسخ بحقول خفيفة فقط — لا قراءة محتوى كل نسخة (حتى 1MB
    // للواحدة) لمجرد عرض تاريخها؛ المحتوى يُجلب عند التنزيل فقط.
    let query = backupsCollection().orderBy('exportedAt','desc').limit(limit||10);
    if(typeof query.select === 'function') query = query.select('exportedAt','schemaVersion','sizeBytes','chunked','chunkCount');
    // مهلة صريحة: get بلا مهلة قد يعلّق للأبد (شبكة/كاش) فيبقى
    // «جاري التحميل» بلا نهاية — الفشل المعلن خير من تعليق صامت.
    const snap = await MatgarUtils.withTimeout(query.get(), 10000, 'انتهت مهلة تحميل النسخ السحابية');
    const dated = snap.docs.map(d => ({ id:d.id, ...d.data() }));
    // بلا تاريخ: orderBy يستبعدها فلا تظهر في القائمة أبدًا ولا
    // تُقلم — تُقرأ باستعلام منفصل وتُلحق آخر القائمة بعلامة.
    let undated = [];
    try{
      let undatedQuery = backupsCollection().where('exportedAt','==',null).limit(limit||10);
      if(typeof undatedQuery.select === 'function') undatedQuery = undatedQuery.select('exportedAt','schemaVersion','sizeBytes','chunked','chunkCount');
      const undatedSnap = await MatgarUtils.withTimeout(undatedQuery.get(), 10000, 'انتهت مهلة تحميل النسخ السحابية');
      undated = undatedSnap.docs.map(d => ({ id:d.id, ...d.data(), undated: true }));
    }catch(_e){ /* نسخة قديمة بلا دعم where-null */ }
    const seen = new Set(dated.map(b => b.id));
    return [...dated, ...undated.filter(b => !seen.has(b.id))];
  }catch(e){ recordHealthError('auto-backups-load', e); return null; }
}

/* ---------------- نسخة احتياطية يدوية على جهاز المدير ----------------
   بأمر صاحب المنصة: لا تنزيل تلقائي أبدًا — المدير ينزّل النسخة
   يدويًا من الإعدادات حسب حاجته فقط. */
const WEEKLY_BACKUP_KEY = 'matgar-weekly-backup-v1';
let weeklyBackupInProgress = false;
function weeklyBackupState(){
  try{ return JSON.parse(localStorage.getItem(WEEKLY_BACKUP_KEY) || '{}') || {}; }catch(_e){ return {}; }
}
function saveWeeklyBackupState(patch){
  try{
    localStorage.setItem(WEEKLY_BACKUP_KEY, JSON.stringify({ ...weeklyBackupState(), ...patch }));
    return true;
  }catch(_e){ return false; }
}
/* حالة النسخة السحابية على هذا الجهاز (ب): نجاحها يُسجَّل هنا
   وفي settings.lastCloudBackupAt السحابية (عبر الأجهزة)، وفشلها
   هنا فقط — فتفحصها اللوحة ولا تبقى غير مرئية. */
const CLOUD_BACKUP_KEY = 'matgar-cloud-backup-v1';
function readCloudBackupState(){
  try{ return JSON.parse(localStorage.getItem(CLOUD_BACKUP_KEY) || '{}') || {}; }catch(_e){ return {}; }
}
function saveCloudBackupState(patch){
  try{
    localStorage.setItem(CLOUD_BACKUP_KEY, JSON.stringify({ ...readCloudBackupState(), ...patch }));
    return true;
  }catch(_e){ return false; }
}
function weeklyBackupStatusText(){
  const st = weeklyBackupState();
  const last = Number(st.lastSuccessAt) || 0;
  const mode = 'التنزيل يدوي فقط من الإعدادات';
  if(!last) return `${mode} · لم تُنزَّل أي نسخة احتياطية بعد على هذا الجهاز`;
  const size = st.lastSizeBytes ? ` · ${(Number(st.lastSizeBytes)/1024).toFixed(0)} كيلوبايت` : '';
  return `${mode} · آخر نسخة احتياطية ناجحة: ${new Date(last).toLocaleDateString('ar-EG')}${size}`;
}
function downloadBackupFile(backup){
  // النسخة المقروءة: ملف Excel منسق يفتح بضغطة على ويندوز — ملف JSON
  // الخام كان يفتح في Notepad كنص مشوّه (أو لا يفتح أصلًا) على لابتوب
  // بلا تطبيق مرتبط بـ .json، فبدا «صيغة مش بتفتح». هذا الملف للقراءة
  // والمراجعة فقط؛ الاستعادة تبقى من downloadBackupJsonFile.
  // التنزيل من سياق تفاعل (دخول أو ضغطة زر) حتى لا يحجبه المتصفح.
  const bytes = MatgarUtils.buildStyledXlsx(MatgarUtils.backupXlsxSheets(backup, {
    storeName: state.settings.storeName,
    generatedLabel: new Date().toLocaleString('ar-EG')
  }));
  // ح-7: اسم الملف يصرّح بالجزئية كما تفعل حمولته وورقة ملخصه.
  downloadXlsxFile(bytes, 'نسخة-احتياطية-' + (backup.partial ? 'جزئية-' : '') + new Date().toISOString().slice(0,10) + '.xlsx');
  return bytes.length; // الحجم الفعلي للملف المنزَّل، لا تقدير JSON
}
function downloadBackupJsonFile(backup, fileName){
  // نسخة الاستعادة (JSON): نفس حمولة النسخة الكاملة، للاستعادة فقط —
  // الاستيراد لا يقبل ملف Excel. تُنزَّل صراحة من زر «تنزيل نسخة
  // الاستعادة (JSON)» في الإعدادات حتى لا تختلط بالملف المقروء، أو
  // كنسخة أمان قبل استعادة (fileName صريح حينها).
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type:'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName || ('نسخة-استعادة-' + (backup.partial ? 'جزئية-' : '') + new Date().toISOString().slice(0,10) + '.json');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function recordWeeklyBackupSuccess(backup, sizeBytes){
  const bytes = Number(sizeBytes) > 0 ? Number(sizeBytes) : MatgarUtils.estimateJsonBytes(backup);
  saveWeeklyBackupState({ lastSuccessAt: Date.now(), lastSizeBytes: bytes, lastSalesCount: (backup.sales || []).length, lastFailureAt: 0 });
  return bytes;
}
async function runWeeklyBackupDownload(){
  // 'ok' | 'cancelled' | 'failed' | 'partial' — الإلغاء والفشل لا
  // يُسجَّلان نجاحًا، والجزئية أيضًا (ح-7): نسخة نافذة لا تُصفّر
  // عدّاد الأسبوعية.
  let backup;
  try{
    // يقدّر الحجم ويحذّر من استهلاك الحصة قبل جلب التاريخ الكامل.
    backup = await buildFullBackupPayload();
    if(!backup) return 'cancelled';
    if(backup.partial) return 'partial';
  }catch(e){
    console.error('weekly backup prepare failed', e);
    recordHealthError('تجهيز النسخة الاحتياطية الأسبوعية', e);
    saveWeeklyBackupState({ lastFailureAt: Date.now() });
    return 'failed';
  }
  let downloadedBytes = 0;
  // دفعة 3 (25): الأسبوعية JSON قابل للاستعادة (Excel للعرض فقط
  // لا يُستعاد ولا يحمل الدفتر) — تنزيل JSON لا Excel.
  try{ downloadedBytes = downloadBackupJsonFile(backup); }catch(e){
    console.error('weekly backup download failed', e);
    recordHealthError('تنزيل النسخة الاحتياطية الأسبوعية', e);
    saveWeeklyBackupState({ lastFailureAt: Date.now() });
    return 'failed';
  }
  recordWeeklyBackupSuccess(backup, downloadedBytes);
  recordHealthSuccess('تجهيز النسخة الاحتياطية الأسبوعية');
  recordHealthSuccess('تنزيل النسخة الاحتياطية الأسبوعية');
  return 'ok';
}
async function downloadWeeklyBackupNow(){
  if(!currentUser || currentUser.role !== 'admin') return;
  if(weeklyBackupInProgress){ toast('جاري تجهيز النسخة الاحتياطية...'); return; }
  weeklyBackupInProgress = true;
  try{
    toast('جاري تجهيز النسخة الاحتياطية الكاملة...');
    const result = await runWeeklyBackupDownload();
    if(result === 'ok') toast(`تم تنزيل النسخة الاحتياطية JSON بتاريخ ${new Date().toLocaleDateString('ar-EG')} — ملف يُستعاد من الإعدادات، تحقق من مجلد التنزيلات`);
    else if(result === 'partial') toast('النسخة الاحتياطية جزئية (بلا اتصال كامل) — لم تُسجَّل كنسخة أسبوعية؛ نزّلها كاملة عند عودة الاتصال');
    else if(result === 'cancelled') toast('أُلغي تنزيل النسخة الاحتياطية');
    else toast('تعذّر تنزيل النسخة الاحتياطية — تحقق من الاتصال وحاول مرة أخرى');
    renderAll();
  }finally{ weeklyBackupInProgress = false; }
}
/* ---------------- helpers ---------------- */
function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
    // واجهات توافق: المنطق المشترك موجود الآن في src/shared-utils.js.
    function money(n){ return MatgarUtils.formatMoney(n, state.settings.currency || 'ج.م'); }
    function daysToExpiry(dateStr){ return MatgarUtils.daysToExpiry(dateStr); }
    function todayStr(){ return MatgarUtils.todayArabic(); }
    function fmtDateShort(ts){ return MatgarUtils.formatDateShort(ts); }
    function esc(str){ return MatgarUtils.escapeHtml(str); }
    // بنود الفواتير لها صيغتان: القديمة {name, price} (كائن محلي لحظة البيع)
    // والجديدة {nameSnapshot, unitPrice} (مخزنة في Firestore) — وكل عرض
    // يقبل الصيغتين، مع تفصيل الحجم/الإضافات إن وجد.
    function saleItemName(i){ return (i && (i.name || i.nameSnapshot)) || ''; }
    // دفعة 5 (C4): سعر سطر عربي '٥٠' يُقرأ 50 لا NaN→0 في نافذة
    // تفاصيل الفاتورة (كما في التقارير بـ legacyNum).
    function saleItemPrice(i){ return MatgarUtils.parseArabicNumber(i && (i.price ?? i.unitPrice)) ?? 0; }
    function saleItemLabel(i){
      // مصدر واحد في MatgarUtils.saleItemLabel (اسم + حجم/إضافات،
      // بصيغتي السطر القديمة والجديدة) حتى لا ينحرف أي عرض عنه.
      return MatgarUtils.saleItemLabel(i);
    }
    function safeLogoSrc(){ return MatgarUtils.safeImageDataUrl(state.settings.logoDataUrl); }
function findProduct(id){ rebuildProductIndex(); return productIndex.byId.get(String(id)); }
// المنيو الفعّالة فقط (مش المحذوفة) — دي اللي المفروض تظهر في البيع والتقارير والبحث اليومي
function activeProducts(){ rebuildProductIndex(); return productIndex.active; }
function stockPill(p){
  // صنف بوصفة: المتاح حصص من مكوناته لا كميته هو.
  const available = availableServingsFor(p);
  if(available <= 0) return '<span class="pill pill-bad">نفذ من المخزون</span>';
  if(available <= p.minQty) return '<span class="pill pill-warn">كمية منخفضة</span>';
  return '<span class="pill pill-ok">متوفر</span>';
}
function debounce(fn, ms){
  let t;
  return function(...args){ clearTimeout(t); t = setTimeout(() => fn.apply(this, args), ms); };
}

/* ---------------- bulk CSV import ---------------- */
    // واجهات توافق: منطق CSV والأرقام معزول في src/shared-utils.js.
    function parseCSV(text){ return MatgarUtils.parseCSV(text); }
    function importNumber(value, fallback=0){ return MatgarUtils.importNumber(value, fallback); }
function downloadCsvTemplate(){
  const headers = ['اسم الصنف','الباركود','الفئة','تكلفة الصنف','سعر البيع','الكمية','حد التنبيه','الوحدة','نوع الصنف في المنيو','الوصف','الأحجام','الإضافات','مدة التحضير','محطة التحضير','ظاهر للبيع'];
  const sampleProduct = ['كابتشينو','01001','مشروبات ساخنة',20,45,40,10,'كوب','drink','قهوة بالحليب','[{"name":"وسط","price":45},{"name":"كبير","price":60}]','[{"name":"نكهة فانيليا","price":10}]',5,'bar','نعم'];
  // النموذج يحمل أصناف المنيو الحالية كلها لتعديلها وإعادة استيرادها؛
  // المثال وحده فقط عند فراغ المنيو.
  const currentProducts = (state.products || []).filter(p => !MatgarUtils.isDeletedFlag(p.deleted));
  const dataRows = currentProducts.length
    ? MatgarUtils.sortProductsByMenuCategory(currentProducts).map(p => [p.name,MatgarUtils.normalizeBarcode(p.barcode),MatgarUtils.normalizeMenuCategory(p.category),MatgarUtils.costValueOf(state.productCosts, p.id),p.sellPrice??0,p.qty??0,p.minQty??0,p.unit||'قطعة',MatgarUtils.menuTypeOf(p),p.description||'',JSON.stringify(p.sizes||[]),JSON.stringify(p.modifiers||[]),p.preparationTime||0,p.kitchenStation||'main',!MatgarUtils.isActiveFlag(p.active) ? 'لا' : 'نعم'])
    : [sampleProduct];
  const note = 'الباركود هو هوية الصنف الثابتة: املأه لكل صنف ولا تغيّره، وعندها يحدّث الاستيراد الصنف نفسه حتى لو عدّلت اسمه.';
  const bytes = MatgarUtils.buildStyledXlsx([{
    name: 'المنيو', landscape: true, freezeRows: 3, printTitleRows: 3,
    table: { headerRow: 3, name: 'MenuTable' },
    colWidths: [28,16,18,14,14,12,12,12,16,30,34,34,14,16,14],
    rows: [
      [{ v: 'نموذج استيراد المنيو — مطعم وكافيه العشري', style: 'title', span: headers.length }],
      [{ v: note, style: 'warn', span: headers.length }],
      headers.map(v => ({ v, style: 'header' })),
      ...dataRows.map(row => row.map((v, i) => ({ v, style: i === 1 ? 'center' : (typeof v === 'number' ? 'money' : 'text') })))
    ]
  }]);
  downloadXlsxFile(bytes, 'نموذج-استيراد-منتجات.xlsx');
}
function downloadXlsxFile(bytes, filename){
  const blob = new Blob([bytes], { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
async function ensureAiAssistant(){
  if(window.MatgarAI) return true;
  try{ await MatgarUtils.loadScriptOnce('src/ai-assistant.js'); }
  catch(_e){ toast('المساعد غير متاح الآن — تحقق من الاتصال وأعد فتح الصفحة'); return false; }
  if(!window.MatgarAI){ toast('المساعد غير متاح الآن — أعد فتح الصفحة'); return false; }
  return true;
}
// تطبيع إعدادات الطباعة: مكوّن الطباعة يُحمّل عند الطلب، وقبل
// اكتماله يُطبَّق نفس التطبيع محليًا حتى لا تُحجب الإعدادات أو
// يفشل حفظها بلا إنترنت.
function normalizePrintSettings(input){
  if(window.MatgarPrint) return MatgarPrint.normalizeSettings(input);
  const s = input || {};
  return {
    printPaperWidth: Number(s.printPaperWidth) === 58 ? 58 : 80,
    printAutoReceipt: s.printAutoReceipt === true,
    printAutoKitchen: s.printAutoKitchen === true
  };
}
let xlsxLoadPromise = null;
// مهلة تحميل مكوّن Excel: شبكة معلّقة لا تعلّق الاستيراد بلا نهاية.
const XLSX_LOAD_TIMEOUT_MS = 20000;
/* ---------------- مكتبة Excel الكسولة ---------------- */
function ensureXlsx(){
  if(typeof XLSX !== 'undefined') return Promise.resolve(XLSX);
  if(xlsxLoadPromise) return xlsxLoadPromise;
  xlsxLoadPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'src/xlsx.full.min.js';
    let timer = setTimeout(() => {
      script.remove();
      reject(new Error('xlsx-load-timeout'));
    }, XLSX_LOAD_TIMEOUT_MS);
    script.onload = () => { clearTimeout(timer); typeof XLSX !== 'undefined' ? resolve(XLSX) : reject(new Error('xlsx-global-missing')); };
    script.onerror = () => { clearTimeout(timer); reject(new Error('xlsx-load-failed')); };
    document.head.appendChild(script);
  }).catch(error => { xlsxLoadPromise = null; throw error; });
  return xlsxLoadPromise;
}
async function exportProductsCsv(){
  if(!MatgarUtils.isAdminUser(currentUser)){ toast('تصدير المنيو بالتكلفة للمدير فقط'); return; }
  // التصدير يشمل الأصناف المخفية (active:false) مع عمود «ظاهر للبيع»،
  // وإلا اختفت من الملف ولم تعد عند الاستيراد. سلة المحذوفات وحدها لا
  // تُصدَّر حتى لا يستعيدها الاستيراد دون قصد.
  const products = state.products.filter(product => !MatgarUtils.isDeletedFlag(product.deleted));
  if(!products.length){ toast('لا توجد منتجات متاحة للحفظ'); return; }
  const headers = ['اسم الصنف','الباركود','الفئة','تكلفة الصنف','سعر البيع','الكمية','حد التنبيه','الوحدة','نوع الصنف في المنيو','الوصف','الأحجام','الإضافات','مدة التحضير','محطة التحضير','ظاهر للبيع'];
  // التكلفة من المجموعة السرية (شاشة مدير فقط)؛ لا تكلفة على مستند
  // المنتج ولا في أي تصدير يصل للكاشير.
  const rows = MatgarUtils.sortProductsByMenuCategory(products).map(p => [p.name,MatgarUtils.normalizeBarcode(p.barcode),MatgarUtils.normalizeMenuCategory(p.category),MatgarUtils.costValueOf(state.productCosts, p.id),p.sellPrice??0,p.qty??0,p.minQty??0,p.unit||'قطعة',MatgarUtils.menuTypeOf(p),p.description||'',JSON.stringify(p.sizes||[]),JSON.stringify(p.modifiers||[]),p.preparationTime||0,p.kitchenStation||'main',!MatgarUtils.isActiveFlag(p.active) ? 'لا' : 'نعم']);
  // ملف Excel احترافي منسق بهوية المنصة؛ الباركود نص دائمًا حتى لا تضيع
  // الأصفار البادئة عند الفتح وإعادة الاستيراد، والأرقام أرقام بتنسيق مالي.
  const bytes = MatgarUtils.buildStyledXlsx([{
    name: 'المنيو', landscape: true, freezeRows: 3, printTitleRows: 3,
    table: { headerRow: 3, name: 'MenuTable' },
    colWidths: [28,16,18,14,14,12,12,12,16,30,34,34,14,16,14],
    rows: [
      [{ v: `قائمة منيو ${state.settings.storeName || 'مطعم وكافيه العشري'}`, style: 'title', span: headers.length }],
      [{ v: `تاريخ التصدير ${new Date().toLocaleDateString('ar-EG')} · ${products.length} صنف (يشمل المخفي) · الباركود هوية ثابتة لا تغيّرها عند التعديل`, style: 'subtitle', span: headers.length }],
      headers.map(v => ({ v, style: 'header' })),
      ...rows.map(row => row.map((v, i) => ({
        v,
        style: i === 1 ? 'center' : (i === 3 || i === 4 ? 'money' : (i === 5 || i === 6 ? 'qty' : (typeof v === 'number' ? 'int' : 'text')))
      })))
    ]
  }]);
  downloadXlsxFile(bytes, `منتجات-متجر-العشري-${new Date().toISOString().slice(0,10)}.xlsx`);
  toast(`تم تنزيل ${products.length} منتج كملف Excel منسق`);
}
async function importProductsCsv(e){
  if(!MatgarUtils.isAdminUser(currentUser)){ toast('استيراد المنيو للمدير فقط'); e.target.value = ''; return; }
  const file = e.target.files[0];
  if(!file) return;
  if(file.size > 5 * 1024 * 1024){ toast('حجم الملف كبير، استخدم ملفًا أقل من 5 ميجابايت'); e.target.value = ''; return; }
  function showImportReport(summary, title = 'تقرير الاستيراد'){
    const rejected = summary.rejected || [];
    const shownRejected = rejected.slice(0, 100);
    const accepted = summary.accepted || [];
    const addedRows = accepted.filter(row => row.action === 'added');
    const updatedRows = accepted.filter(row => row.action === 'updated');
    const warnings = summary.warnings || [];
    const acceptedCard = row => `<div class="card"><b>الصف ${row.rowNumber} · ${row.previousName ? esc(row.previousName) + ' ← ' : ''}${esc(row.name)}</b><div class="muted">${row.action === 'added' ? 'أُضيف كصنف جديد' : row.restored ? 'استُعيد من سلة المحذوفات وحُدّث' : row.previousName ? 'أُعيدت تسميته وحُدّث (نفس الصنف، بلا تكرار)' : 'حُدّث'}${row.hasBarcode ? '' : ' · بلا باركود'}</div></div>`;
    const acceptedSection = (heading, rows) => rows.length ? `
      <div style="margin-bottom:12px;">
        <div style="font-weight:700; margin-bottom:8px;">${heading} (${rows.length})</div>
        <div class="stack" style="max-height:240px; overflow:auto;">
          ${rows.slice(0, 100).map(acceptedCard).join('')}
          ${rows.length > 100 ? `<div class="muted">و${rows.length - 100} صنف آخر.</div>` : ''}
        </div>
      </div>` : '';
    openModal(`
      <div class="modal-title">${esc(title)}</div>
      ${warnings.map(warning => `<div class="card" style="margin-bottom:12px; border-color:var(--warn);"><b>⚠ تنبيه:</b> ${esc(warning)}</div>`).join('')}
      <div class="card" style="margin-bottom:12px;">
        <div class="rline"><span>أصناف جديدة أُضيفت</span><b>${summary.added || 0} صنف</b></div>
        <div class="rline"><span>أصناف موجودة حُدّثت</span><b>${summary.updated || 0} صنف</b></div>
        <div class="rline"><span>رُفض</span><b>${rejected.length} صف</b></div>
      </div>
      ${acceptedSection('أصناف جديدة أُضيفت', addedRows)}
      ${acceptedSection('أصناف موجودة حُدّثت', updatedRows)}
      ${rejected.length ? `<div class="stack" style="max-height:320px; overflow:auto; margin-bottom:12px;">
        ${shownRejected.map(row => `<div class="card"><b>الصف ${row.rowNumber}${row.name ? ' · ' + esc(row.name) : ''}</b><div class="muted">${esc(row.reason)}</div></div>`).join('')}
        ${rejected.length > shownRejected.length ? `<div class="muted">و${rejected.length - shownRejected.length} صفًا مرفوضًا آخر.</div>` : ''}
      </div>` : '<div class="empty" style="margin-bottom:12px;">لا توجد صفوف مرفوضة.</div>'}
      <button class="btn btn-primary btn-block" id="importReportCloseBtn">تمام</button>`);
    document.getElementById('importReportCloseBtn')?.addEventListener('click', closeModal);
  }
  const reader = new FileReader();
  reader.onerror = () => { toast('تعذرت قراءة ملف الاستيراد — جرّب ملفًا آخر'); e.target.value = ''; };
  reader.onload = async () => {
    const bytes = new Uint8Array(reader.result);
    let text = '';
    try{
      if(bytes[0] === 0xff && bytes[1] === 0xfe){
        text = new TextDecoder('utf-16le').decode(bytes);
      }else if(bytes[0] === 0xfe && bytes[1] === 0xff){
        text = new TextDecoder('utf-16be').decode(bytes);
      }else{
        text = new TextDecoder('utf-8', { fatal:true }).decode(bytes);
      }
    }catch(_e){
      try{ text = new TextDecoder('windows-1256').decode(bytes); }
      catch(_e2){ text = new TextDecoder().decode(bytes); }
    }
    let rowEntries;
    // تحذير الورق المتعددة: يُقرأ أول ورقة فقط، والباقي يُتجاهل —
    // كان يُتجاهل بصمت فيظن المدير أن كل الأصناف استُوردت.
    let sheetWarning = '';
    const isXlsx = /\.xlsx?$/i.test(file.name || '');
    if(isXlsx){
      toast('جاري تجهيز مكوّن Excel...');
      try{ await ensureXlsx(); }catch(_e){ toast('تعذر تحميل مكوّن Excel؛ استخدم CSV أو جرّب مرة أخرى'); e.target.value = ''; return; }
      try{
        // بند 16: الفك نفسه محدود — الورقة الأولى فقط (بقية الورق لا
        // تُفك أصلًا) وصفوف حتى السقف+1 لكشف التجاوز، وبلا صيغ/HTML/
        // أنماط لا يحتاجها الاستيراد. أسماء الورق باقية للتحذير أسفل.
        const book = XLSX.read(bytes, { type:'array', cellDates:false, sheetRows: MatgarUtils.IMPORT_MAX_ROWS + 1, sheets: 0, cellFormula:false, cellHTML:false, cellStyles:false });
        if(book.SheetNames.length > 1){
          sheetWarning = `الملف فيه ${book.SheetNames.length} ورقات («${book.SheetNames.join('»، «')}») — قُرئت الورقة الأولى فقط («${book.SheetNames[0]}») وتُجاهلت الورقات الأخرى؛ استورد كل ورقة في ملف مستقل إن أردتها`;
        }
        const firstSheet = book.Sheets[book.SheetNames[0]];
        // سقف الصفوف/الأعمدة/الخلايا من نطاق الورقة قبل sheet_to_json
        // (هو الذي يخصص مصفوفة الصفوف×الأعمدة)، ورفض كامل بلا جزئي.
        const sheetRange = firstSheet && firstSheet['!ref'] ? XLSX.utils.decode_range(firstSheet['!ref']) : null;
        const sheetRowCount = sheetRange ? sheetRange.e.r - sheetRange.s.r + 1 : 0;
        const sheetColCount = sheetRange ? sheetRange.e.c - sheetRange.s.c + 1 : 0;
        const limitProblem = MatgarUtils.importLimitProblem(
          sheetRowCount, sheetColCount, sheetRowCount * sheetColCount, 0);
        if(limitProblem){ toast(limitProblem); e.target.value = ''; return; }
        const rawRows = XLSX.utils.sheet_to_json(firstSheet, { header:1, defval:'' });
        // خلية نصية متمددة بعد الفك (سلسلة مشتركة ضخمة) تُرفض كاملة
        // قبل أي معالجة أو JSON.parse لأحجام/إضافات.
        let maxCellChars = 0;
        for(const cells of rawRows) for(const cell of cells || []){
          if(typeof cell === 'string' && cell.length > maxCellChars) maxCellChars = cell.length;
        }
        const cellProblem = MatgarUtils.importLimitProblem(0, 0, 0, maxCellChars);
        if(cellProblem){ toast(cellProblem); e.target.value = ''; return; }
        // ملفات المنصة المنزّلة تحمل صف عنوان وتنبيه قبل الترويسة؛ نتخطى
        // حتى أول صف فيه عمود «اسم الصنف» حتى تبقى قابلة لإعادة الاستيراد.
        let headerRowIndex = rawRows.findIndex(cells =>
          (cells || []).some(cell => MatgarUtils.mapCsvHeader(String(cell)) === 'name'));
        if(headerRowIndex < 0) headerRowIndex = 0;
        const headers = (rawRows[headerRowIndex] || []).map(h => MatgarUtils.mapCsvHeader(String(h)));
        const dataRows = rawRows.slice(headerRowIndex + 1);
        // خلية باركود رقمية بتنسيق 000000 تحمل قيمتها المعروضة في w؛
        // أخذها يحفظ الأصفار البادئة التي يفقدها الرقم الخام.
        const barcodeColumn = headers.indexOf('barcode');
        if(barcodeColumn >= 0){
          dataRows.forEach((cells, index) => {
            const cell = firstSheet[XLSX.utils.encode_cell({ r: headerRowIndex + index + 1, c: barcodeColumn })];
            if(cell && cell.t === 'n' && cell.w) cells[barcodeColumn] = cell.w;
          });
        }
        const presentFields = [...new Set(headers.filter(Boolean))];
        rowEntries = dataRows.map((cells, index) => {
          const values = {};
          headers.forEach((key, i) => { if(key && !(key in values)) values[key] = cells[i] ?? ''; });
          return { rowNumber: headerRowIndex + index + 2, values, presentFields };
        }).filter(entry => Object.values(entry.values).some(value => String(value ?? '').trim()));
      }catch(_e){
        toast('تعذر قراءة ملف Excel — تأكد أن الملف سليم وبنفس أعمدة النموذج');
        e.target.value = '';
        return;
      }
    }else{
      // نفس سقف Excel على CSV قبل الفك: رفض كامل بلا استيراد جزئي.
      const textProblem = MatgarUtils.importTextLimitProblem(text);
      if(textProblem){ toast(textProblem); e.target.value = ''; return; }
      rowEntries = MatgarUtils.parseCSVWithMeta(text).rows;
    }
    if(rowEntries.length === 0){ toast('تعذر قراءة الملف. استخدم ملف XLSX أو CSV بنفس أعمدة النموذج'); e.target.value = ''; return; }

    // الدمج والتكرار والرفض في دالة نقية مختبرة: غياب عمود الكمية أو
    // «ظاهر للبيع» يعني لا تغيير للصنف الموجود، لا تصفير ولا إظهار.
    // المطابقة تشمل سلة المحذوفات: استيراد صنف محذوف يستعيده بدل إنشاء
    // نسخة جديدة تترك الأصلية في السلة.
    const summary = MatgarUtils.prepareMenuImport(
      rowEntries, [...state.products, ...(state.deletedProducts || [])], uid);
    if(sheetWarning) summary.warnings = [sheetWarning, ...(summary.warnings || [])];
    if(!summary.added && !summary.updated){
      showImportReport(summary, 'لم يُستورد أي صنف');
      e.target.value = '';
      return;
    }
    const rejectedPreview = summary.rejected.slice(0, 8)
      .map(row => `• الصف ${row.rowNumber}: ${row.reason}`).join('\n');
    const namesPreview = rows => rows.slice(0, 20)
      .map(row => `  - ${row.previousName ? row.previousName + ' ← ' : ''}${row.name}${row.hasBarcode ? '' : ' (بلا باركود)'}`)
      .join('\n') + (rows.length > 20 ? `\n  … و${rows.length - 20} صنف آخر` : '');
    const addedPreview = summary.accepted.filter(row => row.action === 'added');
    const updatedPreview = summary.accepted.filter(row => row.action === 'updated');
    const warningPreview = (summary.warnings || []).map(warning => `\n⚠ ${warning}`).join('');
    if(!await confirmInApp('استيراد المنيو', `مراجعة الملف قبل التنفيذ:\n• أصناف جديدة ستُضاف (${summary.added}):${addedPreview.length ? '\n' + namesPreview(addedPreview) : ' لا شيء'}\n• أصناف موجودة ستُحدّث (${summary.updated}):${updatedPreview.length ? '\n' + namesPreview(updatedPreview) : ' لا شيء'}\n• ${summary.rejected.length} صف مرفوض${rejectedPreview ? '\n' + rejectedPreview : ''}${warningPreview}\n\nسيتم تنفيذ العملية دفعة واحدة. متابعة؟`, 'تنفيذ الاستيراد')){
      e.target.value = '';
      return;
    }
    // عمود التكلفة في الملف يذهب للمجموعة السرية فقط: يُستخرج من
    // كتابات الأصناف قبل حفظها، ولا يبقى على أي مستند منتج أو حالة.
    const importedCosts = summary.writes
      .filter(write => write.buyPrice !== undefined)
      .map(write => ({ id: write.id, buyPrice: Math.max(0, Number(write.buyPrice) || 0) }));
    summary.writes.forEach(write => { delete write.buyPrice; });
    summary.merged.forEach(product => { delete product.buyPrice; });
    const importMove = { id: uid(), date: Date.now(), productId:null, productName:'استيراد جماعي', type:'in', qty: summary.added + summary.updated, reason: `إضافة ${summary.added} وتحديث ${summary.updated} منتج` };
    // نسخ المصفوفات: unshift على moves كان يلوث اللقطة نفسها فيبقى
    // أثر الاستيراد بعد التراجع (ت-13).
    const previousLocalState = { products: [...state.products], deletedProducts: [...state.deletedProducts], productCosts: [...state.productCosts], categories: [...state.categories], moves: [...state.moves] };
    // دفعة واحدة ذرية حتى 400 عملية: فئات + أصناف + تكاليف في batch
    // واحد، فالفشل لا يترك فئات يتيمة ولا منيو نصف مستوردة. فوق 400
    // عملية تُنفذ على دفعات متتالية، وإعادة الاستيراد نفسه تُكملها
    // لأن الكتابة merge بنفس المعرّفات.
    const newCategories = summary.categories.filter(category => !state.categories.includes(category));
    const importOpCount = newCategories.length + summary.writes.length + importedCosts.length;
    const importAtomic = importOpCount <= 400;
    let stage = 'import';
    try{
      if(db && storageMode === 'firebase'){
        await MatgarCollections.bulkSaveMany([
          { name: 'categories', items: newCategories },
          { name: 'products', items: summary.writes },
          { name: 'productCosts', items: importedCosts }
        ]);
        if(importedCosts.length){
          const costById = new Map(state.productCosts.map(cost => [String(cost.id), cost]));
          importedCosts.forEach(cost => costById.set(String(cost.id), cost));
          state.productCosts = [...costById.values()];
        }
        state.products = summary.merged.filter(product => !MatgarUtils.isDeletedFlag(product.deleted));
        state.deletedProducts = summary.merged.filter(product => MatgarUtils.isDeletedFlag(product.deleted));
        state.categories = [...new Set([...state.categories, ...summary.categories])];
      } else {
        stage = 'local';
        state.products = summary.merged;
        state.categories = [...new Set([...state.categories, ...summary.categories])];
        state.moves.unshift(importMove);
        const costById = new Map(state.productCosts.map(cost => [String(cost.id), cost]));
        importedCosts.forEach(cost => costById.set(String(cost.id), cost));
        state.productCosts = [...costById.values()];
        const saved = await Promise.all([save('products'), save('categories'), save('moves'), save('productCosts')]);
        if(saved.includes(false)) throw Object.assign(new Error('local-save-failed'), { code:'store/local-save-failed' });
        state.products = summary.merged.filter(product => !MatgarUtils.isDeletedFlag(product.deleted));
        state.deletedProducts = summary.merged.filter(product => MatgarUtils.isDeletedFlag(product.deleted));
      }
      // د-6: تغيّر كمية صنف موجود بالاستيراد يُسجَّل حركة مخزون
      // لكل صنف — بلا تغيير كمية ثانٍ (الكمية الجديدة مكتوبة
      // أصلًا في الاستيراد). فشل تسجيل حركة لا يُفشل الاستيراد.
      const importQtyMoves = MatgarUtils.importQtyChanges(
        [...previousLocalState.products, ...previousLocalState.deletedProducts], summary.merged);
      if(importQtyMoves.length){
        if(db && storageMode === 'firebase'){
          let movesFailed = 0;
          for(const change of importQtyMoves){
            try{
              await MatgarCollections.recordStockMove({
                productId: change.productId, productName: change.productName,
                type: change.delta > 0 ? 'in' : 'out', qty: Math.abs(change.delta),
                reason: 'استيراد منيو', source: 'import'
              });
            }catch(moveErr){ movesFailed += 1; recordHealthError('import-stock-move', moveErr); }
          }
          if(movesFailed) toast(`نُفذ الاستيراد لكن تعذر تسجيل ${movesFailed} حركة مخزون — راجع لوحة صحة النظام`);
          importQtyMoves.forEach(change => state.moves.unshift({ id: uid(), date: Date.now(), productId: change.productId, productName: change.productName, type: change.delta > 0 ? 'in' : 'out', qty: Math.abs(change.delta), reason: 'استيراد منيو' }));
        } else {
          importQtyMoves.forEach(change => state.moves.unshift({ id: uid(), date: Date.now(), productId: change.productId, productName: change.productName, type: change.delta > 0 ? 'in' : 'out', qty: Math.abs(change.delta), reason: 'استيراد منيو' }));
          await save('moves');
        }
      }
      invalidateProductIndex();
      logAudit('استيراد جماعي', 'products', { added: summary.added, updated: summary.updated, rejected: summary.rejected.length });
      renderAll();
      showImportReport(summary);
    }catch(err){
      if(stage === 'local'){
        state.products = previousLocalState.products;
        state.deletedProducts = previousLocalState.deletedProducts;
        state.productCosts = previousLocalState.productCosts;
        state.categories = previousLocalState.categories;
        state.moves = previousLocalState.moves;
        invalidateProductIndex();
        renderAll();
      }
      const code = err && err.code ? String(err.code) : '';
      // دفعة واحدة حتى 400 عملية: الفشل يعني لم يُحفظ شيء. فوقها
      // الدفعات المتتالية قد تكون حفظت جزءًا، وإعادة الاستيراد نفسه
      // (نفس المعرّفات) تُكمل الباقي بلا تكرار.
      const savedNote = importAtomic
        ? 'لم يُحفظ شيء.'
        : 'قد يكون جزء من الاستيراد حُفظ — أعد تنفيذ الاستيراد نفسه ليكتمل.';
      let message;
      if(code === 'permission-denied'){
        message = `رفضت قواعد Firestore الاستيراد — تأكد أنك مسجل كمدير وأن حسابك نشط، ثم حاول مرة أخرى. ${savedNote}`;
      }else if(!navigator.onLine || ['unavailable','deadline-exceeded','network-request-failed'].includes(code)){
        message = `انقطع الاتصال أثناء حفظ الاستيراد — ${savedNote} حاول مرة أخرى عند عودة الشبكة.`;
      }else if(stage === 'import'){
        message = `تعذر حفظ الاستيراد — ${MatgarUtils.describeFirestoreError(err)} ${savedNote}`;
      }else{
        message = `تعذر إتمام الاستيراد — ${MatgarUtils.describeFirestoreError(err)} ولم تُحفظ الأصناف.`;
      }
      toast(message);
    } finally { e.target.value = ''; }
  };
  reader.readAsArrayBuffer(file);
}

/* ================= RENDER: PRODUCTS MANAGEMENT ================= */
let prodSearchTerm = '';
let prodMenuSection = 'all';
let prodRenderLimit = 60;
document.getElementById('prodSearch').addEventListener('input', debounce(e => { prodSearchTerm = e.target.value; prodRenderLimit = 60; renderProdMgmt(); }, 150));

let showingTrash = false;
// سلة المحذوفات قائمة منفصلة (deletedProducts) تُملأ من نفس قراءة
// المنتجات والاشتراك اللحظي؛ نضم إليها أي صنف حُذف للتو وما زال في
// state.products قبل وصول التحديث اللحظي.
function trashProducts(){
  const byId = new Map();
  // د-7: deleted نصي 'false' ليس محذوفًا — الفحص الخام product.deleted
  // كان يرميه في سلة المحذوفات.
  [...(state.deletedProducts || []), ...state.products.filter(product => MatgarUtils.isDeletedFlag(product && product.deleted))]
    .forEach(product => { if(product && product.id && !byId.has(String(product.id))) byId.set(String(product.id), product); });
  return [...byId.values()];
}
function findDeletedProduct(id){
  return trashProducts().find(product => String(product.id) === String(id));
}
function renderProdMgmt(){
  const term = prodSearchTerm.trim().toLowerCase();
  // الإدارة ترى المخفي أيضًا (خامة/صنف موقوف) مع شارة — وإلا استحال
  // تعديله أو إظهاره. الكاشير وحده لا يرى المخفي ولا يبيعه.
  const pool = showingTrash ? trashProducts()
    : state.products.filter(product => product && !MatgarUtils.isDeletedFlag(product.deleted));
  const sectionPool = showingTrash || prodMenuSection === 'all' ? pool
    : pool.filter(product => MatgarUtils.menuSectionOf(product) === prodMenuSection);
  const tabsWrap = document.getElementById('prodSectionTabs');
  if(tabsWrap){
    const counts = new Map();
    pool.forEach(product => { const sec = MatgarUtils.menuSectionOf(product); counts.set(sec, (counts.get(sec) || 0) + 1); });
    tabsWrap.innerHTML = [{ key: 'all', label: 'الكل', count: pool.length },
      ...MatgarUtils.MENU_SECTIONS.filter(sec => counts.has(sec.key))
        .map(sec => ({ key: sec.key, label: sec.label, count: counts.get(sec.key) }))]
      .map(t => `<button type="button" class="chip ${t.key === prodMenuSection ? 'active' : ''}" data-prod-section="${esc(t.key)}" role="tab" aria-selected="${t.key === prodMenuSection}">${esc(t.label)} <span>${t.count}</span></button>`).join('');
  }
  // د-8: البحث داخل تبويب القسم الحالي فقط — كان يعبر التبويبات
  // كلها فيتجاهل القسم المختار.
  const list = !term ? sectionPool : showingTrash
    ? pool.filter(product => String(product.name || '').toLowerCase().includes(term) || MatgarUtils.normalizeBarcode(product.barcode).toLowerCase().includes(MatgarUtils.normalizeBarcode(term).toLowerCase()) || (MatgarUtils.barcodeKey(term) && MatgarUtils.barcodeKey(product.barcode) === MatgarUtils.barcodeKey(term)))
    : MatgarUtils.filterMenuSectionSearch(sectionPool, prodMenuSection, prodSearchTerm);
  const wrap = document.getElementById('prodMgmtList');
  const moreWrap = document.getElementById('prodLoadMoreWrap');
  document.getElementById('prodMgmtTitle').textContent = showingTrash ? 'المحذوفات' : 'المنيو';
  document.getElementById('toggleTrashBtn').textContent = showingTrash ? '↩ رجوع للمنتجات' : '🗑️ المحذوفات';
  document.getElementById('addProdBtn').style.display = showingTrash ? 'none' : 'block';
  if(list.length === 0){ wrap.innerHTML = `<div class="empty">${term ? `لا توجد نتائج مطابقة لـ«${esc(prodSearchTerm.trim())}» — جرّب اسمًا أو باركود آخر.` : showingTrash ? 'سلة المحذوفات فارغة — الأصناف المحذوفة تظهر هنا ويمكن استرجاعها.' : 'لا توجد منتجات بعد. أضف أول منتج من زر «إضافة منتج» أو استورد قائمة منيو جاهزة.'}</div>`; moreWrap.innerHTML=''; return; }
  const shown = list.slice(0, prodRenderLimit);
  const cardHtml = p => {
    const dExp = daysToExpiry(p.expiryDate);
    let expBadge = (!showingTrash && !MatgarUtils.isActiveFlag(p.active))
      ? '<span class="pill pill-info">مخفي عن البيع</span>' : '';
    if(!showingTrash && dExp !== null){
      if(dExp < 0) expBadge += '<span class="pill pill-bad">منتهي الصلاحية</span>';
      else if(dExp <= 7) expBadge += `<span class="pill pill-warn">صلاحية ${dExp} يوم</span>`;
    } else if(!showingTrash && p.expiryDate){
      // د-تحسين: تاريخ صلاحية فاسد يظهر شارة تحذير على البطاقة نفسها.
      expBadge += '<span class="pill pill-warn">تاريخ صلاحية غير صالح</span>';
    }
    const initial = esc(String(p.name || 'م').trim().charAt(0) || 'م');
    return `
    <article class="admin-product-card ${showingTrash ? 'is-deleted' : ''}" ${showingTrash ? '' : `data-edit="${esc(p.id)}" tabindex="0" role="button" aria-label="تعديل ${esc(p.name)}"`}>
      <div class="admin-product-top">
        <span class="product-avatar">${initial}</span>
        <div class="admin-product-heading">
          <h3>${esc(p.name)}</h3>
          <span>${esc(MatgarUtils.normalizeMenuCategory(p.category))}${p.supplier ? ` · ${esc(p.supplier)}` : ''}</span>
        </div>
        <div class="admin-product-qty"><b>${MatgarUtils.hasRecipe(p) ? availableServingsFor(p) : p.qty}</b><small>${MatgarUtils.hasRecipe(p) ? 'حصة متاحة' : esc(p.unit || '')}</small></div>
      </div>
      <div class="admin-product-meta">
        <span><small>${MatgarUtils.hasRecipe(p) ? 'تكلفة الوصفة' : 'التكلفة'}</small><b class="num">${money(unitCostOf(p))}</b></span>
        <span><small>بيع</small><b class="num is-selling">${money(p.sellPrice)}</b></span>
      </div>
      <div class="admin-product-status">
        ${showingTrash ? '<span class="pill pill-bad">في سلة المحذوفات</span>' : stockPill(p)}
        ${expBadge || '<span class="product-no-expiry">بدون تنبيه صلاحية</span>'}
      </div>
      ${showingTrash ? `
        <div class="row admin-product-actions">
          <button class="btn btn-outline btn-sm" data-restore="${esc(p.id)}" style="flex:1;">استرجاع</button>
          <button class="btn btn-danger btn-sm" data-purge="${esc(p.id)}" style="flex:1;">حذف نهائي</button>
        </div>` : '<div class="admin-product-hint">اضغط للتعديل · تحديث سريع وآمن</div>'}
    </article>
  `;};
  if(showingTrash){
    wrap.innerHTML = shown.map(cardHtml).join('');
  } else {
    // شاشة المنيو: الأكل وحده والمشروبات وحدها والحلويات وحدها
    // بعناوين أقسام — لا شبكة واحدة مخلوطة. البحث يجمع نتائجه
    // بالأقسام نفسها؛ سلة المحذوفات تبقى قائمة مسطحة كما هي.
    // د-8: عدّاد عنوان القسم من القائمة الكاملة المفلترة لا من
    // المعروض (60) فقط — كان يعرض عدد البطاقات الظاهرة.
    const sectionTotals = MatgarUtils.menuSectionTotals(list);
    wrap.innerHTML = MatgarUtils.groupMenuBySection(shown).map(g => `
      <div class="menu-section-group">
        <h3 class="menu-section-title">${esc(g.label)} <span>(${sectionTotals[g.key] ?? g.items.length})</span></h3>
        <div class="product-grid admin-product-grid">${g.items.map(cardHtml).join('')}</div>
      </div>`).join('');
  }
  if(list.length > shown.length){
    moreWrap.innerHTML = `<button class="btn btn-ghost btn-block" id="prodLoadMoreBtn" style="margin-top:6px;">عرض المزيد (متبقي ${list.length - shown.length})</button>`;
    document.getElementById('prodLoadMoreBtn').addEventListener('click', () => { prodRenderLimit += 60; renderProdMgmt(); });
  } else {
    moreWrap.innerHTML = '';
  }
}
document.getElementById('prodSectionTabs')?.addEventListener('click', e => {
  const btn = e.target.closest('[data-prod-section]');
  if(!btn) return;
  prodMenuSection = btn.getAttribute('data-prod-section');
  prodRenderLimit = 60;
  renderProdMgmt();
});
document.getElementById('toggleTrashBtn').addEventListener('click', () => { showingTrash = !showingTrash; prodRenderLimit = 60; renderProdMgmt(); });
document.getElementById('prodMgmtList').addEventListener('click', async e => {
  const card = e.target.closest('[data-edit]');
  const restoreBtn = e.target.closest('[data-restore]');
  const purgeBtn = e.target.closest('[data-purge]');
  if(card){ openProductForm(findProduct(card.getAttribute('data-edit'))); return; }
  if(restoreBtn){
    if(restoreBtn.disabled) return;
    const p = findDeletedProduct(restoreBtn.getAttribute('data-restore'));
    if(!p) return;
    restoreBtn.disabled = true; restoreBtn.textContent = 'جاري الاسترجاع...';
    const restoredQty = Number(p.qty);
    const restoredPrice = Number(p.sellPrice);
    const restored = { ...p, deleted:false,
      qty: Number.isFinite(restoredQty) ? restoredQty : 0,
      sellPrice: Number.isFinite(restoredPrice) ? restoredPrice : 0,
      // سعر مفقود/غير رقمي أصلًا لا يُشفى بصفر صامت فيُباع مجانًا —
      // يُعلَّم حتى يحدد المدير سعره، والكاشير يمنع إضافته للسلة.
      needsPrice: !(p.sellPrice != null && p.sellPrice !== '' && Number.isFinite(restoredPrice)),
      name: String(p.name || 'صنف').slice(0, 200) };
    delete restored.deletedAt;
    const previousProducts = state.products;
    const previousDeleted = state.deletedProducts;
    state.deletedProducts = (state.deletedProducts || []).filter(x => String(x.id) !== String(p.id));
    state.products = [...state.products.filter(x => String(x.id) !== String(p.id)), restored];
    invalidateProductIndex();
    const saved = await save('products');
    if(!saved){
      state.products = previousProducts;
      state.deletedProducts = previousDeleted;
      invalidateProductIndex();
      toast('تعذر استرجاع الصنف — تحقق من الاتصال وحاول مرة أخرى');
      renderProdMgmt();
      return;
    }
    logAudit('استرجاع منتج', 'products', { name:p.name });
    renderProdMgmt(); renderPosChips(); renderPosList();
    toast(`تم استرجاع «${p.name}» إلى المنيو`);
    return;
  }
  if(purgeBtn){
    if(purgeBtn.disabled) return;
    if(!await confirmInApp('حذف الصنف نهائيًا', 'حذف الصنف نهائيًا من غير رجعة؟ (النسخة الاحتياطية هتفضل فيها لو محتجته تاني)', 'حذف نهائي')) return;
    const p = findDeletedProduct(purgeBtn.getAttribute('data-purge'));
    if(!p) return;
    purgeBtn.disabled = true; purgeBtn.textContent = 'جاري الحذف...';
    try{
      if(db && storageMode === 'firebase'){
        // حذف المستند نفسه من Firestore، لا إزالة محلية تعود بعد التحديث.
        await MatgarCollections.deleteProduct(p.id);
        // تحقق قراءة بعد الحذف: إن بقي المستند على الخادم، يُعامل
        // الحذف كفاشل صراحة ولا يُعلن نجاح وهمي.
        const stillThere = await MatgarCollections.getProduct(p.id);
        if(stillThere) throw new Error('purge-not-verified');
      }
      const previousProducts = state.products;
      const previousDeleted = state.deletedProducts;
      state.products = state.products.filter(x => String(x.id) !== String(p.id));
      state.deletedProducts = (state.deletedProducts || []).filter(x => String(x.id) !== String(p.id));
      invalidateProductIndex();
      if(!(db && storageMode === 'firebase')){
        const saved = await save('products');
        if(!saved){
          state.products = previousProducts;
          state.deletedProducts = previousDeleted;
          invalidateProductIndex();
          throw new Error('local-save-failed');
        }
      }
      logAudit('حذف منتج نهائي', 'products', { name:p.name });
      renderProdMgmt();
      toast(`تم حذف «${p.name}» نهائيًا`);
    }catch(e){
      toast(`تعذر حذف «${p.name}» نهائيًا — لم يُحذف. السبب: ${MatgarUtils.describeFirestoreError(e)}`);
      renderProdMgmt();
    }
  }
});
document.getElementById('prodMgmtList').addEventListener('keydown', e => {
  const card = e.target.closest('[data-edit]');
  if(card && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); openProductForm(findProduct(card.getAttribute('data-edit'))); }
});
document.getElementById('addProdBtn').addEventListener('click', () => openProductForm(null));
document.getElementById('downloadTemplateBtn').addEventListener('click', downloadCsvTemplate);
document.getElementById('exportProductsBtn').addEventListener('click', exportProductsCsv);
document.getElementById('importCsvFile').addEventListener('change', importProductsCsv);

function catOptions(selected){
  const cats = selected && !state.categories.includes(selected)
    ? [selected, ...state.categories] : state.categories;
  // د-1: خيار «عام (بلا فئة)» قيمة فارغة — صنف بلا فئة يبقى بلا
  // فئة عند التعديل، لا يُختم بأول فئة في القائمة («شوربة»).
  return `<option value="" ${!selected ? 'selected' : ''}>عام (بلا فئة)</option>` +
    cats.map(c => `<option ${c===selected?'selected':''}>${esc(c)}</option>`).join('');
}
const unitOptions = ['قطعة','كرتونة','كيلو','لتر','علبة','كيس'];
function parseMenuJson(value, label, requirePositivePrice){
  const raw = String(value || '').trim();
  if(!raw) return [];
  let parsed;
  try { parsed = JSON.parse(raw); } catch(e){ throw new Error(`${label} يجب أن يكون بصيغة JSON صحيحة`); }
  if(!Array.isArray(parsed)) throw new Error(`${label} يجب أن يكون قائمة`);
  return parsed.slice(0, 30).map(item => {
    const itemName = String(item.name || '').trim().slice(0, 80);
    // د-4: حجم بسعر صفر يُرفض عند الحفظ لا عند البيع.
    if(requirePositivePrice && !(Number(item.price) > 0)) throw new Error('سعر الحجم «' + (itemName || '؟') + '» يجب أن يكون أكبر من صفر');
    return {
    id: String(item.id || uid()),
    name: itemName,
    price: Math.max(0, Number(item.price) || 0),
    // معامل وصفة الحجم اختياري: {"name":"كبير","price":60,"factor":1.5}
    ...(Number(item.factor) > 0 ? { factor: Math.min(100, Number(item.factor)) } : {})
    };
  }).filter(item => item.name);
}

/* ---------------- نموذج إضافة/تعديل صنف ---------------- */
function openProductForm(p, overrides){
  const editing = !!p;
  const v = overrides || {
    name: editing?p.name:'',
    barcode: editing?(p.barcode||''):'',
    category: editing?MatgarUtils.categoryForEditForm(p):'',
    buyPrice: editing?MatgarUtils.costValueOf(state.productCosts, p.id):'',
    recipe: editing?MatgarUtils.normalizeRecipe(p.recipe, p.id):[],
    sellPrice: editing?p.sellPrice:'',
    qty: editing?p.qty:0,
    minQty: editing?p.minQty:MatgarUtils.defaultMinQtySettings(state.settings).defaultMinQty,
    unit: editing?p.unit:unitOptions[0],
    supplier: editing?(p.supplier||''):'',
    expiryDate: editing?(p.expiryDate||''):'',
    type: editing?MatgarUtils.menuTypeOf(p):'other',
    description: editing?(p.description||''):'',
    active: editing?MatgarUtils.isActiveFlag(p.active):true,
    sizes: editing?JSON.stringify(p.sizes||[], null, 0):'',
    modifiers: editing?JSON.stringify(p.modifiers||[], null, 0):'',
    preparationTime: editing?(p.preparationTime||''):'',
    kitchenStation: editing?(p.kitchenStation||''):'main'
  };
  openModal(`
    <div class="modal-title">${editing ? 'تعديل منتج' : 'إضافة منتج جديد'}</div>
    <div class="field"><label for="f_name">اسم الصنف</label><input id="f_name" value="${esc(v.name)}"></div>
    <div class="field-row">
      <div class="field"><label for="f_type">نوع الصنف في المنيو</label><select id="f_type">${['food','drink','dessert','addon','other'].includes(v.type) ? '' : `<option value="${esc(v.type)}" selected>${esc(v.type)}</option>`}<option value="food" ${v.type==='food'?'selected':''}>وجبة</option><option value="drink" ${v.type==='drink'?'selected':''}>مشروب</option><option value="dessert" ${v.type==='dessert'?'selected':''}>حلوى</option><option value="addon" ${v.type==='addon'?'selected':''}>إضافة</option><option value="other" ${v.type==='other'?'selected':''}>أخرى</option></select></div>
      <div class="field"><label for="f_station">محطة التحضير</label><select id="f_station">${['main','grill','bar','dessert'].includes(v.kitchenStation) ? '' : `<option value="${esc(v.kitchenStation)}" selected>${esc(v.kitchenStation)}</option>`}<option value="main" ${v.kitchenStation==='main'?'selected':''}>المطبخ</option><option value="grill" ${v.kitchenStation==='grill'?'selected':''}>الشواية</option><option value="bar" ${v.kitchenStation==='bar'?'selected':''}>البار</option><option value="dessert" ${v.kitchenStation==='dessert'?'selected':''}>الحلويات</option></select></div>
    </div>
    <div class="field"><label for="f_description">وصف الصنف للمنيو</label><textarea id="f_description" rows="2" maxlength="300" placeholder="وصف مختصر يظهر للكاشير...">${esc(v.description)}</textarea></div>
    <div class="field-row">
      <div class="field" style="flex:1.5;"><label for="f_barcode">الباركود / الكود</label><div class="row"><input id="f_barcode" value="${esc(v.barcode)}" inputmode="text" autocomplete="off"><button class="btn btn-outline barcode-camera-btn" type="button" id="scanProductBarcodeBtn" aria-label="مسح باركود بالكاميرا" title="مسح باركود بالكاميرا" style="flex:0 0 auto; padding:10px 12px;">📷</button></div></div>
      <div class="field">
        <label for="f_category">الفئة</label>
        <select id="f_category">${catOptions(v.category)}<option value="__new__">+ فئة جديدة</option></select>
      </div>
    </div>
    <div class="field-row">
      <div class="field"><label for="f_buy">تكلفة الصنف</label><input id="f_buy" type="number" inputmode="decimal" min="0" value="${esc(v.buyPrice)}"></div>
      <div class="field"><label for="f_sell">سعر البيع</label><input id="f_sell" type="number" inputmode="decimal" min="0" value="${esc(v.sellPrice)}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="f_qty">الكمية الحالية</label><input id="f_qty" type="number" inputmode="decimal" min="0" step="any" value="${esc(v.qty)}" ${editing?'disabled':''}></div>
      <div class="field"><label for="f_min">حد التنبيه الأدنى</label><input id="f_min" type="number" inputmode="decimal" min="0" step="any" value="${esc(v.minQty)}"></div>
    </div>
    ${editing?'<div class="muted" style="margin:-4px 0 10px;">لتعديل الكمية استخدم "تسجيل حركة مخزون" من تبويب المخزون.</div>':''}
    <div class="field"><label for="f_unit">وحدة القياس</label>
      <select id="f_unit"><option value="" ${!v.unit?'selected':''}>بلا وحدة</option>${(v.unit && !unitOptions.includes(v.unit) ? [v.unit, ...unitOptions] : unitOptions).map(u=>`<option ${v.unit===u?'selected':''}>${esc(u)}</option>`).join('')}</select>
    </div>
    <div class="field-row">
      <div class="field"><label for="f_supplier">المورد / مصدر المكونات (اختياري)</label><input id="f_supplier" list="supplierList" value="${esc(v.supplier)}"></div>
      <div class="field"><label for="f_expiry">تاريخ الصلاحية للمكونات (اختياري)</label><input id="f_expiry" type="date" value="${esc(v.expiryDate)}"></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="f_sizes">الأحجام (JSON اختياري)</label><input id="f_sizes" value='${esc(v.sizes)}' placeholder='[{"name":"وسط","price":120}]'></div>
      <div class="field"><label for="f_modifiers">الإضافات (JSON اختياري)</label><input id="f_modifiers" value='${esc(v.modifiers)}' placeholder='[{"name":"جبنة","price":20}]'></div>
    </div>
    <div class="field-row">
      <div class="field"><label for="f_prep">مدة التحضير بالدقائق</label><input id="f_prep" type="number" min="0" inputmode="numeric" value="${esc(v.preparationTime)}"></div>
      <div class="field" style="display:flex;align-items:center;gap:8px;padding-top:24px;"><input id="f_active" type="checkbox" ${v.active?'checked':''} style="width:auto;"><label for="f_active">ظاهر للبيع</label></div>
    </div>
    <div class="muted" style="font-size:12px;margin:-2px 0 10px;line-height:1.5;">الأحجام والإضافات تُحفظ كبيانات Menu متوافقة مع الأصناف القديمة. اتركها فارغة إذا لم يحتج الصنف تخصيصًا. معامل وصفة الحجم اختياري: {"name":"كبير","price":60,"factor":1.5}.</div>
    <div class="card" style="margin-bottom:12px;padding:12px;">
      <div class="h2" style="margin-top:0;">وصفة الصنف (اختياري)</div>
      <div class="muted" style="font-size:12.5px;line-height:1.6;margin-bottom:8px;">مكونات من المخزون تُخصم عند كل بيع بدل كمية الصنف نفسه — الكمية لكل وحدة مباعة واحدة وبوحدة قياس المكون (مثال: 0.2 كيلو بن). بلا وصفة يعمل الصنف كما هو. التكلفة سرية للمدير ولا تظهر للكاشير.</div>
      <div id="recipeRows" class="stack"></div>
      <div class="row between" style="margin-top:8px;align-items:center;">
        <button class="btn btn-outline btn-sm" type="button" id="addRecipeRowBtn">+ إضافة مكون</button>
        <span class="muted">تكلفة الوصفة: <b class="num" id="recipeCostLabel">${money(0)}</b></span>
      </div>
    </div>
    <datalist id="supplierList">${state.suppliers.map(s=>`<option value="${esc(supplierNameOf(s))}">`).join('')}</datalist>
    <div id="prodFormError" class="login-error" style="display:none;"></div>
    <button class="btn btn-primary btn-block" id="saveProdBtn" style="margin-bottom:8px;">${editing?'حفظ التعديلات':'إضافة الصنف'}</button>
    ${editing?'<button class="btn btn-danger btn-block" id="delProdBtn">نقل لسلة المحذوفات</button>':''}
  `);
  // محرر الوصفة: مكونات بلا وصفة بدورها (مستوى واحد) ومنها المخفي
  // عن البيع كخامة، مع تكلفة حية من المجموعة السرية للمدير.
  const recipeIngredients = state.products
    .filter(item => String(item.id) !== String(p?.id || '') && !MatgarUtils.hasRecipe(item))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'));
  const recipeRowHtml = (selectedId, qty) => `
    <div class="row recipe-row" style="gap:8px;align-items:end;">
      <div class="field" style="flex:2;margin:0;"><label>المكون</label>
        <select class="recipe-ingredient">${selectedId && !recipeIngredients.some(item => String(item.id) === String(selectedId))
          ? `<option value="${esc(selectedId)}" selected>مكون محذوف/غير متاح (${esc(selectedId)}) — اختر بديلًا أو احذف السطر</option>` : ''}${recipeIngredients.map(item =>
          `<option value="${esc(item.id)}" ${String(item.id) === String(selectedId) ? 'selected' : ''}>${esc(item.name)} (${esc(item.unit || 'قطعة')} · متاح ${esc(item.qty)})</option>`).join('')}</select>
      </div>
      <div class="field" style="flex:1;margin:0;"><label>كمية لكل وحدة</label>
        <input class="recipe-qty" type="number" inputmode="decimal" min="0" step="any" value="${esc(qty ?? '')}" placeholder="0.2">
      </div>
      <button class="btn btn-ghost btn-sm recipe-remove" type="button" aria-label="حذف المكون">✕</button>
    </div>`;
  const readRecipeRows = () => [...document.querySelectorAll('#recipeRows .recipe-row')]
    .map(row => ({
      productId: row.querySelector('.recipe-ingredient')?.value || '',
      // قيمة خام (نص) حتى يراها التحقق: parseFloat كان يحوّل
      // الأرقام العربية/الفاسدة إلى 0 فتُسقط السطور بصمت.
      qty: row.querySelector('.recipe-qty')?.value ?? ''
    }));
  const refreshRecipeCost = () => {
    const label = document.getElementById('recipeCostLabel');
    if(label) label.textContent = money(MatgarUtils.recipeUnitCost(readRecipeRows(), state.productCosts));
  };
  const recipeRowsWrap = document.getElementById('recipeRows');
  recipeRowsWrap.innerHTML = (v.recipe || []).map(entry => recipeRowHtml(entry.productId, entry.qty)).join('');
  recipeRowsWrap.addEventListener('input', refreshRecipeCost);
  recipeRowsWrap.addEventListener('click', e => {
    const remove = e.target.closest('.recipe-remove');
    if(remove){ remove.closest('.recipe-row')?.remove(); refreshRecipeCost(); }
  });
  document.getElementById('addRecipeRowBtn').addEventListener('click', () => {
    if(!recipeIngredients.length){ toast('لا توجد خامات متاحة — أضف أصناف المكونات أولًا'); return; }
    recipeRowsWrap.insertAdjacentHTML('beforeend', recipeRowHtml(recipeIngredients[0].id, ''));
    refreshRecipeCost();
  });
  refreshRecipeCost();
  document.getElementById('scanProductBarcodeBtn').addEventListener('click', () => {
    // نلقط كل حاجة كتبها المستخدم في الفورم قبل ما نفتح الكاميرا، عشان
    // لما نرجع بعد المسح نرجّع نفس البيانات بدل ما تضيع (كانت هي المشكلة الأصلية).
    const snapshot = {
      name: document.getElementById('f_name').value,
      barcode: MatgarUtils.normalizeBarcode(document.getElementById('f_barcode').value),
      category: MatgarUtils.categoryForSave(document.getElementById('f_category').value),
      buyPrice: document.getElementById('f_buy').value,
      sellPrice: document.getElementById('f_sell').value,
      qty: document.getElementById('f_qty').value,
      minQty: document.getElementById('f_min').value,
      unit: document.getElementById('f_unit').value,
      supplier: document.getElementById('f_supplier').value,
      expiryDate: document.getElementById('f_expiry').value,
      type: document.getElementById('f_type').value,
      description: document.getElementById('f_description').value,
      sizes: document.getElementById('f_sizes').value,
      modifiers: document.getElementById('f_modifiers').value,
      preparationTime: document.getElementById('f_prep').value,
      kitchenStation: document.getElementById('f_station').value,
      active: document.getElementById('f_active').checked,
      recipe: readRecipeRows()
    };
    openBarcodeScanner(
      value => { snapshot.barcode = value; },
      'مسح باركود الصنف للإضافة',
      () => { openProductForm(p, snapshot); toast('تم التقاط الباركود بنجاح'); }
    );
  });
  document.getElementById('f_category').addEventListener('change', async (e) => {
    // تغيير الفئة لمشروبات/حلويات يشتق النوع منها ما دام النوع على
    // الافتراضي food — وإلا خُتم المشروب «وجبة» عند الحفظ. اختيار
    // صريح آخر (مشروب/حلوى/إضافة) لا يُمس.
    const typeSelect = document.getElementById('f_type');
    if(typeSelect && typeSelect.value === 'food' && e.target.value !== '__new__'){
      const derived = MatgarUtils.menuTypeOf({ category: e.target.value, type: 'food' });
      if(derived === 'drink' || derived === 'dessert') typeSelect.value = derived;
    }
    if(e.target.value === '__new__'){
      const nc = await promptInApp('فئة جديدة', 'اسم الفئة الجديدة:', 'إضافة الفئة');
      if(nc && nc.trim()){
        const name = nc.trim();
        state.categories.push(name);
        // كان الحفظ نارًا ونسيانًا بلا await: فشله يترك الفئة في
        // الذاكرة فقط فتختفي بعد التحديث، والصنف الجاري تحريره يشير
        // لفئة غير موجودة. الفشل الآن يتراجع عن الإضافة ويُعلن صراحة.
        const saved = await save('categories');
        if(!saved){
          state.categories = state.categories.filter(c => c !== name);
          e.target.innerHTML = catOptions(v.category || '') + '<option value="__new__">+ فئة جديدة</option>';
          e.target.value = v.category || '';
          toast('تعذر حفظ الفئة الجديدة — تحقق من الاتصال وحاول مرة أخرى');
          return;
        }
        e.target.innerHTML = catOptions(name) + '<option value="__new__">+ فئة جديدة</option>';
      } else { e.target.value = v.category || ''; }
    }
  });
  document.getElementById('saveProdBtn').addEventListener('click', async () => {
    const saveBtnEarly = document.getElementById('saveProdBtn');
    if(saveBtnEarly.disabled) return; // ضغطتان لا تنشئان صنفين
    saveBtnEarly.disabled = true;
    const errEl = document.getElementById('prodFormError');
    errEl.style.display = 'none';
    const failSave = message => {
      if(message){ errEl.textContent = message; errEl.style.display = 'block'; }
      saveBtnEarly.disabled = false;
    };
    const name = document.getElementById('f_name').value.trim();
    if(!name){ failSave('اكتب اسم الصنف'); return; }
    // تحقق من صحة الأرقام: مفيش أسعار أو كميات سالبة، ومفيش قيم غير رقمية تتسرب
    // دفعة C م-5/م-20: أرقام عربية تُقرأ بقيمتها، والسالب أو
    // غير المقروء يُرفض برسالة لا يُقصّ لصفر بصمت.
    const formNumber = id => {
      const raw = document.getElementById(id).value;
      return String(raw ?? '').trim() === '' ? 0 : MatgarUtils.parseArabicNumber(raw);
    };
    const buyPrice = formNumber('f_buy');
    const sellPrice = formNumber('f_sell');
    const minQty = formNumber('f_min');
    const qty = formNumber('f_qty');
    if(buyPrice === null || buyPrice < 0){ failSave('تكلفة الصنف غير صحيحة — اكتب رقمًا (0 أو أكثر)'); return; }
    if(sellPrice === null || sellPrice < 0){ failSave('سعر البيع غير صحيح — اكتب رقمًا (0 أو أكثر)'); return; }
    if(minQty === null || minQty < 0){ failSave('حد التنبيه غير صحيح — اكتب رقمًا (0 أو أكثر)'); return; }
    if(qty === null || qty < 0){ failSave('الكمية الافتتاحية غير صحيحة — اكتب رقمًا (0 أو أكثر)'); return; }
    const rawRecipe = readRecipeRows();
    const recipeCheck = MatgarUtils.validateRecipeLines(rawRecipe, editing ? p.id : null);
    if(!recipeCheck.valid){ failSave(recipeCheck.errors[0]); return; }
    const recipe = MatgarUtils.normalizeRecipe(rawRecipe, editing ? p.id : null);
    const recipeCost = MatgarUtils.recipeUnitCost(recipe, state.productCosts);
    const effectiveCost = recipe.length ? recipeCost : buyPrice;
    if(sellPrice <= 0){
      if(!await confirmInApp('سعر البيع صفر', 'سعر البيع صفر — الصنف هيتباع مجانًا. متأكد عايز تكمل؟', 'حفظ بسعر صفر')){ failSave(''); return; }
    } else if(sellPrice < effectiveCost){
      if(!await confirmInApp('بيع بخسارة', 'سعر البيع أقل من تكلفة الصنف — هيبقى بيع بخسارة، متأكد عايز تكمل؟', 'حفظ رغم الخسارة')){ failSave(''); return; }
    }
    const data = {
      name,
      deleted: false, // القواعد تشترط deleted is bool عند إنشاء المنتج
      barcode: MatgarUtils.normalizeBarcode(document.getElementById('f_barcode').value),
      category: MatgarUtils.categoryForSave(document.getElementById('f_category').value),
      // لا buyPrice على مستند المنتج: التكلفة في productCosts سرية.
      sellPrice, minQty, recipe,
      // النموذج يحدد سعرًا صريحًا (ولو صفرًا بقرار المدير) فيزيل
      // علم السعر المفقود من استيراد/استرجاع سابق.
      needsPrice: false,
      unit: document.getElementById('f_unit').value,
      supplier: document.getElementById('f_supplier').value.trim(),
      expiryDate: document.getElementById('f_expiry').value || '',
      type: document.getElementById('f_type').value,
      description: document.getElementById('f_description').value.trim().slice(0, 300),
      active: document.getElementById('f_active').checked,
      preparationTime: Math.max(0, parseInt(document.getElementById('f_prep').value, 10) || 0),
      kitchenStation: document.getElementById('f_station').value,
    };
    try {
      data.sizes = parseMenuJson(document.getElementById('f_sizes').value, 'الأحجام', true);
      data.modifiers = parseMenuJson(document.getElementById('f_modifiers').value, 'الإضافات');
    } catch(error) {
      failSave(error.message);
      return;
    }
    // منع تكرار الاسم أو الباركود: صنف نشط آخر بنفس الاسم أو الباركود
    // يُرفض برسالة واضحة، وإن كان في سلة المحذوفات نوجّه للاسترجاع
    // بدل إنشاء مكرر يربك البيع والمسح.
    const dup = MatgarUtils.findDuplicateProduct(state.products, { name: data.name, barcode: data.barcode }, editing ? p.id : null, state.deletedProducts);
    if(dup){
      const trashed = String(dup.field).includes('trash');
      errEl.textContent = trashed
        ? (String(dup.field).startsWith('name') ? 'اسم الصنف ده موجود في سلة المحذوفات — استرجعه من هناك بدل إضافته من جديد.' : 'الباركود ده موجود في سلة المحذوفات — استرجع الصنف من هناك بدل إضافته من جديد.')
        : (dup.field === 'name' ? 'اسم الصنف ده موجود بالفعل — غيّر الاسم أو عدّل الصنف الموجود.' : 'الباركود ده مستخدم في صنف آخر — استخدم باركود مختلف.');
      failSave(errEl.textContent);
      return;
    }
    const saveBtn = document.getElementById('saveProdBtn');
    saveBtn.disabled = true; saveBtn.textContent = 'جاري الحفظ...';
    // التكلفة أولًا في مكانها السري: فشلها يوقف الحفظ قبل لمس
    // المنتج. ح-15: نجاحها مع فشل المنتج كان يترك تكلفة معدّلة
    // تفسد الربح — التكلفة السابقة محفوظة للتراجع عند الفشل.
    const productId = editing ? p.id : uid();
    const previousCost = state.productCosts.find(cost => String(cost.id) === String(productId)) || null;
    data.id = productId;
    try{
      if(db && storageMode === 'firebase'){
        await MatgarCollections.saveProductCost(productId, buyPrice, recipeCost);
      }
      const costById = new Map(state.productCosts.map(cost => [String(cost.id), cost]));
      costById.set(String(productId), { id: productId, buyPrice, recipeCost });
      state.productCosts = [...costById.values()];
      if(!(db && storageMode === 'firebase')) await save('productCosts');
    }catch(costErr){
      console.error('تعذر حفظ تكلفة الصنف:', costErr);
      errEl.textContent = 'تعذر حفظ تكلفة الصنف في مكانها السري — لم يُحفظ الصنف، تحقق من الاتصال وصلاحية المدير.';
      errEl.style.display = 'block';
      saveBtn.disabled = false;
      saveBtn.textContent = editing ? 'حفظ التعديلات' : 'إضافة الصنف';
      return;
    }
    // الاشتراك اللحظي قد استبدل كائنات الحالة أثناء فتح النموذج:
    // الدمج في الكائن الحالي بالمعرّف لا في مرجع قديم يضيع بصمت.
    const currentProduct = editing
      ? (state.products.find(item => String(item.id) === String(p.id)) || p) : null;
    const originalProduct = editing ? { ...currentProduct } : null;
    if(editing){
      Object.assign(currentProduct, data);
      logAudit('تعديل منتج', 'products', { name: currentProduct.name, id: currentProduct.id });
    } else {
      data.openingQty = Math.max(0, qty);
      // في السحابة حركة الرصيد الافتتاحي هي التي ترفع الكمية؛ حفظها
      // أولًا ثم الحركة كان سيضاعفها. محليًا لا معاملة فتبقى كما هي.
      data.qty = (db && storageMode === 'firebase') ? 0 : data.openingQty;
      state.products.push(data);
      logAudit('إضافة منتج', 'products', { name: data.name, id: data.id });
    }
    const openingQty = data.openingQty || 0;
    delete data.openingQty;
    const productsSaved = await save('products');
    if(!productsSaved){
      // ح-15: تراجع التكلفة لما كانت عليه محليًا وسحابيًا.
      state.productCosts = state.productCosts.filter(cost => String(cost.id) !== String(productId));
      if(previousCost) state.productCosts.push(previousCost);
      if(db && storageMode === 'firebase'){
        try{
          await MatgarCollections.saveProductCost(productId,
            previousCost ? previousCost.buyPrice : 0,
            previousCost ? previousCost.recipeCost : 0);
        }catch(_e){ /* التراجع السحابي أفضل جهد؛ الصحة سجلت الفشل الأصلي */ }
      } else {
        await save('productCosts');
      }
      if(editing && originalProduct) Object.assign(currentProduct, originalProduct);
      else {
        state.products = state.products.filter(item => item.id !== data.id);
        state.moves = state.moves.filter(move => move.productId !== data.id || move.reason !== 'رصيد افتتاحي');
      }
      errEl.textContent = 'تعذر حفظ السعر. تحقق من الاتصال وحاول مرة أخرى؛ لم يتم إغلاق النموذج.';
      errEl.style.display = 'block';
      saveBtn.disabled = false;
      saveBtn.textContent = editing ? 'حفظ التعديلات' : 'إضافة الصنف';
      return;
    }
    if(data.supplier && !MatgarUtils.hasSupplierName(state.suppliers, data.supplier)){
      state.suppliers.push(data.supplier);
      if(!await save('suppliers')) toast('تم حفظ الصنف لكن تعذر حفظ المورد في القائمة');
    }
    if(!editing && openingQty > 0){
      // الرصيد الافتتاحي حركة مخزون يدوية صحيحة عبر المستودع — بعد نجاح
      // حفظ المنتج، حتى لا تبقى حركة لمنتج لم يُحفظ. في الوضع المحلي
      // (بلا سحابة) تُحفظ الحركة محليًا كما كانت.
      if(db && storageMode === 'firebase'){
        try{
          const savedMove = await MatgarCollections.createStockMove({ productId: data.id, productName: data.name, type: 'in', qty: openingQty, reason: 'رصيد افتتاحي' });
          data.qty = savedMove.newQty;
          state.moves.unshift(savedMove);
        }catch(moveErr){
          console.error('تعذر حفظ حركة الرصيد الافتتاحي:', moveErr);
          toast('تمت إضافة المنتج، لكن حركة الرصيد الافتتاحي لم تُحفظ');
        }
      } else {
        state.moves.unshift({ id: uid(), date: Date.now(), productId: data.id, productName: data.name, type: 'in', qty: openingQty, reason: 'رصيد افتتاحي' });
        await save('moves');
      }
    }
    closeModal();
    renderProdMgmt(); renderPosChips(); renderPosList(); renderStockView(); renderReports();
  });
  if(editing){
    document.getElementById('delProdBtn').addEventListener('click', async () => {
      if(!await confirmInApp('حذف الصنف', 'نقل هذا الصنف لسلة المحذوفات؟ (تقدر ترجعه تاني في أي وقت)', 'نقل للسلة')) return;
      // الاشتراك اللحظي قد يستبدل كائنات state.products أثناء فتح
      // النموذج، فمرجع p القديم خارج الحالة: حذفه كان ينجح ظاهريًا
      // ثم يعود الصنف بعد إعادة التحميل. نحذف الكائن الحالي بالمعرّف.
      const delBtn = document.getElementById('delProdBtn');
      if(delBtn?.disabled) return;
      const current = state.products.find(x => String(x.id) === String(p.id));
      if(!current){
        toast('الصنف غير موجود في المنيو الحالية — ربما حُذف من جهاز آخر. حدّث الصفحة وحاول مرة أخرى');
        return;
      }
      const previousDeleted = current.deleted;
      const previousDeletedAt = current.deletedAt;
      current.deleted = true;
      current.deletedAt = Date.now();
      if(delBtn){ delBtn.disabled = true; delBtn.textContent = 'جاري النقل لسلة المحذوفات...'; }
      const saved = await save('products');
      if(!saved){
        current.deleted = previousDeleted;
        current.deletedAt = previousDeletedAt;
        if(delBtn){ delBtn.disabled = false; delBtn.textContent = 'نقل لسلة المحذوفات'; }
        toast(`تعذر نقل «${current.name}» لسلة المحذوفات — لم يُحذف. السبب: ${MatgarUtils.describeFirestoreError(lastSaveError)}`);
        return;
      }
      // تحقق قراءة بعد الحفظ (كإثبات حفظ الإعدادات): نجاح الحفظ
      // وحده لا يثبت أن الخادم أبقى الصنف محذوفًا — إن أعادت القراءة
      // الصنف غير محذوف، نتراجع محليًا ونعلن السبب صراحة بدل نجاح
      // وهمي يعود الصنف بعده. تعذّر القراءة نفسها لا يتراجع: الحفظ
      // أقرّه الخادم أصلًا، والاشتراك اللحظي سيعيد الحالة الصحيحة.
      let verifyNote = '';
      if(db && storageMode === 'firebase'){
        let stored = null;
        let verifyError = null;
        try{ stored = await MatgarCollections.getProduct(current.id); }
        catch(e){ verifyError = e; }
        if(!verifyError && (!stored || !MatgarUtils.isDeletedFlag(stored.deleted))){
          current.deleted = previousDeleted;
          current.deletedAt = previousDeletedAt;
          if(delBtn){ delBtn.disabled = false; delBtn.textContent = 'نقل لسلة المحذوفات'; }
          toast(`نُقل «${current.name}» لكن الحذف لم يثبت على الخادم — ما زال في المنيو. السبب: ${stored ? 'الخادم ما زال يعرض الصنف غير محذوف بعد إعادة القراءة' : 'الصنف غير موجود على الخادم بعد الحفظ'} — حدّث الصفحة وحاول مرة أخرى`);
          renderProdMgmt(); renderPosChips(); renderPosList();
          return;
        }
        if(verifyError) verifyNote = ` — لكن تعذّر التأكد من الخادم (${MatgarUtils.describeFirestoreError(verifyError)})، حدّث الصفحة للتأكد`;
      }
      state.products = state.products.filter(x => String(x.id) !== String(current.id));
      state.deletedProducts = [current, ...(state.deletedProducts || []).filter(x => String(x.id) !== String(current.id))];
      invalidateProductIndex();
      logAudit('حذف منتج (نقل لسلة المحذوفات)', 'products', { name: current.name, id: current.id });
      closeModal();
      renderProdMgmt(); renderPosChips(); renderPosList(); renderStockView(); renderReports();
      toast(`تم نقل «${current.name}» لسلة المحذوفات — تقدر ترجعه من زر المحذوفات${verifyNote}`);
    });
  }
}

/* ================= RENDER: STOCK / MOVEMENTS ================= */
let stockMovesShown = 25; // د-3: حركات المخزون تُعرض 25 أولًا ثم المزيد
function renderStockView(){
  const low = MatgarUtils.lowStockProducts(state.products);
  // دفعة 3 (26): تنبيه الصلاحية بقاعدة النشط/المكوّن وتقويم
  // القاهرة — activeProducts() كان يستبعد الخامات المخفية.
  const expiring = MatgarUtils.expiryAlertProducts(state.products).filter(p => { const d = MatgarUtils.daysToExpiry(p.expiryDate); return d !== null && d <= 7; });
  // د-تحسين: تاريخ صلاحية فاسد (نص لا يُحوَّل) كان يمرّ بصمت بلا تنبيه.
  const corruptExpiry = MatgarUtils.expiryAlertProducts(state.products).filter(p => p.expiryDate && MatgarUtils.daysToExpiry(p.expiryDate) === null);
  const banner = document.getElementById('lowStockBanner');
  let bannerHtml = movesRefreshFailed ? '<div class="card" style="background:var(--amber-soft); border-color:var(--line); margin-bottom:8px;">⚠️ تعذر تحديث حركات المخزون من السحابة — المعروض قد يكون قديمًا.</div>' : '';
  if(low.length){
    // لوحة تنبيه المخزون المنخفض (2026-12-21): كل صنف ناقص باسمه
    // والكمية المتبقية وحده — مرتبة بالأقل أولًا (نافد أولًا ثم
    // الأصغر عجزًا) من lowStockProducts، فالمدير يرى ما يطلبه
    // من أول الشاشة بلا بحث في القائمة الكاملة.
    bannerHtml += `<div class="card" style="background:var(--amber-soft); border-color:var(--line); margin-bottom:8px;">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;"><b style="color:var(--amber);">⚠️ تنبيه المخزون:</b><span class="pill pill-bad">${low.length} صنف</span></div>
      ${low.map(p => `
      <div class="row between" style="padding:5px 0; border-bottom:1px solid var(--line-soft); font-size:13.5px;">
        <span>${esc(p.name)}</span>
        <span class="num">المتبقي ${p.servings} ${p.hasRecipe ? 'حصة' : esc(p.unit || '')} · حد التنبيه ${p.minQty} ${p.servings <= 0 ? '<span class="pill pill-bad">نافد</span>' : '<span class="pill pill-warn">منخفض</span>'}</span>
      </div>`).join('')}
    </div>`;
  }
  if(expiring.length){
    bannerHtml += `<div class="card" style="background:var(--danger-soft); border-color:var(--danger-border); margin-bottom:8px;">
      <b style="color:var(--danger);">صلاحية:</b> ${expiring.length} منتج قربت أو انتهت صلاحيته (${expiring.slice(0,3).map(p=>esc(p.name)).join('، ')}${expiring.length>3?'...':''})
    </div>`;
  }
  if(corruptExpiry.length){
    bannerHtml += `<div class="card" style="background:var(--amber-soft); border-color:var(--line); margin-bottom:8px;">
      <b style="color:var(--amber);">⚠️ تاريخ صلاحية غير صالح:</b> ${corruptExpiry.length} منتج (${corruptExpiry.slice(0,3).map(p=>esc(p.name)).join('، ')}${corruptExpiry.length>3?'...':''}) — صحح التاريخ من إدارة المنيو حتى يعمل تنبيه الصلاحية.
    </div>`;
  }
  banner.innerHTML = bannerHtml;
  // الكميات الحالية قبل الحركات وقبل الرجوع المبكر عند غيابها:
  // شاشة بلا حركات كانت تخفي الكميات كلها.
  const stockWrap = document.getElementById('currentStockList');
  if(stockWrap){
    const rows = MatgarUtils.currentStockRows(state.products);
    const statusMeta = { out:['نافد','pill-bad'], low:['منخفض','pill-warn'], ok:['متوفر','pill-ok'] };
    stockWrap.innerHTML = rows.length ? rows.map(row => `
      <div class="period-list-row">
        <span>${esc(row.name)}${row.negative ? ' <span class="pill pill-bad">سالب</span>' : ''}${row.isIngredient ? ' <span class="pill">مكون</span>' : ''}${row.hidden ? ' <span class="pill pill-warn">مخفي</span>' : ''}${row.usedByCount ? `<br><small class="muted">يُستخدم في ${row.usedByCount} صنف</small>` : ''}</span>
        <span class="muted" style="font-size:12px;">حد التنبيه ${row.minQty}</span>
        <strong class="num">${row.qty} ${esc(row.unit)} <span class="pill ${statusMeta[row.status][1]}">${statusMeta[row.status][0]}</span></strong>
      </div>`).join('')
      : '<div class="empty">لا توجد أصناف في المخزون بعد.</div>';
  }
  const wrap = document.getElementById('movesList');
  // د-3: آخر 25 فقط كانت تخفي الباقي بلا وصول — زر «عرض المزيد»
  // يضيف 25 في كل ضغطة حتى نهاية الحركات المحمّلة.
  const recent = state.moves.slice(0, stockMovesShown);
  renderPurchaseOrders();
  renderStockCounts();
  if(recent.length === 0){ wrap.innerHTML = '<div class="empty">لا توجد حركات مخزون بعد.</div>'; return; }
  wrap.innerHTML = recent.map(m => `
    <div class="move-item">
      <div class="top">
        <span>${esc(m.productName)}</span>
        <span class="num" style="color:${m.type==='in'?'var(--primary-dark)':(m.type==='out'?'var(--danger)':'var(--amber)')}">
          ${m.type==='in'?'+':(m.type==='out'?'-':'~')}${m.qty}
        </span>
      </div>
      <div class="muted">${esc(m.reason || '')} · ${fmtDateShort(m.date)}</div>
    </div>
  `).join('') + (MatgarUtils.shouldShowMore(state.moves.length, recent.length)
    ? `<button class="btn btn-ghost btn-block" id="stockMovesMoreBtn" type="button" style="margin-top:6px;">عرض المزيد (متبقي ${state.moves.length - recent.length})</button>` : '');
  document.getElementById('stockMovesMoreBtn')?.addEventListener('click', () => {
    stockMovesShown += 25;
    document.getElementById('movesList')?.classList.add('expanded');
    renderStockView();
  });
}

document.getElementById('openMoveBtn').addEventListener('click', () => {
  openModal(`
    <div class="modal-title">تسجيل حركة مخزون</div>
    <div class="field">
      <label for="m_prod_search">الصنف</label>
      <div style="display:flex;gap:8px;align-items:center;">
        <div style="position:relative;flex:1;">
          <input id="m_prod_search" placeholder="ابحث بالاسم أو الباركود" autocomplete="off" style="width:100%;" data-i18n>
        </div>
        <button class="btn btn-outline barcode-camera-btn" id="scanMoveBarcodeBtn" type="button" aria-label="مسح باركود بالكاميرا" title="مسح باركود بالكاميرا" style="flex:0 0 48px;padding:10px 0;font-size:20px;">📷</button>
      </div>
      <input type="hidden" id="m_prod_id">
      <div id="m_prod_results" class="stack" style="margin-top:6px; max-height:180px; overflow-y:auto;"></div>
    </div>
    <div id="m_move_summary" class="card" style="display:none;margin-bottom:12px;background:var(--primary-soft);border-color:var(--line);"></div>
    <div id="m_recent_moves" class="card" style="display:none;margin-bottom:12px;"></div>
    <div class="field">
      <label for="m_type">نوع الحركة</label>
      <select id="m_type">
        <option value="in">وارد (إضافة للمخزون)</option>
        <option value="out">منصرف (سحب من المخزون)</option>
        <option value="adjust">تسوية جرد (تصحيح الكمية الفعلية)</option>
      </select>
    </div>
    <div class="field" id="m_qty_wrap"><label for="m_qty">الكمية</label><input id="m_qty" type="number" inputmode="decimal" min="0" step="any" placeholder="0"></div>
    <div class="field"><label for="m_reason">السبب / ملاحظة</label><input id="m_reason" placeholder="مثال: توريد من المورد"></div>
    <button class="btn btn-primary btn-block" id="saveMoveBtn">حفظ الحركة</button>
  `);
  const searchInput = document.getElementById('m_prod_search');
  const resultsWrap = document.getElementById('m_prod_results');
  const summaryWrap = document.getElementById('m_move_summary');
  const recentWrap = document.getElementById('m_recent_moves');
  let scannedMoveBarcode = '';
  function refreshMoveDetails(){
    const p = findProduct(document.getElementById('m_prod_id').value);
    if(!p){ summaryWrap.style.display='none'; recentWrap.style.display='none'; return; }
    const type = document.getElementById('m_type').value;
    const value = MatgarUtils.parseArabicNumber(document.getElementById('m_qty').value) || 0;
    // كمية قديمة بلا qty كانت تعرض «الرصيد بعد الحركة: NaN».
    // دفعة 3 (20): رصيد نصي عربي «٥٠» يُقرأ لا يُصفَّر.
    const liveQty = MatgarUtils.parseArabicNumber(p.qty) ?? 0;
    const after = type === 'in' ? liveQty + value : type === 'out' ? Math.max(0, liveQty - value) : value;
    summaryWrap.style.display='block';
    summaryWrap.innerHTML = `<b>ملخص الحركة</b><div class="muted" style="margin-top:4px;">${esc(p.name)} · ${type==='in'?'وارد':type==='out'?'منصرف':'تسوية جرد'} · الكمية: <b>${value}</b> · الرصيد بعد الحركة: <b>${after}</b> ${esc(p.unit||'')}</div>`;
    const recent = state.moves.filter(m => m.productId === p.id).slice(0,5);
    recentWrap.style.display = recent.length ? 'block' : 'none';
    recentWrap.innerHTML = recent.length ? `<b>آخر حركات الصنف</b>${recent.map(m => `<div class="muted" style="padding-top:4px;">${m.type==='in'?'+':m.type==='out'?'-':'~'}${m.qty} · ${fmtDateShort(m.date)} · ${esc(m.reason||'بدون ملاحظة')}</div>`).join('')}` : '';
  }
  document.getElementById('scanMoveBarcodeBtn').addEventListener('click', () => openBarcodeScanner(value => {
    scannedMoveBarcode = String(value || '').trim();
  }, 'مسح باركود الصنف لتسجيل الحركة', () => {
    const value = scannedMoveBarcode;
    closeModal();
    document.getElementById('openMoveBtn').click();
    setTimeout(() => {
      const match = state.products.filter(p => p && !MatgarUtils.isDeletedFlag(p.deleted)).find(p => MatgarUtils.barcodeKey(p.barcode) && MatgarUtils.barcodeKey(p.barcode) === MatgarUtils.barcodeKey(value));
      const nextSearch = document.getElementById('m_prod_search');
      const nextId = document.getElementById('m_prod_id');
      const nextResults = document.getElementById('m_prod_results');
      if(!match){ toast('لا يوجد منتج بهذا الباركود: ' + value); return; }
      nextId.value = match.id;
      nextSearch.value = match.name + ' (باركود: ' + value + ')';
      nextResults.innerHTML = `<div class="prod-item" style="padding:8px 10px;border-color:var(--line);"><div class="name" style="font-size:13px;">${esc(match.name)}</div><div class="sub">تم اختيار الصنف · المتاح: ${match.qty} ${esc(match.unit||'')}</div></div>`;
      barcodeSuccessFeedback(match.name);
      refreshMoveDetails();
    }, 0);
  }));
  function renderMoveResults(term){
    const t = term.trim().toLowerCase();
    if(!t){ resultsWrap.innerHTML = ''; return; }
    const matches = searchProducts(t, 20, { includeHidden: true });
    resultsWrap.innerHTML = matches.map(p => `
      <div class="prod-item" data-pick="${esc(p.id)}" tabindex="0" role="button" aria-label="اختيار ${esc(p.name)}" style="padding:8px 10px;">
        <div><div class="name" style="font-size:13px;">${esc(p.name)}</div><div class="sub">متاح: ${p.qty} ${esc(p.unit||'')}</div></div>
      </div>
    `).join('') || '<div class="empty" style="padding:10px;">لا يوجد نتائج</div>';
  }
  searchInput.addEventListener('input', () => {
    // تعديل نص البحث بعد اختيار صنف يلغي الاختيار — وإلا سُجّلت
    // الحركة لصنف آخر غير المعروض في الخانة.
    document.getElementById('m_prod_id').value = '';
    summaryWrap.style.display = 'none'; recentWrap.style.display = 'none';
  });
  searchInput.addEventListener('input', debounce(() => renderMoveResults(searchInput.value), 120));
  resultsWrap.addEventListener('keydown', e => {
    const pick = e.target.closest('[data-pick]');
    if(pick && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); pick.click(); }
  });
  resultsWrap.addEventListener('click', e => {
    const pick = e.target.closest('[data-pick]');
    if(!pick) return;
    const p = findProduct(pick.getAttribute('data-pick'));
    if(!p) return;
    document.getElementById('m_prod_id').value = p.id;
    searchInput.value = p.name + ' (متاح: ' + p.qty + ')';
    resultsWrap.innerHTML = '';
    refreshMoveDetails();
  });
  const typeSel = document.getElementById('m_type');
  const qtyWrap = document.getElementById('m_qty_wrap');
  function refreshQtyLabel(){
    qtyWrap.querySelector('label').textContent = typeSel.value === 'adjust' ? 'الكمية الفعلية بعد الجرد' : 'الكمية';
  }
  typeSel.addEventListener('change', refreshQtyLabel);
  typeSel.addEventListener('change', refreshMoveDetails);
  document.getElementById('m_qty').addEventListener('input', refreshMoveDetails);
  let moveSaving = false;
  document.getElementById('saveMoveBtn').addEventListener('click', async () => {
    if(moveSaving) return;
    if(!requireCloudForSensitiveWrite()) return;
    const productId = document.getElementById('m_prod_id').value;
    const type = typeSel.value;
    const val = Math.round((MatgarUtils.parseArabicNumber(document.getElementById('m_qty').value) || 0) * 1000000) / 1000000;
    const reason = document.getElementById('m_reason').value.trim();
    if(!productId){ toast('اختر منتج من نتائج البحث'); return; }
    if(isNaN(val) || val < 0 || (type !== 'adjust' && val === 0)){ toast('أدخل كمية أكبر من صفر'); return; }
    moveSaving = true;
    const btn = document.getElementById('saveMoveBtn');
    if(btn){ btn.disabled = true; btn.textContent = 'جاري الحفظ...'; }
    try{
      let productName = '';
      if(db && storageMode === 'firebase'){
        // معاملة ذرية على النموذج الجديد: نقرأ المنتج ونحدّث كميته وننشئ
        // حركة مخزون صحيحة (source: 'manual') — كل ذلك في معاملة واحدة،
        // فحركة يدوية وعملية بيع في نفس اللحظة من جهازين مختلفين لا
        // تمسحان بيانات بعضهما.
        const productsCol = MatgarCollections.collection('products');
        const movesCol = MatgarCollections.collection('stockMoves');
        let newQty = 0, moveQty = val, moveType = type, savedMoveId = '';
        await db.runTransaction(async (tx) => {
          const prodRef = productsCol.doc(productId);
          const prodSnap = await tx.get(prodRef);
          if(!prodSnap.exists) throw new Error('product-not-found');
          const p = prodSnap.data();
          productName = p.name;
          // دفعة 3 (20): رصيد نصي عربي «٥٠» يُقرأ لا يُصفَّر.
          const liveQty = MatgarUtils.parseArabicNumber(p.qty) ?? 0;
          if(type === 'in'){ newQty = liveQty + val; moveQty = val; moveType = 'in'; }
          else if(type === 'out'){
            if(val > liveQty) throw new Error('insufficient-stock:' + liveQty);
            newQty = liveQty - val; moveQty = val; moveType = 'out';
          } else { // adjust: تسوية للكمية الفعلية بعد الجرد
            moveQty = Math.abs(val - liveQty);
            if(moveQty === 0) throw new Error('no-change');
            newQty = val; moveType = val > liveQty ? 'in' : 'out';
          }
          const moveRef = movesCol.doc();
          savedMoveId = moveRef.id;
          tx.update(prodRef, {
            qty: newQty,
            updatedAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedBy: currentUser.id,
            lastStockMoveId: savedMoveId,
            lastSaleId: ''
          });
          tx.set(moveRef, {
            productId, productName: p.name, type: moveType, qty: moveQty,
            reason: reason || (type === 'adjust' ? 'تسوية جرد' : ''),
            saleId: '', source: 'manual', byUserId: currentUser.id,
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          });
        });
        const p = findProduct(productId);
        if(p) p.qty = newQty;
        state.moves.unshift({ id: savedMoveId, date: Date.now(), productId, productName, type: moveType, qty: moveQty, reason: reason || (type === 'adjust' ? 'تسوية جرد' : '') });
      } else {
        const p = findProduct(productId);
        if(!p) throw new Error('product-not-found');
        productName = p.name;
        let moveQty = val;
        // كمية قديمة بلا qty (أو نصية) كانت تُحوَّل إلى NaN هنا.
        // دفعة 3 (20): رصيد نصي عربي «٥٠» يُقرأ لا يُصفَّر.
        const liveQty = MatgarUtils.parseArabicNumber(p.qty) ?? 0;
        if(type === 'in') p.qty = liveQty + val;
        else if(type === 'out'){
          if(val > liveQty) throw new Error('insufficient-stock:' + liveQty);
          p.qty = liveQty - val;
        } else if(type === 'adjust'){
          moveQty = Math.abs(val - liveQty);
          p.qty = val;
        }
        state.moves.unshift({ id: uid(), date: Date.now(), productId:p.id, productName:p.name, type, qty: moveQty, reason: reason || (type==='adjust'?'تسوية جرد':'') });
        if(!await save('products') || !await save('moves')) throw new Error('local-save-failed');
      }
      logAudit('حركة مخزون', 'moves', { productName, type, qty: val, reason });
      closeModal();
      renderStockView(); renderPosList(); renderProdMgmt(); renderReports();
    }catch(e){
      if(String(e.message||'').startsWith('insufficient-stock')){
        toast('الكمية أكبر من المتاح (' + e.message.split(':')[1] + ')');
      } else if(String(e.message||'') === 'no-change'){
        toast('الكمية مطابقة للمخزون الحالي — لا يوجد تغيير');
      } else {
        toast('تعذر حفظ الحركة، تأكد من الاتصال وحاول تاني');
      }
    }finally{
      moveSaving = false;
      if(btn){ btn.disabled = false; btn.textContent = 'حفظ الحركة'; }
    }
  });
});

/* ===== أوامر الشراء والجرد الدوري (مدير فقط) =====
   الشاشة داخل تبويب المكونات (مدير فقط أصلًا)، والبيانات من مجموعات
   لا يقرأها الكاشير. الاستلام والتسوية عبر المستودع بمعاملة واحدة
   وحركات موثقة؛ الوضع المحلي القديم يحاكي نفس المنطق محليًا. */
/* ---------------- أوامر الشراء ---------------- */
function docDateMs(doc){
  return Number(doc?.date || 0)
    || (doc?.createdAt?.toMillis ? doc.createdAt.toMillis() : 0)
    || (doc?.createdAt?.seconds ? doc.createdAt.seconds * 1000 : 0);
}
function supplierNameOf(supplier){
  return typeof supplier === 'string' ? supplier : String(supplier?.name || '');
}
function purchaseStatusPill(status){
  const label = MatgarUtils.PURCHASE_STATUS_LABELS[status] || status;
  const cls = status === 'received' ? 'pill-ok' : status === 'partial' ? 'pill-warn' : '';
  return `<span class="pill ${cls}">${esc(label)}</span>`;
}
function renderPurchaseOrders(){
  const wrap = document.getElementById('purchaseOrdersList');
  if(!wrap) return;
  const orders = state.purchaseOrders || [];
  if(!orders.length){ wrap.innerHTML = '<div class="empty">لا توجد أوامر شراء بعد.</div>'; return; }
  const truncatedNote = state.purchaseOrdersTruncated ? '<div class="muted" style="margin-bottom:8px;">يوجد أوامر شراء أقدم غير محمّلة (يُعرض أحدث 200 فقط).</div>' : '';
  wrap.innerHTML = truncatedNote + (orders.length > 30 ? `<div class="muted" style="margin-bottom:8px;">عرض أحدث 30 أمرًا من ${orders.length} محمّلين.</div>` : '') + orders.slice(0, 30).map(order => {
    const totals = MatgarUtils.purchaseOrderTotals(order);
    return `
    <div class="move-item">
      <div class="top">
        <span>${esc(order.supplierName || 'مورد')} ${purchaseStatusPill(order.status)}</span>
        <span class="num">${money(order.totalCost ?? totals.totalCost)}</span>
      </div>
      <div class="muted">${fmtDateShort(docDateMs(order))} · ${(order.items || []).length} صنف · مستلم ${totals.receivedQty} من ${totals.orderedQty}${order.note ? ' · ' + esc(order.note) : ''}</div>
      <div class="row" style="gap:8px;margin-top:8px;">
        ${order.status !== 'received' ? `<button class="btn btn-primary btn-sm" data-receive-order="${esc(order.id)}" data-i18n>استلام</button>` : ''}
        <button class="btn btn-outline btn-sm" data-edit-order="${esc(order.id)}">عرض / تعديل</button>
      </div>
    </div>`;
  }).join('');
}
/* ---------------- الجرد ---------------- */
function renderStockCounts(){
  const wrap = document.getElementById('stockCountsList');
  if(!wrap) return;
  const counts = state.stockCounts || [];
  if(!counts.length){ wrap.innerHTML = '<div class="empty">لا توجد جلسات جرد بعد.</div>'; return; }
  const truncatedNote = state.stockCountsTruncated ? '<div class="muted" style="margin-bottom:8px;">يوجد جلسات جرد أقدم غير محمّلة (يُعرض أحدث 100 فقط).</div>' : '';
  wrap.innerHTML = truncatedNote + (counts.length > 30 ? `<div class="muted" style="margin-bottom:8px;">عرض أحدث 30 جلسة من ${counts.length} محمّلة.</div>` : '') + counts.slice(0, 30).map(count => {
    const totals = MatgarUtils.stockCountTotals(count.lines || []);
    return `
    <div class="move-item">
      <div class="top">
        <span>جرد ${fmtDateShort(docDateMs(count))} ${count.status === 'confirmed'
          ? '<span class="pill pill-ok">مؤكد ومسوّى</span>'
          : '<span class="pill pill-warn">مسودة</span>'}</span>
        <span class="num">${money(totals.netDiffValue)}</span>
      </div>
      <div class="muted">${totals.countedItems} صنف معدود · ${totals.diffItems} بفرق · عجز ${money(totals.shortageValue)} · زيادة ${money(totals.surplusValue)}${totals.healedNegativeValue > 0 ? ` · تصحيح سالب ${money(totals.healedNegativeValue)}` : ''}${(count.skippedRecipeLines || []).length ? ` · ${count.skippedRecipeLines.length} وصفة أُسقطت` : ''}${count.note ? ' · ' + esc(count.note) : ''}</div>
      <div class="row" style="gap:8px;margin-top:8px;">
        <button class="btn btn-outline btn-sm" data-open-count="${esc(count.id)}">عرض الفروق</button>
        <button class="btn btn-ghost btn-sm" data-download-count="${esc(count.id)}">⬇ شيت الفروق</button>
      </div>
    </div>`;
  }).join('');
}
function upsertById(list, item){
  const index = list.findIndex(entry => String(entry.id) === String(item.id));
  if(index >= 0) list[index] = item; else list.unshift(item);
  return list;
}
function openPurchaseOrderForm(order){
  const editing = !!order;
  const items = editing ? (order.items || []) : [];
  const ingredientOptions = selectedId => {
    // د-5: أصناف الوصفات لا تُشترى مباشرة — تظهر معطّلة مع سببها،
    // فلا يختارها المدير خطأً؛ الخادم يرفضها أيضًا كحارس أخير.
    const options = state.products
      .slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'))
      .map(item => MatgarUtils.hasRecipe(item)
        ? `<option value="${esc(item.id)}" disabled>🚫 ${esc(item.name)} — صنف وصفة، اشترِ مكوناته</option>`
        : `<option value="${esc(item.id)}" ${String(item.id) === String(selectedId) ? 'selected' : ''}>${esc(item.name)} (${esc(item.unit || 'قطعة')} · متاح ${esc(item.qty)})</option>`).join('');
    if(selectedId){
      const selected = state.products.find(item => String(item.id) === String(selectedId));
      if(selected && MatgarUtils.hasRecipe(selected))
        return `<option value="${esc(selectedId)}" selected>🚫 ${esc(selected.name)} — صنف وصفة، احذف السطر واشترِ مكوناته</option>` + options;
      if(!selected)
        return `<option value="${esc(selectedId)}" selected>صنف محذوف/غير متاح — اختر بديلًا أو احذف السطر</option>` + options;
    }
    // سطر قديم بلا productId (أو سطر جديد): بلا خيار افتراضي يظهر
    // أول صنف أبجديًا مختارًا فيُنسَب إليه السطر بصمت عند الحفظ.
    if(!selectedId) return `<option value="" selected>— اختر الصنف —</option>` + options;
    return options;
  };
  const rowHtml = line => `
    <div class="row purchase-row" style="gap:8px;align-items:end;">
      <div class="field" style="flex:2;margin:0;"><label>الصنف / الخامة</label>
        <select class="purchase-product">${ingredientOptions(line?.productId)}</select></div>
      <div class="field" style="flex:1;margin:0;"><label>الكمية</label>
        <input class="purchase-qty" type="number" inputmode="decimal" min="0" step="any" value="${esc(line?.qty ?? '')}"></div>
      <div class="field" style="flex:1;margin:0;"><label>تكلفة الوحدة</label>
        <input class="purchase-cost" type="number" inputmode="decimal" min="0" step="any" value="${esc(line?.unitCost ?? '')}"></div>
      <button class="btn btn-ghost btn-sm purchase-remove" type="button" aria-label="حذف السطر">✕</button>
      ${line?.receivedQty ? `<div class="muted" style="flex-basis:100%;">مستلم منه ${esc(line.receivedQty)} بالفعل</div>` : ''}
    </div>`;
  openModal(`
    <div class="modal-title">${editing ? 'أمر شراء' : 'أمر شراء جديد'}</div>
    <div class="field"><label for="po_supplier">المورد</label>
      <input id="po_supplier" list="poSupplierList" value="${esc(order?.supplierName || '')}" placeholder="اسم المورد">
      <datalist id="poSupplierList">${state.suppliers.map(s => `<option value="${esc(supplierNameOf(s))}">`).join('')}</datalist>
    </div>
    <div id="purchaseRows" class="stack">${items.map(rowHtml).join('')}</div>
    <div class="row between" style="margin:10px 0;align-items:center;">
      <button class="btn btn-outline btn-sm" type="button" id="addPurchaseRowBtn">+ إضافة صنف</button>
      <span class="muted">إجمالي الأمر: <b class="num" id="purchaseTotalLabel">${money(0)}</b></span>
    </div>
    <div class="field-row">
      <div class="field"><label for="po_status">الحالة</label>
        <select id="po_status">
          <option value="draft" ${order?.status !== 'sent' ? 'selected' : ''}>مسودة</option>
          <option value="sent" ${order?.status === 'sent' ? 'selected' : ''}>مُرسل للمورد</option>
        </select>
        <div class="muted" style="font-size:12px;margin-top:4px;">«مستلم جزئيًا/مستلم» تُشتق من الاستلام الفعلي.</div>
      </div>
      <div class="field"><label for="po_note">ملاحظة (اختياري)</label><input id="po_note" value="${esc(order?.note || '')}"></div>
    </div>
    <div id="purchaseFormError" class="login-error" style="display:none;"></div>
    <button class="btn btn-primary btn-block" id="savePurchaseOrderBtn">${editing ? 'حفظ الأمر' : 'إنشاء الأمر'}</button>
  `);
  const rowsWrap = document.getElementById('purchaseRows');
  // م-25: سطور مكررة لنفس الصنف تُدمج قبل الحفظ/المجموع.
  // السطور الخام تُقرأ أولًا للتحقق: الدمج كان يُسقط بصمت سطرًا
  // بلا صنف أو بلا كمية فيُحفظ الأمر ناقصًا.
  const readRawRows = () => [...rowsWrap.querySelectorAll('.purchase-row')].map(row => ({
    productId: row.querySelector('.purchase-product')?.value || '',
    qty: MatgarUtils.parseArabicNumber(row.querySelector('.purchase-qty')?.value),
    unitCost: MatgarUtils.parseArabicNumber(row.querySelector('.purchase-cost')?.value) || 0
  }));
  const readRows = () => MatgarUtils.mergePurchaseLines(readRawRows());
  const refreshTotal = () => {
    document.getElementById('purchaseTotalLabel').textContent =
      money(readRows().reduce((sum, line) => sum + line.qty * line.unitCost, 0));
  };
  rowsWrap.addEventListener('input', refreshTotal);
  rowsWrap.addEventListener('click', e => {
    const remove = e.target.closest('.purchase-remove');
    if(remove){ remove.closest('.purchase-row')?.remove(); refreshTotal(); }
  });
  document.getElementById('addPurchaseRowBtn').addEventListener('click', () => {
    rowsWrap.insertAdjacentHTML('beforeend', rowHtml(null));
    refreshTotal();
  });
  if(!items.length) rowsWrap.insertAdjacentHTML('beforeend', rowHtml(null));
  refreshTotal();
  document.getElementById('savePurchaseOrderBtn').addEventListener('click', async () => {
    const errEl = document.getElementById('purchaseFormError');
    const showError = message => { errEl.textContent = message; errEl.style.display = 'block'; };
    const supplierName = document.getElementById('po_supplier').value.trim();
    if(!supplierName){ showError('اكتب اسم المورد'); return; }
    const rawLines = readRawRows();
    const rowProblems = MatgarUtils.validatePurchaseLines(rawLines, id => findProduct(id)?.name || '');
    if(rowProblems.length){
      showError(rowProblems[0] + (rowProblems.length > 1 ? ` (+${rowProblems.length - 1} سطر آخر)` : ''));
      return;
    }
    const lines = readRows();
    if(!lines.length){ showError('أضف صنفًا واحدًا على الأقل بكمية صحيحة'); return; }
    const btn = document.getElementById('savePurchaseOrderBtn');
    btn.disabled = true; btn.textContent = 'جاري الحفظ...';
    try{
      const payload = {
        id: editing ? order.id : undefined, supplierName,
        // #2: معرّف المورّد بالمطابقة الاسمية الدقيقة حتى يحمل دين
        // الاستلام partyId لا ''؛ وعند التعديل يُحفَظ معرّف الأمر.
        supplierId: (state.suppliers || []).find(s => String(s.name || '').trim() === supplierName)?.id
          || (editing && order.supplierName === supplierName ? (order.supplierId || '') : ''),
        items: lines, status: document.getElementById('po_status').value,
        note: document.getElementById('po_note').value.trim()
      };
      let saved;
      if(db && storageMode === 'firebase'){
        saved = await MatgarCollections.savePurchaseOrder(payload);
      } else {
        const receivedById = new Map(MatgarUtils.mergePurchaseLines(
          editing ? (order.items || []) : [])
          .map(line => [String(line.productId), line.receivedQty]));
        saved = { ...payload, id: payload.id || uid(), date: editing ? (order.date || Date.now()) : Date.now(),
          items: lines.map(line => ({ ...line, name: findProduct(line.productId)?.name || '',
            receivedQty: Math.min(line.qty, receivedById.get(String(line.productId)) || 0) })),
          totalCost: lines.reduce((sum, line) => sum + line.qty * line.unitCost, 0), deleted: false };
        saved.status = MatgarUtils.purchaseOrderTotals(saved).status;
        upsertById(state.purchaseOrders, saved);
        if(!await save('purchaseOrders')) throw new Error('local-save-failed');
      }
      upsertById(state.purchaseOrders, saved);
      if(supplierName && !MatgarUtils.hasSupplierName(state.suppliers, supplierName)){
        state.suppliers.push(supplierName);
        await save('suppliers');
      }
      logAudit(editing ? 'تعديل أمر شراء' : 'إنشاء أمر شراء', 'purchaseOrders',
        { supplierName, totalCost: saved.totalCost, status: saved.status });
      closeModal(); renderStockView();
      toast('تم حفظ أمر الشراء');
    }catch(e){
      showError(e.message || 'تعذر حفظ أمر الشراء');
      btn.disabled = false; btn.textContent = editing ? 'حفظ الأمر' : 'إنشاء الأمر';
    }
  });
}
function openReceivePurchaseOrder(order){
  const remaining = (order.items || [])
    .map(line => ({ ...line, remaining: Math.max(0, (Number(line.qty) || 0) - (Number(line.receivedQty) || 0)) }))
    .filter(line => line.remaining > 0);
  openModal(`
    <div class="modal-title">استلام من ${esc(order.supplierName || 'المورد')}</div>
    <div class="muted" style="margin-bottom:10px;">اكتب المستلم الآن لكل صنف (جزئي أو كامل). الاستلام يزيد المخزون بحركة موثقة ويحدّث تكلفة الصنف السرية لآخر تكلفة استلام.</div>
    <div class="stack">
      ${remaining.map(line => `
        <div class="row" style="gap:8px;align-items:end;">
          <div style="flex:2;"><b>${esc(line.name)}</b><div class="muted">مطلوب ${esc(line.qty)} · مستلم ${esc(line.receivedQty || 0)} · متبقي ${esc(line.remaining)} · تكلفة ${money(line.unitCost)}</div></div>
          <div class="field" style="flex:1;margin:0;"><label>المستلم الآن</label>
            <input class="receive-qty" data-product="${esc(line.productId)}" type="number" inputmode="decimal" min="0" max="${esc(line.remaining)}" step="any" value="${esc(line.remaining)}"></div>
        </div>`).join('') || '<div class="empty">الأمر مستلم بالكامل.</div>'}
    </div>
    <div id="receiveError" class="login-error" style="display:none;margin-top:10px;"></div>
    <button class="btn btn-primary btn-block" id="confirmReceiveBtn" style="margin-top:12px;">تأكيد الاستلام</button>
  `);
  document.getElementById('confirmReceiveBtn').addEventListener('click', async () => {
    const receipts = {};
    document.querySelectorAll('.receive-qty').forEach(input => {
      const qty = MatgarUtils.parseArabicNumber(input.value) || 0;
      if(qty > 0) receipts[input.getAttribute('data-product')] =
        Math.round(((receipts[input.getAttribute('data-product')] || 0) + qty) * 1000000) / 1000000;
    });
    const btn = document.getElementById('confirmReceiveBtn');
    btn.disabled = true; btn.textContent = 'جاري الاستلام...';
    try{
      let result;
      if(db && storageMode === 'firebase'){
        result = await MatgarCollections.receivePurchaseOrder(order.id, receipts);
      } else {
        const applied = MatgarUtils.applyPurchaseReceipt(order, receipts);
        result = { order: applied.order, moves: applied.receivedNow.map(line => {
          const product = findProduct(line.productId);
          if(product) product.qty = (Number(product.qty) || 0) + line.qty;
          const move = { id: uid(), date: Date.now(), productId: line.productId,
            productName: line.name, type: 'in', qty: line.qty,
            reason: `استلام أمر شراء من ${order.supplierName || 'مورد'}` };
          state.moves.unshift(move);
          if(line.unitCost > 0){
            upsertById(state.productCosts, { id: line.productId, buyPrice: line.unitCost });
          }
          return move;
        }) };
        upsertById(state.purchaseOrders, result.order);
        const saved = await Promise.all([save('purchaseOrders'), save('products'), save('moves'), save('productCosts')]);
        if(saved.includes(false)) throw new Error('تعذر حفظ الاستلام محليًا');
      }
      upsertById(state.purchaseOrders, result.order);
      (result.moves || []).forEach(move => {
        const product = findProduct(move.productId);
        if(product && move.newQty !== undefined) product.qty = move.newQty;
        if(move.unitCost > 0){
          upsertById(state.productCosts, { id: move.productId, buyPrice: move.unitCost });
        }
        // المسار المحلي دفع الحركة أصلًا عند بنائها؛ لا تكرار.
        if(!state.moves.some(existing => String(existing.id) === String(move.id))){
          state.moves.unshift(move);
        }
      });
      invalidateProductIndex();
      closeModal(); renderStockView(); renderPosList(); renderProdMgmt();
      toast(`تم الاستلام — حالة الأمر: ${MatgarUtils.PURCHASE_STATUS_LABELS[result.order.status] || result.order.status}`);
    }catch(e){
      const errEl = document.getElementById('receiveError');
      errEl.textContent = e.message || 'تعذر الاستلام';
      errEl.style.display = 'block';
      btn.disabled = false; btn.textContent = 'تأكيد الاستلام';
    }
  });
}
function downloadStockCountSheet(count){
  const bytes = MatgarUtils.buildStyledXlsx(MatgarUtils.stockCountXlsxSheets(count, {
    storeName: state.settings.storeName || 'مطعم وكافيه العشري',
    dateLabel: new Date(docDateMs(count) || Date.now()).toLocaleDateString('ar-EG')
  }));
  downloadXlsxFile(bytes, `تقرير-جرد-${new Date(docDateMs(count) || Date.now()).toISOString().slice(0, 10)}.xlsx`);
  toast('تم تنزيل شيت فروق الجرد');
}
function openStockCountDetail(count){
  const totals = MatgarUtils.stockCountTotals(count.lines || []);
  openModal(`
    <div class="modal-title">جلسة جرد ${fmtDateShort(docDateMs(count))}</div>
    <div class="muted" style="margin-bottom:10px;">${count.status === 'confirmed'
      ? 'مؤكدة ومسوّاة بحركات مخزون موثقة بسبب «جرد».'
      : 'مسودة: الفروق محسوبة ولم تُسوَّ بعد — لا تسوية بلا تأكيدك.'}${count.note ? ' · ' + esc(count.note) : ''}</div>
    <div class="stack" style="max-height:46vh;overflow:auto;">
      ${(count.lines || []).map(line => `
        <div class="rline" style="font-size:13px;">
          <span>${esc(line.name)} <span class="muted">نظام ${esc(line.systemQty)} · فعلي ${esc(line.countedQty)}${line.diff > 0 && Number(line.systemQty) < 0 ? ' · تصحيح رصيد سالب' : ''}</span></span>
          <span class="num" style="color:${line.diff < 0 ? 'var(--danger)' : line.diff > 0 ? 'var(--primary-dark)' : 'inherit'};">${line.diff > 0 ? '+' : ''}${esc(line.diff)} · ${money(line.diffValue)}</span>
        </div>`).join('')}
    </div>
    ${(count.skippedRecipeLines || []).length ? `<div class="card" style="margin:12px 0;background:var(--warn-soft);border-color:var(--warn);">
      <div style="font-size:13px;"><b>أصناف وصفات أُسقطت من الجلسة:</b> ${esc((count.skippedRecipeLines || []).map(item => item.name).join('، '))} — الوصفة لا تُعدّ كمخزون؛ اجرد مكوناتها.</div>
    </div>` : ''}
    <div class="card" style="margin:12px 0;">
      <div class="rline"><span>أصناف بفروق</span><b>${totals.diffItems} من ${totals.countedItems}</b></div>
      <div class="rline"><span>قيمة العجز</span><b class="num">${money(totals.shortageValue)}</b></div>
      <div class="rline"><span>قيمة الزيادة</span><b class="num">${money(totals.surplusValue)}</b></div>
      ${totals.healedNegativeValue > 0 ? `<div class="rline"><span>تصحيح أرصدة سالبة (${totals.healedNegativeItems} صنف)</span><b class="num">${money(totals.healedNegativeValue)}</b></div>` : ''}
      <div class="rline"><span>صافي قيمة الفروق</span><b class="num">${money(totals.netDiffValue)}</b></div>
    </div>
    <div class="row" style="gap:8px;">
      <button class="btn btn-outline" id="downloadCountSheetBtn" style="flex:1;">⬇ شيت الفروق Excel</button>
      ${count.status !== 'confirmed' ? '<button class="btn btn-primary" id="confirmCountBtn" style="flex:1;">تأكيد وتسوية الجرد</button>' : ''}
    </div>
  `);
  document.getElementById('downloadCountSheetBtn').addEventListener('click', () => downloadStockCountSheet(count));
  document.getElementById('confirmCountBtn')?.addEventListener('click', async () => {
    if(!await confirmInApp('تسوية الجرد', `تسوية الجرد الآن؟ ستتعدل كميات ${totals.diffItems} صنف بحركات موثقة بسبب «جرد» ولا يمكن التراجع من هنا.`, 'تسوية الجرد')) return;
    const btn = document.getElementById('confirmCountBtn');
    btn.disabled = true; btn.textContent = 'جاري التسوية...';
    try{
      let result;
      if(db && storageMode === 'firebase'){
        result = await MatgarCollections.confirmStockCount(count.id);
      } else {
        // ح-6: نفس حراس تأكيد السحابة عبر دالة نقية مختبَرة —
        // سطر شبح/مكرر/عدّ غير رقمي لا يُسوّى محليًا بصمت.
        const settlement = MatgarUtils.prepareStockCountSettlement(
          count, [...state.products, ...(state.deletedProducts || [])]);
        result = { count: { ...count, status: 'confirmed', lines: settlement.lines }, moves: [] };
        settlement.moves.forEach(spec => {
          const product = findProduct(spec.productId);
          if(product) product.qty = spec.newQty;
          const move = { id: uid(), date: Date.now(), ...spec };
          state.moves.unshift(move);
          result.moves.push(move);
        });
        upsertById(state.stockCounts, result.count);
        const saved = await Promise.all([save('stockCounts'), save('products'), save('moves')]);
        if(saved.includes(false)) throw new Error('تعذر حفظ تسوية الجرد محليًا');
      }
      upsertById(state.stockCounts, result.count);
      (result.moves || []).forEach(move => {
        const product = findProduct(move.productId);
        if(product && move.newQty !== undefined) product.qty = move.newQty;
        if(db && storageMode === 'firebase') state.moves.unshift(move);
      });
      invalidateProductIndex();
      logAudit('تسوية جرد', 'stockCounts', { diffItems: totals.diffItems, netDiffValue: totals.netDiffValue });
      closeModal(); renderStockView(); renderPosList(); renderProdMgmt();
      toast('تم تأكيد الجرد وتسوية الفروق');
    }catch(e){
      toast(e.message || 'تعذرت تسوية الجرد');
      btn.disabled = false; btn.textContent = 'تأكيد وتسوية الجرد';
    }
  });
}
function openStockCountForm(){
  // دفعة C م-14: أصناف الوصفات لا تُعدّ هي — مكوناتها تُجرد —
  // فلا تزدحم القائمة بصفوف معطلة خردة.
  const products = state.products.slice()
    .filter(product => !MatgarUtils.hasRecipe(product))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'ar'));
  openModal(`
    <div class="modal-title">جلسة جرد جديدة</div>
    <div class="muted" style="margin-bottom:10px;">اكتب العدّ الفعلي للأصناف التي جردتها فقط (اترك الباقي فارغًا لجرد جزئي). تُحفظ مسودة بالفروق أولًا، والتسوية بعد مراجعتك وتأكيدك.</div>
    <div class="search-wrap" style="margin-bottom:10px;">
      <input id="countSearch" placeholder="ابحث عن صنف للعدّ">
      <span class="sic">🔍</span>
    </div>
    <div class="stack" id="countRows" style="max-height:44vh;overflow:auto;">
      ${products.map(product => `
        <div class="row count-row" data-name="${esc(String(product.name || '').toLowerCase())}" style="gap:8px;align-items:end;">
          <div style="flex:2;"><b>${esc(product.name)}</b><div class="muted">نظام ${esc(product.qty)} ${esc(product.unit || '')}</div></div>
          <div class="field" style="flex:1;margin:0;"><label>العدّ الفعلي</label>
            <input class="count-qty" data-product="${esc(product.id)}" type="number" inputmode="decimal" min="0" step="any" placeholder="—"></div>
        </div>`).join('') || '<div class="empty">لا توجد أصناف للجرد.</div>'}
    </div>
    <div class="field" style="margin-top:10px;"><label for="count_note">ملاحظة (اختياري)</label><input id="count_note" placeholder="مثال: جرد آخر الشهر"></div>
    <div id="countFormError" class="login-error" style="display:none;"></div>
    <button class="btn btn-primary btn-block" id="saveStockCountBtn">حفظ مسودة الجرد وعرض الفروق</button>
  `);
  document.getElementById('countSearch').addEventListener('input', e => {
    const term = e.target.value.trim().toLowerCase();
    document.querySelectorAll('#countRows .count-row').forEach(row => {
      row.style.display = !term || row.getAttribute('data-name').includes(term) ? '' : 'none';
    });
  });
  document.getElementById('saveStockCountBtn').addEventListener('click', async () => {
    const counted = {};
    const invalid = [];
    document.querySelectorAll('.count-qty').forEach(input => {
      const raw = String(input.value).trim();
      if(raw === '') return;
      // عيب 31: عدّ غير رقمي ("abc") كان يتصفّر بصمت بـ parseFloat || 0
      // فيُسجَّل countedQty: 0 ويُسوَّى المخزون على صفر؛ يُرفض برسالة
      // تُسمّي الصنف ولا يُحفظ شيء. السالب مرفوض أيضًا.
      const value = MatgarUtils.parseArabicNumber(raw);
      if(value === null || value < 0){
        const product = products.find(p => String(p.id) === input.getAttribute('data-product'));
        invalid.push(product ? product.name : 'صنف');
        return;
      }
      counted[input.getAttribute('data-product')] = value;
    });
    const errEl = document.getElementById('countFormError');
    if(invalid.length){
      errEl.textContent = `العدّ غير صحيح لـ: ${invalid.join('، ')} — اكتب رقمًا صحيحًا (0 أو أكثر)`;
      errEl.style.display = 'block';
      return;
    }
    if(!Object.keys(counted).length){
      errEl.textContent = 'اكتب العدّ الفعلي لصنف واحد على الأقل';
      errEl.style.display = 'block';
      return;
    }
    const btn = document.getElementById('saveStockCountBtn');
    btn.disabled = true; btn.textContent = 'جاري الحفظ...';
    try{
      let saved;
      if(db && storageMode === 'firebase'){
        saved = await MatgarCollections.createStockCount({
          counted, note: document.getElementById('count_note').value.trim()
        });
      } else {
        saved = { id: uid(), date: Date.now(), status: 'draft',
          lines: MatgarUtils.stockCountLines(state.products, counted, state.productCosts),
          skippedRecipeLines: MatgarUtils.stockCountSkippedRecipes(state.products, counted),
          note: document.getElementById('count_note').value.trim(), deleted: false };
        upsertById(state.stockCounts, saved);
        if(!await save('stockCounts')) throw new Error('تعذر حفظ مسودة الجرد محليًا');
      }
      upsertById(state.stockCounts, saved);
      renderStockView();
      // سطور وصفات أُسقطت من الجلسة: تُقال صراحة بأسمائها لا بصمت.
      const skippedCount = (saved.skippedRecipeLines || []).length;
      if(skippedCount){
        toast(`أُسقط ${skippedCount} صنف وصفة من الجرد — اجرد مكوناتها: ${(saved.skippedRecipeLines || []).map(item => item.name).join('، ')}`);
      }
      openStockCountDetail(saved);
    }catch(e){
      errEl.textContent = e.message || 'تعذر حفظ جلسة الجرد';
      errEl.style.display = 'block';
      btn.disabled = false; btn.textContent = 'حفظ مسودة الجرد وعرض الفروق';
    }
  });
}
document.getElementById('openPurchaseOrderBtn')?.addEventListener('click', () => openPurchaseOrderForm(null));
document.getElementById('openStockCountBtn')?.addEventListener('click', openStockCountForm);
document.getElementById('purchaseOrdersList')?.addEventListener('click', e => {
  const receive = e.target.closest('[data-receive-order]');
  const edit = e.target.closest('[data-edit-order]');
  const order = state.purchaseOrders.find(item =>
    String(item.id) === String((receive || edit)?.getAttribute(receive ? 'data-receive-order' : 'data-edit-order')));
  if(!order) return;
  if(receive) openReceivePurchaseOrder(order);
  else openPurchaseOrderForm(order);
});
document.getElementById('stockCountsList')?.addEventListener('click', e => {
  const open = e.target.closest('[data-open-count]');
  const download = e.target.closest('[data-download-count]');
  const count = state.stockCounts.find(item =>
    String(item.id) === String((open || download)?.getAttribute(open ? 'data-open-count' : 'data-download-count')));
  if(!count) return;
  if(download) downloadStockCountSheet(count);
  else openStockCountDetail(count);
});

/* ================= RENDER: REPORTS ================= */
let currentRange = 'today';
let salesHistoryLimit = 50; // سجل الفواتير يعرض 50 أولًا ثم الكل بزر
document.getElementById('rangeChips').addEventListener('click', async e => {
  const chip = e.target.closest('[data-range]');
  if(!chip) return;
  currentRange = chip.getAttribute('data-range');
  salesHistoryLimit = 50;
  document.querySelectorAll('#rangeChips .chip').forEach(c => { c.classList.remove('active'); c.setAttribute('aria-pressed', 'false'); });
  chip.classList.add('active'); chip.setAttribute('aria-pressed', 'true');
  // أي فترة قصّها السقف العددي عند الدخول تُجلب عند الطلب فقط، مع
  // تحذير حصة قبل الجلب الضخم؛ الفترات المكتملة لا تكلّف قراءة واحدة.
  await ensureSalesHistoryForRange(rangeStart(), reportRangeLabel());
  renderReports();
});
function rangeStart(){
  const d = new Date();
  // دفعة 3 (18): «اليوم» بيوم القاهرة لا منتصف ليل الجهاز.
  if(currentRange === 'today'){ return MatgarUtils.cairoDayStartMs(Date.now()); }
  // L4: «آخر 7/30 يومًا» أيام قاهرة كاملة لا طرح 24 ساعة متداول.
  if(currentRange === 'week'){ return MatgarUtils.cairoDayStartMs(Date.now() - 6*24*3600*1000); }
  if(currentRange === 'month'){ return MatgarUtils.cairoDayStartMs(Date.now() - 29*24*3600*1000); }
  return 0;
}
function reportRangeLabel(){
  return ({ today:'اليوم', week:'آخر 7 أيام', month:'آخر 30 يومًا', all:'كل الفترات' })[currentRange] || 'الفترة الحالية';
}
/* ================= بطاقة ملخص اليوم في التقارير (2026-12-21) ================
   بطاقة واحدة في أول شاشة التقارير: مبيعات اليوم وعدد فواتيرها،
   المقارنة بأمس، وأفضل/أقل صنف مبيعًا اليوم (من اللي اتباع فعلًا).
   الأرقام من نفس الحساب النقي storeOverviewSummary — بلا قراءات
   إضافية وبلا تغيير في مسار البيع أو الصلاحيات (مدير فقط، مثل باقي
   التقارير). يوم بلا مبيعات أمس = «بلا بيانات أمس للمقارنة». */
function renderDailySummaryCard(){
  const card = document.getElementById('dailySummaryCard');
  if(!card) return;
  if(!currentUser || currentUser.role !== 'admin'){ card.innerHTML = ''; return; }
  const nowMs = Date.now();
  const summary = MatgarUtils.storeOverviewSummary({
    sales: state.sales, products: state.products, shifts: state.shifts,
    expenses: state.expenses, currentUser, nowMs,
    returnAdjustments: state.returnAdjustments
  });
  const today = summary.today;
  const best = summary.topItems[0] || null;
  const worst = summary.worstItem || null;
  const change = today.changePercent;
  const changeText = change === null || !Number.isFinite(change)
    ? 'بلا بيانات أمس للمقارنة'
    : `${change >= 0 ? 'أعلى' : 'أقل'} من أمس بنسبة ${Math.abs(change).toFixed(1)}٪ · أمس ${money(today.yesterdayTotal)}`;
  const todayStart = MatgarUtils.cairoDayStartMs(nowMs); // بداية يوم القاهرة (المرحلة 3-1)
  // ح-8: سجلات محمّلة بلا تاريخ تجعل الملخص جزئيًا أيضًا — أرقام
  // اليوم لا تضمّها وهي معدودة في قسم «بلا تاريخ» بالتقرير الدوري.
  const partial = !isHistoryCompleteFromMs(todayStart)
    || (summary.undated && summary.undated.totalCount > 0);
  const undatedNote = summary.undated && summary.undated.totalCount > 0
    ? ` · ${summary.undated.totalCount} سجل بلا تاريخ غير محسوب (انظر «بلا تاريخ» في التقرير الدوري)` : '';
  card.innerHTML = `
    <section class="card" style="margin-bottom:12px;border-color:var(--accent);" aria-label="ملخص اليوم">
      <div class="row between" style="gap:10px;flex-wrap:wrap;align-items:center;">
        <div>
          <div class="h2" style="margin:0;">📅 ملخص اليوم ${esc(new Date(nowMs).toLocaleDateString('ar-EG'))}${partial ? ' <span class="pill pill-warn">بيانات جزئية</span>' : ''}</div>
          <div class="muted" style="font-size:13px;margin-top:3px;">${esc(changeText)}${esc(undatedNote)}</div>
        </div>
        <div class="row" style="gap:16px;flex-wrap:wrap;">
          <div><strong class="num" style="font-size:20px;">${money(today.total)}</strong><div class="muted" style="font-size:12px;">مبيعات اليوم</div></div>
          <div><strong class="num" style="font-size:20px;">${today.count}</strong><div class="muted" style="font-size:12px;">فاتورة اليوم</div></div>
        </div>
      </div>
      <div class="row" style="gap:16px;flex-wrap:wrap;margin-top:10px;font-size:13.5px;">
        <span>🏆 أفضل صنف: <strong>${best ? esc(best.name) : '—'}</strong>${best ? ` <span class="num muted">${best.qty} · ${money(best.revenue)}</span>` : ''}</span>
        <span>📉 أقل صنف: <strong>${worst ? esc(worst.name) : '—'}</strong>${worst ? ` <span class="num muted">${worst.qty} · ${money(worst.revenue)}</span>` : ''}</span>
      </div>
    </section>`;
}
function renderReports(){
  renderDailySummaryCard();
  const start = rangeStart();
  // ح-8: تاريخ نصي ISO يُحسب عبر overviewTimestamp لا Number()
  // (كان NaN فيسقط الفاتورة من الفترة بصمت)؛ بلا تاريخ تُستبعد
  // من الفترة وتُعرض في قسم «بلا تاريخ» بالتقرير الدوري.
  const saleTime = s => MatgarUtils.overviewTimestamp(s.date || s.createdAt);
  const sales = (state.sales || []).filter(s => s && saleTime(s) > 0 && saleTime(s) >= start && saleTime(s) <= Date.now() + 300000);
  const activeSales = sales.filter(s => s && MatgarUtils.isActiveSale(s));
  // دفعة 3 (18): أرقام عربية تُقرأ (legacyNum لا Number())، والربح
  // من لقطة saleCosts بفهرس السطر لا من تكلفة اليوم.
  const costSnapshots = MatgarUtils.buildSaleCostSnapshots(state.saleCosts);
  const revenue = activeSales.reduce((s,x)=>s+MatgarUtils.legacyNum(x.total),0);
  const profit = activeSales.reduce((s,x)=> {
    const snapLines = costSnapshots.get(String(x.id || ''));
    const itemsProfit = (Array.isArray(x.items) ? x.items : []).reduce((s2,i,lineIndex)=> s2 + ( (MatgarUtils.legacyNum(i.price ?? i.unitPrice))-MatgarUtils.saleItemUnitCost(i, state.productCosts, MatgarUtils.snapshotLineCost(snapLines, i, lineIndex)))*(MatgarUtils.legacyNum(i.qty)) - (MatgarUtils.legacyNum(i.discount ?? i.lineDiscount)), 0);
    return s + itemsProfit - (MatgarUtils.legacyNum(x.discount)) - (MatgarUtils.legacyNum(x.loyaltyDiscount)) + (MatgarUtils.legacyNum(x.deliveryFee));
  }, 0);
  const periodExpenses = (state.expenses||[]).filter(ex => !MatgarUtils.isDeletedFlag(ex.deleted) && MatgarUtils.overviewTimestamp(ex.date) > 0 && MatgarUtils.overviewTimestamp(ex.date) >= start && MatgarUtils.overviewTimestamp(ex.date) <= Date.now() + 300000).reduce((s,e)=>{ const amount = MatgarUtils.expenseAmount(e.amount); return s + (amount !== null ? amount : 0); },0);
  const netProfit = profit - periodExpenses;
  document.getElementById('statGrid').innerHTML = `
    <div class="stat-box"><div class="v num">${activeSales.length}</div><div class="l">عدد الفواتير</div></div>
    <div class="stat-box"><div class="v num">${money(revenue)}</div><div class="l">إجمالي المبيعات</div></div>
    <div class="stat-box"><div class="v num">${money(profit)}</div><div class="l">هامش الربح (قبل المصروفات)</div></div>
    <div class="stat-box"><div class="v num">${money(periodExpenses)}</div><div class="l" data-i18n>المصروفات</div></div>
    <div class="stat-box"><div class="v num">${money(netProfit)}</div><div class="l">صافي الربح</div></div>
    <div class="stat-box"><div class="v num">${activeProducts().length}</div><div class="l">عدد أصناف المنيو</div></div>
  `;
  const currentShift = currentOpenShift();
  const shiftSummary = document.getElementById('shiftSummary');
  const currentShiftSales = currentShift ? shiftSales(currentShift) : [];
  if(shiftSummary) shiftSummary.innerHTML = currentShift
    ? `<div class="row between"><div><div class="h2" style="margin:0;">الوردية الحالية #${currentShift.shiftNo}</div><div class="muted">بدأت ${fmtDateShort(currentShift.openedAt)} · ${currentShiftSales.length} فاتورة</div></div><strong class="num" style="color:var(--primary);">${money(currentShiftSales.reduce((n,x)=>n+(MatgarUtils.parseArabicNumber(x.total)||0),0))}</strong></div>`
    : `<div class="row between"><div><div class="h2" style="margin:0;">لا توجد وردية مفتوحة</div><div class="muted">افتح وردية من الزر أعلى الصفحة لتتبع النقد والمبيعات.</div></div><button class="btn btn-outline btn-sm" id="openShiftReportBtn">فتح وردية</button></div>`;
  // الزر داخل قالب يُعاد رسمه كل مرة — نربطه بعد الرسم (مثل زر الوردية في الشريط العلوي).
  document.getElementById('openShiftReportBtn')?.addEventListener('click', openShiftManager);
  const periodLabel = document.getElementById('reportPeriodLabel');
  if(periodLabel) periodLabel.textContent = `ملخص ${reportRangeLabel()}${!isHistoryCompleteFromMs(start) ? ' · بيانات جزئية — اضغط شريحة الفترة بالأعلى لجلب باقي الفترة' : ''} · آخر تحديث ${fmtDateShort(Date.now())}`;
  const lowCount = MatgarUtils.lowStockProducts(state.products).length;
  const averageTicket = activeSales.length ? revenue / activeSales.length : 0;
  // توزيع طرق الدفع ينسب كل جزء من الفاتورة المقسّمة لطريقته.
  const payments = ['نقدي','بطاقة','محفظة'].map(method => ({
    method,
    total: activeSales.reduce((sum, s) => sum + MatgarUtils.paymentAmountOf(s, method), 0)
  }));
  const maxPayment = Math.max(1, ...payments.map(item => item.total));
  const now = Date.now();
  const trendDays = Array.from({ length: 7 }, (_, index) => {
    // أيام القاهرة (المرحلة 3-1): منتصف ليل الجهاز كان يقطع يوم
    // القاهرة من منتصفه، وتسمية اليوم بتوقيت القاهرة لا الجهاز.
    const dayStart = MatgarUtils.cairoDayStartMs(now - (6 - index) * 86400000);
    const next = MatgarUtils.cairoNextDayStartMs(dayStart); // ت-15: يوم تقويمي لا +24 ساعة (DST)
    // الاتجاه آخر 7 أيام دائمًا من كل المبيعات المحمّلة، لا من شريحة
    // الفترة — وإلا صار عمود اليوم وحده عند اختيار «اليوم».
    const total = (state.sales || []).filter(s => !MatgarUtils.isReturned(s.returned) && MatgarUtils.overviewTimestamp(s.date || s.createdAt) >= dayStart && MatgarUtils.overviewTimestamp(s.date || s.createdAt) < next).reduce((sum, s) => sum + (MatgarUtils.legacyNum(s.total)), 0);
    return { label: new Date(dayStart).toLocaleDateString('ar-EG', { weekday:'short', timeZone:'Africa/Cairo' }), total };
  });
  const maxTrend = Math.max(1, ...trendDays.map(day => day.total));
  const health = lowCount > 0 ? 'تحتاج متابعة المخزون' : (activeSales.length ? 'الأداء مستقر' : 'بانتظار أول عملية');
  const healthEl = document.getElementById('reportHealthBadge');
  if(healthEl) healthEl.textContent = health;
  const insights = document.getElementById('dashboardInsights');
  if(insights) insights.innerHTML = `
    <div class="insight-card">
      <div class="insight-title">اتجاه المبيعات · آخر 7 أيام</div>
      <div class="row between"><div><div class="insight-kpi num">${money(revenue)}</div><div class="insight-caption">إجمالي الفترة المحددة بالشريحة بالأعلى</div></div><div class="pill pill-ok">متوسط الفاتورة ${money(averageTicket)}</div></div>
      <div class="trend-bars">${trendDays.map(day => `<div class="trend-bar" style="height:${Math.max(8, Math.round(day.total / maxTrend * 100))}%;" title="${esc(day.label)}: ${money(day.total)}"><b class="num">${Math.round(day.total)}</b><span>${esc(day.label)}</span></div>`).join('')}</div>
    </div>
    <div class="insight-card">
      <div class="insight-title">التوصيل في الفترة</div>
      <div class="pay-list">
        <div class="pay-row"><span>طلبات توصيل</span><strong class="num">${activeSales.filter(s => s.restaurantOrder?.orderType === 'delivery' || s.deliveryStatus).length} طلب · رسوم ${money(MatgarUtils.sumMoneyField(activeSales, 'deliveryFee'))}</strong></div>
        ${activeSales.some(s => Number(s.loyaltyDiscount) > 0) ? `<div class="pay-row"><span>خصم نقاط تاريخي</span><strong class="num">${money(MatgarUtils.sumMoneyField(activeSales, 'loyaltyDiscount'))}</strong></div>` : ''}
      </div>
      <hr class="line">
      <div class="insight-title">توزيع طرق الدفع</div>
      <div class="pay-list">${payments.map(item => `<div class="pay-row"><span>${esc(item.method)}</span><div class="pay-track"><div class="pay-fill" style="width:${Math.round(item.total / maxPayment * 100)}%"></div></div><strong class="num">${money(item.total)}</strong></div>`).join('')}</div>
      <hr class="line">
      <div class="row between"><span class="muted">تنبيهات المخزون</span><strong class="num ${lowCount ? 'text-danger' : ''}">${lowCount}</strong></div>
    </div>
  `;
  renderExpensesList();
  const soldMap = {};
  activeSales.forEach(s => (Array.isArray(s.items) ? s.items : []).forEach(i => {
    const name = saleItemName(i);
    const entry = soldMap[name] || (soldMap[name] = { qty: 0, revenue: 0 });
    const qty = Number(i.qty) || 0;
    entry.qty += qty;
    entry.revenue += qty * (Number(i.price ?? i.unitPrice) || 0) - (Number(i.discount ?? i.lineDiscount) || 0);
  }));
  const top = Object.entries(soldMap).sort((a,b)=>b[1].qty-a[1].qty).slice(0,5);
  document.getElementById('topProducts').innerHTML = top.length ? top.map(([name,entry]) => `
    <div class="row between" style="padding:5px 0; border-bottom:1px solid var(--line-soft); font-size:13.5px;">
      <span>${esc(name)}</span><span class="num" style="font-weight:700;">${entry.qty} · ${money(entry.revenue)}</span>
    </div>
  `).join('') : '<div class="empty">لا توجد مبيعات في هذه الفترة.</div>';

  const low = MatgarUtils.lowStockProducts(state.products);
  document.getElementById('lowStockList').innerHTML = low.length ? low.map(p => `
    <div class="row between" style="padding:5px 0; border-bottom:1px solid var(--line-soft); font-size:13.5px;">
      <span>${esc(p.name)}</span><span class="num">${p.servings} ${p.hasRecipe ? 'حصة' : esc(p.unit)} ${p.servings <= 0 ? '<span class="pill pill-bad">نافد</span>' : '<span class="pill pill-warn">منخفض</span>'}</span>
    </div>
  `).join('') + (low.some(p => p.hasRecipe) ? '<div class="muted" style="margin-top:6px;font-size:12px;">حصة = كمية المكونات تكفي لعمل صنف واحد.</div>' : '') : '<div class="empty">لا توجد نواقص حاليًا.</div>';

  const wrapHist = document.getElementById('salesHistory');
  const recentSales = sales.slice(0, salesHistoryLimit);
  wrapHist.innerHTML = recentSales.length ? recentSales.map(s => { const customer = MatgarUtils.deliveryCustomerSummary(s); const isDelivery = MatgarUtils.isDeliverySale(s); return `
    <div class="row between sale-history-row" style="padding:7px 0; border-bottom:1px solid var(--line-soft); font-size:13px;" data-sale="${esc(s.id)}" tabindex="0" role="button" aria-label="عرض تفاصيل فاتورة ${esc(s.invoiceNo ?? '')}">
      <div>
        <div style="font-weight:700;">فاتورة #${esc(s.invoiceNo ?? '—')} ${MatgarUtils.isReturned(s.returned)?'<span class="pill pill-bad">مرتجعة</span>':''}</div>
        <div class="muted">${fmtDateShort(s.date)} · ${esc(s.cashierName||'')}</div>
        ${isDelivery ? `<div class="muted">🚴 ${customer.hasCustomer ? `${esc(customer.name)}${customer.phone ? ` · <span class="num">${esc(customer.phone)}</span>` : ''} · ${esc(customer.address)}` : 'بيانات العميل: بلا بيانات'}</div>` : ''}
      </div>
      <div class="num" style="font-weight:700;">${money(s.total)}</div>
    </div>
  `; }).join('') + (sales.length > salesHistoryLimit ? `<button class="btn btn-ghost btn-block" id="salesHistoryMoreBtn" style="margin-top:6px;">عرض المزيد (متبقي ${sales.length - salesHistoryLimit})</button>` : '') : '<div class="empty">لا توجد فواتير في هذه الفترة.</div>';
  document.getElementById('salesHistoryMoreBtn')?.addEventListener('click', () => { salesHistoryLimit = sales.length; document.getElementById('salesHistory')?.classList.add('expanded'); renderReports(); });
  renderPeriodReport();
  renderMonthlySummaries();
  renderMonthlyBanner();
  renderLedgerCard();
}

/* ---------------- تصدير تقرير الفترة (Excel) ----------------
   نفس أرقام الشاشة المعروضة (الفترة المختارة): ملخص ثم الفواتير ثم
   الأكثر طلبًا ثم المصروفات، في ملف Excel احترافي منسق بأوراق منفصلة. */
async function exportReportsCsv(){
  if(!MatgarUtils.isAdminUser(currentUser)){ toast('تصدير التقرير للمدير فقط'); return; }
  const start = rangeStart();
  // لا تصدير صامت لأرقام ناقصة: أكمل الفترة أولًا أو ألغِ التصدير.
  if(!await ensureSalesHistoryForRange(start, reportRangeLabel())){
    toast('أُلغي تصدير التقرير لأن بيانات الفترة غير مكتملة');
    return;
  }
  // ح-8: تاريخ ISO عبر overviewTimestamp؛ بلا تاريخ خارج الفترة
  // ويُصدَّر في ورقة «بلا تاريخ» أسفل التقرير بدل اختفائه.
  const saleTime = s => MatgarUtils.overviewTimestamp(s.date || s.createdAt);
  const sales = (state.sales || []).filter(s => s && saleTime(s) > 0 && saleTime(s) >= start && saleTime(s) <= Date.now() + 300000);
  const activeSales = sales.filter(s => s && MatgarUtils.isActiveSale(s));
  // دفعة 3 (18): كما في renderReports — legacyNum والربح من لقطة
  // saleCosts بفهرس السطر.
  const costSnapshots = MatgarUtils.buildSaleCostSnapshots(state.saleCosts);
  const revenue = activeSales.reduce((s,x)=>s+MatgarUtils.legacyNum(x.total),0);
  const profit = activeSales.reduce((s,x)=> {
    const snapLines = costSnapshots.get(String(x.id || ''));
    const itemsProfit = (Array.isArray(x.items) ? x.items : []).reduce((s2,i,lineIndex)=> s2 + ( (MatgarUtils.legacyNum(i.price ?? i.unitPrice))-MatgarUtils.saleItemUnitCost(i, state.productCosts, MatgarUtils.snapshotLineCost(snapLines, i, lineIndex)))*(MatgarUtils.legacyNum(i.qty)) - (MatgarUtils.legacyNum(i.discount ?? i.lineDiscount)), 0);
    return s + itemsProfit - (MatgarUtils.legacyNum(x.discount)) - (MatgarUtils.legacyNum(x.loyaltyDiscount)) + (MatgarUtils.legacyNum(x.deliveryFee));
  }, 0);
  const periodExpenses = (state.expenses||[]).filter(ex => !MatgarUtils.isDeletedFlag(ex.deleted) && MatgarUtils.overviewTimestamp(ex.date) > 0 && MatgarUtils.overviewTimestamp(ex.date) >= start && MatgarUtils.overviewTimestamp(ex.date) <= Date.now() + 300000);
  const expensesTotal = periodExpenses.reduce((s,e)=>{ const amount = MatgarUtils.expenseAmount(e.amount); return s + (amount !== null ? amount : 0); },0);
  const undatedSales = (state.sales || []).filter(s => s && MatgarUtils.overviewTimestamp(s.date || s.createdAt) <= 0);
  const undatedExpenses = (state.expenses || []).filter(ex => ex && !MatgarUtils.isDeletedFlag(ex.deleted) && MatgarUtils.overviewTimestamp(ex.date) <= 0);
  const soldMap = {};
  activeSales.forEach(s => (Array.isArray(s.items) ? s.items : []).forEach(i => { if(i) soldMap[saleItemName(i)] = (soldMap[saleItemName(i)]||0) + (Number(i.qty) || 0); }));
  const top = Object.entries(soldMap).sort((a,b)=>b[1]-a[1]).slice(0, 10);
  const header = cells => cells.map(v => ({ v, style: 'header' }));
  const bytes = MatgarUtils.buildStyledXlsx([
    {
      name: 'الملخص', colWidths: [34, 22], freezeRows: 2, printTitleRows: 2,
      rows: [
        [{ v: `تقرير ${state.settings.storeName || 'مطعم وكافيه العشري'}`, style: 'title', span: 2 }],
        [{ v: `${reportRangeLabel()} · تاريخ التصدير ${new Date().toLocaleDateString('ar-EG')}`, style: 'subtitle', span: 2 }],
        [],
        [{ v: 'الملخص', style: 'section', span: 2 }],
        header(['البند', 'القيمة']),
        [{ v: 'عدد الفواتير', style: 'label' }, { v: activeSales.length, style: 'int' }],
        [{ v: 'إجمالي المبيعات', style: 'labelBold' }, { v: revenue, style: 'moneyTotal' }],
        [{ v: 'هامش الربح (قبل المصروفات)', style: 'label' }, { v: profit, style: 'money' }],
        [{ v: 'المصروفات', style: 'label' }, { v: expensesTotal, style: 'money' }],
        [{ v: 'صافي الربح', style: 'labelBold' }, { v: profit - expensesTotal, style: 'moneyTotal' }],
        [{ v: 'رسوم التوصيل', style: 'label' }, { v: MatgarUtils.sumMoneyField(activeSales, 'deliveryFee'), style: 'money' }],
        [{ v: 'خصم نقاط تاريخي', style: 'label' }, { v: MatgarUtils.sumMoneyField(activeSales, 'loyaltyDiscount'), style: 'money' }],
        [],
        [{ v: 'الأكثر طلبًا', style: 'section', span: 2 }],
        header(['الصنف', 'الكمية المباعة']),
        ...top.map(([name, qty]) => [{ v: name, style: 'label' }, { v: qty, style: 'qty' }])
      ]
    },
    {
      name: 'الفواتير', landscape: true, freezeRows: 2, printTitleRows: 2,
      colWidths: [16, 18, 20, 16, 16, 18, 12],
      rows: [
        [{ v: `فواتير ${reportRangeLabel()}`, style: 'title', span: 7 }],
        header(['رقم الفاتورة', 'التاريخ', 'الكاشير', 'طريقة الدفع', 'عدد الأصناف', 'الإجمالي', 'مرتجعة']),
        ...sales.map(s => [
          { v: s.invoiceNo ?? '—', style: 'center' },
          { v: MatgarUtils.overviewTimestamp(s.date || s.createdAt) || 0, style: 'datetime' },
          { v: s.cashierName || '', style: 'text' },
          { v: MatgarUtils.paymentLabel(s, amount => MatgarUtils.formatMoney(amount, state.settings.currency || 'ج.م')), style: 'center' },
          { v: (s.items || []).reduce((n,i)=>n+(Number(i && i.qty)||0),0), style: 'qty' },
          { v: Number(s.total) || 0, style: 'money' },
          { v: MatgarUtils.isReturned(s.returned) ? 'نعم' : 'لا', style: 'center' }
        ])
      ]
    },
    {
      name: 'المصروفات', freezeRows: 2, printTitleRows: 2,
      colWidths: [18, 20, 36, 18],
      rows: [
        [{ v: `مصروفات ${reportRangeLabel()}`, style: 'title', span: 4 }],
        header(['التاريخ', 'الفئة', 'ملاحظة', 'المبلغ']),
        ...periodExpenses.map(e => [
          { v: MatgarUtils.overviewTimestamp(e.date) || 0, style: 'date' },
          { v: e.category || '', style: 'text' },
          { v: e.note || '', style: 'text' },
          { v: Number(e.amount) || 0, style: 'money' }
        ]),
        [{ v: 'الإجمالي', style: 'total' }, '', '', { v: expensesTotal, style: 'moneyTotal' }]
      ]
    },
    // ح-8: ورقة «بلا تاريخ» — سجلات محمّلة بلا تاريخ لم تدخل أي رقم.
    ...((undatedSales.length || undatedExpenses.length) ? [{
      name: 'بلا تاريخ', freezeRows: 2, printTitleRows: 2,
      colWidths: [18, 18, 36, 18],
      rows: [
        [{ v: `سجلات بلا تاريخ — ${reportRangeLabel()}`, style: 'title', span: 4 }],
        [{ v: 'سجلات محمّلة بلا تاريخ قابل للتحويل؛ لم تدخل أي رقم في هذا التقرير', style: 'subtitle', span: 4 }],
        header(['النوع', 'رقم/فئة', 'ملاحظة', 'المبلغ']),
        ...undatedSales.map(s => [
          { v: 'فاتورة', style: 'label' },
          { v: s.invoiceNo ?? '—', style: 'center' },
          { v: MatgarUtils.isReturned(s.returned) ? 'مرتجعة' : '', style: 'text' },
          { v: Number(s.total) || 0, style: 'money' }
        ]),
        ...undatedExpenses.map(e => [
          { v: 'مصروف', style: 'label' },
          { v: e.category || '', style: 'text' },
          { v: e.note || '', style: 'text' },
          { v: Number(e.amount) || 0, style: 'money' }
        ])
      ]
    }] : [])
  ]);
  downloadXlsxFile(bytes, `تقرير-العشري-${currentRange}-${new Date().toISOString().slice(0,10)}.xlsx`);
  toast(`تم تنزيل تقرير ${reportRangeLabel()} (${sales.length} فاتورة)${(undatedSales.length || undatedExpenses.length) ? ` — و${undatedSales.length + undatedExpenses.length} سجل بلا تاريخ في ورقة منفصلة` : ''}`);
}
document.getElementById('exportReportBtn')?.addEventListener('click', () => {
  exportReportsCsv().catch(error => {
    console.error('تعذر تصدير التقرير:', error);
    toast('تعذر تصدير التقرير — راجع البيانات وحاول مرة أخرى');
  });
});
document.getElementById('whatsappDailyBtn')?.addEventListener('click', openWhatsappDailySummary);
document.getElementById('openCustomersBtn')?.addEventListener('click', () => selectView('customers'));

/* ================= تقرير المحل الدوري + الملخص الشهري =================
   للمدير فقط، وشاشة وشيت من حساب نقي واحد (MatgarUtils.storePeriodReport)
   فلا تختلف أرقامهما. الأرشيف محلي فقط: الملخص الشهري يُحفظ أن المدير
   رآه في localStorage، بلا أي كتابة Firestore جديدة. الجزئية لا تُخفى:
   فترة قصّها سقف حماية الحصة تُعلَّم جزئية ويُجلب باقيها عند الطلب مع
   تحذير الحصة، وإن رُفض الجلب يُعلَّم الشيت جزئيًا صراحة بدل إلغائه. */
const MONTHLY_SUMMARY_SEEN_KEY = 'matgar-monthly-summary-seen-v1';
let periodReportDays = 7;
let periodReportMonth = null; // { monthsAgo, key } أو null للتقرير الدوري بالأيام
/* ---------------- التقرير الدوري والملخصات الشهرية ---------------- */
function isHistoryCompleteFromMs(fromMs) {
  if (!COLLECTIONS_BACKEND_ENABLED || !db) return true;
  // الاكتمال فواتير ومصاريف وورديات معًا: مصروفات أقدم من نافذة
  // الدخول كانت تظهر صفرًا في ملخص شهري «مكتمل».
  if (Number(salesHistoryCompleteFromMs || 0) > Number(fromMs)) return false;
  if (expensesHistoryCompleteFromMs === null
    || Number(expensesHistoryCompleteFromMs) > Number(fromMs)) return false;
  if (Number(shiftsHistoryCompleteFromMs || 0) > Number(fromMs)) return false;
  return true;
}
function monthLabel(startMs) {
  return new Date(Number(startMs) || 0).toLocaleDateString('ar-EG', { month: 'long', year: 'numeric' });
}
function clearPeriodChips() {
  document.querySelectorAll('#periodReportChips .chip').forEach(c => { c.classList.remove('active'); c.setAttribute('aria-pressed', 'false'); });
}
function periodReportRange() {
  if (periodReportMonth) {
    const range = MatgarUtils.monthSummaryRange(Date.now(), periodReportMonth.monthsAgo);
    const previous = MatgarUtils.monthSummaryRange(Date.now(), periodReportMonth.monthsAgo + 1);
    return { ...range, previousStartMs: previous.startMs, previousEndMs: previous.endMs, label: monthLabel(range.startMs), key: range.key, mode: 'month' };
  }
  const days = Math.min(60, Math.max(7, Number(periodReportDays) || 7));
  // حدود الفترة بأيام القاهرة (المرحلة 3-1) لا بأيام الجهاز —
  // منتصف ليل جهاز في أمريكا كان يزحزح التقرير يومًا كاملًا.
  const end = MatgarUtils.cairoNextDayStartMs(Date.now());
  const start = MatgarUtils.cairoDayStartMs(end - days * 86400000);
  const previousEnd = start;
  const previousStart = MatgarUtils.cairoDayStartMs(start - days * 86400000);
  return {
    startMs: start, endMs: end, days,
    previousStartMs: previousStart, previousEndMs: previousEnd,
    label: days === 7 ? 'آخر 7 أيام' : days === 14 ? 'آخر 14 يومًا' : days === 30 ? 'آخر 30 يومًا' : `آخر ${days} يومًا`,
    key: `days-${days}`, mode: 'days'
  };
}
// كاش تقارير واحد للشاشة والبانر والملخصات والشيت: الرسم الواحد كان
// يعيد الحساب الكامل خمس مرات؛ البصمة في MatgarUtils تلتقط أي تغيّر.
const periodReportCache = new Map();
function cachedPeriodReport(startMs, endMs, previousStartMs, previousEndMs) {
  return MatgarUtils.storePeriodReportCached(periodReportCache, {
    sales: state.sales, expenses: state.expenses, shifts: state.shifts,
    products: state.products, deletedProducts: state.deletedProducts, productCosts: state.productCosts,
    saleCosts: state.saleCosts,
    returnAdjustments: state.returnAdjustments,
    returnAdjustmentsTruncated: state.returnAdjustmentsTruncated === true,
    returnAdjustmentsTotalKnown: state.returnAdjustmentsTotalKnown || 0,
    startMs, endMs, previousStartMs, previousEndMs
  });
}
function periodReportData(range) {
  const report = cachedPeriodReport(range.startMs, range.endMs, range.previousStartMs, range.previousEndMs);
  const partial = !isHistoryCompleteFromMs(range.startMs);
  const comparisonPartial = !isHistoryCompleteFromMs(range.previousStartMs);
  // ح-8: سجلات بلا تاريخ جزئية من نوع آخر — جلب باقي الفترة لا
  // يصلحها، فتُعلَّم برسالتها الخاصة لا برسالة الجلب.
  const undatedPartial = (report.undated && report.undated.totalCount > 0) || false;
  return { report, range, partial, comparisonPartial, undatedPartial };
}
function formatChangePercent(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return 'لا توجد فترة سابقة للمقارنة';
  const sign = value >= 0 ? 'أعلى' : 'أقل';
  return `${sign} بنسبة ${Math.abs(value).toFixed(1)}٪ عن الفترة السابقة`;
}
function monthlySummarySeen() {
  try { return JSON.parse(localStorage.getItem(MONTHLY_SUMMARY_SEEN_KEY) || '{}'); } catch (_) { return {}; }
}
function markMonthlySummarySeen(key) {
  try {
    const seen = monthlySummarySeen();
    seen[key] = Date.now();
    localStorage.setItem(MONTHLY_SUMMARY_SEEN_KEY, JSON.stringify(seen));
  } catch (_) {}
}
function latestMonthlySummary() {
  const range = MatgarUtils.monthSummaryRange(Date.now(), 1);
  const previous = MatgarUtils.monthSummaryRange(Date.now(), 2);
  const report = cachedPeriodReport(range.startMs, range.endMs, previous.startMs, previous.endMs);
  const hasActivity = report.totals.invoiceCount > 0 || report.totals.expenses > 0 || report.shifts.length > 0;
  // ح-8: سجلات بلا تاريخ تجعل الملخص جزئيًا أيضًا.
  const undatedCount = (report.undated && report.undated.totalCount) || 0;
  // دفعة D: جزئية المقارنة منفصلة عن جزئية الشهر نفسه — الشيت
  // التلقائي كان ينزّل مقارنة ناقصة بلا علامة ولا تأكيد.
  return { range, report, key: range.key, hasActivity, partial: !isHistoryCompleteFromMs(range.startMs) || undatedCount > 0, comparisonPartial: !isHistoryCompleteFromMs(previous.startMs), undatedCount };
}
function monthlySummaryBannerHtml() {
  if (!currentUser || currentUser.role !== 'admin') return '';
  const latest = latestMonthlySummary();
  if (!latest.hasActivity || monthlySummarySeen()[latest.key]) return '';
  return `<div class="card monthly-banner" style="margin-bottom:12px;border-color:var(--accent);">
    <div class="row between" style="gap:10px;flex-wrap:wrap;align-items:center;">
      <div>
        <div class="h2" style="margin:0;">📅 ملخص شهر ${esc(monthLabel(latest.range.startMs))} جاهز</div>
        <div class="muted" style="font-size:13px;margin-top:3px;">إيرادات ${money(latest.report.totals.revenue)} · مصاريف ${money(latest.report.totals.expenses)} · صافي ${money(latest.report.totals.net)} · ${latest.report.totals.invoiceCount} فاتورة${latest.partial ? ' · بيانات جزئية' : ''}${latest.comparisonPartial ? ' · المقارنة بالشهر السابق جزئية' : ''}${latest.undatedCount ? ` · ${latest.undatedCount} سجل بلا تاريخ` : ''}</div>
      </div>
      <div class="row" style="gap:8px;">
        <button class="btn btn-primary btn-sm" data-monthly-open="1">عرض الملخص</button>
        <button class="btn btn-ghost btn-sm" data-monthly-dismiss="${esc(latest.key)}">تم، إخفاء</button>
      </div>
    </div>
  </div>`;
}
function periodItemStatusPill(status) {
  return status === 'hidden' ? '<span class="pill pill-warn">مخفي</span>'
    : status === 'deleted' ? '<span class="pill pill-bad">محذوف</span>'
    : status === 'unknown' ? '<span class="pill">غير موجود في المنيو</span>' : '';
}
function renderPeriodReport() {
  const wrap = document.getElementById('periodReportContent');
  const card = document.getElementById('periodReportCard');
  if (!wrap || !card || !currentUser || currentUser.role !== 'admin') { if (card) card.style.display = 'none'; return; }
  card.style.display = '';
  const { report, range, partial, comparisonPartial, undatedPartial } = periodReportData(periodReportRange());
  // دفعة 5 (ح-1/ح-2/م-1): كشف تدقيق الأسعار والمخزون للمدير في
  // التقرير الدوري — بلا تغيير قواعد (حد Spark موثّق).
  // دفعة 1 (م-3): + مجاميع الورديات المغلقة مقابل إعادة حسابها.
  const salesAudit = MatgarUtils.buildSalesAudit({ sales: state.sales, products: state.products, moves: state.moves, movesLoaded, startMs: range.startMs, endMs: range.endMs, shifts: state.shifts, expenses: state.expenses, returnAdjustments: state.returnAdjustments, returnAdjustmentsTruncated: state.returnAdjustmentsTruncated, salesHistoryCompleteFromMs, expensesHistoryCompleteFromMs });
  // بطاقة التقرير مطوية افتراضيًا في الصفحة: شارة «بلا تاريخ»/القصّ
  // داخلها كانت مدفونة لا يراها المدير حتى يفتحها — تُفتح تلقائيًا
  // عند وجود سجلات بلا تاريخ أو بيانات جزئية أو قيود مقصوصة.
  const needsAttention = undatedPartial || partial
    || (report.returnAdjustments && report.returnAdjustments.truncated === true)
    || (report.invalidExpenses && report.invalidExpenses.count > 0)
    || (report.deletedSales && report.deletedSales.count > 0)
    || salesAudit.total > 0;
  if (needsAttention) card.open = true;
  const totals = report.totals;
  const undated = report.undated || { sales: { count: 0, total: 0, items: [] }, expenses: { count: 0, total: 0, items: [] }, shifts: { count: 0, items: [] }, returnAdjustments: { count: 0, total: 0 }, totalCount: 0 };
  const periodTitle = document.getElementById('periodReportTitle');
  if (periodTitle) periodTitle.textContent = periodReportMonth ? `ملخص شهر ${monthLabel(range.startMs)}` : 'تقرير المحل الدوري';
  const itemRow = item => `
    <div class="period-list-row">
      <span>${esc(item.name)} ${periodItemStatusPill(item.status)}</span>
      <span class="muted" style="font-size:12px;">${esc(item.category || '')}</span>
      <strong class="num">${item.qty} · ${money(item.revenue)}</strong>
    </div>`;
  wrap.innerHTML = `
    ${partial ? `<div class="partial-banner"><b>⚠️ بيانات جزئية:</b> لم تُجلب كل فواتير هذه الفترة بعد بسبب سقف حماية الحصة.
      <button class="btn btn-outline btn-sm" data-period-fetch="1" type="button">جلب باقي الفترة</button></div>` : ''}
    ${undatedPartial ? `<div class="partial-banner"><b>⚠️ سجلات بلا تاريخ (${undated.totalCount}):</b> فواتير ${undated.sales.count} (${money(undated.sales.total)}) · مصروفات ${undated.expenses.count} (${money(undated.expenses.total)}) · ورديات ${undated.shifts.count} — غير محسوبة في أي رقم أعلاه؛ تفصيلها في قسم «بلا تاريخ» أسفل التقرير.</div>` : ''}
    ${(report.returnAdjustments && report.returnAdjustments.truncated) ? `<div class="partial-banner"><b>⚠️ قيود المردود مقصوصة عند سقف القراءة (500):</b> المعروض ${report.returnAdjustments.count} قيد فقط من على الأقل ${report.returnAdjustments.totalKnown} قيد معروف — إجمالي المردود أعلاه ناقص؛ الأقدم غير محمّل.</div>` : ''}
    ${(report.invalidExpenses && report.invalidExpenses.count) ? `<div class="partial-banner"><b>⚠️ مصروفات مستبعدة (${report.invalidExpenses.count}):</b> سالبة أو بلا مبلغ صالح — لم تدخل المصاريف أعلاه؛ صحّح مبالغها من شاشة المصروفات.</div>` : ''}
    ${(report.deletedSales && report.deletedSales.count) ? `<div class="partial-banner"><b>فواتير محذوفة مستبعدة (${report.deletedSales.count} · ${money(report.deletedSales.total)}):</b> محذوفة ناعمًا فلا تدخل الإيراد أعلاه.</div>` : ''}
    <div class="muted" style="margin-bottom:10px;">${esc(range.label)} · من ${esc(new Date(range.startMs).toLocaleDateString('ar-EG'))} إلى ${esc(new Date(range.endMs - 1).toLocaleDateString('ar-EG'))}${partial ? ' · بيانات جزئية' : ''}${undatedPartial ? ' · سجلات بلا تاريخ' : ''}</div>
    <div class="stat-grid period-stats">
      <div class="stat-box"><div class="v num">${money(totals.revenue)}</div><div class="l">إجمالي الإيرادات</div></div>
      <div class="stat-box"><div class="v num">${money(totals.expenses)}</div><div class="l">المصاريف</div></div>
      <div class="stat-box"><div class="v num">${money(totals.net)}</div><div class="l">الصافي (إيرادات − مصاريف)</div></div>
      <div class="stat-box"><div class="v num">${money(totals.netProfit)}</div><div class="l">صافي الربح (هامش − مصاريف)</div></div>
      <div class="stat-box"><div class="v num">${totals.invoiceCount}</div><div class="l">عدد الفواتير · متوسط ${money(totals.averageInvoice)}</div></div>
      <div class="stat-box"><div class="v num">${money(totals.margin)}</div><div class="l">هامش الربح قبل المصاريف</div></div>
      <div class="stat-box"><div class="v num">${totals.returnsCount}</div><div class="l">مرتجعات · ${money(totals.returnsTotal)}</div></div>
      <div class="stat-box"><div class="v num">${money(totals.discountTotal)}</div><div class="l">إجمالي الخصومات</div></div>
      <div class="stat-box"><div class="v num">${money(totals.deliveryFees || 0)}</div><div class="l">رسوم التوصيل · ${totals.deliveryCount || 0} طلب</div></div>
      ${totals.loyaltyDiscountTotal > 0 ? `<div class="stat-box"><div class="v num">${money(totals.loyaltyDiscountTotal)}</div><div class="l">خصم نقاط تاريخي</div></div>` : ''}
    </div>
    ${totals.unknownCostItems ? `<div class="period-note">⚠️ ${totals.unknownCostItems} سطر بيع بلا تكلفة معروفة — هامش الربح وصافي الربح تقديريان حتى تُدخل تكلفة هذه الأصناف.</div>` : ''}
    <div class="card period-panel" style="margin-top:12px;">
      <div class="h2">تدقيق الأسعار والمخزون ${salesAudit.total ? `<span class="pill pill-bad">${salesAudit.total} فرق</span>` : '<span class="pill pill-ok">لا فروق</span>'}</div>
      <div class="muted" style="font-size:13px;margin-bottom:8px;">يقارن أسعار أسطر فواتير الفترة بسعر المنيو الحالي، ويعيد حساب مجموع سلة فوق 12 صنفًا، ويقارن حركات مخزون البيع بأسطر فواتيرها، ويقارن مجاميع الورديات المغلقة بإعادة حسابها من الفواتير، ويعلّم حركات مخزون يتيمة أو شاذة وفواتير بلا وردية أو أصناف. فرق السعر قد يكون تغيّر سعر شرعي بعد البيع — راجع القائمة، لا تعني إدانة. فُحصت ${salesAudit.checkedSales} فاتورة${salesAudit.movesChecked ? '' : ' · حركات المخزون غير محمّلة — افتح شاشة المخزون لتفعيل مقارنتها'}${salesAudit.skippedNoMenu ? ` · ${salesAudit.skippedNoMenu} سطر بلا صنف في المنيو لم يُحكم عليه` : ''}${salesAudit.skippedUnpriceable ? ` · ${salesAudit.skippedUnpriceable} سطر بلا سعر قابل للحكم لم يُحكم عليه` : ''}.</div>
      ${salesAudit.priceDeviations.length ? `<div class="h2" style="font-size:14px;">أسعار دون المنيو (${salesAudit.priceDeviations.length})</div>` + salesAudit.priceDeviations.slice(0, 10).map(f => `
        <div class="period-list-row"><span>فاتورة #${esc(f.invoiceNo ?? '—')} · ${esc(f.name)}</span><span class="muted">سعر المنيو ${money(f.menuPrice)} · بيع ${money(f.linePrice)} × ${f.qty}</span><strong class="num">فرق ${money(f.menuPrice - f.linePrice)}</strong></div>`).join('') : ''}
      ${salesAudit.overTwelve.length ? `<div class="h2" style="font-size:14px;margin-top:10px;">سلال فوق 12 صنفًا بمجموع مخالف للفرعي (${salesAudit.overTwelve.length})</div>` + salesAudit.overTwelve.map(f => `
        <div class="period-list-row"><span>فاتورة #${esc(f.invoiceNo ?? '—')} · ${f.items} صنف</span><span class="muted">مجموع الأسطر ${money(f.itemsSum)}</span><strong class="num">الفرعي ${money(f.subtotal)}</strong></div>`).join('') : ''}
      ${salesAudit.stockMismatches.length ? `<div class="h2" style="font-size:14px;margin-top:10px;">حركات مخزون مخالفة لأسطر فواتيرها (${salesAudit.stockMismatches.length})</div>` + salesAudit.stockMismatches.slice(0, 10).map(f => `
        <div class="period-list-row"><span>فاتورة #${esc(f.invoiceNo ?? '—')} · ${esc(f.name || f.productId)}</span><span class="muted">المفروض خصمه ${f.expected}</span><strong class="num">المخصوم ${f.moved}</strong></div>`).join('') : ''}
      ${salesAudit.shiftTotalMismatches.length ? `<div class="h2" style="font-size:14px;margin-top:10px;">مجاميع ورديات مغلقة مخالفة لإعادة حسابها (${salesAudit.shiftTotalMismatches.length})</div>` + salesAudit.shiftTotalMismatches.slice(0, 10).map(f => `
        <div class="period-list-row"><span>وردية #${esc(f.shiftNo ?? '—')} · ${esc({ cashSales: 'النقدي', totalSales: 'الإجمالي', salesCount: 'عدد الفواتير', expectedCash: 'المتوقع' }[f.field] || f.field)}</span><span class="muted">المخزّن ${money(f.stored)}</span><strong class="num">المحسوب ${money(f.computed)}</strong></div>`).join('') : ''}
      ${salesAudit.orphanMoves.length ? `<div class="h2" style="font-size:14px;margin-top:10px;">حركات مخزون يتيمة أو شاذة (${salesAudit.orphanMoves.length})</div>` + salesAudit.orphanMoves.slice(0, 10).map(f => `
        <div class="period-list-row"><span>${esc(f.name || f.productId)} · ${esc(f.reasons.join('، '))}</span><span class="muted">كمية ${esc(f.qty ?? '—')}</span><strong class="num">فاتورة ${esc(f.saleId || '—')}</strong></div>`).join('') : ''}
      ${salesAudit.incompleteSales.length ? `<div class="h2" style="font-size:14px;margin-top:10px;">فواتير ناقصة المعاملة (${salesAudit.incompleteSales.length})</div>` + salesAudit.incompleteSales.slice(0, 10).map(f => `
        <div class="period-list-row"><span>فاتورة #${esc(f.invoiceNo ?? '—')}</span><span class="muted">${esc(f.reasons.join('، '))} — قد تكون قديمة قبل نظام الورديات، راجعها</span><strong class="num">مراجعة</strong></div>`).join('') : ''}
      ${(salesAudit.priceDeviations.length > 10 || salesAudit.stockMismatches.length > 10 || salesAudit.orphanMoves.length > 10 || salesAudit.incompleteSales.length > 10) ? '<div class="period-note">القائمة تعرض أول 10 من كل نوع.</div>' : ''}
    </div>
    <div class="period-compare">${comparisonPartial ? '⚠️ مقارنة جزئية: الفترة السابقة غير مكتملة التحميل.' : esc(formatChangePercent(report.comparison.revenueChangePercent)) + ` · الإيرادات السابقة ${money(report.comparison.previous.revenue)} · صافي الفترة السابقة ${money(report.comparison.previous.net)}`}</div>
    <div class="period-grid">
      <section class="card period-panel">
        <div class="h2">طرق الدفع</div>
        ${report.payments.length ? report.payments.map(payment => `
          <div class="period-list-row"><span>${esc(payment.method)}</span><span class="muted">${payment.count} فاتورة · ${payment.share.toFixed(1)}٪</span><strong class="num">${money(payment.total)}</strong></div>`).join('') : '<div class="empty">لا توجد مبيعات في هذه الفترة.</div>'}
        <div class="h2" style="margin-top:14px;">المصاريف بالفئة</div>
        ${report.expensesByCategory.length ? report.expensesByCategory.map(entry => `
          <div class="period-list-row"><span>${esc(entry.category)}</span><span class="muted">${entry.count} مصروف</span><strong class="num">${money(entry.total)}</strong></div>`).join('') : '<div class="empty">لا توجد مصروفات في هذه الفترة.</div>'}
      </section>
      <section class="card period-panel">
        <div class="h2">الورديات (${report.shiftTotals.count})</div>
        ${report.shifts.length ? report.shifts.map(shift => `
          <div class="period-list-row">
            <span>وردية #${esc(shift.shiftNo ?? '—')} · ${esc(shift.openedByName || '')}</span>
            <span class="muted">${shift.status === 'open' ? 'مفتوحة' : `فارق ${money(shift.cashDifference || 0)}`}</span>
            <strong class="num">${shift.invoiceCount} فاتورة · ${money(shift.salesTotal)}</strong>
          </div>`).join('') + `<div class="period-note">مجموع مبيعات الورديات المعروضة: ${report.shiftTotals.invoiceCount} فاتورة · ${money(report.shiftTotals.salesTotal)} (مغلقة ${money(report.shiftTotals.closedSalesTotal)} · مفتوحة ${money(report.shiftTotals.openSalesTotal)})</div>`
          + (report.shiftTotals.closedCount ? `<div class="period-note">نقد الورديات المغلقة فقط (لا يقارن بإيراد الفترة): متوقع ${money(report.shiftTotals.expectedCash)} · فعلي ${money(report.shiftTotals.actualCash)} · فارق ${money(report.shiftTotals.cashDifference)}</div>` : '')
          + ((report.returnAdjustments && report.returnAdjustments.count) ? `<div class="period-note">⚠️ قيود مردود ورديات مغلقة في هذه الفترة: ${report.returnAdjustments.count} قيد · ${money(report.returnAdjustments.total)} (نقدي ${money(report.returnAdjustments.cash)}) — مال مُرجع بعد إغلاق ورديته، مسجَّل خارجها لا مخصومًا من الإيراد مرتين.</div>` : '')
          : '<div class="empty">لا توجد ورديات في هذه الفترة.</div>'}
        <div class="period-note">تسوية إيراد الفترة ${money(report.reconciliation.total)} (${report.reconciliation.invoiceCount} فاتورة) = ورديات مغلقة ${money(report.reconciliation.closed.total)} (${report.reconciliation.closed.count}) + ورديات مفتوحة ${money(report.reconciliation.open.total)} (${report.reconciliation.open.count}) + بلا وردية أو غير معروفة ${money(report.reconciliation.unknown.total)} (${report.reconciliation.unknown.count})</div>
      </section>
      <section class="card period-panel">
        <div class="h2">الأصناف الشغالة حلو</div>
        ${report.topItems.length ? report.topItems.map(itemRow).join('') : '<div class="empty">لا توجد مبيعات في هذه الفترة.</div>'}
      </section>
      <section class="card period-panel">
        <div class="h2">الأقل سحبًا</div>
        ${report.slowItems.length ? report.slowItems.map(itemRow).join('') : '<div class="empty">لا توجد أصناف في المنيو.</div>'}
        ${report.zeroSalesCount ? `<div class="period-note">${report.zeroSalesCount} صنف بلا أي مبيعات في هذه الفترة.</div>` : ''}
      </section>
    </div>
    <div class="card period-panel" style="margin-top:12px;">
      <div class="h2">تفصيل كل يوم</div>
      <div class="period-daily">
        ${report.daily.map(day => `
          <div class="period-list-row">
            <span>${esc((() => { const d = new Date(`${day.dateKey}T12:00:00`); return Number.isNaN(d.getTime()) ? day.dateKey : `${d.toLocaleDateString('ar-EG', { weekday: 'long' })} ${day.dateKey}`; })())}</span>
            <span class="muted">${day.invoiceCount} فاتورة${day.returnsCount ? ` · ${day.returnsCount} مرتجعة` : ''}</span>
            <strong class="num">إيراد ${money(day.revenue)} · صافي ${money(day.net)}</strong>
          </div>`).join('')}
      </div>
    </div>
    ${undatedPartial ? `<div class="card period-panel" style="margin-top:12px;">
      <div class="h2">بلا تاريخ — سجلات غير محسوبة في أرقام الفترة</div>
      <div class="muted" style="font-size:13px;margin-bottom:8px;">سجلات محمّلة بلا تاريخ قابل للتحويل. أكمل تواريخها ثم أعد فتح التقرير؛ القائمة الكاملة في ورقة «بلا تاريخ» عند تنزيل الشيت.</div>
      ${undated.sales.items.length ? `<div class="h2" style="font-size:14px;">فواتير (${undated.sales.count} · ${money(undated.sales.total)}${undated.sales.returnsCount ? ` · مرتجعة ${undated.sales.returnsCount}` : ''})</div>` + undated.sales.items.slice(0, 50).map(item => `
        <div class="period-list-row"><span>فاتورة #${esc(item.invoiceNo ?? '—')}${item.returned ? ' <span class="pill pill-bad">مرتجعة</span>' : ''}</span><span class="muted">${esc(item.rawDate || 'بلا تاريخ')}</span><strong class="num">${money(item.total)}</strong></div>`).join('') : ''}
      ${undated.expenses.items.length ? `<div class="h2" style="font-size:14px;margin-top:10px;">مصروفات (${undated.expenses.count} · ${money(undated.expenses.total)})</div>` + undated.expenses.items.slice(0, 50).map(item => `
        <div class="period-list-row"><span>${esc(item.category)}${item.note ? ` · ${esc(item.note)}` : ''}</span><span class="muted">${esc(item.rawDate || 'بلا تاريخ')}</span><strong class="num">${money(item.amount)}</strong></div>`).join('') : ''}
      ${undated.shifts.items.length ? `<div class="h2" style="font-size:14px;margin-top:10px;">ورديات (${undated.shifts.count})</div>` + undated.shifts.items.map(item => `
        <div class="period-list-row"><span>وردية #${esc(item.shiftNo ?? '—')} · ${esc(item.openedByName || '')}</span><span class="muted">${item.status === 'open' ? 'مفتوحة' : 'مغلقة'}</span><strong class="num">بلا تاريخ</strong></div>`).join('') : ''}
      ${undated.returnAdjustments.count ? `<div class="period-note">قيود مردود بلا تاريخ: ${undated.returnAdjustments.count} قيد · ${money(undated.returnAdjustments.total)}</div>` : ''}
      ${(undated.sales.items.length > 50 || undated.expenses.items.length > 50) ? '<div class="period-note">القائمة تعرض أول 50 من كل نوع — الكاملة في ورقة الشيت.</div>' : ''}
    </div>` : ''}`;
}
function renderMonthlySummaries() {
  const wrap = document.getElementById('monthlySummaryList');
  const card = document.getElementById('monthlySummariesCard');
  if (!wrap || !card || !currentUser || currentUser.role !== 'admin') { if (card) card.style.display = 'none'; return; }
  card.style.display = '';
  const months = [1, 2, 3].map(monthsAgo => {
    const range = MatgarUtils.monthSummaryRange(Date.now(), monthsAgo);
    const previous = MatgarUtils.monthSummaryRange(Date.now(), monthsAgo + 1);
    const report = cachedPeriodReport(range.startMs, range.endMs, previous.startMs, previous.endMs);
    const hasActivity = report.totals.invoiceCount > 0 || report.totals.expenses > 0 || report.shifts.length > 0;
    // ح-8: سجلات بلا تاريخ تجعل الشهر جزئيًا أيضًا.
    const undatedCount = (report.undated && report.undated.totalCount) || 0;
    return { monthsAgo, range, report, hasActivity, partial: !isHistoryCompleteFromMs(range.startMs) || undatedCount > 0, undatedCount };
  }).filter(month => month.hasActivity || month.monthsAgo === 1);
  wrap.innerHTML = months.length ? months.map(month => `
    <div class="period-list-row monthly-row">
      <span><b>${esc(monthLabel(month.range.startMs))}</b> ${month.partial ? '<span class="pill pill-warn">بيانات جزئية</span>' : ''}<br>
      <small class="muted">إيرادات ${money(month.report.totals.revenue)} · مصاريف ${money(month.report.totals.expenses)} · صافي ${money(month.report.totals.net)} · ${month.report.totals.invoiceCount} فاتورة · أفضل صنف ${esc(month.report.topItems[0]?.name || '—')}${month.undatedCount ? ` · ${month.undatedCount} سجل بلا تاريخ` : ''}</small></span>
      <span class="row" style="gap:8px;">
        <button class="btn btn-outline btn-sm" data-monthly-open="${esc(month.monthsAgo)}" type="button">عرض</button>
        <button class="btn btn-ghost btn-sm" data-monthly-download="${esc(month.monthsAgo)}" type="button">⬇ الشيت</button>
      </span>
    </div>`).join('') : '<div class="empty">لا توجد بيانات لأي شهر منتهٍ ضمن البيانات المحمّلة بعد.</div>';
}
function renderMonthlyBanner() {
  const wrap = document.getElementById('monthlySummaryBanner');
  if (wrap) wrap.innerHTML = monthlySummaryBannerHtml();
}
async function downloadReportSheet(report, range, label, partial, filenameBase, comparisonPartial = false) {
  // جزئية المقارنة لا تختفي خلف «بيانات مكتملة»: الفترة قد تكتمل
  // والفترة السابقة لا، فيُعلَّم الشيت والملف والتنبيه بذلك صراحة.
  // ح-8: سجلات بلا تاريخ جزئية أيضًا — جلب الفترة لا يصلحها،
  // فتُنزَّل مع ورقة «بلا تاريخ» وتُعلَّم في الشيت والتنبيه.
  const undatedCount = (report.undated && report.undated.totalCount) || 0;
  const anyPartial = partial || comparisonPartial || undatedCount > 0;
  if (anyPartial && !await confirmInApp('بيانات جزئية', partial
    ? 'بيانات هذه الفترة جزئية — لم تُجلب كل فواتيرها بعد. تنزيل الشيت معلَّمًا جزئيًا بوضوح؟'
    : undatedCount > 0
      ? `يوجد ${undatedCount} سجل بلا تاريخ غير محسوب في أرقام التقرير — سيُنزَّل مع ورقة «بلا تاريخ». تنزيل الشيت معلَّمًا جزئيًا بوضوح؟`
      : 'بيانات الفترة مكتملة، لكن المقارنة بالفترة السابقة جزئية — لم تُجلب كل فواتيرها. تنزيل الشيت معلَّمًا بذلك بوضوح؟', 'تنزيل الشيت')) {
    toast('أُلغي تنزيل الشيت — البيانات غير مكتملة');
    return false;
  }
  const sheets = MatgarUtils.periodReportXlsxSheets(report, {
    title: label,
    storeName: state.settings.storeName || 'مطعم وكافيه العشري',
    periodLabel: range.label,
    generatedLabel: new Date().toLocaleDateString('ar-EG'),
    partial,
    comparisonPartial
  });
  downloadXlsxFile(MatgarUtils.buildStyledXlsx(sheets),
    `${filenameBase}-${range.key}${anyPartial ? '-جزئي' : ''}-${new Date().toISOString().slice(0, 10)}.xlsx`);
  toast(`تم تنزيل ${label}${partial ? ' (بيانات جزئية)' : undatedCount > 0 ? ` (بيانات جزئية — ${undatedCount} سجل بلا تاريخ)` : comparisonPartial ? ' (المقارنة جزئية)' : ''}`);
  return true;
}
async function downloadPeriodReportSheet() {
  if (!currentUser || currentUser.role !== 'admin') return;
  const range = periodReportRange();
  await ensureSalesHistoryForRange(range.previousStartMs, range.label);
  const { report, partial, comparisonPartial } = periodReportData(range);
  await downloadReportSheet(report, range, range.mode === 'month' ? `ملخص شهر ${monthLabel(range.startMs)}` : 'تقرير المحل الدوري', partial, range.mode === 'month' ? 'ملخص-شهري' : 'تقرير-المحل-الدوري', comparisonPartial);
}
async function downloadMonthlySummarySheet(monthsAgo) {
  if (!currentUser || currentUser.role !== 'admin') return;
  const range = MatgarUtils.monthSummaryRange(Date.now(), monthsAgo);
  const previous = MatgarUtils.monthSummaryRange(Date.now(), monthsAgo + 1);
  await ensureSalesHistoryForRange(previous.startMs, monthLabel(range.startMs));
  const report = cachedPeriodReport(range.startMs, range.endMs, previous.startMs, previous.endMs);
  const partial = !isHistoryCompleteFromMs(range.startMs);
  const comparisonPartial = !isHistoryCompleteFromMs(previous.startMs);
  await downloadReportSheet(report, { ...range, label: monthLabel(range.startMs) }, `ملخص شهر ${monthLabel(range.startMs)}`, partial, 'ملخص-شهري', comparisonPartial);
}
document.getElementById('periodReportChips')?.addEventListener('click', async e => {
  const chip = e.target.closest('[data-period-days]');
  if (!chip) return;
  periodReportDays = Number(chip.getAttribute('data-period-days')) || 7;
  periodReportMonth = null;
  clearPeriodChips();
  chip.classList.add('active'); chip.setAttribute('aria-pressed', 'true');
  const range = periodReportRange();
  await ensureSalesHistoryForRange(range.previousStartMs, range.label);
  renderPeriodReport();
});
document.getElementById('periodReportCustomBtn')?.addEventListener('click', async () => {
  const input = document.getElementById('periodReportCustomDays');
  const days = Number(input?.value);
  if (!Number.isInteger(days) || days < 7 || days > 60) { toast('أدخل عدد أيام صحيح من 7 إلى 60'); return; }
  periodReportDays = days;
  periodReportMonth = null;
  clearPeriodChips();
  const range = periodReportRange();
  await ensureSalesHistoryForRange(range.previousStartMs, range.label);
  renderPeriodReport();
});
document.getElementById('downloadPeriodReportBtn')?.addEventListener('click', downloadPeriodReportSheet);
document.getElementById('periodReportContent')?.addEventListener('click', async e => {
  const fetchBtn = e.target.closest('[data-period-fetch]');
  if (!fetchBtn) return;
  const range = periodReportRange();
  await ensureSalesHistoryForRange(range.previousStartMs, range.label);
  renderPeriodReport();
});
document.getElementById('monthlySummaryList')?.addEventListener('click', async e => {
  const openBtn = e.target.closest('[data-monthly-open]');
  const downloadBtn = e.target.closest('[data-monthly-download]');
  if (openBtn) {
    periodReportMonth = { monthsAgo: Number(openBtn.getAttribute('data-monthly-open')) || 1 };
    clearPeriodChips();
    const range = periodReportRange();
    await ensureSalesHistoryForRange(range.previousStartMs, range.label);
    markMonthlySummarySeen(range.key);
    renderPeriodReport(); renderMonthlyBanner(); renderMonthlySummaries();
    document.getElementById('periodReportCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (downloadBtn) {
    await downloadMonthlySummarySheet(Number(downloadBtn.getAttribute('data-monthly-download')) || 1);
  }
});
document.getElementById('monthlySummaryBanner')?.addEventListener('click', async e => {
  const openBtn = e.target.closest('[data-monthly-open]');
  const dismissBtn = e.target.closest('[data-monthly-dismiss]');
  if (openBtn) {
    periodReportMonth = { monthsAgo: 1 };
    clearPeriodChips();
    const range = periodReportRange();
    await ensureSalesHistoryForRange(range.previousStartMs, range.label);
    markMonthlySummarySeen(range.key);
    renderPeriodReport(); renderMonthlyBanner(); renderMonthlySummaries();
    document.getElementById('periodReportCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (dismissBtn) {
    markMonthlySummarySeen(dismissBtn.getAttribute('data-monthly-dismiss'));
    renderMonthlyBanner();
  }
});

/* ---------------- المصروفات ---------------- */
const EXPENSE_CATEGORIES = ['إيجار','كهرباء ومياه','رواتب','صيانة','نقل وتوصيل','أخرى'];
function renderExpensesList(){
  const wrap = document.getElementById('expensesList');
  if(!wrap) return;
  const start = rangeStart();
  const list = MatgarUtils.expensesInRange(state.expenses, start, Date.now());
  wrap.innerHTML = list.length ? list.map(e => `
    <div class="row between" style="padding:6px 0; border-bottom:1px solid var(--line-soft); font-size:13px;">
      <div>
        <div style="font-weight:700;">${esc(e.category)} ${e.note ? '· '+esc(e.note) : ''}</div>
        <div class="muted">${fmtDateShort(e.dateMs)}${e.byUserName ? ' · '+esc(e.byUserName) : ''}</div>
      </div>
      <div class="row" style="gap:8px; align-items:center;">
        <div class="num" style="font-weight:700; color:var(--danger);">-${money(e.amount)}</div>
        <button class="rm" data-delexpense="${esc(e.id)}" aria-label="حذف المصروف">✕</button>
      </div>
    </div>
  `).join('') : '<div class="empty">لا توجد مصروفات مسجّلة في هذه الفترة.</div>';
}
document.getElementById('expensesList').addEventListener('click', async e => {
  const del = e.target.closest('[data-delexpense]');
  if(!del) return;
  if(!await confirmInApp('حذف مصروف', 'حذف هذا المصروف نهائيًا؟', 'حذف')) return;
  const id = del.getAttribute('data-delexpense');
  const exp = MatgarUtils.findById(state.expenses, id);
  const previousExpenses = state.expenses;
  state.expenses = (state.expenses||[]).filter(x => !MatgarUtils.sameId(x.id, id));
  if(!await save('expenses')){
    state.expenses = previousExpenses;
    toast('تعذر حذف المصروف — لم يُحذف. تحقق من الاتصال وحاول مرة أخرى');
    renderExpensesList();
    return;
  }
  if(exp) logAudit('حذف مصروف', 'expenses', { category: exp.category, amount: exp.amount });
  renderExpensesList();
  toast('تم حذف المصروف');
});
document.getElementById('addExpenseBtn').addEventListener('click', () => {
  openModal(`
    <div class="modal-title">إضافة مصروف</div>
    <div class="field">
      <label for="ex_category">النوع</label>
      <select id="ex_category">${EXPENSE_CATEGORIES.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>
    </div>
    <div class="field"><label for="ex_amount">المبلغ</label><input type="number" inputmode="decimal" min="0" id="ex_amount" placeholder="0.00"></div>
    <div class="field"><label for="ex_note">ملاحظة (اختياري)</label><input id="ex_note" placeholder="مثال: فاتورة كهرباء شهر 9"></div>
    <button class="btn btn-primary btn-block" id="saveExpenseBtn">حفظ المصروف</button>
  `);
  document.getElementById('saveExpenseBtn').addEventListener('click', async () => {
    if(!requireCloudForSensitiveWrite()) return;
    // أرقام عربية (١٢٥) كانت تُحوَّل NaN فيرفضها النموذج بصمت؛
    // تُقرأ الآن عبر parseArabicNumber.
    const rawAmount = MatgarUtils.parseArabicNumber(document.getElementById('ex_amount').value);
    const amount = rawAmount === null ? 0 : MatgarUtils.roundMoney(rawAmount);
    if(!amount || amount <= 0){ toast('أدخل مبلغ صحيح أكبر من صفر'); return; }
    const category = document.getElementById('ex_category').value;
    const note = document.getElementById('ex_note').value.trim();
    // قفل ضد الضغط المزدوج حتى لا يتكرر المصروف.
    const saveExpenseBtn = document.getElementById('saveExpenseBtn');
    if(saveExpenseBtn.disabled) return;
    saveExpenseBtn.disabled = true;
    const exp = { id: uid(), date: Date.now(), amount, category, note, byUserName: currentUser ? currentUser.name : '', byUserId: currentUser ? String(currentUser.id) : '', shiftId: MatgarUtils.expenseShiftIdFor(state.shifts, currentUser?.id, currentUser?.role), deleted: false };
    state.expenses = [exp, ...(state.expenses||[])];
    const expensesSaved = await save('expenses');
    if(!expensesSaved){
      // لم يُحفَظ — أزل التفاؤلية من القائمة وأبقِ النافذة مفتوحة مع خطأ واضح.
      state.expenses = state.expenses.filter(e => e.id !== exp.id);
      saveExpenseBtn.disabled = false;
      toast('تعذّر حفظ المصروف — تحقق من الاتصال وحاول مرة أخرى');
      return;
    }
    logAudit('إضافة مصروف', 'expenses', { category, amount });
    closeModal();
    renderReports();
  });
});

document.getElementById('salesHistory').addEventListener('click', e => {
  const row = e.target.closest('[data-sale]');
  if(!row) return;
  openSaleDetail(row.getAttribute('data-sale'));
});
document.getElementById('salesHistory').addEventListener('keydown', e => {
  const row = e.target.closest('[data-sale]');
  if(row && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); openSaleDetail(row.getAttribute('data-sale')); }
});
function openSaleDetail(saleId){
  const s = MatgarUtils.findById(state.sales, saleId);
  if(!s) return;
  openModal(`
    <div class="modal-title">فاتورة #${esc(s.invoiceNo ?? '—')} ${MatgarUtils.normalizeReturnedFlag(s)?'<span class="pill pill-bad">مرتجعة</span>':''}</div>
    <div class="receipt card" style="margin-bottom:12px;">
      <div class="muted" style="margin-bottom:4px;">${fmtDateShort(s.date)} · الكاشير: ${esc(s.cashierName||'—')}</div>
      <hr class="line">
      ${(Array.isArray(s.items) ? s.items : []).map(i => `<div class="rline"><span>${esc(saleItemLabel(i))} × ${esc(i.qty)}</span><span class="num">${money(Math.max(0, saleItemPrice(i)*(MatgarUtils.legacyNum(i.qty)) - (MatgarUtils.legacyNum(i.discount ?? i.lineDiscount))))}</span></div>`).join('')}
      <hr class="line">
      <div class="rline"><span>الإجمالي الفرعي</span><span class="num">${money(MatgarUtils.parseArabicNumber(s.subtotal) !== null ? s.subtotal : (Array.isArray(s.items) && s.items.length ? s.items.reduce((sum,i)=>sum+Math.max(0, saleItemPrice(i)*(MatgarUtils.legacyNum(i.qty))-(MatgarUtils.legacyNum(i.discount ?? i.lineDiscount))),0) : s.total))}</span></div>
      ${s.discount ? `<div class="rline"><span>الخصم</span><span class="num">-${money(s.discount)}</span></div>` : ''}
      ${receiptTotalsLines(s, 'rline')}
      ${s.tax ? `<div class="rline"><span>الضريبة</span><span class="num">${money(s.tax)}</span></div>` : ''}
      <div class="rline tot"><span>الإجمالي</span><span class="num">${money(s.total)}</span></div>
      ${receiptCustomerLines(s, 'rline')}
      ${MatgarUtils.paymentPartsOf(s).length > 1 ? `
      <div class="rline"><span>طريقة الدفع</span><span class="num">تقسيم</span></div>
      ${MatgarUtils.paymentPartsOf(s).map(part => `<div class="rline"><span>${esc(part.method)}</span><span class="num">${money(part.amount)}</span></div>`).join('')}
      ${MatgarUtils.paymentCashAmount(s) > 0 ? `<div class="rline"><span>النقدي المستلم</span><span class="num">${money(s.cashReceived ?? s.received)}</span></div>` : ''}` : `
      <div class="rline"><span>طريقة الدفع</span><span class="num">${esc(MatgarUtils.paymentLabel(s))}</span></div>
      <div class="rline"><span>المستلم</span><span class="num">${money(s.received ?? s.total)}</span></div>`}
      <div class="rline"><span>الباقي</span><span class="num">${money(s.change)}</span></div>
    </div>
    <div class="row" style="gap:8px; margin-bottom:10px;"><button class="btn btn-outline" id="reprintSaleBtn" style="flex:1;">🖨️ إعادة طباعة</button>${MatgarUtils.normalizeReturnedFlag(s) ? '' : '<button class="btn btn-danger" id="returnSaleBtn" style="flex:1;">استرجاع الفاتورة</button>'}</div>
    ${MatgarUtils.normalizeReturnedFlag(s) ? '<div class="muted">تم استرجاع هذه الفاتورة بالفعل.</div>' : ''}
  `);
  document.getElementById('reprintSaleBtn').addEventListener('click', () => printSale(s));
  if(!MatgarUtils.normalizeReturnedFlag(s)){
    document.getElementById('returnSaleBtn').addEventListener('click', async () => {
      if(returnInProgress) return;
      if(!requireCloudForSensitiveWrite()) return;
      // ح-10: فاتورة عادت مرتجعة بعد فتح النافذة (جهاز آخر) — لا
      // استرجاع ثانٍ يضاعف المخزون؛ المسار المحلي بلا فحص خادم.
      if(MatgarUtils.normalizeReturnedFlag(s)){
        toast('الفاتورة دي اتسترجعت بالفعل');
        closeModal();
        renderReports();
        return;
      }
      // ح-3: تحذير لحظة الاسترجاع إن كانت وردية الفاتورة مغلقة —
      // المال لا يعود لمجاميعها المغلقة بل يُسجَّل قيد مردود خارجها.
      const saleShift = (state.shifts || []).find(sh => String(sh && sh.id || '') === String(s.shiftId || ''));
      const shiftClosed = !!(saleShift && saleShift.status && saleShift.status !== 'open');
      const shiftUnknown = !saleShift && s.shiftId !== undefined && s.shiftId !== null && String(s.shiftId).trim() !== '';
      const returnWarning = shiftClosed
        ? '\n\n⚠️ وردية الفاتورة مغلقة — المبلغ المُرجع سيظهر في التقارير كمردود، ولن يغيّر مجاميع الوردية المغلقة.'
        : (shiftUnknown ? '\n\n⚠️ وردية الفاتورة غير ظاهرة هنا — إن كانت مغلقة سيظهر المبلغ المُرجع في التقارير كمردود.' : '');
      if(!await confirmInApp('إرجاع فاتورة', 'سيتم إرجاع كل الأصناف للمخزون وتعليم الفاتورة كمرتجعة. متأكد؟' + returnWarning, 'إرجاع الفاتورة')) return;
      returnInProgress = true;
      const btn = document.getElementById('returnSaleBtn');
      if(btn){ btn.disabled = true; btn.textContent = 'جاري الاسترجاع...'; }
      try{
        if(COLLECTIONS_BACKEND_ENABLED){
          // مهلة صريحة كما في البيع: وعد عالق كان يجمّد الاسترجاع،
          // وإعادة المحاولة بنفس requestId آمنة لا تكرر الإرجاع.
          const requestId = await MatgarUtils.withTimeout(MatgarCollections.createReturnRequest({
            cashierId: currentUser.id,
            saleId: s.id,
            items: (Array.isArray(s.items) ? s.items : []).map(item => ({ productId: item.productId, qty: item.qty }))
          }, `return_${s.id}`),
          MatgarUtils.OPERATION_TIMEOUT_MS, 'انتهت مهلة إنشاء طلب الاسترجاع — تحقق من الاتصال وحاول مرة أخرى');
          const returnResult = await MatgarUtils.withTimeout(MatgarCollections.processReturnRequest(requestId),
            MatgarUtils.OPERATION_TIMEOUT_MS, 'انتهت مهلة تنفيذ الاسترجاع — تحقق من الاتصال وحاول مرة أخرى، لن يتكرر الإرجاع');
          // ح-10: إعادة استرجاع مكتمل (أعيد الطلب بعد إتمامه) — الخادم
          // أعاده بلا تغيير؛ لا مخزون ولا حركات ولا قيد مردود ثانية.
          const replayedReturn = !!(returnResult && returnResult.alreadyCompleted);
          customersLoadedAt = 0; // مجاميع العميل تغيرت، لا تعرض نسخة قديمة
          if(replayedReturn){
            s.returned = true;
            s.returnedAt = s.returnedAt || Date.now();
            toast('الفاتورة دي اتسترجعت بالفعل — لم تتغير الكميات');
          } else {
          // تحديث محلي فوري بدل إعادة تحميل المتجر كله بعد كل استرجاع:
          // الفاتورة مرتجعة، الكميات رجعت، وحركات الدخول ظاهرة في
          // المخزون. اشتراك المنتجات/المبيعات يؤكد نفس الحالة من الخادم.
          s.returned = true;
          s.returnedAt = Date.now();
          const returnedByProduct = returnGroupsOf(s.items);
          returnedByProduct.forEach((group, productId) => {
            const p = findProduct(productId);
            if(p) p.qty = Number(p.qty || 0) + group.qty;
            state.moves.unshift({ id: uid(), date: Date.now(), productId, productName: group.name, type:'in', qty: group.qty, reason:'استرجاع فاتورة #'+s.invoiceNo });
          });
          // ح-3: قيد مردود محلي فوري حتى يظهر في التقرير قبل وصول
          // الاشتراك — نفس مبالغ المعاملة (البطاقة = الإجمالي − النقدي).
          if(returnResult && returnResult.adjustmentRecorded){
            const adjCash = MatgarUtils.paymentCashAmount(s);
            const adjTotal = Number(s.total) || 0;
            state.returnAdjustments = [{
              id: `${s.id}_return`, saleId: s.id, invoiceNo: s.invoiceNo,
              originalShiftId: s.shiftId ?? '',
              shiftNo: saleShift ? (saleShift.shiftNo ?? null) : null,
              total: adjTotal, cash: adjCash, card: adjTotal - adjCash,
              wallet: MatgarUtils.paymentAmountOf(s, 'محفظة'),
              deliveryFee: Number(s.deliveryFee) || 0, salesCountDelta: -1,
              cashierId: String(s.cashierId || ''), returnedBy: currentUser.id,
              status: 'recorded', createdAt: Date.now(), date: Date.now()
            }, ...(state.returnAdjustments || [])];
          }
          // د-16: نجاح الاسترجاع يُعلَن دائمًا بمقداره — كان صامتًا
          // حين لا يُسجَّل قيد مردود.
          const restoredQty = [...returnGroupsOf(s.items).values()].reduce((n, g) => n + (Number(g.qty) || 0), 0);
          toast(MatgarUtils.returnResultMessage({ ok: true, restoredQty, total: Number(s.total) || 0 }));
          invalidateProductIndex();
          }
        } else {
          returnGroupsOf(s.items).forEach((group, productId) => {
            const p = findProduct(productId);
            if(p){
              p.qty = Math.round((Number(p.qty || 0) + group.qty) * 1000000) / 1000000;
              state.moves.unshift({ id: uid(), date: Date.now(), productId:p.id, productName:p.name, type:'in', qty:group.qty, reason:'مرتجع فاتورة #'+s.invoiceNo });
            }
          });
          s.returned = true;
          // دفعة D: قيد مردود في الحالة المحلية أيضًا حتى يظهر
          // في التقرير — المسار المحلي كان يفقده كليًا.
          state.returnAdjustments = [{
            id: `${s.id}_return`, saleId: s.id, invoiceNo: s.invoiceNo,
            originalShiftId: s.shiftId ?? '',
            shiftNo: saleShift ? (saleShift.shiftNo ?? null) : null,
            total: Number(s.total) || 0,
            cash: MatgarUtils.paymentCashAmount(s),
            card: (Number(s.total) || 0) - MatgarUtils.paymentCashAmount(s),
            wallet: MatgarUtils.paymentAmountOf(s, 'محفظة'),
            deliveryFee: Number(s.deliveryFee) || 0, salesCountDelta: -1,
            cashierId: String(s.cashierId || ''), returnedBy: currentUser.id,
            status: 'recorded', createdAt: Date.now(), date: Date.now()
          }, ...(state.returnAdjustments || [])];
          await save('products'); await save('moves'); await save('sales');
          // د-16: نجاح الاسترجاع يُعلَن في المسار المحلي أيضًا.
          toast(MatgarUtils.returnResultMessage({ ok: true, restoredQty: [...returnGroupsOf(s.items).values()].reduce((n, g) => n + (Number(g.qty) || 0), 0), total: Number(s.total) || 0 }));
        }
        // معاملة الاسترجاع في النموذج الجديد تسجّل القيد بنفسها؛ التسجيل
        // هنا للمسار المحلي فقط حتى لا يتكرر القيد في السجل.
        if(!COLLECTIONS_BACKEND_ENABLED) logAudit('استرجاع فاتورة', 'sales', { invoiceNo: s.invoiceNo, total: s.total });
        closeModal();
        renderStockView(); renderPosList(); renderProdMgmt(); renderReports();
      }catch(e){
        // ح-10: كود موحّد مع المستودع (code أو رسالة) — قبل التوحيد
        // كان الفرع ميتًا لأن المستودع يرمي الرسالة العربية وحدها.
        if(MatgarUtils.isAlreadyReturnedError(e)){
          // الخادم يقول مرتجعة: زامِن الحالة المحلية فلا يبقى الزر.
          s.returned = true;
          toast('الفاتورة دي اتسترجعت بالفعل من جهاز تاني');
          closeModal();
          renderReports();
        } else {
          // دفعة 3 (11): السبب المحدد لا رسالة عامة — فشل بلا سبب
          // كان يخفي مرتجع عربي/كسري من غير تفسير.
          toast('تعذر استرجاع الفاتورة: ' + (MatgarUtils.describeFirestoreError(e) || e.message || 'تأكد من الاتصال وحاول تاني'));
        }
      }finally{
        returnInProgress = false;
      }
    });
  }
}

/* ================= RESTAURANT OPERATIONS ================= */
// فواتير شاشات التشغيل (مطبخ/طاولات/توصيل): طلبات كل الموظفين
// المفتوحة (operationalSales) مدموجة مع مبيعاتي بلا تكرار،
// التشغيلية أولًا لحالة أحدث. التقارير/الوردية/الفواتير تبقى
// على state.sales وحدها — طلب زميل لا يدخل حسابي.
function operationalSalesList(){
  return MatgarUtils.mergeSalesById(state.operationalSales, state.sales || []);
}
const KITCHEN_STATUS = {
  new: {label:'جديد', next:'preparing', nextLabel:'بدء التحضير'},
  preparing: {label:'قيد التحضير', next:'ready', nextLabel:'تحديد كجاهز'},
  ready: {label:'جاهز', next:'served', nextLabel:'تسليم الطلب'},
  served: {label:'تم التسليم', next:null, nextLabel:''}
};
function kitchenStationLabel(value){ return ({main:'المطبخ',grill:'الشواية',bar:'البار',dessert:'الحلويات'})[value] || 'المطبخ'; }
function renderKitchen(){
  const wrap = document.getElementById('kitchenBoard');
  if(!wrap) return;
  // الأحدث أولًا قبل الحد: طلبات اليوم لا تختفي خلف تراكم قديم غير مسلّم
  // (كان أول 40 بترتيب القائمة يخفي طلبات اليوم تمامًا).
  // دفعة ب (1): طلب التوصيل ليس هنا — له بطاقة واحدة على لوحة
  // التوصيل بمسار تقديم واحد؛ ظهوره هنا أيضًا كان بطاقة ثانية
  // بزر تقديم مختلف. isKitchenBoardSale تستبعد التوصيل صراحةً.
  const pendingAll = operationalSalesList()
    .filter(s => MatgarUtils.isKitchenBoardSale(s))
    .sort((a,b) => MatgarUtils.overviewTimestamp(b.date) - MatgarUtils.overviewTimestamp(a.date));
  // تنبيه الطلب المتأخر: الوقت في المرحلة الحالية (من آخر تحديث
  // للحالة) فوق حد المدير (افتراضي 15 دقيقة). المتأخر أولًا قبل حد
  // الـ 40 حتى لا يختفي طلب متأخر قديم خلف طلبات أحدث.
  const nowMs = Date.now();
  const lateMinutes = MatgarUtils.kitchenLateSettings(state.settings).kitchenLateMinutes;
  // وضع المطبخ المبسط (للمدير من الإعدادات): مفعّل = زر «تم» واحد
  // يُنهي الطلب، مطفأ (الافتراضي والقديم بلا حقل) = أزرار الخطوات
  // المهنية كما هي. الزر نفسه والمعرّف نفسه في الوضعين.
  const kitchenSimpleMode = MatgarUtils.kitchenSimpleModeSettings(state.settings).kitchenSimpleMode;
  const lateMs = lateMinutes * 60 * 1000;
  const lateBySaleId = new Map(pendingAll.map(sale => [String(sale.id), MatgarUtils.kitchenOrderLate(sale, nowMs, lateMs)]));
  const lateCount = [...lateBySaleId.values()].filter(entry => entry && entry.late).length;
  pendingAll.sort((a,b) => {
    const la = lateBySaleId.get(String(a.id)); const lb = lateBySaleId.get(String(b.id));
    return ((lb && lb.late ? 1 : 0) - (la && la.late ? 1 : 0)) || (MatgarUtils.overviewTimestamp(b.date) - MatgarUtils.overviewTimestamp(a.date));
  });
  // د-تحسين: بحث المطبخ (فاتورة/عميل/طاولة/صنف) فوق سقف الـ 40.
  const kq = kitchenSearchTerm.trim().toLowerCase();
  const searchedAll = kq ? pendingAll.filter(sale => {
    const customer = MatgarUtils.deliveryCustomerSummary(sale);
    return String(sale.invoiceNo ?? '').includes(kq)
      || String(customer.name || '').toLowerCase().includes(kq)
      || String(customer.phone || '').includes(kq)
      || String(sale.restaurantOrder?.reference || '').toLowerCase().includes(kq)
      || (Array.isArray(sale.items) ? sale.items : []).some(i => String(i.name || i.baseName || '').toLowerCase().includes(kq));
  }) : pendingAll;
  const pending = searchedAll.slice(0,40);
  // د-13: شرح شاشة المطبخ (KDS) بالعربي في أعلى الشاشة — ماذا
  // تعرض والشارات ماذا تعني، بدل اختصار KDS بلا شرح.
  const kdsHeadHtml = `<details style="margin-bottom:8px;"><summary style="cursor:pointer;font-size:13px;color:var(--muted);">ما هذه الشاشة؟ (شرح شاشة المطبخ)</summary><div class="muted" style="font-size:13px;line-height:1.7;margin-top:4px;">${esc(MatgarUtils.kdsExplanation())}</div></details>
    <input id="kitchenSearchInput" type="search" placeholder="ابحث برقم الفاتورة أو اسم العميل أو الطاولة أو الصنف" value="${esc(kitchenSearchTerm)}" autocomplete="off" style="width:100%;margin-bottom:8px;">`;
  // ح-5: فواتير صالة قديمة بلا حالة مطبخ لا تظهر في بطاقات
  // المطبخ أصلًا (فوق)، وطاولاتها عالقة مشغولة — تنبيه للمدير
  // فقط بعددها، والتحرير من تفاصيل الطاولة (زر «تسليم الطلب
  // وتحرير الطاولة») لا من هنا، حتى لا يُسلَّم طلب لا يراه
  // الطباخ بضغطة جماعية عمياء.
  const stuckSales = currentUser && currentUser.role === 'admin'
    ? MatgarUtils.stuckTableSales(operationalSalesList()) : [];
  const stuckBar = stuckSales.length
    ? `<div class="card" style="margin-bottom:8px;background:var(--amber-soft);border-color:var(--line);">
        <div class="row between" style="gap:8px;flex-wrap:wrap;align-items:center;">
          <span><b>⚠️ طاولات عالقة:</b> ${stuckSales.length} فاتورة صالة قديمة بلا حالة مطبخ لا تظهر هنا — حرّرها من تفاصيل طاولتها</span>
          <button class="btn btn-outline btn-sm" type="button" data-kitchen-goto-tables="1">عرض الطاولات</button>
        </div>
      </div>` : '';
  if(!pending.length){ wrap.innerHTML = kdsHeadHtml + stuckBar + `<div class="empty">${kq ? 'لا توجد طلبات مطابقة للبحث في المطبخ.' : 'لا توجد طلبات معلقة في المطبخ الآن.'}</div>`; renderDeliveryBoard(); return; }
  // بطاقة واحدة لكل طلب: أصناف الطلب كلها داخل بطاقته، والزر يقدّم
  // ذلك الطلب فقط — التجميع القديم حسب الصنف كان يعرض الطلب مرة
  // لكل صنف، وضغطة أي بطاقة تقدّم الطلب كاملًا.
  const groups = MatgarUtils.kitchenOrderGroups(pending, findProduct);
  renderDeliveryBoard();
  const ageBySaleId = new Map(pending.map(sale => [String(sale.id), MatgarUtils.kitchenOrderAge(sale, nowMs)]));
  // تسليم جماعي للقديم: للمدير فقط، وعند طلبات أقدم من 12 ساعة فقط.
  const bulkStale = currentUser && currentUser.role === 'admin'
    ? MatgarUtils.staleKitchenOrders(pendingAll, nowMs) : [];
  const bulkBar = bulkStale.length
    ? `<div class="card" style="margin-bottom:8px;background:var(--amber-soft);border-color:var(--line);">
        <div class="row between" style="gap:8px;flex-wrap:wrap;align-items:center;">
          <span><b>طلبات قديمة عالقة:</b> ${bulkStale.length} طلب أقدم من 12 ساعة</span>
          <button class="btn btn-primary btn-sm" type="button" data-kitchen-bulk-serve="1">تسليم القديم (${bulkStale.length})</button>
        </div>
      </div>` : '';
  const lateBar = lateCount
    ? `<div class="card" style="margin-bottom:8px;background:var(--bad-soft);border-color:var(--danger);">
        <div class="row between" style="gap:8px;flex-wrap:wrap;align-items:center;">
          <span><b>⏰ ${lateCount} طلب متأخر</b> — واقف في مرحلته أكتر من ${lateMinutes} دقيقة، في أول الشاشة</span>
        </div>
      </div>` : '';
  wrap.innerHTML = kdsHeadHtml + stuckBar + lateBar + bulkBar + (searchedAll.length > pending.length
    ? `<div class="muted" style="margin-bottom:8px;">${esc(MatgarUtils.kitchenBoardLimitLabel(pending.length, searchedAll.length))} — المتأخر أولًا ثم الأحدث؛ سلّم المعروض لتظهر بقية الطلبات.</div>` : '')
    + groups.map(group => { const sale = group.sale; const meta=KITCHEN_STATUS[sale.kitchenStatus||'new']||KITCHEN_STATUS.new; const age=ageBySaleId.get(String(sale.id)); const late=lateBySaleId.get(String(sale.id)); const isLate = !!(late && late.late); const alert = (age && age.stale) || isLate; const customer=MatgarUtils.deliveryCustomerSummary(sale); const isDelivery=MatgarUtils.isDeliverySale(sale); const showCustomer = isDelivery || customer.hasCustomer; return `<div class="card" style="margin-bottom:8px;padding:10px;border:1px solid ${alert ? 'var(--danger)' : 'var(--line)'};${alert ? 'background:var(--bad-soft);' : ''}">
        <div class="row between"><b>طلب #${esc(sale.invoiceNo ?? '—')}</b><span>${isLate ? `<span class="pill pill-bad" title="حالة الطلب الحالية — ليست زر تصفية">⏰ متأخر — ${esc(late.label)}</span> ` : ''}${age ? `<span class="pill ${age.stale?'pill-bad':''}" title="عمر الطلب — ليست زر تصفية">${age.stale?'⚠️ ':''}${esc(age.label)}</span> ` : ''}<span class="pill ${sale.kitchenStatus==='ready'?'pill-ok':'pill-warn'}" title="مرحلة الطلب الحالية — ليست زر تصفية">${meta.label}</span></span></div>
        ${group.items.length ? `<div style="margin:7px 0;">${group.items.map(({item, station}) => `<div class="row between" style="padding:4px 0;border-bottom:1px solid var(--line-soft);"><span style="font-size:15px;font-weight:900;">${esc(saleItemLabel(item))} × ${esc(item.qty)}</span><span class="muted" style="font-size:12px;">${esc(kitchenStationLabel(station))}</span></div>`).join('')}</div>` : '<div class="muted" style="margin:7px 0;">بلا أصناف</div>'}
        <div class="muted" style="font-size:12px;">${esc(MatgarUtils.orderLabelForSale(sale))} · ${esc(sale.restaurantOrder?.note || 'بدون ملاحظات')}</div>
        ${showCustomer ? `<div class="muted" style="font-size:12.5px;">${isDelivery ? '🚴 توصيل — ' : ''}${customer.hasCustomer ? `${esc(customer.name)}${customer.phone ? ` · <span class="num">${esc(customer.phone)}</span>` : ''} · ${esc(customer.address)}` : 'بيانات العميل: بلا بيانات'}</div>` : ''}
        <div class="row" style="gap:8px;margin-top:8px;flex-wrap:wrap;">
          ${meta.next ? `<button class="btn btn-primary btn-sm" data-kitchen-next="${esc(group.sale.id)}">${kitchenSimpleMode ? 'تم' : meta.nextLabel}</button>` : ''}
          <button class="btn btn-outline btn-sm" data-kitchen-print="${esc(group.sale.id)}" type="button">🖨️ تذكرة مطبخ</button>
        </div>
      </div>`; }).join('');
}
const kitchenAdvancing = new Set();
async function advanceKitchenOrder(saleId){
  if(kitchenAdvancing.has(String(saleId))) return;
  const sale = operationalSalesList().find(s => String(s.id) === String(saleId));
  if(!sale) return;
  // خطة الضغطة: المهني (الافتراضي) خطوة واحدة، والمبسط — إن فعّله
  // المدير — كل الخطوات حتى «تم التسليم». في الحالتين نفس الكتابات
  // المتتابعة بالترتيب نفسه (القواعد ترفض القفز)، وبلا تدقيق جديد:
  // تقديم المطبخ لم يكن يُدقَّق خطوةً خطوةً، فيبقى كما هو.
  const kitchenSimpleMode = MatgarUtils.kitchenSimpleModeSettings(state.settings).kitchenSimpleMode;
  const plan = MatgarUtils.kitchenAdvancePlan(sale.kitchenStatus, kitchenSimpleMode);
  if(!plan.length) return;
  kitchenAdvancing.add(String(saleId));
  // آخر حالة مكتوبة فعلًا عند الخادم/الحفظ: فشل في منتصف الخطة
  // يرجع بالشاشة إليها لا للأصل، لأن الخادم تقدّم بالفعل.
  let lastWrittenStatus = sale.kitchenStatus;
  let lastWrittenUpdatedAt = sale.kitchenUpdatedAt;
  sale.kitchenStatus = plan[plan.length - 1];
  sale.kitchenUpdatedAt = Date.now();
  renderKitchen(); // رد فعل فوري: بلا رسم يبدو الزر ميتًا أثناء انتظار الحفظ
  try{
    for(const stepStatus of plan){
      const stepUpdatedAt = Date.now();
      // النموذج الجديد: تحديث حقول المطبخ فقط (القواعد تمنع أي تعديل آخر على الفاتورة).
      if(COLLECTIONS_BACKEND_ENABLED && typeof MatgarCollections !== 'undefined' && MatgarCollections.updateSaleKitchenStatus){
        await MatgarCollections.updateSaleKitchenStatus(sale.id, { kitchenStatus: stepStatus, kitchenUpdatedAt: stepUpdatedAt });
      } else {
        // الحفظ المحلي يكتب الحالة الحالية: ضع خطوة الخطة
        // قبل كل حفظ حتى تتسلسل الكتابات كما في السحابة.
        sale.kitchenStatus = stepStatus;
        sale.kitchenUpdatedAt = stepUpdatedAt;
        if(!await save('sales')) throw new Error('تعذر الحفظ المحلي');
      }
      lastWrittenStatus = stepStatus;
      lastWrittenUpdatedAt = stepUpdatedAt;
    }
  }catch(e){
    sale.kitchenStatus = lastWrittenStatus;
    sale.kitchenUpdatedAt = lastWrittenUpdatedAt;
    kitchenAdvancing.delete(String(saleId));
    renderKitchen(); renderTables();
    toast('تعذر تحديث حالة المطبخ — ' + (e.message || ''));
    return;
  }
  sale.kitchenStatus = lastWrittenStatus;
  sale.kitchenUpdatedAt = lastWrittenUpdatedAt;
  kitchenAdvancing.delete(String(saleId));
  renderKitchen(); renderTables();
  toast(`تم تحديث الطلب إلى: ${KITCHEN_STATUS[sale.kitchenStatus].label}`);
}
let kitchenBulkServing = false;
// تسليم جماعي لطلبات المطبخ الأقدم من 12 ساعة (للمدير فقط): تأكيد
// بأرقام الفواتير، ثم تنفيذ تسلسلي خطوة-خطوة عبر
// updateSaleKitchenStatus، وإبلاغ بالناجح والفاشل. لا حذف لأي
// بيانات — تتغير حالة المطبخ فقط إلى «تم التسليم».
async function serveStaleKitchenOrders(){
  if(kitchenBulkServing) return;
  if(!currentUser || currentUser.role !== 'admin'){ toast('تسليم الطلبات القديمة للمدير فقط'); return; }
  const stale = MatgarUtils.staleKitchenOrders(operationalSalesList(), Date.now());
  if(!stale.length){ toast('لا توجد طلبات أقدم من 12 ساعة الآن'); renderKitchen(); return; }
  const invoiceNos = stale.map(sale => sale.invoiceNo ?? '—');
  // تأكيد داخل المنصة لا حوار متصفح أصلي: الأصلي لا يظهر لبعض
  // المتصفحات/الأدوات فيبدو الزر معطّلًا (ثبت حيًا 2026-12-20).
  if(!await confirmInApp('تسليم طلبات المطبخ القديمة', `تسليم ${stale.length} طلب مطبخ قديم (أقدم من 12 ساعة)؟\nأرقام الفواتير: ${invoiceNos.join('، ')}\nستتغير حالتها إلى «تم التسليم» فقط، بلا حذف أي بيانات.`, 'تسليم القديم')) return;
  // إعادة فحص الدور بعد التأكيد: الدور قد يتغير أثناء النافذة.
  if(!currentUser || currentUser.role !== 'admin'){ toast('تسليم الطلبات القديمة للمدير فقط'); return; }
  kitchenBulkServing = true;
  const servedNos = [];
  const failedNos = [];
  try{
    for(const sale of stale){
      const previousStatus = sale.kitchenStatus;
      const previousUpdatedAt = sale.kitchenUpdatedAt;
      sale.kitchenStatus = 'served';
      sale.kitchenUpdatedAt = Date.now();
      try{
        if(COLLECTIONS_BACKEND_ENABLED && typeof MatgarCollections !== 'undefined' && MatgarCollections.updateSaleKitchenStatus){
          await MatgarCollections.updateSaleKitchenStatus(sale.id, { kitchenStatus: 'served', kitchenUpdatedAt: sale.kitchenUpdatedAt });
        } else if(!await save('sales')){
          throw new Error('تعذر الحفظ المحلي');
        }
        servedNos.push(sale.invoiceNo ?? '—');
      }catch(e){
        sale.kitchenStatus = previousStatus;
        sale.kitchenUpdatedAt = previousUpdatedAt;
        failedNos.push(sale.invoiceNo ?? '—');
      }
    }
  } finally {
    kitchenBulkServing = false;
  }
  logAudit('تسليم جماعي لطلبات مطبخ قديمة', 'sales', {
    servedCount: servedNos.length, servedInvoiceNos: servedNos,
    failedCount: failedNos.length, failedInvoiceNos: failedNos
  });
  renderKitchen(); renderTables();
  toast(failedNos.length
    ? `تم تسليم ${servedNos.length} طلب، وتعذر تسليم ${failedNos.length} (فواتير: ${failedNos.join('، ')}) — حاول مرة أخرى`
    : `تم تسليم ${servedNos.length} طلب قديم`);
}
let stuckTableServing = false;
// ح-5: تحرير طاولة عالقة بفاتورة صالة قديمة بلا حالة مطبخ
// (للمدير فقط، من تفاصيل الطاولة): تأكيد برقم الفاتورة، ثم
// كتابة الانتقالات المتتابعة التي تسمح بها القواعد لفاتورة بلا
// حالة — تحضير ← جاهز ← تم التسليم — عبر updateSaleKitchenStatus
// نفسه، بلا حذف لأي بيانات وبلا تعديل للفاتورة نفسها. فشل في
// المنتصف يرجع الشاشة لآخر حالة كُتبت فعلًا. حماية المطبخ لا
// تُمس: القفز مرفوض، والطلب العادي لا يمر من هنا أصلًا (خطة
// العالق [] لحالة معروفة)، والكاشير لا يرى الزر.
async function serveStuckTableSale(sale){
  if(stuckTableServing) return;
  if(!currentUser || currentUser.role !== 'admin'){ toast('تحرير الطاولة العالقة للمدير فقط'); return; }
  if(!sale || !MatgarUtils.isStuckKitchenSale(sale)){ toast('هذا الطلب ليس فاتورة عالقة بلا حالة مطبخ'); return; }
  const plan = MatgarUtils.kitchenStuckReleasePlan(sale.kitchenStatus);
  if(!plan.length){ toast('هذا الطلب ليس فاتورة عالقة بلا حالة مطبخ'); return; }
  if(!await confirmInApp('تسليم طلب عالق وتحرير الطاولة',
    `تسليم فاتورة #${sale.invoiceNo ?? '—'} (${sale.restaurantOrder?.reference || 'صالة'}) وتحرير طاولتها؟\nفاتورة قديمة بلا حالة مطبخ لا تظهر في شاشة المطبخ؛ ستتغير حالتها إلى «تم التسليم» فقط، بلا حذف أي بيانات.`,
    'تسليم وتحرير')) return;
  if(!currentUser || currentUser.role !== 'admin'){ toast('تحرير الطاولة العالقة للمدير فقط'); return; }
  const target = operationalSalesList().find(s => String(s.id) === String(sale.id));
  if(!target){ toast('طلب الطاولة غير موجود — حدّث الشاشة'); return; }
  stuckTableServing = true;
  let lastWrittenStatus = target.kitchenStatus;
  let lastWrittenUpdatedAt = target.kitchenUpdatedAt;
  target.kitchenStatus = 'served';
  target.kitchenUpdatedAt = Date.now();
  renderTables();
  try{
    for(const stepStatus of plan){
      const stepUpdatedAt = Date.now();
      if(COLLECTIONS_BACKEND_ENABLED && typeof MatgarCollections !== 'undefined' && MatgarCollections.updateSaleKitchenStatus){
        await MatgarCollections.updateSaleKitchenStatus(target.id, { kitchenStatus: stepStatus, kitchenUpdatedAt: stepUpdatedAt });
      } else {
        target.kitchenStatus = stepStatus;
        target.kitchenUpdatedAt = stepUpdatedAt;
        if(!await save('sales')) throw new Error('تعذر الحفظ المحلي');
      }
      lastWrittenStatus = stepStatus;
      lastWrittenUpdatedAt = stepUpdatedAt;
    }
  }catch(e){
    target.kitchenStatus = lastWrittenStatus;
    target.kitchenUpdatedAt = lastWrittenUpdatedAt;
    stuckTableServing = false;
    renderKitchen(); renderTables();
    toast('تعذر تسليم الطلب العالق — ' + (e.message || ''));
    return;
  }
  target.kitchenStatus = lastWrittenStatus;
  target.kitchenUpdatedAt = lastWrittenUpdatedAt;
  stuckTableServing = false;
  logAudit('تسليم طلب صالة عالق بلا حالة مطبخ', 'sales', { invoiceNo: target.invoiceNo });
  renderKitchen(); renderTables();
  toast(`تم تسليم فاتورة #${target.invoiceNo ?? '—'} وتحرير طاولتها`);
}
document.getElementById('kitchenBoard')?.addEventListener('click', e => {
  if(e.target.closest('[data-kitchen-bulk-serve]')){ serveStaleKitchenOrders(); return; }
  if(e.target.closest('[data-kitchen-goto-tables]')){ selectView('tables'); return; }
  const printBtn = e.target.closest('[data-kitchen-print]');
  if(printBtn){
    const sale = operationalSalesList().find(s => String(s.id) === printBtn.getAttribute('data-kitchen-print'));
    if(sale) printKitchenTicket(sale);
    return;
  }
  const btn = e.target.closest('[data-kitchen-next]');
  if(btn) advanceKitchenOrder(btn.getAttribute('data-kitchen-next'));
});
/* ---------------- الطاولات ---------------- */
function configuredTables(){
  const list = state.settings && Array.isArray(state.settings.tables)
    ? state.settings.tables.map(n => String(n || '').trim()).filter(Boolean) : [];
  return list.length ? [...new Set(list)] : ['طاولة 1', 'طاولة 2', 'طاولة 3'];
}
async function saveConfiguredTables(names){
  state.settings.tables = names;
  if(!await save('settings')){ toast('تعذر حفظ الطاولات — حاول مرة أخرى'); return false; }
  renderTables();
  return true;
}
function renderTables(){
  const wrap = document.getElementById('tablesBoard');
  if(!wrap) return;
  const adminCard = document.getElementById('tableAdminCard');
  if(adminCard) adminCard.style.display = currentUser && currentUser.role === 'admin' ? 'block' : 'none';
  // نفس مصدر منتقي الطاولات في الكاشير حتى تتطابق الشاشتان، ومع
  // الفواتير المعلّقة حتى تظهر «بتنتظر الحساب» من بيانات فعلية.
  const options = MatgarUtils.tablePickerOptions(operationalSalesList(), state.parked || [], state.settings && state.settings.tables);
  wrap.innerHTML = options.map(table => {
    const meta = MatgarUtils.TABLE_STATUS[table.status] || MatgarUtils.TABLE_STATUS.free;
    const statusClass = table.status === 'busy' ? 'is-busy' : table.status === 'awaiting_payment' ? 'is-awaiting' : '';
    const pillClass = table.status === 'busy' ? 'pill-warn' : table.status === 'awaiting_payment' ? 'pill-bad' : 'pill-ok';
    const sub = table.status === 'busy'
      ? (table.openCount > 1
        ? `${table.openCount} طلبات مفتوحة: ${table.openSales.map(s => '#' + (s.invoiceNo ?? '—')).join('، ')} · ${esc(KITCHEN_STATUS[table.kitchenStatus||'new']?.label||'جديد')} · ${table.itemCount} صنف · ${esc(MatgarUtils.formatMoney(table.total, state.settings.currency || 'ج.م'))}`
        : `طلب #${esc(table.invoiceNo ?? '—')} · ${esc(KITCHEN_STATUS[table.kitchenStatus||'new']?.label||'جديد')} · ${table.itemCount} صنف · ${esc(MatgarUtils.formatMoney(table.total, state.settings.currency || 'ج.م'))}`)
      : table.status === 'awaiting_payment'
      ? `فاتورة معلّقة · ${table.itemCount} صنف · ${esc(MatgarUtils.formatMoney(table.total, state.settings.currency || 'ج.م'))}`
      : 'متاحة — اضغط لبدء طلب';
    // دفعة ب (10): بلا data-table-sale — كانت تحمل فاتورة واحدة
    // (الأقدم) فتخفي الأحدث؛ البطاقة المشغولة تُفتح من
    // operationalSalesList بالاسم لا من سمة.
    return `<article class="admin-product-card table-card ${statusClass}" data-table-name="${esc(table.name)}" data-table-status="${esc(table.status)}" data-table-parked="${esc(table.parkedId)}" tabindex="0" role="button" aria-label="${esc(table.name)} — ${esc(meta.label)}">
    <div class="admin-product-top"><span class="product-avatar">🪑</span><div class="admin-product-heading"><h3>${esc(table.name)}</h3><span>${sub}</span></div></div>
    <div class="admin-product-status"><span class="pill ${pillClass}">${esc(meta.label)}</span></div>
    ${currentUser && currentUser.role === 'admin' ? `<div class="row" style="gap:6px;margin-top:8px;">
      <button class="btn btn-ghost btn-sm" type="button" data-table-rename="${esc(table.name)}">تسمية</button>
      <button class="btn btn-danger btn-sm" type="button" data-table-delete="${esc(table.name)}" ${table.status !== 'free' ? 'disabled title="عليها طلب مفتوح"' : ''}>حذف</button>
    </div>` : ''}
  </article>`;
  }).join('');
}
/* الضغطة على الطاولة بلمسة واحدة (تعمل أوفلاين — كلها من البيانات
   المحلية، بلا تغيير في مسار البيع أو الصلاحيات):
   - متاحة: طلب صالة جديد عليها في الكاشير (نفس ما يفعله منتقي
     الطاولة، بلا مساس بالسلة الحالية).
   - مشغولة: نافذة بتفاصيل طلبها الجاري (أصناف/إجمالي/حالة المطبخ)
     مع طباعة تذكرة المطبخ أو الانتقال لشاشة المطبخ.
   - بتنتظر الحساب: استرجاع فاتورتها المعلّقة إلى الكاشير مباشرة. */
async function handleTableCard(card){
  const name = card.dataset.tableName;
  const status = card.dataset.tableStatus;
  if(!name) return;
  if(status === 'awaiting_payment'){
    const parkedId = card.dataset.tableParked;
    if(!parkedId){ toast('الفاتورة المعلّقة غير موجودة — حدّث الشاشة'); return; }
    if(await resumeParkedInvoice(parkedId)){ renderTables(); selectView('cashier'); }
    return;
  }
  if(status === 'busy'){
    // دفعة ب (10): كل طلبات الطاولة المفتوحة — طاولة بطلبين
    // كان الأحدث مخفيًا: البطاقة تعرض الأقدم وتفاصيلها تفتح
    // الأقدم فقط. طلب واحد يُفتح مباشرة، وأكثر من واحد يُعرض
    // في نافذة اختيار بأرقام فواتيرها وحالاتها.
    const tableSales = operationalSalesList()
      .filter(s => !MatgarUtils.isReturned(s.returned) && s.restaurantOrder
        && s.restaurantOrder.orderType === 'dine_in'
        && String(s.restaurantOrder.reference || '').trim() === name)
      .sort((a,b) => MatgarUtils.overviewTimestamp(b.date) - MatgarUtils.overviewTimestamp(a.date));
    if(!tableSales.length){ toast('طلب الطاولة غير موجود — حدّث الشاشة'); return; }
    if(tableSales.length === 1){ openTableOrderDetail(tableSales[0]); return; }
    openTableOrdersChooser(name, tableSales);
    return;
  }
  restoreRestaurantOrder({ orderType: 'dine_in', reference: name });
  selectView('cashier');
}
function openTableOrdersChooser(name, sales){
  openModal(`
    <div class="modal-title">طلبات ${esc(name)} — ${sales.length} طلبات مفتوحة</div>
    <div class="muted" style="margin-bottom:10px;">اختر الطلب لعرض تفاصيله — كل طلب على الطاولة ظاهر هنا، لا يختفي الأحدث خلف الأقدم.</div>
    ${sales.map(sale => {
      const meta = KITCHEN_STATUS[sale.kitchenStatus || 'new'] || KITCHEN_STATUS.new;
      const count = Array.isArray(sale.items)
        ? sale.items.reduce((n, i) => n + Math.max(0, Number(i && i.qty) || 0), 0) : 0;
      return `<button class="btn btn-outline btn-block" type="button" data-table-choose-sale="${esc(sale.id)}" style="margin-bottom:6px;">فاتورة #${esc(sale.invoiceNo ?? '—')} · ${esc(meta.label)} · ${count} صنف · ${esc(MatgarUtils.formatMoney(Number(sale.total) || 0, state.settings.currency || 'ج.م'))}</button>`;
    }).join('')}
    <button class="btn btn-ghost btn-block" type="button" data-close>إغلاق</button>
  `);
  document.getElementById('modalBody')?.querySelectorAll('[data-table-choose-sale]')?.forEach(btn => btn.addEventListener('click', () => {
    const sale = operationalSalesList().find(s => String(s.id) === String(btn.getAttribute('data-table-choose-sale')));
    if(!sale){ toast('طلب الطاولة غير موجود — حدّث الشاشة'); return; }
    openTableOrderDetail(sale);
  }));
}
function openTableOrderDetail(sale){
  const items = (Array.isArray(sale.items) ? sale.items : []).filter(i => i && typeof i === 'object');
  const meta = KITCHEN_STATUS[sale.kitchenStatus || 'new'] || KITCHEN_STATUS.new;
  const computed = items.reduce((s, i) => s + Math.max(0, (Number(i.price ?? i.unitPrice) || 0) * (Number(i.qty) || 0) - (Number(i.discount ?? i.lineDiscount) || 0)), 0);
  const total = Number(sale.total) > 0 ? Number(sale.total) : computed;
  const currency = state.settings.currency || 'ج.م';
  // ح-5: فاتورة قديمة بلا حالة مطبخ — لا تظهر في المطبخ وطاولتها
  // عالقة مشغولة للأبد. زر تحرير للمدير فقط هنا (لا حذف ولا
  // تعديل للفاتورة — تسليم فقط)، وبقية الطلبات لا ترى الزر.
  const isStuck = MatgarUtils.isStuckKitchenSale(sale);
  const isAdmin = currentUser && currentUser.role === 'admin';
  // د-15: حالة «جديد» بلا إرشاد كانت تترك الكاشير بلا خطوة تالية،
  // وزر «عرض في المطبخ» لا يجد الطلب وسط 40 طلبًا.
  const statusGuidance = {
    new: 'الطلب جديد — لم يبدأ تحضيره بعد. اضغط «بدء التحضير» هنا أو من شاشة المطبخ.',
    preparing: 'الطلب قيد التحضير الآن — تابع مرحلته من شاشة المطبخ.',
    ready: 'الطلب جاهز — سلّمه للعميل وحرّر الطاولة من زر «تسليم الطلب».',
    served: 'الطلب تم تسليمه — الطاولة تحررت.'
  }[(sale.kitchenStatus || 'new')] || '';
  openModal(`
    <div class="modal-title">طلب ${esc(sale.restaurantOrder?.reference || 'صالة')} — فاتورة #${esc(sale.invoiceNo ?? '—')}</div>
    <div class="muted" style="margin-bottom:10px;">${esc(meta.label)} · ${items.length} صنف · الإجمالي ${esc(MatgarUtils.formatMoney(total, currency))}</div>
    ${statusGuidance ? `<div class="muted" style="margin-bottom:10px;line-height:1.7;">${esc(statusGuidance)}</div>` : ''}
    ${isStuck ? `<div class="card" style="margin-bottom:10px;background:var(--amber-soft);border-color:var(--line);">⚠️ فاتورة قديمة بلا حالة مطبخ — لا تظهر في شاشة المطبخ، وطاولتها عالقة «مشغولة». تسليمها يحرر الطاولة.</div>` : ''}
    <div style="max-height:40vh;overflow:auto;margin-bottom:12px;">
      ${items.length ? items.map(i => `<div class="row between" style="padding:5px 0;border-bottom:1px solid var(--line-soft);"><span>${esc(MatgarUtils.saleItemLabel(i) || 'صنف')}</span><span>${Number(i.qty) || 0} × ${esc(MatgarUtils.formatMoney(i.price ?? i.unitPrice, currency))}</span></div>`).join('') : '<div class="muted">بلا أصناف</div>'}
    </div>
    <div class="row">
      <button class="btn btn-primary" type="button" data-table-print="1">طباعة تذكرة المطبخ</button>
      ${meta.next && !isStuck ? `<button class="btn btn-primary" type="button" data-table-advance="1">${esc(meta.nextLabel)}</button>` : ''}
      <button class="btn btn-outline" type="button" data-table-goto-kitchen="1">عرض في المطبخ</button>
      ${isStuck && isAdmin ? `<button class="btn btn-danger" type="button" data-table-release-stuck="1">تسليم الطلب وتحرير الطاولة</button>` : ''}
      <button class="btn btn-ghost" type="button" data-close data-i18n>إغلاق</button>
    </div>
  `);
  const body = document.getElementById('modalBody');
  body?.querySelectorAll('[data-table-print]')?.forEach(btn => btn.addEventListener('click', () => printKitchenTicket(sale)));
  body?.querySelectorAll('[data-table-advance]')?.forEach(btn => btn.addEventListener('click', async () => { closeModal(); await advanceKitchenOrder(sale.id); }));
  body?.querySelectorAll('[data-table-goto-kitchen]')?.forEach(btn => btn.addEventListener('click', () => { kitchenSearchTerm = String(sale.invoiceNo ?? ''); closeModal(); selectView('kitchen'); }));
  body?.querySelectorAll('[data-table-release-stuck]')?.forEach(btn => btn.addEventListener('click', async () => { closeModal(); await serveStuckTableSale(sale); }));
}
document.addEventListener('click', e => {
  const moreBtn = e.target.closest('[data-more-for]');
  if(moreBtn){
    const list = document.getElementById(moreBtn.getAttribute('data-more-for'));
    if(list){
      const expanded = list.classList.toggle('expanded');
      moreBtn.textContent = expanded ? 'أقل ▴' : 'المزيد ▾';
    }
    return;
  }
});
document.getElementById('customersBackBtn')?.addEventListener('click', () => selectView(MatgarUtils.customersBackTarget(customersEntryView)));
document.getElementById('addTableBtn')?.addEventListener('click', async () => {
  if(!currentUser || currentUser.role !== 'admin'){ toast('إضافة الطاولات للمدير فقط'); return; }
  const input = document.getElementById('newTableName');
  const checked = MatgarUtils.normalizeTableReference(input ? input.value : '');
  if(!checked.ok){ toast(checked.error); return; }
  const names = configuredTables();
  if(names.includes(checked.name)){ toast('الطاولة موجودة بالفعل'); return; }
  if(await saveConfiguredTables([...names, checked.name])){ input.value = ''; toast('اتضافت ' + checked.name); }
});
document.getElementById('tablesBoard')?.addEventListener('click', async e => {
  const renameBtn = e.target.closest('[data-table-rename]');
  const deleteBtn = e.target.closest('[data-table-delete]');
  if(renameBtn || deleteBtn){
    if(!currentUser || currentUser.role !== 'admin'){ toast('إدارة الطاولات للمدير فقط'); return; }
    const name = (renameBtn || deleteBtn).getAttribute(renameBtn ? 'data-table-rename' : 'data-table-delete');
    const options = MatgarUtils.tablePickerOptions(operationalSalesList(), state.parked || [], configuredTables());
    const table = options.find(t => t.name === name);
    if(table && table.status !== 'free'){ toast('الطاولة عليها طلب مفتوح — لا تُحذف ولا تُسمّى الآن'); return; }
    if(deleteBtn){
      if(!await confirmInApp('حذف طاولة', 'حذف «' + name + '» من قائمة الطاولات؟', 'حذف')) return;
      if(await saveConfiguredTables(configuredTables().filter(n => n !== name))) toast('اتحذفت ' + name);
      return;
    }
    const next = await promptInApp('تسمية طاولة', 'الاسم الجديد للطاولة:', 'حفظ');
    const checked = MatgarUtils.normalizeTableReference(next || '');
    if(!checked.ok){ if(next) toast(checked.error); return; }
    if(configuredTables().includes(checked.name)){ toast('الاسم موجود بالفعل'); return; }
    if(await saveConfiguredTables(configuredTables().map(n => n === name ? checked.name : n))) toast('بقت ' + checked.name);
    return;
  }
  const card = e.target.closest('[data-table-name]');
  if(card) handleTableCard(card);
});
document.getElementById('tablesBoard')?.addEventListener('keydown', e => {
  if(e.key !== 'Enter' && e.key !== ' ') return;
  const card = e.target.closest('[data-table-name]');
  if(card){ e.preventDefault(); handleTableCard(card); }
});

/* ================= العملاء والتوصيل =================
   شاشة العملاء للمدير فقط وتُحمَّل عند فتحها بسقف صريح (لا قراءة
   جماعية عند كل دخول). الكاشير يبحث بالتليفون من شاشة الكاشير
   قراءةً لمستند واحد. لوحة التوصيل في شاشة المطبخ تشغيلية:
   طلبات التوصيل المفتوحة من كل الموظفين، والمنتهي/المرتجع
   خارجها (قواعد المبيعات + operationalSales). */
const DELIVERY_STATUS = {
  new: { label:'جديد', next:'on_way', nextLabel:'خرج للتوصيل' },
  on_way: { label:'في الطريق', next:'delivered', nextLabel:'تم التسليم' },
  delivered: { label:'تم التسليم', next:null, nextLabel:'' }
};
// بطاقة طلب توصيل واحدة تُستخدم لطلبات اليوم وللقسم القديم —
// بطاقة واحدة لكل طلب في اللوحة كلها، لا نسختان.
function deliveryOrderCardHtml(sale){
  const meta = DELIVERY_STATUS[sale.deliveryStatus || 'new'] || DELIVERY_STATUS.new;
  const customer = MatgarUtils.deliveryCustomerSummary(sale);
  // وقت الطلب: يوم/شهر + ساعة، وبلا وقت للفواتير القديمة بلا تاريخ.
  // ح-8: تاريخ ISO يُعرض عبر overviewTimestamp لا Number().
  const orderTime = MatgarUtils.overviewTimestamp(sale.date || sale.createdAt) > 0 ? fmtDateShort(MatgarUtils.overviewTimestamp(sale.date || sale.createdAt)) : '';
  return `<div class="card" style="margin-bottom:8px;padding:12px;border-right:4px solid var(--accent);">
      <div class="row between"><b>طلب توصيل #${esc(sale.invoiceNo ?? '—')}</b><span class="pill ${sale.deliveryStatus === 'on_way' ? 'pill-warn' : 'pill-ok'}">${esc(meta.label)}</span></div>
      ${orderTime ? `<div class="muted" style="font-size:12.5px;">🕐 ${esc(orderTime)}</div>` : ''}
      ${customer.hasCustomer
        ? `<div style="font-weight:700;margin-top:6px;">${esc(customer.name)}${customer.phone ? ` · <span class="num">${esc(customer.phone)}</span>` : ''}</div>
      <div class="muted" style="font-size:12.5px;">${esc(customer.address)}</div>`
        : `<div class="muted" style="font-weight:700;margin-top:6px;">بيانات العميل: بلا بيانات</div>`}
      <div class="muted" style="font-size:12.5px;">${(sale.items || []).map(i => `${esc(saleItemLabel(i))} × ${esc(i.qty)}`).join('، ')}</div>
      <div class="row between" style="margin-top:6px;"><span class="muted">رسوم التوصيل ${money(sale.deliveryFee || 0)}</span><strong class="num">${money(sale.total)}</strong></div>
      <div class="row" style="gap:8px;margin-top:8px;">
        ${meta.next ? `<button class="btn btn-primary btn-sm" data-delivery-next="${esc(sale.id)}" type="button">${esc(meta.nextLabel)}</button>` : ''}
        <button class="btn btn-outline btn-sm" data-delivery-print="${esc(sale.id)}" type="button">🖨️ طباعة إيصال التوصيل</button>
      </div>
    </div>`;
}
// د-تحسين: بحث المطبخ والتوصيل — السقفان (40/60) بلا بحث كانا
// يخفيان الطلب المطلوب. إعادة الرسم بعد الكتابة تعيد التركيز
// للحقل حتى لا ينقطع البحث مع كل حرف.
let kitchenSearchTerm = '';
let deliverySearchTerm = '';
function refocusSearchInput(id, term){
  const el = document.getElementById(id);
  if(!el) return;
  el.focus();
  try{ el.setSelectionRange(term.length, term.length); }catch(_e){}
}
document.addEventListener('input', e => {
  if(e.target && e.target.id === 'kitchenSearchInput'){
    kitchenSearchTerm = e.target.value;
    renderKitchen();
    refocusSearchInput('kitchenSearchInput', kitchenSearchTerm);
  } else if(e.target && e.target.id === 'deliverySearchInput'){
    deliverySearchTerm = e.target.value;
    renderDeliveryBoard();
    refocusSearchInput('deliverySearchInput', deliverySearchTerm);
  }
});
/* ---------------- لوحة التوصيل ---------------- */
function renderDeliveryBoard(){
  const wrap = document.getElementById('deliveryBoard');
  if(!wrap) return;
  // م-24: مفتوحة فقط (لا served/قديم بلا حالة) والأحدث أولًا.
  const ordersAll = MatgarUtils.openDeliveryOrders(operationalSalesList(), Date.now());
  // د-تحسين: بحث في طلبات التوصيل (فاتورة/اسم/تليفون/عنوان) — سقف
  // 60 بلا بحث كان يخفي الطلب المطلوب.
  const q = deliverySearchTerm.trim().toLowerCase();
  const filteredAll = ordersAll.filter(sale => MatgarUtils.deliverySearchMatches(sale, q));
  const orders = filteredAll.slice(0, 60);
  const searchHtml = `<input id="deliverySearchInput" type="search" placeholder="ابحث برقم الفاتورة أو اسم العميل أو التليفون" value="${esc(deliverySearchTerm)}" autocomplete="off" style="width:100%;margin-bottom:8px;">`;
  // دفعة ب (2): قديمة (أقدم من 48 ساعة) أو بلا تاريخ لا
  // تختفي — قسم منفصل «قديمة / بلا تاريخ» تحت طلبات اليوم
  // حتى تُراجع وتُغلق من اللوحة نفسها لا أن تُنسى.
  const staleOrders = MatgarUtils.staleDeliveryOrders(operationalSalesList(), Date.now())
    .filter(sale => MatgarUtils.deliverySearchMatches(sale, q));
  if(!orders.length && !staleOrders.length){
    wrap.innerHTML = searchHtml + `<div class="empty">${q ? 'لا توجد طلبات توصيل مطابقة للبحث.' : 'لا توجد طلبات توصيل مفتوحة الآن.'}</div>`;
    return;
  }
  wrap.innerHTML = searchHtml + (filteredAll.length > orders.length
    ? `<div class="muted" style="margin-bottom:8px;">${esc(MatgarUtils.deliveryBoardLimitLabel(orders.length, filteredAll.length))}</div>` : '')
    + orders.map(sale => deliveryOrderCardHtml(sale)).join('')
    + (staleOrders.length
      ? `<div class="card" style="margin:12px 0 8px;padding:10px;background:var(--amber-soft);border-color:var(--line);"><b>⚠️ طلبات قديمة / بلا تاريخ (${staleOrders.length})</b><div class="muted" style="font-size:12.5px;">أقدم من 48 ساعة أو بلا تاريخ — راجعها قبل التسليم: قد تكون سُلّمت ولم تُغلق، أو فاتورة قديمة لم تصل.</div></div>`
        + staleOrders.map(sale => deliveryOrderCardHtml(sale)).join('')
      : '');
}
const deliveryAdvancing = new Set();
async function advanceDeliveryOrder(saleId){
  if(deliveryAdvancing.has(String(saleId))) return;
  const sale = operationalSalesList().find(s => String(s.id) === String(saleId));
  if(!sale) return;
  const current = DELIVERY_STATUS[sale.deliveryStatus || 'new'] || DELIVERY_STATUS.new;
  if(!current.next) return;
  deliveryAdvancing.add(String(saleId));
  const previous = sale.deliveryStatus;
  sale.deliveryStatus = current.next;
  renderDeliveryBoard(); // رد فعل فوري أثناء انتظار الحفظ
  try{
    if(COLLECTIONS_BACKEND_ENABLED){
      await MatgarCollections.updateDeliveryStatus(sale.id, current.next);
    } else if(!await save('sales')){
      throw new Error('تعذر حفظ حالة التوصيل');
    }
    renderDeliveryBoard();
    toast(`طلب التوصيل #${sale.invoiceNo}: ${DELIVERY_STATUS[current.next].label}`);
  }catch(e){
    sale.deliveryStatus = previous;
    renderDeliveryBoard();
    toast('تعذر تحديث حالة التوصيل — ' + (e.message || 'حاول مرة أخرى'));
  }finally{
    deliveryAdvancing.delete(String(saleId));
  }
}
document.getElementById('deliveryBoard')?.addEventListener('click', e => {
  const nextBtn = e.target.closest('[data-delivery-next]');
  const printBtn = e.target.closest('[data-delivery-print]');
  if(nextBtn) advanceDeliveryOrder(nextBtn.getAttribute('data-delivery-next'));
  if(printBtn){
    const sale = operationalSalesList().find(s => String(s.id) === printBtn.getAttribute('data-delivery-print'));
    if(sale) printSale(sale);
  }
});

let customersCache = [];
let customersLoadedAt = 0;
async function loadCustomers(force){
  if(!currentUser || currentUser.role !== 'admin') return [];
  // ت-17: النتيجة الفارغة تُخزَّن بوقتها أيضًا — لا إعادة جلب كل بحث.
  if(!force && customersLoadedAt && Date.now() - customersLoadedAt < 60000){
    return customersCache;
  }
  customersCache = await MatgarCollections.listCustomers(500);
  customersLoadedAt = Date.now();
  return customersCache;
}
/* ---------------- دفتر الخزينة والآجل (المرحلة 4) ----------------
   مدير فقط، جلب كسول (لا قراءات عند الدخول — كالحركات في
   المرحلة 3)، وتخزين مؤقت 60 ثانية كالعملاء. دين المورّد يظهر
   تلقائيًا عند كل استلام شراء؛ والبيع الآجل للعميل يُسجَّل هنا
   يدويًا (بيع آجل من الكاشير نفسه لم يُبنَ — يحتاج قرار أبو،
   لأنه يغيّر معاملة البيع والقواعد). */
const LEDGER_KIND_LABELS = {
  'treasury-in': 'قبض خزينة', 'treasury-out': 'صرف خزينة',
  'supplier-debt': 'دين مورّد', 'supplier-payment': 'سداد مورّد',
  'customer-debt': 'دين عميل (آجل)', 'customer-payment': 'تحصيل من عميل'
};
let ledgerLoadedAt = 0;
let ledgerLoadPromise = null;
async function loadLedgerMoves(force){
  if(!currentUser || currentUser.role !== 'admin') return [];
  if(!force && ledgerLoadedAt && Date.now() - ledgerLoadedAt < 60000){
    return state.ledgerMoves;
  }
  if(ledgerLoadPromise) return ledgerLoadPromise;
  ledgerLoadPromise = (async () => {
    try{
      const result = await MatgarCollections.listLedgerMoves(500);
      state.ledgerMoves = result.items || [];
      state.ledgerMovesTruncated = result.truncated === true;
      ledgerLoadedAt = Date.now();
      return state.ledgerMoves;
    }finally{
      ledgerLoadPromise = null;
    }
  })();
  return ledgerLoadPromise;
}
// #2: معرّف الطرف بالمطابقة الاسمية الدقيقة (مورّد/عميل) حتى
// يحمل السداد اليدوي partyId فيطابق دين الاستلام لا الاسم وحده؛
// بلا مطابقة يبقى '' وتتولى مطابقة الاسم في ledgerBalances.
// بند 12 بقية: اسم مكرر بمعرّفات متعددة لا يُحسم بالأول —
// المدير يختار من منتقي ledgerPartyPick فيُحفظ المعرّف الصحيح.
function ledgerPartyMatches(kind, partyName){
  return MatgarUtils.ledgerPartyMatches(kind, partyName, state.suppliers, customersCache);
}
function resolveLedgerPartyId(kind, partyName){
  const matches = ledgerPartyMatches(kind, partyName);
  return matches.length === 1 ? matches[0].id : '';
}
function updateLedgerPartyPick(){
  const pick = document.getElementById('ledgerPartyPick');
  if(!pick) return;
  const matches = ledgerPartyMatches(
    document.getElementById('ledgerKind')?.value || '',
    document.getElementById('ledgerParty')?.value.trim() || '');
  const show = matches.length > 1;
  pick.style.display = show ? '' : 'none';
  pick.innerHTML = show
    ? `<option value="">اختر الطرف — الاسم مكرر</option>${matches.map(m => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join('')}`
    : '';
}
async function renderLedgerCard(){
  const card = document.getElementById('ledgerCard');
  const wrap = document.getElementById('ledgerContent');
  if(!card || !wrap) return;
  if(!currentUser || currentUser.role !== 'admin'){ card.style.display = 'none'; return; }
  card.style.display = '';
  try{
    await loadLedgerMoves(false);
  }catch(e){
    wrap.innerHTML = '<div class="empty">تعذر تحميل الدفتر — تحقق من الاتصال وحاول مرة أخرى.</div>';
    return;
  }
  const balances = MatgarUtils.ledgerBalances(state.ledgerMoves);
  const moves = [...(state.ledgerMoves || [])].slice(0, 20);
  const topSuppliers = Object.entries(balances.suppliers).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topCustomers = Object.entries(balances.customers).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]).slice(0, 5);
  wrap.innerHTML = `
    <div class="stat-grid" style="margin-bottom:10px;">
      <div class="stat-box"><div class="v num">${money(balances.treasury)}</div><div class="l">رصيد الخزينة (قبض − صرف)</div></div>
      <div class="stat-box"><div class="v num">${money(balances.totalSupplierDebt)}</div><div class="l">دين المورّدين</div></div>
      <div class="stat-box"><div class="v num">${money(balances.totalCustomerDebt)}</div><div class="l">دين العملاء (آجل)</div></div>
    </div>
    ${(topSuppliers.length || topCustomers.length) ? `<div class="muted" style="font-size:12.5px;margin-bottom:10px;">${topSuppliers.map(([key, v]) => `مورّد ${esc(balances.supplierNames[key] || key)}: ${money(v)}`).join(' · ')}${topSuppliers.length && topCustomers.length ? ' — ' : ''}${topCustomers.map(([key, v]) => `عميل ${esc(balances.customerNames[key] || key)}: ${money(v)}`).join(' · ')}</div>` : ''}
    ${state.ledgerMovesTruncated ? '<div class="partial-banner"><b>⚠️ حركات الدفتر مقصوصة عند 500:</b> الأرصدة أعلاه من أحدث 500 حركة فقط.</div>' : ''}
    <div class="row" style="gap:8px;flex-wrap:wrap;align-items:end;margin-bottom:10px;">
      <div class="field" style="flex:1;min-width:140px;margin:0;"><label for="ledgerKind">نوع الحركة</label><select id="ledgerKind">${Object.entries(LEDGER_KIND_LABELS).map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join('')}</select></div>
      <div class="field" style="flex:1;min-width:140px;margin:0;"><label for="ledgerParty">الطرف (مورّد/عميل)</label><input id="ledgerParty" placeholder="اسم المورّد أو العميل"><select id="ledgerPartyPick" style="display:none;margin-top:6px;" aria-label="اختر الطرف"></select></div>
      <div class="field" style="flex:1;min-width:110px;margin:0;"><label for="ledgerAmount">المبلغ</label><input id="ledgerAmount" type="number" inputmode="decimal" min="0" step="any" placeholder="0"></div>
      <div class="field" style="flex:2;min-width:160px;margin:0;"><label for="ledgerNote">ملاحظة (اختياري)</label><input id="ledgerNote" placeholder="سبب الحركة"></div>
      <button class="btn btn-primary btn-sm" id="ledgerAddBtn" type="button">تسجيل الحركة</button>
    </div>
    <div id="ledgerError" class="login-error" style="display:none;margin-bottom:8px;"></div>
    ${moves.length ? `<div>${moves.map(m => `<div class="row between" style="padding:6px 0;border-bottom:1px solid var(--line-soft);font-size:13px;"><span>${esc(LEDGER_KIND_LABELS[m.kind] || m.kind)}${m.partyName ? ` · ${esc(m.partyName)}` : ''}${m.note ? ` <span class="muted">— ${esc(m.note)}</span>` : ''}</span><span class="muted">${fmtDateShort(m.createdAt)}</span><strong class="num">${money(m.amount)}</strong></div>`).join('')}</div>` : '<div class="empty">لا توجد حركات بعد — استلام الشراء يسجّل دين المورّد تلقائيًا.</div>'}
  `;
  document.getElementById('ledgerParty')?.addEventListener('input', updateLedgerPartyPick);
  document.getElementById('ledgerKind')?.addEventListener('change', updateLedgerPartyPick);
  document.getElementById('ledgerAddBtn')?.addEventListener('click', async () => {
    const errEl = document.getElementById('ledgerError');
    const input = {
      kind: document.getElementById('ledgerKind')?.value || '',
      partyName: document.getElementById('ledgerParty')?.value.trim() || '',
      amount: MatgarUtils.parseArabicNumber(document.getElementById('ledgerAmount')?.value || ''),
      note: document.getElementById('ledgerNote')?.value.trim() || ''
    };
    const problem = MatgarUtils.ledgerMoveProblem(input);
    if(problem){ if(errEl){ errEl.textContent = problem; errEl.style.display = 'block'; } return; }
    if(errEl) errEl.style.display = 'none';
    // اسم مكرر: لا حفظ قبل اختيار الطرف حتى لا يضيع partyId.
    const matches = ledgerPartyMatches(input.kind, input.partyName);
    const picked = document.getElementById('ledgerPartyPick')?.value || '';
    if(matches.length > 1 && !matches.some(m => m.id === picked)){
      updateLedgerPartyPick();
      if(errEl){ errEl.textContent = 'الاسم مكرر — اختر الطرف من القائمة أولًا'; errEl.style.display = 'block'; }
      return;
    }
    input.partyId = matches.length > 1 ? picked : resolveLedgerPartyId(input.kind, input.partyName);
    try{
      await MatgarCollections.createLedgerMove(input);
      ledgerLoadedAt = 0;
      toast('تم تسجيل الحركة في الدفتر');
      renderLedgerCard();
    }catch(e){
      toast('تعذر تسجيل الحركة — ' + (e.message || 'حاول مرة أخرى'));
    }
  });
}
/* ---------------- العملاء ---------------- */
function customerRowHtml(customer){
  return `<div class="row between" style="padding:9px 0;border-bottom:1px solid var(--line-soft);gap:10px;flex-wrap:wrap;">
    <div style="min-width:0;">
      <div style="font-weight:700;">${esc(customer.name || 'عميل')} <span class="muted num">${esc(customer.phone || customer.id)}</span></div>
      <div class="muted" style="font-size:12.5px;">${esc(customer.address || 'بلا عنوان')} · طلبات: ${esc(customer.ordersCount || 0)} · مشتريات: ${money(customer.totalSpent || 0)}</div>
    </div>
    <div class="row" style="gap:8px;align-items:center;">
      <button class="btn btn-outline btn-sm" data-customer-open="${esc(customer.id)}" type="button">سجل الطلبات</button>
      <button class="btn btn-ghost btn-sm" data-customer-edit="${esc(customer.id)}" type="button">تعديل</button>
      <button class="btn btn-danger btn-sm" data-customer-delete="${esc(customer.id)}" type="button">حذف</button>
    </div>
  </div>`;
}
let customersRenderSeq = 0;
async function renderCustomers(){
  const wrap = document.getElementById('customersList');
  const meta = document.getElementById('customersMeta');
  if(!wrap || currentUser?.role !== 'admin') return;
  const seq = ++customersRenderSeq;
  const term = String(document.getElementById('customersSearch')?.value || '').trim();
  const phoneTerm = MatgarUtils.normalizeCustomerPhone(term);
  // قائمة معروضة أصلًا تبقى مكانها أثناء البحث/التحديث بدل وميض
  // «جارٍ التحميل» وقفزة تخطيط مع كل حرف؛ التحميل الصريح لأول مرة فقط.
  wrap.setAttribute('aria-busy', 'true');
  if(!wrap.querySelector('.card')) wrap.innerHTML = '<div class="empty">جارٍ تحميل العملاء...</div>';
  try{
    let list = await loadCustomers(false);
    // بحث برقم كامل غير موجود في القائمة المسقوفة: قراءة مستند واحد.
    if(phoneTerm && !list.some(c => MatgarUtils.sameId(c.id, phoneTerm))){
      const found = await MatgarCollections.getCustomerByPhone(phoneTerm);
      if(found) list = [found, ...list];
    }
    if(seq !== customersRenderSeq) return; // بحث أحدث سبق هذا الرسم
    // د-تحسين: البحث مقصور على 20 نتيجة — عرض 500 عميل دفعة
    // واحدة كان تعدادًا يثقل الصفحة. بلا بحث: أول 20 من القائمة.
    // المرحلة 4: المؤرشفون (deleted) خارج القائمة الرئيسية،
    // في قسم «محذوفون» أسفلها مع زر استعادة — الحذف أرشفة لا مسح.
    const activeList = list.filter(c => !MatgarUtils.isDeletedFlag(c.deleted));
    const archivedList = list.filter(c => MatgarUtils.isDeletedFlag(c.deleted));
    const filtered = term
      ? MatgarUtils.customerSearchResults(activeList, term, 20)
      : activeList.slice(0, 20);
    if(meta){
      meta.textContent = term
        ? `معروض ${filtered.length} عميل مطابق للبحث (حد العرض 20) من ${activeList.length} محمّلين. البحث برقم كامل يصل لأي عميل ولو خارج القائمة.`
        : `معروض ${filtered.length} عميل من أحدث ${activeList.length} محمّلين (سقف العرض 20). ابحث بالاسم أو الرقم لتصل لأي عميل.`;
    }
    const archivedHtml = (!term && archivedList.length)
      ? `<div class="card" style="padding:6px 14px;margin-top:12px;background:var(--surface);"><div class="muted" style="padding:8px 0;"><b>محذوفون (${archivedList.length})</b> — مؤرشفون، فواتيرهم محفوظة، ويمكن استعادتهم.</div>${archivedList.slice(0, 20).map(c => `<div class="row between" style="padding:9px 0;border-bottom:1px solid var(--line-soft);gap:10px;flex-wrap:wrap;"><div style="min-width:0;"><div style="font-weight:700;">${esc(c.name || 'عميل')} <span class="muted num">${esc(c.phone || c.id)}</span></div><div class="muted" style="font-size:12.5px;">طلبات: ${esc(MatgarUtils.legacyNum(c.ordersCount))} · مشتريات: ${money(MatgarUtils.legacyNum(c.totalSpent))}</div></div><button class="btn btn-outline btn-sm" data-customer-restore="${esc(c.id)}" type="button">استعادة</button></div>`).join('')}</div>`
      : '';
    wrap.innerHTML = (filtered.length
      ? `<div class="card" style="padding:6px 14px;">${filtered.map(customerRowHtml).join('')}</div>`
      : '<div class="empty">لا يوجد عملاء مطابقون. أضف عميلًا أو ابحث برقم تليفون كامل.</div>') + archivedHtml;
    recordHealthSuccess('تحميل العملاء');
  }catch(e){
    if(seq !== customersRenderSeq) return;
    wrap.innerHTML = '<div class="empty">تعذر تحميل العملاء — تحقق من الاتصال وحاول مرة أخرى.</div>';
    recordHealthError('تحميل العملاء', e);
  }finally{
    if(seq === customersRenderSeq) wrap.removeAttribute('aria-busy');
  }
}
function openCustomerForm(customer){
  const isEdit = !!customer;
  openModal(`
    <div class="modal-title">${isEdit ? 'تعديل عميل' : 'إضافة عميل'}</div>
    <div class="field"><label for="cu_name">اسم العميل</label><input id="cu_name" value="${esc(customer?.name || '')}"></div>
    <div class="field"><label for="cu_phone">رقم التليفون (مفتاح العميل)</label><input id="cu_phone" type="tel" inputmode="tel" value="${esc(customer?.phone || customer?.id || '')}" ${isEdit ? 'disabled' : ''}></div>
    <div class="field"><label for="cu_address">العنوان</label><input id="cu_address" value="${esc(customer?.address || '')}"></div>
    ${isEdit ? `<div class="muted" style="margin-bottom:10px;">الطلبات: ${esc(customer.ordersCount || 0)} · إجمالي المشتريات: ${money(customer.totalSpent || 0)}</div>` : ''}
    <button class="btn btn-primary btn-block" id="saveCustomerBtn" type="button">حفظ العميل</button>
  `);
  document.getElementById('saveCustomerBtn').addEventListener('click', async () => {
    const profile = {
      name: document.getElementById('cu_name').value.trim(),
      phone: document.getElementById('cu_phone').value.trim(),
      address: document.getElementById('cu_address').value.trim()
    };
    if(!profile.name){ toast('اكتب اسم العميل'); return; }
    if(!MatgarUtils.normalizeCustomerPhone(profile.phone)){ toast('رقم تليفون العميل غير صالح'); return; }
    try{
      // تمرير معرّف المستند الخام: بدونه يكتب التعديل مستندًا
      // جديدًا بالمفتاح المطبَّع ويبقى القديم فيُظهر العميل مكررًا.
      await MatgarCollections.saveCustomer(profile, { existingId: customer?.docId || customer?.id });
      customersLoadedAt = 0;
      closeModal();
      toast('تم حفظ العميل');
      renderCustomers();
    }catch(e){
      if(e.code === 'CUSTOMER_NAME_CONFLICT'){
        const ok = await confirmInApp('اسم مختلف لنفس التليفون', e.message + '\nعايز تغيّر الاسم المحفوظ؟', 'غيّر الاسم');
        if(!ok){ toast('ما اتغيرش حاجة — الاسم المحفوظ زي ما هو'); return; }
        try{
          await MatgarCollections.saveCustomer(profile, { allowRename: true, existingId: customer?.docId || customer?.id });
          customersLoadedAt = 0;
          closeModal();
          toast('تم تحديث اسم العميل');
          renderCustomers();
        }catch(e2){
          toast('تعذر حفظ العميل — ' + (e2.message || 'حاول مرة أخرى'));
        }
        return;
      }
      toast('تعذر حفظ العميل — ' + (e.message || 'حاول مرة أخرى'));
    }
  });
}
async function openCustomerHistory(customerId){
  const customer = MatgarUtils.findById(customersCache, customerId)
    || await MatgarCollections.getCustomerByPhone(customerId).catch(() => null);
  openModal(`
    <div class="modal-title">${esc(customer?.name || 'عميل')} · <span class="num">${esc(customer?.phone || customerId)}</span></div>
    <div class="muted" style="margin-bottom:10px;">${esc(customer?.address || 'بلا عنوان')} · الطلبات: ${esc(customer?.ordersCount || 0)} · إجمالي المشتريات: ${money(customer?.totalSpent || 0)}</div>
    <div id="customerHistoryList"><div class="empty">جارٍ تحميل طلبات العميل...</div></div>
  `);
  try{
    const sales = await MatgarCollections.listCustomerSales(customerId, 50);
    const wrap = document.getElementById('customerHistoryList');
    if(!wrap) return;
    wrap.innerHTML = sales.length ? sales.map(sale => `
      <div class="row between" style="padding:7px 0;border-bottom:1px solid var(--line-soft);font-size:13px;">
        <div>
          <div style="font-weight:700;">فاتورة #${esc(sale.invoiceNo ?? '—')} ${MatgarUtils.isReturned(sale.returned) ? '<span class="pill pill-bad">مرتجعة</span>' : ''} ${sale.deliveryStatus ? `<span class="pill">${esc(DELIVERY_STATUS[sale.deliveryStatus]?.label || sale.deliveryStatus)}</span>` : ''}</div>
          <div class="muted">${fmtDateShort(sale.date)}${Number(sale.loyaltyDiscount) > 0 ? ` · خصم نقاط تاريخي ${money(sale.loyaltyDiscount)}` : ''}${Number(sale.deliveryFee) > 0 ? ` · توصيل ${money(sale.deliveryFee)}` : ''}</div>
        </div>
        <strong class="num">${money(sale.total)}</strong>
      </div>`).join('')
      : '<div class="empty">لا توجد طلبات مسجلة لهذا العميل بعد.</div>';
  }catch(e){
    const wrap = document.getElementById('customerHistoryList');
    if(wrap) wrap.innerHTML = '<div class="empty">تعذر تحميل طلبات العميل.</div>';
  }
}
document.getElementById('customersSearch')?.addEventListener('input', debounce(() => renderCustomers(), 250));
document.getElementById('addCustomerBtn')?.addEventListener('click', () => openCustomerForm(null));
document.getElementById('exportCustomersBtn')?.addEventListener('click', async () => {
  if(currentUser?.role !== 'admin'){ toast('تصدير العملاء للمدير فقط'); return; }
  try{
    const list = await loadCustomers(true);
    const bytes = MatgarUtils.buildStyledXlsx([{
      name: 'العملاء', landscape: true, freezeRows: 2, printTitleRows: 2,
      colWidths: [26, 18, 40, 14, 18],
      rows: [
        [{ v: `عملاء ${state.settings.storeName || 'مطعم وكافيه العشري'}`, style: 'title', span: 5 }],
        ['الاسم', 'التليفون', 'العنوان', 'عدد الطلبات', 'إجمالي المشتريات']
          .map(v => ({ v, style: 'header' })),
        ...list.map(c => [
          { v: c.name || '', style: 'label' },
          { v: c.phone || c.id, style: 'center' },
          { v: c.address || '', style: 'text' },
          { v: MatgarUtils.legacyNum(c.ordersCount), style: 'int' },
          { v: MatgarUtils.legacyNum(c.totalSpent), style: 'money' }
        ])
      ]
    }]);
    downloadXlsxFile(bytes, `عملاء-العشري-${new Date().toISOString().slice(0, 10)}.xlsx`);
    toast(`تم تصدير ${list.length} عميل (أحدث 500 كحد أقصى)`);
  }catch(e){
    toast('تعذر تصدير العملاء — تحقق من الاتصال');
  }
});
document.getElementById('customersList')?.addEventListener('click', async e => {
  const openBtn = e.target.closest('[data-customer-open]');
  const editBtn = e.target.closest('[data-customer-edit]');
  const deleteBtn = e.target.closest('[data-customer-delete]');
  if(openBtn) openCustomerHistory(openBtn.getAttribute('data-customer-open'));
  if(editBtn){
    const customer = customersCache
      .find(c => MatgarUtils.sameId(c.id, editBtn.getAttribute('data-customer-edit')));
    if(customer) openCustomerForm(customer);
  }
  if(deleteBtn){
    const id = deleteBtn.getAttribute('data-customer-delete');
    const customer = MatgarUtils.findById(customersCache, id);
    if(!await confirmInApp('أرشفة عميل', `أرشفة العميل ${customer?.name || id}؟ سجله وفواتيره تبقى محفوظة، ويمكن استعادته من قسم «محذوفون» أسفل القائمة.`, 'أرشفة العميل')) return;
    try{
      // المرحلة 4: الحذف أرشفة (deleted) لا مسح نهائي.
      await MatgarCollections.archiveCustomer(customer?.docId || id);
      customersLoadedAt = 0;
      logAudit('أرشفة عميل', 'customers', { phone: id });
      toast('تم أرشفة العميل — يمكن استعادته من قسم المحذوفين');
      renderCustomers();
    }catch(err){
      toast('تعذر أرشفة العميل — الأرشفة للمدير فقط');
    }
  }
  const restoreBtn = e.target.closest('[data-customer-restore]');
  if(restoreBtn){
    const id = restoreBtn.getAttribute('data-customer-restore');
    try{
      await MatgarCollections.restoreCustomer(id);
      customersLoadedAt = 0;
      logAudit('استعادة عميل', 'customers', { phone: id });
      toast('تم استعادة العميل');
      renderCustomers();
    }catch(err){
      toast('تعذر استعادة العميل — تحقق من الاتصال');
    }
  }
});

/* ================= ملخص واتساب يومي =================
   للمدير فقط. بلا API مدفوع وبلا إرسال تلقائي صامت. رابط wa.me نص
   فقط ولا يحمل مرفقًا أبدًا — لذلك زر واحد واضح: يبني ملف Excel
   بملخص اليوم، فإن دعم المتصفح مشاركة الملفات (Web Share API)
   شارك الملف + النص مباشرة؛ وإلا نزّل الملف ثم فتح واتساب بالنص
   ويرفق المدير الملف يدويًا من المحادثة. المدير يضغط إرسال بنفسه.
   الأرقام من البيانات المحمّلة أصلًا — صفر قراءات إضافية. */
function buildDailySummaryXlsx(){
  // يوم الملخص بتوقيت القاهرة (المرحلة 3-1) لا بتوقيت الجهاز.
  const start = MatgarUtils.cairoDayStartMs(Date.now());
  const end = MatgarUtils.cairoNextDayStartMs(start);
  const previous = MatgarUtils.cairoDayStartMs(start - 3600 * 1000);
  const report = cachedPeriodReport(start, end, previous, start);
  const partial = !isHistoryCompleteFromMs(start);
  const comparisonPartial = !isHistoryCompleteFromMs(previous);
  // عيب 34: اسم الملف كان تاريخ UTC — بعد منتصف الليل محليًا وقبل
  // منتصف ليل UTC يسمّى ملخص «اليوم» بتاريخ الغد؛ التاريخ المحلي من
  // start (منتصف الليل المحلي) يطابق يوم الملخص نفسه.
  const dateKey = MatgarUtils.cairoDateKey(start);
  const sheets = MatgarUtils.periodReportXlsxSheets(report, {
    title: 'ملخص اليوم',
    storeName: state.settings.storeName || 'مطعم وكافيه العشري',
    periodLabel: new Date().toLocaleDateString('ar-EG'),
    generatedLabel: new Date().toLocaleDateString('ar-EG'),
    partial, comparisonPartial
  });
  return {
    bytes: MatgarUtils.buildStyledXlsx(sheets),
    filename: `ملخص-اليوم-${dateKey}${partial || comparisonPartial ? '-جزئي' : ''}.xlsx`
  };
}
async function openWhatsappDailySummary(){
  if(!currentUser || currentUser.role !== 'admin'){
    toast('ملخص الواتساب اليومي للمدير فقط');
    return;
  }
  const result = MatgarUtils.whatsappDailyLink({
    ownerWhatsapp: state.settings.ownerWhatsapp || '',
    storeName: state.settings.storeName || 'مطعم وكافيه العشري',
    currency: state.settings.currency || 'ج.م',
    sales: state.sales,
    expenses: state.expenses,
    products: state.products,
    shifts: state.shifts,
    // فواتير الأوفلاين المعلقة تُذكر في الملخص كجزئية حتى المزامنة
    // (عيب 15): قراءة الطابور هنا لا قراءة Firestore إضافية.
    queueItems: (window.MatgarOfflineQueue)
      ? await window.MatgarOfflineQueue.list().catch(() => [])
      : [],
    nowMs: Date.now()
  });
  if(!result.ok){
    toast(result.reason);
    return;
  }
  const { bytes, filename } = buildDailySummaryXlsx();
  let file = null;
  try{ file = new File([bytes], filename, { type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); }catch(_e){ file = null; }
  let canShareFiles = false;
  try{ canShareFiles = !!(file && navigator.canShare && navigator.canShare({ files:[file] })); }catch(_e){ canShareFiles = false; }
  const plan = MatgarUtils.whatsappExcelSharePlan({ canShareFiles });
  if(file && plan.mode === 'share-file'){
    try{
      await navigator.share({ files:[file], text: result.message, title:'ملخص اليوم' });
      toast('تمت المشاركة — اختر واتساب وأرسل الملخص');
      return;
    }catch(e){
      if(e && e.name === 'AbortError') return; // ألغى المدير نافذة المشاركة بنفسه
      // أي فشل آخر يسقط للمسار الاحتياطي: تنزيل ثم واتساب بالنص
    }
  }
  downloadXlsxFile(bytes, filename);
  toast(plan.note);
  window.open(result.href, '_blank', 'noopener');
}

/* ================= PHONE STORE OVERVIEW =================
   شاشة متابعة سريعة لصاحب المحل على الفون، ومتاحة أيضًا من تنقل
   الديسكتوب. كل أرقامها من state المحمّلة أصلًا (نافذة 90 يومًا
   والاشتراكات الحالية) — لا قراءات Firestore إضافية عند فتحها أو
   تحديثها. الحساب النقي في MatgarUtils.storeOverviewSummary يفرض
   الصلاحيات: المدير يرى المحل، والكاشير يرى مبيعاته وورديته فقط. */
function overviewWaitLabel(minutes){
  if(minutes < 1) return 'منذ أقل من دقيقة';
  if(minutes === 1) return 'منذ دقيقة';
  if(minutes === 2) return 'منذ دقيقتين';
  if(minutes < 60) return `منذ ${minutes} دقيقة`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `منذ ${hours} ساعة و${rest} دقيقة` : `منذ ${hours} ساعة`;
}
/* ---------------- نظرة عامة ---------------- */
function renderOverview(){
  const wrap = document.getElementById('overviewContent');
  if(!wrap || !currentUser) return;
  const summary = MatgarUtils.storeOverviewSummary({
    sales: state.sales,
    products: state.products,
    shifts: state.shifts,
    expenses: state.expenses,
    currentUser,
    nowMs: Date.now(),
    returnAdjustments: state.returnAdjustments
  });
  const subtitle = document.getElementById('overviewSubtitle');
  if(subtitle) subtitle.textContent = summary.isAdmin
    ? 'حال المحل الآن في نظرة سريعة'
    : 'مبيعاتك وورديتك الآن في نظرة سريعة';
  const change = summary.today.changePercent;
  const changeText = change === null
    ? (summary.today.yesterdayTotal > 0 ? '' : 'لا توجد مبيعات أمس للمقارنة')
    : `${change >= 0 ? 'أعلى' : 'أقل'} من أمس بنسبة ${Math.abs(change).toFixed(1)}٪`;
  const shift = summary.shift;
  const kitchen = summary.kitchen;
  const lowStockNames = summary.lowStock.slice(0, 6);
  wrap.innerHTML = `
    <section class="overview-hero card" aria-label="مبيعات اليوم">
      <div class="overview-eyebrow">${summary.isAdmin ? 'مبيعات اليوم' : 'مبيعاتك اليوم'}</div>
      <div class="overview-total num">${money(summary.today.total)}</div>
      <div class="overview-compare ${change !== null && change < 0 ? 'is-down' : 'is-up'}">
        ${esc(changeText)}${summary.today.yesterdayTotal > 0 ? ` · أمس ${money(summary.today.yesterdayTotal)}` : ''}
      </div>
      <div class="overview-metrics">
        <div><strong class="num">${summary.today.count}</strong><span>فاتورة اليوم</span></div>
        <div><strong class="num">${money(summary.today.average)}</strong><span>متوسط الفاتورة</span></div>
      </div>
    </section>
    ${monthlySummaryBannerHtml()}

    <div class="overview-grid">
      <section class="overview-card card" aria-label="الوردية المفتوحة">
        <div class="overview-card-head"><h2>الوردية</h2><span class="pill ${shift ? 'pill-ok' : 'pill-warn'}">${shift ? 'مفتوحة' : 'غير مفتوحة'}</span></div>
        ${shift ? `
          <div class="overview-big num">#${esc(shift.shiftNo ?? '—')}</div>
          <div class="overview-lines">
            <div><span>بدأت</span><strong>${esc(fmtDateShort(shift.openedAtMs))}</strong></div>
            ${shift.openedByName ? `<div><span>فتحها</span><strong>${esc(shift.openedByName)}</strong></div>` : ''}
            <div><span>مبيعات الوردية</span><strong class="num">${money(shift.salesTotal)}</strong></div>
            <div><span>عدد فواتير الوردية</span><strong class="num">${shift.salesCount}</strong></div>
            <div><span>النقد المتوقع الآن</span><strong class="num">${money(shift.expectedCash)}</strong></div>
            ${shift.openShiftCount > 1 ? `<div><span>ورديات مفتوحة أخرى</span><strong class="num">${shift.openShiftCount - 1}</strong></div>` : ''}
          </div>` : '<p class="overview-empty">لا توجد وردية مفتوحة الآن.</p>'}
      </section>

      <section class="overview-card card" aria-label="طلبات المطبخ المعلقة">
        <div class="overview-card-head"><h2>المطبخ</h2><span class="pill ${kitchen.total ? 'pill-warn' : 'pill-ok'}">${kitchen.total} معلق</span></div>
        <div class="overview-kitchen-counts">
          <div><strong class="num">${kitchen.counts.new}</strong><span>جديد</span></div>
          <div><strong class="num">${kitchen.counts.preparing}</strong><span>قيد التحضير</span></div>
          <div><strong class="num">${kitchen.counts.ready}</strong><span>جاهز</span></div>
        </div>
        ${kitchen.oldest
          ? `<p class="overview-note">أقدم طلب منتظر <strong>#${esc(kitchen.oldest.invoiceNo ?? '—')}</strong> · ${esc(overviewWaitLabel(kitchen.oldest.waitMinutes))}</p>`
          : '<p class="overview-empty">لا توجد طلبات معلقة في المطبخ.</p>'}
      </section>
    </div>

    ${summary.isAdmin ? `
    <section class="overview-card card" aria-label="تنبيهات المخزون">
      <div class="overview-card-head"><h2>تنبيهات المخزون</h2><span class="pill ${summary.lowStock.length ? 'pill-bad' : 'pill-ok'}">${summary.lowStock.length} صنف</span></div>
      ${summary.lowStock.length ? `
        <div class="overview-stock-list">
          ${lowStockNames.map(product => `
            <div class="overview-list-row">
              <span>${esc(product.name)}</span>
              <strong class="num ${product.servings <= 0 ? 'text-danger' : ''}">${product.servings <= 0 ? 'نافد' : `${product.servings} ${product.hasRecipe ? 'حصة' : esc(product.unit)}`}</strong>
            </div>`).join('')}
        </div>
        ${summary.lowStock.length > lowStockNames.length ? `<p class="overview-note">و${summary.lowStock.length - lowStockNames.length} صنف آخر يحتاج متابعة.</p>` : ''}`
        : '<p class="overview-empty">لا توجد أصناف منخفضة أو نافدة الآن.</p>'}
    </section>` : ''}

    <div class="overview-grid">
      <section class="overview-card card" aria-label="الأكثر طلبًا اليوم">
        <div class="overview-card-head"><h2>الأكثر طلبًا اليوم</h2></div>
        ${summary.topItems.length ? `<div class="overview-list">
          ${summary.topItems.map((item, index) => `
            <div class="overview-list-row"><span><b class="overview-rank num">${index + 1}</b>${esc(item.name)}</span><strong class="num">${item.qty} · ${money(item.revenue)}</strong></div>`).join('')}
        </div>` : '<p class="overview-empty">لا توجد مبيعات اليوم بعد.</p>'}
      </section>

      <section class="overview-card card" aria-label="آخر الفواتير">
        <div class="overview-card-head"><h2>آخر الفواتير</h2></div>
        ${summary.latestSales.length ? `<div class="overview-list">
          ${summary.latestSales.map(sale => `
            <div class="overview-list-row overview-invoice-row">
              <span><strong>#${esc(sale.invoiceNo ?? '—')}</strong>${MatgarUtils.isReturned(sale.returned) ? ' <span class="pill pill-bad">مرتجعة</span>' : ''}<small>${esc(fmtDateShort(sale.date))} · ${esc(sale.paymentMethod)}${MatgarUtils.isDeliverySale(sale) ? ` · 🚴 ${esc(MatgarUtils.deliveryCustomerSummary(sale).name)}` : ''}</small></span>
              <strong class="num">${money(sale.total)}</strong>
            </div>`).join('')}
        </div>` : '<p class="overview-empty">لا توجد فواتير بعد.</p>'}
      </section>
    </div>

    ${summary.isAdmin ? `
    <section class="overview-card card" aria-label="ملخص واتساب اليومي">
      <div class="overview-card-head"><h2>ملخص واتساب اليومي</h2></div>
      <p class="overview-note">يفتح واتساب برسالة ملخص اليوم جاهزة على رقم صاحب المحل، وأنت تضغط إرسال بنفسك — لا إرسال تلقائيًا صامتًا.</p>
      <button type="button" class="btn btn-primary btn-block" data-whatsapp-daily>ملخص اليوم واتساب + Excel</button>
    </section>` : ''}

    <nav class="overview-actions" aria-label="أزرار سريعة">
      <button type="button" class="btn btn-primary" data-overview-nav="cashier"><span aria-hidden="true">🧾</span> الكاشير</button>
      <button type="button" class="btn btn-outline" data-overview-nav="kitchen"><span aria-hidden="true">👨‍🍳</span> المطبخ</button>
      ${summary.isAdmin
        ? '<button type="button" class="btn btn-outline" data-overview-nav="reports"><span aria-hidden="true">📊</span> التقارير</button>'
        : '<button type="button" class="btn btn-outline" data-overview-nav="tables"><span aria-hidden="true">🪑</span> الطاولات</button>'}
    </nav>`;
}

/* ================= NAV ================= */
// د-9: نقطة دخول شاشة العملاء — زر الرجوع يعود إليها لا للتقارير دائمًا.
let customersEntryView = 'reports';
const PAGE_CONTEXT = {
  overview: ['نظرة عامة','حال المحل الآن في نظرة سريعة'],
  cashier: ['الكاشير','استقبال طلبات الصالة والسفري والتوصيل والاستلام'],
  stock: ['المخزون','متابعة الكميات والإضافات والنواقص'],
  products: ['المنيو','إضافة وتعديل واستيراد أصناف المطعم والكافيه'],
  kitchen: ['المطبخ','طلبات الصالة والتوصيل المفتوحة — كل طلب بطاقة بمرحلته، والأقدم أولًا'],
  tables: ['الطاولات','متابعة إشغال طاولات الصالة'],
  reports: ['التقارير','قراءة أداء المطعم والمبيعات'],
  customers: ['العملاء','بحث بالتليفون وسجل طلبات كل عميل']
};
function updatePageContext(view){
  // د-11: العنوان والوصف من مصدر واحد (PAGE_CONTEXT) — لا اسمين
  // لشاشة واحدة في موضعين. الإنجليزية من قاموس الترجمة نفسه.
  const context = PAGE_CONTEXT[view] || PAGE_CONTEXT.cashier;
  const title = document.getElementById('pageTitle');
  const subtitle = document.getElementById('pageSubtitle');
  const english = typeof getWelcomeLanguage === 'function' && getWelcomeLanguage() === 'en';
  const titleText = english ? (PLATFORM_TRANSLATIONS[context[0]] || context[0]) : context[0];
  const subtitleText = english ? (PLATFORM_TRANSLATIONS[context[1]] || context[1]) : context[1];
  if(title) title.textContent = titleText;
  if(subtitle) subtitle.textContent = subtitleText;
  document.title = `${titleText} · ${state.settings.storeName || 'مطعم وكافيه العشري'}`;
}
// حركات المخزون بلا اشتراك لحظي (توفير قراءات اللقطة الأولى): تُحدَّث
// نافذًا عند فتح شاشة المخزون إن مرت 5 دقائق على آخر جلب، فتصل حركات
// الأجهزة الأخرى دون دفع ثمن اشتراك دائم.
async function maybeRefreshMoves(){
  if(!COLLECTIONS_BACKEND_ENABLED || !db || !currentUser || currentUser.role === 'cashier' || !navigator.onLine) return;
  // المرحلة 3-8: أول فتح بعد الدخول يجلب النافذة كاملة مرة واحدة
  // (الدخول لم يجلب شيئًا)؛ بعدها التحديث التزايدي المعتاد.
  if(!movesLoaded){
    try{
      const full = await MatgarCollections.fetchMovesWindow(historyWindowStartMs || undefined);
      lastMovesFetchAt = Date.now();
      movesLoaded = true;
      movesRefreshFailed = false;
      recordHealthSuccess('moves-refresh');
      state.moves = mergeHistoryItems(state.moves, full.map(item => ({ ...item, date: Number(item.date || 0) || (item.createdAt?.toMillis ? item.createdAt.toMillis() : 0) })))
        .slice(0, MatgarCollections.MOVES_HISTORY_LIMIT || 6000);
      if(activeView() === 'stock') renderStockView();
    }catch(e){
      movesRefreshFailed = true;
      lastMovesFetchAt = Date.now() - 4 * 60 * 1000;
      recordHealthError('moves-refresh', e);
      toast('تعذر تحديث حركات المخزون — المعروض قد يكون قديمًا');
      if(activeView() === 'stock') renderStockView();
    }
    return;
  }
  if(Date.now() - lastMovesFetchAt < 5 * 60 * 1000) return;
  try{
    // تحديث تزايدي: حركات ما بعد آخر جلب فقط (مع دقيقة تداخل للأمان)،
    // بدل إعادة قراءة سقف 6000 حركة عند كل فتح لشاشة المخزون.
    const sinceMs = Math.max(historyWindowStartMs || 0, lastMovesFetchAt - 60 * 1000);
    const fresh = await MatgarCollections.fetchMovesWindow(sinceMs);
    lastMovesFetchAt = Date.now();
    movesRefreshFailed = false;
    recordHealthSuccess('moves-refresh');
    state.moves = mergeHistoryItems(state.moves, fresh.map(item => ({ ...item, date: Number(item.date || 0) || (item.createdAt?.toMillis ? item.createdAt.toMillis() : 0) })))
      .slice(0, MatgarCollections.MOVES_HISTORY_LIMIT || 6000);
    if(activeView() === 'stock') renderStockView();
  }catch(e){
    // ت-17: الفشل يُعلَن ويُعلَّم على شاشة المخزون، وإعادة المحاولة
    // بعد دقيقة لا عند كل فتح (لا إزعاج متكرر).
    movesRefreshFailed = true;
    lastMovesFetchAt = Date.now() - 4 * 60 * 1000;
    recordHealthError('moves-refresh', e);
    toast('تعذر تحديث حركات المخزون — المعروض قد يكون قديمًا');
    if(activeView() === 'stock') renderStockView();
  }
}

function activeView(){
  return document.querySelector('nav.tabbar button.active')?.getAttribute('data-view')
    || document.querySelector('.view.active')?.id?.replace('view-', '')
    || 'cashier';
}
function renderView(view){
  if(view === 'overview') renderOverview();
  else if(view === 'cashier'){
    (window.renderPosChips || renderPosChips)();
    (window.renderPosList || renderPosList)();
    renderCart(); renderParkedSection();
  }
  else if(view === 'stock') renderStockView();
  else if(view === 'products') renderProdMgmt();
  else if(view === 'kitchen') renderKitchen();
  else if(view === 'tables') renderTables();
  else if(view === 'reports') renderReports();
  else if(view === 'customers') renderCustomers();
  refreshMoreButtons();
}

// د-10: زر «المزيد» الثابت يُخفى حين لا يوجد المزيد — قائمة
// قصيرة (6 عناصر أو أقل) تجعله زرًا ميتًا. يُستدعى بعد كل رسم.
function refreshMoreButtons(){
  document.querySelectorAll('.more-btn[data-more-for]').forEach(btn => {
    const target = document.getElementById(btn.getAttribute('data-more-for'));
    if(!target){ btn.style.display = 'none'; return; }
    const count = target.children.length;
    const expanded = target.classList.contains('expanded');
    // موسَّعة: الزر يبقى «أقل» للطي؛ مطوية وقصيرة: لا داعي للزر.
    btn.style.display = (expanded || count > 6) ? '' : 'none';
    if(expanded) btn.textContent = 'أقل ▴';
  });
}

let viewHistory = null; // سجل شاشات زر رجوع الهاتف (المرحلة 2ب/5)
function selectView(view, options){
  const btn = document.querySelector(`nav.tabbar button[data-view="${view}"]`);
  const section = document.getElementById('view-' + view);
  // شاشة العملاء بلا زر في الشريط السفلي (سبعة أزرار حد الفون) —
  // تُفتح من التقارير والإعدادات، فغياب الزر لا يمنع فتحها.
  if(!section || (btn && btn.classList.contains('hidden'))) return false;
  if(view === 'customers' && currentUser?.role !== 'admin') return false;
  // د-9: سجّل الشاشة التي جئنا منها قبل التبديل — زر الرجوع في
  // العملاء يعود إليها.
  if(view === 'customers'){
    const prev = activeView();
    if(prev && prev !== 'customers') customersEntryView = prev;
  }
  document.querySelectorAll('nav.tabbar button').forEach(b => { b.classList.remove('active'); b.removeAttribute('aria-current'); });
  if(btn){ btn.classList.add('active'); btn.setAttribute('aria-current', 'page'); }
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  section.classList.add('active');
  document.getElementById('app')?.classList.toggle('overview-active', view === 'overview');
  updatePageContext(view);
  document.getElementById('checkoutBar').style.display = (view==='cashier' && cart.length) ? 'block' : 'none';
  // الشاشة تُرسم عند فتحها (renderAll لم يعد يرسم الكل في الخلفية).
  renderView(view);
  // التنقل يبدأ من أعلى الشاشة الجديدة: البقاء في موضع تمرير شاشة
  // طويلة سابقة (تقارير) داخل شاشة قصيرة قفزة مربكة.
  window.scrollTo({ top: 0, behavior: 'auto' });
  if(view === 'stock') maybeRefreshMoves();
  applyPlatformLanguage(section);
  // زر رجوع الهاتف (المرحلة 2ب/5): كل تنقل أمامي يدفع حالة
  // في سجل المتصفح؛ الرجوع (fromBack) لا يدفع.
  if(!options || !options.fromBack){
    if(!viewHistory) viewHistory = MatgarUtils.createViewHistory(view);
    else if(viewHistory.push(view)){
      try{ history.pushState({ view }, ''); }catch(_e){}
    }
  }
  return true;
}
document.querySelector('nav.tabbar').addEventListener('click', e => {
  const btn = e.target.closest('button[data-view]');
  if(btn) selectView(btn.getAttribute('data-view'));
});
// زر رجوع الهاتف: نافذة مفتوحة تُغلق أولًا، وإلا رجوع صفحة
// داخل المنصة؛ في الجذر يبقى في المنصة لا يخرج منها (نقطة
// بيع — خروج بالخطأ أثناء وردية يضيّع السلة في الذاكرة).
// بعد كل رجوع تُعاد دفع الحالة الحالية حتى يبقى للرجوع هدف
// داخل المنصة دائمًا.
window.addEventListener('popstate', () => {
  if(document.getElementById('modalBack')?.classList.contains('open')){
    closeModal();
    try{ history.pushState({ view: activeView() }, ''); }catch(_e){}
    return;
  }
  if(viewHistory){
    const prev = viewHistory.back();
    if(prev) selectView(prev, { fromBack: true });
  }
  try{ history.pushState({ view: activeView() }, ''); }catch(_e){}
});
document.getElementById('overviewContent')?.addEventListener('click', async e => {
  if(e.target.closest('[data-whatsapp-daily]')){ openWhatsappDailySummary(); return; }
  const btn = e.target.closest('button[data-overview-nav]');
  if(btn) { selectView(btn.getAttribute('data-overview-nav')); return; }
  const openBtn = e.target.closest('[data-monthly-open]');
  const dismissBtn = e.target.closest('[data-monthly-dismiss]');
  if (openBtn) {
    periodReportMonth = { monthsAgo: 1 };
    clearPeriodChips();
    const range = periodReportRange();
    await ensureSalesHistoryForRange(range.previousStartMs, range.label);
    markMonthlySummarySeen(range.key);
    selectView('reports');
    document.getElementById('periodReportCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } else if (dismissBtn) {
    markMonthlySummarySeen(dismissBtn.getAttribute('data-monthly-dismiss'));
    renderOverview();
  }
});

/* ================= AUTH / LOGIN ================= */
function applyRolePermissions(){
  const isAdmin = currentUser && currentUser.role === 'admin';
  document.querySelectorAll('nav.tabbar button[data-admin-only]').forEach(btn => {
    btn.classList.toggle('hidden', !isAdmin);
  });
  if(!isAdmin){
    // الكاشير يبقى على أي شاشة مسموحة له (المتابعة/الكاشير/المطبخ/
    // الطاولات) أثناء التحديثات اللحظية؛ لا يُعاد للكاشير إلا إن كانت
    // الشاشة الحالية للمدير فقط.
    const activeButton = document.querySelector('nav.tabbar button.active');
    if(!activeButton || activeButton.classList.contains('hidden')){
      document.querySelectorAll('nav.tabbar button').forEach(b => { b.classList.remove('active'); b.removeAttribute('aria-current'); });
      const cashierBtn = document.querySelector('nav.tabbar button[data-view="cashier"]');
      cashierBtn.classList.add('active'); cashierBtn.setAttribute('aria-current', 'page');
      document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
      document.getElementById('view-cashier').classList.add('active');
      document.getElementById('app')?.classList.remove('overview-active');
    }
  }
  updatePageContext(document.querySelector('nav.tabbar button.active')?.getAttribute('data-view') || 'cashier');
}

function renderLoginScreen(){
  // لا نعتمد على قراءة users قبل تسجيل الدخول؛ قواعد Firestore الآمنة تمنع ذلك.
  // إنشاء أول حساب لا يظهر إلا برابط إعداد صريح ?setup=1.
  const setupMode = new URLSearchParams(location.search).get('setup') === '1';
  document.getElementById('loginNameField').style.display = setupMode ? 'block' : 'none';
  document.getElementById('loginTitle').textContent = setupMode ? 'إعداد المتجر لأول مرة' : 'تسجيل الدخول';
  document.getElementById('loginSubtitle').style.display = 'block';
  document.getElementById('loginSubtitle').textContent = setupMode ? 'أنشئ حساب المدير الأول' : 'ادخل بيانات حسابك للمتابعة';
  document.getElementById('loginSubmitBtn').textContent = setupMode ? 'إنشاء الحساب والدخول' : 'دخول إلى المنصة';
  document.getElementById('loginBrand').textContent = state.settings.storeName || 'مطعم وكافيه العشري';
  document.getElementById('loginMark').innerHTML =
    `<img src="${esc(safeLogoSrc() || 'icon-192.png')}" alt="">`;
  const pwInput = document.getElementById('l_password');
  pwInput.type = 'password';
  document.getElementById('togglePwBtn').textContent = '👁';
  document.getElementById('l_username').value = '';
  pwInput.value = '';
  document.getElementById('l_fullname').value = '';
  document.getElementById('loginError').style.display = 'none';
  const offlineHint = document.getElementById('offlineLoginHint');
  if(offlineHint) offlineHint.textContent = navigator.onLine
    ? 'بعد أول دخول ناجح على هذا الجهاز، يمكنك الدخول لاحقًا بدون إنترنت.'
    : 'أنت بدون إنترنت. استخدم نفس اسم المستخدم وكلمة المرور التي نجحت بها سابقًا على هذا الجهاز.';
}
document.getElementById('togglePwBtn').addEventListener('click', () => {
  const pwInput = document.getElementById('l_password');
  const btn = document.getElementById('togglePwBtn');
  const showing = pwInput.type === 'text';
  pwInput.type = showing ? 'password' : 'text';
  btn.textContent = showing ? '👁' : '🙈';
  btn.setAttribute('aria-label', showing ? 'إظهار كلمة المرور' : 'إخفاء كلمة المرور');
});
function showLoginScreen(){
  document.getElementById('splash').style.display = 'none';
  renderLoginScreen();
  document.getElementById('loginScreen').style.display = 'flex';
  document.getElementById('app').style.display = 'none';
}
function showApp(){
  document.getElementById('splash').style.display = 'none';
  document.getElementById('loginScreen').style.display = 'none';
  document.getElementById('app').style.display = '';
  applyRolePermissions();
  // على الفون يفتح التطبيق على متابعة المحل؛ بداية الديسكتوب كما هي.
  const phoneViewport = typeof window.matchMedia === 'function'
    ? window.matchMedia('(max-width: 759px)').matches
    : window.innerWidth <= 759;
  if(phoneViewport) selectView('overview');
  renderAll();
  renderStartupNotice();
  updatePageContext(document.querySelector('nav.tabbar button.active')?.getAttribute('data-view') || 'cashier');
  updateShiftBadge();
  startRealtimeSync();
  if(currentUser){
    logAudit('تسجيل دخول', 'session', { username: currentUser.username });
    // دخول ناجح أونلاين: يُختم الآن حتى لا يُطرد المستخدم اليومي
    // بعد 7 أيام من آخر إدخال كلمة مرور.
    if(navigator.onLine) stampLastOnlineUse();
    resetIdleTimer();
    restoreStashedCart();
  }
  syncAiKeyCloudStore();
  // مزامنة الطابور عند فتح التطبيق/الدخول، لا انتظار حدث online فقط.
  window.dispatchEvent(new Event('matgar:sync-offline-queue'));
}
/* بند 15: محادثة المساعد ونيات الطباعة ومفتاح Gemini وآخر خطأ
   بيع لا تبقى على جهاز مشترك بعد أي خروج (صريح أو عدم نشاط)،
   ولكل المستخدمين. كاش Firestore وطابور الأوفلاين يبقيان عمدًا
   لتشغيل الأوفلاين — مسحهما بزر «مسح بيانات الجهاز» الصريح. */
function clearSensitiveLocalDataOnLogout(){
  try{
    MatgarUtils.localKeysToClearOnLogout(Object.keys(localStorage))
      .forEach(key => { try{ localStorage.removeItem(key); }catch(_e){} });
  }catch(_e){}
}

/* بند 15: مسح بيانات الجهاز الصريح من الإعدادات. يعدّ طابور
   الأوفلاين أولًا: فشل القراءة يمنع المسح، ووجود عمليات غير
   مزامنة يظهر بعددها في التأكيد فلا تضيع بصمت. المسح نفسه:
   كاش Firestore (terminate ثم clearPersistence — بعدها التطبيق
   لا يعمل إلا بإعادة تحميل)، ومخزنا kv/outbox المحليان، ومفاتيح
   localStorage الحساسة، ثم خروج وإعادة تحميل لشاشة الدخول.
   كاش قشرة SW يبقى (كود فقط بلا بيانات، ومسحه يكسر فتح
   الأوفلاين). أي فشل جزئي يُعلن قبل إعادة التحميل لا يُخفى. */
async function wipeDeviceData(){
  if(saleInProgress || offlineSyncInProgress){
    toast('بيع أو مزامنة جارية الآن — انتظر اكتمالها قبل مسح بيانات الجهاز');
    return;
  }
  let records;
  try{
    records = window.MatgarOfflineQueue ? await window.MatgarOfflineQueue.list() : [];
  }catch(e){
    toast('تعذر قراءة طابور العمليات غير المزامنة — لم يُمسح شيء. أعد المحاولة بعد لحظات');
    return;
  }
  const queueCount = MatgarUtils.unsyncedQueueRecords(records).length;
  const warning = MatgarUtils.deviceWipeWarning(queueCount, navigator.onLine)
    + (db ? '' : '\nتنبيه: لا اتصال سحابي على هذا الجهاز الآن — البيانات المحلية قد تكون النسخة الوحيدة.');
  const confirmed = await confirmInApp('مسح بيانات الجهاز', warning,
    queueCount ? 'امسح رغم فقد الطابور' : 'مسح بيانات الجهاز');
  if(!confirmed) return;
  // قيد المسح قبل إنهاء الجلسة (القواعد تشترط مستخدمًا مسجلًا)،
  // بمهلة قصيرة حتى لا يعلّق المسح على شبكة بطيئة.
  if(currentUser){
    await Promise.race([
      logAudit('مسح بيانات الجهاز', 'session', { username: currentUser.username, queueCount }),
      new Promise(resolve => setTimeout(resolve, 2000))
    ]).catch(()=>{});
  }
  stopIdleTimer();
  stopRealtimeSync();
  const failures = [];
  if(db){
    try{
      await Promise.race([
        db.terminate().then(() => db.clearPersistence()),
        new Promise((_resolve, reject) => setTimeout(() => reject(new Error('wipe-timeout')), 10000))
      ]);
    }catch(e){ failures.push('كاش قاعدة البيانات'); }
  }
  try{
    const localDb = await idbOpen();
    await new Promise((resolve, reject) => {
      const tx = localDb.transaction(['kv', 'outbox'], 'readwrite');
      tx.objectStore('kv').clear();
      tx.objectStore('outbox').clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error || new Error('indexeddb-clear-failed'));
      tx.onabort = () => reject(tx.error || new Error('indexeddb-clear-aborted'));
    });
    localDb.close();
  }catch(e){ failures.push('التخزين المحلي'); }
  try{
    MatgarUtils.localKeysToClearOnDeviceWipe(Object.keys(localStorage))
      .forEach(key => { try{ localStorage.removeItem(key); }catch(_e){} });
    try{ sessionStorage.removeItem(MatgarUtils.PENDING_ONLINE_SALE_KEY); }catch(_e){}
  }catch(_e){}
  clearOfflineSession();
  customersCache = [];
  customersLoadedAt = 0;
  currentUser = null;
  currentUserFromOfflineSession = false;
  syncAiKeyCloudStore();
  setCart([]);
  if(auth){ try{ await auth.signOut(); }catch(_e){} }
  if(failures.length){
    await confirmInApp('لم يكتمل مسح الجهاز',
      'تعذر مسح: ' + failures.join('، ') + ' — غالبًا تبويب آخر للمنصة مفتوح على هذا الجهاز. أغلق كل التبويبات ثم أعد المسح بعد إعادة التحميل.',
      'إعادة التحميل الآن');
  }
  location.reload();
}

function logout(reason){
  const auditPromise = currentUser
    ? logAudit(reason === 'idle' ? 'تسجيل خروج تلقائي (عدم نشاط)' : 'تسجيل خروج', 'session', { username: currentUser.username })
    : Promise.resolve();
  stopIdleTimer();
  stopRealtimeSync();
  currentUserFromOfflineSession = false;
  // أي تسجيل خروج (صريح أو تلقائي لعدم النشاط) يلغي الدخول دون إنترنت
  // على هذا الجهاز حتى الدخول التالي بالإنترنت.
  clearOfflineSession();
  // مفتاح Gemini ومحادثة المساعد ونيات الطباعة لا تبقى بعد الخروج
  // (بند 15)؛ المفتاح يُجلب من السحابة عند الدخول التالي.
  clearSensitiveLocalDataOnLogout();
  // ت-17: بيانات العملاء لا تبقى في ذاكرة الجهاز بعد الخروج.
  customersCache = [];
  customersLoadedAt = 0;
  if(reason === 'idle') stashCartForIdleLogout();
  else { try{ localStorage.removeItem(STASHED_CART_KEY); }catch(_e){} }
  currentUser = null;
  syncAiKeyCloudStore();
  setCart([]);
  // قيد الخروج يُكتب قبل إنهاء جلسة Auth (القواعد تشترط مستخدمًا
  // مسجلًا)، بمهلة قصيرة حتى لا يعلّق الخروج على شبكة بطيئة.
  if(auth){
    Promise.race([auditPromise, new Promise(resolve => setTimeout(resolve, 2000))])
      .finally(() => auth.signOut().catch(()=>{}));
  }
  showLoginScreen();
}

/* ---------------- حد محاولات تسجيل الدخول الفاشلة ----------------
   بعد 5 محاولات فاشلة متتالية لنفس اسم المستخدم يُقفل الدخول،
   والمدة تتصاعد مع كل قفل متتالٍ: 5 ثم 10 ثم 20 دقيقة حتى ساعة
   (خطوة 7، بند 14 — MatgarUtils.loginLockoutDurationMs). ده تخزين
   محلي في المتصفح نفسه (مش حماية سيرفر: مسح localStorage يهزمه،
   ولا خادم على Spark — حد موثق في docs/SECURITY-LIMITS.md)، لكنه
   يمنع أي حد قاعد قدام الشاشة يجرب باسوردات بسرعة. الخنق الفعلي
   من Firebase، وApp Check عند إنفاذه. النجاح يمسح العدّاد كله. */
const LOGIN_ATTEMPT_LIMIT = 5;
/* ---------------- محاولات الدخول والقفل المؤقت ---------------- */
function attemptsKey(username){ return 'loginAttempts_' + username.toLowerCase().trim(); }
function getAttemptInfo(username){
  try{ return JSON.parse(localStorage.getItem(attemptsKey(username))) || { count: 0, lockUntil: 0 }; }
  catch(e){ return { count: 0, lockUntil: 0 }; }
}
function recordFailedAttempt(username){
  const info = getAttemptInfo(username);
  info.count = (Number(info.count) || 0) + 1;
  if(info.count >= LOGIN_ATTEMPT_LIMIT){
    info.lockCount = (Number(info.lockCount) || 0) + 1;
    info.lockUntil = Date.now() + MatgarUtils.loginLockoutDurationMs(info.lockCount);
    info.count = 0;
  }
  localStorage.setItem(attemptsKey(username), JSON.stringify(info));
}
function clearAttempts(username){ localStorage.removeItem(attemptsKey(username)); }
function lockoutRemainingMs(username){
  const info = getAttemptInfo(username);
  return Math.max(0, info.lockUntil - Date.now());
}

// معالج الدخول نفسه؛ التسجيل أسفله يعطّل الزر أثناء المحاولة حتى لا
// يرسل النقر المزدوج محاولتين متزامنتين (نفس نمط زر نسيت كلمة المرور).
async function handleLoginSubmit(event){
  event.preventDefault();
  const hasUsers = state.users.length > 0;
  const setupMode = new URLSearchParams(location.search).get('setup') === '1';
    const username = normalizeUsername(document.getElementById('l_username').value);
  const password = document.getElementById('l_password').value;
  const errEl = document.getElementById('loginError');
  errEl.style.display = 'none';
  if(!username || !password){ errEl.textContent = 'من فضلك أدخل اسم المستخدم وكلمة المرور'; errEl.style.display = 'block'; return; }
  const remaining = lockoutRemainingMs(username);
  if(remaining > 0){
    errEl.textContent = `محاولات كتير فاشلة. جرب تاني بعد ${Math.ceil(remaining/60000)} دقيقة`;
    errEl.style.display = 'block';
    return;
  }
  // اسم المستخدم واجهة فقط؛ إن كان لدينا بريد Auth محفوظ للمستخدم فنستخدمه
  // بدل اشتقاق بريد جديد من الاسم. هذا يسمح بتغيير الاسم دون updateEmail.
  const knownUser = hasUsers ? findStoreUser(username) : null;
  // بعد تغيير اسم المستخدم يظل بريد Firebase الداخلي ثابتًا. نستخدم آخر
  // بريد موثق على هذا الجهاز قبل اشتقاق بريد جديد من الاسم.
  const emailCandidates = loginEmailCandidates(username, knownUser);
  const email = emailCandidates[0] || usernameToEmail(username);

  // عند انقطاع الشبكة لا نحاول استدعاء Firebase Auth؛ نتحقق من آخر جلسة
  // موثقة على هذا الجهاز ونفتح البيانات المخزنة في IndexedDB مباشرة.
  if(!navigator.onLine){
    const offlineSession = await readOfflineSession(username, password);
    if(!offlineSession || !offlineSession.user){
      errEl.textContent = offlineSession && offlineSession.reason === 'expired'
        ? 'انتهت صلاحية الدخول دون إنترنت على هذا الجهاز. سجّل الدخول مرة بالإنترنت لتجديدها.'
        : offlineSession && offlineSession.reason === 'tampered'
        ? 'بيانات الدخول المحفوظة على هذا الجهاز تبدو معدّلة — سجّل الدخول مرة بالإنترنت لتجديدها.'
        : offlineSession && offlineSession.reason === 'inactive'
        ? 'هذا الحساب موقوف حاليًا. تواصل مع المدير.'
        : 'لا يوجد اتصال. سجّل الدخول مرة واحدة بالإنترنت على هذا الجهاز أولًا';
      errEl.style.display = 'block';
      return;
    }
    const offlineUser = offlineSession.user;
    currentUser = withNormalizedRole(offlineUser);
    // بند 8: هذا الدخول من جلسة أوفلاين محلية — دوره يُعاد
    // التحقق منه على الخادم عند أول مزامنة.
    currentUserFromOfflineSession = true;
    await loadAll();
    const localUser = state.users.find(u => u.id === offlineUser.id || normalizeUsername(u.username) === username);
    if(localUser && !isActiveUser(localUser)){
      clearOfflineSession(username);
      currentUser = null;
      errEl.textContent = 'هذا الحساب موقوف حاليًا. تواصل مع المدير.';
      errEl.style.display = 'block';
      return;
    }
    if(!localUser && state.users.length){
      // بيانات محلية معروفة ولا تحمل هذا المستخدم: حُذف من المتجر.
      clearOfflineSession(username);
      currentUser = null;
      errEl.textContent = 'هذا الحساب محذوف من سجل المتجر. تواصل مع المدير.';
      errEl.style.display = 'block';
      return;
    }
    if(localUser) currentUser = withNormalizedRole(localUser);
    // دفعة 3 (4): مسار الأوفلاين أيضًا — سجل بلا دور يُرفض برسالة
    // لا دخول صامت بلا صلاحيات.
    if(MatgarUtils.loginRecordDecision(currentUser, username) === 'role-missing'){
      clearOfflineSession(username);
      currentUser = null;
      errEl.textContent = 'هذا الحساب بلا صلاحية محددة. اطلب من المدير تحديد صلاحيتك من شاشة المستخدمين.';
      errEl.style.display = 'block';
      return;
    }
    // جلسة بتكرارات PBKDF2 قديمة تُرقّى دون تمديد مدتها.
    if(offlineSession.needsUpgrade) await cacheOfflineSession(username, password, currentUser, offlineSession.savedAt);
    recordLastLogin(currentUser);
    showApp();
    toast('وضع العمل دون إنترنت — ستتم المزامنة عند عودة الشبكة');
    return;
  }

  // إنشاء أول حساب مدير (أول تشغيل للنظام)
  if(!hasUsers && setupMode){
    const fullname = document.getElementById('l_fullname').value.trim();
    if(!fullname){ errEl.textContent = 'من فضلك أدخل اسمك'; errEl.style.display = 'block'; return; }
    if(password.length < 6){ errEl.textContent = 'كلمة المرور 6 أحرف على الأقل (شرط أساسي من نظام الحماية)'; errEl.style.display = 'block'; return; }
    const setupNameProblem = MatgarUtils.usernameEmailProblem(username, state.users);
    if(setupNameProblem){ errEl.textContent = setupNameProblem; errEl.style.display = 'block'; return; }
    try{
      let cred = null;
      try{
        cred = auth ? await auth.createUserWithEmailAndPassword(email, password) : null;
      }catch(createErr){
        // الحساب موجود في Firebase Auth لكن سجل المتجر لم يُحفظ سابقًا.
        // استرداده يتطلب إثبات كلمة المرور نفسها.
        if(createErr.code !== 'auth/email-already-in-use' || !auth) throw createErr;
        cred = await auth.signInWithEmailAndPassword(email, password);
      }
      if(cred?.user?.email) rememberAuthEmail(username, cred.user.email);
      const admin = { id: cred ? cred.user.uid : uid(), name: fullname, username, role: 'admin', authEmail: cred && cred.user ? cred.user.email : email, active: true };
      const existing = findStoreUser(username);
      if(existing && !isActiveUser(existing)){
        try{ if(auth) await auth.signOut(); }catch(_e){}
        throw Object.assign(new Error('user-inactive'), { code:'auth/user-inactive' });
      }
      if(existing && existing.id === admin.id){
        currentUser = withNormalizedRole(existing);
      } else if(COLLECTIONS_BACKEND_ENABLED){
        // دفعة ذرية: سجل المدير + علامة الإعداد + الإعدادات + العدّادات.
        // القواعد ترفضها إن كان المتجر مهيأ أصلًا، ولا نجاح قبل التحقق.
        currentUser = await MatgarCollections.bootstrapFirstAdmin(admin);
        state.users = [currentUser];
      } else {
        state.users.push(admin);
        currentUser = admin;
        if(!await save('users')) throw Object.assign(new Error('users-save-failed'), { code:'store/users-save-failed' });
      }
      await MatgarUtils.withTimeout(loadAll(), 10000, 'انتهت مهلة تحميل بيانات المحل');
      currentUser = withNormalizedRole(state.users.find(u => u.id === admin.id) || currentUser);
      if(!isActiveUser(currentUser)){
        try{ if(auth) await auth.signOut(); }catch(_e){}
        clearOfflineSession(username);
        currentUser = null;
        throw Object.assign(new Error('user-inactive'), { code:'auth/user-inactive' });
      }
      await cleanupLegacyPasswordHashes();
      await cacheOfflineSession(username, password, currentUser);
      currentUserFromOfflineSession = false; // دخول أونلاين — لا إعادة تحقق
      showApp();
    }catch(e){
      errEl.textContent = e.code === 'auth/user-inactive'
        ? 'هذا الحساب موقوف حاليًا. تواصل مع المدير.'
        : 'تعذر إنشاء الحساب — جرب اسم مستخدم مختلف. (' + (e.code || e.message || '') + ')';
      errEl.style.display = 'block';
    }
    return;
  }

  // تسجيل دخول عادي عبر Firebase Auth فقط — بند 8: مسار ترحيل
  // simpleHash أُلغي نهائيًا؛ مستخدم بلا حساب Auth يعيد المدير إنشاءه.
  try{
    if(!auth) throw new Error('no-auth');
    let cred;
    let recordData = null;
    try{
      // كل بريد مرشح يُتحقق من سجل متجره قبل قبوله: حساب بلا سجل لا
      // يحجب المرشح التالي الشرعي (manager1@ بلا سجل قبل admin2@ صاحب
      // السجل)، ولا يُحفظ البريد في ذاكرة الجهاز إلا بعد نجاح التحقق
      // حتى لا تتسمم الذاكرة ببريد حساب مرفوض.
      const attempt = await MatgarUtils.attemptLoginCandidates(emailCandidates, username, {
        signIn: candidateEmail => auth.signInWithEmailAndPassword(candidateEmail, password),
        fetchRecord: async candidateCred => {
          const snap = await MatgarCollections.collection('users').doc(candidateCred.user.uid).get();
          return snap.exists ? snap.data() : null;
        },
        signOut: () => auth.signOut(),
        onReject: rejectedEmail => {
          if(cachedAuthEmail(username) === rejectedEmail){
            try{ localStorage.removeItem(authEmailCacheKey(username)); }catch(_e){}
          }
        }
      });
      cred = attempt.cred;
      recordData = attempt.recordData;
    }catch(signInErr){
      // رفض سجل صريح (محذوف/موقوف/اسم متغير/تعذر تحقق) يمسح
      // جلسة الأوفلاين؛ وأي فشل مصادقة يُرفع كما هو بلا ترحيل قديم.
      if(['auth/user-record-missing','auth/user-inactive','auth/username-changed','auth/record-check-failed'].includes(signInErr.code)){
        clearOfflineSession(username);
      }
      throw signInErr;
    }
    if(cred?.user?.email) rememberAuthEmail(username, cred.user.email);
    // لا loadAll مبكر هنا: قراءة مستند المستخدم المباشرة أعلاه تكفي
    // للتحقق، والتحميل الوحيد يحدث بعد تعيين currentUser بالأسفل.
    const userByAuthId = state.users.find(u => u.id === cred.user.uid);
    let user = userByAuthId || findStoreUser(username)
      || (recordData ? { ...recordData, id: cred.user.uid, active: recordData.active === undefined ? true : MatgarUtils.isTrueFlag(recordData.active) } : null);
    // أس-2: سجل قديم معرّفه غير uid المصادقة — currentUser.id يجب
    // أن يساوي uid دائمًا وإلا رفضت القواعد كل فواتير الكاشير
    // (cashierId == auth.uid). الهوية من المصادقة لا من المستند.
    if(user && user.id !== cred.user.uid) user = { ...user, id: cred.user.uid };
    if(user && !isActiveUser(user)){
      try{ await auth.signOut(); }catch(_e){}
      clearOfflineSession(username);
      throw Object.assign(new Error('user-inactive'), { code:'auth/user-inactive' });
    }
    // حساب Auth موجود لكن سجل المتجر مفقود؛ ننشئ سجلًا قابلًا للدخول بدل
    // عرض رسالتين متناقضتين. يبدأ كاشيرًا ويمكن للمدير تعديل الصلاحية.
    if(!user){
      try{ await auth.signOut(); }catch(_e){}
      clearOfflineSession(username);
      throw Object.assign(new Error('user-record-missing'), { code:'auth/user-record-missing' });
    }
    clearAttempts(username);
    currentUser = withNormalizedRole(user);
    await MatgarUtils.withTimeout(loadAll(), 10000, 'انتهت مهلة تحميل بيانات المحل');
    currentUser = withNormalizedRole(state.users.find(u => u.id === cred.user.uid) || user); // loadAll() بتستبدل state.users، فبنعيد إيجاد نفس المستخدم بمعرّف المصادقة
    if(!isActiveUser(currentUser)){
      try{ await auth.signOut(); }catch(_e){}
      clearOfflineSession(username);
      currentUser = null;
      throw Object.assign(new Error('user-inactive'), { code:'auth/user-inactive' });
    }
    await cleanupLegacyPasswordHashes();
    recordLastLogin(currentUser);
    await cacheOfflineSession(username, password, currentUser);
    currentUserFromOfflineSession = false; // دخول أونلاين — لا إعادة تحقق
    showApp();
  }catch(e){
    // الإيقاف/الحذف/تغيير الاسم/غياب الدور ليست محاولات كلمة مرور فاشلة، فلا
    // تُحتسب ضمن قفل المحاولات.
    // دفعة 3 (5): أعطال البنية (شبكة/مهلة/no-auth/خنق) ليست محاولات أيضًا.
    if(!['auth/user-inactive','auth/user-record-missing','auth/username-changed','auth/user-role-missing','auth/record-check-failed'].includes(e.code)
      && !MatgarUtils.isInfraLoginError(e)){
      recordFailedAttempt(username);
    }
    errEl.textContent = MatgarUtils.loginFailureMessage(e);
    errEl.style.display = 'block';
  }
}

document.getElementById('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const btn = document.getElementById('loginSubmitBtn');
  if(btn.disabled) return;
  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'جاري الدخول...';
  try{
    await handleLoginSubmit(event);
  }finally{
    btn.disabled = false;
    btn.textContent = originalText;
  }
});

/* ---------------- نسيت كلمة المرور ----------------
   حسابات المنصة تُنشأ من اسم مستخدم ببريد Firebase داخلي وهمي
   (@matgar-elashry.app) لا يصله بريد، فرابط إعادة التعيين بالإيميل
   يعمل فقط للحسابات التي لها بريد حقيقي مسجل (من إعداد أولي ببريد
   حقيقي أو من إعادة تعيين ببريد حقيقي). غير ذلك: رسالة واضحة توجّه
   للمدير، والمدير يعيد التعيين من شاشة المستخدمين (حساب Auth جديد
   وربط السجل به) — بلا دوال سحابية. */
const SYNTHETIC_AUTH_DOMAIN = '@matgar-elashry.app';
function resolveRealAuthEmail(username){
  const knownUser = findStoreUser(username);
  const candidates = [
    knownUser && knownUser.authEmail,
    cachedAuthEmail(username),
    authAliases[normalizeUsername(username)]
  ].filter(Boolean).map(e => String(e).trim().toLowerCase());
  return candidates.find(e => e.includes('@') && !e.endsWith(SYNTHETIC_AUTH_DOMAIN)) || '';
}
document.getElementById('forgotPwBtn')?.addEventListener('click', () => {
  openModal(`
    <div class="modal-title">نسيت كلمة المرور؟</div>
    <div class="muted" style="margin-bottom:12px; line-height:1.7;">اكتب اسم المستخدم، وإن كان حسابك مربوطًا ببريد حقيقي سنرسل رابط إعادة تعيين عليه. الحسابات بلا بريد حقيقي يعيد المدير تعيينها من شاشة المستخدمين.</div>
    <div class="field"><label for="fp_username" data-i18n>اسم المستخدم</label><input id="fp_username" autocomplete="username" autocapitalize="none" spellcheck="false"></div>
    <div id="fpMsg" class="muted" role="status" aria-live="polite" style="display:none; line-height:1.7;"></div>
    <div id="fpError" class="login-error" role="alert" style="display:none;"></div>
    <button class="btn btn-primary btn-block" id="fpSendBtn">إرسال رابط إعادة التعيين</button>
  `);
  document.getElementById('fpSendBtn').addEventListener('click', async () => {
    const username = normalizeUsername(document.getElementById('fp_username').value);
    const errEl = document.getElementById('fpError');
    const msgEl = document.getElementById('fpMsg');
    errEl.style.display = 'none'; msgEl.style.display = 'none';
    if(!username){ errEl.textContent = 'اكتب اسم المستخدم أولًا'; errEl.style.display = 'block'; return; }
    if(!navigator.onLine){ errEl.textContent = 'إرسال الرابط يحتاج إنترنت — تحقق من الاتصال وحاول مرة أخرى'; errEl.style.display = 'block'; return; }
    if(!auth){ errEl.textContent = 'خدمة الدخول غير متاحة الآن — أعد فتح الصفحة وحاول مرة أخرى'; errEl.style.display = 'block'; return; }
    const email = resolveRealAuthEmail(username);
    if(!email){
      msgEl.textContent = 'حسابك مربوط ببريد داخلي لا يصله بريد، فلا يمكن إرسال رابط. تواصل مع المدير ليعيد تعيين كلمة مرورك من شاشة المستخدمين.';
      msgEl.style.display = 'block';
      return;
    }
    const btn = document.getElementById('fpSendBtn');
    btn.disabled = true; btn.textContent = 'جاري الإرسال...';
    try{
      await auth.sendPasswordResetEmail(email);
      msgEl.textContent = 'تم إرسال رابط إعادة التعيين إلى بريدك. افتح الرابط من بريدك واختر كلمة مرور جديدة، ثم ادخل بها.';
      msgEl.style.display = 'block';
    }catch(e){
      // لا نكشف إن كان البريد مسجلًا أم لا — نفس الرسالة في الحالتين.
      if(e && (e.code === 'auth/user-not-found' || e.code === 'auth/invalid-email')){
        msgEl.textContent = 'إن كان لحسابك بريد حقيقي مسجل، ستصلك رسالة إعادة تعيين عليه. وإلا تواصل مع المدير.';
        msgEl.style.display = 'block';
      } else {
        errEl.textContent = 'تعذر إرسال الرابط — تحقق من الاتصال وحاول مرة أخرى';
        errEl.style.display = 'block';
      }
    }finally{
      btn.disabled = false; btn.textContent = 'إرسال رابط إعادة التعيين';
    }
  });
});

/* ================= SHIFTS ================= */
// تجديد ورديات المستخدم الحالي من الخادم قبل أي قرار وردية: لا
// اشتراك لحظي للورديات، فالحالة المحلية قد تَقدَم (وردية أُغلقت من
// جهاز آخر/من المدير تبقى «مفتوحة» محليًا: كل بيع يفشل برسالة
// «الوردية ليست مفتوحة» ولا يصل الكاشير لفتح بديل — هذا هو تعليق
// الكاشير). الفشل صامت (بلا إنترنت/مهلة) فتُستخدم الحالة المحلية.
async function refreshOwnShifts(){
  if(!db || !currentUser || !COLLECTIONS_BACKEND_ENABLED) return false;
  if(!navigator.onLine) return false;
  try{
    const fresh = await MatgarUtils.withTimeout(MatgarCollections.readOwnShifts(),
      10000, 'انتهت مهلة قراءة الورديات');
    if(!Array.isArray(fresh)) throw new Error('shifts-refresh-invalid');
    state.shifts = MatgarUtils.mergeOwnShifts(state.shifts, fresh, currentUser.id);
    shiftsRefreshFailed = false;
    recordHealthSuccess('shifts-refresh');
    updateShiftBadge();
    return true;
  }catch(e){
    // ت-17: لا تعطيل للبيع/الإغلاق، لكن الفشل ظاهر على الشارة ومسجل.
    shiftsRefreshFailed = true;
    recordHealthError('shifts-refresh', e);
    updateShiftBadge();
    return false;
  }
}

// م-18: تجديد مصروفات الوردية من الخادم قبل ملخص/إغلاق — مصروف
// أضافه المدير أثناء الوردية لا يصل كاشيرًا لم يُعد التحميل، فيغلق
// بمتوقع بلا خصم. الفشل (أوفلاين) يبقي المحلي كما هو.
async function refreshShiftExpenses(shift){
  if(!db || !COLLECTIONS_BACKEND_ENABLED || !shift || !navigator.onLine) return;
  if(typeof MatgarCollections === 'undefined' || !MatgarCollections.readShiftExpenses) return;
  try{
    const fresh = await MatgarUtils.withTimeout(
      MatgarCollections.readShiftExpenses(shift.id), 10000, 'مهلة مصروفات الوردية');
    if(!Array.isArray(fresh)) return;
    const freshIds = new Set(fresh.map(e => String(e.id)));
    state.expenses = [...fresh,
      ...(state.expenses || []).filter(e => String(e.shiftId || '') !== String(shift.id)
        && !freshIds.has(String(e.id)))];
  }catch(_e){ /* المحلي يبقى — لا نعطّل الإغلاق بقراءة تجديد */ }
}
// 6: تجديد مبيعات الوردية من الخادم قبل ملخص/إغلاق — بيع من
// جهاز آخر بعد فتح مدير الوردية لا يصل نسخة هذا الجهاز، فيُغلق
// بمتوقع قديم: فارق وهمي في الدرج، أو رفض قواعد حين يتجاوز
// المتوقع الافتتاحي + نقدي الوردية المخزّن. ترجع true عند
// التجديد (أو محلي فقط بلا خادم)، false عند فشل قراءة خادمية
// لازمة — والإغلاق نفسه يرفض
// المتابعة على نسخة قديمة (لا إغلاق أعمى)، أما فتح المدير
// فيكتفي بالمحاولة (الفحص الحاسم عند زر الإغلاق).
// دفعة 5 (وردية #15، 2026-12-29): تجديد مبيعات الوردية لحظة الإغلاق
// كان محاولة واحدة بمهلة 10 ثوانٍ، وأي خطأ يُبتلع (catch بلا سبب)
// فيمنع الإغلاق برسالة «تحقق من الاتصال» حتى لو كان الاتصال سليمًا
// والسبب مهلة عابرة أو رفض صلاحية. الآن: محاولة ثانية لعطل عابر
// (مهلة/شبكة) بعد ثانية واحدة، ورفض الصلاحية يفشل فورًا بلا إعادة،
// والنتيجة تحمل السبب الحقيقي ({ok, reason}) فيعرض الإغلاق رسالة
// صادقة. البوابة الصارمة باقية: لا إغلاق على نسخة قديمة.
async function refreshShiftSales(shift){
  if(!COLLECTIONS_BACKEND_ENABLED) return { ok: true }; // محلي فقط: النسخة المحلية هي الحقيقة
  if(!shift || !navigator.onLine){
    // دفعة 6: كل فشل تجديد يُسجَّل في سجل الصحة بالسبب والكود.
    recordHealthError('تجديد مبيعات الوردية', 'دون اتصال — لم تُقرأ مبيعات الوردية');
    return { ok: false, reason: 'offline', code: '' };
  }
  if(typeof MatgarCollections === 'undefined' || !MatgarCollections.readShiftSales){
    recordHealthError('تجديد مبيعات الوردية', 'مسار قراءة المبيعات غير متاح');
    return { ok: false, reason: 'unavailable', code: '' };
  }
  for(let attempt = 0; attempt < 2; attempt += 1){
    try{
      const fresh = await MatgarUtils.withTimeout(
        MatgarCollections.readShiftSales(shift.id), 10000, 'مهلة مبيعات الوردية');
      if(!Array.isArray(fresh)){
        recordHealthError('تجديد مبيعات الوردية', 'بيانات غير صالحة من الخادم');
        return { ok: false, reason: 'bad-data', code: '' };
      }
      state.sales = MatgarUtils.mergeShiftSales(state.sales, fresh, shift.id);
      recordHealthSuccess('تجديد مبيعات الوردية');
      return { ok: true };
    }catch(error){
      const code = String((error && error.code) || '');
      // رفض الصلاحية دائم لا عابر — لا إعادة بلا معنى، والسبب صريح.
      if(code === 'permission-denied'){
        recordHealthError('تجديد مبيعات الوردية', error);
        return { ok: false, reason: 'permission-denied', code };
      }
      if(attempt === 0){
        await new Promise(resolve => setTimeout(resolve, 1000));
        continue;
      }
      recordHealthError('تجديد مبيعات الوردية', error);
      if(!navigator.onLine) return { ok: false, reason: 'offline', code };
      return { ok: false, reason: code === 'operation-timeout' ? 'timeout' : 'error', code };
    }
  }
}
// دفعة 6 (وردية #15): بديل الإغلاق على بيانات محلية عند فشل تجديد
// المبيعات — الوردية نفسها ميزان حداثة: قراءة مستند واحد
// (readShiftById، بلا استعلام ولا فهرس) ومقارنة أرصدتها المخزنة
// (التي تحدثها معاملات البيع، وتشترط القواعد أن يساوي المتوقع
// افتتاحيها + نقديها المخزن) بملخص state.sales المحلي. تطابق ≤ 0.01
// يعني لا فاتورة فاتت هذا الجهاز، فيُكمل الإغلاق بالمحلي مع تنبيه
// صريح؛ اختلاف أو تعذّر قراءة الوردية يمنع برسالة تحمل السبب الحقيقي
// (سبب التجديد + الكود). الطابور مفحوص فارغًا قبل التجديد أصلًا
// (queuedShiftCloseBlock)، فلا بيع معلّق يفوت المقارنة.
// ج-2 (2ب): مصروفات ومردودات الوردية طازجة لحظة الإغلاق.
// تجديد المبيعات وحده لا يكشف مصروفًا أو مردودًا وصل من جهاز
// آخر بعد تحميل الصفحة: الملخص نفسه يُحسب قبل التجديد وبعده
// (فلا مرشح مكرر يختلف عنه)، وأي اختلاف أو تعذّر قراءة يمنع
// الإغلاق برسالة صريحة بدل متوقع قديم. الوردية المفتوحة لا
// تخزّن expensesTotal أصلًا (يُكتب عند الإغلاق فقط) فلا
// مقارنة مخزّن/محلي ممكنة — المقارنة هنا محلي/طازج.
// محلي فقط: النسخة المحلية هي الحقيقة. مسار القراءة غائب
// (نسخة قديمة): يُسمح كما كان — لا بوابة على واجهة ناقصة.
async function refreshShiftMoney(shift){
  if(!COLLECTIONS_BACKEND_ENABLED || !shift || !shift.id) return { ok: true };
  if(typeof MatgarCollections === 'undefined'
      || !MatgarCollections.readShiftExpenses
      || !MatgarCollections.readReturnAdjustmentsFresh) return { ok: true };
  const before = MatgarUtils.shiftCloseSummary(shift, state.sales, state.expenses, 0, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
  let freshExpenses, freshReturns;
  try{
    freshExpenses = await MatgarUtils.withTimeout(
      MatgarCollections.readShiftExpenses(shift.id), 10000, 'مهلة مصروفات الوردية');
    freshReturns = await MatgarUtils.withTimeout(
      MatgarCollections.readReturnAdjustmentsFresh(currentUser), 10000, 'مهلة قيود مردود الوردية');
  }catch(error){
    recordHealthError('تجديد مصروفات الوردية ومردوداتها', error);
    return { ok: false, message: 'تعذّر تجديد مصروفات الوردية ومردوداتها من الخادم: ' + MatgarUtils.describeFirestoreError(error) + ' — حدّث الصفحة وأعد المحاولة' };
  }
  if(!Array.isArray(freshExpenses) || !Array.isArray(freshReturns)){
    recordHealthError('تجديد مصروفات الوردية ومردوداتها', 'بيانات غير صالحة من الخادم');
    return { ok: false, message: 'تعذّر تجديد مصروفات الوردية ومردوداتها — بيانات غير صالحة من الخادم؛ حدّث الصفحة وأعد المحاولة' };
  }
  const freshExpenseIds = new Set(freshExpenses.map(e => String(e.id)));
  state.expenses = [...freshExpenses,
    ...(state.expenses || []).filter(e => String(e.shiftId || '') !== String(shift.id)
      && !freshExpenseIds.has(String(e.id)))];
  const freshReturnIds = new Set(freshReturns.map(a => String(a.id)));
  state.returnAdjustments = [...freshReturns,
    ...(state.returnAdjustments || []).filter(a => !freshReturnIds.has(String(a.id)))];
  const after = MatgarUtils.shiftCloseSummary(shift, state.sales, state.expenses, 0, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
  const diffs = [];
  if(Math.abs(after.shiftExpenses - before.shiftExpenses) > 0.01) diffs.push(`المصروفات: ${money(before.shiftExpenses)} محليًا مقابل ${money(after.shiftExpenses)} على الخادم`);
  if(Math.abs(after.cashReturnsOtherShift - before.cashReturnsOtherShift) > 0.01) diffs.push(`المردود النقدي من ورديات سابقة: ${money(before.cashReturnsOtherShift)} محليًا مقابل ${money(after.cashReturnsOtherShift)} على الخادم`);
  if(diffs.length){
    recordHealthError('تجديد مصروفات الوردية ومردوداتها', diffs.join('، '));
    return { ok: false, message: 'وصل مصروف أو مردود جديد من جهاز آخر بعد تحميل الصفحة (' + diffs.join('، ') + ') — حدّث الصفحة وأعد الإغلاق بالملخص الجديد' };
  }
  recordHealthSuccess('تجديد مصروفات الوردية ومردوداتها');
  return { ok: true };
}
async function refreshShiftSalesFallback(shift, refreshResult){
  const failReason = refreshResult && refreshResult.reason ? refreshResult.reason : 'error';
  const failCode = refreshResult && refreshResult.code ? ` (${refreshResult.code})` : '';
  const failLabel = { offline: 'دون اتصال', timeout: 'انتهت المهلة بعد محاولتين', 'permission-denied': 'رفض صلاحية من الخادم', 'bad-data': 'بيانات غير صالحة من الخادم', unavailable: 'مسار القراءة غير متاح', error: 'خطأ من الخادم' }[failReason] || 'خطأ من الخادم';
  const prefix = `تعذّر تجديد مبيعات الوردية — ${failLabel}${failCode}`;
  if(!shift || !shift.id || typeof MatgarCollections === 'undefined' || !MatgarCollections.readShiftById){
    recordHealthError('قراءة الوردية عند الإغلاق', 'مسار قراءة الوردية غير متاح');
    return { ok: false, message: prefix + '، وتعذّرت قراءة الوردية نفسها — أعد المحاولة بعد تحديث الصفحة' };
  }
  let fresh;
  try{
    fresh = await MatgarUtils.withTimeout(
      MatgarCollections.readShiftById(shift.id), 10000, 'مهلة قراءة الوردية');
  }catch(error){
    recordHealthError('قراءة الوردية عند الإغلاق', error);
    return { ok: false, message: prefix + '، وتعذّرت قراءة الوردية نفسها: ' + MatgarUtils.describeFirestoreError(error) };
  }
  if(!fresh || fresh.status !== 'open'){
    recordHealthError('قراءة الوردية عند الإغلاق', 'الوردية غير موجودة أو مغلقة بالفعل');
    return { ok: false, message: prefix + '، والوردية غير موجودة أو أُغلقت بالفعل — أعد فتح إدارة الوردية للتحقق' };
  }
  const summary = MatgarUtils.shiftCloseSummary(shift, state.sales, state.expenses, 0, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
  const check = MatgarUtils.shiftStoredBalancesMatch(fresh, summary);
  if(!check.match){
    const detail = check.mismatches.map(m => `${{ cashSales: 'النقدي', totalSales: 'الإجمالي', salesCount: 'عدد الفواتير', cardSales: 'غير النقدي', walletSales: 'المحفظة', expensesTotal: 'المصروفات', cashReturnsOtherShift: 'المردود النقدي' }[m.field] || m.field}: مخزّن ${m.stored} مقابل ${m.local} محليًا`).join('، ');
    recordHealthError('قراءة الوردية عند الإغلاق', `أرصدة مخزنة لا تطابق المحلي — ${detail}`);
    return { ok: false, message: prefix + '، وأرصدة الوردية المخزنة على الخادم لا تطابق البيانات المحلية (' + detail + ') — قد تكون فاتورة من جهاز آخر لم تصل هذا الجهاز؛ حدّث الصفحة وأعد المحاولة' };
  }
  // ج-2: أرصدة المبيعات وحدها لا تكفي — مصروف أو مردود وصل من
  // جهاز آخر بعد تحميل الصفحة لا يظهر فيها؛ يُجدَّد ويُقارن
  // قبل السماح بالإغلاق بالمحلي.
  const moneyCheck = await refreshShiftMoney(shift);
  if(!moneyCheck.ok){
    return { ok: false, message: prefix + '، و' + moneyCheck.message };
  }
  recordHealthSuccess('قراءة الوردية عند الإغلاق');
  return { ok: true, localFallback: true };
}
function currentOpenShift(){
  // 3: الأقدم المفتوحة من وردياتي/اليتيمة هي الحالية وتُغلق
  // أولًا — find على قائمة مرتبة الأحدث أولًا كانت تعرض
  // الأحدث وتبقي الأقدم يتيمة لا تصلها يد الإغلاق.
  return MatgarUtils.ownOpenShifts(state.shifts, currentUser?.id)[0] || null;
}
// قسم «ورديات مفتوحة لكاشير آخر» داخل مدير الوردية نفسه (كان مدفونًا
// في لوحة الصحة): للمدير فقط، وبنفس إغلاق closeOtherCashierShift.
function otherShiftsSectionHtml(){
  if(!currentUser || currentUser.role !== 'admin') return '';
  const otherShifts = MatgarUtils.otherOpenShifts(state.shifts, currentUser.id);
  if(!otherShifts.length) return '';
  return `<div class="card" style="margin-top:12px;background:var(--amber-soft);border-color:var(--line);">
    <b>ورديات مفتوحة لكاشير آخر (${otherShifts.length})</b>
    <div class="muted" style="margin:6px 0;">تُغلق بالنقد المتوقع لأن الكاشير صاحب الوردية لم يعدّ الدرج — الفارق صفر صراحةً.</div>
    ${otherShifts.map(shift => {
      const cash = MatgarUtils.shiftCashSummary(shift, state.sales, state.expenses, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
      return `<div class="rline"><span>وردية #${esc(shift.shiftNo ?? '—')} · ${esc(shift.openedByName || 'كاشير')}</span><span class="muted">${esc(fmtDateShort(shift.openedAt))} · متوقع ${esc(money(cash.expectedCash))}</span><button class="btn btn-danger btn-sm" type="button" data-close-other-shift="${esc(shift.id)}" data-i18n>إغلاق</button></div>`;
    }).join('')}
  </div>`;
}
// 3: وردياتي المفتوحة الإضافية بعد الحالية (الأقدم) — ظاهرة
// بعددها وأرقامها حتى لا تبقى يتيمة خلف الحالية؛ تُغلق تباعًا
// الأقدم فالأحدث من نفس المدير بعد إغلاق الحالية.
function duplicateShiftsSectionHtml(){
  if(!currentUser) return '';
  const mine = MatgarUtils.ownOpenShifts(state.shifts, currentUser.id);
  const extras = mine.slice(1).filter(shift => {
    const owner = typeof shift.openedById === 'string' ? shift.openedById.trim() : '';
    // يتيمة إضافية عند المدير تظهر أصلًا في قسم «للغير» القابل للإغلاق.
    return owner === String(currentUser.id) || currentUser.role !== 'admin';
  });
  if(!extras.length) return '';
  return `<div class="card" style="margin-top:12px;background:var(--amber-soft);border-color:var(--line);">
    <b>⚠️ ${extras.length} وردية إضافية مفتوحة باسمك</b>
    <div class="muted" style="margin:6px 0;">الحالية هي الأقدم وتُغلق أولًا، ثم تظهر التالية هنا للإغلاق — لا تُفتح وردية جديدة قبل إغلاقها كلها.</div>
    ${extras.map(shift => `<div class="rline"><span>وردية #${esc(shift.shiftNo ?? '—')}</span><span class="muted">بدأت ${esc(fmtDateShort(shift.openedAt))}</span></div>`).join('')}
  </div>`;
}
function bindOtherShiftButtons(){
  document.querySelectorAll('#modalBody [data-close-other-shift]').forEach(btn => {
    btn.addEventListener('click', () => closeOtherCashierShift(
      btn.getAttribute('data-close-other-shift'), () => openShiftManager()));
  });
}
function updateShiftBadge(){
  const badge = document.getElementById('shiftBadge');
  if(!badge) return;
  const shift = currentOpenShift();
  // شارة المدير تقول الحقيقة كاملة: ورديته هو + ورديات الغير
  // المفتوحة، بلون تحذيري — «وردية غير مفتوحة» وحدها كانت توحي
  // أن لا وردية مفتوحة في المحل أصلًا.
  const otherCount = currentUser && currentUser.role === 'admin'
    ? MatgarUtils.otherOpenShifts(state.shifts, currentUser.id).length : 0;
  // 3: إضافية مفتوحة باسمي ظاهرة على الشارة لأي دور (بنفس
  // ترشيح قسم الإضافية حتى لا تُعد اليتيمة مرتين عند المدير).
  const duplicateCount = currentUser
    ? MatgarUtils.ownOpenShifts(state.shifts, currentUser.id).slice(1)
      .filter(item => {
        const owner = typeof item.openedById === 'string' ? item.openedById.trim() : '';
        return owner === String(currentUser.id) || currentUser.role !== 'admin';
      }).length : 0;
  badge.classList.toggle('open', !!shift && !otherCount && !duplicateCount);
  badge.classList.toggle('warn', otherCount > 0 || duplicateCount > 0);
  badge.textContent = (shift
    ? `وردية #${shift.shiftNo ?? '—'}${duplicateCount ? ` · +${duplicateCount} إضافية` : ''}${otherCount ? ` · +${otherCount} للغير` : ''}`
    : (otherCount ? `ورديتك غير مفتوحة · ${otherCount} للغير` : 'وردية غير مفتوحة'))
    + (shiftsRefreshFailed ? ' ⚠' : '');
  badge.title = (shift
    ? `إدارة الوردية الحالية · مبيعاتها ${money(shiftSales(shift).reduce((n,x)=>n+(MatgarUtils.parseArabicNumber(x.total)||0),0))}`
    : 'فتح وردية جديدة')
    + (duplicateCount ? ` · ${duplicateCount} وردية إضافية مفتوحة باسمك تُغلق بعد الحالية` : '')
    + (otherCount ? ` · ${otherCount} وردية مفتوحة لكاشير آخر — اضغط لإدارتها` : '')
    + (shiftsRefreshFailed ? ' · تعذر تجديد الورديات من السحابة، المعروض قد يكون قديمًا' : '');
}
// دفعة C م-8: نفس مرشح shiftCloseSummary (نشطة، معرّف نصي/رقمي)
// حتى لا تختلف شاشات الوردية عن ملخص إغلاقها.
/* ---------------- حراس إغلاق الوردية ---------------- */
function shiftSales(shift){ return (state.sales||[]).filter(s => s && s.shiftId != null && String(s.shiftId) === String(shift.id) && MatgarUtils.isActiveSale(s)); }
// م-6: منع إغلاق وردية وفواتيرها في طابور الأوفلاين — النقد
// المتوقع سيكون ناقصًا، وعند المزامنة تُعاد نسبتها لوردية أخرى.
// يرجع رسالة المنع أو '' إن كان الإغلاق آمنًا. تعذر قراءة
// الطابور يمنع أيضًا (لا إغلاق أعمى على نقد غير محسوب).
async function queuedShiftCloseBlock(shiftId){
  if(!window.MatgarOfflineQueue) return '';
  let records;
  try{ records = await window.MatgarOfflineQueue.list(); }
  catch(_error){ return 'تعذر فحص فواتير المزامنة المعلقة — حدّث الصفحة وحاول إغلاق الوردية مرة أخرى'; }
  const queued = MatgarUtils.queuedInvoicesForShift(records, shiftId);
  if(!queued.count) return '';
  // 4: الفاشل النهائي لا يُزامَن بزر المزامنة وحده — مساره
  // إحياء/مزامنة مدير يدوية أو إلغاء مدير بسبب وتدقيق من مركز
  // المزامنة، وإلا منعت الوردية من الإغلاق للأبد بلا مخرج.
  const failedHint = queued.failedCount
    ? ` منها ${queued.failedCount} فاشلة نهائيًا (${money(queued.failedTotal)}): تُحيى وتُزامَن من مركز المزامنة، أو يلغيها المدير هناك بسبب وتدقيق إن كانت مكررة/غير صحيحة`
    : '';
  return `لا تُغلق الوردية الآن: ${queued.count} فاتورة من هذه الوردية لم تُزامَن بعد (${money(queued.total)}) — زامِنها من مركز المزامنة أولًا حتى يدخل نقدها في ملخص الإغلاق.${failedHint}`;
}
async function openShiftManager(){
  // القرار (فتح/إغلاق) يُبنى على حالة الخادم لا على حالة قديمة: بلا
  // هذا التجديد كان مدير الوردية يعرض إغلاق وردية مغلقة أصلًا، أو
  // يخفي زر الفتح عن كاشير ورديته مفتوحة في جهاز آخر.
  await refreshOwnShifts();
  const shift = currentOpenShift();
  if(!shift){
    openModal(`<div class="modal-title">فتح وردية جديدة</div>
      ${!navigator.onLine ? `<div class="card" style="margin-bottom:12px;background:var(--amber-soft);border-color:var(--line);">⚠️ دون اتصال — ${esc(MatgarUtils.offlineShiftMessage('open'))}</div>` : ''}
      <div class="muted" style="margin-bottom:12px;">سجّل رصيد بداية الدرج حتى يظهر لك النقد المتوقع عند الإغلاق.</div>
      <div class="field"><label for="shiftOpeningCash">الرصيد الافتتاحي</label><input id="shiftOpeningCash" type="number" inputmode="decimal" min="0" value="0"></div>
      <div class="field"><label for="shiftOpeningNote">ملاحظة (اختياري)</label><input id="shiftOpeningNote" placeholder="وردية الصباح"></div>
      <button class="btn btn-primary btn-block" id="openShiftBtn">فتح الوردية</button>
      ${duplicateShiftsSectionHtml()}${otherShiftsSectionHtml()}`);
    bindOtherShiftButtons();
    document.getElementById('openShiftBtn').addEventListener('click', async () => {
      const openShiftBtn = document.getElementById('openShiftBtn');
      if(openShiftBtn.disabled) return;
      openShiftBtn.disabled = true;
      // بلا إنترنت فتح الوردية السحابي ينتظر للأبد — نرفض فورًا برسالة
      // صريحة (مثل الإغلاق). الوضع المحلي لا يحتاج اتصالًا.
      if(COLLECTIONS_BACKEND_ENABLED && !navigator.onLine){
        openShiftBtn.disabled = false;
        toast(MatgarUtils.offlineShiftMessage('open'));
        return;
      }
      const originalOpenText = openShiftBtn.textContent;
      openShiftBtn.textContent = 'جارٍ فتح الوردية…';
      // رصيد افتتاحي غير رقمي يُرفض صراحة بدل تصفيره بصمت؛
      // الفارغ صفر شرعي (وردية بلا نقد افتتاحي).
      const openingRaw = document.getElementById('shiftOpeningCash').value;
      const openingParsed = MatgarUtils.parseArabicNumber(openingRaw);
      if(String(openingRaw ?? '').trim() !== '' && (openingParsed === null || openingParsed < 0)){
        openShiftBtn.disabled = false;
        openShiftBtn.textContent = originalOpenText;
        toast('الرصيد الافتتاحي غير رقمي — اكتب رقمًا (0 أو أكثر) أو اتركه فارغًا');
        return;
      }
      const openingCash = Math.max(0, openingParsed ?? 0);
      const draft = { id:uid(), shiftNo: MatgarUtils.nextShiftNo(state.shifts), status:'open', openedAt:Date.now(), openedById:currentUser?.id||'', openedByName:currentUser?.name||'', openingCash, openingNote:document.getElementById('shiftOpeningNote').value.trim(), totalSales:0, cashSales:0, cardSales:0, walletSales:0, salesCount:0 };
      try{
        const shift = (COLLECTIONS_BACKEND_ENABLED)
          ? await MatgarUtils.withTimeout(MatgarCollections.openShift(draft),
              MatgarUtils.OPERATION_TIMEOUT_MS, 'انتهت مهلة فتح الوردية')
          : draft;
        if(!COLLECTIONS_BACKEND_ENABLED){
          const previousShifts = state.shifts;
          state.shifts = [shift, ...(state.shifts||[])];
          if(!await save('shifts')){
            state.shifts = previousShifts; // لا وردية مفتوحة في الذاكرة فقط
            throw new Error('تعذر حفظ الوردية');
          }
        } else {
          state.shifts = [shift, ...(state.shifts||[]).filter(item => item.id !== shift.id)];
        }
        closeModal(); updateShiftBadge(); toast(`تم فتح الوردية #${shift.shiftNo}`);
      }catch(e){
        openShiftBtn.disabled = false;
        openShiftBtn.textContent = originalOpenText;
        toast(e && e.code === 'operation-timeout'
          ? 'انتهت مهلة فتح الوردية — قد تكون فُتحت بالفعل؛ أعد فتح إدارة الوردية للتحقق قبل إعادة المحاولة'
          : 'تعذر فتح الوردية — ' + (e.message || 'تحقق من الاتصال'));
      }
    });
    return;
  }
  await refreshShiftExpenses(shift);
  // 6: مبيعات الخادم لحظة فتح المدير (أفضل جهد — الفحص الحاسم
  // عند زر الإغلاق) حتى لا يعرض الملخص متوقعًا قديمًا.
  await refreshShiftSales(shift);
  // دفعة C م-8: كل أرقام النافذة من shiftCloseSummary وحده —
  // نفس مصدر ملخص التأكيد — فلا تختلف الأعداد بين العرض
  // والتأكيد بمرشحات مختلفة (مرتجع قديم/محذوف/معرّف نصي).
  const summary = MatgarUtils.shiftCloseSummary(shift, state.sales, state.expenses, 0, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
  const cashSales = summary.cashSales;
  const expectedCash = summary.expectedCash;
  const queuedBlock = await queuedShiftCloseBlock(shift.id);
  openModal(`<div class="modal-title">الوردية #${shift.shiftNo}</div>
    ${!navigator.onLine ? `<div class="card" style="margin-bottom:12px;background:var(--amber-soft);border-color:var(--line);">⚠️ دون اتصال — ${esc(MatgarUtils.offlineShiftMessage('close'))}</div>` : ''}
    <div class="card" style="margin-bottom:12px;">
      <div class="rline"><span>بدأت</span><b>${fmtDateShort(shift.openedAt)}</b></div>
      <div class="rgroup">المبيعات</div>
      <div class="rline"><span>عدد الفواتير</span><b>${summary.invoiceCount}</b></div>
      <div class="rline"><span>إجمالي المبيعات</span><b>${money(summary.salesTotal)}</b></div>
      <div class="rline"><span>نقدي (في الدرج)</span><b>${money(cashSales)}</b></div>
      <div class="rline"><span>بطاقة</span><b>${money(summary.cardSales)}</b></div>
      <div class="rline"><span>محفظة</span><b>${money(summary.walletSales)}</b></div>
      <div class="rline"><span>رسوم توصيل (${summary.deliveryCount} طلب · ضمن الإجمالي)</span><b>${money(summary.deliveryFees)}</b></div>
      ${summary.invalidAmounts.length ? `<div class="rline" style="color:var(--danger)"><span>قيم قديمة غير مقروءة لم تدخل الملخص (${summary.invalidAmounts.length}) — راجعها المدير</span><b>${summary.invalidAmounts.map(item => item.invoiceNo ? `فاتورة ${item.invoiceNo}` : item.field).join('، ')}</b></div>` : ''}
      ${summary.unassignedCount ? `<div class="rline" style="color:var(--danger)"><span>فواتير قديمة بلا وردية في نفس الفترة (غير محسوبة هنا)</span><b>${summary.unassignedCount} فاتورة - ${money(summary.unassignedTotal)}</b></div>` : ''}
      ${queuedBlock ? `<div class="rline" style="color:var(--danger)"><span>${esc(queuedBlock)}</span></div>` : ''}
    </div>
    <div class="muted" style="margin-bottom:12px;">عدّ الدرج أعمى: عدّ الفلوس واكتب المبلغ دون رؤية المتوقع — يظهر المتوقع والفارق في تأكيد الإغلاق بعد إدخال العدّ.</div>
    <div class="field"><label for="shiftClosingCash">النقد الفعلي عند الإغلاق</label><input id="shiftClosingCash" type="number" inputmode="decimal" min="0" placeholder="عدّ الدرج واكتب المبلغ"></div>
    <button class="btn btn-danger btn-block" id="closeShiftBtn">إغلاق الوردية وطباعة ملخصها</button>
    ${duplicateShiftsSectionHtml()}${otherShiftsSectionHtml()}`);
  bindOtherShiftButtons();
  document.getElementById('closeShiftBtn').addEventListener('click', async () => {
    const closeShiftBtn = document.getElementById('closeShiftBtn');
    if(closeShiftBtn.disabled) return;
    closeShiftBtn.disabled = true;
    // بلا إنترنت معاملة الإغلاق تنتظر للأبد — نرفض فورًا برسالة صريحة
    // بدل زر معطل بلا استجابة (هذا ما علّق الإغلاق حيًا).
    if(COLLECTIONS_BACKEND_ENABLED && !navigator.onLine){
      closeShiftBtn.disabled = false;
      toast(MatgarUtils.offlineShiftMessage('close'));
      return;
    }
    const queuedBlockNow = await queuedShiftCloseBlock(shift.id);
    if(queuedBlockNow){
      closeShiftBtn.disabled = false;
      toast(queuedBlockNow);
      return;
    }
    const originalText = closeShiftBtn.textContent;
    closeShiftBtn.textContent = 'جارٍ إغلاق الوردية…';
    // عدّ إغلاق غير رقمي أو فارغ يُرفض صراحة بدل تصفيره بصمت —
    // صفر صامت هنا كان يسجّل فارقًا كاملًا بقيمة المتوقع.
    const closingRaw = document.getElementById('shiftClosingCash').value;
    if(String(closingRaw ?? '').trim() === ''){
      closeShiftBtn.disabled = false;
      closeShiftBtn.textContent = originalText;
      toast('اكتب النقد الفعلي بعد عدّ الدرج أولًا');
      return;
    }
    const closingParsed = MatgarUtils.parseArabicNumber(closingRaw);
    if(closingParsed === null){
      closeShiftBtn.disabled = false;
      closeShiftBtn.textContent = originalText;
      toast('النقد الفعلي غير رقمي — اكتب المبلغ بعد عدّ الدرج');
      return;
    }
    if(closingParsed < 0){
      closeShiftBtn.disabled = false;
      closeShiftBtn.textContent = originalText;
      toast('النقد الفعلي لا يمكن أن يكون سالبًا');
      return;
    }
    const closingCash = closingParsed;
    // المتوقع يُعاد حسابه لحظة الإغلاق الفعلي لا لحظة فتح النافذة:
    // مبيعات وصلت بعد فتح المدير كانت تُحسب بمتوقع قديم فيُسجَّل
    // فارق وهمي. النقد الفعلي المُدخل لا يتغير — هو عدّ الدرج —
    // إنما المتوقع والفارق يُحسبان من أحدث حالة (عيب 20).
    // ملخص إغلاق الوردية (2026-12-21): تأكيد صريح بالملخص قبل
    // التنفيذ، وفرق بلا سبب لا يُغلق — يطلب سببًا مختصرًا إجباريًا.
    // 6: مبيعات الخادم لحظة الإغلاق لا لحظة فتح النافذة — فشل
    // التجديد يوقف الإغلاق بدل متوقع قديم وفارق وهمي أو رفض قواعد.
    // دفعة 5 (وردية #15): السبب الحقيقي لا «تحقق من الاتصال» عامة —
    // رفض الصلاحية رسالته الخاصة، والمهلة بعد محاولتين رسالتها.
    // دفعة 6: فشل التجديد لا يمنع الإغلاق فورًا — بديل البيانات
    // المحلية المطابقة لأرصدة الوردية المخزنة (refreshShiftSalesFallback).
    const refreshed = COLLECTIONS_BACKEND_ENABLED ? await refreshShiftSales(shift) : { ok: true };
    let usedLocalFallback = false;
    if(!refreshed.ok){
      const fallback = await refreshShiftSalesFallback(shift, refreshed);
      if(!fallback.ok){
        closeShiftBtn.disabled = false;
        closeShiftBtn.textContent = originalText;
        toast(fallback.message);
        return;
      }
      usedLocalFallback = true;
    }
    // ج-2: مصروفات/مردودات طازجة لحظة الإغلاق في المسار العادي
    // (البديل يفحصها داخله فلا تُفحص مرتين) — اختلاف أو تعذّر
    // قراءة يمنع الإغلاق بمتوقع قديم. تجديد المصروفات الصامت
    // السابق هنا أُلغي: refreshShiftMoney يجدّدها بفحص صارم.
    if(!usedLocalFallback){
      const moneyCheck = await refreshShiftMoney(shift);
      if(!moneyCheck.ok){
        closeShiftBtn.disabled = false;
        closeShiftBtn.textContent = originalText;
        toast(moneyCheck.message);
        return;
      }
    }
    const fallbackNote = usedLocalFallback ? '\n⚠️ تعذّر تجديد مبيعات الوردية — الإغلاق ببيانات محلية مطابقة لأرصدة الوردية المخزنة على الخادم' : '';
    const summary = MatgarUtils.shiftCloseSummary(shift, state.sales, state.expenses, closingCash, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
    const freshExpectedCash = summary.expectedCash;
    const expectedChanged = freshExpectedCash !== expectedCash;
    const summaryText = `عدد الفواتير: ${summary.invoiceCount}\nإجمالي المبيعات: ${money(summary.salesTotal)}\nنقدي: ${money(summary.cashSales)} · بطاقة: ${money(summary.cardSales)} · محفظة: ${money(summary.walletSales)}${summary.cashReturnsOtherShift ? `\nمردود نقدي من ورديات سابقة: -${money(summary.cashReturnsOtherShift)}` : ''}\nالنقد المتوقع في الدرج: ${money(summary.expectedCash)}\nالنقد الفعلي (عدّ الدرج): ${money(summary.actualCash)}\nالفارق: ${money(summary.cashDifference)}${summary.returnAdjustmentsTruncated ? '\n⚠️ قيود المردود مقصوصة عند 500 — المتوقع قد ينقصه مرتجع أقدم غير محمّل' : ''}${fallbackNote}`;
    let cashDifferenceNote = '';
    if(summary.hasDifference){
      const reason = await confirmOverlay('⚠️ فارق في الدرج — راجع قبل الإغلاق', summaryText + `\n\nيوجد فارق ${money(summary.cashDifference)} عن المتوقع. اكتب سببًا مختصرًا للفارق — لا يُغلق الفرق بصمت.`, 'إغلاق مع الفارق', true, 'سبب الفارق (مختصر، إجباري)');
      if(reason === null){ closeShiftBtn.disabled = false; closeShiftBtn.textContent = originalText; return; }
      cashDifferenceNote = String(reason || '').trim().slice(0, 200);
      if(!cashDifferenceNote){ toast('اكتب سبب الفرق المختصر أولًا — لا يُغلق الفرق بلا سبب'); closeShiftBtn.disabled = false; closeShiftBtn.textContent = originalText; return; }
    }else if(!await confirmInApp(`تأكيد إغلاق الوردية #${shift.shiftNo}`, summaryText + '\n\nأغلق الوردية بهذا الملخص؟', 'إغلاق الوردية')){
      closeShiftBtn.disabled = false; closeShiftBtn.textContent = originalText; return;
    }
    try{
      // مهلة 20 ثانية: المعاملة قد تُتمّ على الخادم بعد المهلة، فعند
      // انتهائها نطلب التحقق قبل إعادة المحاولة؛ وإعادة إغلاق وردية
      // مغلقة أصلًا مرفوضة برسالة صريحة فإعادة المحاولة آمنة.
      const closedShift = await MatgarUtils.withTimeout((async () => {
        if(COLLECTIONS_BACKEND_ENABLED){
          const closed = await MatgarCollections.closeShift(shift.id, {
            closedAt: Date.now(), closingCash, expectedCash: freshExpectedCash,
            expensesTotal: summary.shiftExpenses,
            cashReturnsOtherShift: summary.cashReturnsOtherShift,
            ...(cashDifferenceNote ? { cashDifferenceNote } : {})
          });
          Object.assign(shift, closed);
          if(cashDifferenceNote){ shift.cashDifferenceNote = cashDifferenceNote; closed.cashDifferenceNote = cashDifferenceNote; }
          return closed;
        }
        const previousShift = { ...shift };
        shift.status = 'closed'; shift.closedAt = Date.now(); shift.closingCash = closingCash; shift.expectedCash = freshExpectedCash; shift.expensesTotal = summary.shiftExpenses; shift.cashReturnsOtherShift = summary.cashReturnsOtherShift; shift.cashDifference = closingCash - freshExpectedCash;
        if(cashDifferenceNote) shift.cashDifferenceNote = cashDifferenceNote;
        if(!await save('shifts')){
          Object.assign(shift, previousShift); // تبقى مفتوحة وقابلة لإعادة المحاولة
          throw new Error('تعذر حفظ إغلاق الوردية');
        }
        return shift;
      })(), MatgarUtils.OPERATION_TIMEOUT_MS, 'انتهت مهلة إغلاق الوردية');
      closeModal(); updateShiftBadge(); printShift(closedShift); toast('تم إغلاق الوردية وحفظ ملخصها' + (closedShift.nextOpenShiftId ? ' — تبقى وردية مفتوحة أخرى باسمك، افتح إدارة الوردية لإغلاقها' : '') + (expectedChanged ? ` — أُعيد حساب النقد المتوقع لحظة الإغلاق (${money(freshExpectedCash)} بدل ${money(expectedCash)})` : '') + (usedLocalFallback ? ' — تعذّر تجديد مبيعات الوردية، فأُغلقت ببيانات محلية مطابقة لأرصدة الوردية المخزنة على الخادم' : ''));
      // قيد مراجعة للفارق عند المدير فقط: قواعد سجل المراجعة تسمح
      // للكاشير بأفعال محددة ليس منها إغلاق وردية، فكتابته منه مرفوضة.
      if(cashDifferenceNote && currentUser && currentUser.role === 'admin'){ logAudit('إغلاق وردية بفارق', 'shifts', { shiftNo: shift.shiftNo, cashDifference: summary.cashDifference, reason: cashDifferenceNote }); }
    }catch(e){
      closeShiftBtn.disabled = false;
      closeShiftBtn.textContent = originalText;
      toast(e && e.code === 'operation-timeout'
        ? 'انتهت مهلة إغلاق الوردية — قد تكون أُغلقت بالفعل؛ أعد فتح إدارة الوردية للتحقق قبل إعادة المحاولة'
        : 'تعذر إغلاق الوردية — ' + (e.message || 'تحقق من الاتصال'));
    }
  });
}
// إغلاق مدير لوردية كاشير آخر (عيب 11): نفس مسار الإغلاق
// العادي (مهلة + رفض بلا إنترنت + مسار محلي)، لكن الوردية
// تُغلق بالنقد المتوقع لأن الكاشير صاحبها لم يعدّ الدرج — الفارق
// صفر صراحةً. تأكيد قبل التنفيذ، والمدير فقط يصل هنا أصلًا.
async function closeOtherCashierShift(shiftId, afterClose){
  if(!currentUser || currentUser.role !== 'admin'){ toast('إغلاق وردية كاشير آخر للمدير فقط'); return; }
  const shift = (state.shifts || []).find(s => String(s.id) === String(shiftId) && s.status === 'open' && !MatgarUtils.isDeletedFlag(s.deleted));
  if(!shift){ toast('الوردية غير مفتوحة الآن — أعد فتح اللوحة للتحقق'); return; }
  if(String(shift.openedById || '') === String(currentUser.id || '')){ toast('هذه ورديتك — أغلقها من شارة الوردية'); return; }
  const queuedBlockOther = await queuedShiftCloseBlock(shift.id);
  if(queuedBlockOther){
    toast(queuedBlockOther);
    if(typeof afterClose === 'function') afterClose(); else openSystemHealth();
    return;
  }
  // 6: مبيعات الخادم قبل حساب متوقع وردية الغير — نسخة قديمة
  // تغلقها بمتوقع ناقص فيُرفض الإغلاق أو يُسجَّل فارق وهمي.
  // دفعة 5 (وردية #15): السبب الحقيقي كما في إغلاق الوردية العادي.
  // دفعة 6: نفس بديل البيانات المحلية المطابقة للأرصدة المخزنة.
  const refreshedOther = COLLECTIONS_BACKEND_ENABLED ? await refreshShiftSales(shift) : { ok: true };
  let usedLocalFallbackOther = false;
  if(!refreshedOther.ok){
    const fallbackOther = await refreshShiftSalesFallback(shift, refreshedOther);
    if(!fallbackOther.ok){
      toast(fallbackOther.message);
      if(typeof afterClose === 'function') afterClose(); else openSystemHealth();
      return;
    }
    usedLocalFallbackOther = true;
  }
  // ج-2: كما في الإغلاق العادي — البديل يفحصها داخله فلا تُفحص
  // مرتين؛ هذا المسار لم يكن يجدّد المصروفات أصلًا قبل الإغلاق.
  if(!usedLocalFallbackOther){
    const moneyCheckOther = await refreshShiftMoney(shift);
    if(!moneyCheckOther.ok){
      toast(moneyCheckOther.message);
      if(typeof afterClose === 'function') afterClose(); else openSystemHealth();
      return;
    }
  }
  const expectedCash = MatgarUtils.shiftCashSummary(shift, state.sales, state.expenses, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated).expectedCash;
  const otherSummary = MatgarUtils.shiftCloseSummary(shift, state.sales, state.expenses, expectedCash, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
  // تأكيد داخل المنصة لا حوار متصفح أصلي (نفس سبب تسليم القديم).
  if(!await confirmInApp('إغلاق وردية كاشير آخر', `إغلاق وردية #${shift.shiftNo} للكاشير ${shift.openedByName || ''}؟\nعدد الفواتير: ${otherSummary.invoiceCount} · إجمالي المبيعات: ${money(otherSummary.salesTotal)}\nنقدي: ${money(otherSummary.cashSales)} · بطاقة: ${money(otherSummary.cardSales)}\nسيُغلق بالنقد المتوقع ${money(expectedCash)} لأن الكاشير لم يعدّ الدرج.${usedLocalFallbackOther ? '\n⚠️ تعذّر تجديد مبيعات الوردية — الإغلاق ببيانات محلية مطابقة لأرصدة الوردية المخزنة على الخادم' : ''}`, 'إغلاق الوردية')){ if(typeof afterClose === 'function') afterClose(); else openSystemHealth(); return; }
  if(COLLECTIONS_BACKEND_ENABLED && !navigator.onLine){
    toast(MatgarUtils.offlineShiftMessage('close'));
    return;
  }
  try{
    const closedShift = await MatgarUtils.withTimeout((async () => {
      if(COLLECTIONS_BACKEND_ENABLED){
        const closed = await MatgarCollections.closeShift(shift.id, {
          closedAt: Date.now(), closingCash: expectedCash, expectedCash,
          expensesTotal: otherSummary.shiftExpenses,
          cashReturnsOtherShift: otherSummary.cashReturnsOtherShift
        });
        Object.assign(shift, closed);
        return closed;
      }
      const previousShift = { ...shift };
      shift.status = 'closed'; shift.closedAt = Date.now(); shift.closingCash = expectedCash; shift.expectedCash = expectedCash; shift.expensesTotal = otherSummary.shiftExpenses; shift.cashReturnsOtherShift = otherSummary.cashReturnsOtherShift; shift.cashDifference = 0;
      if(!await save('shifts')){
        Object.assign(shift, previousShift);
        throw new Error('تعذر حفظ إغلاق الوردية');
      }
      return shift;
    })(), MatgarUtils.OPERATION_TIMEOUT_MS, 'انتهت مهلة إغلاق الوردية');
    updateShiftBadge();
    toast(`تم إغلاق وردية #${closedShift.shiftNo ?? '—'} للكاشير ${closedShift.openedByName || ''}` + (closedShift.nextOpenShiftId ? ' — تبقى له وردية مفتوحة أخرى' : '') + (usedLocalFallbackOther ? ' — تعذّر تجديد مبيعات الوردية، فأُغلقت ببيانات محلية مطابقة لأرصدة الوردية المخزنة على الخادم' : ''));
    if(typeof afterClose === 'function') afterClose(); else openSystemHealth();
  }catch(e){
    toast(e && e.code === 'operation-timeout'
      ? 'انتهت مهلة إغلاق الوردية — قد تكون أُغلقت بالفعل؛ أعد فتح اللوحة للتحقق قبل إعادة المحاولة'
      : 'تعذر إغلاق الوردية — ' + (e.message || 'تحقق من الاتصال'));
  }
}
function printShift(shift){
  // المبيعات تُحسب لحظة الطباعة لا لحظة فتح نافذة الإدارة: قائمة
  // لحظة الفتح كانت تُمرَّر هنا، فمبيعات وصلت بين الفتح والإغلاق
  // ظهرت في الملخص المؤكد ولم تظهر في الإيصال المطبوع.
  const popup = window.open('', '_blank', 'width=420,height=720');
  if(!popup){ toast('اسمح بالنوافذ المنبثقة لطباعة ملخص الوردية'); return; }
  // دفعة C م-8: الطباعة من shiftCloseSummary نفسه كالنافذة والتأكيد.
  const summary = MatgarUtils.shiftCloseSummary(shift, state.sales, state.expenses,
    MatgarUtils.parseArabicNumber(shift.closingCash) || 0, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
  popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><title>ملخص الوردية #${esc(shift.shiftNo)}</title><style>body{font-family:Arial;margin:18px;color:#111}.line{display:flex;justify-content:space-between;border-bottom:1px solid #ddd;padding:8px 0}h2{text-align:center}</style><h2>${esc(state.settings.storeName||'مطعم وكافيه العشري')}</h2><h3>ملخص الوردية #${esc(shift.shiftNo)}</h3><div class="line"><span data-i18n>الكاشير</span><b>${esc(shift.openedByName)}</b></div><div class="line"><span>عدد الفواتير</span><b>${summary.invoiceCount}</b></div><div class="line"><span>إجمالي المبيعات</span><b>${money(summary.salesTotal)}</b></div><div class="line"><span>نقدي (في الدرج)</span><b>${money(summary.cashSales)}</b></div><div class="line"><span>بطاقة</span><b>${money(summary.cardSales)}</b></div><div class="line"><span>محفظة</span><b>${money(summary.walletSales)}</b></div><div class="line"><span>رسوم توصيل (ضمن الإجمالي)</span><b>${money(summary.deliveryFees)}</b></div><div class="line"><span>الرصيد الافتتاحي</span><b>${money(summary.openingCash)}</b></div><div class="line"><span>مصروفات الوردية</span><b>-${money(summary.shiftExpenses)}</b></div><div class="line"><span>النقد المتوقع</span><b>${money(summary.expectedCash)}</b></div><div class="line"><span>النقد الفعلي</span><b>${money(shift.closingCash)}</b></div><div class="line"><span>الفارق</span><b>${money(shift.cashDifference)}</b></div>${shift.cashDifferenceNote ? `<div class="line"><span>سبب الفارق</span><b>${esc(shift.cashDifferenceNote)}</b></div>` : ''}`); popup.onload = () => { popup.print(); }; popup.onafterprint = () => { popup.close(); }; popup.document.close();
}
document.getElementById('shiftBadge').addEventListener('click', openShiftManager);

function storageModeLabel(){
  if(storageMode === 'firebase') return { text:'☁️ متصل بقاعدة بيانات سحابية — نفس البيانات على أي جهاز', cls:'pill-ok' };
  if(storageMode === 'browser-offline') return { text:'📴 وضع العمل دون إنترنت — سيُزامن تلقائيًا عند عودة الشبكة', cls:'pill-warn' };
  if(storageMode === 'firebase-fallback') return { text:'⚠️ تعذر الاتصال بالسحابة — الحفظ المحلي مؤقت فقط', cls:'pill-bad' };
  if(storageMode === 'claude') return { text:'💾 حفظ داخل Claude', cls:'pill-ok' };
  if(storageMode === 'browser') return { text:'📱 حفظ محلي على هذا الجهاز فقط', cls:'pill-warn' };
  return { text:'⚠️ بدون حفظ دائم (بيانات هذه الجلسة فقط)', cls:'pill-bad' };
}
const THEME_CHOICES = ['light-mint','light-sky','light-lavender','emerald','navy','graphite'];
const THEME_LABELS = {
  'light-mint':'أخضر فاتح',
  'light-sky':'سماوي فاتح',
  'light-lavender':'بنفسجي فاتح',
  emerald:'زمردي',
  navy:'كحلي',
  graphite:'جرافيت وذهبي'
};
const THEME_META_COLORS = {
  'light-mint':'#d9efe3',
  'light-sky':'#d8e9f6',
  'light-lavender':'#e3d8f2',
  emerald:'#0f1f1a',
  navy:'#0e1728',
  graphite:'#1b1a17'
};
function getThemeMode(){
  try{
    const saved = localStorage.getItem('matgar-theme-v1');
    if(THEME_CHOICES.includes(saved)) return saved;
    return 'light-mint'; // القيم القديمة كلها تهاجر للأخضر الفاتح المعتمد
  }catch(_e){ return 'light-mint'; }
}
function applyTheme(mode = getThemeMode()){
  const chosen = THEME_CHOICES.includes(mode) ? mode : 'light-mint';
  document.documentElement.dataset.theme = chosen;
  document.documentElement.dataset.themeMode = chosen;
  try{ localStorage.setItem('matgar-theme-v1', chosen); }catch(_e){}
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_META_COLORS[chosen]);
  document.querySelectorAll('[data-theme-choice]').forEach(item => {
    const selected = item.dataset.themeChoice === chosen;
    item.classList.toggle('is-selected', selected);
    item.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
  const themeName = document.getElementById('loginThemeName');
  if(themeName) themeName.textContent = THEME_LABELS[chosen] || chosen;
  return chosen;
}
document.addEventListener('click', event => {
  const button = event.target.closest?.('[data-theme-choice]');
  if(!button) return;
  const mode = applyTheme(button.dataset.themeChoice);
  if(!button.closest('#loginScreen')) toast(`تم تفعيل سمة ${THEME_LABELS[mode]}`);
});
applyTheme();
/* ================= النسخة الاحتياطية وصحة النظام ================= */
function backupUser(user){
  return { id:user.id, name:user.name, username:user.username, role:user.role, authEmail:user.authEmail || '', active: MatgarUtils.isActiveFlag(user.active) };
}
function buildBackupPayload(history){
  // ح-7: اكتمال النسخة معلن في حمولتها: كاملة فقط من التاريخ الكامل
  // المجلب؛ الحالة المحلية في وضع السحابة نافذة 90 يومًا فنسختها
  // جزئية موسومة بنافذتها. الحالة مقصوصة فقط عندما قُرئت بنافذة
  // فعلًا هذه الجلسة (historyWindowStartMs > 0) أو جاءت من لقطة
  // محلية بعد فشل قراءة سحابية (firebase-fallback) — اللقطة كُتبت
  // من حالة مقصوصة غالبًا ولا يُعلم اكتمالها. أما حالة محلية
  // كاملة (بلا نافذة وبلا فشل، كحالة مزروعة) فنسختها كاملة كما قبل.
  // دفعة D: نسخة كاشير لا تُوسم كاملة أبدًا — تاريخه مقصور
  // على مبيعاته وبلا عملاء/تكاليف، واستعادتها ككاملة تمسح.
  const cashierScoped = !!(currentUser && currentUser.role !== 'admin');
  const fromFullHistory = !!history && !cashierScoped;
  const windowed = COLLECTIONS_BACKEND_ENABLED
    && (historyWindowStartMs > 0 || storageMode === 'firebase-fallback');
  const windowStartMs = windowed && !fromFullHistory
    ? (historyWindowStartMs || Date.now() - 90 * 24 * 60 * 60 * 1000) : 0;
  return {
    schemaVersion: 2,
    exportedAt: Date.now(),
    exportedBy: currentUser ? { id:currentUser.id, username:currentUser.username } : null,
    complete: !cashierScoped && (fromFullHistory || !windowed),
    partial: cashierScoped || (windowed && !fromFullHistory),
    windowStartMs,
    products: [...state.products, ...(state.deletedProducts || [])],
    // التاريخ الكامل يُمرَّر من buildFullBackupPayload؛ الحالة المحلية
    // وحدها نافذة 90 يومًا فلا تصلح نسخة كاملة.
    sales: history?.sales || state.sales, moves: history?.moves || state.moves,
    categories: state.categories, settings: state.settings,
    users: state.users.map(backupUser), suppliers: state.suppliers,
    parked: history?.parkedOrders || state.parked, expenses: history?.expenses || state.expenses, shifts: history?.shifts || state.shifts,
    // علامتا اكتمال الورديات والطلبات المعلقة: الاستعادة لا تحذف
    // القديم منهما إلا إن كانت النسخة كاملة فعلًا فيهما.
    shiftsComplete: Array.isArray(history?.shifts),
    parkedComplete: Array.isArray(history?.parkedOrders),
    // 11: قيود مردود الورديات المغلقة جزء من النسخة — إسقاطها
    // كان يفقدها عند الاستعادة على متجر فارغ أو يتركها يتيمة
    // مزدوجة فوق فواتير مستبدلة. من التاريخ الكامل إن جُلب،
    // وإلا قيود الحالة المحلية (نافذة) بلا علامة اكتمال فتُدمج
    // عند الاستعادة ولا تحذف الأقدم منها.
    returnAdjustmentsComplete: Array.isArray(history?.returnAdjustments),
    ...((Array.isArray(history?.returnAdjustments)
      || (state.returnAdjustments || []).length)
      ? { returnAdjustments: history?.returnAdjustments || state.returnAdjustments } : {}),
    // العملاء فقط مع التاريخ الكامل؛ نسخة محلية بلا تاريخ لا تحمل
    // قائمة فارغة قد تمسح العملاء عند الاستعادة.
    ...(Array.isArray(history?.customers) ? { customers: history.customers } : {}),
    // التكلفة السرية وأوامر الشراء والجرد: من التاريخ الكامل إن جُلب،
    // وإلا من حالة المدير المحملة (لا قائمة فارغة تمسح عند الاستعادة).
    ...((Array.isArray(history?.productCosts) || state.productCosts.length)
      ? { productCosts: history?.productCosts || state.productCosts } : {}),
    // لقطات تكلفة وقت البيع (المرحلة 3-3): من التاريخ الكامل إن جُلب.
    ...((Array.isArray(history?.saleCosts) || (state.saleCosts || []).length)
      ? { saleCosts: history?.saleCosts || state.saleCosts } : {}),
    // دفتر الخزينة والآجل (المرحلة 4): من التاريخ الكامل إن جُلب،
    // وإلا من حالة المدير المحملة (لا قائمة فارغة تمسح عند
    // الاستعادة). اكتماله من عدم قصّه — نسخة مقصوصة تدمج فقط.
    ...((Array.isArray(history?.ledgerMoves) || (state.ledgerMoves || []).length)
      ? { ledgerMoves: history?.ledgerMoves || state.ledgerMoves,
          ledgerMovesComplete: (history?.ledgerMovesTruncated === true
            || state.ledgerMovesTruncated === true) ? false : true } : {}),
    // سجل التدقيق (المرحلة 3-6): من التاريخ الكامل إن جُلب؛ يُحفظ
    // في الملف مرجعًا ولا يُستعاد (قواعده تمنع الكتابة باسم غير الكاتب).
    ...((Array.isArray(history?.auditLog) || (history && history.auditLogTruncated))
      ? { auditLog: history.auditLog || [], auditLogTruncated: history.auditLogTruncated === true } : {}),
    ...((Array.isArray(history?.purchaseOrders) || state.purchaseOrders.length)
      ? { purchaseOrders: history?.purchaseOrders || state.purchaseOrders } : {}),
    ...((Array.isArray(history?.stockCounts) || state.stockCounts.length)
      ? { stockCounts: history?.stockCounts || state.stockCounts } : {})
  };
}
// نسخة كاملة فعلًا: يجلب المبيعات والحركات والمصروفات كلها وقت الإنشاء
// فقط، بدل نسخ حالة النافذة المحلية وادعاء أنها كاملة.
async function buildFullBackupPayload(){
  // بلا سحابة/مستخدم يعود لحالة الجهاز — buildBackupPayload يوسمها
  // جزئية (في وضع السحابة) فلا تُقدَّم كاملة؛ المتصلون يفحصون partial.
  if(!COLLECTIONS_BACKEND_ENABLED || !db || !currentUser) return buildBackupPayload();
  // النسخة الكاملة تقرأ التاريخ كله وتتم مباشرة دون تحذير؛ لا تنبيه إلا
  // عند تقدير حقيقي ضخم مثبت بالأرقام (قرار صاحب المنصة).
  const estimate = await MatgarCollections.estimateHistoryFetch(currentUser, {
    startMs: 0, fullHistory: true
  });
  if(!await confirmLargeHistoryFetch(estimate, 'إنشاء النسخة الاحتياطية الكاملة')) return null;
  const history = await MatgarCollections.fetchFullHistory(currentUser);
  // المرحلة 4: الدفتر لا يأتي مع التاريخ الكامل (يُجلب كسولًا
  // عند فتح شاشته) فيُجلب هنا صراحةً للنسخة الكاملة.
  if(currentUser && currentUser.role === 'admin'){
    try{
      const ledger = await MatgarCollections.listLedgerMoves(5000);
      history.ledgerMoves = ledger.items;
      history.ledgerMovesTruncated = ledger.truncated === true;
    }catch(_e){ /* نسخة بلا دفتر أفضل من بلا نسخة */ }
  }
  return buildBackupPayload(history);
}
function lastCloudSyncAt(){
  try{ return Number(localStorage.getItem('matgar-last-cloud-sync-v1') || 0); }catch(_e){ return 0; }
}
// آخر اتصال سحابي ناجح فعلًا: يُحدَّث عند تحميل البيانات وحفظها ووصول
// لقطة اشتراك ومزامنة الطابور — لا عند مزامنة الأوفلاين فقط كما كان،
// فلا تعرض اللوحة «لم تتم مزامنة» رغم عمل السحابة. مخنوق زمنيًا حتى
// لا نكتب localStorage مع كل لقطة.
let lastCloudSyncMarkAt = 0;
function markCloudSyncSuccess(){
  const now = Date.now();
  if(now - lastCloudSyncMarkAt < 30000) return;
  lastCloudSyncMarkAt = now;
  try{ localStorage.setItem('matgar-last-cloud-sync-v1', String(now)); }catch(_e){}
}
/* لوحة صحة النظام الشاملة: فحوص من الحالة المحمّلة والقياسات الموجودة
   (صفر قراءات Firestore إضافية)، وسجل الأخطاء الملتقطة، وشارة على
   مدخلها عند أي خطأ أو تحذير. فحص الاتصال الحي قراءة مستند واحد وبطلب
   صريح من المدير فقط. الكاشير يرى نسخة مختصرة تخص عمله (اتصال، طابور
   جهازه، ورديته، مطبخه، نسخة التطبيق) — بلا نسخ احتياطي ولا مخزون
   ولا تفاصيل سجل الأخطاء ولا زر مسح، حتى لا تتسرب أرقام المحل ولا
   يُمسح دليل خطأ يحتاجه المدير. */
let healthPingLatencyMs = null;
async function serviceWorkerHealth(){
  if(!('serviceWorker' in navigator)) return { supported:false, active:false, waiting:false, cacheVersion:'' };
  try{
    const registration = await navigator.serviceWorker.getRegistration();
    let cacheVersion = '';
    if(window.caches){
      const keys = await caches.keys().catch(() => []);
      const shell = keys.find(key => key.startsWith('matgar-elashry-shell-'));
      if(shell) cacheVersion = shell.replace('matgar-elashry-shell-', '');
    }
    return {
      supported: true,
      active: !!(registration && registration.active),
      waiting: !!(registration && registration.waiting),
      cacheVersion
    };
  }catch(_e){
    return { supported:true, active:false, waiting:false, cacheVersion:'' };
  }
}
/* آخر حفظ إعدادات مثبَت: يُسجَّل في localStorage عند نجاح الحفظ
   المتحقَّق فقط (writeState يقرأ بعد الكتابة ويرجع false عند أي
   اختلاف)، ويُعرض في الإعدادات بقيم التليفون/الواتساب/العنوان
   المقروءة بعد الحفظ — فلا يظهر «محفوظ» إلا ما ثُبّت فعلًا. */
const LAST_SETTINGS_SAVE_KEY = 'matgar-last-settings-save-v1';
function recordLastSettingsSave(){
  try{
    localStorage.setItem(LAST_SETTINGS_SAVE_KEY, JSON.stringify({
      at: Date.now(),
      phone: state.settings.contactPhone || '',
      whatsapp: state.settings.contactWhatsapp || '',
      address: state.settings.contactAddress || ''
    }));
  }catch(_e){}
}
function readLastSettingsSave(){
  try{
    const raw = localStorage.getItem(LAST_SETTINGS_SAVE_KEY);
    if(!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  }catch(_e){ return null; }
}
function lastSettingsSaveText(){
  const record = readLastSettingsSave();
  if(!record || !Number(record.at)) return 'لم يُسجَّل حفظ للإعدادات بعد على هذا الجهاز.';
  const when = new Date(Number(record.at)).toLocaleString('ar-EG');
  const phone = record.phone || '—';
  const whatsapp = record.whatsapp || '—';
  const address = record.address || '—';
  return `آخر حفظ للإعدادات: ${when} · التليفون: ${phone} · الواتساب: ${whatsapp} · العنوان: ${address}`;
}
/* تحديث نسخة المنصة الآن: طريق حتمي للنسخة الجديدة. registration.update()
   يفحص خادمًا جديدًا؛ والمنتظر يُفعَّل برسالة SKIP_WAITING (كما في
   بانر التحديث) قبل إعادة التحميل — إعادة تحميل وحدها لا تُفعّله مع
   تبويب آخر مفتوح فيبقى المستخدم على القديمة بصمت. وإن لم يظهر
   تحديث خلال المهلة يُقال صراحة إن الفحص لم يحسم لا أن النسخة أحدث. */
async function refreshAppVersion(){
  if(!('serviceWorker' in navigator)){ toast('المتصفح لا يدعم Service Worker — حدّث المتصفح'); return; }
  let registration;
  try{
    registration = await navigator.serviceWorker.getRegistration();
  }catch(_e){ registration = null; }
  if(!registration){ toast('لا يوجد Service Worker مسجّل — أعد فتح المنصة'); return; }
  toast('جاري فحص نسخة جديدة من المنصة...');
  try{ await registration.update(); }catch(_e){
    toast('تعذّر فحص التحديث — تحقق من الاتصال وحاول مرة أخرى');
    return;
  }
  // دفعة 5 (L3): تفعيل المنتظر برسالة لا بإعادة تحميل وحدها،
  // وانتظار controllerchange حتى 8 ثوانٍ؛ بلا تفعيل تُقال الحقيقة.
  const activateWaiting = () => new Promise(resolve => {
    const waiting = registration.waiting;
    if(!waiting){ resolve(false); return; }
    const timer = setTimeout(() => { navigator.serviceWorker.removeEventListener('controllerchange', onChange); resolve(false); }, 8000);
    const onChange = () => { clearTimeout(timer); navigator.serviceWorker.removeEventListener('controllerchange', onChange); resolve(true); };
    navigator.serviceWorker.addEventListener('controllerchange', onChange);
    try{ waiting.postMessage({ type: 'SKIP_WAITING' }); }
    catch(_e){ clearTimeout(timer); navigator.serviceWorker.removeEventListener('controllerchange', onChange); resolve(false); }
  });
  const activateOrExplain = async () => {
    if(await activateWaiting()){ window.location.reload(); return true; }
    toast('نُزّلت نسخة جديدة لكن لم تُفعَّل — أغلق تبويبات المنصة الأخرى وأعد فتحها');
    return false;
  };
  if(registration.waiting){ await activateOrExplain(); return; }
  const found = await new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), 8000);
    const onFound = () => {
      const installing = registration.installing;
      if(!installing){ clearTimeout(timer); resolve(false); return; }
      installing.addEventListener('statechange', () => {
        // عامل جديد مثبَّت يُعاد تحميل الصفحة ليتولى، سواء كان هناك
        // متحكم قديم أم لا (أول تثبيت بلا متحكم أصلًا). اشتراط وجود
        // متحكم هنا كان ينتظر 8 ثوانٍ ثم يزعم «نسختك أحدث نسخة» رغم
        // تثبيت نسخة جديدة للتو.
        if(installing.state === 'installed'){
          clearTimeout(timer); resolve(true);
        }else if(installing.state === 'redundant'){
          clearTimeout(timer); resolve(false);
        }
      });
    };
    if(registration.installing) onFound();
    else registration.addEventListener('updatefound', onFound, { once: true });
  });
  if(found){ await activateOrExplain(); return; }
  toast('لم يظهر تحديث جديد خلال الفحص — قد يكون التنزيل ما زال جاريًا؛ أعد المحاولة بعد قليل');
}
async function getSystemHealthSnapshot(recordPerf = true){
  if(recordPerf) perfStart('healthCheck');
  const isAdmin = currentUser && currentUser.role === 'admin';
  const queue = window.MatgarOfflineQueue;
  let queueReadFailed = false;
  const queueItems = (queue) ? await queue.list().then(items => {
    recordHealthSuccess('قراءة طابور المزامنة');
    return items;
  }).catch(error => {
    recordHealthError('قراءة طابور المزامنة', error);
    queueReadFailed = true;
    return [];
  }) : [];
  const estimate = navigator.storage?.estimate ? await navigator.storage.estimate().catch(() => ({})) : {};
  const sw = await serviceWorkerHealth();
  if(recordPerf) perfEnd('healthCheck');
  const perf = window.MatgarPerf?.snapshot ? window.MatgarPerf.snapshot() : { durations:{}, counts:{} };
  const errorLog = readHealthErrorLog();
  // أ: نجاح كل عملية على حدة لتصنيف أخطائها — خريطة نجاحات
  // موثقة من العمليات نفسها لا من حفظ الإعدادات وحده؛ وحفظ
  // الإعدادات القديم يُدمج لتوافق الأجهزة التي سجّلته قبلها.
  // لا فحص استباقي لكتابة العدّاد: التحقق يتطلب كتابة تستهلك
  // رقم فاتورة وتخاطر بتكراره؛ دليله نجاح البيع نفسه وتقدّم
  // أرقام الفواتير.
  const lastSettingsSave = (isAdmin) ? readLastSettingsSave() : null;
  const lastSuccessBySource = { ...readHealthSuccessMap() };
  if (lastSettingsSave && Number(lastSettingsSave.at)) {
    lastSuccessBySource['حفظ البيانات (settings)'] = Math.max(
      Number(lastSettingsSave.at), Number(lastSuccessBySource['حفظ البيانات (settings)']) || 0);
  }
  // د: أعلام اقتطاع النافذة تُمرَّر للفحص — بلا نافذة (0) لا قصّ.
  const historyTruncated = [
    ...((historyWindowStartMs || 0) > 0 ? [
      ...(shiftsHistoryTruncated ? ['الورديات'] : []),
      ...((salesHistoryCompleteFromMs || 0) > (historyWindowStartMs || 0) ? ['المبيعات'] : []),
      ...((expensesHistoryCompleteFromMs !== null && (expensesHistoryCompleteFromMs || 0) > (historyWindowStartMs || 0)) ? ['المصروفات'] : []),
      ...(state.returnAdjustmentsTruncated ? ['قيود المردود'] : []),
      ...(state.purchaseOrdersTruncated ? ['أوامر الشراء'] : []),
      ...(state.stockCountsTruncated ? ['الجرد'] : []),
      ...(state.parkedOrdersTruncated ? ['المعلّقة'] : [])
    ] : []),
    // 14: سقفا المنتجات/التكاليف لا علاقة لهما بنافذة التاريخ.
    ...(state.productsTruncated ? ['المنتجات (عند سقف 5000)'] : []),
    ...(state.productCostsTruncated ? ['تكاليف المنتجات (عند سقف 5000)'] : [])
  ];
  const health = MatgarUtils.systemHealthChecks({
    nowMs: Date.now(),
    isAdmin,
    currentUserId: currentUser?.id || '',
    online: navigator.onLine,
    cloud: !!db && storageMode === 'firebase',
    storageMode,
    dataLoadFailed,
    lastSyncAt: lastCloudSyncAt(),
    lastSyncLatencyMs: healthPingLatencyMs,
    lastSuccessBySource,
    queueItems,
    queueReadFailed,
    backup: (isAdmin) ? weeklyBackupState() : null,
    // ب: نجاح النسخة السحابية من الإعدادات السحابية (عبر
    // الأجهزة) أو حالة هذا الجهاز؛ وفشلها من هذا الجهاز.
    cloudBackup: (isAdmin) ? {
      lastSuccessAt: Number(state.settings.lastCloudBackupAt) || Number(readCloudBackupState().lastSuccessAt) || 0,
      lastFailureAt: Number(readCloudBackupState().lastFailureAt) || 0
    } : null,
    history: { windowStartMs: historyWindowStartMs || 0, truncated: historyTruncated },
    shifts: state.shifts,
    sales: state.sales,
    products: state.products,
    sw,
    localBytes: estimate.usage || 0,
    quotaBytes: estimate.quota || 0,
    perfDurations: perf.durations || {},
    errorLog
  });
  return { isAdmin, health, errorLog, perf, lastSyncAt: lastCloudSyncAt(), lastSuccessBySource };
}
// فحص اتصال حي: قراءة مستند الإعدادات الواحد فقط، بطلب صريح من المدير،
// لقياس زمن الاستجابة الحقيقي بدل الاكتفاء بحالة الشبكة.
async function pingCloudConnection(){
  if(!currentUser || currentUser.role !== 'admin') return;
  const started = performance.now();
  try{
    if(!db || typeof MatgarCollections === 'undefined' || !MatgarCollections.collection){
      throw new Error('قاعدة البيانات غير مهيأة');
    }
    await MatgarCollections.collection('settings').doc('main').get();
    healthPingLatencyMs = Math.max(0, performance.now() - started);
    recordHealthSuccess('فحص الاتصال بالسحابة');
    markCloudSyncSuccess();
    toast(`الاتصال بالسحابة يعمل — زمن الاستجابة ${Math.round(healthPingLatencyMs)} مللي ثانية`);
  }catch(e){
    healthPingLatencyMs = null;
    recordHealthError('فحص الاتصال بالسحابة', e);
    toast('تعذر الوصول للسحابة — سُجّل الخطأ في لوحة صحة النظام');
  }
  openSystemHealth();
}
const HEALTH_STATUS_META = {
  ok:   { icon:'✓', label:'سليم', pill:'pill-ok' },
  warn: { icon:'⚠', label:'يحتاج متابعة', pill:'pill-warn' },
  bad:  { icon:'✗', label:'مشكلة', pill:'pill-bad' },
  info: { icon:'ℹ', label:'معلومة', pill:'pill-info' }
};
async function openSystemHealth(){
  openModal('<div class="modal-title">لوحة صحة النظام</div><div id="healthPanel" class="stack"><div class="empty">جاري الفحص...</div></div>');
  const h = await getSystemHealthSnapshot();
  const panel = document.getElementById('healthPanel');
  if(!panel) return;
  const overall = HEALTH_STATUS_META[h.health.overall] || HEALTH_STATUS_META.ok;
  const overallText = h.health.overall === 'ok'
    ? 'النظام سليم — كل الفحوص ناجحة'
    : `يوجد ${h.health.badCount ? `${h.health.badCount} مشكلة` : ''}${h.health.badCount && h.health.warnCount ? ' و' : ''}${h.health.warnCount ? `${h.health.warnCount} تحذير` : ''} — راجع التفاصيل بالأسفل`;
  const healthRank = { bad: 0, warn: 1, info: 2, ok: 3 };
  const checkRows = [...h.health.checks]
    .sort((a, b) => (healthRank[a.status] ?? 2) - (healthRank[b.status] ?? 2))
    .map(check => {
    const meta = HEALTH_STATUS_META[check.status] || HEALTH_STATUS_META.info;
    return `<div class="health-check health-${check.status}">
      <span class="health-icon" aria-hidden="true">${meta.icon}</span>
      <div class="health-check-body">
        <div class="row between" style="gap:8px;"><b>${esc(check.title)}</b><span class="pill ${meta.pill}">${meta.label}</span></div>
        <div class="muted" style="margin-top:3px;">${esc(check.detail)}</div>
        ${check.action ? `<div class="health-action">${esc(check.action)}</div>` : ''}
      </div>
    </div>`;
  }).join('');
  const perfLabels = { loadAll:'تحميل البيانات', renderAll:'رسم الشاشة', healthCheck:'فحص الصحة' };
  const perfRows = Object.entries(h.perf.durations || {})
    .filter(([_name, v]) => Number(v.samples || 0) > 0)
    .slice(-4)
    .map(([name,v]) => `<div class="rline"><span>${esc(perfLabels[name] || name)}</span><b>${Number(v.lastMs || 0).toFixed(1)} م.ث</b><span class="muted">متوسط ${Number(v.averageMs || 0).toFixed(1)} · ${Number(v.samples || 0)} قياس</span></div>`).join('');
  // سجل الأخطاء للمدير فقط؛ الكاشير يرى عدّاد الفحص وحده دون التفاصيل.
  // خطأ قبل آخر مزامنة ناجحة ولم يتكرر بعدها يُوسم «قديم» صراحة حتى
  // لا يظنه المدير مشكلة قائمة بعد إصلاح سببها (permission-denied).
  const freshness = MatgarUtils.healthErrorFreshness(h.errorLog, h.lastSyncAt, h.lastSuccessBySource);
  const perSourceMode = !!(h.lastSuccessBySource && Object.keys(h.lastSuccessBySource).length);
  const staleLabel = perSourceMode ? 'قديم — قبل آخر نجاح للعملية نفسها' : 'قديم — قبل آخر مزامنة ناجحة';
  const staleKeys = new Set(freshness.stale.map(item => `${item.source}|${item.message}|${item.lastAt || item.at}`));
  const errorRows = h.isAdmin ? h.errorLog.map(item => {
    const stale = staleKeys.has(`${item.source}|${item.message}|${item.lastAt || item.at}`);
    return `
    <div class="health-error">
      <div class="row between" style="gap:8px;">
        <b>${esc(item.source)}${stale ? ` <span class="pill">${esc(staleLabel)}</span>` : ''}</b>
        <span class="muted">${esc(new Date(Number(item.lastAt || item.at) || Date.now()).toLocaleString('ar-EG'))}${Number(item.count) > 1 ? ` · تكرر ${Number(item.count)} مرة` : ''}</span>
      </div>
      <div class="health-error-message">${esc((() => {
        const m = String(item.message || '');
        if (/permission-denied/i.test(m)) return 'مشكلة صلاحية — حسابك لا يملك إذن هذه العملية، راجع دور الحساب أو قواعد البيانات.';
        if (/unavailable|network|offline|failed to fetch/i.test(m)) return 'مشكلة اتصال — تعذر الوصول للسحابة وقتها، تحقق من الإنترنت.';
        if (/quota|resource-exhausted/i.test(m)) return 'حصة القراءة/الكتابة اليومية للخطة المجانية استُهلكت — تتجدد غدًا.';
        if (/timeout|deadline/i.test(m)) return 'انتهت مهلة العملية — قد تكون تمت على الخادم، تحقق قبل إعادة المحاولة.';
        return 'خطأ تقني مسجل — التفاصيل بالأسفل كما وردت.';
      })())}<br><span class="muted">${esc(item.message)}</span></div>
    </div>`;
  }).join('') : '';
  const staleNote = h.isAdmin && freshness.stale.length
    ? `<div class="muted" style="margin-top:6px;">الأخطاء الموسومة «قديم» وقعت ${perSourceMode ? 'قبل آخر نجاح موثَّق للعملية نفسها' : 'قبل آخر مزامنة ناجحة'} ولم تتكرر بعدها — غالبًا من قبل إصلاح سببها. امسح السجل لبدء صفحة نظيفة، وأي خطأ جديد سيظهر هنا فورًا.</div>`
    : '';
  // إغلاق مدير لوردية كاشير آخر (عيب 11): المستودع يدعمه
  // (closeShift يقبل المدير ويخلي activeShiftId للمالك)، لكن
  // الواجهة كانت تعرض وردية المستخدم نفسه فقط. قسم للمدير فقط
  // هنا يعرض الورديات المفتوحة للغير مع زر إغلاق وتأكيد.
  const otherShifts = h.isAdmin ? MatgarUtils.otherOpenShifts(state.shifts, currentUser?.id) : [];
  const otherShiftsCard = h.isAdmin ? `<div class="card">
    <b>ورديات مفتوحة لكاشير آخر</b>
    ${otherShifts.length ? `<div class="muted" style="margin:6px 0;">تُغلق بالنقد المتوقع لأن الكاشير صاحب الوردية لم يعدّ الدرج — الفارق صفر صراحةً.</div>
    ${otherShifts.map(shift => {
      const cash = MatgarUtils.shiftCashSummary(shift, state.sales, state.expenses, Date.now(), state.shifts, state.returnAdjustments, state.returnAdjustmentsTruncated);
      return `<div class="rline"><span>وردية #${esc(shift.shiftNo)} · ${esc(shift.openedByName || 'كاشير')}</span><span class="muted">${esc(fmtDateShort(shift.openedAt))} · متوقع ${esc(money(cash.expectedCash))}</span><button class="btn btn-danger btn-sm" type="button" data-close-other-shift="${esc(shift.id)}" data-i18n>إغلاق</button></div>`;
    }).join('')}` : '<div class="muted" style="margin-top:6px;">لا توجد ورديات مفتوحة لكاشير آخر</div>'}
  </div>` : '';
  panel.innerHTML = `
    <div class="card health-overall health-${h.health.overall}">
      <div class="row between" style="gap:8px;"><b>الحالة العامة</b><span class="pill ${overall.pill}">${overall.icon} ${overall.label}</span></div>
      <div class="muted" style="margin-top:6px;">${esc(overallText)}</div>
    </div>
    <div class="card"><b>فحوص النظام</b><div class="health-checks">${checkRows}</div></div>
    ${otherShiftsCard}
    ${h.isAdmin ? `<div class="card">
      <div class="row between" style="gap:8px;"><b>سجل الأخطاء على هذا الجهاز</b>${h.errorLog.length ? '<button class="btn btn-ghost btn-sm" id="healthClearErrorsBtn" type="button">مسح السجل</button>' : ''}</div>
      ${staleNote}
      ${errorRows || '<div class="muted" style="margin-top:6px;">لا أخطاء مسجلة — أي خطأ يحدث سيظهر هنا تلقائيًا</div>'}
    </div>` : ''}
    <div class="card"><b>قياسات الأداء الأخيرة</b>${perfRows || '<div class="muted" style="margin-top:6px;">لا قياسات بعد في هذه الجلسة</div>'}</div>
    ${h.isAdmin ? '<button class="btn btn-outline btn-block" id="healthPingBtn" type="button">فحص الاتصال الآن</button>' : ''}
    <button class="btn btn-primary btn-block" id="healthRefreshBtn" type="button">إعادة الفحص</button>`;
  document.getElementById('healthRefreshBtn')?.addEventListener('click', openSystemHealth);
  document.getElementById('healthPingBtn')?.addEventListener('click', pingCloudConnection);
  panel.querySelectorAll('[data-close-other-shift]').forEach(btn => {
    btn.addEventListener('click', () => closeOtherCashierShift(btn.getAttribute('data-close-other-shift')));
  });
  document.getElementById('healthClearErrorsBtn')?.addEventListener('click', async () => {
    if(!await confirmInApp('مسح سجل الأخطاء', 'مسح سجل الأخطاء من هذا الجهاز؟ أي خطأ جديد سيظهر هنا فورًا بعد المسح.', 'مسح السجل')){ openSystemHealth(); return; }
    clearHealthErrorLog();
    toast('تم مسح سجل الأخطاء');
    openSystemHealth();
  });
  updateHealthBadge(true);
}
// شارة مدخل صحة النظام: نقطة على زر الإعدادات وعدّاد على زر اللوحة
// داخلها عند أي مشكلة أو تحذير، دون نوافذ منبثقة. نفس لقطة اللوحة
// حرفيًا (تخزين وSW وأداء حقيقيون) حتى لا تقول الشارة «سليم»
// واللوحة تقول غير ذلك؛ مخنوقة زمنيًا حتى لا تقرأ IndexedDB كل رسم.
let healthBadgeUpdatedAt = 0;
let healthBadgeUpdating = false;
async function updateHealthBadge(force = false){
  const now = Date.now();
  if(healthBadgeUpdating || (!force && now - healthBadgeUpdatedAt < 15000)) return;
  healthBadgeUpdating = true;
  healthBadgeUpdatedAt = now;
  try{
    const { health } = await getSystemHealthSnapshot(false);
    const attention = health.badCount + health.warnCount;
    const gear = document.getElementById('settingsBtn');
    if(gear){
      let dot = gear.querySelector('.health-gear-dot');
      if(!dot){
        dot = document.createElement('span');
        dot.className = 'health-gear-dot';
        gear.appendChild(dot);
      }
      dot.hidden = !currentUser || attention === 0;
      dot.classList.toggle('is-bad', health.badCount > 0);
      gear.title = attention
        ? `الإعدادات — صحة النظام: ${health.badCount} مشكلة و${health.warnCount} تحذير`
        : 'الإعدادات';
    }
    const badge = document.getElementById('systemHealthBadge');
    if(badge){
      badge.hidden = attention === 0;
      badge.textContent = String(attention);
      badge.className = `health-entry-badge ${health.badCount ? 'is-bad' : 'is-warn'}`;
    }
  }catch(_e){ /* الشارة لا يجب أن توقف الرسم أبدًا */ }
  finally{ healthBadgeUpdating = false; }
}
healthBadgeReady = true;
window.__matgarHealthBadgeRefresh = () => updateHealthBadge(true);
/* تثبيت المنصة كتطبيق: Chrome/Edge يعرضان حدثًا نمسكه ونعرض زرًا
   واضحًا في الإعدادات بدل انتظار قائمة المتصفح؛ iPhone/iPad بلا
   حدث، فنرشد لخطوات Safari صراحة. المثبّت أصلًا لا يُزعج. */
let deferredInstallPrompt = null;
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  deferredInstallPrompt = event;
});
window.addEventListener('appinstalled', () => { deferredInstallPrompt = null; });
function installPlatformState(){
  const standalone = window.matchMedia?.('(display-mode: standalone)')?.matches
    || window.navigator.standalone === true;
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent || '')
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return { standalone: !!standalone, ios, canPrompt: !!deferredInstallPrompt };
}
function installCardHtml(){
  const { standalone, ios, canPrompt } = installPlatformState();
  if(standalone){
    return `<div class="card" style="margin-bottom:14px;">
      <div class="row between" style="margin-bottom:6px;"><b>تثبيت المنصة</b><span class="pill pill-ok">مثبّتة كتطبيق</span></div>
      <div class="muted">المنصة تعمل الآن من أيقونتها على هذا الجهاز، وتفتح حتى بدون إنترنت.</div>
    </div>`;
  }
  return `<div class="card" style="margin-bottom:14px;">
    <div class="row between" style="margin-bottom:6px;"><b>تثبيت المنصة كتطبيق</b><span class="pill">على هذا الجهاز</span></div>
    <div class="muted" style="margin-bottom:8px;">التثبيت يضع أيقونة على الشاشة الرئيسية ويفتح المنصة بملء الشاشة وبدون إنترنت عند الحاجة.</div>
    ${canPrompt
      ? '<button class="btn btn-primary btn-block" id="installAppBtn" type="button">تثبيت المنصة الآن</button>'
      : ios
        ? '<div class="muted">على iPhone/iPad: افتح المنصة في Safari، اضغط زر المشاركة، ثم «إضافة إلى الشاشة الرئيسية».</div>'
        : '<div class="muted">من قائمة المتصفح اختر «تثبيت التطبيق» أو «إضافة إلى الشاشة الرئيسية» إن ظهرت؛ وإن لم تظهر فالمتصفح لا يدعم التثبيت أو المنصة مثبّتة أصلًا.</div>'}
  </div>`;
}
window.addEventListener('offline-queue-changed', () => updateHealthBadge(true));
window.addEventListener('online', () => updateHealthBadge(true));
window.addEventListener('offline', () => updateHealthBadge(true));
/* ===== المساعد الذكاء الاصطناعي: للمدير والكاشير =====
   حارس صلاحية داخل الدالة نفسها لا إخفاء زر فقط. المفتاح على
   الجهاز (localStorage) ويدخّله المدير من الإعدادات؛ المدير
   بسياقه الكامل (مبيعات ومخزون وأخطاء)، والكاشير بسياقه
   المحدود (منيو وأسعار وتوفر وطريقة استخدام) بلا أي أرقام
   مالية ولا أسعار شراء ولا بيانات مدير. السياق المرسل ملخص
   من state بلا بيانات عملاء. */
let lastOfflinePendingCount = null;
// مخزن مفتاح Gemini السحابي: مستند stores/main/adminSecrets/aiKey
// — المدير يكتبه مرة واحدة من الإعدادات، والقواعد تسمح بقراءته
// لكل موظف مسجل (مدير/كاشير) ليعمل المساعد للكل بلا إعادة
// إدخال (قرار المالك 2026-12-24)؛ الكتابة والحذف للمدير فقط.
// يُحقن عند دخول أي موظف ويُسحب عند الخروج.
// القيمة لا تُسجَّل في سجل المراجعة ولا في سجل الأخطاء أبدًا —
// الدوال هنا تُرجع نجاحًا/فشلًا فقط، والمفتاح نفسه لا يمر إلا
// إلى Firestore في حقل key.
function aiKeyCloudDoc(){
  try{
    if(typeof MatgarCollections === 'undefined' || !MatgarCollections.collection) return null;
    return MatgarCollections.collection('adminSecrets').doc('aiKey');
  }catch(_e){ return null; }
}
const aiKeyCloudStore = {
  async get(){
    const ref = aiKeyCloudDoc();
    if(!ref) return '';
    const snap = await MatgarUtils.withTimeout(ref.get(), 15000, 'انتهت مهلة قراءة مفتاح المساعد');
    if(!snap || !snap.exists) return '';
    const data = snap.data() || {};
    return typeof data.key === 'string' ? data.key.trim() : '';
  },
  async set(key){
    const ref = aiKeyCloudDoc();
    if(!ref) return false;
    const value = String(key || '').trim();
    if(!value) return false;
    await MatgarUtils.withTimeout(ref.set({
      key: value,
      updatedAt: Date.now(),
      updatedBy: (currentUser && currentUser.id) || ''
    }), 15000, 'انتهت مهلة حفظ مفتاح المساعد');
    return true;
  },
  async remove(){
    const ref = aiKeyCloudDoc();
    if(!ref) return false;
    await MatgarUtils.withTimeout(ref.delete(), 15000, 'انتهت مهلة مسح مفتاح المساعد');
    return true;
  }
};
function syncAiKeyCloudStore(){
  if(!window.MatgarAI || typeof window.MatgarAI.setCloudKeyStore !== 'function') return;
  const staffOnline = currentUser && (currentUser.role === 'admin' || currentUser.role === 'cashier');
  window.MatgarAI.setCloudKeyStore(staffOnline ? aiKeyCloudStore : null);
}
// قراءة المفتاح للسؤال بمهلة قصيرة: المحلي فوري؛ والسحابة (جهاز
// جديد بلا نسخة محلية) تُنتظر 8 ثوانٍ فقط ثم يُعرض «لا مفتاح»
// بدل تعليق الشاشة على شبكة بطيئة.
async function fetchAiKeyForAssistant(){
    if(!window.MatgarAI) return '';
  try{
    const key = await MatgarUtils.withTimeout(window.MatgarAI.getKeyAsync(), 8000, 'مهلة قراءة مفتاح المساعد');
    return String(key || '').trim();
  }catch(_e){ return ''; }
}
async function openAiAssistant(){
  const isAdmin = currentUser && currentUser.role === 'admin';
  const isCashier = currentUser && currentUser.role === 'cashier';
  if(!currentUser || (!isAdmin && !isCashier)){ toast('المساعد الذكاء الاصطناعي للمدير والكاشير فقط'); return; }
  // الشات يفتح دائمًا: حتى لو فشل تحميل الوحدة أو غاب المفتاح،
  // تظهر نافذة برسالة واضحة بدل رفض الفتح بصمت.
  if(!(await ensureAiAssistant())){
    openModal('<div class="modal-title">🤖 المساعد الذكاء الاصطناعي</div>'
      + '<div class="card" style="line-height:1.8;">المساعد غير متاح الآن — تحقق من الاتصال وأعد فتح الصفحة، وجرّب تاني.</div>');
    return;
  }
  syncAiKeyCloudStore();
  const hasKey = !!(await fetchAiKeyForAssistant());
  const role = isAdmin ? 'admin' : 'cashier';
  let messages = window.MatgarAI.loadChat(currentUser.id);
  const alerts = window.MatgarAI.buildAlerts(state, role, window.MatgarUtils, Date.now(),
    { pendingOffline: lastOfflinePendingCount });
  const quick = isAdmin
    ? ['مبيعات اليوم كام؟', 'إيه النواقص في المخزون؟', 'اقترح أصناف أضيفها للمنيو', 'اقترح أسعار للأصناف الضعيفة']
    : ['إيه المتوفر في المنيو؟', 'إيه الأصناف اللي قربت تخلص؟', 'إزاي أعلّق فاتورة؟', 'ظهر لي خطأ في البيع، أعمل إيه؟'];
  const noKeyNote = isAdmin
    ? 'لسه ما دخلتش مفتاح Gemini — ادخله مرة واحدة من الإعدادات عشان المساعد يشتغل للكل. المفتاح مجاني من aistudio.google.com ومحفوظ في المنصة.'
    : 'المساعد محتاج مفتاح Gemini — اطلب من المدير يدخله مرة واحدة من الإعدادات، وبعدها يشتغل للكل.';
  openModal(`
    <div class="modal-title">🤖 المساعد الذكاء الاصطناعي</div>
    <div class="muted" style="font-size:12px;margin-bottom:10px;line-height:1.7;">تنبيه: سؤالك وملخص أرقام محلك وأسماء الأصناف وأسعار بيعها تُرسل إلى Google (Gemini) مع كل سؤال — بلا بيانات عملاء، وتكاليف الشراء لا تُرسل إلا إن فعّلت إرسالها من الإعدادات. الخطة المجانية: Google قد تستخدم محتواها لتحسين منتجاتها، فلا تكتب بيانات شخصية في سؤالك.</div>
    ${alerts.length ? '<div class="card" style="margin-bottom:10px;line-height:1.8;">' + alerts.map(a => esc(a)).join('<br>') + '</div>' : ''}
    ${hasKey ? '' : '<div class="card" style="margin-bottom:10px;line-height:1.7;">' + noKeyNote + '</div>'}
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:8px;">
      ${quick.map(q => '<button class="btn btn-ghost btn-sm" type="button" data-ai-quick="' + esc(q) + '">' + esc(q) + '</button>').join('')}
    </div>
    <div class="row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px;">
      <button class="btn btn-outline btn-sm" type="button" id="aiReportWeekBtn">📊 تقرير أسبوعي Excel</button>
      <button class="btn btn-outline btn-sm" type="button" id="aiReportMonthBtn">📊 تقرير شهري Excel</button>
      <button class="btn btn-ghost btn-sm" type="button" id="aiClearChatBtn">مسح المحادثة</button>
    </div>
    <div id="aiChatBox" style="max-height:46vh;overflow:auto;display:flex;flex-direction:column;gap:8px;margin-bottom:10px;"></div>
    <div class="card" id="aiProposalBox" style="display:none;line-height:1.8;margin-bottom:10px;"></div>
    <div class="field"><label for="aiQuestionInput">رسالتك</label><textarea id="aiQuestionInput" rows="2" placeholder="اكتب رسالتك هنا..."></textarea></div>
    <button class="btn btn-primary btn-block" id="aiAskBtn" type="button">إرسال</button>
  `);
  const chatBox = document.getElementById('aiChatBox');
  const renderChat = () => {
    if(!chatBox) return;
    chatBox.innerHTML = messages.length
      ? messages.map(m => '<div class="card" style="line-height:1.8;' + (m.role === 'user' ? 'align-self:flex-start;' : 'align-self:flex-end;') + 'max-width:92%;">'
          + '<div class="muted" style="font-size:12px;">' + (m.role === 'user' ? 'أنت' : 'المساعد') + '</div>'
          + esc(m.text).replace(/\n/g, '<br>') + '</div>').join('')
      : '<div class="muted" style="line-height:1.8;">أهلًا بيك 👋 اسألني عن محلك أو شغلك، أو اطلب تقرير أسبوعي/شهري.</div>';
    chatBox.scrollTop = chatBox.scrollHeight;
  };
  renderChat();
  const pushMessage = (msgRole, text) => {
    messages.push({ role: msgRole, text, at: Date.now() });
    window.MatgarAI.saveChat(currentUser.id, messages);
    renderChat();
  };
  const downloadReport = days => {
    const report = window.MatgarAI.buildReport(state, days, role, Date.now());
    // بند 2 (إصلاح C): تقرير الكاشير أعداد فقط (total=null) —
    // أرقامه تُنسَّق 'int' لا 'money'، وإلا ظهرت الكميات بعملة.
    const cashierCounts = report.total === null;
    const sheets = report.sheets.map(sheet => ({
      name: sheet.name,
      rows: sheet.rows.map((row, i) => row.map(v => ({ v, style: i === 0 ? 'header' : (typeof v === 'number' ? (cashierCounts ? 'int' : 'money') : 'text') })))
    }));
    downloadXlsxFile(MatgarUtils.buildStyledXlsx(sheets),
      'تقرير-' + (days === 30 ? 'شهري' : 'أسبوعي') + '.xlsx');
    pushMessage('assistant', report.summary + '\nنزّلت لك ملف Excel بالتقرير 📊');
  };
  document.getElementById('aiReportWeekBtn')?.addEventListener('click', () => downloadReport(7));
  document.getElementById('aiReportMonthBtn')?.addEventListener('click', () => downloadReport(30));
  document.getElementById('aiClearChatBtn')?.addEventListener('click', () => {
    messages = [];
    window.MatgarAI.clearChat(currentUser.id);
    renderChat();
    toast('اتمسحت المحادثة');
  });
  document.querySelectorAll('[data-ai-quick]').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = document.getElementById('aiQuestionInput');
      if(input) input.value = btn.getAttribute('data-ai-quick') || '';
      document.getElementById('aiAskBtn')?.click();
    });
  });
  document.getElementById('aiAskBtn')?.addEventListener('click', async () => {
    const askBtn = document.getElementById('aiAskBtn');
    const question = document.getElementById('aiQuestionInput')?.value.trim() || '';
    if(askBtn.disabled) return;
    if(!question){ toast('اكتب رسالتك الأول'); return; }
    // طلب تقرير بالنص: توليد وتنزيل مباشرة من بيانات المنصة.
    if(/تقرير/.test(question) && /(أسبوع|اسبوع|شهري|شهر)/.test(question)){
      pushMessage('user', question);
      document.getElementById('aiQuestionInput').value = '';
      downloadReport(/شهر/.test(question) ? 30 : 7);
      return;
    }
    askBtn.disabled = true;
    const originalText = askBtn.textContent;
    askBtn.textContent = 'جاري التفكير...';
    const history = window.MatgarAI.chatHistoryText(messages);
    pushMessage('user', question);
    document.getElementById('aiQuestionInput').value = '';
    try{
      const contextText = (isAdmin
        ? window.MatgarAI.buildStoreContext(state, Date.now(), window.MatgarUtils, { pendingOffline: lastOfflinePendingCount })
        : window.MatgarAI.buildCashierContext(state, Date.now(), window.MatgarUtils)) + history;
      const result = await window.MatgarAI.askGemini({
        key: await fetchAiKeyForAssistant(), question, role, contextText,
        userId: currentUser.id
      });
      pushMessage('assistant', result.ok ? result.answer : result.message);
      const proposalBox = document.getElementById('aiProposalBox');
      if(proposalBox){
        proposalBox.style.display = 'none';
        proposalBox.innerHTML = '';
        if(result.ok && isAdmin && result.proposal){
          const proposal = result.proposal;
          const currency = (state.settings && state.settings.currency) || 'ج.م';
          proposalBox.innerHTML = '<div style="font-weight:700;margin-bottom:6px;">إجراء مقترح — لن يُنفذ إلا بتأكيدك</div>'
            + '<div style="margin-bottom:10px;">' + esc(window.MatgarAI.describeAction(proposal, currency)) + '</div>'
            + '<div class="row" style="gap:8px;">'
            + '<button class="btn btn-primary" id="aiConfirmActionBtn" type="button">تأكيد التنفيذ</button>'
            + '<button class="btn btn-ghost" id="aiCancelActionBtn" type="button" data-i18n>إلغاء</button></div>';
          proposalBox.style.display = 'block';
          document.getElementById('aiCancelActionBtn')?.addEventListener('click', () => {
            proposalBox.style.display = 'none';
            proposalBox.innerHTML = '';
            toast('تم إلغاء الاقتراح — لم يُنفذ شيء');
          });
          document.getElementById('aiConfirmActionBtn')?.addEventListener('click', async (event) => {
            const confirmBtn = event.currentTarget;
            if(confirmBtn.disabled) return;
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'جاري التنفيذ...';
            const outcome = await executeAiProposal(proposal);
            proposalBox.style.display = 'none';
            proposalBox.innerHTML = '';
            toast(outcome.message);
          });
        }
      }
    }finally{
      askBtn.disabled = false;
      askBtn.textContent = originalText;
    }
  });
}
// تنفيذ إجراء اقترحه المساعد — لا يُستدعى إلا من ضغطة تأكيد
// المدير على بطاقة الاقتراح. نفس مسارات حفظ النماذج والتراجع
// عند الفشل (ح-15 للتكلفة)، وسجل تدقيق لكل تنفيذ.
// الكاشير ممنوع هنا أيضًا لا في الواجهة فقط.
async function executeAiProposal(proposal){
  if(!currentUser || currentUser.role !== 'admin') return { ok:false, message:'تنفيذ إجراءات المساعد للمدير فقط' };
  if(!proposal || !window.MatgarAI || !window.MatgarAI.validateAction(proposal)){
    return { ok:false, message:'اقتراح غير صالح — لم يُنفذ شيء' };
  }
  if(proposal.type === 'add_product'){
    const dup = MatgarUtils.findDuplicateProduct(state.products,
      { name: proposal.name, barcode: '' }, null, state.deletedProducts);
    if(dup) return { ok:false, message:'الصنف «' + proposal.name + '» موجود بالفعل أو في سلة المحذوفات — لم يُضف' };
    let categoryAdded = false;
    if(proposal.category && !state.categories.includes(proposal.category)){
      state.categories.push(proposal.category);
      categoryAdded = true;
      if(!await save('categories')){
        state.categories = state.categories.filter(c => c !== proposal.category);
        return { ok:false, message:'تعذر حفظ الفئة الجديدة — لم يُضف الصنف' };
      }
    }
    const productId = uid();
    const data = {
      id: productId, name: proposal.name, deleted: false, barcode: '',
      category: proposal.category || '',
      sellPrice: proposal.sellPrice, minQty: proposal.minQty || 0, recipe: [],
      needsPrice: false, unit: proposal.unit || 'قطعة', supplier: '',
      expiryDate: '', type: MatgarUtils.menuTypeOf({ category: proposal.category }),
      description: '', active: true, preparationTime: 0, kitchenStation: 'main',
      sizes: [], modifiers: [],
      qty: (db && storageMode === 'firebase') ? 0 : (proposal.qty || 0)
    };
    try{
      if(db && storageMode === 'firebase'){
        await MatgarCollections.saveProductCost(productId, proposal.buyPrice || 0, 0);
      }
      const costById = new Map(state.productCosts.map(cost => [String(cost.id), cost]));
      costById.set(String(productId), { id: productId, buyPrice: proposal.buyPrice || 0, recipeCost: 0 });
      state.productCosts = [...costById.values()];
      if(!(db && storageMode === 'firebase')) await save('productCosts');
    }catch(_costErr){
      if(categoryAdded){ state.categories = state.categories.filter(c => c !== proposal.category); await save('categories'); }
      return { ok:false, message:'تعذر حفظ تكلفة الصنف في مكانها السري — لم يُضف الصنف' };
    }
    state.products.push(data);
    if(!await save('products')){
      state.products = state.products.filter(item => item.id !== productId);
      state.productCosts = state.productCosts.filter(cost => String(cost.id) !== String(productId));
      if(db && storageMode === 'firebase'){
        try{ await MatgarCollections.saveProductCost(productId, 0, 0); }catch(_e){ /* أفضل جهد */ }
      } else { await save('productCosts'); }
      if(categoryAdded){ state.categories = state.categories.filter(c => c !== proposal.category); await save('categories'); }
      return { ok:false, message:'تعذر حفظ الصنف — تحقق من الاتصال وحاول مرة أخرى' };
    }
    if(proposal.qty > 0 && db && storageMode === 'firebase'){
      try{
        const savedMove = await MatgarCollections.createStockMove({
          productId, productName: data.name, type:'in', qty: proposal.qty, reason:'رصيد افتتاحي'
        });
        data.qty = savedMove.newQty;
        state.moves.unshift(savedMove);
      }catch(_moveErr){ toast('تمت إضافة الصنف، لكن حركة الرصيد الافتتاحي لم تُحفظ'); }
    } else if(proposal.qty > 0){
      state.moves.unshift({ id: uid(), date: Date.now(), productId, productName: data.name, type:'in', qty: proposal.qty, reason:'رصيد افتتاحي' });
      await save('moves');
    }
    logAudit('إضافة منتج عبر المساعد', 'products', { name: data.name, id: data.id, sellPrice: data.sellPrice });
    renderProdMgmt(); renderPosChips(); renderPosList(); renderStockView();
    return { ok:true, message:'تمت إضافة «' + data.name + '» للمنيو' };
  }
  if(proposal.type === 'change_price'){
    const product = state.products.find(p => p && !MatgarUtils.isDeletedFlag(p.deleted)
      && String(p.name || '').trim() === proposal.productName);
    if(!product) return { ok:false, message:'الصنف «' + proposal.productName + '» غير موجود في المنيو الحالية — لم يتغير شيء' };
    const previousPrice = product.sellPrice;
    const previousNeedsPrice = product.needsPrice;
    product.sellPrice = proposal.newPrice;
    product.needsPrice = false;
    if(!await save('products')){
      product.sellPrice = previousPrice;
      product.needsPrice = previousNeedsPrice;
      return { ok:false, message:'تعذر حفظ السعر الجديد — بقي السعر كما هو' };
    }
    logAudit('تغيير سعر عبر المساعد', 'products', { name: product.name, id: product.id, from: previousPrice, to: proposal.newPrice });
    renderProdMgmt(); renderPosChips(); renderPosList();
    return { ok:true, message:'تم تغيير سعر «' + product.name + '» إلى ' + money(proposal.newPrice) };
  }
  // add_expense: نفس مسار نموذج المصروف وتراجعه.
  if(!requireCloudForSensitiveWrite()) return { ok:false, message:'الاتصال السحابي غير متاح — لم يُسجل المصروف' };
  // المساعد كان يكتب proposal.amount كما هو (نص عربي/سالب يتسرب
  // إلى السجل) والفئة بلا قصّ فراغات — تُطبَّع كما في النموذج.
  const assistantAmount = MatgarUtils.expenseAmount(proposal.amount);
  if(assistantAmount === null) return { ok:false, message:'مبلغ المصروف غير صالح (يجب أن يكون رقمًا أكبر من صفر) — لم يُسجل' };
  const exp = {
    id: uid(), date: Date.now(), amount: assistantAmount,
    category: EXPENSE_CATEGORIES.includes(MatgarUtils.expenseCategory(proposal.category)) ? MatgarUtils.expenseCategory(proposal.category) : 'أخرى',
    note: proposal.note || '', byUserName: currentUser ? currentUser.name : '',
    byUserId: currentUser ? String(currentUser.id) : '',
    shiftId: MatgarUtils.expenseShiftIdFor(state.shifts, currentUser?.id, currentUser?.role), deleted: false
  };
  state.expenses = [exp, ...(state.expenses || [])];
  if(!await save('expenses')){
    state.expenses = state.expenses.filter(e => e.id !== exp.id);
    return { ok:false, message:'تعذر حفظ المصروف — لم يُسجل' };
  }
  logAudit('إضافة مصروف عبر المساعد', 'expenses', { category: exp.category, amount: exp.amount });
  renderReports(); renderExpensesList();
  return { ok:true, message:'تم تسجيل مصروف ' + money(exp.amount) + ' (' + exp.category + ')' };
}
// صف منطقة توصيل في الإعدادات (2026-12-23): اسم + رسوم + حذف.
// الحذف بلا id (زر تفويض بـ data-zone-remove)؛ القراءة من الصفوف
// الحالية لا من نسخة محفوظة — فما يحفظه المدير هو ما على الشاشة.
function deliveryZoneRowHtml(zone){
  const z = zone || {};
  return `<div class="row delivery-zone-row" style="gap:8px;margin-bottom:6px;align-items:end;">
    <div class="field" style="flex:1;margin:0;"><input class="delivery-zone-name" value="${esc(String(z.name || ''))}" placeholder="اسم المنطقة" maxlength="60"></div>
    <div class="field" style="flex:0 0 110px;margin:0;"><input class="delivery-zone-fee" type="number" inputmode="decimal" min="0" value="${esc(z.fee ?? '')}" placeholder="الرسوم"></div>
    <button class="btn btn-ghost btn-sm" type="button" data-zone-remove aria-label="حذف المنطقة">✕</button>
  </div>`;
}
function readDeliveryZoneRows(){
  // الرسوم نص خام هنا؛ التحقق (validateSettingsForm) يقرأ النص
  // الأصلي فيرفض «فاسد» بدل أن يصفّره التحليل، وdeliverySettings
  // يحوّل الأرقام العربية عند الدمج.
  return [...document.querySelectorAll('#deliveryZonesList .delivery-zone-row')].map(row => ({
    name: row.querySelector('.delivery-zone-name')?.value || '',
    fee: row.querySelector('.delivery-zone-fee')?.value ?? ''
  }));
}
/* ================= SETTINGS ================= */
function openSettings(){
  const isAdmin = currentUser && currentUser.role === 'admin';
  const initial = esc((currentUser.name||'?').trim().charAt(0));
  openModal(`
    <div class="modal-title">الإعدادات</div>
    <div class="field" style="margin-bottom:10px;"><input id="settingsSearch" type="search" placeholder="ابحث في الإعدادات... (مثال: ضريبة، طابعة، توصيل)" autocomplete="off"></div>
    <div class="card" style="margin-bottom:10px;">
      <div class="row between">
        <div class="row" style="gap:10px;">
          <div style="width:40px; height:40px; border-radius:50%; background:var(--primary-soft); color:var(--primary-dark); display:flex; align-items:center; justify-content:center; font-weight:900; font-size:16px; flex:0 0 auto;">${initial}</div>
          <div>
            <div style="font-weight:700;">${esc(currentUser.name)}</div>
            <div class="muted">${isAdmin?'مدير':'كاشير'} · ${esc(currentUser.username)}</div>
          </div>
        </div>
        <button class="btn btn-ghost btn-sm" id="logoutBtn">تسجيل الخروج</button>
      </div>
    </div>
    <div class="pill ${storageModeLabel().cls}" style="margin-bottom:14px;">${storageModeLabel().text}</div>
    <div class="card" style="margin-bottom:14px;">
      <div class="row between" style="margin-bottom:6px;"><b>المزامنة المحلية</b><span id="offlineSettingsCount" class="pill pill-warn">جارٍ الفحص...</span></div>
      <div class="muted" style="margin-bottom:8px;">راجع المبيعات التي أُدخلت أثناء انقطاع الإنترنت وتابع حالتها بعد عودة الاتصال.</div>
      <button class="btn btn-primary btn-block" id="syncOfflineDirectBtn" style="margin-bottom:8px;" data-i18n>مزامنة الآن</button>
      <button class="btn btn-outline btn-block" id="offlineSalesBtn" data-i18n>فتح مركز المزامنة</button>
    </div>
    <div class="card" style="margin-bottom:14px;">
      <div class="row between" style="margin-bottom:6px;"><b>بيانات هذا الجهاز</b></div>
      <div class="muted" style="margin-bottom:8px;">كاش بيانات المحل والعملاء يبقى على الجهاز ليعمل دون إنترنت، ومحادثة المساعد ونيات الطباعة تُمسح تلقائيًا عند تسجيل الخروج. عند تسليم جهاز مشترك لشخص آخر، امسح بيانات الجهاز كلها من هنا — سيُطلب تأكيد، وإن وُجدت عمليات غير مزامنة سيظهر عددها قبل أي مسح.</div>
      <button class="btn btn-danger btn-block" id="wipeDeviceDataBtn" type="button">مسح بيانات الجهاز</button>
    </div>
    ${installCardHtml()}
    <button class="btn btn-ghost btn-block" id="systemHealthBtn" style="margin-bottom:14px;">لوحة صحة النظام <span class="health-entry-badge" id="systemHealthBadge" hidden></span></button>
    <div class="card" style="margin-bottom:14px;">
      <div class="row between"><b data-i18n>مظهر المنصة</b><span class="muted">يُحفظ تلقائيًا</span></div>
      <div class="theme-choice" role="group" aria-label="اختيار مظهر المنصة">
        ${[['light-mint','أخضر فاتح'],['light-sky','سماوي فاتح'],['light-lavender','بنفسجي فاتح'],['emerald','زمردي'],['navy','كحلي'],['graphite','جرافيت وذهبي']].map(([value,label]) => `<button type="button" class="btn btn-ghost ${getThemeMode()===value?'is-selected':''}" data-theme-choice="${esc(value)}"><span class="theme-dot" data-dot="${esc(value)}"></span>${label}</button>`).join('')}
      </div>
    </div>
    <div style="clear:both;"></div>
    ${isAdmin ? `
    <div class="field"><label for="s_name">اسم المتجر</label><input id="s_name" value="${esc(state.settings.storeName)}"></div>
    <div class="field-row">
      <div class="field"><label for="s_phone">هاتف التواصل</label><input id="s_phone" type="tel" inputmode="tel" value="${esc(state.settings.contactPhone||'')}" placeholder="مثال: 01000000000"></div>
      <div class="field"><label for="s_whatsapp">واتساب (اختياري)</label><input id="s_whatsapp" type="tel" inputmode="tel" value="${esc(state.settings.contactWhatsapp||'')}" placeholder="مثال: 201000000000"></div>
    </div>
    <div class="field"><label for="s_address">العنوان (يظهر للزائر)</label><input id="s_address" value="${esc(state.settings.contactAddress||'')}" placeholder="اكتب عنوان المطعم أو الفرع"></div>
    <div class="muted" style="font-size:12px;margin:-3px 0 10px;line-height:1.6;">تظهر هذه البيانات في شاشة الترحيب فقط. التعديل محفوظ للمدير ولا يمكن تغييره قبل تسجيل الدخول.</div>
    <div class="field"><label for="s_ownerWhatsapp">واتساب صاحب المحل (لملخص اليوم)</label><input id="s_ownerWhatsapp" type="tel" inputmode="tel" value="${esc(state.settings.ownerWhatsapp||'')}" placeholder="مثال: 201000000000 أو 01000000000">
      <div class="muted" style="font-size:12px;margin-top:4px;line-height:1.6;">رقم خاص بالمدير لا يظهر للزائر. زر «ملخص اليوم واتساب» في متابعة المحل والتقارير يفتح واتساب برسالة جاهزة على هذا الرقم، وأنت تضغط إرسال بنفسك — لا إرسال تلقائيًا صامتًا وبلا أي خدمة مدفوعة. تنبيه: نص الملخص (أرقام مجمعة فقط، بلا بيانات عملاء) يسافر في رابط واتساب نفسه فيبقى في سجل متصفح الجهاز الذي فتحه.</div>
    </div>
    <div class="field-row">
      <div class="field"><label for="s_tax">نسبة الضريبة %</label><input id="s_tax" type="number" inputmode="decimal" min="0" max="100" value="${esc(state.settings.taxRate||0)}"></div>
      <div class="field"><label for="s_currency">رمز العملة</label><input id="s_currency" value="${esc(state.settings.currency||'ج.م')}"></div>
    </div>
    <details class="card fold-card" open><summary>التوصيل</summary>
    <div class="muted" style="font-size:12px;margin-bottom:10px;line-height:1.7;">رسوم التوصيل تُضاف بعد الضريبة ولا تخضع لها ولا للخصم.</div>
    <div class="field"><label for="s_deliveryFee">رسوم التوصيل الافتراضية</label><input id="s_deliveryFee" type="number" inputmode="decimal" min="0" value="${esc(MatgarUtils.deliverySettings(state.settings).deliveryFee)}"></div>
    <div class="field"><label>مناطق التوصيل ورسوم كل منطقة</label><div class="muted" style="font-size:12px;margin-bottom:8px;line-height:1.6;">الكاشير يختار المنطقة عند التوصيل فتُضاف رسومها تلقائيًا للإجمالي. بلا منطقة يُستخدم الرسم الافتراضي أعلاه.</div><div id="deliveryZonesList">${MatgarUtils.deliverySettings(state.settings).deliveryZones.map(zone => deliveryZoneRowHtml(zone)).join('')}</div><button class="btn btn-outline btn-block" id="addDeliveryZoneBtn" type="button" style="margin-bottom:8px;">+ إضافة منطقة</button></div>
    </details>
    <details class="card fold-card" open><summary>المطبخ</summary>
    <div class="field"><label for="s_kitchenLateMinutes">حد التأخير في المطبخ (دقائق)</label><input id="s_kitchenLateMinutes" type="number" inputmode="numeric" min="1" max="1440" value="${esc(MatgarUtils.kitchenLateSettings(state.settings).kitchenLateMinutes)}"><div class="muted" style="font-size:12px;margin-top:4px;line-height:1.6;">الطلب اللي يفضل في مرحلة أكتر من المدة دي يظهر أحمر في أول شاشة المطبخ مع شارة «متأخر». الافتراضي 15 دقيقة.</div></div>
    <div class="field"><label for="s_kitchenSimpleMode">وضع المطبخ المبسط</label><select id="s_kitchenSimpleMode"><option value="0" ${MatgarUtils.kitchenSimpleModeSettings(state.settings).kitchenSimpleMode ? '' : 'selected'}>إيقاف (الافتراضي — خطوات: بدء التحضير ثم جاهز ثم تسليم)</option><option value="1" ${MatgarUtils.kitchenSimpleModeSettings(state.settings).kitchenSimpleMode ? 'selected' : ''}>تشغيل — زر «تم» واحد يجهّز الطلب ويسلّمه</option></select><div class="muted" style="font-size:12px;margin-top:4px;line-height:1.6;">التشغيل يختصر الضغطات بس: ضغطة «تم» واحدة في شاشة المطبخ تُنهي الطلب، والحالات تتكتب بنفس ترتيبها المهني. تغييره للمدير فقط، والكاشير والمطبخ يستخدمونه كما ضبطته.</div></div>
    <div class="field"><label for="s_defaultMinQty">حد التنبيه الافتراضي للأصناف الجديدة</label><input id="s_defaultMinQty" type="number" inputmode="numeric" min="0" max="1000" value="${esc(MatgarUtils.defaultMinQtySettings(state.settings).defaultMinQty)}"><div class="muted" style="font-size:12px;margin-top:4px;line-height:1.6;">الحد اللي يبدأ به أي صنف جديد عند إنشائه؛ تقدر تغيّره لكل صنف من شاشة المنيو. الافتراضي 5.</div></div>
    </details>
    <button class="btn btn-outline btn-block" id="openCustomersSettingsBtn" type="button" style="margin-bottom:12px;">👥 فتح شاشة العملاء</button>
    <details class="card fold-card"><summary>الطابعة الحرارية</summary>
    <div class="muted" style="font-size:12px;margin-bottom:10px;line-height:1.7;">إيصال العميل وتذكرة المطبخ بعرض ورق الطابعة الحرارية (58 أو 80مم) عبر طباعة المتصفح. بصراحة: سيظهر حوار طباعة المتصفح وتختار منه الطابعة بنفسك — لا توجد طباعة صامتة مضمونة من صفحة ويب، ولا QR على الإيصال حاليًا حتى لا نضيف مكتبة ثقيلة. الطباعة التلقائية تفتح نافذة الطباعة بعد البيع/عند إرسال الطلب للمطبخ، وقد يحجبها المتصفح إن لم تسمح بالنوافذ المنبثقة لهذا الموقع — وإن حُجبت تُحفظ في «طباعة معلّقة» أسفل شاشة الكاشير فتطبعها بضغطة. وإن فعّلت الإيصال والتذكرة معًا قد يحجب الثانية، فاطبعها من زرها.</div>
    <div class="field-row">
      <div class="field"><label for="s_printPaperWidth">عرض الورق</label><select id="s_printPaperWidth"><option value="80" ${normalizePrintSettings(state.settings).printPaperWidth === 80 ? 'selected' : ''}>80مم (الأشهر)</option><option value="58" ${normalizePrintSettings(state.settings).printPaperWidth === 58 ? 'selected' : ''}>58مم (صغيرة)</option></select></div>
      <div class="field"><label for="s_printAutoReceipt">طباعة الإيصال تلقائيًا بعد البيع</label><select id="s_printAutoReceipt"><option value="0" ${normalizePrintSettings(state.settings).printAutoReceipt ? '' : 'selected'}>إيقاف</option><option value="1" ${normalizePrintSettings(state.settings).printAutoReceipt ? 'selected' : ''}>تشغيل</option></select></div>
    </div>
    <div class="field"><label for="s_printAutoKitchen">طباعة تذكرة المطبخ تلقائيًا عند إرسال الطلب</label><select id="s_printAutoKitchen"><option value="0" ${normalizePrintSettings(state.settings).printAutoKitchen ? '' : 'selected'}>إيقاف</option><option value="1" ${normalizePrintSettings(state.settings).printAutoKitchen ? 'selected' : ''}>تشغيل</option></select></div>
    </details>
    <div class="field"><label for="s_startupNotice">إشعار يظهر عند فتح المنصة</label><textarea id="s_startupNotice" rows="3" maxlength="500" placeholder="اكتب الإعلان أو التنبيه الذي تريد ظهوره بعد تسجيل الدخول...">${esc(state.settings.startupNotice || state.settings.announcement || state.settings.notification || '')}</textarea><div class="muted" style="font-size:12px;margin-top:4px;">يظهر لكل المستخدمين بعد الدخول في كل مرة تُفتح فيها المنصة. اتركه فارغًا لإخفائه.</div></div>
    <div class="field">
      <label>شعار المنصة</label>
      <div class="muted" style="margin-bottom:8px;">يظهر في الترويسة وشاشة تسجيل الدخول وخلفية المنصة والفاتورة. تغييره ينعكس فورًا في المنصة كلها.</div>
      <div style="margin-bottom:8px;"><img src="${esc(safeLogoSrc() || 'icon-192.png')}" alt="الشعار الحالي" style="max-height:64px;max-width:180px;object-fit:contain;border:1px solid var(--line);border-radius:12px;padding:6px;background:var(--surface);"></div>
      <div id="logoPreviewBox" hidden>
        <div class="muted" style="margin-bottom:6px;">معاينة الشعار الجديد — لن يُحفظ إلا عند الضغط على «حفظ الشعار»:</div>
        <div style="margin-bottom:8px;"><img id="logoPreviewImg" alt="معاينة الشعار الجديد" style="max-height:64px;max-width:180px;object-fit:contain;border:1px dashed var(--accent);border-radius:12px;padding:6px;background:var(--surface);"></div>
        <div class="row" style="gap:8px;margin-bottom:8px;">
          <button class="btn btn-primary" id="saveLogoBtn" type="button" style="flex:1;">حفظ الشعار</button>
          <button class="btn btn-ghost" id="cancelLogoBtn" type="button" data-i18n>إلغاء</button>
        </div>
      </div>
      <div class="row" style="gap:8px;">
        <label class="btn btn-ghost" style="flex:1; text-align:center;">
          ${safeLogoSrc() ? 'تغيير الشعار' : 'رفع شعار'}
          <input type="file" id="logoUpload" accept="image/png,image/jpeg,image/webp,image/gif" style="display:none;">
        </label>
        ${safeLogoSrc() ? '<button class="btn btn-danger" id="removeLogoBtn" type="button">إزالة واستعادة الافتراضي</button>' : ''}
      </div>
      <div class="muted" style="font-size:12px;margin-top:6px;">صورة PNG أو JPG أو WebP حتى 8 ميجا — تُصغَّر تلقائيًا قبل الحفظ.</div>
    </div>
    <div class="card" style="margin-bottom:14px;" id="settingsProofCard">
      <div class="row between" style="margin-bottom:6px;"><b>نسخة المنصة وآخر حفظ</b><span class="pill" id="settingsVersionPill">جارٍ الفحص...</span></div>
      <div class="muted" id="settingsLastSaveText" style="font-size:13px;line-height:1.7;">لم يُسجَّل حفظ للإعدادات بعد على هذا الجهاز.</div>
      <button class="btn btn-outline btn-block" id="refreshAppVersionBtn" type="button" style="margin-top:8px;">🔄 تحديث نسخة المنصة الآن</button>
      <div class="muted" style="font-size:12px;margin-top:6px;line-height:1.6;">إن ظهر أن نسختك قديمة، حدّثها من هنا ثم أعد حفظ الإعدادات — تبويب مفتوح من جلسة قديمة على كود مخزّن هو السبب المرجح لعدم ظهور حفظ سابق.</div>
    </div>
    <button class="btn btn-primary btn-block" id="saveSettingsBtn" style="margin-bottom:16px;" data-i18n>حفظ</button>
    <hr class="line">
    <div class="row between" style="margin:12px 0 8px;">
      <div class="h2" style="margin:0;">المستخدمون</div>
      <button class="btn btn-outline btn-sm" id="addUserBtn">+ إضافة</button>
    </div>
    <div id="usersList"></div>
    <hr class="line">
    <div class="h2" style="margin:12px 0 8px;">النسخ الاحتياطي</div>
    <div class="muted" style="margin-bottom:8px;">ثلاثة أزرار مختلفة — اختر حسب حاجتك: <b>ملف Excel</b> للقراءة والمراجعة فقط (يفتح مباشرة على ويندوز ولا يصلح للاستعادة)، و<b>ملف JSON</b> للاستعادة فقط (الاستيراد لا يقبل ملف Excel)، و<b>النسخة الأسبوعية</b> هي نفس ملف Excel تُنزَّل يدويًا متى احتجتها — لا تنزيل تلقائي أبدًا. النسخة كاملة فقط إن اكتمل تحميل التاريخ كله؛ إن ظهر وسم «جزئية» فالنسخة آخر 90 يومًا فقط وليست كاملة. <b>تنبيه:</b> ملفات النسخ غير مشفّرة وتحتوي بيانات العملاء وهواتفهم وتكاليف الأصناف — احفظها في مكان آمن ولا ترسلها لأي حد.</div>
    <button class="btn btn-outline btn-block" id="exportBtn" style="margin-bottom:4px;">تنزيل نسخة احتياطية (Excel)</button>
    <div class="muted" style="font-size:12px;margin-bottom:8px;">للقراءة والمراجعة فقط — لا تُستعاد.</div>
    <button class="btn btn-ghost btn-block" id="exportBackupJsonBtn" style="margin-bottom:4px;">📥 تنزيل نسخة الاستعادة (JSON)</button>
    <div class="muted" style="font-size:12px;margin-bottom:8px;">للاستعادة فقط — لا تفتحها للقراءة؛ ملف Excel هو المقروء.</div>
    <div class="card" style="margin-bottom:14px;">
      <div class="h2" style="margin:0 0 6px;">تنظيف وتطبيع السجلات</div>
      <div class="muted" style="margin-bottom:8px;line-height:1.7;">سجل بيانات واحد محترف يقود المنصة: يكمل الحقول الناقصة ويظبط الأنواع في كل السجلات (منتجات، عملاء، ورديات، فواتير، مصروفات، موردون، شراء، جرد، مستخدمون، عدّادات) — بلا حذف أي سجل وبلا تغيير مبلغ أو كمية حقيقية. تُنزَّل نسخة استعادة JSON أولًا، ثم يظهر تقرير بعدد السجلات المصلحة في كل مجموعة. آمن لإعادة التشغيل.</div>
      <button class="btn btn-outline btn-block" id="normalizeRecordsBtn" type="button">🧹 تنظيف وتطبيع السجلات الآن</button>
      <div class="muted" id="normalizeRecordsStatus" style="margin-top:8px;font-size:13px;line-height:1.7;"></div>
    </div>
    <div class="muted" style="margin-bottom:8px;" id="weeklyBackupStatus"></div>
    <button class="btn btn-outline btn-block" id="weeklyBackupNowBtn" style="margin-bottom:4px;">💾 تنزيل نسخة أسبوعية الآن</button>
    <div class="muted" style="font-size:12px;margin-bottom:8px;">نفس ملف Excel للقراءة — تُنزَّل يدويًا متى احتجتها.</div>
    <label class="btn btn-ghost btn-block" style="text-align:center; margin-bottom:8px;">
      استيراد نسخة احتياطية
      <input type="file" id="importFile" accept="application/json" style="display:none;">
    </label>
    ${db ? '<button class="btn btn-outline btn-block" id="createCloudBackupBtn" style="margin-bottom:8px;">☁️ إنشاء نسخة سحابية الآن</button>' : ''}
    ${db ? '<button class="btn btn-ghost btn-block" id="viewBackupsBtn" style="margin-bottom:16px;">📦 نسخ سحابية سابقة</button>' : ''}
    ${db ? `
    <hr class="line">
    <div class="h2" style="margin:12px 0 8px;">سجل المراجعة</div>
    <div class="muted" style="margin-bottom:8px;">مين عمل إيه وإمتى — إضافة/تعديل/حذف منتجات، تعديل إعدادات أو مستخدمين.</div>
    <button class="btn btn-outline btn-block" id="auditLogBtn" style="margin-bottom:16px;">📋 عرض سجل المراجعة</button>
    ` : ''}
    <hr class="line">
    <div class="h2" style="margin:12px 0 8px;">المساعد الذكاء الاصطناعي</div>
    <div class="muted" style="margin-bottom:8px;line-height:1.7;">اسأله عن المبيعات والمخزون ويرد من بيانات محلك نفسها. بيشتغل بمفتاح Gemini المجاني: اعمله بنفسك من aistudio.google.com والصقه هنا — محفوظ في المنصة ويشتغل للمدير والكاشير على كل الأجهزة، عمره ما يتحط في الكود ولا يطلع لحد غير Google. الخطة المجانية محدودة الطلبات يوميًا (20 سؤالًا لكل مستخدم)، وGoogle قد تستخدم محتواها لتحسين منتجاتها، فاللي بيتبعت ملخص أرقام وأسماء أصناف وأسعار بيعها في سياق المدير، بلا بيانات عملاء؛ وسياق الكاشير بلا تكاليف ولا إجماليات مالية. تكاليف الشراء لا تُرسل إلى Google افتراضيًا أبدًا — فعّل الخيار أدناه فقط إن أردت أن يقترح المساعد أسعارًا على أساس التكلفة الحقيقية.</div>
    <div class="field"><label for="aiKeyInput">مفتاح Gemini (يُدخل مرة واحدة ويشتغل للمدير والكاشير)</label><input id="aiKeyInput" type="password" autocomplete="off" placeholder="${esc(window.MatgarAI && window.MatgarAI.getKey() ? 'محفوظ في المنصة — الصق مفتاحًا جديدًا للتغيير' : 'الصق المفتاح هنا')}"></div>
    <div class="field"><label for="s_assistantIncludeCosts">إرسال تكاليف الشراء للمساعد (Google)</label><select id="s_assistantIncludeCosts"><option value="0" ${state.settings.assistantIncludeCosts === true ? '' : 'selected'}>إيقاف (الافتراضي — لا تُرسل تكاليف)</option><option value="1" ${state.settings.assistantIncludeCosts === true ? 'selected' : ''}>تشغيل — أرسل التكاليف ليقترح أسعارًا أدق</option></select><div class="muted" style="font-size:12px;margin-top:4px;">التشغيل يرسل تكاليف أصنافك إلى Google مع كل سؤال للمساعد؛ الإيقاف يخفيها تمامًا من سياقه.</div></div>
    <div class="row" style="gap:8px;margin-bottom:8px;">
      <button class="btn btn-outline" id="aiSaveKeyBtn" type="button" style="flex:1;">حفظ المفتاح</button>
      <button class="btn btn-ghost" id="aiClearKeyBtn" type="button" style="flex:0 0 auto;">مسح المفتاح</button>
    </div>
    ` : ''}
    <button class="btn btn-primary btn-block" id="aiOpenAssistantBtn" type="button" style="margin-bottom:16px;">🤖 افتح المساعد واسأله</button>
    <hr class="line">
    ${isAdmin ? `
    ${COLLECTIONS_BACKEND_ENABLED
      ? '<div class="muted" style="margin:12px 0 8px;">مسح كل البيانات دفعة واحدة غير متاح في النموذج الحالي حمايةً للفواتير والمخزون عند الخادم — احذف الأصناف من شاشة المنيو، والفواتير تبقى محفوظة في السجل.</div>'
      : `<div class="muted" style="margin:12px 0 8px;">حذف كل البيانات (المنيو، المبيعات، الحركات) نهائيًا:</div>
    <button class="btn btn-danger btn-block" id="resetAllBtn">مسح كل البيانات</button>`}
    ` : ''}
  `);
  document.getElementById('logoutBtn').addEventListener('click', () => { closeModal(); logout(); });
  // د-تحسين: بحث الإعدادات — ربط مباشر في openSettings (النافذة
  // تُعاد عند كل فتح) يصفّي الحقول ويفتح الأقسام المطوية.
  document.getElementById('settingsSearch')?.addEventListener('input', e => {
    const q = e.target.value.trim().toLowerCase();
    const body = document.getElementById('modalBody');
    if(!body) return;
    if(q) body.querySelectorAll('details').forEach(d => { d.open = true; });
    body.querySelectorAll('.field, .field-row').forEach(el => {
      el.style.display = !q || el.textContent.toLowerCase().includes(q) ? '' : 'none';
    });
  });
  document.getElementById('syncOfflineDirectBtn')?.addEventListener('click', retryOfflineQueue);
  document.getElementById('offlineSalesBtn')?.addEventListener('click', openOfflineSalesViewer);
  document.getElementById('wipeDeviceDataBtn')?.addEventListener('click', wipeDeviceData);
  document.getElementById('systemHealthBtn')?.addEventListener('click', openSystemHealth);
  document.getElementById('installAppBtn')?.addEventListener('click', async () => {
    if(!deferredInstallPrompt) return;
    const promptEvent = deferredInstallPrompt;
    deferredInstallPrompt = null;
    try{
      await promptEvent.prompt();
      const choice = await promptEvent.userChoice;
      toast(choice && choice.outcome === 'accepted'
        ? 'تم تثبيت المنصة — ستجد أيقونتها على الشاشة الرئيسية'
        : 'أُلغي التثبيت — يمكنك المحاولة لاحقًا من قائمة المتصفح');
    }catch(_e){ toast('تعذر فتح نافذة التثبيت — جرّب من قائمة المتصفح'); }
    openSettings();
  });
  updateHealthBadge(true);
  if(window.MatgarOfflineQueue){
    window.MatgarOfflineQueue.count().then(count => {
      // يُحفظ العدد هنا ليستخدمه سياق المساعد بلا قراءة إضافية.
      lastOfflinePendingCount = count;
      const label = document.getElementById('offlineSettingsCount');
      if(label) label.textContent = count ? `${count} معلقة` : 'لا توجد عمليات';
    }).catch(() => {});
  }
  if(isAdmin){
    renderUsersList();
    // بطاقة إثبات الحفظ: إصدار الكاش من serviceWorkerHealth، وآخر حفظ
    // مثبَت من localStorage — تُعرض عند كل فتح للإعدادات.
    const versionPill = document.getElementById('settingsVersionPill');
    const lastSaveEl = document.getElementById('settingsLastSaveText');
    if(lastSaveEl) lastSaveEl.textContent = lastSettingsSaveText();
    serviceWorkerHealth().then(sw => {
      if(!versionPill) return;
      versionPill.textContent = !sw.supported ? 'Service Worker غير مدعوم'
        : sw.cacheVersion ? `نسخة الكاش ${sw.cacheVersion}` : 'بلا كاش معروف';
    }).catch(() => {});
    document.getElementById('refreshAppVersionBtn')?.addEventListener('click', refreshAppVersion);
    // م-27: جمع نموذج الإعدادات كاملًا من مصدر واحد — حفظ
    // الشعار/إزالته وحفظ الإعدادات كلها تمر هنا، فلا تضيع
    // تعديلات غير محفوظة عند إعادة فتح النموذج بعد الشعار.
    function collectSettingsForm(extra){
      // تحقق الشكل قبل الدمج: ضريبة/رسوم توصيل خارج النطاق أو
      // غير رقمية تُرفض بخطأ واضح بدل قصّها بصمت في الدمج.
      const zoneRows = readDeliveryZoneRows();
      const settingsError = MatgarUtils.validateSettingsForm({
        taxRate: document.getElementById('s_tax')?.value,
        deliveryFee: document.getElementById('s_deliveryFee')?.value,
        kitchenLateMinutes: document.getElementById('s_kitchenLateMinutes')?.value,
        defaultMinQty: document.getElementById('s_defaultMinQty')?.value,
        deliveryZones: zoneRows
      });
      if(settingsError) return { error: settingsError, settings: null };
      const merged = MatgarUtils.mergeSettingsForm(state.settings, {
        storeName: document.getElementById('s_name')?.value,
        contactPhone: document.getElementById('s_phone')?.value,
        contactWhatsapp: document.getElementById('s_whatsapp')?.value,
        ownerWhatsapp: document.getElementById('s_ownerWhatsapp')?.value,
        contactAddress: document.getElementById('s_address')?.value,
        taxRate: document.getElementById('s_tax')?.value,
        currency: document.getElementById('s_currency')?.value,
        startupNotice: document.getElementById('s_startupNotice')?.value
      }, extra);
      if(merged.error) return merged;
      let settings = merged.settings;
      Object.assign(settings, MatgarUtils.deliverySettings({
        deliveryFee: MatgarUtils.parseArabicNumber(document.getElementById('s_deliveryFee')?.value),
        deliveryZones: zoneRows
      }));
      Object.assign(settings, MatgarUtils.kitchenLateSettings({
        kitchenLateMinutes: parseInt(document.getElementById('s_kitchenLateMinutes')?.value, 10)
      }));
      const kitchenModeApplied = MatgarUtils.applyKitchenSimpleModeSetting(
        settings,
        document.getElementById('s_kitchenSimpleMode')?.value === '1',
        currentUser);
      if(!kitchenModeApplied) return { error: 'تعديل الإعدادات للمدير فقط', settings: null };
      settings = kitchenModeApplied;
      Object.assign(settings, MatgarUtils.defaultMinQtySettings({
        defaultMinQty: parseInt(document.getElementById('s_defaultMinQty')?.value, 10)
      }));
      settings = stripLoyaltySettings(settings);
      Object.assign(settings, normalizePrintSettings({
        printPaperWidth: parseInt(document.getElementById('s_printPaperWidth')?.value, 10),
        printAutoReceipt: document.getElementById('s_printAutoReceipt')?.value === '1',
        printAutoKitchen: document.getElementById('s_printAutoKitchen')?.value === '1'
      }));
      // بند 3 (إصلاح C): إرسال التكاليف للمساعد خيار مدير صريح،
      // افتراضيًا مستبعَد. الحقل غير معروض في عرض بلا قسم
      // المساعد فلا يُمس الإعداد المحفوظ.
      const assistantCostsEl = document.getElementById('s_assistantIncludeCosts');
      if (assistantCostsEl) settings.assistantIncludeCosts = assistantCostsEl.value === '1';
      return { error: '', settings };
    }
    const logoInput = document.getElementById('logoUpload');
    let pendingLogoDataUrl = '';
    if(logoInput) logoInput.addEventListener('change', e => {
      const file = e.target.files[0];
      if(!file) return;
      if(!/^image\/(png|jpeg|webp|gif)$/.test(file.type)){
        toast('نوع الملف غير مدعوم: اختر صورة PNG أو JPG أو WebP');
        e.target.value = ''; return;
      }
      if(file.size > 8 * 1024 * 1024){ toast('حجم الصورة كبير جدًا، اختر صورة أصغر من 8 ميجا'); e.target.value = ''; return; }
      toast('جاري معالجة الشعار...');
      const img = new Image();
      const reader = new FileReader();
      reader.onerror = () => { toast('تعذرت قراءة الملف، جرب صورة تانية'); e.target.value = ''; };
      reader.onload = () => { img.src = reader.result; };
      img.onerror = () => {
        toast('صيغة الصورة دي مش مدعومة (لو الصورة HEIC من كاميرا الآيفون، حوّلها لـ JPG أو PNG وجرب تاني)');
        e.target.value = '';
      };
      img.onload = () => {
        try{
          if(img.width < 40 || img.height < 40){
            toast('الصورة صغيرة جدًا، اختر صورة أوضح (40×40 على الأقل)');
            e.target.value = ''; return;
          }
          // تصغير الصورة وضغطها قبل التخزين، عشان مستند الإعدادات في Firestore يفضل صغير وسريع.
          // PNG يحافظ على الشفافية للعلامة المائية؛ غيره JPEG بخلفية بيضاء.
          const maxW = 320, maxH = 160;
          let w = img.width, h = img.height;
          const ratio = Math.min(maxW/w, maxH/h, 1);
          w = Math.max(1, Math.round(w*ratio)); h = Math.max(1, Math.round(h*ratio));
          const canvas = document.createElement('canvas');
          canvas.width = w; canvas.height = h;
          const ctx = canvas.getContext('2d');
          if(file.type !== 'image/png'){ ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, w, h); }
          ctx.drawImage(img, 0, 0, w, h);
          pendingLogoDataUrl = file.type === 'image/png'
            ? canvas.toDataURL('image/png')
            : canvas.toDataURL('image/jpeg', 0.85);
          if(pendingLogoDataUrl.length > 700 * 1024){
            pendingLogoDataUrl = canvas.toDataURL('image/jpeg', 0.8);
          }
          const box = document.getElementById('logoPreviewBox');
          const preview = document.getElementById('logoPreviewImg');
          if(box && preview){ preview.src = pendingLogoDataUrl; box.hidden = false; }
          toast('راجع المعاينة ثم اضغط «حفظ الشعار»');
        }catch(err){
          console.error('logo preview failed', err);
          toast('تعذرت معالجة الصورة، جرب صورة تانية');
        } finally { e.target.value = ''; }
      };
      reader.readAsDataURL(file);
    });
    document.getElementById('cancelLogoBtn')?.addEventListener('click', () => {
      pendingLogoDataUrl = '';
      const box = document.getElementById('logoPreviewBox');
      if(box) box.hidden = true;
    });
    document.getElementById('saveLogoBtn')?.addEventListener('click', async (event) => {
      if(!pendingLogoDataUrl || event.currentTarget.disabled) return;
      event.currentTarget.disabled = true;
      // م-27: تعديلات النموذج غير المحفوظة تُجمع وتُحفظ مع
      // الشعار في كتابة واحدة بدل ضياعها عند إعادة الفتح.
      const collected = collectSettingsForm({ logoDataUrl: pendingLogoDataUrl });
      if(collected.error){ event.currentTarget.disabled = false; toast(collected.error); return; }
      const before = state.settings;
      state.settings = collected.settings;
      const saved = await save('settings');
      if(!saved){
        state.settings = before;
        event.currentTarget.disabled = false;
        toast(storageMode === 'firebase-fallback'
          ? 'Firebase رفض حفظ الشعار: تأكد أن حساب المدير مطابق لقواعد Rules ثم أعد المحاولة'
          : 'تعذر حفظ الشعار، تأكد من الاتصال بالإنترنت وحاول تاني');
        return;
      }
      pendingLogoDataUrl = '';
      logAudit('تحديث شعار المتجر', 'settings', {});
      recordLastSettingsSave();
      updateBranding();
      openSettings();
      renderAll();
      toast('تم حفظ الشعار وتطبيقه على المنصة كلها ✅');
    });
    const removeLogoBtn = document.getElementById('removeLogoBtn');
    if(removeLogoBtn) removeLogoBtn.addEventListener('click', async () => {
      if(removeLogoBtn.disabled) return;
      if(!await confirmInApp('إزالة الشعار', 'إزالة الشعار المرفوع واستعادة شعار المنصة الافتراضي؟', 'إزالة الشعار')) return;
      removeLogoBtn.disabled = true;
      const collected = collectSettingsForm({ logoDataUrl: null });
      if(collected.error){ removeLogoBtn.disabled = false; toast(collected.error); return; }
      const before = state.settings;
      state.settings = collected.settings;
      const saved = await save('settings');
      if(!saved){
        state.settings = before;
        removeLogoBtn.disabled = false;
        toast('تعذر حذف الشعار، تأكد من الاتصال وحاول تاني');
        return;
      }
      logAudit('حذف شعار المتجر', 'settings', {});
      recordLastSettingsSave();
      updateBranding();
      openSettings();
      renderAll();
      toast('تمت إزالة الشعار واستعادة الافتراضي ✅');
    });
    document.getElementById('saveSettingsBtn').addEventListener('click', async (event) => {
      // م-27: قفل ضغط مزدوج — ضغطتان لا تكتبان الإعدادات مرتين.
      const saveSettingsBtn = event.currentTarget;
      if(saveSettingsBtn.disabled) return;
      // حارس دور في الكود لا إخفاء واجهة فقط: حفظ الإعدادات — ومنه
      // وضع المطبخ المبسط — للمدير فقط، قبل لمس أي قيمة.
      if(!MatgarUtils.canChangeKitchenSimpleMode(currentUser)){
        toast('تعديل الإعدادات للمدير فقط');
        return;
      }
      saveSettingsBtn.disabled = true;
      const before = { ...state.settings };
      const collected = collectSettingsForm();
      if(collected.error){
        saveSettingsBtn.disabled = false;
        toast(collected.error);
        return;
      }
      state.settings = collected.settings;
      const saved = await save('settings');
      if(!saved){
        state.settings = before;
        saveSettingsBtn.disabled = false;
        toast('تعذّر حفظ الإعدادات — لم يُحفظ التليفون/الواتساب/العنوان. تحقق من الاتصال وأن حسابك مدير ثم حاول مرة أخرى');
        return;
      }
      logAudit('تعديل الإعدادات', 'settings', { before, after: { ...state.settings } });
      recordLastSettingsSave();
      document.querySelector('#storeNameBtn').textContent = state.settings.storeName;
      document.title = state.settings.storeName;
      renderStartupNotice();
      updateWelcomeContact();
      toast('تم حفظ الإعدادات ✅');
      closeModal();
      renderAll();
    });
    document.getElementById('addUserBtn').addEventListener('click', openUserForm);
    document.getElementById('openCustomersSettingsBtn')?.addEventListener('click', () => { closeModal(); selectView('customers'); });
    document.getElementById('addDeliveryZoneBtn')?.addEventListener('click', () => {
      const list = document.getElementById('deliveryZonesList');
      if(!list) return;
      list.insertAdjacentHTML('beforeend', deliveryZoneRowHtml({ name: '', fee: '' }));
      list.querySelector('.delivery-zone-row:last-child .delivery-zone-name')?.focus();
    });
    document.getElementById('deliveryZonesList')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-zone-remove]');
      if(btn) btn.closest('.delivery-zone-row')?.remove();
    });
    document.getElementById('exportBtn').addEventListener('click', exportBackup);
    document.getElementById('exportBackupJsonBtn')?.addEventListener('click', exportBackupJson);
    document.getElementById('normalizeRecordsBtn')?.addEventListener('click', normalizeRecordsFlow);
    const weeklyStatus = document.getElementById('weeklyBackupStatus');
    if(weeklyStatus) weeklyStatus.textContent = weeklyBackupStatusText();
    document.getElementById('weeklyBackupNowBtn')?.addEventListener('click', downloadWeeklyBackupNow);
    document.getElementById('importFile').addEventListener('change', importBackup);
    const auditBtn = document.getElementById('auditLogBtn');
    if(auditBtn) auditBtn.addEventListener('click', openAuditLogViewer);
    // المفتاح المحفوظ سحابيًا يظهر «محفوظ» حتى على جهاز جديد بلا نسخة محلية.
    aiKeyCloudStore.get().then(saved => {
      const input = document.getElementById('aiKeyInput');
      if(saved && input && !input.value) input.placeholder = 'محفوظ في المنصة — الصق مفتاحًا جديدًا للتغيير';
    }).catch(() => {});
    document.getElementById('aiSaveKeyBtn')?.addEventListener('click', async () => {
      const input = document.getElementById('aiKeyInput');
      const value = input?.value.trim() || '';
      if(!value){ toast('الصق مفتاح Gemini الأول'); return; }
      // ح-11: وحدة المساعد كسولة التحميل؛ حمّلها هنا بدل رفض الحفظ
      // إن فتح المدير الإعدادات قبل فتح المساعد مرة.
      if(!(await ensureAiAssistant())) return;
      syncAiKeyCloudStore();
      const result = await window.MatgarAI.saveKeyAsync(value);
      if(!result.ok){
        toast('تعذر حفظ المفتاح على هذا الجهاز — تأكد أن المتصفح يسمح بالتخزين المحلي');
        return;
      }
      if(!result.cloudOk){
        // محلي فقط: القيمة تبقى في الخانة لإعادة الحفظ عند الاتصال،
        // ولا نعلن «محفوظ في المنصة» قبل أن يثبت في السحابة فعلًا.
        toast('اتحفظ على الجهاز ده بس — السحابة غير متاحة الآن، احفظه تاني عند الاتصال');
        return;
      }
      input.value = '';
      input.placeholder = 'محفوظ في المنصة — الصق مفتاحًا جديدًا للتغيير';
      toast('محفوظ في المنصة — يشتغل للمدير والكاشير على كل الأجهزة ✅');
    });
    document.getElementById('aiClearKeyBtn')?.addEventListener('click', async () => {
      if(!(await ensureAiAssistant())) return; // ح-11
      syncAiKeyCloudStore();
      const result = await window.MatgarAI.clearKeyAsync();
      if(!result.ok){
        toast('تعذر مسح المفتاح من هذا الجهاز');
        return;
      }
      const input = document.getElementById('aiKeyInput');
      if(input){ input.value = ''; input.placeholder = 'الصق المفتاح هنا'; }
      toast(result.cloudOk
        ? 'اتمسح المفتاح من المنصة ومن الجهاز ده'
        : 'اتمسح من الجهاز ده بس — السحابة غير متاحة الآن');
    });
    const backupsBtn = document.getElementById('viewBackupsBtn');
    if(backupsBtn) backupsBtn.addEventListener('click', openAutoBackupsViewer);
    const createCloudBackupBtn = document.getElementById('createCloudBackupBtn');
    if(createCloudBackupBtn) createCloudBackupBtn.addEventListener('click', createCloudBackup);
    document.getElementById('resetAllBtn')?.addEventListener('click', async () => {
      if(!await confirmInApp('مسح كل البيانات', 'سيتم حذف كل البيانات نهائيًا، هل أنت متأكد؟', 'متابعة المسح')) return;
      if(await promptInApp('مسح كل البيانات', 'اكتب كلمة "تأكيد" بالظبط عشان تكمل المسح:', 'مسح نهائي') !== 'تأكيد'){ toast('اتلغت العملية'); return; }
      // النموذج الجديد: المسح الجماعي من المتصفح ممنوع بالقواعد (الفواتير والمخزون
      // بيد الخادم فقط) — مسح الحالة المحلية فقط كان سيعيد كل شيء عند إعادة التحميل.
      if(COLLECTIONS_BACKEND_ENABLED){ toast('المسح الكامل غير متاح في النموذج الجديد — احذف المنتجات من شاشة المنتجات، والفواتير محفوظة عند الخادم'); return; }
      state.products = []; state.deletedProducts = []; state.sales = []; state.operationalSales = []; state.moves = []; setCart([]);
      await save('products'); await save('sales'); await save('moves');
      logAudit('مسح كل بيانات المتجر', 'system', {});
      closeModal();
      renderAll();
    });
  }
  // زر فتح المساعد مشترك للمدير والكاشير — خارج بلوك المدير أعلاه،
  // والحارس داخل openAiAssistant نفسها يحدد السياق حسب الدور.
  document.getElementById('aiOpenAssistantBtn')?.addEventListener('click', openAiAssistant);
}
document.getElementById('settingsBtn').addEventListener('click', openSettings);
// زر فقاعة المساعد العائم في كل شاشة — ربط مرة واحدة عند التحميل،
// يفتح اللوحة نفسها ويحترم الدور داخل openAiAssistant.
document.getElementById('aiBubbleBtn')?.addEventListener('click', openAiAssistant);
document.getElementById('storeNameBtn').addEventListener('click', openSettings);

/* ---------------- إدارة المستخدمين ---------------- */
function renderUsersList(){
  const wrap = document.getElementById('usersList');
  if(!wrap) return;
  wrap.innerHTML = state.users.map(u => {
    const active = MatgarUtils.isActiveFlag(u.active) && !MatgarUtils.isDeletedFlag(u.deleted);
    const deleted = MatgarUtils.isDeletedFlag(u.deleted);
    const status = active
      ? '<span class="pill pill-ok">نشط</span>'
      : deleted
        ? '<span class="pill pill-bad">محذوف</span>'
        : '<span class="pill pill-bad">موقوف</span>';
    const lastLogin = MatgarUtils.userLastLoginText(u.lastLoginAt);
    return `
    <div class="row between" style="padding:8px 0; border-bottom:1px solid var(--line-soft);">
      <div>
        <div style="font-weight:700; font-size:13.5px;">${esc(u.name)} ${MatgarUtils.sameId(u.id, currentUser.id)?'(أنت)':''}</div>
        <div class="muted">${MatgarUtils.userRoleLabel(u.role)} · ${esc(u.username)} · ${status}${lastLogin ? ` · ${esc(lastLogin)}` : ''}</div>
      </div>
      <div class="row" style="gap:6px;">
        <button class="btn btn-outline btn-sm" data-edituser="${esc(u.id)}">تعديل</button>
        ${!MatgarUtils.sameId(u.id, currentUser.id) && !deleted ? `<button class="btn ${active ? 'btn-danger' : 'btn-outline'} btn-sm" data-toggleuser="${esc(u.id)}">${active ? 'إيقاف' : 'تفعيل'}</button>` : ''}
        ${!MatgarUtils.sameId(u.id, currentUser.id) ? `<button class="btn btn-danger btn-sm" data-deluser="${esc(u.id)}">حذف</button>` : ''}
      </div>
    </div>`;
  }).join('');
  wrap.querySelectorAll('[data-edituser]').forEach(btn => {
    btn.addEventListener('click', () => {
      const u = MatgarUtils.findById(state.users, btn.getAttribute('data-edituser'));
      if(u) openEditUserForm(u);
    });
  });
  wrap.querySelectorAll('[data-toggleuser]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const targetId = btn.getAttribute('data-toggleuser');
      const u = MatgarUtils.findById(state.users, targetId);
      if(!u) return;
      // محذوف لا يُفعَّل: الزر مخفي أصلًا، لكن حارس هنا يمنع
      // تفعيلًا كاذبًا (الزر القديم كان يكتب active=true ويبشّر
      // بالتفعيل بينما السجل محذوف والدخول مرفوض).
      if(MatgarUtils.isDeletedFlag(u.deleted)){
        toast('المستخدم محذوف — التفعيل لا يعيده؛ أنشئ حسابًا جديدًا');
        return;
      }
      const stopping = MatgarUtils.isActiveFlag(u.active) && !MatgarUtils.isDeletedFlag(u.deleted);
      if(!await confirmInApp(stopping ? 'إيقاف مستخدم' : 'تفعيل مستخدم',
        stopping ? `إيقاف ${u.name}؟ لن يستطيع الدخول حتى تفعّله من جديد.` : `تفعيل ${u.name}؟ سيستطيع الدخول من جديد.`,
        stopping ? 'إيقاف المستخدم' : 'تفعيل المستخدم')) return;
      btn.disabled = true;
      const previousActive = u.active;
      u.active = stopping ? false : true;
      const saved = await save('users');
      if(!saved){
        u.active = previousActive;
        btn.disabled = false;
        toast('تعذر حفظ تغيير حالة المستخدم — تحقق من الاتصال وحاول مرة أخرى');
        return;
      }
      if(stopping) clearOfflineSession(u.username);
      logAudit(stopping ? 'إيقاف مستخدم' : 'تفعيل مستخدم', 'users', { name: u.name, username: u.username });
      renderUsersList();
      toast(stopping ? 'تم إيقاف المستخدم' : 'تم تفعيل المستخدم');
    });
  });
  wrap.querySelectorAll('[data-deluser]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if(!await confirmInApp('حذف مستخدم', 'حذف سجل هذا المستخدم من المتجر؟ حساب الدخول (Auth) يبقى في Firebase Console ولا يُحذف من هنا — احذفه يدويًا من Console إن أردت إلغاءه نهائيًا. بدون سجل المتجر لا يستطيع الدخول للمنصة.', 'حذف المستخدم')) return;
      const targetId = btn.getAttribute('data-deluser');
      const u = MatgarUtils.findById(state.users, targetId);
      if(!u) return;
      // حذف سجل المستخدم من المتجر (الخطة المجانية بدون دوال سحابية).
      // حساب الدخول (Auth) يبقى موجودًا ويُحذف يدويًا من Firebase console؛
      // بدون السجل، المستخدم لا يستطيع الدخول للتطبيق. المستخدم بيتشال من
      // القايمة المحلية بس بعد نجاح الحذف — لو فشل، بيظهر خطأ وبيفضل زي ما هو.
      try{
        if(typeof MatgarCollections === 'undefined' || !MatgarCollections.adminDeleteUserAccount){
          throw new Error('خدمة حذف المستخدم غير متاحة');
        }
        await MatgarCollections.adminDeleteUserAccount(targetId);
      }catch(e){
        toast('تعذر حذف المستخدم — ' + (e && e.message ? e.message : ''));
        return;
      }
      // د-تحسين: حذف المستخدم يحرّر حجز اسمه حتى يُعاد استخدامه.
      if(COLLECTIONS_BACKEND_ENABLED){ try{ await MatgarCollections.releaseUsername(u.username, targetId); }catch(_e){} }
      state.users = state.users.filter(x => !MatgarUtils.sameId(x.id, targetId));
      clearOfflineSession(u.username);
      await save('users');
      logAudit('حذف مستخدم', 'users', { name: u.name, username: u.username });
      renderUsersList();
      toast('تم حذف المستخدم — حساب الدخول يبقى في Firebase console لو احتجت تحذفه');
    });
  });
}

// تعديل بيانات مستخدم. لو المستخدم بيعدّل حسابه هو نفسه، يقدر يغيّر اسم المستخدم/كلمة المرور
// (Firebase محتاج تأكيد كلمة المرور الحالية الأول). لو مدير بيعدّل حساب حد تاني، يقدر
// يغيّر بس الاسم والصلاحية — تغيير اسم مستخدم/كلمة مرور حساب غيرك مش ممكن تقنيًا من غير
// سيرفر خلفي (Firebase Auth بيسمح للمستخدم يغيّر بياناته هو بس، مش حد تاني بالنيابة عنه).
function openEditUserForm(u){
  const isSelf = MatgarUtils.sameId(u.id, currentUser.id);
  // ت-3: اسم المستخدم مقفل للكاشير في القواعد (لا فحص تكرار ممكن
  // هناك) — يُعطَّل الحقل ويُرفض التغيير قبل لمس Auth حتى لا يتغير
  // الباسورد ثم يفشل حفظ Firestore. المدير يغيّر اسمه هو كالمعتاد.
  const usernameLocked = isSelf && MatgarUtils.normalizeRole(currentUser.role) !== 'admin';
  openModal(`
    <div class="modal-title">تعديل بيانات ${isSelf ? '(أنت)' : esc(u.name)}</div>
    <div class="field"><label for="eu_name">الاسم</label><input id="eu_name" value="${esc(u.name)}"></div>
    ${isSelf ? `
      <div class="field"><label for="eu_username">اسم المستخدم (للدخول)</label><input id="eu_username" value="${esc(u.username)}" autocomplete="off" ${usernameLocked ? 'disabled' : ''}>${usernameLocked ? '<div class="muted" style="font-size:12px;">اسم المستخدم لا يتغير إلا بواسطة المدير.</div>' : ''}</div>
      <div class="field"><label for="eu_password">كلمة المرور الجديدة (اتركها فاضية لو مش عايز تغيّرها)</label><input id="eu_password" type="password"></div>
      <hr class="line">
      <div class="field"><label for="eu_currentpw">كلمة المرور الحالية (للتأكيد)</label><input id="eu_currentpw" type="password"></div>
      <div class="muted" style="font-size:12px; margin-bottom:10px;">لازم تأكيد كلمة مرورك الحالية عشان نقدر نغيّر بيانات الدخول لحسابك.</div>
    ` : `
      <div class="field"><label for="eu_role">الصلاحية</label>
        <select id="eu_role">
          <option value="cashier" ${MatgarUtils.normalizeRole(u.role)==='cashier'?'selected':''}>كاشير — شاشة البيع فقط</option>
          <option value="admin" ${MatgarUtils.normalizeRole(u.role)==='admin'?'selected':''}>مدير — كل الصلاحيات</option>
        </select>
      </div>
      <div class="field" style="display:flex;align-items:center;gap:8px;"><input id="eu_active" type="checkbox" ${MatgarUtils.isActiveFlag(u.active) ? 'checked' : ''} style="width:auto;"><label for="eu_active">الحساب مفعّل (إلغاء التفعيل يمنع الدخول فورًا)</label></div>
      <div class="muted" style="font-size:12px; margin-bottom:10px;">لتغيير باسورد هذا المستخدم استخدم زر إعادة التعيين بالأسفل — ينشئ حساب دخول جديد بنفس الاسم ويبطل الباسورد القديم فورًا.</div>
      <button class="btn btn-outline btn-block" id="resetUserPwBtn" type="button" style="margin-bottom:10px;">🔑 إعادة تعيين كلمة المرور</button>
    `}
    <div id="euError" class="login-error" style="display:none;"></div>
    <button class="btn btn-primary btn-block" id="saveEditUserBtn">حفظ التعديلات</button>
  `);
  document.getElementById('saveEditUserBtn').addEventListener('click', async () => {
    const errEl = document.getElementById('euError');
    errEl.style.display = 'none';
    const name = document.getElementById('eu_name').value.trim();
    if(!name){ errEl.textContent = 'من فضلك أدخل الاسم'; errEl.style.display = 'block'; return; }

    if(!isSelf){
      const newRole = document.getElementById('eu_role').value;
      const roleChanged = newRole !== u.role;
      const newActive = document.getElementById('eu_active').checked;
      const activeChanged = newActive !== MatgarUtils.isActiveFlag(u.active);
      const previousUser = { name: u.name, role: u.role, active: u.active };
      u.name = name;
      u.role = newRole;
      u.active = newActive;
      const saved = await save('users');
      if(!saved){
        Object.assign(u, previousUser);
        toast('تعذر حفظ تعديل المستخدم — تحقق من الاتصال وحاول مرة أخرى');
        return;
      }
      if(!newActive) clearOfflineSession(u.username);
      logAudit('تعديل مستخدم', 'users', { name: u.name, roleChanged, newRole, activeChanged, active: newActive });
      closeModal();
      openSettings();
      return;
    }

    const newUsername = document.getElementById('eu_username').value.trim();
    const newPassword = document.getElementById('eu_password').value;
    const currentPw = document.getElementById('eu_currentpw').value;
    if(!newUsername){ errEl.textContent = 'من فضلك أدخل اسم المستخدم'; errEl.style.display = 'block'; return; }
    if(newPassword && newPassword.length < 6){ errEl.textContent = 'كلمة المرور 6 أحرف على الأقل'; errEl.style.display = 'block'; return; }
    const usernameChanged = newUsername !== u.username;
    if(usernameChanged && usernameLocked){ errEl.textContent = 'اسم المستخدم لا يتغير إلا بواسطة المدير'; errEl.style.display = 'block'; return; }
    // د-تحسين: تتبّع حجز الاسم الجديد لتحريره عند الفشل، والقديم
    // لتحريره عند النجاح.
    let usernameReserved = false;
    const oldUsername = u.username;
    if(!usernameChanged && !newPassword){
      // مفيش تغيير في بيانات الدخول، بس تحديث الاسم — نتيجة الحفظ
      // تُفحص هنا كما في مسار تعديل الغير: تجاهلها كان يغلق النافذة
      // ويعيد فتح الإعدادات بالاسم الجديد في الذاكرة رغم فشل الحفظ،
      // فيختفي الاسم بعد إعادة التحميل بلا أي رسالة خطأ.
      const previousName = u.name;
      u.name = name;
      // دفعة C م-10: تحديث جزئي للاسم وحده — الحفظ الكامل
      // المطبّع يرفضه changedOnly للموظف القديم.
      const savedName = COLLECTIONS_BACKEND_ENABLED
        ? await MatgarCollections.updateOwnUserFields({ name }, u).then(() => true).catch(() => false)
        : await save('users');
      if(!savedName){
        u.name = previousName;
        toast('تعذر حفظ تعديل الاسم — تحقق من الاتصال وحاول مرة أخرى');
        return;
      }
      logAudit('تعديل مستخدم', 'users', { name: u.name });
      closeModal();
      openSettings();
      toast('تم حفظ التعديلات');
      return;
    }
    if(!currentPw){ errEl.textContent = 'أدخل كلمة مرورك الحالية للتأكيد'; errEl.style.display = 'block'; return; }
    if(usernameChanged && state.users.some(x => String(x.id) !== String(u.id) && normalizeUsername(x.username) === normalizeUsername(newUsername))){ errEl.textContent = 'اسم المستخدم ده مستخدم بالفعل'; errEl.style.display = 'block'; return; }
    if(usernameChanged){
      const nameProblem = MatgarUtils.usernameEmailProblem(newUsername, state.users, u.id);
      if(nameProblem){ errEl.textContent = nameProblem; errEl.style.display = 'block'; return; }
      // د-تحسين: احجز الاسم الجديد قبل تغييره — فشل الحجز يعني
      // جهازًا آخر سبقك إليه. يُحرَّر عند فشل الحفظ، ويُحرَّر
      // القديم عند نجاحه.
      if(COLLECTIONS_BACKEND_ENABLED){
        try{ await MatgarCollections.reserveUsername(newUsername, u.id); usernameReserved = true; }
        catch(reserveErr){ errEl.textContent = 'اسم المستخدم ده مستخدم بالفعل'; errEl.style.display = 'block'; return; }
      }
    }
    try{
      if(auth && auth.currentUser){
        // استخدم البريد المرتبط بجلسة Firebase الحالية؛ فقد يكون الاسم القديم
        // مختلفًا بعد محاولة تغيير سابقة نجح فيها Authentication وفشل Firestore.
        const currentAuthEmail = auth.currentUser.email;
        if(!currentAuthEmail) throw Object.assign(new Error('auth-email-missing'), { code:'auth/invalid-credential' });
        const cred = firebase.auth.EmailAuthProvider.credential(currentAuthEmail, currentPw);
        await auth.currentUser.reauthenticateWithCredential(cred);
        // لا نغيّر بريد Firebase عند تغيير الاسم؛ البريد الداخلي ثابت للحساب.
        // نربط الاسم الجديد بـ authEmail داخل سجل المستخدم، فيعمل الدخول
        // دون الاعتماد على updateEmail أو إعدادات تغيير البريد.
        if(newPassword) await auth.currentUser.updatePassword(newPassword);
      }
      u.name = name;
      u.username = newUsername;
      if(auth && auth.currentUser && auth.currentUser.email) u.authEmail = auth.currentUser.email;
      if(u.authEmail) rememberAuthEmail(newUsername, u.authEmail);
      const savedUser = await save('users');
      if(!savedUser) throw Object.assign(new Error('users-save-failed'), { code:'store/users-save-failed' });
      // د-تحسين: نجاح تغيير الاسم يحرّر حجز الاسم القديم.
      if(usernameReserved && COLLECTIONS_BACKEND_ENABLED){
        try{ await MatgarCollections.releaseUsername(oldUsername, u.id); }catch(_e){}
      }
      await cacheOfflineSession(newUsername, newPassword || currentPw, u);
      logAudit('تعديل حساب شخصي', 'users', { usernameChanged, passwordChanged: !!newPassword, ...(usernameChanged ? { oldUsername, newUsername } : {}) });
      closeModal();
      openSettings();
      toast('تم حفظ التعديلات');
    }catch(e){
      // د-تحسين: فشل الحفظ بعد الحجز يحرّر الاسم الجديد حتى لا
      // يبقى محجوزًا بلا مستخدم.
      if(usernameReserved && COLLECTIONS_BACKEND_ENABLED){
        try{ await MatgarCollections.releaseUsername(newUsername, u.id); }catch(_e){}
      }
      const authMessages = {
        'auth/wrong-password':'كلمة المرور الحالية غير صحيحة',
        'auth/invalid-credential':'بيانات الدخول الحالية غير صحيحة',
        'auth/email-already-in-use':'اسم المستخدم الجديد مستخدم بالفعل',
        'auth/operation-not-allowed':'تغيير كلمة المرور غير مفعّل في Firebase. فعّل Email/Password من Authentication → Sign-in method',
        'auth/requires-recent-login':'سجّل الخروج ثم ادخل مرة أخرى قبل تغيير كلمة المرور',
        'auth/user-not-found':'الحساب الداخلي غير موجود في Firebase Authentication',
        'auth/invalid-email':'اسم المستخدم الحالي لا ينتج بريدًا داخليًا صالحًا',
        'store/users-save-failed':'تم تحديث حساب Firebase لكن تعذر حفظ بيانات المستخدم في Firestore. راجع Rules ثم لا تكرر العملية.'
      };
      // د-17: لا كود خام للمستخدم — رسالة عربية مفهومة أو عامة.
      errEl.textContent = authMessages[e.code] || MatgarUtils.friendlyAuthError(e) || 'تعذر حفظ التعديلات — تحقق من الاتصال وحاول مرة أخرى';
      errEl.style.display = 'block';
    }
  });
  document.getElementById('resetUserPwBtn')?.addEventListener('click', () => resetUserPassword(u));
}

/* إعادة تعيين كلمة مرور مستخدم بواسطة المدير (بلا دوال سحابية).
   Firebase Auth لا يسمح للمدير بتغيير باسورد مستخدم آخر مباشرة،
   فالمسار هو: إنشاء حساب Auth جديد ببريد فريد وكلمة المرور الجديدة
   عبر secondaryAuth، ثم ربط سجل المتجر بالحساب الجديد وحذف السجل
   القديم. حساب Auth القديم يبقى في Firebase Console ويُحذف يدويًا؛
   ومبيعات المستخدم القديمة تبقى مربوطة بمعرّفه القديم. المستخدم
   يحتاج دخولًا واحدًا بالإنترنت بالباسورد الجديد قبل أن يعمل الدخول
   دون إنترنت على جهازه. */
async function resetUserPassword(u){
  const isSelf = MatgarUtils.sameId(u.id, currentUser.id);
  openModal(`
    <div class="modal-title">إعادة تعيين كلمة مرور ${esc(u.name)}</div>
    <div class="muted" style="margin-bottom:12px; line-height:1.7;">سيُنشأ حساب دخول جديد لنفس اسم المستخدم (${esc(u.username)}) بالباسورد الجديد، ويبطل الباسورد القديم فورًا. حساب الدخول القديم يبقى في Firebase Console ويُحذف يدويًا لاحقًا.</div>
    <div class="field"><label for="rp_password">كلمة المرور الجديدة (6 أحرف على الأقل)</label><input id="rp_password" type="password" autocomplete="new-password"></div>
    <div class="field"><label for="rp_email">بريد حقيقي لاستقبال روابط إعادة التعيين مستقبلًا (اختياري)</label><input id="rp_email" type="email" placeholder="مثال: name@gmail.com" autocomplete="off"></div>
    <div id="rpError" class="login-error" style="display:none;"></div>
    <button class="btn btn-primary btn-block" id="rpConfirmBtn">إعادة التعيين</button>
  `);
  document.getElementById('rpConfirmBtn').addEventListener('click', async () => {
    const errEl = document.getElementById('rpError');
    errEl.style.display = 'none';
    const newPassword = document.getElementById('rp_password').value;
    const realEmail = document.getElementById('rp_email').value.trim().toLowerCase();
    if(!newPassword || newPassword.length < 6){ errEl.textContent = 'كلمة المرور 6 أحرف على الأقل'; errEl.style.display = 'block'; return; }
    if(realEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(realEmail)){ errEl.textContent = 'اكتب بريدًا صحيحًا أو اترك الحقل فارغًا'; errEl.style.display = 'block'; return; }
    if(!secondaryAuth){ errEl.textContent = 'خدمة إنشاء الحسابات غير متاحة الآن — أعد فتح الصفحة وحاول مرة أخرى'; errEl.style.display = 'block'; return; }
    const btn = document.getElementById('rpConfirmBtn');
    btn.disabled = true; btn.textContent = 'جاري إعادة التعيين...';
    try{
      const email = realEmail || `${normalizeUsername(u.username)}.r${Date.now().toString(36)}@matgar-elashry.app`;
      const cred = await secondaryAuth.createUserWithEmailAndPassword(email, newPassword);
      await secondaryAuth.signOut();
      const oldId = u.id;
      const oldAuthEmail = u.authEmail || '';
      const replacement = { ...u, id: cred.user.uid, authEmail: email };
      delete replacement.password;
      delete replacement.passwordHash;
      // دفعة ذرية واحدة: إنشاء السجل الجديد وحذف القديم معًا، ثم تحقق
      // بقراءة الجديد. لا حذف قبل الحفظ ولا استرجاع تفاضلي قد لا يكتب.
      const savedRecord = await MatgarCollections.relinkUserRecord(oldId, replacement);
      Object.assign(u, savedRecord);
      if(u.authEmail) rememberAuthEmail(u.username, u.authEmail);
      clearOfflineSession(u.username);
      logAudit('إعادة تعيين كلمة مرور', 'users', { username: u.username });
      if(isSelf){
        closeModal();
        toast('تمت إعادة تعيين كلمة مرورك — ادخل بالباسورد الجديد');
        logout();
        return;
      }
      closeModal();
      openSettings();
      toast('تمت إعادة تعيين كلمة المرور — أخبر المستخدم بالباسورد الجديد، وسيحتاج دخولًا واحدًا بالإنترنت به قبل الدخول دون إنترنت');
    }catch(e){
      const messages = {
        'auth/email-already-in-use': 'البريد ده مستخدم في حساب آخر — استخدم بريدًا مختلفًا أو اترك الحقل فارغًا',
        'auth/invalid-email': 'البريد غير صالح',
        'auth/operation-not-allowed': 'إنشاء الحسابات غير مفعّل في Firebase. فعّل Email/Password من Authentication ← Sign-in method',
        'store/users-save-failed': 'تعذر ربط حساب الدخول الجديد — السجل القديم لم يُحذف، راجع الاتصال والقواعد ثم أعد المحاولة'
      };
      errEl.textContent = messages[e.code] || ('تعذر إعادة التعيين — ' + (e.code || e.message || ''));
      errEl.style.display = 'block';
      btn.disabled = false; btn.textContent = 'إعادة التعيين';
    }
  });
}

function openUserForm(){
  openModal(`
    <div class="modal-title">إضافة مستخدم جديد</div>
    <div class="field"><label for="u_name">الاسم</label><input id="u_name"></div>
    <div class="field"><label for="u_username">اسم المستخدم (للدخول)</label><input id="u_username" autocomplete="off"></div>
    <div class="field"><label for="u_password" data-i18n>كلمة المرور</label><input id="u_password" type="password"></div>
    <div class="field"><label for="u_role">الصلاحية</label>
      <select id="u_role">
        <option value="cashier">كاشير — شاشة البيع فقط</option>
        <option value="admin">مدير — كل الصلاحيات</option>
      </select>
    </div>
    <button class="btn btn-primary btn-block" id="saveUserBtn">إضافة المستخدم</button>
  `);
  document.getElementById('saveUserBtn').addEventListener('click', async () => {
    const name = document.getElementById('u_name').value.trim();
    const username = document.getElementById('u_username').value.trim();
    const password = document.getElementById('u_password').value;
    const role = document.getElementById('u_role').value;
    if(!name || !username || password.length < 6){ toast('املأ البيانات، وكلمة المرور 6 أحرف على الأقل'); return; }
    if(findStoreUser(username)){ toast('اسم المستخدم مستخدم بالفعل'); return; }
    const newNameProblem = MatgarUtils.usernameEmailProblem(username, state.users);
    if(newNameProblem){ toast(newNameProblem); return; }
    // قفل ضد الضغط المزدوج أثناء إنشاء الحساب.
    const saveUserBtn = document.getElementById('saveUserBtn');
    if(saveUserBtn.disabled) return;
    saveUserBtn.disabled = true;
    try{
      let newId = uid();
      // email معرّفة خارج الـif لأنها تُستخدم بعده في سجل المتجر — تعريفها
      // داخله كان يرمي ReferenceError بعد إنشاء حساب Auth فيبقى بلا سجل.
      const email = usernameToEmail(username);
      if(secondaryAuth){
        let cred;
        try{
          cred = await secondaryAuth.createUserWithEmailAndPassword(email, password);
        }catch(createErr){
          // حساب Auth موجود، لكن سجل users غير موجود أو لم يُحفظ.
          if(createErr.code !== 'auth/email-already-in-use') throw createErr;
          cred = await secondaryAuth.signInWithEmailAndPassword(email, password);
        }
        newId = cred.user.uid;
        await secondaryAuth.signOut();
      }
      const existing = findStoreUser(username);
      if(existing && existing.id !== newId && COLLECTIONS_BACKEND_ENABLED){
        const replacement = { ...existing, id: newId, name, role, authEmail: email, active: true };
        delete replacement.password;
        delete replacement.passwordHash;
        Object.assign(existing, await MatgarCollections.relinkUserRecord(existing.id, replacement));
      } else if(existing){
        existing.name = name;
        existing.role = role;
        existing.id = newId;
        existing.authEmail = email;
        existing.active = true;
        if(!await save('users')) throw new Error('تعذر حفظ سجل المستخدم');
      } else {
        // د-تحسين: احجز الاسم في القواعد قبل إنشاء السجل — جهاز
        // آخر أنشأ نفس الاسم في نفس اللحظة يُرفض هنا لا بعدها.
        if(COLLECTIONS_BACKEND_ENABLED){
          try{ await MatgarCollections.reserveUsername(username, newId); }
          catch(reserveErr){ throw Object.assign(new Error('اسم المستخدم مستخدم بالفعل'), { code:'username-taken' }); }
        }
        state.users.push({ id: newId, name, username, role, authEmail: email, active: true });
        if(!await save('users')){
          state.users = state.users.filter(user => user.id !== newId);
          if(COLLECTIONS_BACKEND_ENABLED){ try{ await MatgarCollections.releaseUsername(username, newId); }catch(_e){} }
          throw new Error('تعذر حفظ سجل المستخدم');
        }
      }
      logAudit('إضافة مستخدم', 'users', { name, username, role });
      openSettings();
    }catch(e){
      saveUserBtn.disabled = false;
      toast('تعذر إنشاء المستخدم — ' + (e.code === 'auth/email-already-in-use' ? 'اسم المستخدم مستخدم بالفعل' : (e.message || '')));
    }
  });
}

/* ================= BACKUP / RESTORE ================= */
/* ================= سجل المراجعة والنسخ التلقائية (عرض) ================= */
function fmtDateTime(ts){
  const ms = Number(ts);
  if (!Number.isFinite(ms) || ms <= 0) return 'بلا تاريخ';
  const d = new Date(ms);
  if (!Number.isFinite(d.getTime())) return 'بلا تاريخ';
  return d.toLocaleDateString('ar-EG') + ' ' + d.toLocaleTimeString('ar-EG', { hour:'2-digit', minute:'2-digit' });
}
async function openAuditLogViewer(){
  if(!MatgarUtils.isAdminUser(currentUser)){ toast('سجل المراجعة للمدير فقط'); return; }
  openModal(`<div class="modal-title">سجل المراجعة</div><div id="auditLogList" class="stack"><div class="empty">جاري التحميل...</div></div>`);
  const entries = await loadAuditLog(80);
  const wrap = document.getElementById('auditLogList');
  if(!wrap) return; // المودال اتقفل قبل ما التحميل يخلص
  if(entries === null){ wrap.innerHTML = '<div class="empty">تعذر تحميل سجل المراجعة — تحقق من الاتصال وصلاحية المدير.</div>'; return; }
  if(entries.length === 0){ wrap.innerHTML = '<div class="empty">مفيش تسجيلات لسه.</div>'; return; }
  const auditTimeLabel = e => {
    const ms = MatgarUtils.auditTimeMs(e);
    return ms === null ? 'بلا وقت' : fmtDateTime(ms);
  };
  wrap.innerHTML = entries.map(e => {
    // قيود البيع/الاسترجاع من معاملة Firestore تحمل invoiceNo/total في
    // المستوى الأعلى بلا details/byUserName — نعرض ما هو موجود فعلًا.
    const details = { ...(e.details || {}) };
    if(e.invoiceNo !== undefined) details['رقم الفاتورة'] = e.invoiceNo;
    if(e.total !== undefined) details['الإجمالي'] = e.total;
    return `
    <div class="card">
      <div class="row between">
        <div style="font-weight:700; font-size:13.5px;">${esc(e.action)}</div>
        <div class="muted" style="font-size:12px;">${esc(auditTimeLabel(e))}</div>
      </div>
      <div class="muted" style="font-size:12.5px;">بواسطة: ${esc(e.byUserName || e.byUserId || 'غير معروف')}</div>
      ${Object.keys(details).length ? `<div class="muted" style="font-size:12px; margin-top:4px;">${Object.entries(details).map(([k,v])=>`${esc(k)}: ${esc(typeof v==='object'?JSON.stringify(v):v)}`).join(' · ')}</div>` : ''}
    </div>`;
  }).join('');
}
async function openAutoBackupsViewer(){
  if(!MatgarUtils.isAdminUser(currentUser)){ toast('النسخ السحابية للمدير فقط'); return; }
  openModal(`<div class="modal-title">نسخ سحابية سابقة</div><div id="autoBackupsList" class="stack"><div class="empty">جاري التحميل...</div></div>`);
  const backups = await loadAutoBackups(15);
  const wrap = document.getElementById('autoBackupsList');
  if(!wrap) return;
  if(backups === null){ wrap.innerHTML = '<div class="empty">تعذر تحميل النسخ السحابية — تحقق من الاتصال وحاول مرة أخرى. (هذا فشل تحميل، لا يعني أنه لا توجد نسخ.)</div>'; return; }
  if(backups.length === 0){ wrap.innerHTML = '<div class="empty">لسه مفيش نسخ سحابية — أنشئ واحدة من زر «إنشاء نسخة سحابية الآن» في الإعدادات.</div>'; return; }
  wrap.innerHTML = backups.map(b => `
    <div class="card row between">
      <div>
        <div style="font-weight:700; font-size:13.5px;">${(b.undated || !b.exportedAt) ? '<span class="pill pill-bad">بلا تاريخ</span>' : fmtDateTime(b.exportedAt)}</div>
        <div class="muted" style="font-size:12px;">${b.sizeBytes ? (Number(b.sizeBytes)/1024).toFixed(0) + ' كيلوبايت' : ((b.productsCount ?? (b.products||[]).length) + ' منتج · ' + (b.salesCount ?? (b.sales||[]).length) + ' فاتورة')}${b.chunked ? ' · مُجزأة' : ''}</div>
      </div>
      <button class="btn btn-outline btn-sm" data-dlbackup="${esc(b.id)}">تنزيل</button>
    </div>
  `).join('');
  wrap.querySelectorAll('[data-dlbackup]').forEach(btn => {
    btn.addEventListener('click', async () => {
      // القائمة قُرئت بحقول خفيفة؛ محتوى النسخة يُجلب الآن فقط.
      try{
        const snap = await backupsCollection().doc(btn.getAttribute('data-dlbackup')).get();
        if(!snap.exists){ toast('النسخة دي لم تعد موجودة'); return; }
        const b = { id: snap.id, ...snap.data() };
        // نسخة مُجزأة (المرحلة 3-6): تُعاد الأجزاء ملفًا واحدًا
        // بالترتيب قبل التنزيل؛ نقص أي جزء يرفض التنزيل صراحةً.
        let downloadData = b;
        if(b.chunked === true){
          const partsSnap = await backupsCollection().doc(b.id).collection('parts').orderBy('index').get();
          const chunks = partsSnap.docs.map(d => d.data().data || '');
          if(chunks.length !== Number(b.chunkCount || 0)) throw new Error('أجزاء النسخة السحابية ناقصة — لا يمكن تنزيلها كاملة');
          downloadData = { id: b.id, ...JSON.parse(MatgarUtils.joinBackupChunks(chunks)) };
        }
        const blob = new Blob([JSON.stringify(downloadData, null, 2)], { type:'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `نسخة-سحابية-${b.exportedAt ? b.exportedAt : 'بلا-تاريخ'}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        // إلغاء الرابط فور الضغطة كان سباقًا قد يلغي التنزيل قبل بدئه؛
        // نفس نمط تنزيل نسخة الاستعادة: مهلة ثانية واحدة.
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }catch(e){
        toast('تعذر تنزيل النسخة — تحقق من الاتصال وحاول مرة أخرى');
      }
    });
  });
}

async function exportBackup(){
  // حارس صلاحية داخل الدالة نفسها لا إخفاء زر فقط — نفس نمط
  // createCloudBackup/downloadWeeklyBackupNow: جلب التاريخ الكامل
  // مكلف حصة ولا يخص إلا المدير.
  if(!currentUser || currentUser.role !== 'admin'){ toast('تنزيل النسخة الاحتياطية للمدير فقط'); return; }
  let backup;
  try{
    toast('جاري تجهيز النسخة الاحتياطية الكاملة...');
    backup = await buildFullBackupPayload();
    if(!backup){ toast('أُلغي تنزيل النسخة الاحتياطية'); return; }
  }catch(e){
    // لا تنزيل صامت لنسخة ناقصة (نافذة 90 يومًا) على أنها كاملة.
    console.error('export backup failed', e);
    recordHealthError('تنزيل نسخة احتياطية', e);
    toast('تعذر تجهيز النسخة الكاملة — تحقق من الاتصال وحاول مرة أخرى');
    return;
  }
  let downloadedBytes = 0;
  try{
    downloadedBytes = downloadBackupFile(backup);
  }catch(e){
    console.error('export backup xlsx failed', e);
    recordHealthError('تنزيل نسخة احتياطية', e);
    toast('تعذر إنشاء ملف Excel للنسخة — جرّب زر «تنزيل نسخة الاستعادة (JSON)» أو حاول مرة أخرى');
    return;
  }
  toast('تم تنزيل النسخة الاحتياطية كملف Excel — يفتح مباشرة على ويندوز؛ ونسخة JSON للاستعادة من زرها في الإعدادات');
  // ح-7: جزئية (بلا اتصال كامل) لا تُسجَّل نجاحًا أسبوعيًا — عدّاد
  // الأسبوعية يصفّر فقط بنسخة كاملة ناجحة.
  if(backup.partial) toast('⚠️ هذه النسخة جزئية — آخر 90 يومًا فقط؛ ليست نسخة كاملة ولم تُسجَّل كنسخة أسبوعية. نزّل نسخة كاملة عند عودة الاتصال');
  // التنزيل اليدوي نسخة كاملة ناجحة أيضًا — تُصفّر عدّاد الأسبوعية.
  if(!backup.partial) recordWeeklyBackupSuccess(backup, downloadedBytes);
}
async function exportBackupJson(){
  // نسخة الاستعادة (JSON) فقط — لا تُنزَّل تلقائيًا ولا تحل محل ملف
  // Excel المقروء؛ زر صريح في الإعدادات لأن الاستيراد لا يقبل Excel.
  if(!currentUser || currentUser.role !== 'admin'){ toast('تنزيل نسخة الاستعادة للمدير فقط'); return; }
  let backup;
  try{
    toast('جاري تجهيز نسخة الاستعادة (JSON)...');
    backup = await buildFullBackupPayload();
    if(!backup){ toast('أُلغي تنزيل نسخة الاستعادة'); return; }
  }catch(e){
    console.error('export backup json failed', e);
    recordHealthError('تنزيل نسخة الاستعادة', e);
    toast('تعذر تجهيز نسخة الاستعادة — تحقق من الاتصال وحاول مرة أخرى');
    return;
  }
  downloadBackupJsonFile(backup);
  // ح-7: جزئية لا تُسجَّل نجاحًا أسبوعيًا.
  if(backup.partial) toast('⚠️ تم تنزيل نسخة استعادة جزئية — آخر 90 يومًا فقط؛ احتفظ بها للاستعادة، ولا تفتحها للقراءة؛ ملف Excel هو المقروء. لم تُسجَّل كنسخة أسبوعية');
  else toast('تم تنزيل نسخة الاستعادة (JSON) — احتفظ بها للاستعادة، ولا تفتحها للقراءة؛ ملف Excel هو المقروء');
  if(!backup.partial) recordWeeklyBackupSuccess(backup);
}
let normalizeRecordsInProgress = false;
// تأكيد داخل المنصة نفسها: حوارات المتصفح الأصلية (confirm/prompt)
// لا تظهر لبعض المتصفحات/الأدوات فيبدو الزر معطّلًا؛ والطبقة هنا
// مكدّسة فوق أي نافذة مفتوحة بلا استبدال محتواها — تأكيد فوق
// نموذج صنف مفتوح لا يدمر النموذج تحته (كان سبب بقاء confirm
// الأصلي في مواضع النماذج حتى v63).
// ت-14: طبقات تأكيد متداخلة — معرفات فريدة وبحث داخل الطبقة نفسها،
// وEscape/Enter للطبقة العليا فقط.
let confirmOverlayStack = [];
/* ---------------- التأكيد داخل المنصة ---------------- */
function confirmOverlay(title, message, confirmLabel, withInput, inputLabel){
  return new Promise(resolve => {
    let settled = false;
    const layerId = uid();
    const overlay = document.createElement('div');
    overlay.className = 'confirm-overlay';
    overlay.innerHTML = `<div class="confirm-card" role="alertdialog" aria-modal="true" aria-label="${esc(title)}">
      <div class="modal-title">${esc(title)}</div>
      <p style="line-height:1.9;white-space:pre-line;">${esc(message)}</p>
      ${withInput ? `<label class="field"><span>${esc(inputLabel || '')}</span><input id="confirmOverlayInput-${esc(layerId)}" data-confirm-input type="text" autocomplete="off"></label>` : ''}
      <div class="row" style="gap:8px;justify-content:flex-end;">
        <button class="btn btn-outline" id="confirmOverlayCancel-${esc(layerId)}" data-confirm-cancel type="button" data-i18n>إلغاء</button>
        <button class="btn btn-primary" id="confirmOverlayOk-${esc(layerId)}" data-confirm-ok type="button">${esc(confirmLabel || 'تأكيد')}</button>
      </div></div>`;
    const inputEl = () => overlay.querySelector('[data-confirm-input]');
    const finish = value => {
      if(settled) return;
      settled = true;
      confirmOverlayStack = confirmOverlayStack.filter(item => item !== overlay);
      document.removeEventListener('keydown', onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onKey = e => {
      if(confirmOverlayStack[confirmOverlayStack.length - 1] !== overlay) return;
      if(e.key === 'Escape'){ e.stopPropagation(); finish(withInput ? null : false); }
      if(e.key === 'Enter' && withInput && e.target === inputEl()){
        finish(inputEl()?.value ?? '');
      }
    };
    document.addEventListener('keydown', onKey, true);
    overlay.addEventListener('click', e => { if(e.target === overlay) finish(withInput ? null : false); });
    document.body.appendChild(overlay);
    confirmOverlayStack.push(overlay);
    overlay.querySelector('[data-confirm-ok]')?.addEventListener('click', () =>
      finish(withInput ? (inputEl()?.value ?? '') : true));
    overlay.querySelector('[data-confirm-cancel]')?.addEventListener('click', () =>
      finish(withInput ? null : false));
    (withInput ? inputEl() : overlay.querySelector('[data-confirm-cancel]'))?.focus({ preventScroll: true });
  });
}
function confirmInApp(title, message, confirmLabel){
  return confirmOverlay(title, message, confirmLabel, false);
}
// بديل prompt الأصلي: يرجع النص أو null عند الإلغاء كالأصلي تمامًا.
function promptInApp(title, message, confirmLabel){
  return confirmOverlay(title, message, confirmLabel || 'تأكيد', true, message);
}
async function normalizeRecordsFlow(){
  // إعادة إيجاد المستخدم الحالي من أحدث قائمة: نسخة جلسة قديمة قد
  // تحمل دورًا ناقصًا فيُرفض المدير الحقيقي خطأً.
  if(currentUser) currentUser = withNormalizedRole(MatgarUtils.findById(state.users, currentUser.id)) || currentUser;
  if(!currentUser || !MatgarUtils.isAdminRole(currentUser.role)){ toast('تنظيف وتطبيع السجلات للمدير فقط'); return; }
  if(normalizeRecordsInProgress){ toast('جارٍ تنظيف وتطبيع السجلات...'); return; }
  if(!navigator.onLine){ toast('لا يوجد اتصال بالإنترنت — التطبيع يحتاج اتصالًا'); return; }
  const go = await confirmInApp('🧹 تنظيف وتطبيع السجلات',
    'سيُفحص كل سجل في المنصة وتُكمل حقوله الناقصة وتُظبط أنواعه، بلا حذف أي سجل وبلا تغيير مبلغ أو كمية حقيقية.\n\nأولًا ستُنزَّل نسخة استعادة JSON كاملة. متابعة؟',
    'متابعة');
  if(!go) return;
  normalizeRecordsInProgress = true;
  const setStatus = text => {
    const el = document.getElementById('normalizeRecordsStatus');
    if(el) el.textContent = text;
    toast(text);
  };
  try{
    setStatus('جارٍ تجهيز نسخة الاستعادة قبل التنفيذ...');
    const backup = await buildFullBackupPayload();
    if(!backup){ setStatus('أُلغي التطبيع — لم تُنزَّل النسخة.'); return; }
    downloadBackupJsonFile(backup);
    // ح-7: نسخة أمان جزئية لا تُسجَّل نجاحًا أسبوعيًا.
    if(!backup.partial) recordWeeklyBackupSuccess(backup);
    const execute = await confirmInApp('تنفيذ التطبيع',
      'نُزّلت نسخة الاستعادة (JSON). تنفيذ تنظيف وتطبيع السجلات الآن؟',
      'تنفيذ الآن');
    if(!execute){ setStatus('أُلغي التطبيع بعد تنزيل النسخة.'); return; }
    const report = await MatgarCollections.normalizeAllRecords({
      onProgress: text => setStatus(text)
    });
    const lines = Object.values(report.collections)
      .map(entry => `${entry.label}: ${entry.changed} مصلح من ${entry.total}`
        + (entry.unfixable.length ? ` — ${entry.unfixable.length} بلا إصلاح كامل` : ''))
      .join('\n');
    // ح-9: تفاصيل ما لم يُصلح نصيًا لا عدده فقط — المدير يرى
    // أي سجل وأي حقل ولماذا، بسقف عرض حتى لا تغرق النافذة.
    const unfixableDetails = Object.values(report.collections)
      .flatMap(entry => entry.unfixable.map(item => `• ${entry.label} (${item.id}): ${item.reason}`));
    const detailText = unfixableDetails.length
      ? `\n\nتفاصيل بلا إصلاح كامل:\n${unfixableDetails.slice(0, 50).join('\n')}`
        + (unfixableDetails.length > 50 ? `\n…و${unfixableDetails.length - 50} أخرى` : '')
      : '';
    // قيد المراجعة يكتبه normalizeAllRecords وحده ببنية موحدة —
    // كتابة ثانية هنا كانت تنتج قيدًا مكررًا لنفس العملية.
    await loadAll();
    renderAll();
    await confirmInApp('اكتمل تنظيف وتطبيع السجلات ✅',
      `${lines}\n\nإجمالي المصلح: ${report.written} من ${report.totalDocs} سجل.`
      + (report.totalUnfixable ? `\nبلا إصلاح كامل دون اختراع بيانات: ${report.totalUnfixable}.` : '')
      + detailText,
      'تمام');
  }catch(e){
    console.error('normalize records failed', e);
    recordHealthError('تنظيف وتطبيع السجلات', e);
    toast(`تعذر إكمال تنظيف وتطبيع السجلات: ${e && e.message ? e.message : 'تحقق من الاتصال وحاول مرة أخرى'} — لم يُحذف أي سجل، وإعادة التشغيل آمنة.`);
  }finally{
    normalizeRecordsInProgress = false;
  }
}
/* ---------------- استيراد نسخة احتياطية ---------------- */
function importBackup(e){
  const file = e.target.files[0];
  if(!file) return;
  if(file.size > 25 * 1024 * 1024){
    toast('ملف النسخة أكبر من 25 ميجا — لا يمكن استعادته بأمان من المتصفح');
    e.target.value = '';
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    try{
      const data = JSON.parse(reader.result);
      // المطلوب فعلًا منتجات ومبيعات فقط؛ moves اختياري: نسخة قديمة
      // بلا حركات كانت تُرفض هنا رغم أن restoreBackup يتعامل مع
      // غيابها (لا يمس الحركات الحالية)، والمسار المحلي أدناه كان
      // يصفّرها. وحّدنا السلوكين: الغياب = حفظ الحالية لا مسحها.
      const requiredKeys = ['products','sales'];
      if(!data || typeof data !== 'object' || Array.isArray(data)
        || !requiredKeys.every(key => Array.isArray(data[key]))){
        throw new Error('invalid-backup-schema');
      }
      if(currentUser?.role !== 'admin'){
        toast('استعادة النسخة الاحتياطية للمدير فقط');
        return;
      }
      // نسخة أمان تلقائية قبل أي استرجاع: نسخة JSON كاملة من البيانات
      // الحالية تُنزَّل أولًا (نفس نمط التطبيع)، حتى لو النسخة
      // المُسترجعة غلط أو فاضية تبقى بياناتك في ملف. تعمل أوفلاين
      // لأن buildFullBackupPayload يعود لحالة الجهاز بلا شبكة، وأي
      // فشل أو إلغاء في إنشائها يلغي الاستعادة كلها قبل أي كتابة.
      const safetyBackup = await buildFullBackupPayload();
      if(!safetyBackup){ toast('تعذّر إنشاء نسخة أمان من بياناتك الحالية — لم تتم الاستعادة'); return; }
      try{
        downloadBackupJsonFile(safetyBackup, 'نسخة-أمان-قبل-الاستعادة-' + new Date().toISOString().slice(0,10) + '.json');
      }catch(_e){
        toast('تعذّر تنزيل نسخة الأمان — لم تتم الاستعادة');
        return;
      }
      // تأكيد صريح باسم النسخة وتاريخها وعدد سجلاتها، لا رسالة عامة.
      const summary = MatgarUtils.backupRestoreSummary(data, file.name);
      // ح-7: الجزئية أو القديمة بلا وسم تُستعاد دمجًا بلا حذف؛
      // الكاملة المعلنة وحدها تستبدل.
      const restoreModeText = summary.mergeOnly
        ? 'هذه النسخة ستُستعاد دمجًا بلا حذف: سجلاتها تدخل أو تُحدَّث، وأي سجل حالي غير موجود فيها يبقى كما هو — لا يُمسح شيء أقدم من نافذتها.'
        : 'سيتم استبدال المنتجات والمبيعات والحركات والمصروفات والورديات والطلبات المعلقة بالنسخة المستوردة، مع التحقق من الأعداد بعدها.';
      if(!await confirmInApp('استعادة النسخة الاحتياطية', `النسخة: ${summary.name}\nتاريخها: ${summary.dateText}\nمحتواها: ${summary.countsText}\nاكتمالها: ${summary.completenessText}\n\nنُزّلت نسخة أمان من بياناتك الحالية قبل الاستعادة.\n\n${restoreModeText} حسابات المستخدمين لن تُستبدل وعدّاد الفواتير لن يرجع للخلف. متأكد؟`, 'استعادة النسخة')) return;
      toast('جاري استعادة النسخة والتحقق منها...');
      if(COLLECTIONS_BACKEND_ENABLED){
        const result = await MatgarCollections.restoreBackup(data, currentUser);
        await loadAll();
        invalidateProductIndex();
        closeModal();
        renderAll();
        toast(`تمت الاستعادة والتحقق: ${result.counts.sales} فاتورة و${result.counts.stockMoves} حركة مخزون. حسابات المستخدمين لم تُستبدل.${result.mergeOnly ? ` دُمجت النسخة بلا حذف (${result.keptOlderCount || 0} سجل قديم محفوظ).` : ''}${result.auditLogInFile ? ` سجل التدقيق (${result.auditLogInFile} قيد) محفوظ في ملف النسخة ولا يُستعاد.` : ''}`);
        return;
      }
      // الوضع المحلي القديم: لا إعلان نجاح إلا بعد نجاح كل الحفظات.
      // ح-14: لقطة عميقة قبل الاستبدال؛ فشل أي حفظ يعيد الحالة
      // السابقة كما كانت بدل عرض بيانات نسخة لم تُحفظ.
      const restoreSnapshot = JSON.parse(JSON.stringify({
        products: state.products, deletedProducts: state.deletedProducts,
        sales: state.sales, moves: state.moves, categories: state.categories,
        settings: state.settings, suppliers: state.suppliers,
        parked: state.parked, expenses: state.expenses, shifts: state.shifts,
        productCosts: state.productCosts, purchaseOrders: state.purchaseOrders,
        stockCounts: state.stockCounts, customers: state.customers || [],
        returnAdjustments: state.returnAdjustments || [], saleCosts: state.saleCosts || [],
        ledgerMoves: state.ledgerMoves || []
      }));
      const saveKeys = ['products','sales','moves','categories','settings','suppliers','parked','expenses','shifts','productCosts','purchaseOrders','stockCounts','customers','returnAdjustments','saleCosts','ledgerMoves'];
      try{
      // ح-3: نفس قواعد الاستعادة السحابية عبر دالة نقية مختبَرة —
      // جزئية تدمج بلا حذف في كل المجموعات (فئات/مورّدون/تكاليف/
      // عملاء/قيود مردود ضمنًا)، وكاملة تستبدل المعلن اكتماله فقط.
      Object.assign(state, MatgarUtils.mergeLocalBackupRestore(state, data));
      state.deletedProducts = state.products.filter(item => MatgarUtils.isDeletedFlag(item.deleted));
      // صيغة قديمة: مرتجعة مكتوبة 'true' أو status:'returned' كانت
      // تُبعث حية بعد الاستعادة — تُطبَّع هنا كما في المستودع.
      state.sales = (state.sales || []).map(sale => {
        if(!sale || typeof sale !== 'object') return sale;
        return { ...sale,
          returned: MatgarUtils.normalizeReturnedFlag(sale),
          deleted: MatgarUtils.isDeletedFlag(sale.deleted) };
      });
      state.settings = stripLoyaltySettings({ ...state.settings, ...(data.settings || {}) });
      customersCache = state.customers;
      customersLoadedAt = Date.now();
      const results = await Promise.all(saveKeys.map(save));
      if(results.some(result => result !== true)) throw new Error('restore-save-failed');
      }catch(restoreError){
        // دفعة C م-24: التراجع يعيد حفظ اللقطة في التخزين أيضًا —
        // بعض الحفظات نجحت قبل الفشل، وإعادة الذاكرة وحدها كانت
        // تترك نصف استعادة تظهر عند إعادة التحميل.
        Object.assign(state, restoreSnapshot);
        customersCache = state.customers || [];
        customersLoadedAt = 0;
        const rollbackResults = await Promise.all(saveKeys.map(save));
        invalidateProductIndex();
        renderAll();
        if(rollbackResults.some(result => result !== true)){
          throw new Error('فشلت الاستعادة وفشل التراجع عنها جزئيًا — استعد نسخة الأمان المنزّلة قبل الاستعادة');
        }
        throw restoreError;
      }
      state.products = state.products.filter(item => !MatgarUtils.isDeletedFlag(item.deleted));
      invalidateProductIndex();
      closeModal();
      renderAll();
      toast('تم استيراد النسخة الاحتياطية والتحقق من الحفظ' + (summary.mergeOnly ? ' — دُمجت بلا حذف' : ''));
    }catch(err){
      console.error('restore backup failed', err);
      recordHealthError('استعادة نسخة احتياطية', err);
      toast('تعذرت الاستعادة: ' + (err.message || 'الملف غير صالح') + ' — لم يُعلن نجاح، راجع البيانات قبل أي محاولة جديدة');
    }finally{
      e.target.value = '';
    }
  };
  reader.readAsText(file);
}

/* ================= INIT ================= */
let lastBrandingKey = null;
function updateBranding(){
  const name = state.settings.storeName || 'مطعم وكافيه العشري';
  const logoDataUrl = safeLogoSrc();
  // تُستدعى مع كل renderAll (كل لقطة لحظية وكل بيع) وكانت تعيد كتابة
  // الاسم والشعار والأيقونة في DOM كل مرة رغم ثباتها. لا كتابة إلا عند
  // تغيّر فعلي في الاسم أو الشعار أو بيانات الاتصال أو لغة الترحيب.
  const s = state.settings || {};
  const brandingKey = [name, logoDataUrl || '', s.contactPhone || '', s.contactWhatsapp || '',
    s.contactAddress || '', getWelcomeLanguage()].join('|');
  if(brandingKey === lastBrandingKey) return;
  lastBrandingKey = brandingKey;
  const nameBtn = document.getElementById('storeNameBtn');
  if(nameBtn) nameBtn.textContent = name;
  const loginBrand = document.getElementById('loginBrand');
  if(loginBrand) loginBrand.textContent = name;
  // العلامة المائية تتبع الشعار نفسه: المرفوع إن وُجد، وإلا أيقونة المنصة.
  if(logoDataUrl) document.documentElement.style.setProperty('--watermark-image', `url("${logoDataUrl}")`);
  else document.documentElement.style.removeProperty('--watermark-image');
  const loginMark = document.getElementById('loginMark');
  if(loginMark){
    loginMark.innerHTML = `<img src="${esc(logoDataUrl || 'icon-192.png')}" alt="شعار ${esc(name)}">`;
  }
  const logo = document.getElementById('topbarLogo');
  if(logo){
    if(logoDataUrl){
      logo.className = 'topbar-logo';
      logo.innerHTML = `<img src="${esc(logoDataUrl)}" alt="شعار ${esc(name)}" style="width:100%;height:100%;object-fit:contain;border-radius:9px;">`;
    }else{
      logo.className = 'topbar-logo';
      logo.innerHTML = `<img src="icon-192.png" alt="شعار ${esc(name)}">`;
    }
  }
  const splashLogo = document.getElementById('splashLogo');
  if(splashLogo){
    splashLogo.innerHTML = `<img src="${esc(logoDataUrl || 'icon-192.png')}" alt="شعار ${esc(name)}" style="width:100%;height:100%;object-fit:contain;border-radius:13px;">`;
  }
  document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]').forEach(link => {
    if(!link.dataset.fallback) link.dataset.fallback = link.getAttribute('href') || '';
    link.href = logoDataUrl || link.dataset.fallback;
  });
  document.title = name;
  updateWelcomeContact();
}
/* ---------------- الترحيب واللغة ---------------- */
function getWelcomeLanguage(){
  // دفعة 3 (33): اختيار الجهاز المحلي ('ar' أو 'en') يغلب إعداد
  // الترحيب — كان 'ar' المحلي يُتجاهل فيفوز الإنجليزي دائمًا.
  try{ const local = localStorage.getItem('matgarWelcomeLanguage'); if(local === 'ar' || local === 'en') return local; }catch(_e){}
  return state.settings?.welcomeLanguage === 'en' ? 'en' : 'ar';
}
function contactPhoneHref(value){
  const raw = String(value || '').trim();
  return raw ? 'tel:' + raw.replace(/[^+\d]/g, '') : '';
}
function whatsappHref(value){
  const digits = String(value || '').replace(/\D/g, '');
  return digits ? 'https://wa.me/' + digits : '';
}
function updateWelcomeContact(){
  const s = state.settings || {};
  const lang = getWelcomeLanguage();
  const phone = String(s.contactPhone || '').trim();
  const whatsapp = String(s.contactWhatsapp || '').trim();
  const address = String(s.contactAddress || '').trim();
  const body = [
    phone ? `<div>☎ <a href="${esc(contactPhoneHref(phone))}">${esc(phone)}</a></div>` : '',
    whatsapp ? `<div>◉ <a href="${esc(whatsappHref(whatsapp))}" target="_blank" rel="noopener">${lang==='en'?'WhatsApp contact':'واتساب'}</a></div>` : '',
    address ? `<div>⌖ ${esc(address)}</div>` : ''
  ].filter(Boolean).join('') || `<div class="contact-empty">${lang==='en'?'Contact details will appear here.':'ستظهر بيانات الاتصال هنا بعد ضبطها من إعدادات المدير.'}</div>`;
  ['splashContact','loginContact'].forEach(id => { const el=document.getElementById(id); if(el) el.innerHTML=body; });
}
function applyWelcomeLanguage(){
  const lang = getWelcomeLanguage();
  const english = lang === 'en';
  const splashBrand = document.getElementById('splashBrand');
  const splashTag = document.getElementById('splashTag');
  const loginTag = document.querySelector('.login-hero .tag');
  const loginNotice = document.getElementById('loginNotice');
  const splashLang = document.getElementById('splashLangBtn');
  const loginLang = document.getElementById('loginLangBtn');
  if(splashBrand) splashBrand.textContent = english ? (state.settings.storeName || 'Alashry Restaurant & Cafe') : (state.settings.storeName || 'مطعم وكافيه العشري');
  if(splashTag) splashTag.textContent = english ? 'Restaurant & Cafe Management System' : 'نظام إدارة المطعم والكافيه';
  if(loginTag) loginTag.textContent = english ? 'Restaurant & Cafe Management System' : 'نظام إدارة المطعم والكافيه';
  if(loginNotice) loginNotice.textContent = english ? 'Welcome to Alashry Restaurant & Cafe' : 'اهلا بيك في مطعم وكافيه العشري';
  [splashLang,loginLang].forEach(btn => { if(btn) btn.textContent = english ? 'العربية' : 'English'; });
  ['splashContactBtn','loginContactBtn'].forEach(id => { const btn=document.getElementById(id); if(btn) btn.textContent = english ? 'Contact details' : 'بيانات الاتصال'; });
  updateWelcomeContact();
}
function toggleWelcomeContact(){
  ['splashContact','loginContact'].forEach(id => document.getElementById(id)?.classList.toggle('is-visible'));
}
function toggleWelcomeLanguage(){
  const next = getWelcomeLanguage() === 'en' ? 'ar' : 'en';
  try{ localStorage.setItem('matgarWelcomeLanguage', next); }catch(_e){}
  applyWelcomeLanguage();
}
const PLATFORM_TRANSLATIONS = {
  'نقطة البيع':'Point of Sale','اختر المنيو وأتمم الفاتورة من شاشة واحدة':'Select products and complete the invoice from one screen',
  'إنشاء الفواتير وإتمام البيع بسرعة':'Create invoices and complete sales quickly','وردية غير مفتوحة':'Shift not open','جارٍ فحص الاتصال...':'Checking connection...',
  'طلبات معلقة':'Parked orders','↻ زامن دلوقتي':'↻ Sync now','مبيعات بانتظار المزامنة: 0':'Sales waiting to sync: 0','لم تتم المزامنة بعد':'Not synced yet','إخفاء الإشعار':'Hide notification',
  'ابحث بالاسم أو الباركود':'Search by name or barcode','ابحث عن طلب بالاسم أو الباركود':'Search orders by name or barcode','ابحث عن صنف في المنيو':'Search products in the menu','ابحث عن العميل بالتليفون أو الاسم':'Search customers by phone or name','اسم الطاولة الجديدة':'New table name','نوع الطلب':'Order type','صالة':'Dine-in','سفري':'Takeaway','توصيل':'Delivery','استلام':'Pickup',
  'رقم الطاولة / العميل':'Table / customer reference','مثال: طاولة 4 أو اسم العميل':'Example: Table 4 or customer name','ملاحظات الطلب':'Order notes','بدون بصل، إضافات، ملاحظات للمطبخ...':'No onions, extras, kitchen notes...',
  'مخزون المكونات والحركات':'Inventory & movements','تابع مخزون المكونات وسجل التوريد والهالك والتسويات':'Track quantities and record additions and shortages','حركة المكونات':'Inventory movement','+ تسجيل حركة':'+ Record movement','آخر حركات المخزون':'Recent inventory changes',
  'إدارة المنيو':'Product management','أنشئ منيو المطعم والكافيه وأدر الأصناف والأسعار والإضافات':'Add, edit, and import hundreds of items at once','ابحث في المنيو':'Search for a product','+ إضافة صنف للمنيو':'+ Add new product',
  'استيراد قائمة المنيو Excel / CSV':'Import Excel / CSV','نموذج الملف':'Template','تصدير قائمة المنيو':'Save products to phone','🗑️ المحذوفات':'🗑️ Deleted',
  'تحليلات المطعم والكافيه':'Reports & analytics','تابع المبيعات والأصناف الأكثر طلبًا وأداء التشغيل':'Review sales, expenses, and store status','لوحة الإدارة · الأداء التشغيلي':'Management dashboard · operations','نظرة واضحة على المتجر':'Clear view of your store',
  'الأداء مستقر':'Performance is stable','ملخص الفترة الحالية':'Current period summary','اليوم':'Today','آخر 7 أيام':'Last 7 days','آخر 30 يوم':'Last 30 days','الكل':'All',
  'الأكثر طلبًا':'Top sellers','سجل الفواتير':'Invoice history','المصروفات':'Expenses','+ إضافة مصروف':'+ Add expense','المكونات التي تحتاج توريدًا':'Current stock shortages',
  'إجمالي السلة':'Cart total','تعليق':'Hold','إتمام الدفع':'Complete payment','الكاشير':'Cashier','المخزون':'Inventory','التقارير':'Reports',
  'تسجيل الدخول':'Sign in','ادخل بيانات حسابك للمتابعة':'Enter your account details to continue','دخول':'Sign in','اسم المستخدم':'Username','كلمة المرور':'Password',
  // د-12: ترجمة التنقل والعناوين — كانت ناقصة/مكسورة بالإنجليزية.
  'نظرة عامة':'Overview','المخزون':'Inventory','المنيو':'Menu','المطبخ':'Kitchen','الطاولات':'Tables','العملاء':'Customers','التقارير':'Reports',
  'حال المحل الآن في نظرة سريعة':'Your store at a glance','استقبال طلبات الصالة والسفري والتوصيل والاستلام':'Dine-in, takeaway, delivery and pickup orders',
  'متابعة الكميات والإضافات والنواقص':'Track quantities, additions and shortages','إضافة وتعديل واستيراد أصناف المطعم والكافيه':'Add, edit and import restaurant and café items',
  'طلبات الصالة والتوصيل المفتوحة — كل طلب بطاقة بمرحلته، والأقدم أولًا':'Open dine-in and delivery orders — one card per order, oldest first',
  'متابعة إشغال طاولات الصالة':'Track dining-room table occupancy','قراءة أداء المطعم والمبيعات':'Read restaurant and sales performance',
  'بحث بالتليفون وسجل طلبات كل عميل':'Search by phone and view each customer’s order history',
  'دخول إلى المنصة':'Sign in to the platform','اهلا بيك في مطعم وكافيه العشري':'Welcome to the restaurant & café','بيانات الاتصال':'Contact details','لون الواجهة:':'Interface color:',
  'نظام إدارة المطعم والكافيه':'Restaurant & café management system','نسيت كلمة المرور؟':'Forgot your password?','اكتب اسم المستخدم':'Enter your username','اكتب كلمة المرور':'Enter your password',
  '⚙':'⚙','مزامنة الآن':'Sync now','فتح مركز المزامنة':'Open sync center','مظهر المنصة':'Appearance','حفظ':'Save','إلغاء':'Cancel','إغلاق':'Close'
};
// ترجمة النصوص الثابتة. بلا وسيط: الصفحة كلها (تبديل اللغة والتهيئة).
// بوسيط: نطاق واحد فقط (الشاشة الظاهرة بعد إعادة رسمها) — مسح TreeWalker
// على الصفحة كلها عند كل رسم كان عملًا مهدورًا، وفي العربية لا حاجة لأي
// مسح أصلًا لأن النصوص المرسومة عربية كما هي.
function applyPlatformLanguage(rootEl){
  const english = getWelcomeLanguage() === 'en';
  const root = document.documentElement;
  root.lang = english ? 'en' : 'ar';
  root.dir = english ? 'ltr' : 'rtl';
  const app = document.getElementById('app');
  if(app) app.dir = english ? 'ltr' : 'rtl';
  const btn = document.getElementById('platformLangBtn');
  if(btn) btn.textContent = english ? 'العربية' : 'EN';
  if(rootEl && !english) return;
  const scope = rootEl || document.body;
  if(!scope) return;
  const map = english ? PLATFORM_TRANSLATIONS : Object.fromEntries(Object.entries(PLATFORM_TRANSLATIONS).map(([ar,en]) => [en,ar]));
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
  const nodes=[];
  while(walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(node => {
    const value = node.nodeValue.trim();
    // ت-17: الترجمة مقصورة على عناصر ثابتة موسومة data-i18n — اسم
    // صنف/عميل مطابق لنص ثابت (مثل «توصيل») لا يُترجم أبدًا.
    if(!value || !map[value] || node.parentElement?.closest('script,style')) return;
    if(!node.parentElement?.closest('[data-i18n]')) return;
    node.nodeValue = node.nodeValue.replace(value, map[value]);
  });
  scope.querySelectorAll('[data-i18n][placeholder]').forEach(el => {
    const translated = map[el.getAttribute('placeholder')];
    if(translated) el.setAttribute('placeholder', translated);
  });
}
document.getElementById('splashLangBtn')?.addEventListener('click', toggleWelcomeLanguage);
document.getElementById('loginLangBtn')?.addEventListener('click', toggleWelcomeLanguage);
document.getElementById('splashContactBtn')?.addEventListener('click', toggleWelcomeContact);
document.getElementById('loginContactBtn')?.addEventListener('click', toggleWelcomeContact);
document.getElementById('platformLangBtn')?.addEventListener('click', () => { toggleWelcomeLanguage(); applyPlatformLanguage(); });
function renderStartupNotice(){
  const box = document.getElementById('startupNotice');
  if(!box) return;
  const body = box.querySelector('.startup-notice-body');
  const notice = String(state.settings?.startupNotice || state.settings?.announcement || state.settings?.notification || state.settings?.notice || '').trim();
  if(!notice || !currentUser){
    box.classList.remove('is-visible');
    if(body) body.textContent = '';
    return;
  }
  if(body) body.textContent = notice;
  box.classList.add('is-visible');
}
document.getElementById('startupNotice')?.querySelector('.startup-notice-close')?.addEventListener('click', () => {
  document.getElementById('startupNotice')?.classList.remove('is-visible');
});
function renderAll(){
  perfStart('renderAll');
  updateBranding();
  updateShiftBadge();
  // الشاشة الظاهرة فقط: رسم الشاشات الست كلها عند كل لقطة لحظية وكل بيع
  // كان يحرق وقت المعالج في DOM لا يراه أحد. الباقي يُرسم عند فتحه من
  // شريط التنقل، والشارات الظاهرة (الوردية) تُحدَّث هنا دائمًا.
  const view = activeView();
  renderView(view);
  applyPlatformLanguage(document.getElementById('view-' + view));
  const modalBack = document.getElementById('modalBack');
  if(modalBack?.classList.contains('open')) applyPlatformLanguage(modalBack);
  updateHealthBadge();
  perfEnd('renderAll');
}
function continueAfter(ms){ return new Promise(resolve => setTimeout(resolve, ms)); }
/* استعادة جلسة Firebase عند إعادة فتح الصفحة: Persistence.LOCAL تحفظ
   مستخدم Auth، لكن التطبيق كان يعرض شاشة الدخول دائمًا. هنا ننتظر
   أول حالة Auth (بمهلة 2.5 ثانية)، وإن وُجد مستخدم نقرأ سجله مباشرة
   (مسموح لصاحبه نفسه بالقواعد) ونتحقق من تفعيله قبل الدخول التلقائي.
   سجل مفقود أو موقوف → تسجيل خروج وعرض شاشة الدخول؛ تعذّر القراءة
   (بلا إنترنت) → شاشة الدخول كالمعتاد مع مسار الدخول دون إنترنت. */
async function tryRestoreAuthSession(){
  if(!auth) return false;
  try{
    // أول استدعاء لـ onAuthStateChanged يحمل الحالة الحالية (مستخدم
    // أو لا شيء) — انتظار 2.5 ثانية كاملة لمستخدم غير مسجل كان
    // يترك الشاشة فارغة عند كل فتح؛ المهلة الآن احتياط فقط إن لم
    // يُستدعَ الحدث أبدًا.
    const user = await new Promise(resolve => {
      const unsub = auth.onAuthStateChanged(u => { try{ unsub(); }catch(_e){} resolve(u || null); });
      setTimeout(() => { try{ unsub(); }catch(_e){} resolve(auth.currentUser || null); }, 2500);
    });
    if(!user) return false;
    const lastSignIn = Date.parse(user.metadata?.lastSignInTime || '');
    // الحكم: أحدث نشاط أونلاين حقيقي (ختم الدخول الناجح) أو آخر
    // دخول بكلمة مرور — أيهما أحدث. بلا ختم ولا تاريخ صالح نطرد.
    const lastActivity = Math.max(Number.isFinite(lastSignIn) ? lastSignIn : 0, lastOnlineUseMs());
    if(!lastActivity || Date.now() - lastActivity > OFFLINE_SESSION_TTL_MS){
      try{ await auth.signOut(); }catch(_e){}
      return false;
    }
    // قراءة سجل المستخدم وتحميل بيانات المحل بمهلة: بلا مهلة كان
    // أي تعليق في الشبكة أو Firestore يبقي شاشة الفتح فارغة للأبد
    // (لا دخول ولا تطبيق)؛ عند المهلة نعرض شاشة الدخول كالمعتاد.
    const snap = await MatgarUtils.withTimeout(
      MatgarCollections.collection('users').doc(String(user.uid)).get(),
      5000, 'انتهت مهلة قراءة سجل المستخدم');
    if(!snap.exists){
      try{ await auth.signOut(); }catch(_e){}
      return false;
    }
    const record = { id: snap.id, ...snap.data() };
    if(!isActiveUser(record)){
      try{ await auth.signOut(); }catch(_e){}
      return false;
    }
    // دفعة 3 (4): قرار الدور يُفحص هنا أيضًا — سجل بلا دور كان
    // يُستعاد فيدخل متجرًا فارغًا بلا صلاحيات.
    if(MatgarUtils.loginRecordDecision(record, record.username) === 'role-missing'){
      try{ await auth.signOut(); }catch(_e){}
      return false;
    }
    currentUser = withNormalizedRole(record);
    await MatgarUtils.withTimeout(loadAll(), 10000, 'انتهت مهلة تحميل بيانات المحل');
    const fresh = MatgarUtils.findById(state.users, record.id);
    if(fresh && !isActiveUser(fresh)){
      currentUser = null;
      try{ await auth.signOut(); }catch(_e){}
      return false;
    }
    currentUser = withNormalizedRole(fresh || record);
    currentUserFromOfflineSession = false; // استعادة جلسة أونلاين — لا إعادة تحقق
    showApp();
    return true;
  }catch(_e){ currentUser = null; return false; }
}
(async function init(){
  // حارس أخير لشاشة البداية: أي رمية قبل ظهور شاشة (دخول/تطبيق)
  // كانت تُبقي «جارٍ فتح المنصة…» للأبد بلا أي زر — عُلّقت حيًا
  // 6+ دقائق بعد إعادة تحميل. المؤقت يُجبر شاشة الدخول إن لم تظهر
  // أي شاشة خلال 20 ثانية (أطول من أسوأ استعادة مقيدة بالمهل:
  // 2.5 + 5 + 10 ثوانٍ)، وإن أكملت الاستعادة بعده فـ showApp يفوز
  // ويستبدل شاشة الدخول. وtry/catch يضمنان الوصول للدخول لا للفراغ.
  const splashFailsafe = setTimeout(() => {
    try{
      const appVisible = document.getElementById('app')?.style.display !== 'none';
      const loginVisible = document.getElementById('loginScreen')?.style.display !== 'none';
      if(!appVisible && !loginVisible) showLoginScreen();
    }catch(_e){}
  }, 20000);
  try{
    document.getElementById('todayDate').textContent = todayStr();
    // لا نقرأ مستندات Firestore المحمية قبل تسجيل الدخول.
    // القراءة المبكرة كانت تُرجع permission-denied من Rules، فيحوّل التطبيق
    // الخطأ الطبيعي قبل المصادقة إلى تحذير "الحفظ المحلي مؤقت فقط" ويظل هذا
    // الوضع عالقًا حتى بعد نجاح تسجيل الدخول.
    // يتم تحميل بيانات المتجر بعد نجاح Firebase Authentication داخل مسار الدخول.
    // القراءتان المبكرتان بالتوازي (كانتا متتاليتين: حتى 1.8 ثانية قبل
    // إخفاء شاشة البداية). وشاشة البداية تبقى ظاهرة أثناء استعادة
    // الجلسة — إخفاؤها قبلها كان يترك الصفحة فارغة (علامة مائية فقط)
    // حتى يقرر الاسترداد، وبلا مهلة كان التعليق فيها للأبد.
    await Promise.all([
      Promise.race([loadAuthAliases(), continueAfter(900)]),
      Promise.race([loadLocalUsersForLogin(), continueAfter(900)])
    ]);
    updateBranding();
    applyWelcomeLanguage();
    applyPlatformLanguage();
    if(await tryRestoreAuthSession()) return;
    showLoginScreen();
    if(!storageOK) toast('تنبيه: المتصفح ده مش بيدعم الحفظ الدائم، البيانات هتُحفظ لهذه الجلسة فقط');
  }catch(e){
    console.error('init failed', e);
    try{ showLoginScreen(); }catch(_e){}
  }finally{
    clearTimeout(splashFailsafe);
  }
})();

export function setSaleInProgress(value){ saleInProgress = value; }
export function setOfflineSyncInProgress(value){ offlineSyncInProgress = value; }
export function setActiveOfflineOperationId(value){ activeOfflineOperationId = value; }

// لقطة تكلفة وقت البيع محليًا (المرحلة 3-3): المدير فقط —
// التكلفة سرية فلا يعرفها كود الكاشير أبدًا (اختبار secret-cost
// يفرض غياب productCosts من cashier.js)؛ الكاشير يستدعي هذه
// الدالة فقط. تُحفظ في saleCosts (مدير فقط) لا على سطور الفاتورة.
async function recordLocalSaleCostSnapshot(sale){
  if(!sale || currentUser?.role !== 'admin') return;
  const costById = Object.fromEntries((state.productCosts || [])
    .map(entry => [String(entry.id), Math.max(0, Number(entry.buyPrice) || 0)]));
  const costLines = (sale.items || []).map(item => {
    const unitCost = MatgarUtils.saleLineUnitCost(item, costById);
    return { productId: item.productId, qty: item.qty, unitCost, lineCost: MatgarUtils.roundMoney(unitCost * item.qty) };
  });
  state.saleCosts = [{
    id: sale.id, saleId: sale.id, invoiceNo: sale.invoiceNo, soldAtMs: sale.date,
    totalCost: MatgarUtils.roundMoney(costLines.reduce((sum, line) => sum + line.lineCost, 0)),
    lines: costLines, byUserId: currentUser.id, createdAt: sale.date
  }, ...(state.saleCosts || [])];
  await save('saleCosts');
}

export { state, save, currentUser, db, debounce, money, esc, fmtDateShort, safeLogoSrc, saleItemName, saleItemPrice, saleItemLabel, findProduct, activeProducts, searchProducts, scheduleRender, logAudit, uid, createClientOperationId, requireCloudForSensitiveWrite, isOfflineSessionUser, revalidateOfflineSessionRole, dispatchOfflineQueueChanged, markCloudSyncSuccess, recordHealthError, recordHealthSuccess, updateShiftBadge, currentOpenShift, refreshOwnShifts, COLLECTIONS_BACKEND_ENABLED, storageMode, saleInProgress, offlineSyncInProgress, activeOfflineOperationId, applyPlatformLanguage, availableServingsFor, confirmInApp, promptInApp, recordLocalSaleCostSnapshot };
