/* اختبارات المرحلة 4 (محلي فقط): دخول manager1، مرتجع أمس النقدي
   وسقف 500 في الإغلاق، عدّادات عميل نصية، حذف عميل (أرشفة)،
   ودفتر الخزينة/الآجل (خزينة + مورّدون + عملاء + أثر استلام الشراء).
   كل اختبار سلوكي يفشل قبل الإصلاح وينجح بعده، على بيانات قديمة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function loadUtils() {
  const sandbox = { window: {}, console };
  sandbox.globalThis = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(read('src/shared-utils.js'), sandbox);
  return sandbox.window.MatgarUtils;
}

/* ---------- الدخول: اتحاد البريدات لا أول فائز ---------- */

test('دخول 4-1: بريد محفوظ قديم خاطئ لا يحجب المشتق ولا admin2@', () => {
  const U = loadUtils();
  const candidates = U.loginEmailCandidates('manager1', null, 'manager1@matgar-elashry.app', '');
  assert.ok(candidates.includes('manager1@matgar-elashry.app'));
  assert.ok(candidates.includes('admin2@matgar-elashry.app'));
  // بريد موثوق من السجل يبقى مرشحًا أيضًا لا بديلًا وحيدًا.
  const withKnown = U.loginEmailCandidates('manager1', 'old@matgar-elashry.app', '', '');
  assert.ok(withKnown.includes('old@matgar-elashry.app'));
  assert.ok(withKnown.includes('manager1@matgar-elashry.app'));
  assert.ok(withKnown.includes('admin2@matgar-elashry.app'));
  // مستخدم عادي: المشتق وحده، بلا admin2@.
  assert.deepEqual(plain(U.loginEmailCandidates('cashier1', null, '', '')), ['cashier1@matgar-elashry.app']);
  // بريد مكتوب صراحةً يبقى أولًا والمشتق معه.
  const typed = U.loginEmailCandidates('someone@example.com', null, '', '');
  assert.equal(typed[0], 'someone@example.com');
});

test('دخول 4-2: رسائل مميزة للتعطيل وانقطاع الشبكة وغياب التهيئة، لا «كلمة المرور غلط»', () => {
  const U = loadUtils();
  assert.match(U.loginFailureMessage({ code: 'auth/user-disabled' }), /معطّل/);
  assert.match(U.loginFailureMessage({ code: 'auth/network-request-failed' }), /اتصال|إنترنت/);
  assert.match(U.loginFailureMessage({ code: 'auth/too-many-requests' }), /محاولات|انتظر/);
  assert.match(U.loginFailureMessage(new Error('no-auth')), /تهيئة/);
  assert.match(U.loginFailureMessage({ code: 'auth/wrong-password' }), /اسم المستخدم أو كلمة المرور غير صحيحة/);
  assert.match(U.loginFailureMessage({ code: 'auth/user-record-missing' }), /محذوف من سجل المتجر/);
  assert.match(U.loginFailureMessage({ code: 'auth/user-inactive' }), /موقوف/);
  assert.match(U.loginFailureMessage({ code: 'auth/record-check-failed' }), /تعذر التحقق/);
});

/* ---------- مرتجع أمس النقدي + سقف 500 في الإغلاق ---------- */

const shift = { id: 'sh-today', openingCash: 500, openedAt: 1000, closedAt: 2000 };
const todaySale = { id: 's1', shiftId: 'sh-today', total: 300, paymentMethod: 'نقدي', returned: false, date: 1500 };
const yesterdaySale = { id: 's0', shiftId: 'sh-old', total: 200, paymentMethod: 'نقدي', returned: true, date: 500 };

