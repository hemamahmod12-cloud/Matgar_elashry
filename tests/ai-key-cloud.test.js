/* مفتاح Gemini في السحابة (2026-12-23، بقرار صاحب المنصة):
   المشكلة المجمّدة: المفتاح كان في localStorage على الجهاز فقط،
   فأبو يضيفه من جديد على كل جهاز/متصفح. الإصلاح: مستند
   stores/main/adminSecrets/aiKey للمدير بس (القواعد تمنع
   الكاشير)، مع نسخة محلية للاستخدام دون اتصال. المفتاح لا يظهر
   في سجل مراجعة ولا نسخة احتياطية ولا تطبيع ولا سجل أخطاء.
   هذا لا يصلح خطأ 404 الحالي — الـ404 مشكلة المفتاح/مشروعه
   عند Google، وخطوته في AI Studio كما هي. */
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

// مخزن سحابي وهمي بمفاتيح قابلة للكسر — يحاكي Firestore دون شبكة.
function fakeCloud(initial) {
  const cloud = {
    value: initial === undefined ? '' : initial,
    getCalls: 0, setCalls: 0, removeCalls: 0,
    failGet: false, failSet: false, failRemove: false,
    lastSet: null,
    async get() {
      this.getCalls++;
      if (this.failGet) throw new Error('offline');
      return this.value;
    },
    async set(key) {
      this.setCalls++;
      this.lastSet = key;
      if (this.failSet) throw new Error('denied');
      this.value = key;
      return true;
    },
    async remove() {
      this.removeCalls++;
      if (this.failRemove) throw new Error('denied');
      this.value = '';
      return true;
    }
  };
  return cloud;
}

/* ---------- القراءة: محلي أولًا ثم السحابة ---------- */

test('مفتاح مفقود محليًا يُجلب من السحابة وتُحفظ نسخة محلية', async () => {
  const { ai, store } = loadAssistant();
  const cloud = fakeCloud('cloud-key-abc');
  const value = await ai.getKeyAsync({ cloud });
  assert.equal(value, 'cloud-key-abc');
  assert.equal(cloud.getCalls, 1);
  assert.equal(store.get(ai.KEY_STORAGE), 'cloud-key-abc');
  // بند 1 (إصلاح C): كل قراءة تتحقق من السحابة للتدوير —
  // المرة التالية تقرأ السحابة أيضًا (getCalls=1) لا المحلي فقط.
  cloud.getCalls = 0;
  assert.equal(await ai.getKeyAsync({ cloud }), 'cloud-key-abc');
  assert.equal(cloud.getCalls, 1);
});

test('مفتاح محلي موجود والسحابة بمفتاح مختلف: التدوير يستبدل المحلي', async () => {
  const { ai, store } = loadAssistant();
  ai.saveKey('local-key');
  const cloud = fakeCloud('cloud-key-abc');
  assert.equal(await ai.getKeyAsync({ cloud }), 'cloud-key-abc');
  assert.equal(cloud.getCalls, 1);
  assert.equal(store.get(ai.KEY_STORAGE), 'cloud-key-abc');
});

test('مفتاح محلي موجود والسحابة بنفس المفتاح: يبقى المحلي بلا كتابة', async () => {
  const { ai, store } = loadAssistant();
  ai.saveKey('same-key');
  const cloud = fakeCloud('same-key');
  assert.equal(await ai.getKeyAsync({ cloud }), 'same-key');
  assert.equal(cloud.getCalls, 1);
  assert.equal(store.get(ai.KEY_STORAGE), 'same-key');
});

test('بلا اتصال (السحابة ترمي) يفشل بهدوء بلا تعليق وبلا رمي', async () => {
  const { ai } = loadAssistant();
  const cloud = fakeCloud('cloud-key-abc');
  cloud.failGet = true;
  assert.equal(await ai.getKeyAsync({ cloud }), '');
});

