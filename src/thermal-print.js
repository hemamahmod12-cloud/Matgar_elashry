/* ===== الطباعة الحرارية 58/80مم =====
   تنسيق نقي لإيصال العميل وتذكرة المطبخ كصفحة HTML مستقلة تُطبع
   من المتصفح (@page بعرض الورق). حدود صريحة: حوار طباعة المتصفح
   يظهر دائمًا ويختار منه المستخدم الطابعة — لا طباعة صامتة مضمونة
   من صفحة ويب، ولا QR حاليًا حتى لا نضيف مكتبة ثقيلة لميزة اختيارية.
   كل الأسماء والعناوين تمر بـ esc() هنا قبل أي HTML. */
(function (global) {
  'use strict';

  /* ---------- أدوات صغيرة ---------- */
  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>\"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  }
  // دفعة C م-5/م-15: مبلغ/كمية عربية نصية تُطبع بقيمتها.
  function num(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value !== 'string') return 0;
    const cleaned = value.trim()
      .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
      .replace(/٫/g, '.').replace(/٬/g, '');
    const number = Number(cleaned);
    return Number.isFinite(number) ? number : 0;
  }
  // تاريخ بصيغه القديمة: رقم، نص رقمي/عربي، ISO، Timestamp.
  function dateMs(value) {
    if (value && typeof value.toMillis === 'function') return num(value.toMillis());
    if (value && value.seconds !== undefined) return num(value.seconds) * 1000;
    const numeric = num(value);
    if (numeric) return numeric;
    if (typeof value === 'string') {
      const parsed = Date.parse(value.trim());
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  }
  // مرتجعة بصيغها القديمة: 'false' ليست مرتجعة أبدًا.
  function isReturnedSale(sale) {
    if (!sale || typeof sale !== 'object') return false;
    const flag = sale.returned;
    if (flag === true || flag === 1) return true;
    if (typeof flag === 'string' && ['true', '1'].includes(flag.trim().toLowerCase())) return true;
    if (sale.status === 'returned') return true;
    return dateMs(sale.returnedAt) > 0;
  }
  function money(value, currency) {
    return num(value).toFixed(2) + ' ' + String(currency || 'ج.م');
  }
  function dateTimeText(ms) {
    // بلا تاريخ لا يُطبع تاريخ اليوم على فاتورة قديمة (رقم مضلل
    // على مستند رسمي) — تُعرض شرطة بدلًا منه.
    const value = dateMs(ms);
    if (!value) return '—';
    const date = new Date(value);
    try {
      return date.toLocaleString('ar-EG', {
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit'
      });
    } catch (_e) {
      return date.toISOString().slice(0, 16).replace('T', ' ');
    }
  }
  function timeText(ms) {
    const value = dateMs(ms);
    if (!value) return '—';
    const date = new Date(value);
    try {
      return date.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    } catch (_e) {
      return date.toISOString().slice(11, 16);
    }
  }

  /* ---------- إعدادات الطباعة (المدير يعدّلها من الإعدادات) ---------- */
  function normalizeSettings(settings) {
    const s = settings || {};
    return {
      // عرض الورق: 58 أو 80مم فقط، وأي قيمة أخرى تعود للافتراضي 80.
      printPaperWidth: Number(s.printPaperWidth) === 58 ? 58 : 80,
      printAutoReceipt: s.printAutoReceipt === true,
      printAutoKitchen: s.printAutoKitchen === true
    };
  }

  /* ---------- نية طباعة معلّقة (بند 4، إصلاح C) ----------
     window.open خارج إيماءة المستخدم (طباعة تلقائية بعد البيع،
     أو تذكرة مطبخ أثناء مزامنة) يحجبه المتصفح غالبًا فيفشل
     بصمت. النية المحجوبة تُحفظ هنا (localStorage، سقف 5،
     الأحدث أولًا) وتظهر زر «طباعة معلّقة» في شاشة الكاشير —
     الطباعة نفسها تتم لاحقًا بضغطة مستخدم فلا حجب. اللقطة
     حقول الإيصال فقط (بلا بيانات زائدة)، ونية فاسدة/بلا بيع
     تُحذف من العرض بصمت. */
  const PRINT_INTENT_STORAGE = 'matgar-pending-print-v1';
  const PRINT_INTENT_MAX = 5;
  const PRINT_SALE_FIELDS = ['invoiceNo', 'clientOperationId', 'date', 'subtotal',
    'discount', 'loyaltyDiscount', 'loyaltyPointsRedeemed', 'loyaltyPointsEarned',
    'loyaltyBalanceAfter', 'tax', 'deliveryFee', 'total', 'paymentMethod',
    'paymentParts', 'cashReceived', 'received', 'change', 'customerName',
    'customerPhone', 'customerAddress', 'cashierName', 'restaurantOrder',
    'returned', 'customerId'];
  const PRINT_ITEM_FIELDS = ['name', 'nameSnapshot', 'qty', 'price', 'unitPrice',
    'discount', 'lineDiscount', 'size', 'modifiers'];
  let printIntentCounter = 0;
  function printStorage(storage) {
    if (storage) return storage;
    try { return global.localStorage || null; } catch (_e) { return null; }
  }
  function printSaleSnapshot(sale) {
    const source = sale && typeof sale === 'object' ? sale : {};
    const snapshot = {};
    PRINT_SALE_FIELDS.forEach(field => {
      if (source[field] !== undefined && source[field] !== null) snapshot[field] = source[field];
    });
    snapshot.items = (Array.isArray(source.items) ? source.items : []).slice(0, 100)
      .filter(item => item && typeof item === 'object')
      .map(item => {
        const line = {};
        PRINT_ITEM_FIELDS.forEach(field => {
          if (item[field] !== undefined && item[field] !== null) line[field] = item[field];
        });
        return line;
      });
    return snapshot;
  }
  function listPrintIntents(storage) {
    const store = printStorage(storage);
    if (!store) return [];
    let parsed = null;
    try { parsed = JSON.parse(store.getItem(PRINT_INTENT_STORAGE) || '[]'); }
    catch (_e) { return []; }
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(intent => intent && typeof intent === 'object'
        && typeof intent.id === 'string' && intent.id
        && (intent.kind === 'receipt' || intent.kind === 'kitchen')
        && intent.sale && typeof intent.sale === 'object')
      .slice(0, PRINT_INTENT_MAX);
  }
  function savePrintIntents(storage, intents) {
    const store = printStorage(storage);
    if (!store) return false;
    try {
      store.setItem(PRINT_INTENT_STORAGE, JSON.stringify(intents.slice(0, PRINT_INTENT_MAX)));
      return true;
    } catch (_e) { return false; }
  }
  function queuePrintIntent(storage, sale, kind) {
    const snapshot = printSaleSnapshot(sale);
    if (!snapshot.items.length && !num(snapshot.total)) return null;
    const intent = {
      id: 'print-' + Date.now().toString(36) + '-' + (printIntentCounter += 1),
      kind: kind === 'kitchen' ? 'kitchen' : 'receipt',
      sale: snapshot,
      at: Date.now()
    };
    const existing = listPrintIntents(storage);
    const list = [intent].concat(existing);
    if (!savePrintIntents(storage, list)) return null;
    // دفعة D: سقوط الأقدم عند السقف معلَن لا صامت — المستدعي
    // يخبر الكاشير برقم الإيصال الساقط.
    if (existing.length >= PRINT_INTENT_MAX) {
      intent.droppedInvoiceNo = existing[existing.length - 1].sale.invoiceNo ?? null;
    }
    return intent;
  }
  function clearPrintIntent(storage, id) {
    const list = listPrintIntents(storage);
    const next = list.filter(intent => intent.id !== String(id));
    if (next.length === list.length) return false;
    return savePrintIntents(storage, next);
  }
  function takePrintIntent(storage, id) {
    const found = listPrintIntents(storage).find(intent => intent.id === String(id)) || null;
    if (!found) return null;
    clearPrintIntent(storage, id);
    return found;
  }

  // عرض منطقة الطباعة الفعلية داخل الورق (الهامش الآمن للطابعة).
  function printableWidthMm(paperWidth) {
    return paperWidth === 58 ? 48 : 72;
  }

  /* ---------- نوع الطلب وبياناته ---------- */
  const ORDER_TYPE_LABELS = {
    dine_in: 'صالة', takeaway: 'سفري',
    delivery: 'توصيل', pickup: 'استلام'
  };
  function orderTypeLabel(sale) {
    const type = sale && sale.restaurantOrder && sale.restaurantOrder.orderType;
    if (ORDER_TYPE_LABELS[type]) return ORDER_TYPE_LABELS[type];
    return sale && sale.deliveryStatus ? 'توصيل' : 'سفري';
  }
  function isDelivery(sale) {
    return Boolean(sale && (sale.restaurantOrder?.orderType === 'delivery' || sale.deliveryStatus));
  }

  /* ---------- أجزاء الدفع (تقسيم أو طريقة واحدة/قديمة) ---------- */
  const PAYMENT_METHODS = ['نقدي', 'بطاقة', 'محفظة'];
  function paymentPartsOf(sale) {
    if (global.MatgarUtils && typeof global.MatgarUtils.paymentPartsOf === 'function') {
      return global.MatgarUtils.paymentPartsOf(sale);
    }
    // نسخة احتياطية بلا shared-utils: نفس قاعدة م-10 — أجزاء فاسدة
    // أو «تقسيم» بلا أجزاء صالحة = بلا أجزاء مقروءة، لا نقدي كامل.
    const total = num(sale && sale.total);
    const raw = sale && Array.isArray(sale.paymentParts) ? sale.paymentParts : null;
    if (raw && raw.length >= 1 && raw.length <= 3) {
      const seen = new Set();
      const parts = [];
      let valid = true;
      for (const part of raw) {
        const method = part && String(part.method || '');
        const amount = Number(part && part.amount);
        if (!PAYMENT_METHODS.includes(method) || seen.has(method)
            || !Number.isFinite(amount) || amount < 0
            || (raw.length > 1 && amount <= 0)) { valid = false; break; }
        seen.add(method);
        parts.push({ method, amount });
      }
      const sum = parts.reduce((acc, part) => acc + part.amount, 0);
      if (valid && Math.round(sum * 100) === Math.round(total * 100)) return parts;
      return [];
    }
    const hasParts = sale && sale.paymentParts !== undefined && sale.paymentParts !== null
      && !(Array.isArray(sale.paymentParts) && sale.paymentParts.length === 0);
    if (hasParts || (sale && sale.paymentMethod === 'تقسيم')) return [];
    const method = PAYMENT_METHODS.includes(sale && sale.paymentMethod)
      ? sale.paymentMethod : 'نقدي';
    return [{ method, amount: total }];
  }

  /* ---------- هيكل صفحة الطباعة المشترك ---------- */
  function printDocument(title, paperWidth, bodyHtml, extraCss) {
    const width = printableWidthMm(paperWidth);
    const baseFont = paperWidth === 58 ? 12 : 12.5; // لا خط تحت 12px (قاعدة التصميم)
    return '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">'
      + '<title>' + esc(title) + '</title><style>'
      + '@page{size:' + paperWidth + 'mm auto;margin:0}'
      + '@media print{body{margin:0}}'
      + '*{box-sizing:border-box}'
      + 'body{font-family:Arial,Tahoma,sans-serif;color:#000;margin:0;'
      + 'font-size:' + baseFont + 'px;font-variant-numeric:tabular-nums;'
      + '-webkit-print-color-adjust:exact;print-color-adjust:exact}'
      + '.ticket{width:' + width + 'mm;margin:0 auto;padding:2mm 1mm 4mm}'
      + '.head{text-align:center;border-bottom:1px dashed #000;padding-bottom:6px;margin-bottom:6px}'
      + '.print-logo{display:block;max-width:60%;max-height:16mm;object-fit:contain;margin:0 auto 4px}'
      + '.store{font-size:' + (paperWidth === 58 ? 15 : 18) + 'px;font-weight:700}'
      + '.meta{font-size:12px;margin-top:2px}'
      + '.line{display:flex;justify-content:space-between;gap:8px;padding:2px 0}'
      + '.line>span{min-width:0;overflow-wrap:anywhere}'
      + '.line .num{direction:ltr;unicode-bidi:embed;white-space:nowrap}'
      + '.line .txt{overflow-wrap:anywhere;text-align:left}'
      + '.sep{border-top:1px dashed #000;margin:6px 0}'
      + 'table{width:100%;border-collapse:collapse}'
      + 'th,td{padding:3px 1px;border-bottom:1px dotted #666;text-align:right;vertical-align:top;overflow-wrap:anywhere}'
      + 'td.n,th.n{text-align:left;direction:ltr;unicode-bidi:embed;white-space:nowrap}'
      + '.total{font-weight:700;font-size:' + (paperWidth === 58 ? 13.5 : 16) + 'px;'
      + 'border-top:2px solid #000;margin-top:4px;padding-top:5px}'
      + '.foot{text-align:center;border-top:1px dashed #000;margin-top:8px;padding-top:6px}'
      + (extraCss || '')
      + '</style></head><body><div class="ticket" data-paper-width="' + paperWidth + '">'
      + bodyHtml
      + '</div><script>window.onload=function(){window.print();'
      + 'window.onafterprint=function(){window.close()}}<\/script></body></html>';
  }

  function line(label, value) {
    return '<div class="line"><span>' + esc(label) + '</span>'
      + '<span class="num">' + esc(value) + '</span></div>';
  }
  // قيمة نصية طويلة (عنوان/اسم/مرجع): تلتف داخل الورق بدل أن تفيض
  // عن 58مم وتُقصّ، بخلاف الأرقام التي تبقى سطرًا واحدًا.
  function textLine(label, value) {
    return '<div class="line"><span>' + esc(label) + '</span>'
      + '<span class="txt">' + esc(value) + '</span></div>';
  }
  // تسمية سطر الفاتورة (الاسم + الحجم/الإضافات المحفوظة): فواتير
  // الخادم تخزن nameSnapshot/unitPrice/lineDiscount لا name/price/
  // discount، والمصدر الواحد MatgarUtils.saleItemLabel — مع نسخة
  // احتياطية محلية إن حُمّل هذا الملف وحده بلا shared-utils.
  function saleItemLabel(item) {
    if (global.MatgarUtils && typeof global.MatgarUtils.saleItemLabel === 'function') {
      return global.MatgarUtils.saleItemLabel(item);
    }
    const base = (item && (item.name || item.nameSnapshot)) || '';
    const modifiers = (item && Array.isArray(item.modifiers) ? item.modifiers : [])
      .map(m => (m && (m.name || m)) || '')
      .filter(value => value !== '' && value !== null && value !== undefined)
      .join(' + ');
    const detail = [item && item.size, modifiers].filter(Boolean).join(' · ');
    return detail ? base + ' · ' + detail : base;
  }

  /* ---------- إيصال العميل الحراري ---------- */
  function receiptDocument(sale, options) {
    const opts = options || {};
    const cfg = normalizeSettings(opts.settings || { printPaperWidth: opts.paperWidth });
    const currency = opts.currency || 'ج.م';
    const items = Array.isArray(sale && sale.items) ? sale.items : [];
    // م-11: حقل غائب/غير رقمي لا يُطبع صفرًا مضللًا — الفرعي يُشتق
    // من سطور الفاتورة، والمستلم لغير النقدي من الإجمالي.
    const presentNum = value => (value === null || value === undefined
      || String(value).trim() === '' || !Number.isFinite(Number(value)))
      ? null : Number(value);
    const linesSubtotal = items.reduce((sum, item) => sum + Math.max(0,
      num(item && item.qty) * num(item && (item.price ?? item.unitPrice))
      - num(item && (item.discount ?? item.lineDiscount))), 0);
    const derivedSubtotal = items.length ? linesSubtotal
      : num(sale.total) + num(sale.discount) + num(sale.loyaltyDiscount)
        - num(sale.tax) - num(sale.deliveryFee);
    const subtotal = presentNum(sale.subtotal) ?? Math.max(0, derivedSubtotal);
    const rows = items.map(item => {
      const qty = num(item.qty);
      const price = num(item.price ?? item.unitPrice);
      // خصم السطر في فواتير الخادم lineDiscount لا discount؛ بلا
      // قراءته كانت إعادة الطباعة تتجاهله فلا تجمع السطور للإجمالي.
      const discount = num(item.discount ?? item.lineDiscount);
      const lineTotal = Math.max(0, qty * price - discount);
      return '<tr><td>' + esc(saleItemLabel(item)) + '</td>'
        + '<td class="n">' + esc(qty) + '</td>'
        + '<td class="n">' + esc(money(price, currency)) + '</td>'
        + '<td class="n">' + esc(money(lineTotal, currency)) + '</td></tr>';
    }).join('');

    // سطور الحساب: لا يظهر سطر صفري، والإجمالي دائمًا.
    let totals = line('الإجمالي الفرعي', money(subtotal, currency));
    if (num(sale.discount) > 0) totals += line('الخصم', '-' + money(sale.discount, currency));
    if (num(sale.loyaltyDiscount) > 0) {
      totals += line('خصم نقاط تاريخي', '-' + money(sale.loyaltyDiscount, currency));
    }
    if (num(sale.tax) > 0) totals += line('الضريبة', money(sale.tax, currency));
    if (num(sale.deliveryFee) > 0) totals += line('رسوم التوصيل', money(sale.deliveryFee, currency));
    totals += '<div class="line total"><span>الإجمالي</span>'
      + '<span class="num">' + esc(money(sale.total, currency)) + '</span></div>';

    // الدفع: الأجزاء عند التقسيم، والمستلم والباقي دائمًا. م-11:
    // مستلم غائب لغير النقدي = الإجمالي (حُصّل بالضبط)، وللنقدي =
    // الإجمالي على الأقل لا صفر؛ ونقدي التقسيم الغائب = جزء النقدي.
    // الباقي الغائب يُشتق من المستلم الفعلي ناقص الإجمالي.
    const parts = paymentPartsOf(sale);
    let payment = '';
    let effectiveReceived = presentNum(sale.received);
    if (parts.length > 1) {
      payment += line('طريقة الدفع', 'تقسيم');
      parts.forEach(part => { payment += line(part.method, money(part.amount, currency)); });
      const cashPart = parts.find(part => part.method === 'نقدي');
      if (cashPart) {
        const cashReceived = presentNum(sale.cashReceived)
          ?? (effectiveReceived !== null
            ? Math.max(cashPart.amount, effectiveReceived - (num(sale.total) - cashPart.amount))
            : cashPart.amount);
        payment += line('النقدي المستلم', money(cashReceived, currency));
        effectiveReceived = num(sale.total) - cashPart.amount + cashReceived;
      } else if (effectiveReceived === null) {
        effectiveReceived = num(sale.total);
      }
    } else {
      payment += line('طريقة الدفع', parts[0] ? parts[0].method : 'دفع فاسد — راجع الفاتورة');
      if (effectiveReceived === null) effectiveReceived = num(sale.total);
      payment += line('المستلم', money(effectiveReceived, currency));
    }
    const change = presentNum(sale.change)
      ?? Math.max(0, (effectiveReceived ?? num(sale.total)) - num(sale.total));
    payment += line('الباقي', money(change, currency));

    // العميل والتوصيل، وسطور نقاط فاتورة تاريخية إن وُجدت أصلًا.
    let customer = '';
    if (isDelivery(sale)) customer += textLine('نوع الطلب', 'توصيل');
    // المرجع طاولة فقط (صالة): لغيرها لا يُطبع هنا، فاسم
    // العميل يُطبع مرة واحدة في سطر «العميل» تحته.
    else if (sale.restaurantOrder?.orderType === 'dine_in' && sale.restaurantOrder?.reference) {
      customer += textLine(orderTypeLabel(sale), sale.restaurantOrder.reference);
    }
    if (sale.customerName) customer += textLine('العميل', sale.customerName);
    if (sale.customerPhone) customer += textLine('تليفون العميل', sale.customerPhone);
    if (isDelivery(sale) && sale.customerAddress) customer += textLine('العنوان', sale.customerAddress);
    if (num(sale.loyaltyPointsRedeemed) > 0) {
      customer += line('نقاط مستبدلة', num(sale.loyaltyPointsRedeemed) + ' نقطة');
    }
    if (num(sale.loyaltyPointsEarned) > 0) {
      customer += line('نقاط مكتسبة', num(sale.loyaltyPointsEarned) + ' نقطة');
    }
    if (sale.customerId && sale.loyaltyBalanceAfter !== null
        && sale.loyaltyBalanceAfter !== undefined) {
      customer += line('رصيد نقاطك', num(sale.loyaltyBalanceAfter) + ' نقطة');
    }
    if (isReturnedSale(sale)) customer += textLine('الحالة', 'فاتورة مرتجعة');

    const logo = opts.logoSrc
      ? '<img src="' + esc(opts.logoSrc) + '" alt="شعار المتجر" class="print-logo">'
      : '';
    const body = '<div class="head">' + logo
      + '<div class="store">' + esc(opts.storeName || 'مطعم وكافيه العشري') + '</div>'
      + '<div class="meta">فاتورة رقم #' + esc(sale.invoiceNo ?? '—') + '</div>'
      + '<div class="meta">' + esc(dateTimeText(sale.date)) + '</div>'
      + '<div class="meta">الكاشير: ' + esc(sale.cashierName || '—') + '</div></div>'
      + '<table><thead><tr><th>الصنف</th><th class="n">ك</th>'
      + '<th class="n">سعر</th><th class="n">الإجمالي</th></tr></thead>'
      + '<tbody>' + rows + '</tbody></table>'
      + totals
      + (customer ? '<div class="sep"></div>' + customer : '')
      + '<div class="sep"></div>' + payment
      + '<div class="foot">شكرًا لزيارتكم</div>';
    return printDocument('فاتورة #' + (sale.invoiceNo ?? ''), cfg.printPaperWidth, body);
  }

  /* ---------- تذكرة المطبخ الحرارية (خط كبير واضح) ---------- */
  function kitchenDocument(sale, options) {
    const opts = options || {};
    const cfg = normalizeSettings(opts.settings || { printPaperWidth: opts.paperWidth });
    const items = Array.isArray(sale && sale.items) ? sale.items : [];
    const reference = sale.restaurantOrder?.reference || '';
    const note = sale.restaurantOrder?.note || '';
    const bigFont = cfg.printPaperWidth === 58 ? 15 : 18;
    const rows = items.map(item =>
      '<div class="kitem"><span class="kqty">' + esc(num(item.qty)) + ' ×</span> '
      + esc(saleItemLabel(item)) + '</div>'
    ).join('');
    let customer = '';
    if (isDelivery(sale)) {
      if (sale.customerName) customer += textLine('العميل', sale.customerName);
      if (sale.customerPhone) customer += textLine('التليفون', sale.customerPhone);
      if (sale.customerAddress) customer += textLine('العنوان', sale.customerAddress);
    } else if (sale.restaurantOrder?.orderType === 'pickup' && sale.customerName) {
      customer += textLine('المستلم', sale.customerName);
    }
    // تسمية الطلب كشاشة المطبخ حرفيًا: صالة بلا طاولة تُسمى كذلك،
    // والاستلام باسم مستلمه — لا «صالة»/«استلام» عاريتين على الورقة.
    const orderLabel = (global.MatgarUtils
      && typeof global.MatgarUtils.orderLabelForSale === 'function')
      ? global.MatgarUtils.orderLabelForSale(sale)
      : orderTypeLabel(sale) + (sale.restaurantOrder?.orderType === 'dine_in' && reference ? ' · ' + reference : '');
    const body = '<div class="head">'
      + '<div class="store">تذكرة مطبخ</div>'
      + '<div class="korder">طلب #' + esc(sale.invoiceNo ?? '—') + '</div>'
      + '<div class="meta">الوقت: ' + esc(timeText(sale.kitchenCreatedAt || sale.date)) + '</div>'
      + '<div class="meta">' + esc(orderLabel) + '</div></div>'
      + rows
      + (note ? '<div class="knote">ملاحظة: ' + esc(note) + '</div>' : '')
      + (customer ? '<div class="sep"></div>' + customer : '');
    const css = '.korder{font-size:' + (bigFont + 6) + 'px;font-weight:700;margin:2px 0}'
      + '.kitem{font-size:' + bigFont + 'px;font-weight:700;line-height:1.5;'
      + 'border-bottom:1px dotted #666;padding:4px 0}'
      + '.kqty{direction:ltr;unicode-bidi:embed}'
      + '.knote{font-size:' + (bigFont - 1) + 'px;font-weight:700;'
      + 'border:2px solid #000;padding:5px;margin-top:8px}';
    return printDocument('تذكرة مطبخ #' + (sale.invoiceNo ?? ''), cfg.printPaperWidth, body, css);
  }

  global.MatgarPrint = Object.freeze({
    normalizeSettings, printableWidthMm, orderTypeLabel,
    receiptDocument, kitchenDocument,
    PRINT_INTENT_STORAGE, PRINT_INTENT_MAX, printSaleSnapshot,
    queuePrintIntent, listPrintIntents, clearPrintIntent, takePrintIntent
  });
}(window));