test('إغلاق 4-3: مرتجع أمس نقدًا يُخصم من المتوقع (كان يظهر عجزًا وهميًا)', () => {
  const U = loadUtils();
  const adjustments = [{
    id: 's0_return', saleId: 's0', invoiceNo: 100, originalShiftId: 'sh-old',
    total: 200, cash: 200, card: 0, wallet: 0, createdAt: 1500, date: 1500
  }];
  const summary = U.shiftCashSummary(shift, [todaySale, yesterdaySale], [], 2000, [], adjustments, false);
  assert.equal(summary.cashSales, 300);
  assert.equal(summary.cashReturnsOtherShift, 200);
  // 500 افتتاحي + 300 مبيعات − 200 مرتجع أمس = 600 لا 800.
  assert.equal(summary.expectedCash, 600);
});

test('إغلاق 4-4: مرتجع فاتورة الوردية نفسها لا يُخصم مرتين', () => {
  const U = loadUtils();
  const ownSale = { id: 's2', shiftId: 'sh-today', total: 100, paymentMethod: 'نقدي', returned: true, date: 1500 };
  const adjustments = [{
    id: 's2_return', saleId: 's2', invoiceNo: 101, originalShiftId: 'sh-today',
    total: 100, cash: 100, card: 0, wallet: 0, createdAt: 1600, date: 1600
  }];
  const summary = U.shiftCashSummary(shift, [todaySale, ownSale], [], 2000, [], adjustments, false);
  assert.equal(summary.cashSales, 300);
  assert.equal(summary.cashReturnsOtherShift, 0);
  assert.equal(summary.expectedCash, 800);
});

test('إغلاق 4-5: قيد مردود بلا وردية أصلية يُخصم، وقصّ 500 يُعلَن في ملخص الإغلاق', () => {
  const U = loadUtils();
  const noShift = [{
    id: 'sx_return', saleId: 'sx', invoiceNo: 99, originalShiftId: '',
    total: 50, cash: 50, card: 0, wallet: 0, createdAt: 1500, date: 1500
  }];
  const summary = U.shiftCloseSummary(shift, [todaySale], [], 750, 2000, [], noShift, true);
  assert.equal(summary.cashReturnsOtherShift, 50);
  assert.equal(summary.expectedCash, 750);
  assert.equal(summary.returnAdjustmentsTruncated, true);
  // قيد خارج نافذة الوردية لا يُخصم.
  const outside = [{ ...noShift[0], createdAt: 500, date: 500 }];
  assert.equal(U.shiftCashSummary(shift, [todaySale], [], 2000, [], outside, false).cashReturnsOtherShift, 0);
});

/* ---------- عدّادات عميل نصية ---------- */

test('عميل 4-6: عدّاد نصي/عربي يُقرأ بقيمته لا يُصفَّر', () => {
  const U = loadUtils();
  assert.deepEqual(plain(U.customerCounterBase({ ordersCount: '٣', totalSpent: '٣٥٥' })), { ordersCount: 3, totalSpent: 355 });
  assert.deepEqual(plain(U.customerCounterBase({ ordersCount: '3', totalSpent: '355.5' })), { ordersCount: 3, totalSpent: 355.5 });
  assert.deepEqual(plain(U.customerCounterBase({ ordersCount: 2.5, totalSpent: -10 })), { ordersCount: 2, totalSpent: 0 });
  assert.deepEqual(plain(U.customerCounterBase({})), { ordersCount: 0, totalSpent: 0 });
  assert.equal(U.customerCountersNeedHeal({ ordersCount: 3, totalSpent: 100 }), false);
  assert.equal(U.customerCountersNeedHeal({ ordersCount: '٣', totalSpent: 100 }), true);
  assert.equal(U.customerCountersNeedHeal({ ordersCount: 3, totalSpent: '١٠٠' }), true);
  assert.equal(U.customerCountersNeedHeal({ ordersCount: 2.5, totalSpent: 100 }), true);
});

/* ---------- دفتر الخزينة والآجل ---------- */

