/* إصلاح C — بند 8: جلسة أوفلاين 7 أيام بهوية/دور غير موقّعين
   يُرفعان من devtools. بعد الإصلاح:
   - حمولة الجلسة موقّعة (HMAC بمفتاح مشتق من كلمة المرور
     نفسها — لا يُحفظ المفتاح)؛ أي تعديل للدور/المعرّف/الانتهاء
     يفشل التحقق فتُمسح الجلسة.
   - جلسة قديمة بلا توقيع تُقبل مرة وتُرقّى عند أول دخول أونلاين.
   - إعادة تحقق عند المزامنة: دور الخادم هو الحقيقة — رفع
     مزوَّر يُخفَّض للدور الحقيقي، وحساب موقوف/محذوف يوقف
     المزامنة.
   - الخطر المتبقي موثّق بصراحة: من يعرف كلمة المرور يستطيع
     التوقيع (كلمة المرور هي الاعتماد نفسه)، والتحقق دون
     WebCrypto مستحيل فيتقيّد بـ24 ساعة، والدور دون اتصال
     استشاري حتى أول مزامنة — والقواعد على الخادم هي الحكم
     النهائي على كل كتابة. */
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const utilsSrc = read('src/shared-utils.js');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');
const docs = read('docs/OFFLINE-SYNC.md');

function loadUtils(withCrypto = true) {
  const context = {
    console,
    TextEncoder, TextDecoder,
    window: {
      btoa: str => Buffer.from(str, 'binary').toString('base64'),
      atob: b64 => Buffer.from(b64, 'base64').toString('binary')
    }
  };
  if (withCrypto) context.window.crypto = crypto.webcrypto;
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext(utilsSrc, context);
  return context.window.MatgarUtils;
}

const payload = { username: 'cashier1', userId: 'u-1', role: 'cashier', expiresAt: 1766570000000 };

test('بند 8: التوقيع يتحقق بكلمة المرور الصحيحة ويفشل بغيرها', async () => {
  const utils = loadUtils();
  assert.equal(typeof utils.createSessionSignature, 'function');
  assert.equal(typeof utils.verifySessionSignature, 'function');
  const sig = await utils.createSessionSignature('secret-123', payload);
  assert.ok(sig && sig.algo === 'PBKDF2-HMAC-SHA256');
  assert.ok(sig.tag && sig.salt && sig.iterations === 120000);
  assert.equal(await utils.verifySessionSignature('secret-123', payload, sig), true);
  assert.equal(await utils.verifySessionSignature('wrong-pass', payload, sig), false);
  assert.equal(await utils.verifySessionSignature('secret-123', payload, null), false);
  assert.equal(await utils.verifySessionSignature('secret-123', payload, { algo: 'غير معروف' }), false);
});

test('بند 8: أي تعديل في الحمولة أو التوقيع يُكتشف', async () => {
  const utils = loadUtils();
  const sig = await utils.createSessionSignature('secret-123', payload);
  // رفع الدور من devtools: كاشير → مدير
  assert.equal(await utils.verifySessionSignature('secret-123',
    { ...payload, role: 'admin' }, sig), false, 'رفع الدور مرفوض');
  // تمديد الانتهاء
  assert.equal(await utils.verifySessionSignature('secret-123',
    { ...payload, expiresAt: payload.expiresAt + 30 * 24 * 60 * 60 * 1000 }, sig), false, 'تمديد الانتهاء مرفوض');
  // تبديل المعرّف
  assert.equal(await utils.verifySessionSignature('secret-123',
    { ...payload, userId: 'u-admin' }, sig), false, 'تبديل المعرّف مرفوض');
  // قلب حرف في التوقيع
  const flipped = { ...sig, tag: (sig.tag[0] === 'A' ? 'B' : 'A') + sig.tag.slice(1) };
  assert.equal(await utils.verifySessionSignature('secret-123', payload, flipped), false);
});

test('بند 8: بلا WebCrypto لا توقيع (null) — المسار القديم يتقيّد بـ24 ساعة', async () => {
  const utils = loadUtils(false);
  assert.equal(await utils.createSessionSignature('secret-123', payload), null);
  assert.equal(await utils.verifySessionSignature('secret-123', payload, null), false);
});

test('بند 8: ربط الجلسة — توقيع عند الحفظ وتحقق عند القراءة وترقية القديم', () => {
  assert.match(appSrc, /createSessionSignature\(password/,
    'cacheOfflineSession توقّع الحمولة');
  assert.match(appSrc, /verifySessionSignature\(password/,
    'readOfflineSession تتحقق من التوقيع');
  assert.match(appSrc, /reason:\s*'tampered'|reason === 'tampered/,
    'جلسة معدَّلة لها سبب صريح');
  assert.match(appSrc, /needsUpgrade:\s*!session\.verifier \|\| !session\.sig/,
    'جلسة بلا توقيع تُرقّى عند أول دخول أونلاين');
  assert.match(appSrc, /بيانات الدخول المحفوظة على هذا الجهاز تبدو معدّلة/,
    'رسالة عربية واضحة للجلسة المعدَّلة');
});

test('بند 8: إعادة التحقق عند المزامنة — دور الخادم هو الحقيقة', () => {
  assert.match(appSrc, /async function revalidateOfflineSessionRole/,
    'دالة إعادة التحقق موجودة');
  assert.match(appSrc, /currentUserFromOfflineSession/,
    'علَم جلسة الأوفلاين يُتتبع');
  assert.match(appSrc, /normalizeRole\(server\.role\)/,
    'دور الخادم يُقارن بعد التطبيع');
  assert.match(appSrc, /isActiveUser\(server\)/,
    'حساب موقوف/محذوف على الخادم يُكتشف');
  assert.match(cashierSrc, /revalidateOfflineSessionRole\(\)/,
    'نقطة المزامنة الموحدة تعيد التحقق قبل الإرسال');
  assert.match(appSrc, /revalidateOfflineSessionRole|isOfflineSessionUser/,
    'الدالتان مصدَّرتان للكاشير');
});

test('بند 8: الخطر المتبقي موثّق بصراحة في الكود والوثيقة', () => {
  assert.match(appSrc, /من يعرف كلمة المرور|يعرف كلمة المرور.*يستطيع|التوقيع لا يوقف/,
    'الكود يقرّ بأن عارف كلمة المرور يستطيع التوقيع');
  assert.match(docs, /جلسة الأوفلاين|التوقيع/, 'الوثيقة تذكر توقيع الجلسة');
  assert.match(docs, /القواعد على الخادم هي الحكم|قواعد.*الحكم النهائي/,
    'الوثيقة تذكر أن قواعد الخادم هي الحكم النهائي');
});
