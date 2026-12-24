// عيب نافذة «إتمام عملية البيع» (لقطة أبو 2026-12-24):
// حقل «الطاولة / العميل» فيه placeholder «اسم العميل المستلم»
// واسم العميل «محمد محمود» مكرر في قسم «العميل والتوصيل» تحته،
// وسطر تلميح نوع الطلب مكرر مرتين حرفيًا.
// السبب: حقل مرجع واحد بمعنيين (طاولة للصالة / اسم عميل لغيرها)،
// وsyncReferenceField كانت تكتب نفس meta.hint في تلميحين.
// الإصلاح: المرجع طاولة فقط ويُخفى لغير الصالة، والاسم مرة
// واحدة في حقل اسم العميل، وتلميح واحد لكل نوع.
// منهج: تحميل shared-utils + cashier.js الحقيقيين في vm على
// DOM وهمي، واستدعاء الدالتين الحقيقيتين ببيانات كاشير قديمة.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

function makeEl(tag = 'div') {
  const el = {
    tagName: String(tag).toUpperCase(),
    children: [], style: {}, dataset: {},
    _value: '', textContent: '', innerHTML: '',
    readOnly: false, placeholder: '', disabled: false, checked: false,
    classList: { add() {}, remove() {}, contains() { return false; }, toggle() { return false; } },
    addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true; },
    click() {}, focus() {}, blur() {},
    setAttribute() {}, getAttribute() { return null; }, removeAttribute() {},
    appendChild(c) { this.children.push(c); return c; },
    querySelector() { return null; }, querySelectorAll() { return []; },
    closest() { return null; }
  };
  Object.defineProperty(el, 'value', {
    get() { return el._value; },
    set(v) { el._value = v === null || v === undefined ? '' : String(v); }
  });
  return el;
}

function loadCashier() {
  const elements = new Map();
  const documentStub = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl(id.includes('Type') || id.includes('Zone') ? 'select' : 'input'));
      return elements.get(id);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) { return makeEl(tag); },
    addEventListener() {},
    body: makeEl('body')
  };
  const ctx = {
    window: {}, console, TextEncoder,
    document: documentStub,
    navigator: { onLine: true },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    // بدائل الأسماء المستوردة من app.js (تُستخدم داخل الدوال
    // فقط، لكن تحميل الوحدة يصل لبعضها في المستمعات العليا).
    state: { settings: {}, products: [], deletedProducts: [], users: [], sales: [], expenses: [], shifts: [] },
    save: async () => true, currentUser: null,
    debounce: (fn) => fn, money: (n) => String(n ?? ''), esc: (v) => String(v ?? ''),
    fmtDateShort: () => '', safeLogoSrc: () => '', saleItemPrice: () => 0,
    saleItemLabel: (i) => String(i?.name || ''), findProduct: () => null,
    activeProducts: () => [], searchProducts: () => [], scheduleRender: () => {},
    logAudit: async () => true, uid: () => 'test-id', createClientOperationId: () => 'op-1',
    requireCloudForSensitiveWrite: async () => true, syncDirtyLocalData: async () => true,
    dispatchOfflineQueueChanged: () => {}, markCloudSyncSuccess: () => {},
    recordHealthError: () => {}, updateShiftBadge: () => {}, currentOpenShift: () => null,
    refreshOwnShifts: async () => true, COLLECTIONS_BACKEND_ENABLED: false, storageMode: 'local',
    saleInProgress: false, offlineSyncInProgress: false, activeOfflineOperationId: null,
    applyPlatformLanguage: () => {}, availableServingsFor: () => 0,
    confirmInApp: async () => true, promptInApp: async () => '',
    setSaleInProgress: () => {}, setOfflineSyncInProgress: () => {}, setActiveOfflineOperationId: () => {}
  };
  ctx.window.document = documentStub;
  ctx.window.addEventListener = () => {};
  ctx.window.removeEventListener = () => {};
  ctx.window.dispatchEvent = () => true;
  ctx.window.location = { href: '', reload() {} };
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  ctx.MatgarUtils = ctx.window.MatgarUtils;
  const strip = (src) => src
    .replace(/^import[\s\S]*?from\s+'[^']+';$/m, '')
    .replace(/^export\s*\{[^}]*\};?$/gm, '')
    .replace(/^export\s+(function|const|let|class)/gm, '$1');
  vm.runInContext(
    strip(read('src/cashier.js'))
    + '\n;globalThis.__cashierTest = { readRestaurantOrder, syncReferenceField };',
    ctx, { filename: 'src/cashier.js' });
  const $ = (id) => documentStub.getElementById(id);
  return { ctx, $, els: elements };
}

// بيانات قديمة كما في اللقطة: استلام، الاسم كُتب في حقل
// المرجع قديمًا وفي حقل العميل معًا، وملاحظة قديمة.
function seedPickup(p) {
  p.$('payOrderType').value = 'pickup';
  p.$('orderType').value = 'pickup';
  p.$('payOrderReference').value = 'محمد محمود';
  p.$('orderReference').value = 'محمد محمود';
  p.$('payCustomerName').value = 'محمد محمود';
  p.$('customerName').value = 'محمد محمود';
  p.$('payCustomerPhone').value = '01000000000';
  p.$('payOrderNote').value = 'بدون بصل';
  p.$('orderNote').value = 'بدون بصل';
}

