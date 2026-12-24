/* إصلاح C — بند 6: طابوران للمزامنة + ثالث ميت على storeData.
   الميت هو قائمة dirty في localStorage (matgar-offline-dirty-v1)
   مع syncDirtyLocalData: لا شيء يملؤها أبدًا في البناء المشحون،
   لأن COLLECTIONS_BACKEND_ENABLED = true فيجعل save() يكتب
   عبر MatgarCollections.writeState لا storageSet، وmarkOfflineDirty
   لا تُستدعى إلا من فرع storageSet دون الاتصال — فالمزامنة
   عند عودة الشبكة كانت تجد القائمة فارغة دائمًا. الحذف لا
   يغيّر أي سلوك حي، ويزيل وهم وجود طابور ثالث.
   الباقيان: طابور البيع (IndexedDB outbox) + سلسلة الكتابة
   في الذاكرة (saveChains) — وكل مشغّلات المزامنة تمر الآن من
   نقطة دخول واحدة syncAllOfflineQueues بترتيب موثّق. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const appSrc = read('src/app.js');
const cashierSrc = read('src/cashier.js');

test('بند 6: الطابور الميت على storeData أُزيل تمامًا', () => {
  for (const name of ['matgar-offline-dirty-v1', 'OFFLINE_DIRTY_KEY', 'markOfflineDirty',
    'readOfflineDirtyEntries', 'readOfflineDirty', 'clearOfflineDirty', 'syncDirtyLocalData']) {
    assert.doesNotMatch(appSrc, new RegExp(name), name + ' لا يبقى في app.js');
    assert.doesNotMatch(cashierSrc, new RegExp(name), name + ' لا يبقى في cashier.js');
  }
  assert.doesNotMatch(appSrc, /storageSet\(KEYS\[which\], value\)[\s\S]{0,80}markOfflineDirty/,
    'لا قائمة dirty تُملأ من save()');
});

test('بند 6: دليل الموت — البناء المشحون لا يغذي القائمة أبدًا', () => {
  // التبرير المجمّد: العلم true فيجعل save() يكتب عبر المجموعات،
  // وmarkOfflineDirty كانت في فرع storageSet دون الاتصال وحده.
  assert.match(appSrc, /const COLLECTIONS_BACKEND_ENABLED = true;/);
  assert.match(appSrc, /COLLECTIONS_BACKEND_ENABLED\s*\?\s*await MatgarCollections\.writeState/);
});

test('بند 6: نقطة دخول موحدة لكل مشغّلات المزامنة', () => {
  assert.match(cashierSrc, /async function syncAllOfflineQueues\(manual = false\)/,
    'نقطة الدخول الموحدة موجودة');
  // كل المشغلات تمر منها، لا من syncOfflineSales مباشرة
  const onlineBlock = cashierSrc.match(/window\.addEventListener\('online',[\s\S]*?\}\);/);
  assert.ok(onlineBlock, 'معالج online موجود');
  assert.match(onlineBlock[0], /syncAllOfflineQueues\(false\)/, 'عودة الشبكة تمر من النقطة الموحدة');
  assert.doesNotMatch(onlineBlock[0], /syncDirtyLocalData/, 'عودة الشبكة بلا طابور ميت');
  assert.match(cashierSrc, /matgar:manual-sync-request'[\s\S]*?retryOfflineQueue\(\)/,
    'المزامنة اليدوية تمر من retryOfflineQueue');
  assert.match(cashierSrc, /async function retryOfflineQueue\(\)\{[\s\S]*?await syncAllOfflineQueues\(true\);/,
    'retryOfflineQueue تمر من النقطة الموحدة');
  assert.match(cashierSrc, /matgar-offline-sync'\) syncAllOfflineQueues\(false\)|matgar-offline-sync[\s\S]*?syncAllOfflineQueues\(false\)/,
    'رسالة Service Worker تمر من النقطة الموحدة');
  assert.match(cashierSrc, /async function retryOfflineQueue\(\)[\s\S]*?syncAllOfflineQueues\(true\)/,
    'إعادة المحاولة اليدوية تمر من النقطة الموحدة');
  assert.match(cashierSrc, /syncOfflineSales\(manual\)/,
    'النقطة الموحدة تستدعي مزامنة طابور البيع');
});

test('بند 6: ترتيب الطابورين موثّق في الكود وفي docs/OFFLINE-SYNC.md', () => {
  assert.match(cashierSrc, /نقطة دخول واحدة لكل مزامنة أوفلاين/, 'تعليق الترتيب في الكود');
  const docs = read('docs/OFFLINE-SYNC.md');
  assert.match(docs, /طابور البيع/, 'الوثيقة تسمّي طابور البيع');
  assert.match(docs, /سلسلة الكتابة|saveChains/, 'الوثيقة تسمّي سلسلة الكتابة');
  assert.match(docs, /matgar-offline-dirty-v1/, 'الوثيقة تسجّل حذف الطابور الميت');
  assert.match(docs, /الترتيب/, 'الوثيقة تذكر الترتيب');
});
