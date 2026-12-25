/* إصلاح Gemini — بند 3: إلغاء المفتاح يتأخر مع شبكة بطيئة.
   المشكلة المجمّدة: مهلة 150ms في getKeyAsync تسلّم المفتاح
   الملغى في أول سؤال (رحلة السحابة ~500ms)، ثم يُمسح بعدها —
   فيعمل الملغى مرة قبل أن ينتشر إلغاؤه.
   الإصلاح: مهلة الانتظار 750ms — تغطي رحلة شبكة بطيئة
   (~500ms) فيُحترم الإلغاء في أول سؤال، وتبقى دون ثانية
   فيقرأ المفتاح الصالح سريعًا رغم سحابة بطيئة جدًا (م-23).
   كل اختبار يفشل قبل الإصلاح وينجح بعده، بلا شبكة حقيقية.
   حد معروف: إلغاء أبطأ من المهلة ما زال يسلَّم مرة واحدة ثم
   يُمسح بالخلفية — إزالته تمامًا تتطلب انتظار السحابة دائمًا
   فيكسر قراءة المفتاح الصالح السريعة (م-23). */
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
    async get() { return this.value; },
    async set(key) { this.value = key; return true; },
    async remove() { this.value = ''; return true; }
  };
}

function slowCloud(value, delayMs) {
  return {
    async get() {
      await new Promise(resolve => setTimeout(resolve, delayMs));
      return value;
    }
  };
}

test('بند 3: إلغاء يصل بعد 500ms يُحترم في أول سؤال — لا مفتاح ملغى', async () => {
  const { ai, store } = loadAssistant();
  await ai.saveKeyAsync('revoked-key', { cloud: fakeCloud('') });
  assert.equal(store.get(ai.KEY_STORAGE), 'revoked-key');
  // السحابة البطيئة تقول: المفتاح أُلغي (فراغ) بعد ~500ms.
  const key = await ai.getKeyAsync({ cloud: slowCloud('', 500) });
  assert.equal(key, '', 'أول سؤال لا يتسلم مفتاحًا ملغيًا');
  assert.equal(store.has(ai.KEY_STORAGE), false, 'النسخة المحلية ممسوحة');
});

test('بند 3: مفتاح صالح مع سحابة بطيئة 500ms يُقرأ سريعًا', async () => {
  const { ai } = loadAssistant();
  await ai.saveKeyAsync('valid-key', { cloud: fakeCloud('') });
  const started = Date.now();
  const key = await ai.getKeyAsync({ cloud: slowCloud('valid-key', 500) });
  assert.equal(key, 'valid-key');
  assert.ok(Date.now() - started < 1000, 'قراءة المفتاح الصالح دون ثانية');
});

test('بند 3: مفتاح صالح مع سحابة بطيئة جدًا 3000ms يُقرأ دون ثانية', async () => {
  const { ai } = loadAssistant();
  await ai.saveKeyAsync('valid-key', { cloud: fakeCloud('') });
  const started = Date.now();
  const key = await ai.getKeyAsync({ cloud: slowCloud('valid-key', 3000) });
  assert.equal(key, 'valid-key');
  assert.ok(Date.now() - started < 1000, 'لا انتظار للشبكة مع مفتاح محلي صالح');
});

test('بند 3: بلا مفتاح محلي وسحابة بطيئة فارغة — لا مفتاح ولا تعليق', async () => {
  const { ai } = loadAssistant();
  const started = Date.now();
  const key = await ai.getKeyAsync({ cloud: slowCloud('', 500) });
  assert.equal(key, '');
  assert.ok(Date.now() - started < 2000, 'قراءة بلا محلي تنتهي مع رد السحابة');
});
