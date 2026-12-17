/* حسابات البيع مستقلة عن DOM وFirestore لتسهيل الاختبار وإعادة الاستخدام.
   تقسيم الدفع: paymentParts = [{ method, amount }] بمبالغ محسوبة من
   الفاتورة (لا المسلَّمة)، مجموعها يجب أن يساوي الإجمالي بالقرش.
   الباقي يخرج من النقدي فقط: cashReceived هو النقدي المسلَّم فعليًا من
   العميل، والباقي = المسلَّم − جزء النقدي. received المحفوظة تاريخيًا
   = الإجمالي + الباقي، فتبقى معادلة «المستلم − الإجمالي = الباقي»
   صحيحة في الفواتير الأحادية والمقسّمة معًا.
   ترتيب الحساب (التوصيل والولاء): الإجمالي الفرعي بعد خصومات السطور
   − خصم الفاتورة اليدوي − خصم استبدال النقاط = الخاضع للضريبة،
   + الضريبة + رسوم التوصيل = الإجمالي. أي: رسوم التوصيل لا تخضع
   للضريبة ولا للخصم اليدوي ولا لاستبدال النقاط، وخصم النقاط يقلل
   الخاضع للضريبة، وسقف خصم النقاط نسبة من (الفرعي − الخصم اليدوي).
   النقاط المكتسبة على (الفرعي − الخصم اليدوي − خصم النقاط) فقط،
   بلا ضريبة وبلا رسوم توصيل. */
(function (global) {
  'use strict';

  const PAYMENT_METHODS = ['نقدي', 'بطاقة', 'محفظة'];
  const SPLIT_METHOD = 'تقسيم';

  function toNonNegativeNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, number) : 0;
  }

  function roundCents(value) {
    return Math.round((Number(value) || 0) * 100) / 100;
  }

  function cents(value) {
    return Math.round((Number(value) || 0) * 100);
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
      const amount = Number(part && part.amount);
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

  function calculateSale({ lines = [], discount = 0, taxRate = 0, paymentMethod = 'نقدي', received = 0, walletBalance = 0, paymentParts = null, cashReceived = null, deliveryFee = 0, loyaltyRedeemPoints = 0, loyaltyPointValue = 0, loyaltyMaxPercent = 100, loyaltyEarnPerAmount = 0 } = {}) {
    const subtotal = lines.reduce((sum, line) => {
      const price = toNonNegativeNumber(line.price);
      const quantity = toNonNegativeNumber(line.qty);
      const lineDiscount = Math.min(toNonNegativeNumber(line.discount), price * quantity);
      return sum + Math.max(0, price * quantity - lineDiscount);
    }, 0);

    const roundedSubtotal = roundCents(subtotal);
    const safeDiscount = roundCents(Math.min(toNonNegativeNumber(discount), roundedSubtotal));
    const afterDiscount = roundCents(roundedSubtotal - safeDiscount);
    // استبدال النقاط: نقاط صحيحة فقط، وقيمتها لا تتجاوز قيمة الأصناف
    // بعد الخصم اليدوي. تجاوز سقف النسبة يُعلَّم loyaltyOverLimit
    // ليرفضه التأكيد صراحة بدل تقليص صامت يغيّر ما اتفق عليه العميل.
    const redeemPoints = Math.max(0, Math.floor(toNonNegativeNumber(loyaltyRedeemPoints)));
    const pointValue = toNonNegativeNumber(loyaltyPointValue);
    const maxPercent = Math.min(100, toNonNegativeNumber(loyaltyMaxPercent));
    const loyaltyMaxDiscount = roundCents(afterDiscount * maxPercent / 100);
    const loyaltyDiscount = roundCents(Math.min(redeemPoints * pointValue, afterDiscount));
    const loyaltyOverLimit = cents(redeemPoints * pointValue) > cents(loyaltyMaxDiscount);
    const taxable = roundCents(afterDiscount - loyaltyDiscount);
    const safeTaxRate = toNonNegativeNumber(taxRate);
    const tax = roundCents(taxable * (safeTaxRate / 100));
    const safeDeliveryFee = roundCents(toNonNegativeNumber(deliveryFee));
    const total = roundCents(taxable + tax + safeDeliveryFee);
    // الكسب: نقطة كاملة لكل مبلغ كامل من قيمة الأصناف المدفوعة فعليًا.
    const earnPerCents = cents(loyaltyEarnPerAmount);
    const loyaltyPointsEarned = earnPerCents > 0
      ? Math.floor(cents(taxable) / earnPerCents)
      : 0;
    const safeWalletBalance = toNonNegativeNumber(walletBalance);
    const extras = {
      deliveryFee: safeDeliveryFee,
      loyaltyDiscount,
      loyaltyPointsRedeemed: redeemPoints,
      loyaltyPointsEarned,
      loyaltyMaxDiscount,
      loyaltyOverLimit
    };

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
    const total = toNonNegativeNumber(payment.total);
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
      return true;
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
    return true;
  }

  // تحقق الاستبدال قبل البيع: رصيد كافٍ، ضمن سقف النسبة، ونقاط صحيحة.
  // الحسم النهائي داخل معاملة البيع على رصيد العميل الفعلي لحظتها.
  function validateLoyalty(payment = {}, balance = 0) {
    const redeemed = Math.max(0, Math.floor(toNonNegativeNumber(payment.loyaltyPointsRedeemed)));
    if (redeemed === 0) return true;
    if (payment.loyaltyOverLimit) throw new Error('loyalty-over-limit');
    if (redeemed > Math.max(0, Math.floor(toNonNegativeNumber(balance)))) {
      throw new Error('loyalty-insufficient-balance');
    }
    return true;
  }

  global.MatgarSales = Object.freeze({
    calculateSale, validatePayment, validateLoyalty, normalizePaymentParts, PAYMENT_METHODS, SPLIT_METHOD
  });
}(window));
