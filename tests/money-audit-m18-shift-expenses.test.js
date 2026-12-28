/* م-18: مصروف الوردية يُخصم مرة واحدة من ورديته فقط، والكاشير
   يقرأ مصروفات ورديته المفتوحة (المربوطة بها) عند الدخول.
   مصروف قديم بلا ربط: يُنسب حتميًا لأقدم وردية متداخلة واحدة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/shared-utils.js'), ctx);
const U = ctx.window.MatgarUtils;

const at = h => new Date(2026, 11, 17, h).getTime();
const shiftA = { id: 'shA', status: 'open', openedAt: at(8), openedById: 'cashier-1', openingCash: 500 };
const shiftB = { id: 'shB', status: 'open', openedAt: at(10), openedById: 'cashier-2', openingCash: 300 };
const both = [shiftA, shiftB];

test('م-18: مصروف مربوط بوردية يُخصم منها وحدها ولو تداخلت الورديات', () => {
  const expenses = [{ id: 'e1', date: at(11), amount: 70, shiftId: 'shB', deleted: false }];
  assert.equal(U.shiftCashSummary(shiftA, [], expenses, at(20), both).shiftExpenses, 0);
  assert.equal(U.shiftCashSummary(shiftB, [], expenses, at(20), both).shiftExpenses, 70);
  assert.equal(U.shiftCashSummary(shiftB, [], expenses, at(20), both).expectedCash, 230);
});

test('م-18: مصروف قديم بلا ربط يُخصم مرة واحدة لا من كل متداخلة', () => {
  const expenses = [{ id: 'e1', date: at(11), amount: 70, deleted: false }];
  const a = U.shiftCashSummary(shiftA, [], expenses, at(20), both).shiftExpenses;
  const b = U.shiftCashSummary(shiftB, [], expenses, at(20), both).shiftExpenses;
  assert.equal(a + b, 70);
  assert.equal(a, 70); // الأقدم فتحًا هي صاحبة النسبة الحتمية
  // بلا قائمة ورديات (نداء قديم) يبقى السلوك التاريخي داخل النافذة.
  assert.equal(U.shiftCashSummary(shiftA, [], expenses, at(20)).shiftExpenses, 70);
});

test('م-18: مصروف مربوط خارج نافذة الزمن يبقى لورديته، والمحذوف لا يُخصم', () => {
  const expenses = [
    { id: 'e1', date: at(23), amount: 40, shiftId: 'shA', deleted: false },
    { id: 'e2', date: at(11), amount: 999, shiftId: 'shA', deleted: true },
    { id: 'e3', date: at(11), amount: 'خمسون', shiftId: 'shA', deleted: false }
  ];
  assert.equal(U.shiftCashSummary(shiftA, [], expenses, at(20), both).shiftExpenses, 40);
});

test('م-18: ختم المصروف الجديد — وردية مفتوحة واحدة أو وردية المنشئ', () => {
  // دفعة 3 (13): الدور يُمرَّر صراحةً — مدير بلا وردية لا يأخذ
  // وردية كاشير (مصروفه يظهر في التقرير الدوري لا في درج كاشير)؛
  // كاشير على ورديته كما كان، ووردية يتيمة وحيدة تُورث.
  assert.equal(U.expenseShiftIdFor([shiftB], 'admin-1', 'admin'), '');
  assert.equal(U.expenseShiftIdFor([shiftB], 'cashier-2', 'cashier'), 'shB');
  assert.equal(U.expenseShiftIdFor(both, 'cashier-2', 'cashier'), 'shB');
  assert.equal(U.expenseShiftIdFor(both, 'admin-1', 'admin'), '');
  assert.equal(U.expenseShiftIdFor([], 'admin-1', 'admin'), '');
  assert.equal(U.expenseShiftIdFor(
    [{ ...shiftA, status: 'closed' }, { ...shiftB, deleted: true }], 'cashier-1', 'cashier'), '');
});

/* ---------- الكاشير يقرأ مصروفات ورديته عند الدخول ---------- */
function createMockDb() {
  const store = new Map();
  const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  function docsOf(collPath, ops) {
    const prefix = `${collPath}/`;
    let docs = [...store.entries()]
      .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/'))
      .map(([p, data]) => ({ id: p.slice(prefix.length), data: clone(data) }));
    for (const op of ops) {
      if (op.t === 'where') docs = docs.filter(({ data }) => {
        const v = data[op.field];
        if (op.op === '==') return String(v) === String(op.value);
        if (op.op === 'in') return (op.value || []).map(String).includes(String(v));
        if (op.op === '>=') return Number(v || 0) >= Number(op.value || 0);
        if (op.op === '<') return Number(v || 0) < Number(op.value || 0);
        return true;
      });
      else if (op.t === 'order') docs = [...docs].sort((a, b) => {
        const d = Number(a.data[op.field] || 0) - Number(b.data[op.field] || 0);
        return op.dir === 'desc' ? -d : d;
      });
      else if (op.t === 'limit') docs = docs.slice(0, op.n);
    }
    return docs;
  }
  const snapOf = docs => ({
    docs: docs.map(({ id, data }) => ({ id, exists: true, data: () => clone(data) })),
    size: docs.length
  });
  function queryRef(collPath, ops = []) {
    return {
      where: (f, o, v) => queryRef(collPath, [...ops, { t: 'where', f, field: f, op: o, value: v }]),
      orderBy: (f, dir = 'asc') => queryRef(collPath, [...ops, { t: 'order', field: f, dir }]),
      limit: n => queryRef(collPath, [...ops, { t: 'limit', n }]),
      limitToLast: n => queryRef(collPath, [...ops, { t: 'limit', n }]),
      get: async () => snapOf(docsOf(collPath, ops)),
      count: () => ({ get: async () => ({ data: () => ({ count: docsOf(collPath, ops).length }) }) })
    };
  }
  function docRef(docPath) {
    const id = docPath.split('/').pop();
    return {
      id, path: docPath,
      collection: name => collectionRef(`${docPath}/${name}`),
      get: async () => ({ exists: store.has(docPath), id, data: () => clone(store.get(docPath)) }),
      set: async (data, options) => store.set(docPath,
        options && options.merge ? { ...(store.get(docPath) || {}), ...clone(data) } : clone(data)),
      update: async data => store.set(docPath, { ...(store.get(docPath) || {}), ...clone(data) }),
      delete: async () => store.delete(docPath)
    };
  }
  function collectionRef(collPath) {
    const q = queryRef(collPath);
    return {
      path: collPath, doc: id => docRef(`${collPath}/${String(id)}`),
      get: async () => snapOf(docsOf(collPath, [])),
      where: q.where, orderBy: q.orderBy, limit: q.limit, limitToLast: q.limitToLast, count: q.count
    };
  }
  const firestore = {
    collection: name => collectionRef(name),
    batch: () => ({ set() {}, update() {}, delete() {}, commit: async () => {} }),
    Timestamp: { fromMillis: ms => Number(ms) || 0 },
    FieldValue: { serverTimestamp: () => Date.now(), delete: () => undefined }
  };
  const firebase = { firestore: () => firestore, auth: () => ({ currentUser: { uid: 'cashier-1' } }) };
  firebase.firestore.Timestamp = firestore.Timestamp;
  firebase.firestore.FieldValue = firestore.FieldValue;
  return { store, firebase };
}

