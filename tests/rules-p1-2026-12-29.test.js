/* ق1 (2026-12-29) — إصلاحات قواعد Firestore الحرجة/العالية (بنود 1،2،4،5
   من تقرير المرحلة 1): سقف 12 صنفًا للبيع/الطلب، تثبيت هوية الفاتورة
   على تحديث المدير، مجاميع الوردية بمعادلة فقط. فحص نصي محلي؛ الحكم
   التنفيذي محاكي CI (tests/firestore-rules-emulator.test.cjs). */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');

const rules = fs.readFileSync('firestore.rules', 'utf8');
const repo = fs.readFileSync('src/collections-repository.js', 'utf8');
const slice = (from, to) => rules.slice(rules.indexOf(from), rules.indexOf(to));

test('ق1 بند2: سقف 12 في validSale وvalidRequest، ولا تجاوز في saleItemsOk', () => {
  const validSale = slice('function validSale(data, storeId)', 'function validShift(data)');
  const validRequest = slice('function validRequest(data, storeId)', 'function requestItemsOk');
  assert.match(validSale, /data\.items\.size\(\) > 0 && data\.items\.size\(\) <= 12/);
  assert.match(validRequest, /data\.items\.size\(\) > 0 && data\.items\.size\(\) <= 12/);
  const itemsOk = slice('function saleItemsOk(data, storeId)', 'function adminSaleShape');
  // سقف 12 عند الإنشاء (أعلاه) وبنود الطلب لا تتغير عند الإكمال.
  assert.doesNotMatch(itemsOk, /n > 12 \|\|/);
  // استثناء الاستعادة المشروعة: إنشاء مدير بشكل الاستعادة حتى 200.
  const shape = slice('function adminSaleShape(data)', 'function validSale(data, storeId)');
  assert.match(shape, /data\.items\.size\(\) <= 200/);
});

test('ق1 بند1: سعر السطر حدّ موثق مع كشف التدقيق، لا مقارنة منتج في القواعد', () => {
  assert.match(rules, /سعر وحدة السطر لا يُقارَن بسعر المنتج/);
  assert.match(rules, /buildSalesAudit/);
  // لا قراءة منتج داخل فحص بنود الطلب (حد الوصولات/التعبيرات).
  const itemsOk = slice('function saleItemsOk(data, storeId)', 'function adminSaleShape');
  assert.doesNotMatch(itemsOk, /getAfter|docRef/); // قراءة دور الموظف المخزنة لخصم السطر فقط
});

test('ق1 بند4: هوية الفاتورة مثبّتة على تحديث المدير مع شفاء قديم', () => {
  assert.match(rules, /request\.resource\.data\.returned == returnedLegacy\(resource\.data\)/);
  assert.match(rules, /request\.resource\.data\.invoiceNo == oldNum\(resource\.data, 'invoiceNo'\)/);
  assert.match(rules, /request\.resource\.data\.cashierId == resource\.data\.cashierId/);
  assert.match(rules, /request\.resource\.data\.get\('shiftId', null\) == resource\.data\.shiftId/);
});

test('ق1 بند5: لا فرع مدير حر للوردية — إغلاق/مجاميع بمعادلة أو حذف ناعم', () => {
  assert.match(rules, /function shiftCloseOk\(storeId, shiftId\)/);
  assert.match(rules, /function shiftSaleTotalsOk\(storeId, shiftId\)/);
  // الدالتان مستخدمتان للمالك والمدير معًا.
  assert.equal(rules.split('shiftCloseOk(storeId, shiftId)').length - 1, 3);
  assert.equal(rules.split('shiftSaleTotalsOk(storeId, shiftId)').length - 1, 3);
  assert.match(rules, /changedOnly\(\['deleted', 'updatedAt', 'openedById', 'openedAt', 'shiftNo', 'openingCash'\]\)/);
  // الفرع الحر القديم (isAdmin وحده داخل validShiftUpdate) زال.
  assert.doesNotMatch(rules, /\|\| isAdmin\(storeId\)\n\s*\)\)\n\s*\|\| \(isAdmin\(storeId\)\n\s*&& changedOnly\(\['deleted'\]\)/);
});

test('ق1: سقف أسطر القواعد والاستعادة حذفٌ ثم إنشاء بفحص مسبق', () => {
  assert.ok(rules.split('\n').length < 1560, 'القواعد أقصر من سقف 1560');
  assert.match(repo, /const replaceDeletes = \['sales', 'shifts'\]\.flatMap/);
  assert.ok(repo.indexOf('replaceDeletes') < repo.indexOf('await commitOps(writeOps)'),
    'حذف الموجود قبل كتابة الاستعادة');
  assert.match(repo, /doc\.items\.length > 200 \|\| doc\.subtotal < 0 \|\| doc\.total < 0/);
  assert.match(repo, /doc\.openingCash > 100000000/);
});
