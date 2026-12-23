/* رسائل خطأ المساعد المحددة (2026-12-23): على جهاز صاحب المنصة
   ظهر «نموذج Gemini غير متاح حاليًا» بعد 404 على النموذجين،
   بلا أي تسمية للسبب — فظن أن اسم النموذج هو المشكلة. الإصلاح:
   الرسالة تسمّي ما فشل بالضبط: عند 404 تذكر النموذجين المجرَّبين
   (gemini-3.5-flash-lite ثم gemini-3.6-flash)؛ عند 400/401/403 تقول
   إن المفتاح غير صحيح وتطلب نسخ مفتاح جديد من AI Studio؛ عند
   429 تقول إن حصة الخطة المجانية انتهت. المفتاح لا يظهر أبدًا
   في أي رسالة. (2026-12-23 لاحقًا: النموذجان نفسيهما تغيّرا —
   2.0 أُغلق و2.5 مغلق أمام الجدد — فصارا 3.5-flash-lite
   ثم 3.6-flash؛ انظر ai-assistant.js.) */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

function loadAssistant(extra = {}) {
  const store = new Map();
  const context = {
    console, setTimeout, clearTimeout, AbortController,
    window: {
      localStorage: {
        getItem: key => (store.has(key) ? store.get(key) : null),
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => store.delete(key)
      },
      ...extra
    }
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(read('src/ai-assistant.js'), context);
  return { ai: context.window.MatgarAI, store };
}

test('404 على النموذجين: الرسالة تسمّي النموذجين المجرَّبين', async () => {
  const { ai } = loadAssistant();
  const both404 = async () => ({ ok: false, status: 404, json: async () => ({}) });
  const result = await ai.askGemini({ key: 'k', question: 'س', fetchImpl: both404 });
  assert.equal(result.ok, false);
  assert.match(result.message, /gemini-3\.5-flash-lite/);
  assert.match(result.message, /gemini-3\.6-flash/);
  assert.doesNotMatch(result.message, /حاول مرة أخرى بعد قليل\.$/);
});

test('404 على الأساسي ونجاح البديل: يرد بالبديل بلا رسالة خطأ', async () => {
  const { ai } = loadAssistant();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    if (calls.length === 1) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: 'تمام.' }] } }] }) };
  };
  const result = await ai.askGemini({ key: 'k', question: 'س', fetchImpl });
  assert.equal(result.ok, true);
  assert.equal(result.answer, 'تمام.');
  assert.equal(calls.length, 2);
});

test('400/401/403: الرسالة تقول إن المفتاح غير صحيح وتطلب نسخه من AI Studio', async () => {
  const { ai } = loadAssistant();
  for (const status of [400, 401, 403]) {
    const byStatus = async () => ({ ok: false, status, json: async () => ({}) });
    const result = await ai.askGemini({ key: 'secret-key-xyz', question: 'س', fetchImpl: byStatus });
    assert.equal(result.ok, false);
    assert.match(result.message, /المفتاح غير صحيح/);
    assert.match(result.message, /AI Studio/);
    assert.doesNotMatch(result.message, /secret-key-xyz/, 'المفتاح ظهر في رسالة الخطأ');
  }
});

test('429: الرسالة تقول إن حصة الخطة المجانية انتهت', async () => {
  const { ai } = loadAssistant();
  const byStatus = async () => ({ ok: false, status: 429, json: async () => ({}) });
  const result = await ai.askGemini({ key: 'k', question: 'س', fetchImpl: byStatus });
  assert.equal(result.ok, false);
  assert.match(result.message, /الخطة المجانية/);
  assert.match(result.message, /انتهت|وصلت لحد/);
});

test('أسماء النماذج حالية (3.5-flash-lite ثم 3.6-flash)، والمفتاح لا يُسجَّل ولا يظهر في أي رسالة', async () => {
  const { ai } = loadAssistant();
  assert.equal(ai.MODEL, 'gemini-3.5-flash-lite');
  assert.equal(ai.FALLBACK_MODEL, 'gemini-3.6-flash');
  const src = read('src/ai-assistant.js');
  assert.doesNotMatch(src, /console\.log\(.*key|console\.log\(.*المفتاح/);
  const failing = async () => ({ ok: false, status: 500, json: async () => ({}) });
  const result = await ai.askGemini({ key: 'secret-key-xyz', question: 'س', fetchImpl: failing });
  assert.doesNotMatch(result.message, /secret-key-xyz/);
});