test('بلا مخزن سحابي محقون (مسار الكاشير) لا يحاول السحابة', async () => {
  const { ai } = loadAssistant();
  assert.equal(await ai.getKeyAsync(), '');
  assert.equal(await ai.getKeyAsync({ cloud: null }), '');
  assert.equal(await ai.getKeyAsync({ cloud: 'not-an-object' }), '');
});

test('مستند سحابي قديم/ناقص: بلا مفتاح أو فراغات = لا مفتاح', async () => {
  const { ai } = loadAssistant();
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud('') }), '');
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud('   ') }), '');
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud(null) }), '');
  assert.equal(await ai.getKeyAsync({ cloud: fakeCloud(undefined) }), '');
  // مفتاح بفراغات يُقصّ قبل الحفظ المحلي.
  const cloud = fakeCloud('  spaced-key  ');
  assert.equal(await ai.getKeyAsync({ cloud }), 'spaced-key');
});

test('المخزن المحقون عبر setCloudKeyStore يُستخدم عند غياب الخيار', async () => {
  const { ai } = loadAssistant();
  const cloud = fakeCloud('injected-key');
  ai.setCloudKeyStore(cloud);
  assert.equal(await ai.getKeyAsync(), 'injected-key');
  ai.setCloudKeyStore(null);
  ai.clearKey(); // امسح النسخة المحلية المخزنة حتى يُختبر غياب السحابة فعلًا
  assert.equal(await ai.getKeyAsync(), '');
  ai.setCloudKeyStore('not-an-object');
  assert.equal(await ai.getKeyAsync(), '');
});

/* ---------- الحفظ: الاثنان مع قراءة تحقق ---------- */

test('حفظ يكتب المحلي والسحابة ويتحقق بالقراءة', async () => {
  const { ai, store } = loadAssistant();
  const cloud = fakeCloud('');
  const result = await ai.saveKeyAsync('  new-key-1  ', { cloud });
  assert.deepEqual(plain(result), { ok: true, cloudOk: true });
  assert.equal(store.get(ai.KEY_STORAGE), 'new-key-1');
  assert.equal(cloud.lastSet, 'new-key-1');
  assert.equal(cloud.value, 'new-key-1');
  assert.ok(cloud.getCalls >= 1, 'لا قراءة تحقق بعد الكتابة السحابية');
});

test('فشل السحابة عند الحفظ: المحلي ينجح وتُقال الحقيقة', async () => {
  const { ai, store } = loadAssistant();
  const cloud = fakeCloud('');
  cloud.failSet = true;
  const result = await ai.saveKeyAsync('k2', { cloud });
  assert.deepEqual(plain(result), { ok: true, cloudOk: false });
  assert.equal(store.get(ai.KEY_STORAGE), 'k2');
  // قراءة تحقق لا تطابق المكتوب = cloudOk false رغم نجاح الكتابة.
  const lying = fakeCloud('other');
  lying.set = async key => { lying.setCalls++; lying.lastSet = key; return true; };
  assert.deepEqual(plain(await ai.saveKeyAsync('k3', { cloud: lying })), { ok: true, cloudOk: false });
});

test('حفظ بلا سحابة (دون اتصال): محلي فقط، بلا رمي', async () => {
  const { ai, store } = loadAssistant();
  assert.deepEqual(plain(await ai.saveKeyAsync('offline-key')), { ok: true, cloudOk: false });
  assert.equal(store.get(ai.KEY_STORAGE), 'offline-key');
});

test('حفظ مفتاح فارغ لا يكتب شيئًا في أي مكان', async () => {
  const { ai, store } = loadAssistant();
  const cloud = fakeCloud('');
  assert.deepEqual(plain(await ai.saveKeyAsync('   ', { cloud })), { ok: false, cloudOk: false });
  assert.deepEqual(plain(await ai.saveKeyAsync('', { cloud })), { ok: false, cloudOk: false });
  assert.equal(cloud.setCalls, 0);
  assert.equal(store.has(ai.KEY_STORAGE), false);
});

