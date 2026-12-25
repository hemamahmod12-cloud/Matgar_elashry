/* إصلاح Gemini — بند 1: مفتاح «محلي فقط» يُمسح عند فشل الحفظ السحابي.
   المشكلة المجمّدة: saveKeyAsync يضع بصمة «من السحابة» قبل تأكيد
   الحفظ السحابي؛ فإن فشل الحفظ ثم جاءت السحابة فارغة، يمسح
   refreshKeyFromCloud المفتاح المحلي رغم وعد «محلي فقط».
   الإصلاح: البصمة لا تُثبت إلا بعد تأكيد السحابة أنها تحفظ
   المفتاح نفسه؛ وفشل الحفظ يجعل المفتاح محليًا فقط بلا بصمة.
   كل اختبار يفشل قبل الإصلاح وينجح بعده، بلا شبكة حقيقية. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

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

test('بند 1: حفظ فشل سحابيًا ثم سحابة فارغة — المفتاح المحلي يبقى', async () => {
  const { ai, store } = loadAssistant();
  const cloud = fakeCloud('');
  cloud.set = async () => { throw new Error('denied'); };
  const result = await ai.saveKeyAsync('local-only-key', { cloud });
  assert.deepEqual(plain(result), { ok: true, cloudOk: false });
  assert.equal(store.get(ai.KEY_STORAGE), 'local-only-key');
  // السحابة فارغة (لا مفتاح فيها أصلًا): المحلي فقط لا يُمسح.
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud('') }), 'local-only-key');
  assert.equal(store.get(ai.KEY_STORAGE), 'local-only-key');
});

test('بند 1: كتابة سحابية تكذب في قراءة التحقق — المفتاح المحلي يبقى', async () => {
  const { ai, store } = loadAssistant();
  const lying = fakeCloud('other-key');
  lying.set = async () => true; // يدّعي النجاح لكن القراءة لا تطابق
  const result = await ai.saveKeyAsync('local-only-key', { cloud: lying });
  assert.deepEqual(plain(result), { ok: true, cloudOk: false });
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud('') }), 'local-only-key');
  assert.equal(store.get(ai.KEY_STORAGE), 'local-only-key');
});

test('بند 1: حفظ بلا سحابة ثم سحابة فارغة — المفتاح المحلي يبقى', async () => {
  const { ai, store } = loadAssistant();
  assert.deepEqual(plain(await ai.saveKeyAsync('offline-key')), { ok: true, cloudOk: false });
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud('') }), 'offline-key');
  assert.equal(store.get(ai.KEY_STORAGE), 'offline-key');
});

test('بند 1: حفظ ناجح سحابيًا ما زال يُثبت البصمة فينتشر إلغاؤه', async () => {
  const { ai, store } = loadAssistant();
  const cloud = fakeCloud('');
  assert.deepEqual(plain(await ai.saveKeyAsync('cloud-key', { cloud })), { ok: true, cloudOk: true });
  assert.equal(store.get(ai.KEY_STORAGE), 'cloud-key');
  // إلغاء سحابي حقيقي (سحابة فارغة بعد حفظ ناجح) يمسح المحلي.
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud('') }), '');
  assert.equal(store.has(ai.KEY_STORAGE), false);
});