test('الاستلام: المرجع يُفرغ والاسم مرة واحدة في حقل العميل فقط', () => {
  const p = loadCashier();
  seedPickup(p);
  const order = p.ctx.__cashierTest.readRestaurantOrder();
  assert.equal(order.orderType, 'pickup');
  assert.equal(order.reference, '', 'مرجع الاستلام ليس طاولة — يُفرغ');
  assert.equal(order.customerName, 'محمد محمود', 'الاسم يبقى مرة واحدة من حقل العميل');
  assert.equal(order.note, 'بدون بصل', 'الملاحظة مرة واحدة');
});

test('الاستلام باسم في المرجع فقط (بيانات قديمة): يُرقّى لاسم العميل ولا يضيع', () => {
  const p = loadCashier();
  p.$('payOrderType').value = 'pickup';
  p.$('orderType').value = 'pickup';
  p.$('payOrderReference').value = 'محمد محمود';
  p.$('payCustomerName').value = '';
  const order = p.ctx.__cashierTest.readRestaurantOrder();
  assert.equal(order.reference, '');
  assert.equal(order.customerName, 'محمد محمود', 'اسم قديم من المرجع يُحفظ كاسم عميل');
});

test('الصالة: المرجع طاولة كما هو، والاسم اختياري مستقل', () => {
  const p = loadCashier();
  p.$('payOrderType').value = 'dine_in';
  p.$('orderType').value = 'dine_in';
  p.$('payOrderReference').value = 'طاولة 3';
  p.$('payCustomerName').value = 'محمد محمود';
  const order = p.ctx.__cashierTest.readRestaurantOrder();
  assert.equal(order.reference, 'طاولة 3');
  assert.equal(order.customerName, 'محمد محمود');
});

test('تغيير النوع لاستلام يخفي خانة الطاولة وينقل اسمها القديم لحقل العميل', () => {
  const p = loadCashier();
  // صالة أولًا بطاولة 3
  p.$('orderType').value = 'dine_in';
  p.$('orderReference').value = 'طاولة 3';
  p.ctx.__cashierTest.syncReferenceField('');
  assert.equal(p.$('referenceField').style.display, '');
  assert.equal(p.$('orderReferenceHint').textContent.includes('طاولة 3'), true);
  // ثم استلام باسم قديم في المرجع وحقل عميل فارغ
  p.$('orderType').value = 'pickup';
  p.$('orderReference').value = 'محمد محمود';
  p.$('customerName').value = '';
  p.ctx.__cashierTest.syncReferenceField('');
  assert.equal(p.$('referenceField').style.display, 'none', 'خانة الطاولة مخفية لغير الصالة');
  assert.equal(p.$('orderReference').value, '', 'المرجع يُفرغ');
  assert.equal(p.$('customerName').value, 'محمد محمود', 'الاسم انتقل لحقله الوحيد');
  assert.equal(p.$('orderReferenceHint').textContent, '', 'لا تلميح ثانٍ مكرر');
  assert.equal(p.$('orderTypeHint').textContent, 'طلب محجوز — العميل ييجي يستلمه، واسم المستلم إجباري', 'تلميح النوع مرة واحدة');
});

test('التوصيل والسفري: لا خانة طاولة ولا تلميح مكرر، والاسم في مكانه', () => {
  const p = loadCashier();
  for (const type of ['delivery', 'takeaway']) {
    p.$('payOrderType').value = type;
    p.$('payOrderReference').value = 'محمد محمود';
    p.$('payCustomerName').value = type === 'delivery' ? 'محمد محمود' : '';
    p.ctx.__cashierTest.syncReferenceField('pay');
    assert.equal(p.$('payReferenceField').style.display, 'none', `خانة الطاولة مخفية لـ ${type}`);
    assert.equal(p.$('payReferenceHint').textContent, '', `لا تلميح مكرر لـ ${type}`);
    const order = p.ctx.__cashierTest.readRestaurantOrder();
    assert.equal(order.reference, '');
  }
});

test('نصوص الواجهة: لا «الطاولة / العميل» ولا placeholder اسم عميل في خانة طاولة', () => {
  const cashier = read('src/cashier.js');
  const indexHtml = read('index.html');
  assert.equal(cashier.includes('الطاولة / العميل'), false);
  assert.equal(indexHtml.includes('الطاولة / العميل'), false);
  assert.equal(cashier.includes("اسم العميل المستلم'\n"), false, 'لا placeholder اسم في خانة المرجع');
  assert.match(indexHtml, /<label for="orderReference">الطاولة<\/label>/);
  assert.match(cashier, /<label for="payOrderReference">الطاولة<\/label>/);
  assert.match(cashier, /id="payReferenceField"/);
  assert.match(indexHtml, /id="referenceField"/);
});

test('الإيصال الحراري: مرجع غير الصالة لا يُطبع — الاسم مرة واحدة', () => {
  const thermal = read('src/thermal-print.js');
  assert.match(thermal, /orderType === 'dine_in' && sale\.restaurantOrder\?\.reference/);
  const ctx = { window: {}, console };
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  ctx.window.MatgarUtils = ctx.window.MatgarUtils;
  // تذكرة مطبخ لاستلام قديم مرجعه اسم: التسمية من اسم العميل فقط.
  const label = ctx.window.MatgarUtils.orderLabelForSale(
    { restaurantOrder: { orderType: 'pickup', reference: 'محمد محمود' }, customerName: 'محمد محمود' });
  assert.equal(label, 'استلام · محمد محمود');
});
