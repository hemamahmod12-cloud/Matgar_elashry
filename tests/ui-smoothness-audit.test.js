/* مسار الواجهات والصحة والسلاسة: أخطاء قديمة لا تصرخ بعد الإصلاح،
   تباين محسوب من توكنات CSS، لمس 44px وخطوط ≥12px من الكود،
   شيبس وتنقل بلوحة المفاتيح، مودال/تنبيه، وطباعة حرارية لا تفيض. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const css = read('style.css');
const html = read('index.html');
const app = read('src/app.js');
const cashier = read('src/cashier.js');
const sw = read('sw.js');

const context = { window: {}, console };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const utils = context.window.MatgarUtils;
const printCtx = { window: {} };
vm.createContext(printCtx);
vm.runInContext(read('src/thermal-print.js'), printCtx);
const MatgarPrint = printCtx.window.MatgarPrint;

const NOW = Date.now();
const HOUR = 3600000;
function healthWith(errorLog, lastSyncAt) {
  return utils.systemHealthChecks({
    nowMs: NOW, isAdmin: true, currentUserId: 'admin1', online: true,
    cloud: true, storageMode: 'firebase', dataLoadFailed: false,
    lastSyncAt, lastSyncLatencyMs: 120, queueItems: [],
    backup: { lastSuccessAt: NOW - HOUR, lastFailureAt: 0 },
    shifts: [], sales: [], products: [{ id: 'p1', qty: 5, minQty: 1 }],
    sw: { supported: true, active: true, waiting: false, cacheVersion: 'v47' },
    localBytes: 1024, quotaBytes: 1024 * 1024 * 100,
    perfDurations: { loadAll: { samples: 1, lastMs: 300 } },
    errorLog
  });
}
const deniedOld = [{ source: 'حفظ البيانات (products)', message: 'permission-denied', at: NOW - 48 * HOUR, lastAt: NOW - 48 * HOUR, count: 7 }];

test('أخطاء permission-denied القديمة قبل آخر مزامنة ناجحة: معلومة لا تحذير، والشارة لا تصرخ', () => {
  const h = healthWith(deniedOld, NOW - HOUR);
  const check = h.checks.find(c => c.id === 'errors');
  assert.equal(check.status, 'info');
  assert.match(check.detail, /قديم/);
  assert.match(check.detail, /قبل آخر مزامنة ناجحة/);
  assert.match(check.action, /امسح السجل/);
  assert.equal(h.warnCount, 0, 'لا تحذير من أثر قديم');
  assert.equal(h.overall, 'ok');
  assert.equal(h.checks.length, 12, 'فحوص المدير 12');
});

test('خطأ بعد آخر مزامنة يبقى تحذيرًا، وبلا مزامنة ناجحة لا يُخفى أي خطأ', () => {
  const fresh = [{ source: 'حفظ البيانات', message: 'permission-denied', at: NOW - 60000, lastAt: NOW - 60000, count: 1 }];
  assert.equal(healthWith(fresh, NOW - HOUR).checks.find(c => c.id === 'errors').status, 'warn');
  assert.equal(healthWith(deniedOld, 0).checks.find(c => c.id === 'errors').status, 'warn');
  const mixed = healthWith([...fresh, ...deniedOld], NOW - HOUR).checks.find(c => c.id === 'errors');
  assert.equal(mixed.status, 'warn');
  assert.match(mixed.detail, /قديم قبلها لم يتكرر/);
  const f = utils.healthErrorFreshness([...fresh, ...deniedOld], NOW - HOUR);
  assert.equal(f.fresh.length, 1); assert.equal(f.stale.length, 1);
  assert.equal(f.staleOccurrences, 7);
});

test('لوحة الصحة توسّم القديم صراحة وترشد للمسح', () => {
  assert.match(app, /healthErrorFreshness\(h\.errorLog, h\.lastSyncAt, h\.lastSuccessBySource\)/);
  assert.match(app, /قديم — قبل آخر مزامنة ناجحة/);
  assert.match(app, /امسح السجل لبدء صفحة نظيفة/);
  assert.match(app, /lastSyncAt: demoMode \? 0 : lastCloudSyncAt\(\)/);
});

/* ---- تباين محسوب من التوكنات ---- */
function varsOf(block) {
  return Object.fromEntries([...block.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()]));
}
function themeVars(name) {
  const lines = css.split('\n');
  const start = lines.findIndex(l => l.startsWith(`html[data-theme="${name}"]{`));
  assert.ok(start >= 0, `سمة ${name}`);
  let block = '';
  for (let i = start; i < lines.length; i += 1) { block += lines[i]; if (lines[i].includes('}')) break; }
  return varsOf(block);
}
const rootVars = varsOf(css.slice(css.indexOf(':root{'), css.indexOf('\n}', css.indexOf(':root{'))));
const lightCommon = varsOf(css.slice(
  css.indexOf('html[data-theme="light-mint"],'),
  css.indexOf('\n}', css.indexOf('html[data-theme="light-mint"],'))));
