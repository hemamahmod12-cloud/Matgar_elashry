/* م-2: عدّادات legacy كسرية/نصية لا تقفل الكاشير.
   سلوكي بمحاكاة Firestore في الذاكرة: بيع كاشير حقيقي عبر
   processSaleRequest وفتح وردية عبر openShift — نفس تسلسل العميل.
   عدّاد فواتير 5000.7: الأرضية (5000) تعيد استعمال رقم تحت العدّاد
   فترفضه القواعد (invoiceNo >= oldNum)؛ الصواب التقريب لأعلى 5001.
   عدّاد ورديات '5'/5.7/'abc': الشفاء قبل المعاملة بقيمة مشتقة آمنة
   (ceil لا floor حتى لا يتكرر رقم وردية قائم). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const CASHIER = 'cashier-uid-001';

function makeRepo(seed) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, { ...v }]));
  const writes = [];
  const snap = (p) => ({
    exists: docs.has(p), id: p.split('/').pop(),
    data: () => ({ ...docs.get(p) })
  });
  const applySet = (p, data, opts) => {
    writes.push({ path: p, data: { ...data } });
    docs.set(p, opts && opts.merge ? { ...(docs.get(p) || {}), ...data } : { ...data });
  };
  const ref = (p) => ({
    id: p.split('/').pop(), path: p,
    get: async () => snap(p),
    set: async (data, opts) => applySet(p, data, opts),
    update: async (data) => applySet(p, data, { merge: true }),
    collection: (name) => collection(`${p}/${name}`)
  });
  const collection = (p, wheres = []) => ({
    doc: (id) => ref(`${p}/${id}`),
    where: (field, op, value) => collection(p, [...wheres, [field, op, value]]),
    limit: () => collection(p, wheres),
    get: async () => {
      const prefix = `${p}/`;
      const found = [...docs.entries()]
        .filter(([k]) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .filter(([, data]) => wheres.every(([f, , v]) => data[f] !== undefined && data[f] === v))
        .map(([k, data]) => ({ id: k.slice(prefix.length), data: () => ({ ...data }) }));
      return { docs: found, size: found.length, empty: found.length === 0 };
    }
  });
  const db = {
    collection: (name) => collection(name),
    batch: () => {
      const ops = [];
      return {
        set: (r, data, opts) => ops.push(() => applySet(r.path, data, opts)),
        delete: (r) => ops.push(() => docs.delete(r.path)),
        commit: async () => ops.forEach(op => op())
      };
    },
    runTransaction: async (fn) => fn({
      get: async (r) => snap(r.path),
      set: (r, data, opts) => applySet(r.path, data, opts),
      update: (r, data) => applySet(r.path, data, { merge: true })
    })
  };
  const window = {
    firebase: {
      firestore: Object.assign(() => db, {
        FieldValue: { serverTimestamp: () => 1700000000000, delete: () => '__delete__' },
        Timestamp: { fromMillis: (ms) => ({ toMillis: () => ms, seconds: Math.floor(ms / 1000) }) }
      }),
      auth: () => ({ currentUser: { uid: CASHIER } })
    }
  };
  const context = { window, console, URLSearchParams, setTimeout, clearTimeout };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/collections-repository.js'), 'utf8'), context);
  return { repo: window.MatgarCollections, docs, writes };
}

const baseSeed = (counter, settings) => ({
  [`stores/main/users/${CASHIER}`]: { name: 'Cashier', username: 'ahmed', role: 'cashier', active: true, activeShiftId: 'shift-1' },
  'stores/main/settings/main': settings || { storeName: 'x', taxRate: 0 },
  'stores/main/products/p1': { name: 'شاي', qty: 20, sellPrice: 10, deleted: false },
  'stores/main/invoiceCounters/main': counter,
  'stores/main/shifts/shift-1': {
    shiftNo: 1, status: 'open', openedAt: 1700000000000, openedById: CASHIER,
    openingCash: 500, deleted: false, totalSales: 0, cashSales: 0,
    cardSales: 0, walletSales: 0, salesCount: 0
  },
  'stores/main/saleRequests/req-1': {
    cashierId: CASHIER, status: 'pending', shiftId: 'shift-1',
    items: [{ productId: 'p1', qty: 1 }], subtotal: 10, discount: 0, tax: 0,
    total: 10, paymentMethod: 'نقدي', cashReceived: 10,
    paymentParts: [{ method: 'نقدي', amount: 10 }]
  }
});

test('م-2: عدّاد فواتير كسري 5000.7 — الفاتورة 5001 لا 5000', async () => {
  const { repo, docs } = makeRepo(baseSeed({ nextInvoiceNo: 5000.7 }));
  const result = await repo.processSaleRequest('req-1');
  assert.equal(result.invoiceNo, 5001);
  assert.equal(docs.get('stores/main/invoiceCounters/main').nextInvoiceNo, 5002);
  assert.equal(docs.get('stores/main/sales/req-1').invoiceNo, 5001);
});

test('م-2: عدّاد إعدادات قديم كسري 6000.2 حد أدنى مقرب لأعلى', async () => {
  const { repo } = makeRepo(baseSeed({ nextInvoiceNo: 1000 },
    { storeName: 'x', taxRate: 0, invoiceCounter: 6000.2 }));
  const result = await repo.processSaleRequest('req-1');
  assert.equal(result.invoiceNo, 6001);
});

test('م-2: عدّاد فواتير نصي/صحيح لا ينكسر', async () => {
  for (const [counter, expected] of [[{ nextInvoiceNo: '5000' }, 5000], [{ nextInvoiceNo: 5000 }, 5000], [{}, 1000]]) {
    const { repo } = makeRepo(baseSeed(counter));
    const result = await repo.processSaleRequest('req-1');
    assert.equal(result.invoiceNo, expected, JSON.stringify(counter));
  }
});

async function openWithCounter(rawNext) {
  const seed = baseSeed({ nextInvoiceNo: 1000 });
  seed[`stores/main/users/${CASHIER}`] = { name: 'Cashier', username: 'ahmed', role: 'cashier', active: true, activeShiftId: null };
  seed['stores/main/invoiceCounters/shift'] = { nextShiftNo: rawNext };
  // 3: لا وردية مفتوحة قائمة عند فتح الجديدة (السابقة مغلقة).
  seed['stores/main/shifts/shift-1'] = { ...seed['stores/main/shifts/shift-1'], status: 'closed' };
  const { repo, docs, writes } = makeRepo(seed);
  const shift = await repo.openShift({
    id: 'shift-new', status: 'open', openedAt: 1700000000000,
    openedById: CASHIER, openedByName: 'Cashier', openingCash: 100, openingNote: ''
  });
  return { shift, docs, writes };
}

test('م-2: عدّاد ورديات نصي 5 يُشفى قبل المعاملة ويفتح الوردية 5', async () => {
  const { shift, docs, writes } = await openWithCounter('5');
  const heal = writes.find(w => w.path.endsWith('invoiceCounters/shift'));
  assert.equal(heal.data.nextShiftNo, 5, 'كتابة الشفاء أولًا بقيمة صحيحة النوع');
  assert.equal(shift.shiftNo, 5);
  assert.equal(docs.get('stores/main/invoiceCounters/shift').nextShiftNo, 6);
});

test('م-2: عدّاد ورديات كسري 5.7 يُشفى لأعلى 6 لا أرضية 5', async () => {
  const { shift, writes } = await openWithCounter(5.7);
  const heal = writes.find(w => w.path.endsWith('invoiceCounters/shift'));
  assert.equal(heal.data.nextShiftNo, 6);
  assert.equal(shift.shiftNo, 6);
});

test('م-2: عدّاد ورديات فاسد/ناقص القيمة يُشفى إلى 1', async () => {
  for (const raw of ['abc', null, 0, -3]) {
    const { shift } = await openWithCounter(raw);
    assert.equal(shift.shiftNo, 1, String(raw));
  }
});
