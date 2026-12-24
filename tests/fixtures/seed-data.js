/* بيانات بذرة لاختبارات الأزرار فقط — ليست جزءًا من المنصة
   ولا تُشحن للمستخدم. تبني حالة متسقة حسابيًا في الذاكرة. */
(function (global) {
  'use strict';

  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  function round2(value) { return Math.round((Number(value) || 0) * 100) / 100; }

  function buildSeed(nowMs) {
    const now = Number(nowMs) || Date.now();

    /* ---------- مستخدمو الاختبار ---------- */
    const admin = {
      id: 'seed-admin', name: 'مدير اختبار', username: 'seed',
      role: 'admin', active: true
    };
    const cashier = {
      id: 'seed-cashier', name: 'سارة الكاشير', username: 'seed-cashier',
      role: 'cashier', active: true
    };

    /* ---------- المنيو: أصناف بيع + خامات بوصفات ---------- */
    // الخامات active:false (لا تظهر للبيع) وتُخصم بوصفات الأصناف.
    const products = [
      // شوربة وسلطات ومقبلات
      { id: 'seed-p-burger', name: 'برجر لحم كلاسيك', barcode: '6221001001', category: 'ساندويتشات', sellPrice: 145, qty: 40, minQty: 5, unit: 'قطعة', type: 'food', kitchenStation: 'grill', preparationTime: 12, active: true, deleted: false, sizes: [{ name: 'عادي', price: 145, factor: 1 }, { name: 'دبل', price: 195, factor: 2 }], modifiers: [{ name: 'جبنة إضافية', price: 20 }, { name: 'بطاطس', price: 35 }], recipe: [{ productId: 'seed-ing-beef', qty: 0.15 }, { productId: 'seed-ing-bun', qty: 1 }] },
      { id: 'seed-p-chicken', name: 'ساندويتش فراخ مقرمشة', barcode: '6221001002', category: 'ساندويتشات', sellPrice: 120, qty: 35, minQty: 5, unit: 'قطعة', type: 'food', kitchenStation: 'grill', preparationTime: 10, active: true, deleted: false, recipe: [{ productId: 'seed-ing-chicken', qty: 0.18 }, { productId: 'seed-ing-bun', qty: 1 }] },
      { id: 'seed-p-pasta', name: 'باستا ألفريدو', barcode: '6221001003', category: 'بيتزا وباستا', sellPrice: 160, qty: 25, minQty: 4, unit: 'طبق', type: 'food', kitchenStation: 'main', preparationTime: 15, active: true, deleted: false },
      { id: 'seed-p-salad', name: 'سلطة سيزر', barcode: '6221001004', category: 'سلطات', sellPrice: 95, qty: 20, minQty: 4, unit: 'طبق', type: 'food', kitchenStation: 'main', preparationTime: 7, active: true, deleted: false },
      { id: 'seed-p-fries', name: 'بطاطس مقلية', barcode: '6221001005', category: 'مقبلات', sellPrice: 45, qty: 60, minQty: 10, unit: 'علبة', type: 'food', kitchenStation: 'grill', preparationTime: 6, active: true, deleted: false },
      // مشروبات ساخنة
      { id: 'seed-p-espresso', name: 'إسبريسو', barcode: '6221002001', category: 'مشروبات ساخنة', sellPrice: 40, qty: 100, minQty: 10, unit: 'فنجان', type: 'drink', kitchenStation: 'bar', preparationTime: 3, active: true, deleted: false, recipe: [{ productId: 'seed-ing-coffee', qty: 0.018 }] },
      { id: 'seed-p-latte', name: 'لاتيه', barcode: '6221002002', category: 'مشروبات ساخنة', sellPrice: 65, qty: 80, minQty: 10, unit: 'كوب', type: 'drink', kitchenStation: 'bar', preparationTime: 4, active: true, deleted: false, sizes: [{ name: 'وسط', price: 65, factor: 1 }, { name: 'كبير', price: 80, factor: 1.4 }], recipe: [{ productId: 'seed-ing-coffee', qty: 0.018 }, { productId: 'seed-ing-milk', qty: 0.2 }] },
      { id: 'seed-p-cappuccino', name: 'كابتشينو', barcode: '6221002003', category: 'مشروبات ساخنة', sellPrice: 60, qty: 80, minQty: 10, unit: 'كوب', type: 'drink', kitchenStation: 'bar', preparationTime: 4, active: true, deleted: false, recipe: [{ productId: 'seed-ing-coffee', qty: 0.018 }, { productId: 'seed-ing-milk', qty: 0.15 }] },
      { id: 'seed-p-tea', name: 'شاي مغربي بالنعناع', barcode: '6221002004', category: 'مشروبات ساخنة', sellPrice: 35, qty: 90, minQty: 10, unit: 'براد', type: 'drink', kitchenStation: 'bar', preparationTime: 5, active: true, deleted: false },
      // مشروبات باردة وحلويات
      { id: 'seed-p-icedlatte', name: 'آيس لاتيه', barcode: '6221003001', category: 'مشروبات باردة', sellPrice: 70, qty: 70, minQty: 8, unit: 'كوب', type: 'drink', kitchenStation: 'bar', preparationTime: 4, active: true, deleted: false, recipe: [{ productId: 'seed-ing-coffee', qty: 0.018 }, { productId: 'seed-ing-milk', qty: 0.18 }] },
      { id: 'seed-p-orange', name: 'عصير برتقال فريش', barcode: '6221003002', category: 'مشروبات باردة', sellPrice: 55, qty: 30, minQty: 6, unit: 'كوب', type: 'drink', kitchenStation: 'bar', preparationTime: 5, active: true, deleted: false },
      { id: 'seed-p-mojito', name: 'موهيتو ليمون ونعناع', barcode: '6221003003', category: 'مشروبات باردة', sellPrice: 60, qty: 40, minQty: 6, unit: 'كوب', type: 'drink', kitchenStation: 'bar', preparationTime: 5, active: true, deleted: false },
      { id: 'seed-p-cheesecake', name: 'تشيز كيك فراولة', barcode: '6221004001', category: 'حلويات', sellPrice: 85, qty: 18, minQty: 4, unit: 'قطعة', type: 'dessert', kitchenStation: 'dessert', preparationTime: 3, active: true, deleted: false },
      { id: 'seed-p-brownie', name: 'براونيز بالشوكولاتة', barcode: '6221004002', category: 'حلويات', sellPrice: 60, qty: 22, minQty: 4, unit: 'قطعة', type: 'dessert', kitchenStation: 'dessert', preparationTime: 3, active: true, deleted: false },
      { id: 'seed-p-water', name: 'مياه معدنية صغيرة', barcode: '6221005001', category: 'مشروبات باردة', sellPrice: 15, qty: 120, minQty: 24, unit: 'زجاجة', type: 'drink', kitchenStation: 'bar', preparationTime: 1, active: true, deleted: false },
      { id: 'seed-p-soup', name: 'شوربة كريمة الفراخ', barcode: '6221006001', category: 'شوربة', sellPrice: 65, qty: 25, minQty: 5, unit: 'طبق', type: 'food', kitchenStation: 'main', preparationTime: 8, active: true, deleted: false },
      { id: 'seed-p-hummus', name: 'حمص بالطحينة', barcode: '6221006002', category: 'مقبلات', sellPrice: 55, qty: 30, minQty: 6, unit: 'طبق', type: 'food', kitchenStation: 'main', preparationTime: 5, active: true, deleted: false },
      { id: 'seed-p-shawarma', name: 'شاورما فراخ', barcode: '6221006003', category: 'ساندويتشات', sellPrice: 95, qty: 45, minQty: 8, unit: 'قطعة', type: 'food', kitchenStation: 'grill', preparationTime: 9, active: true, deleted: false, recipe: [{ productId: 'seed-ing-chicken', qty: 0.12 }] },
      { id: 'seed-p-grilled-chicken', name: 'نصف فرخة مشوية مع أرز', barcode: '6221006004', category: 'أطباق رئيسية', sellPrice: 210, qty: 20, minQty: 4, unit: 'طبق', type: 'food', kitchenStation: 'grill', preparationTime: 20, active: true, deleted: false, recipe: [{ productId: 'seed-ing-chicken', qty: 0.5 }] },
      { id: 'seed-p-kebab', name: 'كباب وكفتة مشوية', barcode: '6221006005', category: 'مشويات', sellPrice: 320, qty: 15, minQty: 3, unit: 'طبق', type: 'food', kitchenStation: 'grill', preparationTime: 22, active: true, deleted: false, recipe: [{ productId: 'seed-ing-beef', qty: 0.3 }] },
      { id: 'seed-p-pizza', name: 'بيتزا مارجريتا', barcode: '6221006006', category: 'بيتزا وباستا', sellPrice: 150, qty: 20, minQty: 4, unit: 'قطعة', type: 'food', kitchenStation: 'main', preparationTime: 14, active: true, deleted: false },
      // خامات (لا تُباع مباشرة)
      { id: 'seed-ing-beef', name: 'لحم بقري مفروم', barcode: '', category: 'خامات', sellPrice: 0, qty: 18, minQty: 5, unit: 'كيلو', type: 'ingredient', kitchenStation: 'main', active: false, deleted: false },
      { id: 'seed-ing-chicken', name: 'صدور فراخ', barcode: '', category: 'خامات', sellPrice: 0, qty: 14, minQty: 4, unit: 'كيلو', type: 'ingredient', kitchenStation: 'main', active: false, deleted: false },
      { id: 'seed-ing-bun', name: 'خبز برجر', barcode: '', category: 'خامات', sellPrice: 0, qty: 90, minQty: 20, unit: 'قطعة', type: 'ingredient', kitchenStation: 'main', active: false, deleted: false },
      { id: 'seed-ing-coffee', name: 'بن إسبريسو', barcode: '', category: 'خامات', sellPrice: 0, qty: 4.5, minQty: 1, unit: 'كيلو', type: 'ingredient', kitchenStation: 'bar', active: false, deleted: false },
      { id: 'seed-ing-milk', name: 'حليب طازج', barcode: '', category: 'خامات', sellPrice: 0, qty: 26, minQty: 6, unit: 'لتر', type: 'ingredient', kitchenStation: 'bar', active: false, deleted: false }
    ];
    // المنيو الاختبار مرتب بترتيب الفئات المعتمد ثم الاسم، والخامات آخرًا.
    const demoCategoryOrder = ['شوربة', 'سلطات', 'مقبلات', 'ساندويتشات', 'أطباق رئيسية', 'مشويات', 'بيتزا وباستا', 'حلويات', 'مشروبات ساخنة', 'مشروبات باردة', 'خامات'];
    products.sort((a, b) =>
      (demoCategoryOrder.indexOf(a.category) - demoCategoryOrder.indexOf(b.category)) ||
      a.name.localeCompare(b.name, 'ar'));
    const byId = new Map(products.map(p => [p.id, p]));

    /* ---------- التكلفة السرية (للمدير الاختبار فقط) ---------- */
    const productCosts = [
      { id: 'seed-ing-beef', productId: 'seed-ing-beef', buyPrice: 380 },
      { id: 'seed-ing-chicken', productId: 'seed-ing-chicken', buyPrice: 210 },
      { id: 'seed-ing-bun', productId: 'seed-ing-bun', buyPrice: 8 },
      { id: 'seed-ing-coffee', productId: 'seed-ing-coffee', buyPrice: 650 },
      { id: 'seed-ing-milk', productId: 'seed-ing-milk', buyPrice: 42 },
      { id: 'seed-p-pasta', productId: 'seed-p-pasta', buyPrice: 72 },
      { id: 'seed-p-salad', productId: 'seed-p-salad', buyPrice: 40 },
      { id: 'seed-p-fries', productId: 'seed-p-fries', buyPrice: 18 },
      { id: 'seed-p-tea', productId: 'seed-p-tea', buyPrice: 9 },
      { id: 'seed-p-orange', productId: 'seed-p-orange', buyPrice: 24 },
      { id: 'seed-p-mojito', productId: 'seed-p-mojito', buyPrice: 20 },
      { id: 'seed-p-cheesecake', productId: 'seed-p-cheesecake', buyPrice: 38 },
      { id: 'seed-p-brownie', productId: 'seed-p-brownie', buyPrice: 26 },
      { id: 'seed-p-water', productId: 'seed-p-water', buyPrice: 6 },
      { id: 'seed-p-soup', productId: 'seed-p-soup', buyPrice: 28 },
      { id: 'seed-p-hummus', productId: 'seed-p-hummus', buyPrice: 22 },
      { id: 'seed-p-grilled-chicken', productId: 'seed-p-grilled-chicken', buyPrice: 105 },
      { id: 'seed-p-pizza', productId: 'seed-p-pizza', buyPrice: 65 }
    ];

    /* ---------- العملاء (مجاميعهم تُشتق من فواتيرهم بالأسفل) ---------- */
    const customerSeeds = [
      { id: '01012345678', phone: '01012345678', name: 'أحمد محمود', address: 'شارع الجمهورية، عمارة 12، الدور الثالث' },
      { id: '01123456789', phone: '01123456789', name: 'منى الشاذلي', address: 'حي الجامعة، بجوار صيدلية النور' },
      { id: '01234567890', phone: '01234567890', name: 'كريم عبد العزيز', address: 'طريق الكورنيش، برج النيل، شقة 8' },
      { id: '01534567891', phone: '01534567891', name: 'هبة سامي', address: 'شارع التحرير، عمارة 4' }
    ];

    /* ---------- الوردية المفتوحة اليوم ---------- */
    const shift = {
      id: 'seed-shift-1', shiftNo: 1, status: 'open',
      openedAt: now - 5 * HOUR, openedById: admin.id, openedByName: admin.name,
      openingCash: 500, openingNote: 'وردية اختبارة',
      totalSales: 0, cashSales: 0, cardSales: 0, walletSales: 0,
      salesCount: 0, deliveryFees: 0
    };

    /* ---------- المبيعات: باني واحد يضمن اتساق كل فاتورة ---------- */
    let invoiceNo = 2000;
    function makeSale(spec) {
      invoiceNo += 1;
      const items = spec.items.map(([productId, qty, price]) => {
        const product = byId.get(productId);
        return {
          productId, name: product ? product.name : productId,
          qty, price: price !== undefined ? price : (product ? product.sellPrice : 0),
          discount: 0,
          ...(product && product.recipe ? { recipe: product.recipe } : {})
        };
      });
      const subtotal = round2(items.reduce((sum, i) => sum + i.qty * i.price, 0));
      const discount = round2(spec.discount || 0);
      const deliveryFee = round2(spec.deliveryFee || 0);
      const total = round2(subtotal - discount + deliveryFee);
      // أجزاء الدفع: إما محددة بمبالغ مجموعها الإجمالي، أو طريقة واحدة.
      const paymentParts = spec.parts
        ? spec.parts.map(([method, amount]) => ({ method, amount: round2(amount) }))
        : [{ method: spec.method || 'نقدي', amount: total }];
      const cashPart = paymentParts
        .filter(p => p.method === 'نقدي').reduce((sum, p) => sum + p.amount, 0);
      const cashReceived = spec.cashReceived !== undefined
        ? round2(spec.cashReceived) : cashPart;
      const change = round2(Math.max(0, cashReceived - cashPart));
      const received = round2(total - cashPart + cashReceived);
      const customer = spec.customer
        ? customerSeeds.find(c => c.id === spec.customer) : null;
      return {
        id: 'seed-sale-' + invoiceNo, invoiceNo,
        date: spec.at, items, subtotal, discount, tax: 0, total,
        paymentMethod: paymentParts.length > 1 ? 'تقسيم' : paymentParts[0].method,
        paymentParts, cashReceived, received,
        walletBalance: spec.walletBalance || 0, change,
        shiftId: spec.shift ? shift.id : null,
        cashierId: admin.id, cashierName: admin.name,
        restaurantOrder: {
          orderType: spec.orderType || 'dine_in',
          reference: spec.reference || '', note: spec.note || '',
          customerName: customer ? customer.name : '',
          customerPhone: customer ? customer.phone : '',
          customerAddress: customer ? customer.address : '',
          deliveryFee
        },
        returned: false,
        kitchenStatus: spec.kitchen || 'served',
        kitchenCreatedAt: spec.at,
        deliveryFee,
        deliveryStatus: spec.orderType === 'delivery'
          ? (spec.deliveryStatus || 'delivered') : null,
        customerId: customer ? customer.id : null,
        customerName: customer ? customer.name : '',
        customerPhone: customer ? customer.phone : '',
        customerAddress: customer ? customer.address : ''
      };
    }

    const sales = [
      // أيام سابقة (للتقارير الأسبوعية والشهرية)
      makeSale({ at: now - 20 * DAY, orderType: 'dine_in', reference: 'طاولة 3', customer: '01012345678', items: [['seed-p-burger', 2], ['seed-p-fries', 1], ['seed-p-water', 2]], cashReceived: 400 }),
      makeSale({ at: now - 12 * DAY, orderType: 'takeaway', method: 'بطاقة', items: [['seed-p-latte', 2], ['seed-p-cheesecake', 1]] }),
      makeSale({ at: now - 6 * DAY, orderType: 'delivery', deliveryFee: 20, customer: '01123456789', items: [['seed-p-chicken', 2], ['seed-p-orange', 2]], cashReceived: 400 }),
      makeSale({ at: now - 3 * DAY, orderType: 'dine_in', reference: 'طاولة 7', customer: '01234567890', items: [['seed-p-pasta', 1], ['seed-p-salad', 1], ['seed-p-mojito', 2]], parts: [['نقدي', 200], ['بطاقة', 175]], cashReceived: 200 }),
      makeSale({ at: now - 1 * DAY - 3 * HOUR, orderType: 'dine_in', reference: 'طاولة 2', customer: '01534567891', items: [['seed-p-cappuccino', 2], ['seed-p-brownie', 2]], method: 'محفظة', walletBalance: 500 }),
      makeSale({ at: now - 1 * DAY - 1 * HOUR, orderType: 'takeaway', items: [['seed-p-espresso', 1], ['seed-p-tea', 1]], cashReceived: 100 }),
      // اليوم داخل الوردية المفتوحة
      makeSale({ at: now - 4 * HOUR, shift: true, orderType: 'dine_in', reference: 'طاولة 5', customer: '01012345678', items: [['seed-p-latte', 2], ['seed-p-cheesecake', 1]], cashReceived: 250 }),
      makeSale({ at: now - 3 * HOUR, shift: true, orderType: 'dine_in', reference: 'طاولة 1', items: [['seed-p-burger', 1], ['seed-p-fries', 1], ['seed-p-icedlatte', 1]], discount: 10, cashReceived: 300 }),
      makeSale({ at: now - 2 * HOUR, shift: true, orderType: 'delivery', deliveryFee: 20, deliveryStatus: 'delivered', customer: '01123456789', items: [['seed-p-chicken', 1], ['seed-p-fries', 1], ['seed-p-orange', 1]], cashReceived: 250 }),
      makeSale({ at: now - 70 * 60 * 1000, shift: true, orderType: 'takeaway', method: 'بطاقة', items: [['seed-p-icedlatte', 2], ['seed-p-brownie', 1]] }),
      // طلبات ما تزال في المطبخ/التوصيل الآن
      makeSale({ at: now - 25 * 60 * 1000, shift: true, orderType: 'dine_in', reference: 'طاولة 4', note: 'البرجر بدون بصل، البطاطس حارة', kitchen: 'preparing', customer: '01234567890', items: [['seed-p-burger', 2], ['seed-p-fries', 2], ['seed-p-water', 2]], cashReceived: 500 }),
      makeSale({ at: now - 12 * 60 * 1000, shift: true, orderType: 'delivery', deliveryFee: 20, deliveryStatus: 'on_way', kitchen: 'ready', customer: '01534567891', items: [['seed-p-pasta', 1], ['seed-p-salad', 1]], cashReceived: 300 }),
      makeSale({ at: now - 5 * 60 * 1000, shift: true, orderType: 'dine_in', reference: 'طاولة 6', note: 'اللاتيه بحليب شوفان', kitchen: 'new', items: [['seed-p-latte', 1], ['seed-p-cheesecake', 1]], method: 'بطاقة' })
    ].sort((a, b) => b.date - a.date);

    /* ---------- مجاميع العملاء من فواتيرهم نفسها ---------- */
    const customers = customerSeeds.map(seed => {
      const own = sales.filter(s => s.customerId === seed.id && !s.returned)
        .sort((a, b) => a.date - b.date);
      return {
        ...seed, ordersCount: own.length,
        totalSpent: round2(own.reduce((sum, s) => sum + s.total, 0)),
        lastOrderAt: own.length ? own[own.length - 1].date : null
      };
    });

    /* ---------- مجاميع الوردية من فواتيرها ---------- */
    const shiftSales = sales.filter(s => s.shiftId === shift.id && !s.returned);
    const partSum = method => round2(shiftSales.reduce((sum, sale) => sum
      + sale.paymentParts.filter(p => p.method === method)
        .reduce((acc, p) => acc + p.amount, 0), 0));
    shift.totalSales = round2(shiftSales.reduce((sum, s) => sum + s.total, 0));
    shift.cashSales = partSum('نقدي');
    shift.cardSales = round2(partSum('بطاقة') + partSum('محفظة'));
    shift.walletSales = partSum('محفظة');
    shift.salesCount = shiftSales.length;
    shift.deliveryFees = round2(shiftSales.reduce((sum, s) => sum + s.deliveryFee, 0));

    /* ---------- حركات مخزون ومصروفات وطلب معلّق ---------- */
    const moves = [
      { id: 'seed-move-1', date: now - 2 * DAY, productId: 'seed-ing-coffee', productName: 'بن إسبريسو', type: 'in', qty: 5, reason: 'توريد من المورد' },
      { id: 'seed-move-2', date: now - 1 * DAY, productId: 'seed-ing-milk', productName: 'حليب طازج', type: 'in', qty: 20, reason: 'توريد يومي' },
      { id: 'seed-move-3', date: now - 3 * HOUR, productId: 'seed-ing-beef', productName: 'لحم بقري مفروم', type: 'out', qty: 0.15, reason: 'بيع فاتورة' },
      { id: 'seed-move-4', date: now - 25 * 60 * 1000, productId: 'seed-ing-bun', productName: 'خبز برجر', type: 'out', qty: 2, reason: 'بيع فاتورة' }
    ];
    const expenses = [
      { id: 'seed-exp-1', date: now - 2 * HOUR, amount: 180, category: 'أخرى', note: 'مشتريات خضروات طازجة', byUserName: admin.name, deleted: false },
      { id: 'seed-exp-2', date: now - 1 * DAY, amount: 250, category: 'كهرباء ومياه', note: 'غاز للمطبخ', byUserName: admin.name, deleted: false },
      { id: 'seed-exp-3', date: now - 5 * DAY, amount: 120, category: 'أخرى', note: 'أدوات نظافة', byUserName: admin.name, deleted: false }
    ];
    const parked = [{
      id: 'seed-parked-1', date: now - 20 * 60 * 1000, name: 'طاولة 8 — بانتظار الأصدقاء',
      items: [{ productId: 'seed-p-tea', lineKey: 'seed-p-tea::', name: 'شاي مغربي بالنعناع', price: 35, qty: 2, discount: 0 }],
      restaurantOrder: { orderType: 'dine_in', reference: 'طاولة 8', note: '' },
      deleted: false, createdById: admin.id, createdByName: admin.name
    }];

    /* ---------- أمر شراء وجرد (للمدير) ---------- */
    const purchaseOrders = [{
      id: 'seed-po-1', date: now - 1 * DAY, supplierName: 'مورد القهوة العربية',
      status: 'partial', note: 'توريد بن وحليب',
      items: [
        { productId: 'seed-ing-coffee', name: 'بن إسبريسو', qty: 5, unitCost: 650, receivedQty: 5 },
        { productId: 'seed-ing-milk', name: 'حليب طازج', qty: 30, unitCost: 42, receivedQty: 20 }
      ],
      totalCost: 5 * 650 + 30 * 42
    }];
    const stockCounts = [{
      id: 'seed-count-1', date: now - 2 * DAY, status: 'confirmed',
      note: 'جرد أسبوعي اختبار',
      lines: [
        { productId: 'seed-ing-coffee', name: 'بن إسبريسو', unit: 'كيلو', systemQty: 4.6, countedQty: 4.5, diff: -0.1, unitCost: 650, diffValue: -65 },
        { productId: 'seed-ing-bun', name: 'خبز برجر', unit: 'قطعة', systemQty: 92, countedQty: 90, diff: -2, unitCost: 8, diffValue: -16 },
        { productId: 'seed-p-water', name: 'مياه معدنية صغيرة', unit: 'زجاجة', systemQty: 120, countedQty: 120, diff: 0, unitCost: 6, diffValue: 0 }
      ]
    }];

    /* ---------- إعدادات المحل الاختبار ---------- */
    const settings = {
      storeName: 'مطعم وكافيه العشري — اختبار', taxRate: 0, currency: 'ج.م',
      invoiceCounter: invoiceNo + 1, startupNotice: '',
      contactPhone: '01000000000', contactWhatsapp: '', ownerWhatsapp: '',
      contactAddress: 'شارع اختبار، بجوار الميدان', welcomeLanguage: 'ar',
      deliveryFee: 20, kitchenSimpleMode: false,
      printPaperWidth: 80, printAutoReceipt: false, printAutoKitchen: false
    };

    return {
      user: admin,
      customers,
      state: {
        products, deletedProducts: [], sales, moves,
        categories: ['شوربة', 'سلطات', 'مقبلات', 'ساندويتشات', 'أطباق رئيسية', 'مشويات', 'بيتزا وباستا', 'حلويات', 'مشروبات ساخنة', 'مشروبات باردة', 'خامات'],
        settings, users: [admin, cashier],
        suppliers: ['مورد القهوة العربية', 'سوق الخضار المركزي'],
        parked, expenses, shifts: [shift], productCosts,
        purchaseOrders, stockCounts
      }
    };
  }

  global.MatgarSeed = Object.freeze({ buildSeed });
}(window));