test('دفتر 4-7: أرصدة خزينة ومورّد وعميل من حركات مختلطة وقديمة', () => {
  const U = loadUtils();
  const moves = [
    { kind: 'treasury-in', amount: 1000, partyName: '' },
    { kind: 'treasury-out', amount: 250, partyName: '' },
    { kind: 'supplier-debt', amount: 500, partyName: 'المورد التجاري' },
    { kind: 'supplier-payment', amount: 200, partyName: 'المورد التجاري' },
    { kind: 'supplier-debt', amount: '١٠٠', partyName: 'مورد ثانٍ' },
    { kind: 'customer-debt', amount: 300, partyName: 'عميل آجل' },
    { kind: 'customer-payment', amount: 120, partyName: 'عميل آجل' },
    { kind: 'bogus-kind', amount: 9999, partyName: 'مجهول' },
    { kind: 'supplier-debt', amount: 'abc', partyName: 'مورد ثالث' }
  ];
  const balances = U.ledgerBalances(moves);
  assert.equal(balances.treasury, 750);
  assert.equal(balances.suppliers['المورد التجاري'], 300);
  assert.equal(balances.suppliers['مورد ثانٍ'], 100);
  assert.equal(balances.suppliers['مورد ثالث'] || 0, 0);
  assert.equal(balances.customers['عميل آجل'], 180);
  assert.equal(balances.totalSupplierDebt, 400);
  assert.equal(balances.totalCustomerDebt, 180);
});

test('دفتر 4-8: شكل حركة الدفتر الصالح والمرفوض', () => {
  const U = loadUtils();
  assert.equal(U.ledgerMoveProblem({ kind: 'supplier-payment', partyName: 'مورد', amount: 100 }), '');
  assert.ok(U.ledgerMoveProblem({ kind: 'supplier-payment', partyName: '', amount: 100 }));
  assert.ok(U.ledgerMoveProblem({ kind: 'supplier-payment', partyName: 'مورد', amount: 0 }));
  assert.ok(U.ledgerMoveProblem({ kind: 'supplier-payment', partyName: 'مورد', amount: -5 }));
  assert.ok(U.ledgerMoveProblem({ kind: 'nope', partyName: 'مورد', amount: 100 }));
  assert.equal(U.ledgerMoveProblem({ kind: 'treasury-in', partyName: '', amount: 50 }), '');
});

/* ---------- مستودع وهمي: أرشفة عميل + أثر استلام الشراء + شفاء العدّادات ---------- */

function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  function snapshot(ref) {
    const data = docs.get(ref.path);
    return { exists: data !== undefined, id: ref.id, ref, data: () => clone(data) };
  }
  function applySet(ref, data, options) {
    const previous = options?.merge ? (docs.get(ref.path) || {}) : {};
    const next = { ...clone(previous) };
    Object.entries(clone(data) || {}).forEach(([key, value]) => {
      if (value && value.__del) delete next[key];
      else next[key] = value;
    });
    docs.set(ref.path, next);
  }
  function refFor(pathName) {
    const ref = {
      id: pathName.split('/').at(-1), path: pathName,
      async get() { return snapshot(ref); },
      async set(data, options) { applySet(ref, data, options); },
      async update(data) { applySet(ref, data, { merge: true }); },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName) {
    let filters = [];
    let limitCount = Infinity;
    const query = {
      where(field, op, value) { filters.push([field, value]); return query; },
      orderBy() { return query; },
      limit(n) { limitCount = n; return query; },
      limitToLast() { return query; },
      async get() {
        const prefix = pathName + '/';
        const found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }))
          .filter(item => filters.every(([field, value]) => item.data[field] === value))
          .slice(0, limitCount)
          .map(item => ({ id: item.id, exists: true, data: () => clone(item.data) }));
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot() { return () => {}; }
    };
    return { ...query, doc(id) { return refFor(`${pathName}/${id}`); } };
  }
  const db = {
    collection(name) { return collectionFor(name); },
    batch() {
      const ops = [];
      return {
        set(ref, data, options) { ops.push(() => applySet(ref, data, options)); },
        update(ref, data) { ops.push(() => applySet(ref, data, { merge: true })); },
        delete(ref) { ops.push(() => docs.delete(ref.path)); },
        async commit() { ops.forEach(op => op()); }
      };
    },
    async runTransaction(callback) {
      const writes = [];
      const tx = {
        async get(ref) { return snapshot(ref); },
        set(ref, data, options) { writes.push(() => applySet(ref, data, options)); },
        update(ref, data) { writes.push(() => applySet(ref, data, { merge: true })); },
        delete(ref) { writes.push(() => docs.delete(ref.path)); }
      };
      const result = await callback(tx);
      writes.forEach(write => write());
      return result;
    }
  };
  const firebase = {
    firestore: Object.assign(() => db, {
      FieldValue: { serverTimestamp: () => ({ __ts: true }), delete: () => ({ __del: true }) },
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid } })
  };
  return {
    firebase,
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); },
    all(collection) {
      const prefix = `stores/main/${collection}/`;
      return [...docs.entries()]
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map(([key, data]) => ({ id: key.slice(prefix.length), ...clone(data) }));
    }
  };
}

