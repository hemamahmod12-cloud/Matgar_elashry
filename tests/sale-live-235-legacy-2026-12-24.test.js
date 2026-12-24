/* لقطة أبو الحية على v82 (2026-12-24): نافذة إتمام البيع،
   إجمالي 235، مستلم 300، «رفضت قاعدة البيانات حفظ الفاتورة داخل
   معاملة البيع». التشخيص: حد Firestore لوصولات مستندات القواعد
   20 لكل معاملة — ربط كل خصم مخزون بمستند حركته وكل حركة
   بمستند منتجها كان يضيف مستندين لكل صنف/مكون مخصوم فوق أساس
   المعاملة (مستخدم/طلب/عدّاد/فاتورة)، فيموت بيع شرعي من نحو
   9 أصناف مخصومة، وكل فحوص المحاكي السابقة بيعها صنف واحد.
   الإصلاح (مرحلتان): أولًا ربط الخصم والحركة بالفاتورة نفسها
   (مستند مقروء أصلًا ومخزّن) بمعرّف حتمي واتجاه كمية؛ ثم ح-1
   أسقط قراءة الفاتورة نفسها من الخصم والحركة (كانتا 4 وصولات
   لكل صنف، فبيع 12 صنفًا = 60 > 20) والربط صار بالمعرّف الحتمي
   وحقول الطلب وحده — انظر tests/sale-read-limit-h1.test.js.
   مسارات رفض أخرى فُحصت وأُصلحت/استُبعدت بالدليل في الاختبارات
   أسفل: sellPrice نصي لمكون وصفة، عدّاد إعدادات قديم قافز،
   totalSpent عميل فوق السقف، مالك وردية رقمي/بمسافات، وردية
   يتيمة بلا openedAt بمؤشر مستخدم، دور manager قديم. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const rules = read('firestore.rules');

/* ---------- Firestore وهمي واعٍ بالاستعلامات ---------- */
function makeFakeFirestore(seed, uid = 'cashier1') {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]));
  const clone = v => (v && typeof v === 'object'
    ? JSON.parse(JSON.stringify(v, (key, item) => (typeof item === 'function' ? undefined : item)))
    : v);
  const fieldOf = (data, field) => String(field).split('.')
    .reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), data);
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
      async update(data) {
        if (!docs.has(pathName)) throw new Error('missing-doc');
        applySet(ref, data, { merge: true });
      },
      async delete() { docs.delete(pathName); },
      collection(name) { return collectionFor(`${pathName}/${name}`); }
    };
    return ref;
  }
  function collectionFor(pathName, state = {}) {
    // استعلامات Firestore غير قابلة للتعديل: كل where/orderBy
    // يرجع استعلامًا جديدًا — مشاركة الحالة كانت تخفي مبيعات
    // الكاشير في الوهمي فقط لا في الحقيقي.
    const wheres = state.wheres || [];
    const order = state.order || null;
    const limitN = state.limitN ?? null;
    const limitLastN = state.limitLastN ?? null;
    function runQuery() {
      const prefix = `${pathName}/`;
      let found = [...docs.entries()]
        .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
        .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }));
      for (const [field, op, value] of wheres) {
        found = found.filter(item => {
          const actual = fieldOf(item.data, field);
          if (actual === undefined) return false; // غائب لا يطابق أي where
          if (op === '==') return actual === value;
          if (op === 'in') return Array.isArray(value) && value.includes(actual);
          if (op === '>=') return actual >= value;
          if (op === '<') return actual < value;
          if (op === '!=') return actual !== value;
          return false;
        });
      }
      if (order) {
        const [field, dir] = order;
        found = found.filter(item => fieldOf(item.data, field) !== undefined);
        found.sort((a, b) => {
          const av = fieldOf(a.data, field);
          const bv = fieldOf(b.data, field);
          const cmp = av < bv ? -1 : av > bv ? 1 : 0;
          return dir === 'desc' ? -cmp : cmp;
        });
      }
      if (limitLastN !== null) found = found.slice(-limitLastN);
      if (limitN !== null) found = found.slice(0, limitN);
      return found.map(item => {
        const ref = refFor(`${prefix}${item.id}`);
        return { id: item.id, ref, exists: true, data: () => clone(item.data) };
      });
    }
    const query = {
      where(field, op, value) {
        return collectionFor(pathName, { ...state, wheres: [...wheres, [field, op, value]] });
      },
      orderBy(field, dir) {
        return collectionFor(pathName, { ...state, order: [field, dir || 'asc'] });
      },
      limit(n) { return collectionFor(pathName, { ...state, limitN: n }); },
      limitToLast(n) { return collectionFor(pathName, { ...state, limitLastN: n }); },
      async get() {
        const found = runQuery();
        return { docs: found, size: found.length, empty: found.length === 0 };
      },
      onSnapshot(onNext) {
        const found = runQuery();
        onNext({ docs: found, size: found.length, empty: found.length === 0 });
        return () => {};
      }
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
      Timestamp: { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms }) }
    }),
    auth: () => ({ currentUser: { uid } })
  };
  return {
    firebase,
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); }
  };
}

