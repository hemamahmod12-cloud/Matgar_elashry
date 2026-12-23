/* «المنصة بتقف» 2026-12-20 — شاشة المطبخ KDS:
   تحديث حالة المطبخ/التوصيل كان ينتظر Firestore بلا مهلة، فتعليق
   الشبكة يعلّق الزر للأبد (حارس advancing لا يتحرر) بلا أي رسالة.
   الإصلاح: مهلة 15 ثانية برسالة عربية صريحة + رسم فوري متفائل.
   مختبر على فاتورة قديمة ناقصة الحقول وشبكة معلّقة لا ترد أبدًا. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadRepoWithHungNetwork() {
  const timers = [];
  const hungUpdate = () => new Promise(() => {}); // شبكة معلّقة: لا نجاح ولا فشل
  const fakeDoc = () => ({ update: hungUpdate, collection: () => ({ doc: fakeDoc }) });
  const context = {
    console,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    window: {
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
      clearTimeout: () => {},
      firebase: {
        firestore: Object.assign(
          () => ({ collection: () => ({ doc: fakeDoc }) }),
          { FieldValue: { serverTimestamp: () => 0 } }
        )
      }
    }
  };
  vm.createContext(context);
  vm.runInContext(read('src/collections-repository.js'), context);
  return { repo: context.window.MatgarCollections, timers };
}

test('مطبخ: تحديث معلّق ينتهي بمهلة ورسالة صريحة لا تعليق للأبد', async () => {
  const { repo, timers } = loadRepoWithHungNetwork();
  // فاتورة قديمة: بلا kitchenStatus أصلًا — المسار نفسه.
  const pending = repo.updateSaleKitchenStatus('legacy-sale-1004', { kitchenStatus: 'preparing', kitchenUpdatedAt: 1 });
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 15000);
  timers[0].fn(); // انتهاء المهلة
  await assert.rejects(pending, /انتهت مهلة تحديث حالة المطبخ/);
});

test('توصيل: طلب «في الطريق» المعلّق له مخرج بمهلة ورسالة', async () => {
  const { repo, timers } = loadRepoWithHungNetwork();
  const pending = repo.updateDeliveryStatus('legacy-sale-1003', 'delivered');
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 15000);
  timers[0].fn();
  await assert.rejects(pending, /انتهت مهلة تحديث حالة التوصيل/);
});

test('واجهة: رسم فوري متفائل عند ضغط بدء التحضير/تم التسليم', () => {
  const app = read('src/app.js');
  // وضع المطبخ المبسط (2026-12-23): الحالة المتفائلة هي نهاية خطة
  // الضغطة (خطوة مهنية أو «تم» حتى التسليم)، والرسم قبل أي كتابة.
  assert.match(app, /sale\.kitchenStatus = plan\[plan\.length - 1\];\s*\n\s*sale\.kitchenUpdatedAt = Date\.now\(\);\s*\n\s*renderKitchen\(\);/);
  assert.match(app, /sale\.deliveryStatus = current\.next;\s*\n\s*renderDeliveryBoard\(\);/);
});
