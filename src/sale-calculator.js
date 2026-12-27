/* حسابات البيع مستقلة عن DOM وFirestore لتسهيل الاختبار وإعادة الاستخدام.
   تقسيم الدفع: paymentParts = [{ method, amount }] بمبالغ محسوبة من
   الفاتورة (لا المسلَّمة)، مجموعها يجب أن يساوي الإجمالي بالقرش.
   الباقي يخرج من النقدي فقط: cashReceived هو النقدي المسلَّم فعليًا من
   العميل، والباقي = المسلَّم − جزء النقدي. received المحفوظة تاريخيًا
   = الإجمالي + الباقي، فتبقى معادلة «المستلم − الإجمالي = الباقي»
   صحيحة في الفواتير الأحادية والمقسّمة معًا.
   ترتيب الحساب: الإجمالي الفرعي بعد خصومات السطور − خصم الفاتورة
   اليدوي = الخاضع للضريبة، + الضريبة + رسوم التوصيل = الإجمالي.
   رسوم التوصيل لا تخضع للضريبة ولا للخصم اليدوي. خصم نقاط في
   فاتورة تاريخية لا يُعاد حسابه هنا؛ يبقى مبلغًا مقروءًا كما حُفظ. */
(function (global) {
  'use strict';

  const PAYMENT_METHODS = ['نقدي', 'بطاقة', 'محفظة'];
  const SPLIT_METHOD = 'تقسيم';

  // ت-6: أرقام عربية مشرقية/فارسية وفاصلة عربية تُقرأ عند الإدخال
  // («١٠» خصمًا = 10 لا صفرًا صامتًا).
  function parseNumber(value) {
    if (typeof value === 'string') {
      const normalized = value.trim()
        .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
        .replace(/٫/g, '.').replace(/٬/g, '');
      return Number(normalized);
    }
    return Number(value);
  }
  function toNonNegativeNumber(value) {
    const number = parseNumber(value);
    return Number.isFinite(number) ? Math.max(0, number) : 0;
  }

  // ت-6: تقريب عشري آمن لنصف القرش (إزاحة نصية لا ضرب عائم).
  function roundCents(value) {
    const num = parseNumber(value) || 0;
    if (!Number.isFinite(num)) return 0;
    const sign = num < 0 ? -1 : 1;
    const abs = Math.abs(num);
    const shifted = Number(abs + 'e2');
    return sign * Math.round(Number.isFinite(shifted) ? shifted : abs * 100) / 100;
  }

  function cents(value) {
    return Math.round(roundCents(value) * 100);
  }

  // تطبيع أجزاء الدفع: دمج تكرار نفس الطريقة، ترتيب ثابت
  // (نقدي، بطاقة، محفظة)، وحذف الأجزاء الصفرية. الطريقة غير المعروفة
  // أو المبلغ السالب يُعلَّمان invalid بدل إسقاطهما صامتًا، حتى يرفض
  // التحقق البيع بدل قبول مجموع ناقص.
  function normalizePaymentParts(parts) {
    const byMethod = new Map();
    let invalid = false;
    (Array.isArray(parts) ? parts : []).forEach(part => {
      const method = part && String(part.method || '');
      const amount = parseNumber(part && part.amount);
      if (!PAYMENT_METHODS.includes(method) || !Number.isFinite(amount) || amount < 0) {
        invalid = true;
        return;
      }
      byMethod.set(method, roundCents((byMethod.get(method) || 0) + amount));
    });
    const normalized = PAYMENT_METHODS
      .filter(method => byMethod.has(method) && byMethod.get(method) > 0)
      .map(method => ({ method, amount: byMethod.get(method) }));
    return { parts: normalized, invalid };
  }

  function partAmount(parts, method) {
    const part = (parts || []).find(item => item.method === method);
    return part ? part.amount : 0;
  }

  function calculateSale({ lines = [], discount = 0, taxRate = 0, paymentMethod = 'نقدي', received = 0, walletBalance = 0, walletBalanceVerified = false, paymentParts = null, cashReceived = null, deliveryFee = 0 } = {}) {
    // كل سطر يُقرَّب للقرش قبل الجمع (المرحلة 3-2): جمع الخام ثم
    // تقريبه يختلف قرشًا عن مجموع السطور المقرّبة في الإيصال.
    const subtotal = (Array.isArray(lines) ? lines : []).reduce((sum, line) => {
      if (!line || typeof line !== 'object') return sum;
      const price = toNonNegativeNumber(line.price);
      const quantity = toNonNegativeNumber(line.qty);
      const lineDiscount = Math.min(toNonNegativeNumber(line.discount), price * quantity);
      return roundCents(sum + roundCents(price * quantity - lineDiscount));
    }, 0);

    const roundedSubtotal = roundCents(subtotal);
    const safeDiscount = roundCents(Math.min(toNonNegativeNumber(discount), roundedSubtotal));
    const afterDiscount = roundCents(roundedSubtotal - safeDiscount);
    const taxable = afterDiscount;
    const safeTaxRate = Math.min(100, toNonNegativeNumber(taxRate));
    const tax = roundCents(taxable * (safeTaxRate / 100));
    const safeDeliveryFee = roundCents(toNonNegativeNumber(deliveryFee));
    const total = roundCents(taxable + tax + safeDeliveryFee);
    const safeWalletBalance = toNonNegativeNumber(walletBalance);
    // دفعة ب (3): لا مصدر حقيقي لرصيد المحفظة في المنصة — الرصيد
    // يُكتب يدويًا، فلا يُقبل بصمت كأنه موثَّق. التأكيد الصريح
    // من الكاشير (خانة في النافذة) يُمرَّر هنا ويُخزَّن مع
    // الفاتورة كمصدر يدوي غير موثَّق؛ بلا تأكيد يرفض التحقق.
    const walletVerified = walletBalanceVerified === true;
    const extras = { deliveryFee: safeDeliveryFee, walletBalanceVerified: walletVerified };

    if (Array.isArray(paymentParts)) {
      const { parts, invalid } = normalizePaymentParts(paymentParts);
      const partsTotal = roundCents(parts.reduce((sum, part) => sum + part.amount, 0));
      const cashPart = partAmount(parts, 'نقدي');
      const tendered = toNonNegativeNumber(cashReceived === null || cashReceived === undefined ? received : cashReceived);
      const change = cashPart > 0 ? roundCents(tendered - cashPart) : 0;
      return {
        subtotal: roundedSubtotal,
        discount: safeDiscount,
        tax,
        total,
        ...extras,
        // اختيار «تقسيم» بجزء واحد يبقى تقسيمًا ناقصًا يرفضه التحقق،
        // لا يتحول صامتًا لفاتورة أحادية.
        paymentMethod: parts.length > 1 || paymentMethod === SPLIT_METHOD
          ? SPLIT_METHOD
          : (parts[0] ? parts[0].method : paymentMethod),
        paymentParts: parts,
        paymentPartsInvalid: invalid,
        partsTotal,
        partsRemaining: roundCents(total - partsTotal),
        cashReceived: tendered,
        received: roundCents(partsTotal - cashPart + tendered),
        walletBalance: safeWalletBalance,
        change
      };
    }

    // طريقة واحدة (السلوك التاريخي): النقدي المسلَّم قد يزيد عن الإجمالي
    // والباقي منه؛ البطاقة/المحفظة تُحصَّل بالإجمالي بالضبط فلا باقي.
    const safeReceived = toNonNegativeNumber(received);
    const isCash = paymentMethod === 'نقدي';
    return {
      subtotal: roundedSubtotal,
      discount: safeDiscount,
      tax,
      total,
      ...extras,
      paymentMethod,
      paymentParts: PAYMENT_METHODS.includes(paymentMethod)
        ? [{ method: paymentMethod, amount: total }]
        : [],
      paymentPartsInvalid: false,
      partsTotal: total,
      partsRemaining: 0,
      cashReceived: isCash ? safeReceived : 0,
      received: isCash ? safeReceived : total,
      walletBalance: safeWalletBalance,
      change: isCash ? roundCents(safeReceived - total) : 0
    };
  }

  function validatePayment(payment = {}) {
    // ت-7: إجمالي صفر/سالب/فاسد ليس بيعًا — السلة الفارغة تمنعه
    // عمليًا لكن التحقق نفسه يجب أن يرفضه لا يقبله صامتًا.
    const rawTotal = parseNumber(payment.total);
    if (!Number.isFinite(rawTotal) || cents(rawTotal) <= 0) {
      throw new Error('invalid-total');
    }
    const total = toNonNegativeNumber(payment.total);
    // دفعة ب (3): مبلغ أي جزء محفظة (أحادي أو مقسَّم)، أو إجمالي
    // دفع محفظة بلا أجزاء (قديم) — يُفحص بعد سلامة الأجزاء
    // لا قبلها: جزء مخالف يُرفض أولًا برمز سلامة الأجزاء
    // (كما قبل)، ورصيد محفظة سليم البنية بلا تأكيد صريح من
    // الكاشير أنه تحقق منه يُرفض قبل الحفظ لا بعد قبض الثمن.
    // كتابة رقم كبير في الخانة وحدها لا تكفي — التأكيد خانة
    // منفصلة تُسجَّل مع الفاتورة.
    const walletPartAmount = Array.isArray(payment.paymentParts)
      ? partAmount(normalizePaymentParts(payment.paymentParts).parts, 'محفظة')
      : (payment.paymentMethod === 'محفظة' ? total : 0);
    // ت-7: أجزاء متعددة باسم طريقة واحدة تناقض — التقسيم اسمه تقسيم.
    if (Array.isArray(payment.paymentParts) && payment.paymentParts.length > 1
        && payment.paymentMethod !== SPLIT_METHOD) {
      throw new Error('invalid-payment-parts');
    }
    const walletBalance = toNonNegativeNumber(payment.walletBalance);

    if (Array.isArray(payment.paymentParts) && payment.paymentParts.length > 0
        && (payment.paymentMethod === SPLIT_METHOD || payment.paymentParts.length > 1)) {
      const { parts, invalid } = normalizePaymentParts(payment.paymentParts);
      if (invalid || parts.length < 2) throw new Error('invalid-payment-parts');
      const partsTotal = parts.reduce((sum, part) => sum + part.amount, 0);
      // مجموع صارم بالقرش: لا بيع بمجموع ناقص أو زائد ولو بقرش واحد.
      if (cents(partsTotal) !== cents(total)) throw new Error('payment-parts-mismatch');
      const cashPart = partAmount(parts, 'نقدي');
      const tendered = toNonNegativeNumber(
        payment.cashReceived === null || payment.cashReceived === undefined
          ? cashPart
          : payment.cashReceived);
      if (cashPart > 0 && cents(tendered) < cents(cashPart)) {
        throw new Error('insufficient-payment');
      }
      if (cashPart === 0 && tendered > 0) throw new Error('invalid-payment-parts');
      const walletPart = partAmount(parts, 'محفظة');
      if (walletPart > 0 && cents(walletBalance) < cents(walletPart)) {
        throw new Error('insufficient-wallet-balance');
      }
      // دفعة ب (3): رصيد كافٍ بلا تأكيد يُرفض بعد الكفاية —
      // رصيد ناقص يُبلَّغ أولًا بنقصه (كما قبل)، وكافٍ بلا
      // تأكيد يُرفض هنا لا يُقبل على رقم مكتوب.
      if (walletPart > 0 && payment.walletBalanceVerified !== true) {
        throw new Error('unverified-wallet-balance');
      }
      return true;
    }

    // جزء وحيد حاضر يجب أن يطابق الطريقة والإجمالي — تجاهله كان
    // يقبل دفعًا بمحفظة 1 على فاتورة نقدي 100.
    if (Array.isArray(payment.paymentParts) && payment.paymentParts.length === 1) {
      const { parts, invalid } = normalizePaymentParts(payment.paymentParts);
      if (invalid || parts.length !== 1
          || parts[0].method !== payment.paymentMethod
          || cents(parts[0].amount) !== cents(total)) {
        throw new Error('invalid-payment-parts');
      }
    }
    const { paymentMethod, received } = payment;
    if (!PAYMENT_METHODS.includes(paymentMethod)) {
      throw new Error('invalid-payment-method');
    }
    if (paymentMethod === 'نقدي' && cents(received) < cents(total)) {
      throw new Error('insufficient-payment');
    }
    if (paymentMethod === 'محفظة' && cents(walletBalance) < cents(total)) {
      throw new Error('insufficient-wallet-balance');
    }
    // دفعة ب (3): رصيد محفظة سليم البنية وكافٍ (أحادي أو بلا
    // أجزاء) بلا تأكيد يُرفض هنا — بعد فحصي السلامة والكفاية.
    if (walletPartAmount > 0 && payment.walletBalanceVerified !== true) {
      throw new Error('unverified-wallet-balance');
    }
    return true;
  }

  global.MatgarSales = Object.freeze({
    calculateSale, validatePayment, normalizePaymentParts, PAYMENT_METHODS, SPLIT_METHOD
  });
}(window));