/* ---------- المسح: الاثنان ---------- */

test('مسح يمسح المحلي والسحابة', async () => {
  const { ai, store } = loadAssistant();
  ai.saveKey('to-delete');
  const cloud = fakeCloud('to-delete');
  const result = await ai.clearKeyAsync({ cloud });
  assert.deepEqual(plain(result), { ok: true, cloudOk: true });
  assert.equal(store.has(ai.KEY_STORAGE), false);
  assert.equal(cloud.value, '');
  assert.equal(cloud.removeCalls, 1);
});

test('فشل مسح السحابة: المحلي يُمسح وتُقال الحقيقة', async () => {
  const { ai, store } = loadAssistant();
  ai.saveKey('to-delete');
  const cloud = fakeCloud('to-delete');
  cloud.failRemove = true;
  const result = await ai.clearKeyAsync({ cloud });
  assert.deepEqual(plain(result), { ok: true, cloudOk: false });
  assert.equal(store.has(ai.KEY_STORAGE), false);
});

test('مسح بلا سحابة: محلي فقط، cloudOk true (لا شيء ليُمسح)', async () => {
  const { ai } = loadAssistant();
  ai.saveKey('x');
  assert.deepEqual(plain(await ai.clearKeyAsync()), { ok: true, cloudOk: true });
  assert.equal(ai.getKey(), '');
});

/* ---------- التوافق مع القديم ---------- */

test('مفتاح قديم محلي فقط ما زال يعمل بالدوال المتزامنة', () => {
  const { ai, store } = loadAssistant();
  assert.equal(ai.saveKey('legacy-key'), true);
  assert.equal(ai.getKey(), 'legacy-key');
  assert.equal(ai.clearKey(), true);
  assert.equal(store.has(ai.KEY_STORAGE), false);
  assert.equal(ai.CLOUD_KEY_DOC, 'aiKey');
});

/* ---------- الربط: القواعد والتطبيق والاستثناءات ---------- */

test('القواعد: قراءة المفتاح لكل موظف، والكتابة للمدير فقط', () => {
  const rules = read('firestore.rules');
  const at = rules.indexOf('match /adminSecrets/{secretId}');
  assert.ok(at >= 0, 'لا يوجد مسار adminSecrets في القواعد');
  const block = rules.slice(at, rules.indexOf('}', rules.indexOf('allow delete', at)) + 1);
  assert.match(block, /allow get: if isStaff\(storeId\) && secretId == 'aiKey'/);
  assert.match(block, /allow create, update: if isAdmin\(storeId\) && secretId == 'aiKey'/);
  assert.match(block, /request\.resource\.data\.key is string/);
  assert.match(block, /allow delete: if isAdmin\(storeId\) && secretId == 'aiKey'/);
  assert.doesNotMatch(block, /allow list/);
});

test('التطبيق: المخزن السحابي لكل موظف ويُحقن عند الدخول ويُسحب عند الخروج', () => {
  const app = read('src/app.js');
  assert.match(app, /MatgarCollections\.collection\('adminSecrets'\)\.doc\('aiKey'\)/);
  assert.match(app, /setCloudKeyStore\(staffOnline \? aiKeyCloudStore : null\)/);
  assert.match(app, /syncAiKeyCloudStore\(\);/);
  // يُستدعى في showApp (بعد الدخول) وفي logout (بعد تصفير المستخدم).
  const showAppAt = app.indexOf('function showApp(){');
  assert.ok(app.indexOf('syncAiKeyCloudStore();', showAppAt) > showAppAt, 'لا ربط عند الدخول');
  const logoutAt = app.indexOf('function logout(reason){');
  assert.ok(app.indexOf('syncAiKeyCloudStore();', logoutAt) > logoutAt, 'لا سحب عند الخروج');
  assert.match(app, /currentUser\.role === 'admin' \|\| currentUser\.role === 'cashier'/);
  // المساعد يستخدم القراءة غير المتزامنة مع مهلة، لا القراءة المحلية وحدها.
  assert.match(app, /key: await fetchAiKeyForAssistant\(\)/);
  assert.match(app, /hasKey = !!\(await fetchAiKeyForAssistant\(\)\)/);
  assert.match(app, /await window\.MatgarAI\.saveKeyAsync\(value\)/);
  assert.match(app, /await window\.MatgarAI\.clearKeyAsync\(\)/);
});