const themes = { emerald: { ...rootVars } };
for (const t of ['light-mint', 'light-sky', 'light-lavender']) themes[t] = { ...rootVars, ...lightCommon, ...themeVars(t) };
for (const t of ['navy', 'graphite']) themes[t] = { ...rootVars, ...themeVars(t) };
const darkBlock = css.slice(css.indexOf('html[data-theme="emerald"],html[data-theme="navy"],html[data-theme="graphite"]{'));
themes['dark'] = { ...rootVars, ...varsOf(darkBlock.slice(0, darkBlock.indexOf('\n  }'))) };

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
test('تباين النصوص ≥4.5 في كل السمات والوضع الغامق (محسوب من التوكنات)', () => {
  const pairs = [['--ink', '--bg'], ['--ink', '--surface'], ['--muted', '--bg'],
    ['--muted', '--surface'], ['--muted', '--surface-2'], ['--faint', '--surface'],
    ['--accent-strong', '--surface'], ['--accent-strong', '--accent-soft'],
    ['--on-accent', '--accent'], ['--warn', '--warn-soft'], ['--bad', '--bad-soft'],
    ['--good', '--accent-soft'], ['--blue', '--blue-soft'],
    ['--sidebar-ink', '--sidebar'], ['--sidebar-muted', '--sidebar'],
    ['--bg', '--warn']]; // عدّاد الفواتير المعلقة
  for (const [name, vars] of Object.entries(themes)) {
    for (const [fg, bg] of pairs) {
      if (!/^#[0-9a-f]{6}$/i.test(vars[fg] || '') || !/^#[0-9a-f]{6}$/i.test(vars[bg] || '')) continue;
      assert.ok(ratio(vars[fg], vars[bg]) >= 4.5, `${name}: ${fg} على ${bg} = ${ratio(vars[fg], vars[bg]).toFixed(2)}`);
    }
  }
  assert.match(css, /\.pending-invoices strong\{[^}]*color:var\(--bg\)/);
});

test('لا خط تحت 12px في الواجهة، وأهداف اللمس الأساسية ≥44px', () => {
  for (const [name, src] of [['style.css', css], ['index.html', html], ['app.js', app], ['cashier.js', cashier]]) {
    for (const m of src.matchAll(/font-size\s*:\s*([0-9.]+)px/g)) {
      assert.ok(Number(m[1]) >= 12, `${name}: font-size ${m[1]}px`);
    }
  }
  for (const sel of ['.btn{', '.btn-sm{', '.chip{', '.gear{', '.stepper button{', '.rm{', '.input-toggle{', '.modal-close{', '.login-forgot{']) {
    const block = css.slice(css.indexOf(sel), css.indexOf('}', css.indexOf(sel)));
    const h = block.match(/(?:min-height|height):(\d+)px/);
    assert.ok(h && Number(h[1]) >= 44, `${sel} لمس ${h && h[1]}`);
  }
  assert.match(css, /nav\.tabbar button\{[^}]*min-height:58px/);
  assert.match(css, /input,select,textarea\{[^}]*min-height:46px/);
});

test('الشيبس أزرار بلوحة المفاتيح مع aria-pressed متزامنة، والتنقل aria-current', () => {
  assert.ok(!/<div class="chip[ "]/.test(html), 'لا شيبس div في HTML');
  assert.match(html, /<button type="button" class="chip active" data-range="today" aria-pressed="true" data-i18n>/);
  assert.match(html, /<button type="button" class="chip active" data-period-days="7" aria-pressed="true">/);
  assert.match(cashier, /<button type="button" class="chip \$\{posFilterCat==='الكل'/);
  assert.match(app, /chip\.setAttribute\('aria-pressed', 'true'\)/);
  assert.match(app, /setAttribute\('aria-current', 'page'\)/);
  assert.match(html, /data-view="cashier" class="active" aria-current="page"/);
  // نقطة كسر الفون تطابق CSS (759) فلا شاشة متابعة على شريط جانبي
  assert.match(app, /max-width: 759px/);
  assert.ok(!/max-width: 760px/.test(app));
});

test('المودال حوار بقفل تمرير وتركيز يعود، والتنبيه يُسمع ويُقرأ', () => {
  assert.match(cashier, /setAttribute\('role', 'dialog'\)/);
  assert.match(cashier, /setAttribute\('aria-modal', 'true'\)/);
  assert.match(cashier, /document\.body\.style\.overflow = 'hidden'/);
  assert.match(cashier, /modalOpener\.focus/);
  assert.match(cashier, /حبس Tab داخل النافذة/);
  assert.match(cashier, /setAttribute\('role', 'status'\)/);
  assert.match(cashier, /Math\.min\(7000, Math\.max\(2400/);
  // حفظ تركيز السلة وبلاطات الكاشير عبر إعادة الرسم
  assert.match(cashier, /data-line-discount/);
  assert.match(cashier, /activeTile/);
  assert.match(cashier, /aria-label="خصم \$\{esc\(c\.name\)\}"/);
});

test('حالات فارغة بعرض الشبكة، علامة الشعار على شاشة البدء، عملاء بلا وميض', () => {
  assert.match(css, /#kitchenBoard>\.empty,#deliveryBoard>\.empty\{grid-column:1\/-1\}/);
  assert.match(css, /#splash\{[^}]*background:transparent/);
  assert.match(css, /body::before\{[^}]*background-size:cover/);
  assert.match(app, /customersRenderSeq/);
  assert.match(app, /if\(!wrap\.querySelector\('\.card'\)\) wrap\.innerHTML = '<div class="empty">جارٍ تحميل العملاء/);
});

test('تسميات الحقول مرتبطة بـfor، وصفوف السجل والاختيار بلوحة المفاتيح', () => {
  const labels = (html + app + cashier).match(/<label for=/g) || [];
  assert.ok(labels.length >= 80, `تسميات مرتبطة: ${labels.length}`);
  assert.match(app, /data-sale="\$\{esc\(s\.id\)\}" tabindex="0" role="button"/);
  assert.match(app, /data-pick="\$\{esc\(p\.id\)\}" tabindex="0" role="button"/);
  assert.match(app, /<label for="fp_username" data-i18n>/);
  assert.match(app, /id="fpError" class="login-error" role="alert"/);
});

test('طباعة حرارية: عنوان طويل يلتف ولا يفيض عن 58مم، والأرقام سطر واحد', () => {
  const longAddress = 'شارع الجمهورية عمارة ١٢٣ الدور الخامس شقة ٩ بجوار محطة المترو الرئيسية أمام السوق الكبير';
  const doc = MatgarPrint.receiptDocument({
    invoiceNo: 42, date: NOW, cashierName: 'كاشير', subtotal: 100, total: 100,
    received: 100, change: 0, paymentMethod: 'نقدي',
    customerName: 'عميل باسم طويل جدًا للاختبار', customerPhone: '01000000000',
    customerAddress: longAddress, deliveryStatus: 'new',
    restaurantOrder: { orderType: 'delivery' },
    items: [{ name: 'وجبة باسم طويل جدًا جدًا جدًا للاختبار على ورق ضيق', qty: 1, price: 100 }]
  }, { settings: { printPaperWidth: 58 }, storeName: 'مطعم وكافيه العشري' });
  assert.match(doc, /@page\{size:58mm auto/);
  assert.match(doc, /\.line \.txt\{overflow-wrap:anywhere/);
  assert.ok(doc.includes(`<span class="txt">${longAddress}</span>`), 'العنوان نص يلتف لا رقم nowrap');
  assert.match(doc, /th,td\{[^}]*overflow-wrap:anywhere/);
  const doc80 = MatgarPrint.kitchenDocument({
    invoiceNo: 42, date: NOW, customerName: 'عميل', customerAddress: longAddress,
    restaurantOrder: { orderType: 'delivery', note: 'ملاحظة طويلة '.repeat(10) },
    items: [{ name: 'برجر', qty: 2 }]
  }, { settings: { printPaperWidth: 80 } });
  assert.match(doc80, /@page\{size:80mm auto/);
  assert.ok(doc80.includes(`<span class="txt">${longAddress}</span>`));
});

test('PWA: أيقونات حقيقية الأبعاد وSW v47 يخزن النواة', () => {
  const manifest = JSON.parse(read('manifest.json'));
  for (const icon of manifest.icons) {
    const buf = fs.readFileSync(path.join(root, icon.src));
    const [w, h] = [buf.readUInt32BE(16), buf.readUInt32BE(20)];
    assert.equal(`${w}x${h}`, icon.sizes, icon.src);
  }
  assert.match(sw, /matgar-elashry-shell-v75/);
  for (const core of ['./index.html', './style.min.css', './src/app.min.js', './src/cashier.min.js']) {
    assert.ok(sw.includes(`'${core}'`), core);
  }
  assert.match(html, /rel="manifest"/);
  assert.match(html, /apple-touch-icon/);
});
