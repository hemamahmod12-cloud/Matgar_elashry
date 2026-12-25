/* إصلاح Gemini — بند 2: حد الاستخدام لكل مستخدم على جهاز مشترك.
   المشكلة المجمّدة: عدّاد واحد في matgar-gemini-usage-v1 بصيغة
   {userId, day, count} يُستبدل عند تبديل المستخدم — بعد سؤال
   واحد من u2 صار استخدام u1 = 0 (كان 20) فيفسد حده.
   الإصلاح: العدّاد خريطة لكل مستخدم {day, users: {u1, u2}}،
   وسجل قديم بصيغة المستخدم الواحد يُهاجَر كما هو.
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

async function ask(ai, userId, nowMs, fetchImpl) {
  return ai.askGemini({
    key: 'k', question: 'سؤال', role: 'admin', contextText: '',
    fetchImpl, userId, nowMs
  });
}

test('بند 2: سؤال u2 لا يصفّر استخدام u1 (كان 20)', async () => {
  const { ai } = loadAssistant();
  const calls = { count: 0 };
  const fetchImpl = okFetch(calls);
  const limit = ai.AI_DAILY_LIMIT;
  for (let i = 0; i < limit; i++) {
    assert.equal((await ask(ai, 'u1', DAY1, fetchImpl)).ok, true);
  }
  assert.equal(ai.getDailyUsage('u1', DAY1), limit);
  assert.equal((await ask(ai, 'u2', DAY1, fetchImpl)).ok, true);
  assert.equal(ai.getDailyUsage('u2', DAY1), 1, 'استخدام u2 يُحسب له وحده');
  assert.equal(ai.getDailyUsage('u1', DAY1), limit, 'استخدام u1 يبقى 20 بعد سؤال u2');
  // u1 ما زال عند الحد: سؤاله التالي مرفوض بلا نداء للنموذج.
  const blocked = await ask(ai, 'u1', DAY1, fetchImpl);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.limitReached, true);
  assert.equal(calls.count, limit + 1, 'نداء واحد فقط لـ u2 بعد حد u1');
});

test('بند 2: تبديل المستخدمين ذهابًا وإيابًا يحفظ عدّاد كل منهما', async () => {
  const { ai } = loadAssistant();
  const fetchImpl = okFetch({ count: 0 });
  await ask(ai, 'u1', DAY1, fetchImpl);
  await ask(ai, 'u1', DAY1, fetchImpl);
  await ask(ai, 'u2', DAY1, fetchImpl);
  await ask(ai, 'u1', DAY1, fetchImpl);
  assert.equal(ai.getDailyUsage('u1', DAY1), 3);
  assert.equal(ai.getDailyUsage('u2', DAY1), 1);
  assert.equal(ai.getDailyUsage('u3', DAY1), 0);
});

test('بند 2: سجل قديم بصيغة المستخدم الواحد يُهاجَر ولا يُفقد', async () => {
  const { ai, store } = loadAssistant();
  store.set('matgar-gemini-usage-v1', JSON.stringify({ userId: 'u1', day: '2026-12-24', count: 20 }));
  assert.equal(ai.getDailyUsage('u1', DAY1), 20, 'السجل القديم يُقرأ كما هو');
  const fetchImpl = okFetch({ count: 0 });
  assert.equal((await ask(ai, 'u2', DAY1, fetchImpl)).ok, true);
  assert.equal(ai.getDailyUsage('u1', DAY1), 20, 'هجرة السجل القديم لا تصفّر u1');
  assert.equal(ai.getDailyUsage('u2', DAY1), 1);
  assert.equal((await ask(ai, 'u1', DAY1, fetchImpl)).ok, false, 'u1 عند حده القديم');
});

test('بند 2: اليوم الجديد يصفّر عدّاد كل المستخدمين معًا', async () => {
  const { ai } = loadAssistant();
  const fetchImpl = okFetch({ count: 0 });
  await ask(ai, 'u1', DAY1, fetchImpl);
  await ask(ai, 'u2', DAY1, fetchImpl);
  assert.equal(ai.getDailyUsage('u1', DAY2), 0);
  assert.equal(ai.getDailyUsage('u2', DAY2), 0);
  assert.equal((await ask(ai, 'u1', DAY2, fetchImpl)).ok, true);
  assert.equal(ai.getDailyUsage('u1', DAY2), 1);
  assert.equal(ai.getDailyUsage('u2', DAY2), 0);
});