function loadAll(fake) {
  const ctx = {
    console, crypto: require('node:crypto').webcrypto,
    location: { search: '' }, URLSearchParams, firebase: fake.firebase
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('src/shared-utils.js'), ctx);
  vm.runInContext(read('src/data-schema.js'), ctx);
  vm.runInContext(read('src/collections-repository.js'), ctx);
  return { repo: ctx.MatgarCollections, utils: ctx.MatgarUtils };
}


const NOW = Date.now();
function seedSale(extra = {}) {
  return {
    'stores/main/users/cashier1': { name: 'كاشير', username: 'c1', role: 'cashier', active: true, activeShiftId: 'shift-orphan' },
    'stores/main/settings/main': { storeName: 'متجر', taxRate: 0 },
    'stores/main/invoiceCounters/main': { nextInvoiceNo: 2000 },
    // وردية يتيمة بلا مالك وبلا openedAt (بند 2) — مؤشر الكاشير عليها.
    'stores/main/shifts/shift-orphan': {
      shiftNo: 5, status: 'open', openingCash: 0, deleted: false,
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
    },
    ...extra
  };
}

test('بيع حي 235/300: 12 صنفًا مخصومًا على وردية يتيمة بلا openedAt مع عميل', async () => {
  const extra = {};
  const items = [];
  // 12 صنفًا بسعر يقسم 235: 11×20 + 15 = 235.
  for (let i = 1; i <= 12; i++) {
    const price = i === 12 ? 15 : 20;
    extra['stores/main/products/p' + i] = {
      name: 'صنف ' + i, qty: 100, sellPrice: price, deleted: false,
      active: true, sizes: [], modifiers: [], recipe: []
    };
    items.push({ productId: 'p' + i, qty: 1 });
  }
  extra['stores/main/customers/01012345678'] = {
    name: 'عميل', phone: '01012345678', address: '', ordersCount: 2,
    totalSpent: 500, lastSaleId: 'old', createdAt: NOW, createdBy: 'cashier1',
    updatedAt: NOW, updatedBy: 'cashier1'
  };
  extra['stores/main/saleRequests/sale-live'] = {
    cashierId: 'cashier1', status: 'pending', shiftId: 'shift-orphan', items,
    subtotal: 235, discount: 0, tax: 0, total: 235, paymentMethod: 'نقدي',
    paymentParts: [{ method: 'نقدي', amount: 235 }], cashReceived: 300,
    received: 300, change: 65, deliveryFee: 0,
    customer: { name: 'عميل', phone: '01012345678', address: '' },
    restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
  };
  const fake = makeFakeFirestore(seedSale(extra));
  const { repo } = loadAll(fake);
  const result = await repo.processSaleRequest('sale-live');
  assert.equal(result.status, 'completed');
  const sale = fake.get('sales', 'sale-live');
  assert.equal(sale.total, 235);
  assert.equal(sale.cashReceived, 300);
  assert.equal(sale.change, 65);
  assert.equal(sale.shiftId, 'shift-orphan');
  const shift = fake.get('shifts', 'shift-orphan');
  assert.equal(shift.openedById, 'cashier1', 'الوردية اليتيمة لم تُشفَ باسم البائع');
  assert.ok(shift.openedAt > 0, 'openedAt لم يُشفَ');
  assert.equal(shift.totalSales, 235);
  assert.equal(fake.get('products', 'p12').qty, 99);
  assert.equal(fake.get('customers', '01012345678').ordersCount, 3);
});