test('المفتاح لا يظهر في سجل مراجعة ولا نسخة احتياطية ولا تطبيع ولا سجل أخطاء', () => {
  const schema = read('src/data-schema.js');
  // قائمة المجموعات المطبَّعة نفسها (لا التعليقات) بلا adminSecrets.
  const listStart = schema.indexOf('const COLLECTIONS = [');
  const listEnd = schema.indexOf('];', listStart);
  assert.doesNotMatch(schema.slice(listStart, listEnd), /adminSecrets/, 'مستند المفتاح دخل مخطط التطبيع');
  const app = read('src/app.js');
  // النسخة الاحتياطية مبنية من مفاتيح ثابتة — لا مسار يقرأ adminSecrets لها.
  assert.doesNotMatch(app, /adminSecrets.*buildFullBackupPayload|buildFullBackupPayload.*adminSecrets/);
  const collections = read('src/collections-repository.js');
  assert.doesNotMatch(collections, /adminSecrets/, 'مستودع المجموعات يقرأ/يكتب adminSecrets خارج مسار المفتاح');
  // ملاحظة: مسار المفتاح نفسه في app.js فقط (aiKeyCloudDoc)، لا في المستودع.
  assert.match(app, /function aiKeyCloudDoc\(\)/);
  // لا logAudit ولا recordHealthError ولا console حول دوال المفتاح السحابي.
  const aiBlock = app.slice(app.indexOf('// مخزن مفتاح Gemini السحابي'), app.indexOf('function openAiAssistant'));
  assert.doesNotMatch(aiBlock, /logAudit|recordHealthError|console\.(log|error|warn)/);
  // وحدة المساعد بلا console أصلًا — المفتاح لا يُطبع أبدًا.
  assert.doesNotMatch(read('src/ai-assistant.js'), /console\.(log|error|warn)/);
  // لا مفتاح حقيقي في الكود.
  assert.doesNotMatch(read('src/ai-assistant.js'), /AIza[0-9A-Za-z_-]{20,}/);
});

test('نص الإعدادات: المفتاح مرة واحدة ويشتغل للكل', () => {
  const app = read('src/app.js');
  assert.match(app, /محفوظ في المنصة — يشتغل للمدير والكاشير على كل الأجهزة ✅/);
  assert.match(app, /مفتاح Gemini \(يُدخل مرة واحدة ويشتغل للمدير والكاشير\)/);
  assert.match(app, /محفوظ في المنصة — الصق مفتاحًا جديدًا للتغيير/);
  assert.match(app, /اتمسح المفتاح من المنصة ومن الجهاز ده/);
  // النصوص القديمة زالت؛ وبقيت عبارة «على الجهاز ده بس» في رسالة
  // واحدة صادقة فقط: حفظ دون اتصال (محلي فقط حتى إعادة الحفظ).
  const aiArea = app.slice(app.indexOf('function openAiAssistant(){'));
  const settingsArea = aiArea.slice(0, aiArea.indexOf('function openUserForm'));
  assert.doesNotMatch(settingsArea, /اتحفظ المفتاح على الجهاز ده بس ✅/);
  assert.doesNotMatch(settingsArea, /محفوظ على هذا الجهاز — الصق مفتاحًا جديدًا للتغيير/);
  assert.doesNotMatch(settingsArea, /مفتاح Gemini \(على هذا الجهاز فقط\)/);
  assert.doesNotMatch(settingsArea, /ويتحفظ على الجهاز ده بس/);
  assert.match(settingsArea, /اتحفظ على الجهاز ده بس — السحابة غير متاحة الآن/);
});
