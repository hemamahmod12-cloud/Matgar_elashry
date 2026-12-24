/* دفعة v59 — توقف الكاشير بعد تست واحد («عملت تست واحد من حساب
   كاشير المنصه وقفت»):
   عيب مؤكد 1) وردية قديمة محليًا بلا أي تجديد: لا اشتراك لحظي
   للورديات، فوردية أُغلقت من جهاز آخر/من المدير تبقى «مفتوحة»
   محليًا — كل بيع يفشل («الوردية المحددة ليست مفتوحة») ولا يصل
   الكاشير لفتح بديل، وإغلاقها من المدير يفشل («مغلقة بالفعل»).
   الإصلاح: readOwnShifts في المستودع + refreshOwnShifts قبل كل
   قرار وردية (openShiftManager) وعند أي فشل بيع بسبب وردية
   (confirmSale)، مع دمج نقي mergeOwnShifts.
   عيب مؤكد 2) شاشة البداية بلا حارس: أي رمية في init قبل ظهور
   شاشة كانت تُبقي «جارٍ فتح المنصة…» للأبد — عُلّقت حيًا 6+
   دقائق بعد إعادة تحميل في اختبار المدير صباح 2026-12-19 نفسه.
   الإصلاح: try/catch حول init + مؤقت إجباري 20 ثانية يُظهر
   شاشة الدخول إن لم تظهر أي شاشة.
   عيب مؤكد 3) رقم وردية جديدة من طول القائمة: قراءة الدخول تقصّ
   الورديات (100 للكاشير) فيكرر length+1 رقمًا قديمًا. الإصلاح:
   nextShiftNo من أعلى رقم موجود (نصي/ناقص آمن).
   اختبارات محلية فقط (node:test + Firestore وهمي) — لا تحقق حي. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const repoSrc = read('src/collections-repository.js');

global.window = global;
require('../src/shared-utils.js');
const U = global.MatgarUtils;

/* ---------- Firestore وهمي بفلترة where حقيقية ---------- */
function makeFakeFirestore(seed = {}) {
  const docs = new Map(Object.entries(seed).map(([key, value]) => [key, JSON.parse(JSON.stringify(value))]));
  let uid = 'cashier1';
  let failOrderedQuery = false;
  let failGetWith = null;
  const clone = value => {
    if (value === undefined || value === null || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(clone);
    return Object.fromEntries(Object.entries(value)
      .filter(([, item]) => typeof item !== 'function')
      .map(([key, item]) => [key, clone(item)]));
  };
  function collectionFor(pathName) {
    const filters = [];
    let order = null;
    let limitN = null;
    const query = {
      where(field, op, value) { filters.push({ field, op, value }); return query; },
      orderBy(field, dir) { order = { field, dir: dir || 'asc' }; return query; },
      limit(n) { limitN = n; return query; },
      limitToLast(n) { limitN = n; return query; },
      async get() {
        if (failGetWith) throw failGetWith;
        if (failOrderedQuery && order) {
          throw Object.assign(new Error('The query requires an index.'), { code: 'failed-precondition' });
        }
        const prefix = `${pathName}/`;
        let found = [...docs.entries()]
          .filter(([key]) => key.startsWith(prefix) && !key.slice(prefix.length).includes('/'))
          .map(([key, data]) => ({ id: key.slice(prefix.length), data: clone(data) }));
        for (const f of filters) {
          if (f.op === '==') found = found.filter(item => String(item.data[f.field] ?? '') === String(f.value));
        }
        if (order) {
          found.sort((a, b) => {
            const d = (Number(b.data[order.field] || 0) - Number(a.data[order.field] || 0));
            return order.dir === 'desc' ? d : -d;
          });
        }
        if (limitN !== null) found = found.slice(0, limitN);
        return {
          docs: found.map(item => ({ id: item.id, exists: true, data: () => clone(item.data) })),
          size: found.length, empty: found.length === 0
        };
      },
      onSnapshot() { return () => {}; },
      doc(id) { return { id, path: `${pathName}/${id}`, async get() { return { exists: false, id, data: () => null }; } }; }
    };
    return query;
  }
  const db = {
    collection(name) {
      return { doc(id) { return { collection(sub) { return collectionFor(`stores/${id}/${sub}`); } }; } };
    }
  };
  // المسار الفعلي في المستودع: collection('stores').doc('main').collection(name)
  const firestoreFn = () => db;
  firestoreFn.FieldValue = { serverTimestamp: () => ({ __serverTimestamp: true }), delete: () => ({ __delete: true }) };
  firestoreFn.Timestamp = { fromMillis: ms => ({ seconds: Math.floor(ms / 1000), nanoseconds: (ms % 1000) * 1e6, toMillis: () => ms }) };
  const firebase = {
    firestore: firestoreFn,
    auth: () => ({ currentUser: uid ? { uid } : null })
  };
  return {
    firebase,
    setUid(value) { uid = value; },
    setFailOrderedQuery(value) { failOrderedQuery = value; },
    setFailGetWith(err) { failGetWith = err; },
    get(collection, id) { return clone(docs.get(`stores/main/${collection}/${id}`)); }
  };
}

function loadRepository(fake) {
  const context = {
    console,
    crypto: require('node:crypto').webcrypto,
    location: { search: '' },
    URLSearchParams,
    firebase: fake.firebase
  };
  context.window = context;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(repoSrc, context);
  return context.MatgarCollections;
}

/* ---------- عيب 3: رقم الوردية التالية ---------- */
test('nextShiftNo: من أعلى رقم موجود لا من طول القائمة (قصّ الدخول)', () => {
  assert.equal(U.nextShiftNo([]), 1);
  assert.equal(U.nextShiftNo(null), 1);
  assert.equal(U.nextShiftNo([{ shiftNo: 1 }, { shiftNo: 3 }]), 4);
  // 100 وردية مقصوصة في القائمة ورقمها الأعلى 137: التالي 138 لا 101
  const many = Array.from({ length: 100 }, (_, i) => ({ shiftNo: i + 1 }));
  many.push({ shiftNo: 137 });
  assert.equal(U.nextShiftNo(many), 138);
});

test('nextShiftNo: قيم قديمة نصية/ناقصة/غير رقمية آمنة', () => {
  assert.equal(U.nextShiftNo([{ shiftNo: '7' }, { shiftNo: 3 }]), 8);
  assert.equal(U.nextShiftNo([{ shiftNo: 'abc' }, {}]), 1);
  assert.equal(U.nextShiftNo([{ shiftNo: 0 }, { shiftNo: -2 }]), 1);
  assert.equal(U.nextShiftNo([{ shiftNo: 5.9 }]), 6);
});

/* ---------- عيب 1: دمج ورديات المالك الطازجة ---------- */
test('mergeOwnShifts: وردية مفتوحة قديمة أُغلقت في جهاز آخر تُسقَط، والمغلقة القديمة تُحفظ', () => {
  const existing = [
    { id: 's1', shiftNo: 1, status: 'open', openedAt: 100, openedById: 'cashier1' },
    { id: 's0', shiftNo: 0, status: 'closed', openedAt: 50, openedById: 'cashier1' },
    { id: 's9', shiftNo: 9, status: 'open', openedAt: 90, openedById: 'cashier2' }
  ];
  const fresh = [
    { id: 's1', shiftNo: 1, status: 'closed', openedAt: 100, openedById: 'cashier1', closedAt: 200 }
  ];
  const merged = U.mergeOwnShifts(existing, fresh, 'cashier1');
  assert.deepEqual(merged.map(s => s.id), ['s1', 's9', 's0']);
  assert.equal(merged.find(s => s.id === 's1').status, 'closed');
  assert.equal(merged.find(s => s.id === 's9').status, 'open');
});

test('mergeOwnShifts: وردية جديدة من جهاز آخر تظهر، وبلا تكرار، والأحدث أولًا', () => {
  const existing = [
    { id: 's1', shiftNo: 1, status: 'closed', openedAt: 100, openedById: 'cashier1' }
  ];
  const fresh = [
    { id: 's2', shiftNo: 2, status: 'open', openedAt: 300, openedById: 'cashier1' },
    { id: 's1', shiftNo: 1, status: 'closed', openedAt: 100, openedById: 'cashier1' }
  ];
  const merged = U.mergeOwnShifts(existing, fresh, 'cashier1');
  assert.deepEqual(merged.map(s => s.id), ['s2', 's1']);
  // وردية قديمة بلا openedAt تُرتَّب أخيرًا لا تكسر الترتيب
  const legacy = U.mergeOwnShifts(
    [{ id: 'sx', shiftNo: '3', status: 'closed', openedById: 'cashier1' }],
    fresh, 'cashier1');
  assert.equal(legacy[legacy.length - 1].id, 'sx');
});

/* ---------- عيب 1: قراءة ورديات المستخدم من المستودع ---------- */
const shiftsSeed = () => ({
  'stores/main/shifts/shift5': { shiftNo: 5, status: 'open', openedAt: 500, openedById: 'cashier1', openedByName: 'كاشير', openingCash: 0, deleted: false },
  'stores/main/shifts/shift4': { shiftNo: 4, status: 'closed', openedAt: 400, openedById: 'cashier1', openedByName: 'كاشير', openingCash: 0, deleted: false },
  'stores/main/shifts/shift1': { shiftNo: 1, status: 'closed', openedAt: 100, openedById: 'cashier1', openedByName: 'كاشير', openingCash: 0, deleted: false },
  'stores/main/shifts/shift9': { shiftNo: 9, status: 'open', openedAt: 900, openedById: 'cashier2', openedByName: 'كاشير 2', openingCash: 0, deleted: false }
});

test('readOwnShifts: ورديات الكاشير وحده، الأحدث أولًا، وبلا ورديات غيره', async () => {
  const fake = makeFakeFirestore(shiftsSeed());
  const repo = loadRepository(fake);
  const shifts = await repo.readOwnShifts();
  assert.deepEqual([...shifts.map(s => s.id)], ['shift5', 'shift4', 'shift1']);
  assert.ok(shifts.every(s => s.openedById === 'cashier1'));
});

test('readOwnShifts: بلا مستخدم مسجل تُرجع قائمة فارغة لا رمية', async () => {
  const fake = makeFakeFirestore(shiftsSeed());
  fake.setUid('');
  const repo = loadRepository(fake);
  const shifts = await repo.readOwnShifts();
  assert.ok(Array.isArray(shifts));
  assert.equal(shifts.length, 0);
});

test('readOwnShifts: غياب الفهرس المركب يرجع للقراءة بلا ترتيب (نفس بديل قراءة الدخول)', async () => {
  const fake = makeFakeFirestore(shiftsSeed());
  fake.setFailOrderedQuery(true);
  const repo = loadRepository(fake);
  const shifts = await repo.readOwnShifts();
  assert.deepEqual([...shifts.map(s => s.id)].sort(), ['shift1', 'shift4', 'shift5']);
  assert.ok(shifts.every(s => s.openedById === 'cashier1'));
});

test('readOwnShifts: خطأ غير فهرس (permission-denied) يُمرَّر لا يُبتلع بصمت', async () => {
  const fake = makeFakeFirestore(shiftsSeed());
  fake.setFailGetWith(Object.assign(new Error('permission-denied'), { code: 'permission-denied' }));
  const repo = loadRepository(fake);
  await assert.rejects(repo.readOwnShifts(), /permission-denied/);
});

/* ---------- عيب 1: الربط في الواجهة ---------- */
test('app: مدير الوردية يجدّد ورديات المستخدم من الخادم قبل القرار، والمسودة من أعلى رقم', () => {
  assert.match(appSrc, /async function openShiftManager\(\)\{/);
  const manager = appSrc.slice(appSrc.indexOf('async function openShiftManager(){'));
  const decision = manager.indexOf('const shift = currentOpenShift();');
  assert.ok(decision > 0, 'مدير الوردية لا يقرر من currentOpenShift');
  assert.ok(manager.indexOf('await refreshOwnShifts();') >= 0
    && manager.indexOf('await refreshOwnShifts();') < decision,
    'التجديد يجب أن يسبق قرار فتح/إغلاق');
  assert.match(manager, /shiftNo: MatgarUtils\.nextShiftNo\(state\.shifts\)/);
  assert.doesNotMatch(manager, /shiftNo: \(state\.shifts\|\|\[\]\)\.length \+ 1/);
});

test('app: refreshOwnShifts بمهلة ودمج وتحديث شارة، ومصدَّرة للكاشير', () => {
  assert.match(appSrc, /async function refreshOwnShifts\(\)\{/);
  assert.match(appSrc, /MatgarUtils\.withTimeout\(MatgarCollections\.readOwnShifts\(\)/);
  assert.match(appSrc, /MatgarUtils\.mergeOwnShifts\(state\.shifts, fresh, currentUser\.id\)/);
  assert.match(appSrc, /refreshOwnShifts,/);
  assert.match(repoSrc, /async function readOwnShifts\(\) \{/);
  assert.match(repoSrc, /readOwnShifts,/);
});

test('cashier: فشل بيع بسبب وردية يجدّد ورديات المستخدم فورًا (لا إعادة بنفس الخطأ)', () => {
  assert.match(cashierSrc, /refreshOwnShifts/);
  const confirm = cashierSrc.slice(cashierSrc.indexOf('async function confirmSale('));
  assert.match(confirm, /\/الوردية\/\.test\(String\(e\?\.\message \|\| ''\)\)/);
  assert.match(confirm, /refreshOwnShifts\(\)\.catch\(\(\) => \{\}\)/);
});

/* ---------- عيب 2: حارس شاشة البداية ---------- */
test('app: init بلا طريق للفراغ — try/catch ومؤقت إجباري يُظهران الدخول', () => {
  const init = appSrc.slice(appSrc.indexOf('(async function init(){'));
  assert.match(init, /const splashFailsafe = setTimeout\(\(\) => \{/);
  assert.match(init, /20000/);
  assert.match(init, /if\(!appVisible && !loginVisible\) showLoginScreen\(\);/);
  assert.match(init, /catch\(e\)\{\s*\n\s*console\.error\('init failed', e\);/);
  assert.match(init, /try\{ showLoginScreen\(\); \}catch\(_e\)\{\}/);
  assert.match(init, /finally\{\s*\n\s*clearTimeout\(splashFailsafe\);/);
});

/* ---------- حارس انحدار: زر البيع لا يبقى معطلًا ---------- */
test('cashier: confirmSale يعيد saleInProgress في finally دائمًا (لا زر ميت بعد تست واحد)', () => {
  const confirm = cashierSrc.slice(cashierSrc.indexOf('async function confirmSale('));
  assert.match(confirm, /finally\{\s*\n\s*setSaleInProgress\(false\);/);
});
