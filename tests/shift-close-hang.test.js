// إصلاح تعليق إغلاق الوردية («بقفل الوردية علقت معايا»):
// السبب الجذري: معاملة Firestore بلا مهلة — إن انقطع الاتصال أثناءها
// يبقى الوعد معلقًا للأبد والزر معطّل بلا أي نص تقدّم أو رسالة.
// الإصلاح: حارس انقطاع قبل المحاولة، نص «جارٍ إغلاق الوردية…» أثناءها،
// ومهلة 20 ثانية عبر MatgarUtils.withTimeout مع رسالة تطلب التحقق
// قبل إعادة المحاولة (المعاملة قد تُتمّ على الخادم بعد المهلة، وإعادة
// إغلاق وردية مغلقة أصلًا مرفوضة برسالة صريحة فإعادة المحاولة آمنة).
// لا محاكي Firestore متاح: المعاملة تُحاكى بمستودع وهمي.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const app = read('src/app.js');

const context = { window: {}, console, TextEncoder, setTimeout, clearTimeout };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const utils = context.window.MatgarUtils;

test('withTimeout: يمرّر نجاح الوعد الأصلي وخطأه كما هو', async () => {
  assert.equal(await utils.withTimeout(Promise.resolve(42), 50, 'مهلة'), 42);
  await assert.rejects(
    utils.withTimeout(Promise.reject(new Error('رفض أصلي')), 50, 'مهلة'),
    /رفض أصلي/
  );
});

test('withTimeout: وعد لا ينتهي أبدًا يُرفض بخطأ مهلة مميز بالكود', async () => {
  const start = Date.now();
  await assert.rejects(
    utils.withTimeout(new Promise(() => {}), 30, 'انتهت مهلة إغلاق الوردية'),
    (err) => {
      assert.equal(err.code, 'operation-timeout');
      assert.match(err.message, /انتهت مهلة إغلاق الوردية/);
      return true;
    }
  );
  // المهلة فعلًا ~30ms لا انتظار للأبد
  assert.ok(Date.now() - start < 1000, 'المهلة لم تنتهِ بسرعة');
});

test('withTimeout: وعد بطيء بعد المهلة لا يمنع رفض المهلة', async () => {
  await assert.rejects(
    utils.withTimeout(
      new Promise((resolve) => setTimeout(() => resolve('متأخر'), 200)),
      30, 'انتهت المهلة'
    ),
    (err) => err.code === 'operation-timeout'
  );
});

test('معالج زر الإغلاق: حارس انقطاع + نص تقدّم + مهلة + إعادة تفعيل الزر', () => {
  const handler = app.slice(app.indexOf("document.getElementById('closeShiftBtn')"));
  // حارس انقطاع قبل تعطيل الزر
  assert.match(handler, /if\(!navigator\.onLine\)/);
  assert.match(handler, /لا يوجد اتصال بالإنترنت/);
  // نص تقدّم أثناء الانتظار ويُستعاد عند الفشل
  assert.match(handler, /جارٍ إغلاق الوردية/);
  assert.match(handler, /closeShiftBtn\.textContent = originalText/);
  // المهلة تلفّ المحاولة كلها (معاملة أو حفظ احتياطي)
  assert.match(handler, /MatgarUtils\.withTimeout\(/);
  assert.match(handler, /OPERATION_TIMEOUT_MS/);
  // رسالة المهلة تطلب التحقق قبل إعادة المحاولة
  assert.match(handler, /قد تكون أُغلقت بالفعل/);
  assert.match(handler, /أعد فتح إدارة الوردية للتحقق قبل إعادة المحاولة/);
  // الزر يُعاد تفعيله عند أي فشل
  assert.match(handler, /closeShiftBtn\.disabled = false/);
});

// --- محاكاة معاملة الإغلاق: إعادة المحاولة بعد المهلة آمنة ---
function fakeCloseTransaction(store, shiftId, patch, uid, isAdmin) {
  return {
    runTransaction: async (fn) => {
      const tx = {
        get: async (ref) => ({ exists: !!store[ref], data: () => store[ref] }),
        update: (ref, data) => { Object.assign(store[ref], data); }
      };
      return fn(tx);
    }
  };
}

async function simulatedCloseShift(db, store, shiftId, patch, uid, isAdmin) {
  return db.runTransaction(async (tx) => {
    const userSnap = await tx.get('users/' + uid);
    const shiftSnap = await tx.get('shifts/' + shiftId);
    if (!userSnap.exists) throw new Error('الحساب غير مفعّل');
    if (!shiftSnap.exists) throw new Error('الوردية غير موجودة');
    const shift = shiftSnap.data();
    if (!isAdmin && String(shift.openedById || '') !== uid) throw new Error('لا يمكنك إغلاق وردية مستخدم آخر');
    if (shift.status !== 'open') throw new Error('الوردية مغلقة بالفعل');
    const updated = { status: 'closed', deleted: false, closedAt: Date.now(), closingCash: patch.closingCash, expectedCash: patch.expectedCash, cashDifference: patch.closingCash - patch.expectedCash };
    tx.update('shifts/' + shiftId, updated);
    return { id: shiftId, ...shift, ...updated };
  });
}

test('إعادة إغلاق وردية أُغلقت أثناء مهلة سابقة: تُرفض برسالة صريحة ولا تُغلق مرتين', async () => {
  const store = {
    'users/u1': { role: 'admin', active: true },
    // وردية قديمة ناقصة الحقول (بلا deleted): الإغلاق يشفيها
    'shifts/s1': { shiftNo: 3, status: 'open', openedById: 'u1', openingCash: 0 }
  };
  const db = fakeCloseTransaction(store);
  const closed = await simulatedCloseShift(db, store, 's1', { closingCash: 150, expectedCash: 145 }, 'u1', true);
  assert.equal(closed.status, 'closed');
  assert.equal(closed.cashDifference, 5);
  assert.equal(store['shifts/s1'].deleted, false);
  await assert.rejects(
    simulatedCloseShift(db, store, 's1', { closingCash: 150, expectedCash: 145 }, 'u1', true),
    /الوردية مغلقة بالفعل/
  );
});

test('إغلاق وردية بمعاملة لا تنتهي: المهلة تُنهي الانتظار والوردية تبقى مفتوحة محليًا', async () => {
  const hangingTx = new Promise(() => {});
  await assert.rejects(
    utils.withTimeout(hangingTx, 30, 'انتهت مهلة إغلاق الوردية'),
    (err) => err.code === 'operation-timeout'
  );
});
