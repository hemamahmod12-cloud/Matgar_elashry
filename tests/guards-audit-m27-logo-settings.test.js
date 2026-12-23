/* م-27: حفظ الشعار لا يضيّع تعديلات إعدادات غير محفوظة. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const ctx = { window: {} };
vm.createContext(ctx);
vm.runInContext(read('src/shared-utils.js'), ctx);
const U = ctx.window.MatgarUtils;

test('م-27: دمج نموذج الإعدادات يحفظ التعديلات مع الشعار', () => {
  const current = { storeName: 'قديم', contactPhone: '111', logoDataUrl: 'old',
    taxRate: 0, currency: 'ج.م', invoiceCounter: 5000 };
  const merged = U.mergeSettingsForm(current, {
    storeName: '  اسم جديد  ', contactPhone: '0100', contactWhatsapp: '20100',
    ownerWhatsapp: '01000000000', contactAddress: 'عنوان', taxRate: '14',
    currency: 'ر.س', startupNotice: 'تنبيه'
  }, { logoDataUrl: 'data:image/png;base64,NEW' });
  assert.equal(merged.error, '');
  assert.equal(merged.settings.storeName, 'اسم جديد');
  assert.equal(merged.settings.contactPhone, '0100');
  assert.equal(merged.settings.ownerWhatsapp, '201000000000');
  assert.equal(merged.settings.logoDataUrl, 'data:image/png;base64,NEW');
  assert.equal(merged.settings.invoiceCounter, 5000); // حقول خارج النموذج تبقى
  assert.equal(current.storeName, 'قديم'); // الأصل لا يُعدَّل
  // إزالة الشعار مع تعديلات
  const removed = U.mergeSettingsForm(merged.settings,
    { storeName: 'اسم أحدث' }, { logoDataUrl: null });
  assert.equal(removed.settings.storeName, 'اسم أحدث');
  assert.ok(!('logoDataUrl' in removed.settings));
});

test('م-27: واتساب مالك فاسد خطأ صريح، وناقص/قديم لا يكسر', () => {
  const bad = U.mergeSettingsForm({}, { ownerWhatsapp: 'abc' });
  assert.ok(bad.error);
  assert.equal(bad.settings, null);
  const legacy = U.mergeSettingsForm(null, null);
  assert.equal(legacy.error, '');
  assert.equal(legacy.settings.storeName, 'مطعم وكافيه العشري');
  assert.equal(U.mergeSettingsForm({}, { taxRate: 'فاسد' }).settings.taxRate, 0);
  assert.equal(U.mergeSettingsForm({}, { taxRate: 500 }).settings.taxRate, 100);
});

test('م-27: الشعار يجمع النموذج أولًا وزر الحفظ مقفل ضد الضغط المزدوج', () => {
  const app = read('src/app.js');
  assert.match(app, /function collectSettingsForm\(extra\)/);
  const logo = app.slice(app.indexOf("getElementById('saveLogoBtn')"),
    app.indexOf("getElementById('saveSettingsBtn')"));
  assert.match(logo, /collectSettingsForm\(\{ logoDataUrl: pendingLogoDataUrl \}\)/);
  assert.match(logo, /collectSettingsForm\(\{ logoDataUrl: null \}\)/);
  const save = app.slice(app.indexOf("getElementById('saveSettingsBtn')"),
    app.indexOf("getElementById('addUserBtn')"));
  assert.match(save, /if\(saveSettingsBtn\.disabled\) return;/);
  assert.match(save, /saveSettingsBtn\.disabled = true;/);
});
