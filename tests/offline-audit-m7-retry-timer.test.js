/* م-7: nextAttemptAt كان يُضبط بلا أي مؤقّت — فاتورة فشلت فشلًا
   عابرًا تنتظر رغم عودة الخادم حتى حدث online/فتح/يدوي. الآن
   مؤقّت بأقرب nextAttemptAt يعيد المزامنة وحده. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { createCashier, createQueue } = require('./offline-audit-harness.cjs');

const root = path.resolve(__dirname, '..');
const flush = async () => { for (let i = 0; i < 5; i += 1) await new Promise(r => setImmediate(r)); };
const record = (id, extra = {}) => ({
  clientOperationId: id, status: 'pending', attempts: 0, nextAttemptAt: 0,
  createdAt: Date.now(),
  payload: {
    cashierId: 'cashier-1', cashierName: 'كاشير', shiftId: 'shift-1',
    items: [{ productId: 'p1', name: 'شاي', price: 10, qty: 1 }], total: 10
  },
  ...extra
});

test('م-7: أقرب nextAttemptAt من سجلات قديمة/فاسدة النوع', () => {
  const context = { window: {}, console };
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, 'src/shared-utils.js'), 'utf8'), context);
  const delay = context.window.MatgarUtils.nextOfflineRetryDelayMs;
  assert.equal(typeof delay, 'function');
  const now = 1000000;
  assert.equal(delay([], now), null);
  assert.equal(delay(null, now), null);
  assert.equal(delay([record('a', { nextAttemptAt: now - 5 })], now), null, 'المستحق الآن لا مؤقّت له');
  assert.equal(delay([
    record('a', { nextAttemptAt: now + 30000 }),
    record('b', { nextAttemptAt: String(now + 5000) }),
    record('c', { status: 'failed', nextAttemptAt: now + 1000 }),
    record('d', { attempts: 5, nextAttemptAt: now + 1000 }),
    record('e', { attempts: 'x', nextAttemptAt: 'غدًا' }),
    record('f', { status: 'weird', nextAttemptAt: now + 1000 })
  ], now), 5000, 'الأقرب بين المنتظرين فقط، والنصي الرقمي يُقرأ');
});

test('م-7: فشل عابر يجدول مؤقّتًا يعيد المزامنة وحده عند الاستحقاق', async () => {
  const queue = createQueue([record('op-1')]);
  let attempts = 0;
  const { api, calls } = createCashier({
    extract: ['syncOfflineSales', 'scheduleOfflineRetry'],
    queue,
    openShift: { id: 'shift-1', status: 'open' },
    confirmSaleImpl: async () => {
      attempts += 1;
      if (attempts === 1) throw new Error('unavailable');
      return { id: 'sale-1' };
    }
  });
  await api.syncOfflineSales(false);
  await flush();
  assert.equal(attempts, 1);
  assert.equal(queue.store.get('op-1').status, 'pending');
  const timer = calls.timers.filter(t => !t.cleared).at(-1);
  assert.ok(timer, 'مؤقّت إعادة محاولة مجدول بعد الفشل العابر');
  assert.ok(timer.ms > 0 && timer.ms <= 60000, `مهلة المؤقّت معقولة: ${timer.ms}`);

  timer.fn();
  await flush();
  // الاستحقاق لم يحن بعد في الزمن الحقيقي (nextAttemptAt مستقبلي)
  // فالمؤقّت المبكر يعيد الجدولة ولا يبيع قبل وقته؛ نقدّم الوقت
  // يدويًا كما لو مرّت المهلة ثم نطلق المؤقّت الجديد.
  queue.store.get('op-1').nextAttemptAt = 0;
  const timer2 = calls.timers.filter(t => !t.cleared).at(-1);
  assert.ok(timer2 && timer2 !== timer, 'إطلاق مبكر يعيد الجدولة لا يضيع');
  timer2.fn();
  await flush();
  assert.equal(attempts, 2, 'المؤقّت أعاد المزامنة دون تدخل');
  assert.equal(queue.store.has('op-1'), false, 'الفاتورة زُومنت وحُذفت من الطابور');
});

test('م-7: فاتورة مستقبلية الاستحقاق وحدها تجدول مؤقّتًا عند الفحص', async () => {
  const queue = createQueue([record('op-future', { nextAttemptAt: Date.now() + 30000 })]);
  const { api, calls } = createCashier({
    extract: ['syncOfflineSales', 'scheduleOfflineRetry'],
    queue,
    openShift: { id: 'shift-1', status: 'open' }
  });
  await api.syncOfflineSales(false);
  await flush();
  assert.equal(calls.confirmSale.length, 0, 'لا مزامنة قبل الاستحقاق');
  const timer = calls.timers.filter(t => !t.cleared).at(-1);
  assert.ok(timer, 'مؤقّت مجدول رغم غياب مستحق الآن');
  assert.ok(timer.ms > 20000 && timer.ms <= 30000, `بأقرب استحقاق: ${timer.ms}`);
});
