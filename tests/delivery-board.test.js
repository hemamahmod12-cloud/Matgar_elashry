/* لوحة التوصيل بعد إضافة وقت الطلب وبيانات العميل في كل شاشة:
   ملخص العميل ببدائل «بلا بيانات»/«بلا عنوان» للطلبات القديمة
   ناقصة الحقول، وقت الطلب في لوحة التوصيل، وسطر العميل في
   المطبخ وسجل المبيعات وآخر الفواتير. حالة «في الطريق» كانت
   موجودة أصلًا (new → on_way → delivered) فلم تُعاد. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

const context = { window: {} };
vm.createContext(context);
vm.runInContext(read('src/shared-utils.js'), context);
const { MatgarUtils } = context.window;

/* ---------- ملخص بيانات العميل (دالة نقية) ---------- */

test('ملخص العميل: بيانات كاملة تظهر كما هي', () => {
  assert.deepEqual(plain(MatgarUtils.deliveryCustomerSummary({
    customerName: 'أحمد', customerPhone: '01000000000', customerAddress: 'شارع الجمهورية'
  })), {
    hasCustomer: true, name: 'أحمد', phone: '01000000000', address: 'شارع الجمهورية'
  });
});

test('ملخص العميل: طلب بلا أي بيانات = بلا بيانات ولا يعطّل', () => {
  for (const sale of [null, undefined, {}, { customerName: '', customerPhone: '', customerAddress: '' },
    { customerName: '   ', customerPhone: ' ', customerAddress: '\t' }]) {
    assert.deepEqual(plain(MatgarUtils.deliveryCustomerSummary(sale)), {
      hasCustomer: false, name: 'بلا بيانات', phone: '', address: 'بلا بيانات'
    });
  }
});

test('ملخص العميل: بيانات جزئية ببدائل واضحة', () => {
  // تليفون بس: الاسم «عميل» والعنوان «بلا عنوان».
  assert.deepEqual(plain(MatgarUtils.deliveryCustomerSummary({ customerPhone: '01000000000' })), {
    hasCustomer: true, name: 'عميل', phone: '01000000000', address: 'بلا عنوان'
  });
  // اسم وعنوان بلا تليفون.
  assert.deepEqual(plain(MatgarUtils.deliveryCustomerSummary({ customerName: 'منى', customerAddress: 'حي النور' })), {
    hasCustomer: true, name: 'منى', phone: '', address: 'حي النور'
  });
  // قيم قديمة غير نصية ومسافات زائدة تُقصّ وتُحوَّل.
  assert.deepEqual(plain(MatgarUtils.deliveryCustomerSummary({
    customerName: 123, customerPhone: '  01122223333  ', customerAddress: null
  })), {
    hasCustomer: true, name: '123', phone: '01122223333', address: 'بلا عنوان'
  });
});

test('طلب توصيل؟ نوع الطلب أو حالة توصيل محفوظة', () => {
  assert.equal(MatgarUtils.isDeliverySale({ restaurantOrder: { orderType: 'delivery' } }), true);
  assert.equal(MatgarUtils.isDeliverySale({ deliveryStatus: 'on_way' }), true);
  assert.equal(MatgarUtils.isDeliverySale({ deliveryStatus: 'delivered' }), true);
  assert.equal(MatgarUtils.isDeliverySale({ restaurantOrder: { orderType: 'dine_in' } }), false);
  assert.equal(MatgarUtils.isDeliverySale({ restaurantOrder: { orderType: 'takeaway' } }), false);
  assert.equal(MatgarUtils.isDeliverySale({}), false);
  assert.equal(MatgarUtils.isDeliverySale(null), false);
  assert.equal(MatgarUtils.isDeliverySale(undefined), false);
});

/* ---------- الواجهة (فحص مصدر) ---------- */

test('لوحة التوصيل: وقت الطلب + ملخص العميل + بلا بيانات', () => {
  const app = read('src/app.js');
  assert.match(app, /function renderDeliveryBoard\(\)/);
  // وقت الطلب من التاريخ، وبلا وقت للفواتير القديمة بلا تاريخ.
  assert.match(app, /const orderTime = MatgarUtils\.overviewTimestamp\(sale\.date \|\| sale\.createdAt\) > 0 \? fmtDateShort\(MatgarUtils\.overviewTimestamp\(sale\.date \|\| sale\.createdAt\)\) : '';/);
  assert.match(app, /🕐 \$\{esc\(orderTime\)\}/);
  // بيانات العميل من الدالة النقية لا من الحقول مباشرة.
  assert.match(app, /const customer = MatgarUtils\.deliveryCustomerSummary\(sale\);/);
  assert.match(app, /بيانات العميل: بلا بيانات/);
  // سطر العنوان الفارغ القديم اختفى.
  assert.doesNotMatch(app, /sale\.customerAddress \|\| ''/);
  assert.doesNotMatch(app, /sale\.customerName \|\| 'عميل'/);
  // الحالات الثلاث وزر التقدم الواحد كما كانا.
  assert.match(app, /new: \{ label:'جديد', next:'on_way', nextLabel:'خرج للتوصيل' \}/);
  assert.match(app, /on_way: \{ label:'في الطريق', next:'delivered', nextLabel:'تم التسليم' \}/);
  assert.match(app, /data-delivery-next/);
});

test('المطبخ وسجل المبيعات وآخر الفواتير: سطر العميل مع الطلب', () => {
  const app = read('src/app.js');
  // المطبخ: سطر عميل لطلبات التوصيل أو أي طلب له بيانات عميل،
  // وبلا سطر لطلب صالة بلا بيانات عميل.
  assert.match(app, /const showCustomer = isDelivery \|\| customer\.hasCustomer;/);
  assert.match(app, /🚴 توصيل — /);
  // سجل المبيعات: سطر عميل لطلبات التوصيل.
  assert.match(app, /const isDelivery = MatgarUtils\.isDeliverySale\(s\);/);
  // آخر الفواتير في النظرة العامة: اسم عميل التوصيل.
  assert.match(app, /🚴 \$\{esc\(MatgarUtils\.deliveryCustomerSummary\(sale\)\.name\)\}/);
  // الدوال مصدّرة من الوحدة (دفعة ب أضافت بينها: فحص الرسوم
  // والطلبات القديمة وبطاقة المطبخ ورسالة الوردية الأوفلاين).
  assert.match(read('src/shared-utils.js'), /isDeliverySale, openDeliveryOrders, staleDeliveryOrders, deliveryOrderAgeGroup, isKitchenBoardSale, deliveryCustomerSummary/);
});