function loadRepository(fake) {
  const ctx = {
    console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return ctx.MatgarCollections;
}

function seedStore(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'cashier1', role: 'cashier', active: true, activeShiftId: 'shift1' },
    'stores/main/users/admin1': { name: 'مدير', username: 'admin1', role: 'admin', active: true },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0, currency: 'ج.م' },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 1000 },
    'stores/main/products/cake': { name: 'كيك', qty: 10, sellPrice: 30, deleted: false, active: true, sizes: [], modifiers: [] },
    'stores/main/productCosts/cake': { buyPrice: 12 },
    'stores/main/shifts/shift1': { shiftNo: 1, status: 'open', openedAt: 1, openedById: 'cashier1', openingCash: 0, deleted: false, totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0 },
    ...extra
  };
}

function saleRequest(items, total, extra = {}) {
  return {
    cashierId: 'cashier1', cashierName: 'كاشير', shiftId: 'shift1',
    items, subtotal: total, discount: 0, tax: 0, total,
    paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: total }],
    cashReceived: total, received: total, walletBalance: 0,
    restaurantOrder: { orderType: 'takeaway', reference: '', note: '' },
    ...extra
  };
}

test('عميل 4-9: أرشفة العميل تُبقي سجله وفواتيره، والاستعادة تعيده', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/customers/01000000000': {
      name: 'عميل قديم', phone: '01000000000', address: '', ordersCount: 3,
      totalSpent: 355, lastSaleId: '', createdAt: 1, createdBy: 'admin1',
      updatedAt: 1, updatedBy: 'admin1'
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  await repo.archiveCustomer('01000000000');
  const archived = fake.get('customers', '01000000000');
  assert.ok(archived, 'السجل باقٍ بعد الأرشفة');
  assert.equal(archived.deleted, true);
  assert.equal(archived.ordersCount, 3);
  assert.equal(archived.totalSpent, 355);
  await repo.restoreCustomer('01000000000');
  assert.equal(fake.get('customers', '01000000000').deleted, false);
});

test('عميل 4-10: بيع لعميل بعدّادات نصية يحفظ تاريخه (٣ طلبات/٣٥٥) لا يصفّره', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/customers/01000000000': {
      name: 'عميل قديم', phone: '01000000000', address: '', ordersCount: '٣',
      totalSpent: '٣٥٥', lastSaleId: '', createdAt: 1, createdBy: 'cashier1',
      updatedAt: 1, updatedBy: 'cashier1'
    }
  }));
  const repo = loadRepository(fake);
  await repo.createSaleRequest(saleRequest(
    [{ productId: 'cake', qty: 3, size: '', modifiers: [], lineDiscount: 0 }],
    90,
    { customer: { name: 'عميل قديم', phone: '01000000000', address: '' } }
  ), 'op-legacy-counters');
  await repo.processSaleRequest('op-legacy-counters');
  const customer = fake.get('customers', '01000000000');
  assert.equal(customer.ordersCount, 4);
  assert.equal(customer.totalSpent, 445);
});