test('م-18: readState للكاشير يجلب مصروفات ورديته المفتوحة فقط', async () => {
  const mock = createMockDb();
  const put = (coll, id, data) => mock.store.set(`stores/main/${coll}/${id}`, data);
  put('users', 'cashier-1', { name: 'كاشير', username: 'c1', role: 'cashier', active: true });
  put('shifts', 'shA', { ...shiftA, shiftNo: 1, deleted: false });
  put('shifts', 'shOld', { id: 'shOld', status: 'closed', openedAt: at(1), closedAt: at(7), openedById: 'cashier-1', openingCash: 0, deleted: false });
  put('expenses', 'e-own', { date: at(11), amount: 70, shiftId: 'shA', deleted: false });
  put('expenses', 'e-other', { date: at(11), amount: 999, shiftId: 'shB', deleted: false });
  put('expenses', 'e-legacy', { date: at(11), amount: 555, deleted: false });
  put('settings', 'main', { storeName: 'العشري' });
  const context = { window: {}, console };
  context.window.firebase = mock.firebase;
  vm.createContext(context);
  vm.runInContext(read('src/collections-repository.js'), context);
  const api = context.window.MatgarCollections;
  const result = await api.readState({ id: 'cashier-1', role: 'cashier' });
  assert.deepEqual(result.expenses.map(e => e.id), ['e-own']);
  assert.equal(typeof api.readShiftExpenses, 'function');
  const fresh = await api.readShiftExpenses('shA');
  assert.deepEqual(fresh.map(e => e.id), ['e-own']);
});

test('م-18: القواعد تسمح للكاشير بقراءة مصروف ورديته فقط', () => {
  const rules = read('firestore.rules');
  const block = rules.slice(rules.indexOf('match /expenses/{expenseId}'));
  const head = block.slice(0, block.indexOf('allow create'));
  assert.match(head, /allow read: if isAdmin\(storeId\)/);
  assert.match(head, /shiftId/);
  assert.match(head, /openedById', ''\)\s*== request\.auth\.uid/);
  // ح-3/ح-4: سقف السطور 1140 (كان 1100) — مجموعة returnAdjustments
  // ومسارات originalCashierId؛ بنود 13/14/1/2 رفعته إلى 1240،
  // وبنود 11/12 (استعادة قيود + دور قديم) إلى 1280.
  // دمج دفعات A–D (2026-12-24): validSettings + حجز اسم المستخدم
  // (usernames) + تقييد التحديث الذاتي رفعته إلى 1308 — السقف 1350.
  // المرحلة 2أ (2026-12-27): فحص بنود الفاتورة + شكل استعادة
  // المدير + فحص ضريبة الإعدادات + إغلاق حذف/تعديل التدقيق
  // والعدّادات رفعته إلى 1435 — السقف 1450.
  // 2أ-نقل (2026-12-27): الفحص في الفاتورة تجاوز حد 1000 تعبير
  // في محاكي GitHub فرفض بيعًا شرعيًا — نُقل لإنشاء الطلب وربطت
  // الفاتورة بماليته؛ القواعد 1466 سطرًا — السقف 1480.
  // المرحلة 3 (2026-12-27): match لقطة التكلفة saleCosts + match
  // أجزاء النسخة المُجزأة رفعاها إلى 1496 — السقف 1500.
  // المرحلة 4 (2026-12-28): match دفتر ledgerMoves + دالة
  // validLedgerMove رفعاها إلى 1517 — السقف 1560.
  // حارس التعبيرات الحقيقي هو المحاكي (يجب تأكيده بعد الرفع).
  assert.ok(rules.split('\n').length <= 1560, 'rules ≤1560 lines');
});
