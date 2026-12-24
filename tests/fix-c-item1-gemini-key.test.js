/* إصلاح C — بند 1: مفتاح Gemini بلا حد استخدام، وتدويره لا يصل للأجهزة.
   - حد يومي لكل مستخدم (20 سؤالًا) برسالة عربية واضحة عند بلوغه.
   - بصمة للمفتاح: إن تغيّر مفتاح السحابة يستبدل المحلي (التدوير يصل
     لكل جهاز) بدل بقاء المفتاح القديم محليًا للأبد.
   - سجل استخدام فاسد/قديم يُقرأ صفرًا لا يكسر المساعد.
   كل اختبار يفشل قبل الإصلاح وينجح بعده، بلا شبكة حقيقية. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadAssistant() {
  const store = new Map();
  const context = {
    console, setTimeout, clearTimeout, AbortController,
    window: {
      localStorage: {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
      }
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/ai-assistant.js'), context);
  return { ai: context.window.MatgarAI, store };
}

function fakeCloud(initial) {
  return {
    value: initial === undefined ? '' : initial,
    getCalls: 0,
    async get() { this.getCalls++; return this.value; },
    async set(key) { this.value = key; return true; },
    async remove() { this.value = ''; return true; }
  };
}

function okFetch(calls) {
  return async () => {
    calls.count++;
    return {
      ok: true,
      status: 200,
      async json() {
        return { candidates: [{ content: { parts: [{ text: 'رد تجريبي' }] } }] };
      }
    };
  };
}

const DAY1 = new Date(2026, 11, 24, 10, 0, 0).getTime();
const DAY2 = DAY1 + 24 * 60 * 60 * 1000;

test('بند 1: تدوير مفتاح السحابة يستبدل المفتاح المحلي القديم', async () => {
  const { ai, store } = loadAssistant();
  const cloud = fakeCloud('new-key-xyz');
  ai.saveKey('old-key-abc', {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  });
  const key = await ai.getKeyAsync({ cloud });
  assert.equal(key, 'new-key-xyz', 'المفتاح الجديد من السحابة هو المستخدم');
  assert.equal(ai.getKey(), 'new-key-xyz', 'النسخة المحلية تحدثت بالمدوَّر');
});

test('بند 1: مفتاح سحابة مطابق لا يعيد كتابة المحلي', async () => {
  const { ai, store } = loadAssistant();
  const storage = {
    getItem: k => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: k => store.delete(k)
  };
  ai.saveKey('same-key', storage);
  const cloud = fakeCloud('same-key');
  const key = await ai.getKeyAsync({ cloud, storage });
  assert.equal(key, 'same-key');
  assert.equal(cloud.getCalls, 1);
});

test('بند 1: سحابة فارغة تُبقي المحلي، وفشل السحابة يُبقي المحلي', async () => {
  const { ai } = loadAssistant();
  const storage = {
    getItem: k => (k === 'matgar-gemini-key-v1' ? 'local-key' : null),
    setItem: () => {}, removeItem: () => {}
  };
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud(''), storage }), 'local-key');
  const failing = { async get() { throw new Error('offline'); } };
  assert.equal(await ai.getKeyAsync({ cloud: failing, storage }), 'local-key');
});

test('بند 1: الحد اليومي 20 سؤالًا لكل مستخدم برسالة واضحة', async () => {
  const { ai } = loadAssistant();
  const calls = { count: 0 };
  const fetchImpl = okFetch(calls);
  const limit = ai.AI_DAILY_LIMIT;
  assert.ok(Number.isInteger(limit) && limit > 0, 'حد يومي معلن');
  for (let i = 0; i < limit; i++) {
    const result = await ai.askGemini({
      key: 'k', question: 'سؤال ' + i, role: 'admin', contextText: '',
      fetchImpl, userId: 'u1', nowMs: DAY1
    });
    assert.equal(result.ok, true, 'السؤال ' + (i + 1) + ' مسموح');
  }
  assert.equal(calls.count, limit);
  const blocked = await ai.askGemini({
    key: 'k', question: 'سؤال زائد', role: 'admin', contextText: '',
    fetchImpl, userId: 'u1', nowMs: DAY1
  });
  assert.equal(blocked.ok, false, 'السؤال بعد الحد مرفوض');
  assert.equal(calls.count, limit, 'لا نداء للنموذج بعد الحد');
  assert.match(blocked.message, /للحد اليومي/, 'رسالة الحد واضحة بالعربية');
  assert.ok(blocked.message.includes(String(limit)), 'الرسالة تذكر الحد');
});

test('بند 1: الحد لكل مستخدم ويتجدد في اليوم التالي', async () => {
  const { ai } = loadAssistant();
  const calls = { count: 0 };
  const fetchImpl = okFetch(calls);
  const limit = ai.AI_DAILY_LIMIT;
  for (let i = 0; i < limit; i++) {
    await ai.askGemini({ key: 'k', question: 'س', role: 'admin', contextText: '', fetchImpl, userId: 'u1', nowMs: DAY1 });
  }
  const other = await ai.askGemini({ key: 'k', question: 'س', role: 'admin', contextText: '', fetchImpl, userId: 'u2', nowMs: DAY1 });
  assert.equal(other.ok, true, 'مستخدم آخر له حد مستقل');
  const nextDay = await ai.askGemini({ key: 'k', question: 'س', role: 'admin', contextText: '', fetchImpl, userId: 'u1', nowMs: DAY2 });
  assert.equal(nextDay.ok, true, 'اليوم التالي حد جديد');
});

test('بند 1: سجل استخدام فاسد لا يكسر المساعد', async () => {
  const { ai, store } = loadAssistant();
  store.set('matgar-gemini-usage-v1', '{فساد');
  const calls = { count: 0 };
  const result = await ai.askGemini({
    key: 'k', question: 'س', role: 'admin', contextText: '',
    fetchImpl: okFetch(calls), userId: 'u1', nowMs: DAY1
  });
  assert.equal(result.ok, true, 'سجل فاسد يُقرأ صفرًا');
  assert.equal(typeof ai.getDailyUsage === 'function', true);
  assert.equal(ai.getDailyUsage('u1', DAY1), 1);
});

test('بند 1: بصمة المفتاح تميّز المفاتيح المختلفة وتثبت للمطابق', () => {
  const { ai } = loadAssistant();
  assert.equal(typeof ai.keyFingerprint, 'function');
  assert.notEqual(ai.keyFingerprint('key-one'), ai.keyFingerprint('key-two'));
  assert.equal(ai.keyFingerprint('same'), ai.keyFingerprint('same'));
  assert.equal(ai.keyFingerprint(''), ai.keyFingerprint(''));
});