test('قواعد: لا وصول مستند لكل منتج مخصوم في معاملة البيع', () => {
  const fn = (name) => {
    const start = rules.indexOf('function ' + name);
    assert.ok(start >= 0, name + ' غير موجودة');
    const next = rules.indexOf('\n    function ', start + 10);
    return rules.slice(start, next > 0 ? next : undefined);
  };
  const qtyFn = fn('productQtyChangeHasMove');
  assert.doesNotMatch(qtyFn, /'stockMoves'/,
    'خصم الكمية ما زال يقرأ مستند حركة لكل منتج — حد 20 وصولًا يقتل البيع متعدد الأصناف');
  // ح-1: لا قراءة مستند إطلاقًا في الخصم (لا 'sales' ولا غيرها) —
  // الربط بالمعرّف الحتمي وحقول الطلب وحده.
  assert.doesNotMatch(qtyFn, /getAfter|existsAfter/,
    'خصم الكمية ما زال يقرأ مستندًا لكل منتج — حد 20 وصولًا');
  assert.match(qtyFn, /lastStockMoveId/, 'معرّف الحركة الحتمي غير مفروض');
  assert.match(qtyFn, /'_return_'/, 'اتجاه الاسترجاع (لاحقة _return_) غير مفروض');
  const moveFn = fn('validStockMoveCreate');
  assert.doesNotMatch(moveFn, /'products'/,
    'إنشاء الحركة ما زال يقرأ مستند منتج لكل حركة — حد 20 وصولًا');
  assert.doesNotMatch(moveFn, /getAfter|existsAfter/,
    'إنشاء الحركة ما زال يقرأ مستندًا لكل حركة — حد 20 وصولًا');
  assert.match(moveFn, /moveId == d\.saleId \+ '_' \+ d\.productId/,
    'الحركة غير مربوطة بالفاتورة بمعرّف حتمي');
  // sellPrice قديم بلا تغيير يمرّ (مكون وصفة بسعر نصي).
  assert.match(rules, /data\.get\('sellPrice', o\.get\('sellPrice', 0\)\) == o\.get\('sellPrice', 0\)/,
    'sellPrice النصي القديم ما زال يرفض خصم مكون الوصفة');
  // عدّاد إعدادات قديم قافز وtotalSpent فوق السقف لا يقتلان البيع.
  assert.match(rules, /'invoiceCounter'\) \+ 1/,
    'قفزة عدّاد الإعدادات القديم ما زالت ترفض بيع الكاشير');
  assert.match(rules, /resource\.data\.totalSpent > 100000000/,
    'totalSpent القديم فوق السقف ما زال يرفض تحديث العميل والبيع معه');
});

test('مالك وردية رقمي قديم أو بمسافات: بيع وإغلاق بلا رفض عميل', async () => {
  for (const [label, owner] of [['numeric', 42], ['spaced', ' cashier1 '], ['spaces-only', '   ']]) {
    const fake = makeFakeFirestore(seedSale({
      'stores/main/products/tea': { name: 'شاي', qty: 50, sellPrice: 235, deleted: false, active: true, sizes: [], modifiers: [], recipe: [] },
      'stores/main/shifts/shift-orphan': {
        shiftNo: 5, status: 'open', openedById: owner, openingCash: 0, deleted: false,
        totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0, salesCount: 0
      },
      ['stores/main/saleRequests/sale-' + label]: {
        cashierId: 'cashier1', status: 'pending', shiftId: 'shift-orphan',
        items: [{ productId: 'tea', qty: 1 }], subtotal: 235, discount: 0, tax: 0,
        total: 235, paymentMethod: 'نقدي',
        paymentParts: [{ method: 'نقدي', amount: 235 }], cashReceived: 300,
        received: 300, change: 65, deliveryFee: 0,
        customer: { name: '', phone: '', address: '' },
        restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
      }
    }));
    const { repo } = loadAll(fake);
    const result = await repo.processSaleRequest('sale-' + label);
    assert.equal(result.status, 'completed', label);
    assert.equal(fake.get('shifts', 'shift-orphan').openedById, 'cashier1', label + ': لم يُشفَ المالك');
    const closed = await repo.closeShift('shift-orphan', {
      closedAt: Date.now(), closingCash: 235, expectedCash: 235
    });
    assert.equal(closed.status, 'closed', label);
  }
});

test('طلب بلا shiftId ومؤشر على وردية يتيمة: تُنسب لها وتُشفى لا «افتح وردية»', async () => {
  const fake = makeFakeFirestore(seedSale({
    'stores/main/products/tea': { name: 'شاي', qty: 50, sellPrice: 235, deleted: false, active: true, sizes: [], modifiers: [], recipe: [] },
    'stores/main/saleRequests/sale-pointer': {
      cashierId: 'cashier1', status: 'pending', shiftId: null,
      items: [{ productId: 'tea', qty: 1 }], subtotal: 235, discount: 0, tax: 0,
      total: 235, paymentMethod: 'نقدي',
      paymentParts: [{ method: 'نقدي', amount: 235 }], cashReceived: 300,
      received: 300, change: 65, deliveryFee: 0,
      customer: { name: '', phone: '', address: '' },
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 3', note: '' }
    }
  }));
  const { repo } = loadAll(fake);
  const result = await repo.processSaleRequest('sale-pointer');
  assert.equal(result.status, 'completed');
  assert.equal(fake.get('sales', 'sale-pointer').shiftId, 'shift-orphan');
  assert.equal(fake.get('shifts', 'shift-orphan').totalSales, 235);
});