test('دفتر 4-11: استلام أمر شراء يسجّل دين مورّد بقيمة المستلم', async () => {
  const fake = makeFakeFirestore(seedStore({
    'stores/main/purchaseOrders/po1': {
      supplierName: 'المورد التجاري', status: 'sent', deleted: false,
      items: [{ productId: 'cake', name: 'كيك', qty: 10, receivedQty: 0, unitCost: 12 }],
      totalCost: 120
    }
  }), 'admin1');
  const repo = loadRepository(fake);
  const result = await repo.receivePurchaseOrder('po1', { cake: 4 });
  assert.equal(result.status, 'partial');
  const moves = fake.all('ledgerMoves');
  assert.equal(moves.length, 1);
  assert.equal(moves[0].kind, 'supplier-debt');
  assert.equal(moves[0].partyName, 'المورد التجاري');
  assert.equal(moves[0].amount, 48);
  assert.equal(moves[0].relatedId, 'po1');
  // استلام ثانٍ جزئي يضيف دينًا جديدًا بقيمته فقط، لا يضاعف الأول.
  await repo.receivePurchaseOrder('po1', { cake: 6 });
  const all = fake.all('ledgerMoves');
  assert.equal(all.length, 2);
  assert.equal(all.reduce((sum, m) => sum + m.amount, 0), 120);
});

test('دفتر 4-12: قواعد ledgerMoves موجودة — إنشاء مدير فقط، بلا تعديل/حذف', () => {
  const rules = read('firestore.rules');
  assert.match(rules, /match \/ledgerMoves\/\{moveId\}/);
  assert.match(rules, /function validLedgerMove/);
  assert.match(rules, /allow create: if isAdmin\(storeId\) && validLedgerMove/);
  assert.match(rules, /ledgerMoves[\s\S]{0,400}allow update, delete: if false/);
});

test('دخول 4-13: app.js يستخدم اتحاد البريدات ورسائل الدخول المميزة', () => {
  const app = read('src/app.js');
  assert.match(app, /loginEmailCandidates\(username, knownUser\)/);
  assert.ok(app.includes('MatgarUtils.loginEmailCandidates') || app.includes('loginEmailCandidates('));
  assert.match(app, /loginFailureMessage\(/);
});

test('دفتر 4-14: ربط واجهة الدفتر والأرشفة في app.js وindex.html', () => {
  const app = read('src/app.js');
  const html = read('index.html');
  assert.match(app, /renderLedgerCard\(\)/);
  assert.match(app, /createLedgerMove\(input\)/);
  assert.match(app, /archiveCustomer\(customer\?\.docId \|\| id\)/);
  assert.match(app, /restoreCustomer\(id\)/);
  assert.match(app, /ledgerMoves: \[\]/);
  assert.match(app, /'saleCosts','ledgerMoves'\]/);
  assert.match(html, /id="ledgerCard"/);
  assert.match(html, /id="ledgerContent"/);
  assert.match(app, /shiftCashSummary\(shift, state\.sales, state\.expenses, Date\.now\(\), state\.shifts, state\.returnAdjustments, state\.returnAdjustmentsTruncated\)/);
});

test('دفتر 4-15: استعادة محلية للدفتر — كاملة تستبدل، مقصوصة تدمج', () => {
  const U = loadUtils();
  const current = { ledgerMoves: [{ id: 'a', kind: 'treasury-in', amount: 100 }] };
  const complete = U.mergeLocalBackupRestore(current, {
    complete: true, ledgerMovesComplete: true,
    ledgerMoves: [{ id: 'b', kind: 'treasury-out', amount: 40 }]
  });
  assert.deepEqual(plain(complete.ledgerMoves), [{ id: 'b', kind: 'treasury-out', amount: 40 }]);
  const partial = U.mergeLocalBackupRestore(current, {
    complete: true, ledgerMovesComplete: false,
    ledgerMoves: [{ id: 'b', kind: 'treasury-out', amount: 40 }]
  });
  assert.equal(partial.ledgerMoves.length, 2);
  const absent = U.mergeLocalBackupRestore(current, { complete: true });
  assert.deepEqual(plain(absent.ledgerMoves), [{ id: 'a', kind: 'treasury-in', amount: 100 }]);
});
