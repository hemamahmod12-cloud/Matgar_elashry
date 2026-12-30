/* أدوات مشتركة مستقلة عن واجهة النظام — متوافقة مع GitHub Pages دون bundler. */
(function (global) {
  'use strict';

  const CSV_HEADER_MAP = {
    name: 'name', 'اسم المنتج': 'name', 'الاسم': 'name', 'اسم الصنف': 'name',
    barcode: 'barcode', 'باركود': 'barcode', 'الباركود': 'barcode', 'كود': 'barcode',
    category: 'category', 'فئة': 'category', 'الفئة': 'category',
    buyprice: 'buyPrice', 'buy price': 'buyPrice', 'سعر الشراء': 'buyPrice', 'تكلفة الصنف': 'buyPrice',
    sellprice: 'sellPrice', 'sell price': 'sellPrice', 'سعر البيع': 'sellPrice',
    qty: 'qty', quantity: 'qty', 'الكمية': 'qty',
    minqty: 'minQty', 'min qty': 'minQty', 'الحد الادنى': 'minQty', 'حد التنبيه': 'minQty',
    unit: 'unit', 'الوحدة': 'unit',
    type: 'type', 'نوع الصنف': 'type', 'نوع الصنف في المنيو': 'type',
    description: 'description', 'الوصف': 'description',
    sizes: 'sizes', 'الأحجام': 'sizes', 'المقاسات': 'sizes',
    modifiers: 'modifiers', 'الإضافات': 'modifiers',
    preparationtime: 'preparationTime', 'مدة التحضير': 'preparationTime',
    kitchenstation: 'kitchenStation', 'محطة التحضير': 'kitchenStation',
    active: 'active', 'ظاهر للبيع': 'active'
  };

  const arabicDigitsToLatin = text => String(text)
    .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[۰-۹]/g, digit => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)));

  // رقم من قيمة قديمة بأرقام عربية/مشرقية أو فاصلة عربية عشرية
  // («١٤٫٥» = 14.5): Number/parseFloat عليها NaN فيصفّرانها
  // بصمت (ضريبة «١٤» كانت تصبح صفرًا عند كل حفظ). يرجع رقمًا
  // أو null إن لم تُقرأ كرقم إطلاقًا — لا صفرًا مخترعًا.
  /* ================= الأرقام العربية والمصاريف والمورّدون ================= */
  function parseArabicNumber(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string') return null;
    let cleaned = arabicDigitsToLatin(value.trim())
      .replace(/٫/g, '.').replace(/٬/g, '');
    if (!cleaned) return null;
    // فاصلة عشرية «12,5» لا تصبح 125، وفواصل آلاف «1,000» تُحذف،
    // وما عداهما غير مقروء لا يُخمَّن (نفس جدول num في data-schema).
    if (/^-?\d+,\d{1,2}$/.test(cleaned)) cleaned = cleaned.replace(',', '.');
    else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned)) cleaned = cleaned.replace(/,/g, '');
    else if (cleaned.includes(',')) return null;
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }

  // رقم قديم بقيمته للتقارير والمخزون: عربي/نص رقمي يُقرأ،
  // وغير المقروء صفر كما كان Number(...) || 0 — لا يُستخدم
  // لمدخلات جديدة (هناك الرفض الصريح، البند 6).
  function legacyNum(value) {
    const parsed = parseArabicNumber(value);
    return parsed === null ? 0 : parsed;
  }

  // مبلغ مصروف صالح: أرقام عربية تُقرأ بقيمتها، والسالب/غير
  // المقروء مرفوض (null) لا صفرًا ولا سالبًا يسمّم مجاميع التقارير.
  function expenseAmount(value) {
    const parsed = parseArabicNumber(value);
    if (parsed === null || parsed < 0) return null;
    return roundMoney(parsed);
  }
  // فئة مصروف مطبّعة: قصّ ودمج مسافات داخلية، فـ« إيجار » و«إيجار»
  // فئة واحدة لا فئتان في التقارير؛ الفارغة «أخرى».
  function expenseCategory(value) {
    const text = String(value ?? '').trim().replace(/\s+/g, ' ');
    return text || 'أخرى';
  }
  function normalizeExpenseRecord(expense) {
    const record = expense && typeof expense === 'object' ? expense : {};
    const amount = expenseAmount(record.amount);
    return {
      ...record,
      amount,
      category: expenseCategory(record.category),
      valid: amount !== null
    };
  }

  // اسم مورّد مطبَّع: قصّ ودمج مسافات داخلية، فـ« المورد  التجاري »
  // و«المورد التجاري» مورّد واحد لا اثنان في القائمة.
  function normalizeSupplierName(value) {
    return String(value ?? '').trim().replace(/\s+/g, ' ');
  }
  // وجود مورّد في قائمة مختلطة (نص أو كائن {name}): المطابقة
  // على الاسم المطبَّع بلا حساسية لحالة الأحرف — فحص includes
  // الصارم كان يفشل مع كائنات محمّلة من السحابة فيضيف المكرر
  // في كل حفظ صنف.
  function hasSupplierName(list, name) {
    const wanted = normalizeSupplierName(name).toLowerCase();
    if (!wanted) return false;
    return (Array.isArray(list) ? list : []).some(item => {
      const entry = typeof item === 'string' ? item : (item && item.name);
      return normalizeSupplierName(entry).toLowerCase() === wanted;
    });
  }

  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  }

  // دور المدير بصيغ قديمة: سجل قديم قد يحمل 'Admin' أو 'مدير' أو
  // مسافات زائدة، فلا يُقفل المدير الحقيقي خارج أدواته بحارس صارم.
  function isAdminRole(role) {
    const value = String(role == null ? '' : role).trim().toLowerCase();
    return value === 'admin' || value === 'administrator'
      || value === 'manager' || value === 'مدير';
  }
  // ح-3: تطبيع الدور مرة واحدة لصيغة القواعد والواجهة معًا:
  // 'Admin'/'manager'/'مدير'/مسافات = admin، و'كاشير' = cashier،
  // وغير ذلك بلا دور. بلا تطبيع كان دور 'كاشير' يُعامل كمدير في
  // قراءة الحالة، وقائمة تعديل المستخدم تخفض المدير القديم صامتًا.
  // م-19: البريد الداخلي مشتق من اسم المستخدم بحذف كل غير
  // اللاتيني — اسمان عربيان مختلفان كانا يتحولان لنفس
  // user@... فيتصادمان. الاسم المقبول هو الذي يساوي صورته
  // المنظفة حرفيًا، ولا يصطدم ببريد مستخدم موجود (مشتق من
  // اسمه القديم أو محفوظ في authEmail). يرجع رسالة أو ''.
  function internalEmailForUsername(username) {
    const clean = String(username || '').toLowerCase().trim()
      .replace(/[^a-z0-9._-]/g, '');
    return `${clean || 'user'}@matgar-elashry.app`;
  }
  function usernameEmailProblem(username, existingUsers, excludeId) {
    const normalized = String(username || '').trim().toLowerCase();
    const clean = normalized.replace(/[^a-z0-9._-]/g, '');
    if (!clean || clean !== normalized
      || !/^[a-z0-9][a-z0-9._-]*$/.test(clean) || clean.endsWith('.')
      || clean.includes('..')) {
      return 'اسم المستخدم يجب أن يكون بحروف لاتينية وأرقام فقط (ويمكن . _ - بينها) بلا مسافات أو حروف عربية — الاسم العربي يتصادم مع غيره في حساب الدخول';
    }
    const email = internalEmailForUsername(normalized);
    const clash = (Array.isArray(existingUsers) ? existingUsers : []).some(user => {
      if (!user) return false;
      if (excludeId !== undefined && excludeId !== null
        && String(user.id) === String(excludeId)) return false;
      const saved = String(user.authEmail || '').trim().toLowerCase();
      return saved === email
        || internalEmailForUsername(user.username) === email;
    });
    return clash
      ? 'اسم المستخدم ده يتصادم مع حساب دخول موجود — اختر اسمًا مختلفًا'
      : '';
  }
  // م-22: حارس مدير واحد للدوال الحساسة — فارغ/كاشير/دور
  // مجهول مرفوض، وصيغ المدير القديمة مقبولة كnormalizeRole.
  function isAdminUser(user) {
    return !!user && typeof user === 'object' && normalizeRole(user.role) === 'admin';
  }
  // المساعد للمدير فقط (قرار أبو 2026-12-30): الكاشير لا يرى
  // الفقاعة ولا مفتاح Gemini — دور قديم نصي/عربي يُطبَّع هنا.
  function assistantAllowed(user) { return isAdminUser(user); }
  // م-23: معرّف قديم رقمي في السجل ونصي من DOM — مقارنة
  // صارمة كانت تجعل الزر لا يفعل شيئًا. الفارغ لا يطابق شيئًا.
  function sameId(a, b) {
    if (a === null || a === undefined || b === null || b === undefined) return false;
    const left = String(a); const right = String(b);
    return left !== '' && left === right;
  }
  function findById(list, id) {
    return (Array.isArray(list) ? list : [])
      .find(item => item && sameId(item.id, id));
  }
  // م-27: دمج قيم نموذج الإعدادات فوق الحالية بلا تعديل
  // الأصل — حفظ الشعار كان يكتب state.settings القديمة ثم
  // يعيد فتح النموذج فتضيع تعديلات الاسم/الهاتف غير المحفوظة.
  // extra.logoDataUrl: قيمة = شعار جديد، null = إزالة.
  // ت-16: وقت قيد المراجعة بصيغه القديمة؛ الغائب/الفاسد null لا «الآن».
  function auditTimeMs(entry) {
    const value = entry && typeof entry === 'object' ? (entry.createdAt ?? entry.at) : null;
    let ms = null;
    if (typeof value === 'number') ms = value;
    else if (typeof value === 'string' && value.trim()) {
      ms = /^\d+(\.\d+)?$/.test(value.trim()) ? Number(value.trim()) : Date.parse(value);
    } else if (value && typeof value.toMillis === 'function') {
      try { ms = value.toMillis(); } catch (_e) { ms = null; }
    } else if (value && typeof value.seconds === 'number') {
      ms = value.seconds * 1000 + Math.floor((Number(value.nanoseconds) || 0) / 1e6);
    }
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  // ت-17: مصروفات الفترة بتاريخ مطبّع (رقم/نص/ISO/ثوانٍ) وحد أعلى
  // الآن+5دقائق (انحراف ساعة) — المستقبلي البعيد لا يتصدر القائمة.
  function expensesInRange(expenses, startMs, nowMs) {
    const start = Number(startMs) || 0;
    const ceiling = (Number(nowMs) || Date.now()) + 5 * 60 * 1000;
    return (Array.isArray(expenses) ? expenses : [])
      .filter(e => e && typeof e === 'object' && !isDeletedFlag(e.deleted))
      .map(e => {
        // مبلغ عربي/سالب يُطبَّع هنا حتى لا يظهر صفرًا في القائمة؛
        // غير المقروء يُترك كما هو ليُراجع لا ليُصفَّر.
        const amount = expenseAmount(e.amount);
        return { ...e, amount: amount !== null ? amount : e.amount, dateMs: auditTimeMs({ createdAt: e.date }) };
      })
      .filter(e => e.dateMs !== null && e.dateMs >= start && e.dateMs <= ceiling)
      .sort((a, b) => b.dateMs - a.dateMs);
  }

  function mergeSettingsForm(current, form, extra) {
    const base = current && typeof current === 'object' ? current : {};
    const values = form && typeof form === 'object' ? form : {};
    const text = (value, max) => String(value ?? '').trim().slice(0, max);
    const ownerRaw = text(values.ownerWhatsapp, 40);
    const ownerWhatsapp = ownerRaw ? normalizeWhatsappNumber(ownerRaw) : '';
    if (ownerRaw && !ownerWhatsapp) {
      return { error: 'رقم واتساب صاحب المحل غير صالح — اكتبه بصيغة دولية مثل 201000000000 أو محلي 01000000000', settings: null };
    }
    const settings = { ...base,
      storeName: text(values.storeName, 200) || 'مطعم وكافيه العشري',
      contactPhone: text(values.contactPhone, 40),
      contactWhatsapp: text(values.contactWhatsapp, 40),
      ownerWhatsapp,
      contactAddress: text(values.contactAddress, 160),
      taxRate: Math.min(100, Math.max(0, parseArabicNumber(values.taxRate) ?? 0)),
      currency: text(values.currency, 20) || 'ج.م',
      startupNotice: text(values.startupNotice, 500)
    };
    if (extra && Object.prototype.hasOwnProperty.call(extra, 'logoDataUrl')) {
      if (extra.logoDataUrl) settings.logoDataUrl = extra.logoDataUrl;
      else delete settings.logoDataUrl;
    }
    return { error: '', settings };
  }
  // تحقق صريح قبل حفظ الإعدادات (لا قصّ صامت): ضريبة خارج 0–100
  // أو غير رقمية، رسوم توصيل سالبة/غير رقمية، رسوم منطقة سالبة/
  // غير رقمية — تُرفض برسالة بدل قصّها لحدّ أو تصفيرها. دمج
  // النموذج نفسه يبقى متسامحًا مع البيانات القديمة (قصّ)، فهذا
  // الفحص للمدخلات الجديدة فقط ويُستدعى من مسار الحفظ.
  function validateSettingsForm(form) {
    const values = form && typeof form === 'object' ? form : {};
    if (values.taxRate !== undefined && values.taxRate !== null && String(values.taxRate).trim() !== '') {
      const tax = parseArabicNumber(values.taxRate);
      if (tax === null || tax < 0 || tax > 100) {
        return 'نسبة الضريبة يجب أن تكون رقمًا بين 0 و 100 — القيمة المدخلة غير صالحة ولم يُحفظ شيء';
      }
    }
    if (values.deliveryFee !== undefined && values.deliveryFee !== null && String(values.deliveryFee).trim() !== '') {
      const fee = parseArabicNumber(values.deliveryFee);
      if (fee === null || fee < 0) {
        return 'رسوم التوصيل يجب أن تكون رقمًا لا يقل عن صفر — القيمة المدخلة غير صالحة ولم يُحفظ شيء';
      }
    }
    // دفعة D: باقي الإعدادات الرقمية لا تُقصّ بصمت أيضًا.
    if (values.kitchenLateMinutes !== undefined && values.kitchenLateMinutes !== null
        && String(values.kitchenLateMinutes).trim() !== '') {
      const minutes = parseArabicNumber(values.kitchenLateMinutes);
      if (minutes === null || minutes < 1 || minutes > 1440) {
        return 'دقائق تأخر المطبخ يجب أن تكون رقمًا بين 1 و 1440 — القيمة المدخلة غير صالحة ولم يُحفظ شيء';
      }
    }
    if (values.defaultMinQty !== undefined && values.defaultMinQty !== null
        && String(values.defaultMinQty).trim() !== '') {
      const minQty = parseArabicNumber(values.defaultMinQty);
      if (minQty === null || minQty < 0 || minQty > 1000) {
        return 'الحد الأدنى الافتراضي للمخزون يجب أن يكون رقمًا بين 0 و 1000 — القيمة المدخلة غير صالحة ولم يُحفظ شيء';
      }
    }
    const zones = Array.isArray(values.deliveryZones) ? values.deliveryZones : [];
    for (const zone of zones) {
      if (!zone || typeof zone !== 'object') continue;
      const name = String(zone.name || '').trim();
      if (!name) continue;
      const fee = parseArabicNumber(zone.fee);
      if (fee === null || fee < 0) {
        return `رسوم منطقة «${name}» يجب أن تكون رقمًا لا يقل عن صفر — صحّحها قبل الحفظ`;
      }
    }
    return '';
  }
  /* ================= الأعلام وصيغ البيانات القديمة ================= */
  function normalizeRole(role) {
    const value = String(role == null ? '' : role).trim().toLowerCase();
    if (value === 'admin' || value === 'administrator'
      || value === 'manager' || value === 'مدير') return 'admin';
    if (value === 'cashier' || value === 'كاشير') return 'cashier';
    return '';
  }

  // قيمة منطقية قديمة نصية/رقمية: 'true'/'1'/1 تعني نعم، و'false'/
  // '0'/0 تعني لا — الفحص بـ !value كان يقلب نص 'false' إلى
  // مرتجعة/محذوفة/موقوفة، و!== true كان يقلب نص 'true' إلى غير
  // مرتجعة. نفس قاعدة boolOr في data-schema (بلا افتراضي هنا:
  // الغائب يُعامل كـ false في isTrueFlag).
  function isTrueFlag(value) {
    // ح-3 (إعادة مراجعة): ' 1 ' نعم كما في flagOn بالقواعد —
    // القصّ قبل مقارنة 'true'/'1' معًا لا 'true' وحدها.
    return value === true || value === 1
      || (typeof value === 'string' && ['true', '1'].includes(value.trim().toLowerCase()));
  }
  function isFalseFlag(value) {
    // دفعة 3 (30): ' 0 ' بمسافات لا — القصّ قبل مقارنة '0'/'false' معًا.
    return value === false || value === 0
      || (typeof value === 'string' && ['0', 'false'].includes(value.trim().toLowerCase()));
  }
  // مرتجعة/محذوفة صارمة: نص 'false' ليست مرتجعة ولا محذوفة،
  // ونص 'true' مرتجعة/محذوفة.
  function isReturned(value) { return isTrueFlag(value); }
  // كود موحّد لخطأ «الفاتورة مرتجعة بالفعل»: المستودع يرميه بالكود
  // والواجهة تميّزه بالكود وحده.
  function isAlreadyReturnedError(error) {
    if (!error) return false;
    return error.code === 'already-returned';
  }
  function isDeletedFlag(value) { return isTrueFlag(value); }
  // فاتورة حية في التقارير: ليست مرتجعة ولا محذوفة ناعمًا بأي صيغة
  // قديمة. المحذوفة كانت تدخل الإيراد في كل التقارير لأن المرشحات
  // تفحص returned وحدها.
  function isActiveSale(sale) {
    return !!sale && typeof sale === 'object'
      && !normalizeReturnedFlag(sale) && !isDeletedFlag(sale.deleted);
  }
  // علامة «مرتجعة» بصيغها القديمة كلها: true/'true'/1، أو حالة
  // نصية 'returned'، أو وجود وقت استرجاع صالح. صيغة قديمة واحدة
  // كانت تُعاد «غير مرتجعة» عند الاستعادة فتُحسب إيرادًا من جديد.
  function normalizeReturnedFlag(sale) {
    const record = sale && typeof sale === 'object' ? sale : {};
    if (isReturned(record.returned)) return true;
    if (String(record.status || '').trim().toLowerCase() === 'returned') return true;
    return overviewTimestamp(record.returnedAt) > 0;
  }
  // نشط: الغائب نشط (سجل قديم)، والإيقاف صريح فقط.
  function isActiveFlag(value) { return !isFalseFlag(value); }

  // تطبيع الباركود نصيًا: Excel قد يحوّل 001234 إلى الرقم 1234، أو يعرض
  // باركودًا طويلًا بصيغة علمية مثل 6.29123456789E+12. نحافظ على الأصفار
  // البادئة إن وصلت كنص، ونفك الصيغة العلمية، ونحوّل الأرقام العربية.
  // مفتاح المقارنة منفصل: الباركود الرقمي 001234 و1234 يطابقان نفس الصنف
  // عند المسح، حتى لو فقد Excel الأصفار عند الاستيراد.
  function normalizeBarcode(value) {
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) return '';
      if (Number.isInteger(value) && Math.abs(value) < 1e21) return value.toFixed(0);
      value = String(value);
    }
    let text = arabicDigitsToLatin(String(value).trim())
      .replace(/[\s_]+/g, '');
    const scientific = text.match(/^\+?(\d+)(?:\.(\d+))?[eE]\+?(\d+)$/);
    if (scientific && Number(scientific[3]) <= 100) {
      const digits = scientific[1] + (scientific[2] || '');
      const zeros = Number(scientific[3]) - (scientific[2] || '').length;
      text = zeros >= 0
        ? digits + '0'.repeat(zeros)
        : `${digits.slice(0, digits.length + zeros)}.${digits.slice(digits.length + zeros)}`;
    }
    if (/^\+?\d+\.0+$/.test(text)) text = text.replace(/^\+/, '').replace(/\.0+$/, '');
    else if (text.startsWith('+')) text = text.slice(1);
    return text;
  }

  function barcodeKey(value) {
    const normalized = normalizeBarcode(value).toLowerCase();
    return /^\d+$/.test(normalized)
      ? (normalized.replace(/^0+/, '') || '0')
      : normalized;
  }

  // م-21: مجموع حقل مالي من سجلات قديمة — نص رقمي بقيمته،
  // وغير الرقمي/الغائب صفر، فلا يسمّم NaN مجموع التقرير كله.
  function sumMoneyField(rows, field) {
    // دفعة C م-5: مبلغ عربي نصي قديم يُجمع بقيمته لا صفرًا.
    return roundMoney((Array.isArray(rows) ? rows : [])
      .reduce((sum, row) => sum + (parseArabicNumber(row && row[field]) || 0), 0));
  }

  // ت-6: تقريب عشري آمن — 1.005*100 بالفاصلة العائمة 100.4999
  // فينزل لقرش أقل؛ الإزاحة النصية e2 تقرأ العشري كما كُتب.
  function roundMoney(value) {
    // دفعة C م-5: «٥٠٫٥» مبلغ شرعي لا صفر.
    const num = parseArabicNumber(value) || 0;
    if (!Number.isFinite(num)) return 0;
    const sign = num < 0 ? -1 : 1;
    const abs = Math.abs(num);
    const shifted = Number(abs + 'e2');
    return sign * Math.round(Number.isFinite(shifted) ? shifted : abs * 100) / 100;
  }

  /* ===== العملاء والتوصيل =====
     مفتاح العميل هو رقم تليفونه المطبّع، وهو نفسه معرّف مستنده في
     Firestore: البحث بالتليفون قراءة مستند واحد، بلا قائمة عملاء
     مفتوحة للكاشير وبلا قراءات جماعية على حصة Spark. الصيغ المصرية
     +20/0020/01 تتوحد على الصيغة المحلية 01…، وأي رقم آخر 8–15
     رقمًا يُقبل كما هو. غير الصالح يرجع نصًا فارغًا. */
  /* ================= أرقام العملاء والتوصيل ================= */
  function normalizeCustomerPhone(value) {
    let text = arabicDigitsToLatin(String(value || '').trim())
      .replace(/[\s\-().]/g, '');
    if (text.startsWith('+')) text = text.slice(1);
    else if (text.startsWith('00')) text = text.slice(2);
    if (!/^\d+$/.test(text)) return '';
    if (/^20(1\d{9})$/.test(text)) text = '0' + text.slice(2);
    if (text.length < 8 || text.length > 15) return '';
    return text;
  }

  // ت-2: حدّ معدل بحث العميل بالهاتف داخل التبويب — البحث مطابقة
  // كاملة لرقم مطبّع أصلًا، وهذا يمنع التعداد الآلي السريع من
  // الواجهة وحرق حصة القراءات، بسقف سخي لا يعيق كاشيرًا مشغولًا.
  // لا يوقف طلبًا مصنوعًا خارج الواجهة (ذاك حدّ قواعد/خادم).
  function createSearchRateLimiter(options = {}) {
    const max = Number.isInteger(options.max) && options.max > 0 ? options.max : 60;
    const windowMs = Number.isFinite(options.windowMs) && options.windowMs > 0
      ? options.windowMs : 5 * 60 * 1000;
    const now = typeof options.now === 'function' ? options.now : Date.now;
    let hits = [];
    return Object.freeze({
      tryAcquire() {
        const at = now();
        hits = hits.filter(t => at - t < windowMs);
        if (hits.length >= max) return false;
        hits.push(at);
        return true;
      }
    });
  }

  // إعدادات التوصيل بقيم افتراضية آمنة وحدود صريحة، من مصدر واحد
  // للواجهة. مفاتيح نقاط قديمة في مستند الإعدادات تُتجاهل تمامًا.
  // مناطق التوصيل (2026-12-23، اختيار صاحب المنصة «سعر مختلف
  // لكل منطقة»): قائمة اسم + رسوم؛ مدخلات قديمة فاسدة تُسقَط أو
  // تُضبط لا أن تكسر الشاشة — اسم فارغ يُسقَط، وتكرار الاسم يبقي
  // الأول، والسقف 30 منطقة.
  const DELIVERY_ZONES_MAX = 30;
  function normalizeDeliveryZones(raw) {
    const seen = new Set();
    const zones = [];
    (Array.isArray(raw) ? raw : []).forEach(entry => {
      if (!entry || typeof entry !== 'object' || zones.length >= DELIVERY_ZONES_MAX) return;
      const name = String(entry.name || '').trim().slice(0, 60);
      if (!name || seen.has(name)) return;
      seen.add(name);
      const fee = parseArabicNumber(entry.fee);
      zones.push({ name, fee: fee !== null ? roundMoney(Math.min(100000, Math.max(0, fee))) : 0 });
    });
    return zones;
  }
  function deliverySettings(settings) {
    const s = settings || {};
    const clamp = (value, fallback, min, max) => {
      const number = parseArabicNumber(value);
      return number !== null ? Math.min(max, Math.max(min, number)) : fallback;
    };
    return {
      deliveryFee: roundMoney(clamp(s.deliveryFee, 0, 0, 100000)),
      deliveryZones: normalizeDeliveryZones(s.deliveryZones)
    };
  }
  // رسوم المنطقة المختارة؛ بلا منطقة أو منطقة مجهولة/محذوفة
  // تُستخدم الرسوم الافتراضية — فطلب قديم بلا منطقة لا يتعطل.
  function deliveryFeeForZone(settings, zoneName) {
    const cfg = deliverySettings(settings);
    const name = String(zoneName || '').trim();
    if (!name) return cfg.deliveryFee;
    const zone = cfg.deliveryZones.find(z => z.name === name);
    return zone ? zone.fee : cfg.deliveryFee;
  }

  // دفعة ب (9): رسوم توصيل يدوية مقابل سعر المنطقة — سالبة
  // كانت تُصفَّر بصمت فيُباع التوصيل بلا رسوم، ومعدَّلة عن سعر
  // المنطقة كانت تمر بلا أي علامة فيُحاسَب العميل بسعر والمنطقة
  // بسعر آخر. الرسوم السالبة مرفوضة برسالة لا تصفيرًا، وأي
  // اختلاف عن سعر المنطقة يُعلَّم انحرافًا مع سعر المنطقة
  // الأصلي حتى يراه المدير في الفاتورة.
  function deliveryFeeCheck(enteredFee, zoneFee) {
    const raw = parseArabicNumber(enteredFee) ?? NaN;
    const zone = parseArabicNumber(zoneFee) ?? NaN;
    const fee = Number.isFinite(raw) ? Math.round(raw * 100) / 100 : 0;
    return {
      fee,
      negative: Number.isFinite(raw) && raw < 0,
      deviates: Number.isFinite(zone) && Number.isFinite(raw) && Math.round(raw * 100) !== Math.round(zone * 100),
      zoneFee: Number.isFinite(zone) ? Math.round(zone * 100) / 100 : 0
    };
  }

  // طلب توصيل؟ نوع الطلب توصيل أو حالة توصيل معروفة (فواتير
  // قديمة بلا نوع طلب محفوظ). L5: أي نص صادق كان يُعدّ توصيلًا.
  function isDeliverySale(sale) {
    const s = sale || {};
    return s.restaurantOrder?.orderType === 'delivery'
      || ['new', 'on_way', 'delivered'].includes(s.deliveryStatus);
  }

  // م-24: طلبات التوصيل المفتوحة للوحة — لا خلود لطلب قديم بلا
  // حالة: يُغلق عند تسليم المطبخ (served) أو تسليم التوصيل أو بعد
  // 48 ساعة، وبلا تاريخ صالح لا يظهر. الأحدث أولًا والحد بعد الترتيب
  // حتى لا تحجب القديمة طلبات اليوم.
  const DELIVERY_BOARD_MAX_AGE_MS = 48 * 3600 * 1000;
  function openDeliveryOrders(sales, nowMs, limit) {
    const now = Number(nowMs) || Date.now();
    const open = (Array.isArray(sales) ? sales : []).filter(sale => {
      if (!sale || normalizeReturnedFlag(sale) || !isDeliverySale(sale)) return false;
      if (sale.deliveryStatus === 'delivered' || sale.kitchenStatus === 'served') return false;
      const at = overviewTimestamp(sale.date);
      return at > 0 && now - at <= DELIVERY_BOARD_MAX_AGE_MS;
    }).sort((a, b) => overviewTimestamp(b.date) - overviewTimestamp(a.date));
    const cap = Number(limit);
    return Number.isFinite(cap) && cap > 0 ? open.slice(0, cap) : open;
  }

  // دفعة ب: طلب توصيل مفتوح لكنه قديم (أقدم من 48 ساعة) أو بلا
  // تاريخ صالح — كان يختفي من اللوحة بصمت فيُنسى ويُسلَّم بلا
  // أثر أو يبقى معلقًا. يُعرض في قسم «قديمة / بلا تاريخ» منفصل
  // عن طلبات اليوم، لا يُحذف ولا يُغلق تلقائيًا: قرار إغلاقه
  // للكاشير/المدير من اللوحة نفسها.
  function staleDeliveryOrders(sales, nowMs) {
    const now = Number(nowMs) || Date.now();
    return (Array.isArray(sales) ? sales : []).filter(sale => {
      if (!sale || isReturned(sale.returned) || !isDeliverySale(sale)) return false;
      if (sale.deliveryStatus === 'delivered' || sale.kitchenStatus === 'served') return false;
      const at = overviewTimestamp(sale.date);
      return !(at > 0 && now - at <= DELIVERY_BOARD_MAX_AGE_MS);
    }).sort((a, b) => overviewTimestamp(b.date) - overviewTimestamp(a.date));
  }

  // دفعة ب (1): بطاقة مطبخ أم توصيل؟ طلب التوصيل كان يظهر
  // مرتين في شاشة المطبخ — بطاقة مطبخ بزر تقديم مطبخ وبطاقة
  // توصيل بزر تقديم توصيل — فيضغط الكاشير أحدهما فيتقدّم
  // المسار الآخر بصمت. التوصيل يعيش على لوحة التوصيل وحدها
  // (بطاقتها تعرض أصنافه وبيانات عميله)، والمطبخ للصالة
  // والسفري والاستلام فقط.
  function isKitchenBoardSale(sale) {
    const s = sale || {};
    if (!s || isReturned(s.returned) || !Array.isArray(s.items)) return false;
    if (!['new', 'preparing', 'ready'].includes(s.kitchenStatus)) return false;
    return !isDeliverySale(s);
  }

  // ملخص بيانات العميل للعرض مع الطلب في كل شاشة: طلب بلا أي
  // بيانات عميل = «بلا بيانات» ولا يعطّل الشاشة. قيم غير نصية
  // (أرقام قديمة) تُحوَّل لنص قبل القص.
  function deliveryCustomerSummary(sale) {
    const s = sale || {};
    const name = String(s.customerName || '').trim();
    const phone = String(s.customerPhone || '').trim();
    const address = String(s.customerAddress || '').trim();
    const hasCustomer = !!(name || phone || address);
    return {
      hasCustomer,
      name: name || (hasCustomer ? 'عميل' : 'بلا بيانات'),
      phone,
      address: address || (hasCustomer ? 'بلا عنوان' : 'بلا بيانات')
    };
  }

  // أنواع الطلب — مصدر واحد للواجهة والمطبخ والطاولات والإيصالات.
  // «سفري» و«استلام» كانا خيارين بلا أي فرق سلوكي في أي مكان
  // (لا الكود يميّزهما ولا المطبخ ولا الطاولات)، فبدا التكرار لصاحب
  // المحل. القيم الأربع باقية كما هي (لا ترحيل لبيانات قديمة)، لكن
  // لكل نوع الآن معنى وسلوك مختلف صراحة:
  // صالة: يأكل في المطعم — على طاولة تُختار من منتقي (أو «بدون طاولة» صراحة).
  // سفري: ياخد طلبه ويمشي فورًا — بلا طاولة وبلا اسم وبلا عنوان.
  // توصيل: يوصل لعنوان العميل — الاسم والتليفون والعنوان إجبارية.
  // استلام: طلب محجوز ييجي العميل يستلمه — اسم المستلم إجباري ليعرفه
  // المطبخ عند التسليم، وبلا عنوان وبلا طاولة.
  const ORDER_TYPES = [
    { value: 'dine_in', label: 'صالة', hint: 'يأكل في المطعم — اضغط خانة الطاولة لاختيار طاولة', needsTable: true },
    { value: 'takeaway', label: 'سفري', hint: 'ياخد طلبه ويمشي فورًا — بلا طاولة وبلا اسم', needsTable: false },
    { value: 'delivery', label: 'توصيل', hint: 'يوصل لعنوان العميل — الاسم والتليفون والعنوان إجبارية', needsAddress: true },
    { value: 'pickup', label: 'استلام', hint: 'طلب محجوز — العميل ييجي يستلمه، واسم المستلم إجباري', needsCustomerName: true }
  ];
  function orderTypeMeta(value) {
    const found = ORDER_TYPES.find(type => type.value === String(value || '').trim());
    return found || ORDER_TYPES[0];
  }
  function normalizeOrderType(value) {
    return orderTypeMeta(value).value;
  }
  // ح-4 (2026-12-24): إعادة إسناد فاتورة أوفلاين لوردية غير
  // ورديتها ممنوعة نهائيًا — م-1 أُلغيت. وردية مغلقة/غائبة محليًا
  // لا تعني ميتة: المعاملة تقرأها من الخادم، فإن كانت مفتوحة هناك
  // تمرّ بمعرّفها الأصلي، وإن كانت مغلقة فعلًا يرفضها الخادم برسالة
  // واضحة وتُعلَّم الفاتورة فاشلة من أول مرة (خطأ دائم) بدل موتها
  // بعد 5 محاولات أو نسبتها لوردية/مالك غير ورديتها. بلا shiftId
  // أصلًا: تُسند للمفتوحة الحالية كما كان (لا وردية أصلية تُحفظ)،
  // وبلا مفتوحة ترجع null.
  function resolveOfflineShiftId(payloadShiftId, shifts, openShiftId) {
    const current = String(openShiftId || '');
    if (!payloadShiftId) return current || null;
    const found = (Array.isArray(shifts) ? shifts : [])
      .find(item => String(item && item.id || '') === String(payloadShiftId));
    if (found && found.status === 'open') return String(payloadShiftId);
    // مغلقة أو غائبة محليًا: يبقى معرّفها الأصلي كما هو — لا
    // تُستبدل بالمفتوحة الحالية أبدًا.
    return String(payloadShiftId);
  }
  // م-6: فواتير وردية ما زالت في طابور الأوفلاين (منتظرة أو
  // فاشلة أو مجهولة الحالة=فاشلة) — إغلاق الوردية قبل مزامنتها
  // يجعل النقد المتوقع ناقصًا ثم يُنسب إيرادها لوردية أخرى.
  // 4/15: الفاشل النهائي مميز عن المنتظر (failed صريحة/مجهولة،
  // أو pending استنفدت محاولاتها >=5) حتى تقول رسالة المنع
  // مساره الصحيح: مزامنة/إحياء، أو إلغاء مدير مدقق من مركز
  // المزامنة — لا «زامِنها» فقط لفاشل لن يُزامَن أبدًا.
  function queuedInvoicesForShift(records, shiftId) {
    const target = shiftId === null || shiftId === undefined ? '' : String(shiftId);
    let count = 0;
    let total = 0;
    let failedCount = 0;
    let failedTotal = 0;
    let pendingCount = 0;
    let pendingTotal = 0;
    if (target) {
      (Array.isArray(records) ? records : []).forEach(record => {
        const payload = record && record.payload;
        if (!payload || payload.shiftId === null || payload.shiftId === undefined) return;
        if (String(payload.shiftId) !== target) return;
        const status = record.status ? String(record.status).trim().toLowerCase() : '';
        if (status === 'done' || status === 'synced' || status === 'completed') return;
        const amount = legacyNum(payload.total);
        count += 1;
        total += amount;
        const exhausted = Number(record.attempts) >= 5 && status !== 'syncing';
        const failed = status === 'failed' || exhausted
          || (status !== '' && status !== 'pending' && status !== 'syncing');
        if (failed) { failedCount += 1; failedTotal += amount; }
        else { pendingCount += 1; pendingTotal += amount; }
      });
    }
    return {
      count, total: roundMoney(total),
      failedCount, failedTotal: roundMoney(failedTotal),
      pendingCount, pendingTotal: roundMoney(pendingTotal)
    };
  }
  /* ============ فصل المنيو: أكل / مشروبات / حلويات / أخرى ============
     قاعدة غير متماثلة (مراجعة حية 2026-12-20: المنيو كله ظهر «أكل»
     لأن الاستيراد/النموذج/التصدير ختموا type:'food' افتراضيًا على
     كل صنف، فتقدّم الختم على فئة «مشروبات» الصريحة):
     1) type صريح drink/dessert يتقدم دائمًا (اختيار مدير مقصود).
     2) فئة مشروبات/حلويات صريحة تتقدم على type:'food' — فهو غالبًا
        ختم افتراضي قديم لا اختيارًا، والفئة الصريحة أصدق منه.
     3) type:'food' بلا فئة مشروبات/حلويات → أكل (فئة «إضافات» مع
        food تبقى أكلًا كما هي).
     4) بلا type معروف تُقرأ بقية الفئات بالكلمات أدناه، وإن لم
        يطابق شيء: «أخرى». الفئة تُطبَّع: [-_]+ تصبح مسافة
        («مشروبات-باردة» = «مشروبات باردة»). قراءة فقط — لا ترحيل
        بيانات ولا تغيير أي قيمة مخزنة. */
  const MENU_SECTIONS = [
    { key: 'food', label: '🍽️ منيو الأكل' },
    { key: 'drinks', label: '🥤 منيو المشروبات' },
    { key: 'desserts', label: '🍰 الحلويات' },
    // د-تحسين: الإضافات قسم مستقل — كانت تُعرض تحت «أخرى».
    { key: 'addons', label: '➕ إضافات' },
    { key: 'other', label: '📦 أخرى' }
  ];
  // فئات المنيو الاحترافية المعتمدة (من منيوهات مطاعم منشورة)
  // بترتيب العرض نفسه؛ العصائر داخل «مشروبات باردة» لا فئة منفصلة.
  const MENU_CATEGORIES = ['شوربة', 'سلطات', 'مقبلات', 'ساندويتشات', 'أطباق رئيسية', 'مشويات', 'بيتزا وباستا', 'حلويات', 'مشروبات ساخنة', 'مشروبات باردة'];
  // أسماء فئات قديمة في البيانات الحية تُعرض/تُصدَّر بالاسم الجديد
  // قراءةً فقط — القيمة المخزنة لا تُمس ولا ترحيل بيانات.
  const LEGACY_MENU_CATEGORY_ALIASES = {
    'أكل': 'أطباق رئيسية', 'وجبات': 'أطباق رئيسية', 'طعام': 'أطباق رئيسية',
    'عصائر': 'مشروبات باردة', 'عصائر فريش': 'مشروبات باردة', 'عصير': 'مشروبات باردة'
  };
  /* ================= المنيو: الفئات والأقسام ================= */
  function normalizeMenuCategory(category) {
    const text = String(category || '').trim().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
    if (!text) return 'عام';
    return LEGACY_MENU_CATEGORY_ALIASES[text] || text;
  }
  function menuCategoryOrder(category) {
    const index = MENU_CATEGORIES.indexOf(normalizeMenuCategory(category));
    return index === -1 ? MENU_CATEGORIES.length : index;
  }
  // ترتيب أصناف المنيو للتصدير/النموذج: بترتيب الفئات المعتمد ثم
  // الاسم؛ فئة غير معروفة (قديمة/مخصصة) بعد المعروفة مرتبة باسمها.
  // لا يغيّر المدخلات ولا أي قيمة مخزنة.
  function sortProductsByMenuCategory(products) {
    return (Array.isArray(products) ? products : [])
      .map((product, index) => ({ product, index }))
      .sort((a, b) =>
        (menuCategoryOrder(a.product && a.product.category) - menuCategoryOrder(b.product && b.product.category)) ||
        normalizeMenuCategory(a.product && a.product.category)
          .localeCompare(normalizeMenuCategory(b.product && b.product.category), 'ar') ||
        String((a.product && a.product.name) || '').localeCompare(String((b.product && b.product.name) || ''), 'ar') ||
        (a.index - b.index))
      .map(entry => entry.product);
  }
  const MENU_SECTION_CATEGORY_WORDS = [
    [/مشروب|عصير|قهوة|شاي|كافيه|لاتيه|كابتشينو|نسكافيه|موكا|سموذي|ميلك\s*شيك|مثلج|فرابيه/, 'drinks'],
    [/حلو|حلويات|كيك|تشيز|آيس|ايس|كنافة|بسبوسة|دونات|كوكيز|بودينج|تيراميسو|مهلبية|أم\s*علي/, 'desserts'],
    [/وجبات|أكل|طعام|أطباق|مقبلات|سلطات|برجر|شاورما|بيتزا|باستا|بطاطس|ساندوتش|ساندويتش|مشويات|فراخ|لحوم|سلطة|شوربة|مكرونة|أرز|فول|طعمية|كشري|كبدة|سجق|فطير|حواوشي/, 'food'],
    [/إضافة|إضافات/, 'other']
  ];
  function menuCategorySection(category) {
    const text = String(category || '').trim().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
    for (const [pattern, section] of MENU_SECTION_CATEGORY_WORDS) {
      if (pattern.test(text)) return section;
    }
    return null;
  }
  function menuSectionOf(product) {
    const type = String((product && product.type) || '').trim().toLowerCase();
    if (type === 'drink') return 'drinks';
    if (type === 'dessert') return 'desserts';
    // د-تحسين: نوع «إضافة» الصريح قسمه «إضافات» لا «أخرى».
    if (type === 'addon') return 'addons';
    const fromCategory = menuCategorySection(product && product.category);
    if (fromCategory === 'drinks' || fromCategory === 'desserts') return fromCategory;
    if (type === 'food') return 'food';
    return fromCategory || 'other';
  }
  // النوع المشتق من القسم الفعلي: يُستخدم عند الاستيراد والتصدير
  // وافتراضي نموذج الصنف حتى لا يُعاد ختم مشروب بـ food. «أخرى»
  // تحفظ addon/other الصريحين، وغيابهما يرجع other لا food.
  function menuTypeOf(product) {
    const section = menuSectionOf(product);
    if (section === 'drinks') return 'drink';
    if (section === 'desserts') return 'dessert';
    if (section === 'food') return 'food';
    const type = String((product && product.type) || '').trim().toLowerCase();
    return type === 'addon' || type === 'other' ? type : 'other';
  }
  // تجميع قائمة أصناف في أقسامها بالترتيب الثابت، مع إسقاط الأقسام
  // الفارغة — حتى لا يظهر عنوان قسم بلا أصناف تحته.
  function groupMenuBySection(products) {
    const byKey = new Map(MENU_SECTIONS.map(section => [section.key, []]));
    (Array.isArray(products) ? products : []).forEach(product => {
      byKey.get(menuSectionOf(product)).push(product);
    });
    return MENU_SECTIONS
      .filter(section => byKey.get(section.key).length > 0)
      .map(section => ({ key: section.key, label: section.label, items: byKey.get(section.key) }));
  }
  // ترتيب أصناف الكاشير حسب الأكثر مبيعًا من فواتير المحل المحمّلة
  // فعلًا: المباع أكثر أولًا، وبلا مبيعات يبقى الترتيب الأصلي كما هو.
  // يتحمل البيانات القديمة: فواتير مرتجعة/محذوفة تُستبعد، سطور بلا
  // أصناف أو بكميات نصية تُتخطى، وصنف بلا productId يُطابَق باسمه.
  // ترجع { sorted, topIds } — topIds معرّفات أول N صنف له مبيعات
  // فعلية، لشارة «الأكثر مبيعًا» على بلاطة الكاشير.
  function rankProductsBySales(products, sales, topLimit) {
    const qtyByKey = new Map();
    (Array.isArray(sales) ? sales : []).forEach(sale => {
      if (!sale || typeof sale !== 'object' || normalizeReturnedFlag(sale) || isDeletedFlag(sale.deleted)) return;
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        if (!item || typeof item !== 'object') return;
        const qty = Math.max(0, legacyNum(item.qty));
        if (qty <= 0) return;
        const idKey = item.productId != null ? String(item.productId).trim() : '';
        const nameKey = String(item.name || item.nameSnapshot || '').trim();
        const key = idKey ? `id:${idKey}` : (nameKey ? `name:${nameKey}` : '');
        if (!key) return;
        qtyByKey.set(key, (qtyByKey.get(key) || 0) + qty);
      });
    });
    const qtyOf = product => {
      if (!product || typeof product !== 'object') return 0;
      const idKey = product.id != null ? String(product.id).trim() : '';
      if (idKey && qtyByKey.has(`id:${idKey}`)) return qtyByKey.get(`id:${idKey}`);
      const nameKey = String(product.name || '').trim();
      return nameKey ? (qtyByKey.get(`name:${nameKey}`) || 0) : 0;
    };
    const sorted = (Array.isArray(products) ? products : [])
      .map((product, index) => ({ product, index, qty: qtyOf(product) }))
      .sort((a, b) => (b.qty - a.qty) || (a.index - b.index))
      .map(entry => entry.product);
    const limit = Math.max(0, Math.floor(Number(topLimit) || 0));
    const topIds = limit > 0
      ? sorted.filter(product => qtyOf(product) > 0).slice(0, limit).map(product => String(product.id))
      : [];
    return { sorted, topIds };
  }
  // معاينة الفاتورة قبل الطباعة + إعادة طباعة آخر فاتورة:
  // تطبيع فاتورة (قديمة/ناقصة الحقول) إلى سطور معاينة وأرقام آمنة
  // للعرض، بلا أي افتراض لتاريخ اليوم. فاتورة بلا أصناف وبلا
  // إجمالي = empty — تُعرض «بلا بيانات» ولا تُطبع، من غير ما
  // يتعطل الكاشير. الأرقام النصية تُقبل، وخصم السطر يقرأ
  // lineDiscount كما في فواتير الخادم.
  function receiptPreviewData(sale) {
    const s = sale && typeof sale === 'object' ? sale : {};
    const lines = (Array.isArray(s.items) ? s.items : [])
      .filter(item => item && typeof item === 'object')
      .map(item => {
        const qty = Math.max(0, legacyNum(item.qty));
        const price = Math.max(0, legacyNum(item.price ?? item.unitPrice));
        const discount = Math.max(0, legacyNum(item.discount ?? item.lineDiscount));
        return { label: saleItemLabel(item), qty, price, lineTotal: Math.max(0, qty * price - discount) };
      })
      .filter(line => line.qty > 0 || line.lineTotal > 0);
    const computed = lines.reduce((sum, line) => sum + line.lineTotal, 0);
    const storedTotal = parseArabicNumber(s.total);
    const storedSubtotal = parseArabicNumber(s.subtotal);
    return {
      empty: lines.length === 0 && !(storedTotal !== null && storedTotal > 0),
      invoiceNo: s.invoiceNo ?? '—',
      dateMs: Number(s.date) || 0,
      cashierName: String(s.cashierName || ''),
      lines,
      subtotal: storedSubtotal !== null ? Math.max(0, storedSubtotal) : computed,
      discount: Math.max(0, legacyNum(s.discount)),
      tax: Math.max(0, legacyNum(s.tax)),
      deliveryFee: Math.max(0, legacyNum(s.deliveryFee)),
      total: storedTotal !== null ? Math.max(0, storedTotal) : computed,
      received: Math.max(0, legacyNum(s.received ?? s.cashReceived)),
      change: Math.max(0, legacyNum(s.change)),
      paymentMethod: String(s.paymentMethod || '')
    };
  }
  // آخر فاتورة ناجحة من قائمة المبيعات المحمّلة على الجهاز
  // (الأحدث أولًا كما تُحفظ): تُتخطى المحذوفة والفارغة (بلا أصناف
  // وبلا إجمالي) — المرتجعة فاتورة حقيقية فتبقى قابلة لإعادة الطباعة.
  function lastSuccessfulSale(sales) {
    for (const sale of (Array.isArray(sales) ? sales : [])) {
      if (!sale || typeof sale !== 'object') continue;
      if (isDeletedFlag(sale.deleted)) continue;
      const hasItems = Array.isArray(sale.items) && sale.items.some(i => i && typeof i === 'object');
      const hasTotal = legacyNum(sale.total) > 0;
      if (hasItems || hasTotal) return sale;
    }
    return null;
  }
  /* تشخيص حي لفشل الحذف/الحفظ: بدل رسالة عامة («تعذر... تحقق من
     الاتصال») تُظهر الواجهة سبب الرفض الفعلي من الخطأ نفسه، حتى
     يعرف صاحب المنصة إن كان الرفض من القواعد (ليس مديرًا)، أم
     انقطاع اتصال، أم أن الصنف حُذف من جهاز آخر. */
  function describeFirestoreError(error) {
    if (!error) return 'سبب غير معروف — حاول مرة أخرى';
    const code = String(error.code || '').trim();
    const message = String(error.message || '').trim();
    if (code === 'permission-denied' || /permission-denied/i.test(message))
      return 'رفضت قواعد قاعدة البيانات العملية — الحساب الحالي ليس مديرًا أو دوره غير مسجَّل كمدير';
    if (code === 'unavailable' || /unavailable/i.test(message))
      return 'تعذّر الوصول للخادم — تحقق من الاتصال بالإنترنت وحاول مرة أخرى';
    if (code === 'not-found' || /not-found/i.test(message))
      return 'الصنف غير موجود على الخادم — ربما حُذف من جهاز آخر، حدّث الصفحة';
    if (code === 'local-save-failed' || message === 'local-save-failed')
      return 'تعذّر الحفظ المحلي على هذا الجهاز';
    if (message === 'purge-not-verified')
      return 'أمر الحذف نجح لكن الصنف ما زال موجودًا على الخادم بعد إعادة القراءة — حدّث الصفحة وتحقق من سلة المحذوفات';
    if (message === 'delete-not-verified')
      return 'الحفظ نجح لكن الخادم ما زال يعرض الصنف غير محذوف بعد إعادة القراءة — حدّث الصفحة وحاول مرة أخرى';
    // خطوة 7 (بند 25): رسالة الخادم الخام (إنجليزية/روابط Console)
    // لا تصل للمستخدم — الكود وحده للتشخيص. رسائل المنصة العربية
    // الخاصة تبقى كما هي لأنها مكتوبة للمستخدم أصلًا.
    if (/[\u0600-\u06FF]/.test(message)) return message;
    if (code) return `خطأ من الخادم (${code}) — حاول مرة أخرى، وإن تكرر أبلغ المدير بالكود`;
    return 'سبب غير معروف — حاول مرة أخرى';
  }
  // سطر نوع الطلب كما يظهر في المطبخ: بلا افتراض «طلب سفري» لكل ما
  // بلا مرجع — طلب الصالة بلا طاولة كان يظهر «سفري» خطأً.
  function orderLabelForSale(sale) {
    const order = sale && sale.restaurantOrder;
    if (!order) return 'سفري';
    const meta = orderTypeMeta(order.orderType);
    const reference = String(order.reference || '').trim();
    const name = String((sale && sale.customerName) || order.customerName || '').trim();
    if (meta.value === 'dine_in') return reference ? `صالة · ${reference}` : 'صالة — بدون طاولة';
    if (meta.value === 'delivery') return 'توصيل';
    if (meta.value === 'pickup') return name ? `استلام · ${name}` : 'استلام';
    return 'سفري';
  }
  // حالات الطاولة الحية (شاشة الطاولات والمنتقي): تُحسب من بيانات
  // الطلبات الفعلية فقط، بلا مصدر خارجي:
  // - مشغولة: فاتورة صالة مدفوعة ولسه في المطبخ (لم تُسلَّم بعد).
  // - بتنتظر الحساب: فاتورة معلّقة (مسودة سلة لم تُدفع ولم تروح
  //   للمطبخ) على الطاولة ولا فاتورة مطبخ مفتوحة عليها. الفاتورة
  //   في المنصة بتتخلق عند الدفع، فالمسلَّمة مدفوعة أصلًا والطاولة
  //   ترجع متاحة؛ والمحجوزة بلا بيانات حجوزات في المنصة أصلًا فلا
  //   حالة رابعة لها هنا.
  // - متاحة: لا هذا ولا ذاك.
  const TABLE_STATUS = {
    free: { label: 'متاحة' },
    busy: { label: 'مشغولة' },
    awaiting_payment: { label: 'بتنتظر الحساب' }
  };
  // خيارات منتقي الطاولات: الطاولات الظاهرة في مبيعات الصالة (الأحدث
  // أولًا لتحديد المشغول) + 12 طاولة افتراضية عند غياب أي مرجع.
  // نفس منطق شاشة الطاولات حرفيًا حتى لا يختلف المنتقي عنها.
  // عيب 32: المشغول يُحسب من كل فواتير الطاولة المعلقة، لا من أحدثها
  // فقط — فاتورة أقدم غير مسلَّمة كانت تختفي خلف أحدث فاتورة مسلَّمة
  // فتظهر الطاولة متاحة وهي مشغولة. المعروض (رقم الفاتورة/الحالة)
  // من أقدم فاتورة معلقة، وإلا من الأحدث.
  // المعامل الثاني اختياري: الفواتير المعلّقة (parked) — طاولة بلا
  // فاتورة مطبخ مفتوحة لكن عليها مسودة معلّقة «بتنتظر الحساب»،
  // والمعروض منها عدد الأصناف وإجمالي المسودة.
  function tablePickerOptions(sales, parked, configuredNames) {
    const dineIn = (Array.isArray(sales) ? sales : [])
      .filter(sale => sale && !normalizeReturnedFlag(sale) && sale.restaurantOrder
        && sale.restaurantOrder.orderType === 'dine_in' && sale.restaurantOrder.reference)
      .sort((a, b) => overviewTimestamp(b.date) - overviewTimestamp(a.date));
    const byTable = new Map();
    dineIn.forEach(sale => {
      const key = String(sale.restaurantOrder.reference).trim();
      if (!key) return;
      if (!byTable.has(key)) byTable.set(key, []);
      byTable.get(key).push(sale);
    });
    const parkedByTable = new Map();
    (Array.isArray(parked) ? parked : [])
      .filter(o => o && typeof o === 'object' && o.deleted !== true && o.restaurantOrder
        && o.restaurantOrder.orderType === 'dine_in' && o.restaurantOrder.reference)
      .sort((a, b) => overviewTimestamp(b.date) - overviewTimestamp(a.date))
      .forEach(o => {
        const key = String(o.restaurantOrder.reference).trim();
        if (!key) return;
        if (!parkedByTable.has(key)) parkedByTable.set(key, []);
        parkedByTable.get(key).push(o);
      });
    const configured = (Array.isArray(configuredNames) ? configuredNames : [])
      .map(n => String(n || '').trim()).filter(Boolean);
    const names = [...new Set([...configured, ...byTable.keys(), ...parkedByTable.keys()])]
      .sort((a, b) => a.localeCompare(b, 'ar', { numeric: true }));
    const tableNames = names.length ? names : ['طاولة 1', 'طاولة 2', 'طاولة 3'];
    return tableNames.map(name => {
      const tableSales = byTable.get(name) || [];
      // الأقدم غير المسلَّم أولًا (الأحدث أولًا في القائمة، فالأقدم آخرها).
      const oldestPending = [...tableSales].reverse()
        .find(sale => sale.kitchenStatus !== 'served');
      const sale = oldestPending || tableSales[0];
      const parkedOrder = (parkedByTable.get(name) || [])[0] || null;
      const status = oldestPending ? 'busy' : (parkedOrder ? 'awaiting_payment' : 'free');
      // المعروض: الطلب الجاري في المطبخ أولًا، وإلا الفاتورة المعلّقة.
      const display = oldestPending || parkedOrder || null;
      const items = display && Array.isArray(display.items)
        ? display.items.filter(i => i && typeof i === 'object') : [];
      const itemCount = items.reduce((s, i) => s + Math.max(0, legacyNum(i.qty)), 0);
      const total = Math.round(items.reduce((s, i) =>
        s + Math.max(0, legacyNum(i.price ?? i.unitPrice) * legacyNum(i.qty)
          - legacyNum(i.discount ?? i.lineDiscount)), 0) * 100) / 100;
      // دفعة ب (10): كل الطلبات المفتوحة على الطاولة، لا طلب
      // واحد — طاولة بطلبين كان الأحدث مخفيًا خلف الأقدم: لا
      // يظهر في البطاقة ولا يُفتح من تفاصيلها. الأحدث أولًا،
      // وكل طلب ببياناته للاختيار من نافذة الطاولة.
      const openSales = tableSales.map(s => ({
        id: s.id ?? '',
        invoiceNo: s.invoiceNo ?? '',
        kitchenStatus: s.kitchenStatus || 'new',
        total: legacyNum(s.total),
        itemCount: Array.isArray(s.items)
          ? s.items.reduce((n, i) => n + Math.max(0, legacyNum(i && i.qty)), 0) : 0
      }));
      return {
        name,
        status,
        busy: !!oldestPending,
        invoiceNo: sale ? (sale.invoiceNo ?? '') : '',
        kitchenStatus: sale ? (sale.kitchenStatus || 'new') : '',
        itemCount,
        total,
        saleId: oldestPending ? (oldestPending.id ?? '') : '',
        parkedId: parkedOrder ? (parkedOrder.id ?? '') : '',
        openSales,
        openCount: openSales.length
      };
    });
  }
  // مرجع طاولة جديد يُكتب من المنتقي (عيب 8): «طاولة VIP» أو رقم
  // خارج الاثنتي عشرة الافتراضية. تحقق بسيط فقط — قصّ الفراغات
  // ودمجها، ورفض الفارغ والطويل جدًا والرموز التي تكسر العرض.
  // لا يفرض تنسيق «طاولة N» حتى تبقى التسميات الحرة (VIP) ممكنة.
  const TABLE_REFERENCE_MAX_LENGTH = 40;
  function normalizeTableReference(value) {
    const name = String(value ?? '').trim().replace(/\s+/g, ' ');
    if (!name) return { ok: false, name: '', error: 'اكتب اسم الطاولة أولًا' };
    if (name.length > TABLE_REFERENCE_MAX_LENGTH) return { ok: false, name: '', error: 'اسم الطاولة طويل — 40 حرفًا كحد أقصى' };
    if (/[<>"'\\\/]/.test(name)) return { ok: false, name: '', error: 'اسم الطاولة لا يقبل الرموز < > " \' \\ /' };
    return { ok: true, name, error: '' };
  }
  // 3: وردياتي المفتوحة كلها (ورديتي + اليتيمة بلا مالك نصي،
  // فهي وردية المشغّل الحالي وتُشفى باسمه) مرتبة الأقدم أولًا —
  // بلا تاريخ في المقدمة فهي الأقدم مجهولة العمر. الحالية هي
  // الأقدم لا الأحدث: ورديتان مفتوحتان لنفس الكاشير كانتا
  // تعرضان الأحدث وتبقى الأقدم يتيمة لا تُغلق ولا تُحسب.
  // المحذوفة بكل صيغ deleted القديمة مستبعدة، ومالك بمسافات
  // حول معرّفه يُقرأ مقصوصًا كما في القواعد.
  function ownOpenShifts(shifts, userId) {
    const uid = String(userId || '');
    const ownerOf = shift => typeof shift.openedById === 'string'
      ? shift.openedById.trim() : '';
    return (Array.isArray(shifts) ? shifts : [])
      .filter(shift => shift && shift.status === 'open'
        && !isDeletedFlag(shift.deleted)
        && (ownerOf(shift) === '' || (uid !== '' && ownerOf(shift) === uid)))
      .sort((a, b) => (kitchenTimestampMs(a.openedAt) - kitchenTimestampMs(b.openedAt))
        || ((Number(a.shiftNo) || 0) - (Number(b.shiftNo) || 0)));
  }
  // ورديات مفتوحة لغير المستخدم الحالي: يراها المدير ليغلق وردية
  // كاشير آخر (من مدير الوردية نفسه ولوحة الصحة). المحذوفة بكل
  // صيغ deleted القديمة مستبعدة. وردية قديمة بلا openedById هي
  // وردية المشغّل الحالي (currentOpenShift) فلا تظهر «للغير» إلا
  // إن كان للمستخدم ورديته الخاصة مفتوحة أيضًا — عندها تبقى بلا
  // من يغلقها إن لم تظهر. openedAt النصي يُرتَّب بتاريخه الحقيقي.
  function otherOpenShifts(shifts, userId) {
    const open = (Array.isArray(shifts) ? shifts : [])
      .filter(shift => shift && shift.status === 'open' && !isDeletedFlag(shift.deleted));
    const ownerOf = shift => typeof shift.openedById === 'string'
      ? shift.openedById.trim() : '';
    const hasOwn = open.some(shift => ownerOf(shift) === String(userId || '')
      && ownerOf(shift) !== '');
    return open
      .filter(shift => {
        const owner = ownerOf(shift);
        if (owner === String(userId || '')) return false;
        if (owner === '') return hasOwn;
        return true;
      })
      .sort((a, b) => kitchenTimestampMs(a.openedAt) - kitchenTimestampMs(b.openedAt));
  }
  /* عمر طلب المطبخ (مراجعة 2026-12-20: طلبات قديمة عالقة بلا عمر
     ولا تسليم جماعي). المصدر kitchenCreatedAt مع رجوع لـ date،
     ويقبل رقمًا/نصًا رقميًا/نص تاريخ/ختم Firestore. غيابهما أو
     فسادهما = لا شارة (null) ولا أهلية تسليم جماعي — لا نخترع عمرًا.
     تحذير بعد 4 ساعات، وتسليم جماعي للمدير بعد 12 ساعة. */
  const KITCHEN_WARN_MS = 4 * 60 * 60 * 1000;
  const KITCHEN_BULK_SERVE_MS = 12 * 60 * 60 * 1000;
  // تنبيه الطلب المتأخر في المطبخ (2026-12-21): الوقت في المرحلة
  // الحالية، من kitchenUpdatedAt مع رجوع لـ kitchenCreatedAt ثم
  // date. بلا أي وقت = لا تنبيه (null) — لا نخترع تأخيرًا لطلب قديم.
  // الحد الافتراضي 15 دقيقة، والمدير يغيّره من الإعدادات (1–1440).
  const KITCHEN_LATE_DEFAULT_MINUTES = 15;
  // حد التنبيه الافتراضي للأصناف الجديدة (2026-12-21): قيمة المدير
  // من الإعدادات، تُستخدم كحد أولي عند إنشاء صنف جديد. صنف قديم
  // بلا حد يبقى حده صفرًا (لا تنبيه إلا عند النفاد الفعلي) فلا
  // تُعاد كتابة بيانات قديمة بصمت.
  const DEFAULT_MIN_QTY_DEFAULT = 5;
  /* ================= المطبخ: التأخير والتعليق ================= */
  function defaultMinQtySettings(settings) {
    const s = settings || {};
    const number = Number(s.defaultMinQty);
    const minQty = Number.isFinite(number)
      ? Math.min(1000, Math.max(0, Math.floor(number)))
      : DEFAULT_MIN_QTY_DEFAULT;
    return { defaultMinQty: minQty };
  }
  function kitchenAgeLabel(ageMs) {
    const minutes = Math.floor(ageMs / 60000);
    const hours = Math.floor(minutes / 60);
    const days = Math.floor(hours / 24);
    return minutes < 1 ? 'منذ الآن'
      : minutes < 60 ? `منذ ${minutes} دقيقة`
      : hours < 24 ? `منذ ${hours} ساعة`
      : `منذ ${days} يوم`;
  }
  function kitchenLateSettings(settings) {
    const s = settings || {};
    const number = Number(s.kitchenLateMinutes);
    const minutes = Number.isFinite(number)
      ? Math.min(1440, Math.max(1, Math.floor(number)))
      : KITCHEN_LATE_DEFAULT_MINUTES;
    return { kitchenLateMinutes: minutes };
  }
  // وضع المطبخ المبسط (2026-12-23، بأمر صاحب المنصة): الافتراضي
  // المهني خطوات متتابعة (جديد ← قيد التحضير ← جاهز ← تم التسليم).
  // المدير وحده يقدر يفعّله من الإعدادات فتصير ضغطة واحدة «تم»
  // تُنهي الطلب. إعدادات قديمة بلا الحقل — أو بقيمة غير منطقية
  // نصية/رقمية — تبقى على المهني: لا يُفعَّل الوضع إلا بـ true
  // صريحة كتبها حفظ إعدادات المدير.
  function kitchenSimpleModeSettings(settings) {
    const s = settings || {};
    return { kitchenSimpleMode: s.kitchenSimpleMode === true };
  }
  // خطة انتقالات طلب المطبخ لضغطة واحدة: المهني خطوة واحدة،
  // والمبسط كل الخطوات المتبقية حتى «تم التسليم» بالترتيب نفسه —
  // قواعد Firestore لا تسمح بقفزة (new ← served مرفوضة)، فالضغطة
  // الواحدة تكتب نفس الانتقالات المتتابعة كتابةً كتابةً، لا حالة
  // جديدة ولا كتابة مختصرة. بلا حالة/حالة مجهولة قديمة = «جديد»
  // في العرض فقط؛ أما الكتابة فتبدأ من «تحضير» لأن القواعد لا
  // تقبل الهدف «جديد» أبدًا (بلا حالة ← تحضير، ومجهولة ← تحضير)،
  // فكتابة «جديد» هنا كانت تُرفض بـ permission-denied وتعلّق
  // الطلب بلا مسار (ح-5).
  const KITCHEN_STATUS_ORDER = ['new', 'preparing', 'ready', 'served'];
  function kitchenAdvancePlan(status, simpleMode) {
    const index = KITCHEN_STATUS_ORDER.indexOf(status);
    // أول خطوة تُكتب: التالية لموضع الحالة المعروفة، أو «تحضير»
    // لبلا حالة/المجهولة (موضع «جديد» عرضًا، لكن كتابته مرفوضة).
    const next = index >= 0 ? index + 1 : 1;
    if (next >= KITCHEN_STATUS_ORDER.length) return [];
    return simpleMode === true
      ? KITCHEN_STATUS_ORDER.slice(next)
      : [KITCHEN_STATUS_ORDER[next]];
  }
  // ح-5: فاتورة صالة عالقة بلا حالة مطبخ — بلا حالة أو حالة
  // مجهولة قديمة، غير مرتجعة، ولها مرجع طاولة. الطاولة تُحسب
  // مشغولة بها (tablePickerOptions) بينما المطبخ لا يعرضها
  // (فقط new/preparing/ready) و«تسليم القديم» يستبعدها، فتبقى
  // مشغولة للأبد بلا مسار يحررها. حالة معروفة (حتى «جديد»)
  // ليست عالقة — مسارها العادي في المطبخ موجود.
  function isStuckKitchenSale(sale) {
    if (!sale || typeof sale !== 'object' || normalizeReturnedFlag(sale)) return false;
    const order = sale.restaurantOrder;
    if (!order || order.orderType !== 'dine_in' || !String(order.reference || '').trim()) return false;
    return !KITCHEN_STATUS_ORDER.includes(sale.kitchenStatus);
  }
  // العالق الأقدم أولًا — الأقدم هو الذي يعلّق طاولته في العرض.
  function stuckTableSales(sales) {
    return (Array.isArray(sales) ? sales : [])
      .filter(isStuckKitchenSale)
      .sort((a, b) => overviewTimestamp(a.date) - overviewTimestamp(b.date));
  }
  // خطة تحرير العالق: الانتقالات المتتابعة التي تسمح بها القواعد
  // لفاتورة بلا حالة/مجهولة — تحضير ثم جاهز ثم تم التسليم، بلا
  // قفزة وبلا كتابة «جديد». حالة معروفة = [] (ليست عالقة، ومسارها
  // kitchenAdvancePlan العادي).
  function kitchenStuckReleasePlan(status) {
    return KITCHEN_STATUS_ORDER.includes(status) ? [] : ['preparing', 'ready', 'served'];
  }
  // تغيير وضع المطبخ المبسط للمدير فقط — حارس في الكود لا إخفاء
  // واجهة فقط: الكاشير يستخدم الوضع كما ضبطه المدير ولا يغيّره.
  // قواعد Firestore أصلًا تمنع غير المدير من كتابة الإعدادات،
  // وهذا الحارس يمنع حتى التعديل المحلي الصامت قبل الحفظ.
  function canChangeKitchenSimpleMode(user) {
    return !!(user && isAdminRole(user.role));
  }
  // تطبيق القيمة على نسخة من الإعدادات: غير المدير = null بلا
  // لمس الأصل، وقيمة غير true صريحة = مطفأ.
  function applyKitchenSimpleModeSetting(settings, enabled, user) {
    if (!canChangeKitchenSimpleMode(user)) return null;
    return { ...(settings || {}), kitchenSimpleMode: enabled === true };
  }
  function kitchenStageStartMs(sale) {
    return kitchenTimestampMs(sale && sale.kitchenUpdatedAt)
      || kitchenTimestampMs(sale && sale.kitchenCreatedAt)
      || kitchenTimestampMs(sale && sale.date);
  }
  function kitchenOrderLate(sale, nowMs, lateMs) {
    const startMs = kitchenStageStartMs(sale);
    if (!startMs) return null;
    const threshold = Number.isFinite(Number(lateMs)) && Number(lateMs) > 0
      ? Number(lateMs) : KITCHEN_LATE_DEFAULT_MINUTES * 60 * 1000;
    const stageAgeMs = Math.max(0, (Number(nowMs) || Date.now()) - startMs);
    return {
      startMs, stageAgeMs, label: kitchenAgeLabel(stageAgeMs),
      late: stageAgeMs > threshold
    };
  }
  function kitchenTimestampMs(value) {
    if (value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
    if (value && Number.isFinite(Number(value.seconds))) return Number(value.seconds) * 1000;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
    const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  function kitchenOrderAge(sale, nowMs) {
    const createdAtMs = kitchenTimestampMs(sale && sale.kitchenCreatedAt)
      || kitchenTimestampMs(sale && sale.date);
    if (!createdAtMs) return null;
    const ageMs = Math.max(0, (Number(nowMs) || Date.now()) - createdAtMs);
    return {
      createdAtMs, ageMs, label: kitchenAgeLabel(ageMs),
      stale: ageMs > KITCHEN_WARN_MS,
      bulkEligible: ageMs > KITCHEN_BULK_SERVE_MS
    };
  }
  // بطاقة إدارة المستخدمين (2026-12-21): سطر واحد لكل مستخدم — الاسم،
  // الدور، الحالة، وآخر دخول إن وُجد. مستخدم قديم بلا دور يظهر «بلا دور»
  // (الدخول يرفضه أصلًا برسالة تطلب من المدير تحديد الصلاحية)، وبلا آخر
  // دخول يُعرض بلا تاريخ ولا يعطّل البطاقة.
  function userRoleLabel(role) {
    return role === 'admin' ? 'مدير' : role === 'cashier' ? 'كاشير' : 'بلا دور';
  }
  function userLastLoginMs(value) {
    if (value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
    if (value && Number.isFinite(Number(value.seconds))) return Number(value.seconds) * 1000;
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return numeric;
    const parsed = typeof value === 'string' ? Date.parse(value) : NaN;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }
  function userLastLoginText(value) {
    const ms = userLastLoginMs(value);
    return ms ? `آخر دخول: ${formatDateShort(ms)}` : '';
  }
  // طلبات المطبخ المعلقة المؤهلة للتسليم الجماعي: غير مرتجعة بكل
  // صيغ returned القديمة، حالة معلقة، وعمر معروف فوق 12 ساعة.
  function staleKitchenOrders(sales, nowMs) {
    return (Array.isArray(sales) ? sales : [])
      .filter(sale => sale && isActiveSale(sale)
        && ['new', 'preparing', 'ready'].includes(sale.kitchenStatus))
      .map(sale => ({ sale, age: kitchenOrderAge(sale, nowMs) }))
      .filter(entry => entry.age && entry.age.bulkEligible)
      .sort((a, b) => a.age.createdAtMs - b.age.createdAtMs)
      .map(entry => entry.sale);
  }
  // ح-6: سطور تُباع بسعر صفر — صنف معلَّم بلا سعر (needsPrice)
  // أو سعر السطر الفعلي صفر/غير رقمي. السعر المفحوص هو سعر
  // السطر نفسه (price/unitPrice) لأنه المُباع فعلًا؛ وإن غاب
  // يُحسب من مستند المنتج (حجم مختار وإلا الأساسي + إضافاته
  // المطابقة بالاسم). خصم يجعل إجمالي السطر صفرًا لا يُرفض —
  // المرفوض سعر الوحدة صفر فقط. صنف غائب من المنيو ليس هنا
  // (المعاملة ترفضه برسالتها «غير موجود»)، فيُتخطى بلا تمرير.
  function findZeroPriceSaleLines(lines, findProduct) {
    const bad = [];
    (Array.isArray(lines) ? lines : []).forEach(line => {
      if (!line || typeof line !== 'object') return;
      const product = typeof findProduct === 'function'
        ? findProduct(line.productId) : undefined;
      if (!product || typeof product !== 'object') return;
      const name = String(line.baseName || line.name || product.name
        || line.productId || 'صنف');
      // د-4: الحكم سعر لحظة التأكيد من المنيو الحالية لا علم
      // needsPrice القديم ولا السعر المخزّن في السطر: علم بقي
      // true بعد تحديد السعر كان يرفض بيعًا مدفوعًا ومعلّقة سليمة.
      const current = currentSaleLinePrice(line, product);
      if (current !== null) {
        if (current <= 0) {
          bad.push({ productId: String(line.productId ?? ''), name, reason: 'zeroPrice' });
        }
        return;
      }
      // بلا تسعير حي (حجم/إضافة حُذفت من المنيو): السعر المخزّن
      // في السطر هو الحكم — موجب يمرّ (فاتورة أوفلاين مدفوعة
      // بسعرها التاريخي لا تُقتل)، صفر/غائب يُرفض.
      const stored = parseArabicNumber(line.price ?? line.unitPrice) ?? NaN;
      if (!Number.isFinite(stored) || stored <= 0) {
        bad.push({ productId: String(line.productId ?? ''), name, reason: 'zeroPrice' });
      }
    });
    return bad;
  }
  // رسالة رفض عربية واحدة تحدد الأصناف (حتى 3 أسماء) وتوجه
  // للمدير — نفس النص في الاسترجاع وتأكيد البيع. بلا سطور
  // مخالفة = ''.
  function zeroPriceSaleMessage(lines, findProduct) {
    const bad = findZeroPriceSaleLines(lines, findProduct);
    if (!bad.length) return '';
    const names = [...new Set(bad.map(entry => entry.name))].slice(0, 3)
      .map(name => `«${name}»`).join('، ');
    const extra = bad.length > 3 ? ` و${bad.length - 3} صنف آخر` : '';
    return `لا يمكن إتمام البيع — سعر ${names}${extra} غير محدد أو صفر، حدد سعره من إدارة المنتجات أولًا`;
  }
  // 5: سعر وحدة سطر معلَّق من مستند المنتج الحالي — نفس معادلة
  // تسعير الخادم (حجم بالاسم + إضافات بالاسم من قوائم المنتج
  // الحالية): سعر الحجم/الإضافة المخزّن في المعلّقة قديم ولا
  // يُستخدم. null إن تعذّر التسعير (منتج غائب/محذوف/بلا سعر،
  // أو حجم/إضافة حُذفت من المنيو بعد التعليق) فيُصحَّح السطر
  // بدل بيعه بسعر قديم أو رفض الفاتورة كلها.
  function currentSaleLinePrice(line, product) {
    if (!product || typeof product !== 'object') return null;
    // د-4: علم needsPrice القديم لا يُسمَّم السعر — قد يبقى true بعد
    // أن حدد المدير السعر (مسار قديم لم يمسحه)، فيُرفض بيع مدفوع
    // ومعلّقة سليمة. السعر يُشتق من الأرقام الحالية وحدها: غائب/
    // غير رقمي يعطي null كما كان، وموجود يُسعَّر مهما قال العلم.
    if (isDeletedFlag(product.deleted)) return null;
    const sizeName = String(line && line.size || '').trim();
    let base;
    if (sizeName) {
      const sizes = Array.isArray(product.sizes) ? product.sizes : [];
      const size = sizes.find(s => String(s && s.name || '').trim() === sizeName);
      // دفعة C م-1: سعر حجم نصي/عربي قديم يُسعَّر بقيمته؛
      // الغائب/غير المقروء وحده null.
      const sizePrice = size ? parseArabicNumber(size.price) : null;
      if (sizePrice === null) return null;
      base = sizePrice;
    } else {
      const sellPrice = parseArabicNumber(product.sellPrice);
      if (sellPrice === null) return null;
      base = sellPrice;
    }
    let extra = 0;
    const productModifiers = Array.isArray(product.modifiers) ? product.modifiers : [];
    for (const mod of (Array.isArray(line && line.modifiers) ? line.modifiers : [])) {
      const name = String(mod && mod.name || '').trim();
      if (!name) continue;
      const match = productModifiers.find(m => String(m && m.name || '').trim() === name);
      const modPrice = match ? parseArabicNumber(match.price) : null;
      if (modPrice === null) return null;
      extra += modPrice;
    }
    const price = base + extra;
    return Number.isFinite(price) && price >= 0 ? price : null;
  }
  // 5: فروق أسعار فاتورة معلّقة عن المنيو الحالية:
  // [{line, name, storedPrice, currentPrice}] — currentPrice
  // null = السطر لا يُسعَّر من المنيو الحالية. سعر مخزّن نصي
  // مساوٍ رقميًا لا يُحسب فرقًا.
  function parkedPriceDrift(items, findProduct) {
    const out = [];
    (Array.isArray(items) ? items : []).forEach(line => {
      if (!line || typeof line !== 'object') return;
      const product = typeof findProduct === 'function'
        ? findProduct(line.productId) : null;
      const stored = Math.max(0, parseArabicNumber(line.price ?? line.unitPrice) || 0);
      const current = currentSaleLinePrice(line, product);
      if (current === null || Math.abs(current - stored) > 0.005) {
        out.push({
          line,
          name: String(line.baseName || line.name || ''),
          storedPrice: stored,
          currentPrice: current
        });
      }
    });
    return out;
  }
  // بطاقات المطبخ: بطاقة واحدة لكل طلب (2026-12-23). التجميع
  // القديم حسب الصنف كان يعرض الطلب مرة لكل صنف، وضغطة أي بطاقة
  // تقدّم الطلب كاملًا — فالطابخ يرى الطلب مكررًا ولا يعرف أن الزر
  // يقدّم الكل. هنا: مجموعة واحدة لكل معرّف طلب، أصنافها بداخلها
  // مع محطة كل صنف؛ محلل المنتجات اختياري (بلاه = «المطبخ»)،
  // وخطأه لا يكسر التجميع. طلب بلا معرّف لا بطاقة له لأنه بلا زر.
  function kitchenOrderGroups(pendingSales, findProduct) {
    const groups = [];
    const byId = new Map();
    (Array.isArray(pendingSales) ? pendingSales : []).forEach(sale => {
      if (!sale || typeof sale !== 'object') return;
      const id = String(sale.id ?? '');
      if (!id) return;
      let group = byId.get(id);
      if (!group) {
        group = { sale, items: [] };
        byId.set(id, group);
        groups.push(group);
      }
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        if (!item || typeof item !== 'object') return;
        let station = 'main';
        if (typeof findProduct === 'function') {
          try {
            const product = findProduct(item.productId);
            if (product && typeof product.kitchenStation === 'string' && product.kitchenStation) {
              station = product.kitchenStation;
            }
          } catch (_e) { station = 'main'; }
        }
        group.items.push({ item, station });
      });
    });
    return groups;
  }
  // رقم الوردية التالية من أعلى رقم موجود فعلًا، لا من طول القائمة:
  // قراءة الدخول تقصّ الورديات (100 للكاشير) فيكرر length+1 رقمًا
  // قديمًا؛ وقيم نصية/ناقصة قديمة تُقرأ رقميًا أو تُتجاهل.
  function nextShiftNo(shifts) {
    let max = 0;
    (Array.isArray(shifts) ? shifts : []).forEach(shift => {
      const n = Math.floor(Number(shift && shift.shiftNo));
      if (Number.isFinite(n) && n > max) max = n;
    });
    return max + 1;
  }
  // دفعة ب (4): فتح/إغلاق وردية دون اتصال — القرار الآمن
  // للخبير: لا وردية أوفلاين في الطابور. رقم الوردية يُحجز من
  // عدّاد الخادم ففتحٌ محلي يكرر الرقم بين الأجهزة، وإغلاقٌ
  // محلي يغلق وردية قبل مزامنة مبيعاتها فيرفض الخادم نسبتها
  // (ح-4) أو يُسجَّل فارق وهمي. الرفض إذن برسالة صريحة تشرح
  // السبب والمسار الآمن: مبيعات الأوفلاين محفوظة في الطابور،
  // أعد الاتصال، زامِن أولًا، ثم افتح/أغلق — لا تُفقد فاتورة
  // ولا تُغلق وردية على نقد ناقص.
  function offlineShiftMessage(action) {
    if (action === 'open') {
      return 'لا يمكن فتح وردية دون اتصال — رقم الوردية يُحجز من الخادم حتى لا يتكرر بين الأجهزة. أعد الاتصال ثم افتح الوردية؛ مبيعاتك المحفوظة دون اتصال آمنة في الطابور وستُزامَن أولًا.';
    }
    return 'لا يمكن إغلاق الوردية دون اتصال — الإغلاق يحتاج مبيعات الخادم لحظة الإغلاق حتى لا يُسجَّل فارق وهمي، وفواتيرها المعلّقة يجب أن تُزامَن أولًا. أعد الاتصال، زامِن من مركز المزامنة، ثم أغلق الوردية.';
  }
  // دمج ورديات المستخدم الطازجة من الخادم في الحالة المحلية: وردياته
  // تُستبدل بالنسخة الطازجة (المغلقة في جهاز آخر تختفي من «المفتوحة»)
  // وورديات غيره تُحفظ كما هي — بلا تكرار وبلا فقد. الأحدث أولًا.
  function mergeOwnShifts(existing, fresh, userId) {
    const owner = String(userId || '');
    const freshIds = new Set((Array.isArray(fresh) ? fresh : [])
      .filter(item => item && item.id !== undefined)
      .map(item => String(item.id)));
    // تُستبدل نسخة المالك الطازجة، وتُسقَط نسخته المفتوحة القديمة
    // الغائبة عن الطازج (أُغلقت في جهاز آخر — وهي التي كانت تُبقي
    // الكاشير عالقًا على وردية مغلقة يراها مفتوحة). نسخته المغلقة
    // القديمة الغائبة عن الطازج (قصّ السقف) تُحفظ: مغلقة فلا تضلّل.
    // اليتيمة المفتوحة (بلا مالك) كورديته: الطازج مرجعها الآن
    // (readOwnShifts يجلبها)، فغيابها منه يعني أُغلقت/شُفيت لغيره
    // ولا تبقى «مفتوحة» محليًا للأبد. وردية زميل حقيقية تُحفظ.
    const kept = (Array.isArray(existing) ? existing : [])
      .filter(item => item && item.id !== undefined
        && !freshIds.has(String(item.id))
        && ((String(item.openedById || '') !== owner
              && String(item.openedById || '') !== '')
            || item.status !== 'open'));
    const merged = [...(Array.isArray(fresh) ? fresh : []), ...kept];
    return merged.sort((a, b) => shiftOpenedMs(b) - shiftOpenedMs(a));
  }
  // دمج قائمتي فواتير بلا تكرار لشاشات التشغيل (مطبخ/طاولات/
  // توصيل): الأولى تفوز عند التكرار — تُمرَّر التشغيلية أولًا
  // فحالة مطبخها/توصيلها الأحدث، ثم مبيعات المستخدم. مبيعات
  // التقارير لا تمر من هنا أبدًا: تبقى مبيعات صاحبها فقط.
  function mergeSalesById(first, second) {
    const byId = new Map();
    [first, second].forEach(list => (Array.isArray(list) ? list : []).forEach(item => {
      if (item && item.id !== undefined && !byId.has(String(item.id))) {
        byId.set(String(item.id), item);
      }
    }));
    return [...byId.values()];
  }
  // 6: دمج مبيعات وردية طازجة من الخادم لحظة الإغلاق — نسخة
  // الوردية المحلية تُستبدل كاملة بالطازجة (بيع من جهاز آخر، أو
  // مرتجعة بعد فتح المدير، أو فاتورة لم تعد موجودة)، ومبيعات
  // الورديات الأخرى تبقى كما هي. الخادم مرجع الوردية وحدها، لا
  // كل المبيعات (نافذة التاريخ لها دمجها الخاص).
  function mergeShiftSales(localSales, freshSales, shiftId) {
    const id = String(shiftId || '');
    const fresh = Array.isArray(freshSales) ? freshSales : [];
    const freshIds = new Set(fresh.filter(item => item && item.id !== undefined)
      .map(item => String(item.id)));
    const kept = (Array.isArray(localSales) ? localSales : [])
      .filter(item => item && item.id !== undefined
        && String(item.shiftId || '') !== id
        && !freshIds.has(String(item.id)));
    return [...fresh, ...kept];
  }

  /* ================= تنسيق المال والتاريخ ================= */
  function formatMoney(value, currency = 'ج.م') {
    return roundMoney(value).toFixed(2) + ' ' + String(currency);
  }

  function daysToExpiry(dateStr, now = new Date()) {
    if (!dateStr) return null;
    try {
      // دفعة 3 (26): أيام القاهرة لا الجهاز — تاريخ نصي كان يُحوَّل
      // لمنتصف ليل UTC ثم لمنتصف ليل الجهاز فينقص يومًا عند أبو.
      const expiryMs = Date.parse(String(dateStr));
      if (!Number.isFinite(expiryMs)) return null;
      const expiryKey = cairoDateKey(expiryMs);
      const todayKey = cairoDateKey(Number(new Date(now)));
      if (!expiryKey || !todayKey) return null;
      const toDayNumber = key => {
        const [y, m, d] = key.split('-').map(Number);
        return Math.round(Date.UTC(y, m - 1, d) / 86400000);
      };
      return toDayNumber(expiryKey) - toDayNumber(todayKey);
    } catch (_) {
      return null;
    }
  }
  // دفعة 3 (26): أصناف تنبيه الصلاحية — نفس قاعدة lowStockProducts
  // (نشط أو مكوّن وصفة) فالخامة المخفية تدخل، وبتقويم القاهرة.
  function expiryAlertProducts(products, now = new Date()) {
    const list = (Array.isArray(products) ? products : []).filter(p => p && !isDeletedFlag(p.deleted));
    const ingredientIds = new Set();
    list.forEach(product => {
      normalizeRecipe(product.recipe, product.id)
        .forEach(entry => ingredientIds.add(entry.productId));
    });
    return list
      .filter(product => isActiveFlag(product.active) || ingredientIds.has(String(product.id)))
      .filter(product => {
        const d = daysToExpiry(product.expiryDate, now);
        return d !== null && d <= 7;
      });
  }

  // تاريخ اليوم بالعربية بتوقيت القاهرة (يوم المحل) لا الجهاز.
  function todayArabic(now = new Date()) {
    try {
      return new Intl.DateTimeFormat('ar-EG', {
        timeZone: 'Africa/Cairo',
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
      }).format(new Date(now));
    } catch (_) {
      return '';
    }
  }

  // د-2: تاريخ مفقود/غير صالح/صفر يُعرض «بلا تاريخ» لا 01/01 —
  // new Date(null/0) = 1970-01-01 كان يظهر كتاريخ حقيقي مضلل
  // في الحركات والفواتير والورديات، بينما الشيت يعلّم السجل بلا
  // تاريخ. رقم نصي صالح يُقبل؛ أي شيء آخر بلا تاريخ.
  function formatDateShort(timestamp) {
    try {
      // طابع Firestore يُحوَّل لمللي ثانية؛ نص رقمي يُقبل؛ نص تاريخ
      // (ISO) يمرّ لـ Date كما كان. المفقود/الصفر/غير الصالح = بلا تاريخ
      // (لا «Invalid Date» ولا 01/01 مضلل).
      let value = timestamp;
      if (value && typeof value === 'object' && typeof value.toMillis === 'function') value = value.toMillis();
      else if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) value = Number(value);
      const date = new Date(value);
      if (!Number.isFinite(date.getTime()) || date.getTime() <= 0) return 'بلا تاريخ';
      return date.toLocaleDateString('ar-EG', { month: '2-digit', day: '2-digit' }) + ' ' +
        date.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    } catch (_) {
      return 'بلا تاريخ';
    }
  }

  function safeImageDataUrl(value) {
    const source = String(value || '');
    if (source.length > 2 * 1024 * 1024) return '';
    return /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(source) ? source : '';
  }

  // مفاتيح إعدادات حُذفت محليًا ويجب أن يصل حذفها إلى Firestore:
  // الكتابة بـ merge وحدها لا تحذف شيئًا، فكان حذف الشعار لا يصل أبدًا
  // ويعود بعد إعادة التحميل. الخطة: الحقول الحالية تُكتب، والمحذوفة
  // تُرسل بـ FieldValue.delete في المستودع.
  function settingsRemovedKeys(previousKeys, value) {
    const current = value && typeof value === 'object' ? value : {};
    return (Array.isArray(previousKeys) ? previousKeys : [])
      .filter((key) => !(key in current));
  }

  // تحليل خلايا سطر CSV (RFC 4180): علامة التنصيص تفتح خلية مقتبسة
  // فقط في أول الخلية، و"" داخل المقتبسة علامة حرفية، و"" وحدها خلية
  // فارغة (الكود القديم كان يحوّلها إلى علامة تنصيص واحدة فيمسح بها
  // باركودًا/وصفًا عند الاستيراد بدل تركه كما هو).
  /* ================= ملفات CSV والاستيراد ================= */
  function csvCells(line, delimiter) {
    const cells = [];
    let cell = '';
    let quoted = false;
    let cellStarted = false;
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i];
      if (quoted) {
        if (char === '"' && line[i + 1] === '"') { cell += '"'; i += 1; continue; }
        if (char === '"') { quoted = false; continue; }
        cell += char;
        continue;
      }
      if (char === '"' && !cellStarted) { quoted = true; cellStarted = true; cell = ''; continue; }
      if (char === delimiter) { cells.push(cell.trim()); cell = ''; cellStarted = false; continue; }
      if (char !== ' ' && char !== '\t') cellStarted = true;
      cell += char;
    }
    cells.push(cell.trim());
    return cells;
  }

  function mapCsvHeader(header) {
    const raw = String(header || '').trim();
    return CSV_HEADER_MAP[raw.toLowerCase()] || CSV_HEADER_MAP[raw] || null;
  }

  function csvRecords(text) {
    const records = [];
    let record = '', quoted = false;
    const source = String(text || '').replace(/^\uFEFF/, '');
    for (let i = 0; i < source.length; i += 1) {
      const char = source[i];
      if (char === '"' && source[i + 1] === '"') { record += '""'; i += 1; continue; }
      if (char === '"') { quoted = !quoted; record += char; continue; }
      if ((char === '\n' || char === '\r') && !quoted) {
        if (char === '\r' && source[i + 1] === '\n') i += 1;
        if (record.trim()) records.push(record);
        record = '';
        continue;
      }
      record += char;
    }
    if (record.trim()) records.push(record);
    return records;
  }

  // سقف استيراد المنيو بعد الفك وقبل المعالجة (بند 16): حد 5MB مضغوط
  // وحده لا يكفي — ملف Excel خبيث يتمدد بعد الفك لملايين الصفوف/الخلايا
  // فيجمّد جلسة المدير. الشرعي الموثق منيو 15 عمودًا، فالسقوف فوقه
  // بكثير، وتجاوز أي سقف رفض كامل بلا استيراد جزئي.
  const IMPORT_MAX_ROWS = 5000;
  const IMPORT_MAX_COLS = 64;
  const IMPORT_MAX_CELLS = 150000;
  const IMPORT_MAX_CELL_CHARS = 10000;

  function importLimitProblem(rows, cols, cells, maxCellChars) {
    const tail = ' — قسّم الملف أو نظّفه ثم استورد من جديد. لم يُستورد شيء.';
    if (rows > IMPORT_MAX_ROWS) return 'الملف كبير: أكثر من ' + IMPORT_MAX_ROWS + ' صف' + tail;
    if (cols > IMPORT_MAX_COLS) return 'الملف كبير: أكثر من ' + IMPORT_MAX_COLS + ' عمودًا' + tail;
    if (cells > IMPORT_MAX_CELLS) return 'الملف كبير: أكثر من ' + IMPORT_MAX_CELLS + ' خلية' + tail;
    if (maxCellChars > IMPORT_MAX_CELL_CHARS) return 'الملف فيه خلية أطول من ' + IMPORT_MAX_CELL_CHARS + ' حرف' + tail;
    return null;
  }

  // سقف CSV قبل الفك: عدّ أسطر رخيص بتوقف مبكر، وأعمدة الترويسة بأكبر
  // فاصل فيها. الأسطر المقتبسة قد ترفع العد قليلًا، والسقف واسع أصلًا.
  function importTextLimitProblem(text) {
    const source = String(text || '');
    let rows = source ? 1 : 0;
    for (let i = 0; i < source.length && rows <= IMPORT_MAX_ROWS; i += 1) {
      if (source[i] === '\n') rows += 1;
    }
    const firstLine = source.slice(0, source.indexOf('\n') < 0 ? source.length : source.indexOf('\n'));
    const cols = Math.max(...[',', ';', '\t'].map(d => firstLine.split(d).length));
    return importLimitProblem(rows, cols, rows * cols, 0);
  }

  // قراءة CSV مع بيانات الصفوف اللازمة لتقرير الاستيراد: رقم الصف والأعمدة
  // الموجودة فعلًا في الملف. غياب عمود (الكمية مثلًا) يختلف عن وجوده بقيمة
  // صفر؛ الأول يعني «لا تغيير» عند تحديث صنف موجود، والثاني قيمة مقصودة.
  function parseCSVWithMeta(text) {
    let records = csvRecords(text);
    let firstRowNumber = 1;
    if (records[0] && /^sep\s*=\s*[,;\t]$/i.test(records[0].trim())) {
      records = records.slice(1);
      firstRowNumber = 2;
    }
    if (records.length < 1) return { headers: [], rows: [] };
    const delimiters = [',', ';', '\t'];
    const delimiter = delimiters.sort((a, b) => csvCells(records[0], b).length - csvCells(records[0], a).length)[0];
    const headers = csvCells(records[0], delimiter).map(mapCsvHeader);
    const presentFields = [...new Set(headers.filter(Boolean))];
    const rows = [];
    for (let i = 1; i < records.length; i += 1) {
      const cells = csvCells(records[i], delimiter);
      const values = {};
      // عمود مكرر بنفس الترويسة: الأول هو المعتمد، لا الأخير صامتًا.
      headers.forEach((key, index) => { if (key && !(key in values)) values[key] = (cells[index] || '').trim(); });
      if (Object.values(values).some(value => String(value ?? '').trim())) {
        rows.push({ rowNumber: firstRowNumber + i, values, presentFields });
      }
    }
    return { headers: presentFields, rows };
  }

  function parseCSV(text) {
    return parseCSVWithMeta(text).rows
      .map(row => row.values)
      .filter(row => row.name);
  }

  // تجهيز استيراد المنيو كدالة نقية قابلة للاختبار: دمج مع الموجود، منع
  // التكرار داخل الملف نفسه، وعدم تصفير المخزون أو إظهار المخفي عند غياب
  // العمود/الخلية. ترجع أيضًا تقرير الصفوف المرفوضة وسبب كل رفض.
  function prepareMenuImport(rowEntries, existingProducts, createId) {
    const merged = (Array.isArray(existingProducts) ? existingProducts : []).map(product => ({ ...product }));
    const writes = [];
    const rejected = [];
    const accepted = [];
    const categories = [];
    const byBarcode = new Map();
    const byName = new Map();
    const seenBarcodes = new Map();
    const seenNames = new Map();
    const norm = value => String(value ?? '').trim().toLowerCase();
    const isBlank = value => String(value ?? '').trim() === '';
    let added = 0;
    let updated = 0;

    merged.forEach((product, index) => {
      if (barcodeKey(product.barcode) && !byBarcode.has(barcodeKey(product.barcode))) byBarcode.set(barcodeKey(product.barcode), index);
      if (norm(product.name) && !byName.has(norm(product.name))) byName.set(norm(product.name), index);
    });

    function reject(entry, reason) {
      rejected.push({
        rowNumber: entry.rowNumber,
        name: String(entry.values?.name ?? '').trim(),
        reason
      });
    }

    // ح-7: الحجم سعره هو سعر البيع، فصفره بيع مجاني — يُرفض هنا
    // كما يرفضه النموذج اليدوي (parseMenuJson)؛ الإضافة بصفر
    // مشروعة (سكر زيادة) فلا تُرفض.
    function parseMenuOptions(value, label, requirePositivePrice) {
      if (isBlank(value)) return [];
      let parsed;
      try { parsed = JSON.parse(String(value).trim()); } catch (_) {
        throw new Error(`${label} ليست JSON صحيحًا`);
      }
      if (!Array.isArray(parsed)) throw new Error(`${label} يجب أن تكون قائمة JSON`);
      return parsed.slice(0, 30).map(item => {
        const name = String(item?.name ?? '').trim().slice(0, 80);
        const price = importNumber(item?.price, NaN);
        if (!name || !Number.isFinite(price) || price < 0) {
          throw new Error(`${label} تحتوي عنصرًا بلا اسم أو بسعر غير صحيح`);
        }
        if (requirePositivePrice && !(price > 0)) {
          throw new Error('سعر الحجم «' + name + '» يجب أن يكون أكبر من صفر');
        }
        // معامل وصفة الحجم يبقى في رحلة التصدير والاستيراد؛ إسقاطه كان
        // يغيّر خصم المكونات بصمت بعد إعادة استيراد المنيو المصدَّر.
        return { name, price: roundMoney(price), ...(Number(item?.factor) > 0 ? { factor: Math.min(100, Number(item.factor)) } : {}) };
      });
    }

    for (const entry of Array.isArray(rowEntries) ? rowEntries : []) {
      const values = entry.values || {};
      const present = new Set(entry.presentFields || Object.keys(values));
      const name = String(values.name ?? '').trim();
      if (!name) { reject(entry, 'اسم الصنف فارغ'); continue; }
      if (name.length > 200) { reject(entry, 'اسم الصنف أطول من 200 حرف'); continue; }

      const barcode = present.has('barcode') ? normalizeBarcode(values.barcode) : '';
      const importedBarcodeKey = barcodeKey(barcode);
      const nameKey = norm(name);
      if (importedBarcodeKey && seenBarcodes.has(importedBarcodeKey)) {
        reject(entry, `باركود مكرر داخل الملف (ظهر أولًا في الصف ${seenBarcodes.get(importedBarcodeKey)})`);
        continue;
      }
      if (seenNames.has(nameKey)) {
        reject(entry, `اسم صنف مكرر داخل الملف (ظهر أولًا في الصف ${seenNames.get(nameKey)})`);
        continue;
      }

      const patch = { name };
      let invalidReason = '';
      // الكمية وحد التنبيه كسريان للخامات الموزونة (2.5 كيلو بن):
      // تقريبهما لعدد صحيح كان يفسد المخزون عند إعادة استيراد المنيو
      // المصدَّر. الأسعار تُقرَّب لقرشين كما في كل حسابات المنصة.
      const numericFields = [
        ['buyPrice', 'تكلفة الصنف', 'money'],
        ['sellPrice', 'سعر البيع', 'money'],
        ['qty', 'الكمية', 'qty'],
        ['minQty', 'حد التنبيه', 'qty'],
        ['preparationTime', 'مدة التحضير', 'int']
      ];
      for (const [field, label, kind] of numericFields) {
        if (!present.has(field) || isBlank(values[field])) continue;
        const number = importNumber(values[field], NaN);
        if (!Number.isFinite(number) || number < 0) {
          invalidReason = `${label} ليست رقمًا صحيحًا غير سالب`;
          break;
        }
        patch[field] = kind === 'int' ? Math.floor(number)
          : kind === 'money' ? roundMoney(number)
          : Math.round(number * 1000000) / 1000000;
      }
      if (invalidReason) { reject(entry, invalidReason); continue; }

      // خلية فارغة تعني «لا تغيير» في كل الحقول النصية/القوائم مثل
      // الأرقام والفئة: باركود فارغ لا يمسح هوية صنف موجود، ووصف أو
      // أحجام فارغة لا تمسح المحفوظ. المسح المتعمد من نموذج الصنف.
      if (present.has('barcode') && !isBlank(values.barcode)) patch.barcode = barcode;
      if (present.has('category') && !isBlank(values.category)) {
        const category = String(values.category).trim();
        if (category.length > 100) { reject(entry, 'اسم الفئة أطول من 100 حرف'); continue; }
        patch.category = category;
      }
      if (present.has('unit') && !isBlank(values.unit)) {
        const unit = String(values.unit).trim();
        if (unit.length > 50) { reject(entry, 'اسم الوحدة أطول من 50 حرفًا'); continue; }
        patch.unit = unit;
      }
      if (present.has('type') && !isBlank(values.type)) {
        const type = String(values.type).trim();
        if (!['food', 'drink', 'dessert', 'addon', 'other'].includes(type)) {
          reject(entry, 'نوع الصنف غير معروف');
          continue;
        }
        patch.type = type;
      }
      if (present.has('description') && !isBlank(values.description)) {
        const description = String(values.description ?? '').trim();
        if (description.length > 300) { reject(entry, 'الوصف أطول من 300 حرف'); continue; }
        patch.description = description;
      }
      try {
        if (present.has('sizes') && !isBlank(values.sizes)) patch.sizes = parseMenuOptions(values.sizes, 'الأحجام', true);
        if (present.has('modifiers') && !isBlank(values.modifiers)) patch.modifiers = parseMenuOptions(values.modifiers, 'الإضافات');
      } catch (error) {
        reject(entry, error.message);
        continue;
      }
      if (present.has('kitchenStation') && !isBlank(values.kitchenStation)) {
        const station = String(values.kitchenStation).trim();
        if (!['main', 'grill', 'bar', 'dessert'].includes(station)) {
          reject(entry, 'محطة التحضير غير معروفة (main/grill/bar/dessert)');
          continue;
        }
        patch.kitchenStation = station;
      }
      if (present.has('active') && !isBlank(values.active)) {
        const activeText = norm(values.active);
        if (['لا', 'no', 'false', '0', 'مخفي'].includes(activeText)) patch.active = false;
        else if (['نعم', 'yes', 'true', '1', 'ظاهر'].includes(activeText)) patch.active = true;
        else { reject(entry, 'قيمة «ظاهر للبيع» غير مفهومة'); continue; }
      }

      // منع إعادة الختم: فئة مشروبات/حلويات صريحة تشتق النوع منها
      // إن غاب type أو جاء food (الختم الافتراضي القديم في الملفات
      // المصدَّرة) — وإلا عاد المشروب «وجبة» بعد كل استيراد.
      if (patch.category && (patch.type === undefined || patch.type === 'food')) {
        const derivedType = menuTypeOf({ category: patch.category, type: patch.type });
        if (derivedType === 'drink' || derivedType === 'dessert') patch.type = derivedType;
        else if (patch.type === undefined && derivedType === 'food') patch.type = 'food';
      }

      const barcodeIndex = importedBarcodeKey && byBarcode.has(importedBarcodeKey) ? byBarcode.get(importedBarcodeKey) : undefined;
      const nameIndex = byName.has(nameKey) ? byName.get(nameKey) : undefined;
      if (barcodeIndex !== undefined && nameIndex !== undefined && barcodeIndex !== nameIndex) {
        reject(entry, `تعارض: الباركود يخص «${merged[barcodeIndex].name}» والاسم يخص «${merged[nameIndex].name}» — صحّح الاسم أو الباركود في هذا الصف ثم أعد الاستيراد`);
        continue;
      }
      // الباركود هو الهوية الثابتة: إن طابق صنفًا موجودًا حُدّث ذلك الصنف
      // نفسه بما فيه اسمه الجديد، فلا ينشأ صنف مكرر عند إعادة التسمية.
      const existingIndex = barcodeIndex !== undefined ? barcodeIndex : nameIndex;
      const matchedBy = barcodeIndex !== undefined ? 'barcode' : (nameIndex !== undefined ? 'name' : null);

      // لا نحجز الاسم/الباركود إلا بعد قبول الصف؛ صف مرفوض لسبب آخر لا
      // يجب أن يمنع صفًا صحيحًا لاحقًا بنفس الاسم.
      if (importedBarcodeKey) seenBarcodes.set(importedBarcodeKey, entry.rowNumber);
      seenNames.set(nameKey, entry.rowNumber);

      if (existingIndex === undefined) {
        const product = {
          id: createId(),
          barcode: '',
          category: 'عام',
          buyPrice: 0,
          sellPrice: 0,
          qty: 0,
          minQty: 5,
          unit: 'قطعة',
          type: 'food',
          description: '',
          sizes: [],
          modifiers: [],
          preparationTime: 0,
          kitchenStation: 'main',
          active: true,
          ...patch,
          // صنف جديد بلا سعر في الملف: سعره 0 افتراضيًا لكنه معلَّم
          // حتى يحدده المدير، فلا يُباع مجانًا بصمت.
          needsPrice: !('sellPrice' in patch),
          deleted: false
        };
        merged.push(product);
        writes.push({ ...product });
        const newIndex = merged.length - 1;
        if (barcodeKey(product.barcode)) byBarcode.set(barcodeKey(product.barcode), newIndex);
        byName.set(norm(product.name), newIndex);
        if (product.category && !categories.includes(product.category)) categories.push(product.category);
        added += 1;
        accepted.push({ rowNumber: entry.rowNumber, name, action: 'added', restored: false, matchedBy: null, previousName: '', barcode: product.barcode || '', hasBarcode: Boolean(importedBarcodeKey) });
      } else {
        const existing = merged[existingIndex];
        const previousName = String(existing.name || '');
        // مطابقة رقمية بلا أصفار بادئة لا تمحو تمثيل الباركود المحفوظ.
        if (importedBarcodeKey && importedBarcodeKey === barcodeKey(existing.barcode)) {
          patch.barcode = normalizeBarcode(existing.barcode);
        }
        // صنف قديم/مستعاد بلا qty أو sellPrice: كتابة merge بلا
        // الحقلين تُرفض بقواعد validProduct فتفشل دفعة الاستيراد
        // كلها؛ نكملهما بصفر صريح في هذه الكتابة وحدها، مع تعليم
        // السعر المفقود (needsPrice) حتى لا يُباع الصنف مجانًا.
        if (patch.qty === undefined && !(typeof existing.qty === 'number' && Number.isFinite(existing.qty))) patch.qty = 0;
        if (patch.sellPrice === undefined && !(typeof existing.sellPrice === 'number' && Number.isFinite(existing.sellPrice))) { patch.sellPrice = 0; patch.needsPrice = true; }
        else if (typeof patch.sellPrice === 'number' && Number.isFinite(patch.sellPrice)) patch.needsPrice = false;
        const updatedProduct = { ...existing, ...patch, id: existing.id, deleted: false };
        delete updatedProduct.deletedAt;
        merged[existingIndex] = updatedProduct;
        // الحفظ merge في Firestore: إرسال الحقول المعدّلة فقط يحفظ باقي
        // بيانات الصنف (ومنها الكمية والظهور) كما هي عند غياب أعمدتها.
        if (Object.keys(patch).length > 1 || existing.deleted || patch.name !== existing.name) {
          writes.push({ id: existing.id, ...patch, deleted: false });
        }
        // إعادة التسمية أو تغيير الباركود: نظّف مفاتيح الهوية القديمة حتى
        // لا يطابق صف لاحق في نفس الملف الاسم/الباركود الذي لم يعد موجودًا.
        if (norm(previousName) !== nameKey && byName.get(norm(previousName)) === existingIndex) {
          byName.delete(norm(previousName));
        }
        const oldBarcodeKey = barcodeKey(existing.barcode);
        if (oldBarcodeKey && oldBarcodeKey !== barcodeKey(updatedProduct.barcode) && byBarcode.get(oldBarcodeKey) === existingIndex) {
          byBarcode.delete(oldBarcodeKey);
        }
        if (barcodeKey(updatedProduct.barcode)) byBarcode.set(barcodeKey(updatedProduct.barcode), existingIndex);
        byName.set(norm(updatedProduct.name), existingIndex);
        if (patch.category && !categories.includes(patch.category)) categories.push(patch.category);
        updated += 1;
        accepted.push({
          rowNumber: entry.rowNumber, name, action: 'updated',
          restored: isDeletedFlag(existing.deleted), matchedBy,
          previousName: norm(previousName) !== nameKey ? previousName : '',
          barcode: updatedProduct.barcode || '',
          hasBarcode: Boolean(importedBarcodeKey)
        });
      }
    }

    // بلا باركود تكون هوية الصنف هي اسمه: تغيير الاسم في الملف يضيفه
    // كصنف جديد ويبقي القديم في المنيو. نعلن ذلك صراحة في المعاينة
    // والتقرير بدل أن يكتشفه المدير بعد الاستيراد.
    const missingBarcode = accepted.filter(row => !row.hasBarcode);
    const warnings = missingBarcode.length ? [
      `${missingBarcode.length} صنف في الملف بلا باركود: تغيير اسم صنف بلا باركود يضيفه كصنف جديد ويبقي القديم في المنيو — احذف القديم من المنيو أو أضف باركودًا ثابتًا لكل صنف.`
    ] : [];

    return { merged, writes, added, updated, rejected, accepted, categories, warnings, missingBarcodeCount: missingBarcode.length };
  }

  // تحويل رقم مستورَد (CSV/XLSX/إدخال يدوي) إلى عدد.
  // القاعدة: الفاصلة العربية ٫ فاصلة عشرية، و٬ فاصل آلاف يُحذف؛ والفاصلة
  // اللاتينية , فاصل آلاف إن جاءت بمجموعات ثلاثية (1,000 → 1000)، وإلا
  // فاصلة عشرية (12,5 → 12.5). الكود القديم كان يحوّل أول فاصلة إلى نقطة
  // فيحوّل "1,000" إلى 1 خطأً.
  // صارم (المرحلة 3-7): النص كله رقم وإلا الافتراضي — parseFloat كان
  // يقبل '12abc' → 12 فيحوّل إدخالًا فاسدًا لمبلغ حقيقي بصمت.
  function importNumber(value, fallback = 0) {
    let normalized = arabicDigitsToLatin(String(value ?? '').trim())
      .replace(/٫/g, '.')
      .replace(/٬/g, '');
    normalized = normalized.replace(/\s/g, '');
    if (normalized.includes(',')) {
      if (normalized.includes('.')) {
        // «1,000.50»: الفاصلة فاصل آلاف.
        normalized = normalized.replace(/,/g, '');
      } else if (/^-?\d{1,3}(,\d{3})+$/.test(normalized)) {
        // «1,000» أو «1,000,000»: فواصل آلاف.
        normalized = normalized.replace(/,/g, '');
      } else {
        // «12,5»: فاصلة عشرية واحدة.
        normalized = normalized.replace(',', '.');
      }
    }
    if (!/^-?(\d+\.?\d*|\.\d+)$/.test(normalized)) return fallback;
    const number = Number(normalized);
    return Number.isFinite(number) ? number : fallback;
  }

  // خلية CSV واحدة مع تهريب علامات التنصيص (RFC 4180) وحماية صيغ
  // Excel: نص يبدأ بـ = أو + أو - أو @ (اسم صنف/عميل/ملاحظة) يفتحه
  // Excel صيغة قابلة للتنفيذ، فتسبقه علامة ' تجعله نصًا. الأرقام
  // السالبة الحقيقية تبقى أرقامًا، وغبار الفاصلة العائمة يُقرَّب.
  function csvCell(value) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return `"${Math.round(value * 1000000) / 1000000}"`;
    }
    let text = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text.trim())) {
      text = `'${text}`;
    }
    return `"${text.replace(/"/g, '""')}"`;
  }

  // كشف تكرار صنف في نموذج المنيو قبل الحفظ: نفس الاسم أو نفس الباركود
  // غير الفارغ (بغض النظر عن حالة الأحرف والمسافات)، باستثناء الصنف
  // الجاري تعديله. يرجع {field:'name'|'barcode', existing} أو null.
  // فحص سلة المحذوفات اختياري عبر deletedProducts فيرجع field مضافًا
  // إليه ':trash' ليعرض رسالة استرجاع بدل رفض.
  function findDuplicateProduct(products, { name, barcode }, excludeId, deletedProducts) {
    const cleanName = String(name || '').trim().toLowerCase();
    const cleanBarcode = normalizeBarcode(barcode);
    const cleanBarcodeKey = barcodeKey(cleanBarcode);
    const list = Array.isArray(products) ? products : [];
    const dup = list.find(p =>
      String(p.id) !== String(excludeId) &&
      ((cleanName && String(p.name || '').trim().toLowerCase() === cleanName) ||
       (cleanBarcodeKey && barcodeKey(p.barcode) === cleanBarcodeKey)));
    if (dup) {
      const field = cleanName && String(dup.name || '').trim().toLowerCase() === cleanName ? 'name' : 'barcode';
      return { field, existing: dup };
    }
    if (Array.isArray(deletedProducts)) {
      const trashed = deletedProducts.find(p =>
        (cleanName && String(p.name || '').trim().toLowerCase() === cleanName) ||
        (cleanBarcodeKey && barcodeKey(p.barcode) === cleanBarcodeKey));
      if (trashed) {
        const field = cleanName && String(trashed.name || '').trim().toLowerCase() === cleanName ? 'name:trash' : 'barcode:trash';
        return { field, existing: trashed };
      }
    }
    return null;
  }

  /* ===== أجزاء الدفع (تقسيم دفع) =====
     الفاتورة الجديدة تحمل paymentParts = [{ method, amount }] مجموعها
     الإجمالي، وpaymentMethod إما الطريقة الواحدة أو «تقسيم». الفاتورة
     القديمة بلا أجزاء تُقرأ كجزء واحد بطريقتها وإجماليها، فتعمل كل
     العروض والتقارير والاسترجاع عليها كما كانت. م-10: أجزاء فاسدة
     (طريقة مجهولة/مكررة/مجموع لا يطابق الإجمالي/«تقسيم» بلا أجزاء
     صالحة) تُعلَّم فاسدة ولا تُعاد نسبتها نقديًا — إعادة النسبة كانت
     تضخّم الدرج وتكذب في تقارير الطرق بصمت. الفاسدة بلا أجزاء
     مقروءة ([]) فلا يدخل مبلغها درجًا ولا تقرير طريقة. */
  const PAYMENT_METHODS = ['نقدي', 'بطاقة', 'محفظة'];
  const CORRUPT_PAYMENT_LABEL = 'دفع فاسد — راجع الفاتورة';
  /* ================= أجزاء الدفع ================= */
  function validPaymentParts(sale) {
    const total = parseArabicNumber(sale && sale.total) || 0;
    const raw = sale && Array.isArray(sale.paymentParts) ? sale.paymentParts : null;
    if (!raw || raw.length < 1 || raw.length > 3) return null;
    const seen = new Set();
    const parts = [];
    for (const part of raw) {
      const method = part && String(part.method || '');
      const amount = parseArabicNumber(part && part.amount);
      if (!PAYMENT_METHODS.includes(method) || seen.has(method)
          || !Number.isFinite(amount) || amount < 0
          || (raw.length > 1 && amount <= 0)) return null;
      seen.add(method);
      parts.push({ method, amount: roundMoney(amount) });
    }
    const sum = parts.reduce((acc, part) => acc + part.amount, 0);
    if (Math.round(sum * 100) !== Math.round(total * 100)) return null;
    return PAYMENT_METHODS
      .filter(method => seen.has(method))
      .map(method => parts.find(part => part.method === method));
  }
  function paymentPartsCorrupt(sale) {
    if (!sale || typeof sale !== 'object') return false;
    if (validPaymentParts(sale)) return false;
    const hasParts = sale.paymentParts !== undefined && sale.paymentParts !== null
      && !(Array.isArray(sale.paymentParts) && sale.paymentParts.length === 0);
    return hasParts || sale.paymentMethod === 'تقسيم';
  }
  function paymentPartsOf(sale) {
    const valid = validPaymentParts(sale);
    if (valid) return valid;
    if (paymentPartsCorrupt(sale)) return [];
    const total = parseArabicNumber(sale && sale.total) || 0;
    const legacyMethod = PAYMENT_METHODS.includes(sale && sale.paymentMethod)
      ? sale.paymentMethod
      : 'نقدي';
    return [{ method: legacyMethod, amount: roundMoney(total) }];
  }
  function paymentAmountOf(sale, method) {
    const part = paymentPartsOf(sale).find(item => item.method === method);
    return part ? part.amount : 0;
  }
  function paymentCashAmount(sale) {
    return paymentAmountOf(sale, 'نقدي');
  }
  // وصف عربي جاهز للعرض: «نقدي» أو «تقسيم: نقدي 60.00 ج.م + بطاقة 40.00 ج.م»
  // أو علامة الفساد صراحة (م-10).
  function paymentLabel(sale, formatAmount) {
    if (paymentPartsCorrupt(sale)) return CORRUPT_PAYMENT_LABEL;
    const parts = paymentPartsOf(sale);
    if (parts.length <= 1) return parts[0] ? parts[0].method : 'نقدي';
    const format = typeof formatAmount === 'function'
      ? formatAmount
      : amount => roundMoney(amount).toFixed(2);
    return 'تقسيم: ' + parts.map(part => `${part.method} ${format(part.amount)}`).join(' + ');
  }

  // م-18: مصروف الوردية يُخصم مرة واحدة من ورديته فقط. المربوط
  // صراحةً بـ shiftId لورديته مهما كان تاريخه؛ والقديم بلا ربط
  // يُنسب حتميًا لأقدم وردية متداخلة واحدة (لا يُخصم من كل
  // المتداخلات)، وبغياب قائمة الورديات يبقى داخل نافذة الزمن كما كان.
  // دفعة 3 (7/12): وردية بلا تاريخ لا تبتلع التاريخ (openedAt>0
  // شرط للنسبة الزمنية)؛ والمربوط بوردية خارج نافذتها لا يُخصم
  // منها؛ ومصروف منشئ آخر لا ينتمي لوردية صاحب مختلف (القديم
  // بلا منشئ يبقى كما كان).
  function expenseBelongsToShift(expense, shift, allShifts, nowMs) {
    if (!expense || isDeletedFlag(expense.deleted) || !shift) return false;
    const bound = expense.shiftId !== null && expense.shiftId !== undefined
      && String(expense.shiftId).trim() !== '';
    if (bound) {
      if (String(expense.shiftId) !== String(shift.id ?? '')) return false;
      const at = overviewTimestamp(expense.date);
      const openedAt = overviewTimestamp(shift.openedAt);
      if (at > 0 && openedAt > 0) {
        // دفعة 3 (12): مربوط بعد إغلاق ورديته مرفوض؛ وردية
        // مفتوحة بلا حد أعلى (م-18: ربط صريح يبقى لورديته ولو
        // كان تاريخه بعد «الآن» — الربط الصريح قرار لا تخمين).
        if (at < openedAt) return false;
        const closedAt = shift.closedAt ? overviewTimestamp(shift.closedAt) : 0;
        if (closedAt > 0 && at > closedAt) return false;
      }
      return true;
    }
    const at = overviewTimestamp(expense.date);
    const openedAt = overviewTimestamp(shift.openedAt);
    if (!(openedAt > 0)) return false;
    const closedAt = shift.closedAt ? overviewTimestamp(shift.closedAt)
      : (Number(nowMs) || Date.now());
    if (!(at >= openedAt && at <= closedAt)) return false;
    const expenseOwner = String(expense.byUserId || '').trim();
    const shiftOwner = String(shift.openedById || '').trim();
    if (expenseOwner && shiftOwner && expenseOwner !== shiftOwner) return false;
    if (!Array.isArray(allShifts) || !allShifts.length) return true;
    const candidates = allShifts
      .filter(item => item && !isDeletedFlag(item.deleted)
        && overviewTimestamp(item.openedAt) > 0
        && overviewTimestamp(item.openedAt) <= at
        && at <= (item.closedAt ? overviewTimestamp(item.closedAt)
          : (Number(nowMs) || Date.now())))
      .sort((a, b) => overviewTimestamp(a.openedAt) - overviewTimestamp(b.openedAt)
        || String(a.id ?? '').localeCompare(String(b.id ?? '')));
    return candidates.length > 0
      && String(candidates[0].id ?? '') === String(shift.id ?? '');
  }
  // ختم مصروف جديد بورديته: وردية المنشئ المفتوحة، وإلا الوردية
  // المفتوحة الوحيدة في المحل، وإلا بلا ربط (نسبة حتمية عند القراءة)
  // بدل تخمين وردية كاشير آخر عند تعدد المفتوحات.
  // دفعة 3 (13): المدير بلا وردية لا يُربط بوردية كاشير — مصروفه
  // بلا ربط (يظهر في التقرير الدوري لا في درج كاشير).
  function expenseShiftIdFor(shifts, userId, userRole) {
    const open = (Array.isArray(shifts) ? shifts : [])
      .filter(shift => shift && shift.status === 'open' && !isDeletedFlag(shift.deleted));
    const own = open.find(shift => userId
      && String(shift.openedById || '') === String(userId));
    if (own) return String(own.id);
    if (userRole === 'admin' || normalizeRole(userRole) === 'admin') return '';
    // دفعة 3 (13): وردية زميل وحيدة لا تُؤخذ — الوريث الوحيد
    // وردية يتيمة بلا صاحب (قديمة بلا openedById).
    const orphan = open.find(shift => !String(shift.openedById || '').trim());
    return open.length === 1 && orphan ? String(open[0].id) : '';
  }

  // دفعة 3 (14): قيد مردود صالح للمجاميع — محذوف/بلا فاتورة/سالب/
  // نقد فوق الإجمالي/حالة غير «recorded» فاسد لا يُخصم ولا يُعدّ.
  // الحالة الغائبة (قيود قديمة) تُقبل؛ والمبالغ غير المقروءة
  // تُقرأ صفرًا كسابقها (legacyNum) فلا تُسقط القيد وحدها.
  function validReturnAdjustment(adj) {
    if (!adj || typeof adj !== 'object') return false;
    if (isDeletedFlag(adj.deleted)) return false;
    if (adj.saleId === undefined || adj.saleId === null || String(adj.saleId).trim() === '') return false;
    if (adj.status !== undefined && adj.status !== null && String(adj.status) !== '' && adj.status !== 'recorded') return false;
    const cash = legacyNum(adj.cash);
    const total = legacyNum(adj.total);
    if (!(cash >= 0) || !(total >= 0)) return false;
    if (total > 0 && cash > total) return false;
    if (legacyNum(adj.card) < 0 || legacyNum(adj.wallet) < 0) return false;
    return true;
  }

  // ملخص نقد الوردية: رصيد الافتتاح + مبيعات نقدية غير مرتجعة للوردية
  // − مصروفات الوردية (تاريخها داخل زمن الوردية). النقد المتوقع القديم
  // كان يتجاهل المصروفات فيضخّم الدرج.
  function shiftCashSummary(shift, sales, expenses, nowMs, allShifts, returnAdjustments, returnAdjustmentsTruncated) {
    const openedAt = shiftOpenedMs(shift);
    const closedAt = shift.closedAt ? overviewTimestamp(shift.closedAt) : (Number(nowMs) || Date.now());
    // قيم قديمة غير مقروءة تُعلَن في invalidAmounts بدل تصفيرها
    // بصمت: المجموع يحسب المقروء فقط كما قبل، لكن الإغلاق
    // والتقارير ترى ما سقط ولماذا (البند 6 — القديم يُعلَن،
    // والجديد المُدخل الآن يُرفض عند الإدخال).
    const invalidAmounts = [];
    const openingParsed = parseArabicNumber(shift.openingCash);
    if (shift.openingCash !== undefined && shift.openingCash !== null
        && String(shift.openingCash).trim() !== '' && openingParsed === null) {
      invalidAmounts.push({ field: 'openingCash', raw: shift.openingCash ?? null });
    }
    // النقد الفعلي في الدرج: جزء النقدي فقط من كل فاتورة (المقسّمة
    // لا تدخل بكامل إجماليها)، والقديمة الأحادية كما كانت.
    const cashSales = (Array.isArray(sales) ? sales : [])
      .filter(s => s && !isDeletedFlag(s.deleted) && String(s.shiftId ?? '') === String(shift.id ?? '') && s.shiftId != null && !normalizeReturnedFlag(s))
      .reduce((sum, s) => sum + paymentCashAmount(s), 0);
    const shiftExpenses = (Array.isArray(expenses) ? expenses : [])
      .filter(e => expenseBelongsToShift(e, shift, allShifts, closedAt))
      .reduce((sum, e) => {
        const amount = expenseAmount(e.amount);
        if (amount === null) {
          invalidAmounts.push({ id: e.id ?? null, field: 'expenseAmount', raw: e.amount ?? null });
        }
        return sum + (amount !== null ? amount : 0);
      }, 0);
    // رسوم التوصيل في الوردية: من فواتيرها غير المرتجعة،
    // للعرض في ملخص الوردية (النقد نفسه محسوب من أجزاء الدفع أعلاه،
    // والرسوم داخلة في الإجمالي فلا تُضاف للنقد مرة ثانية).
    const ownSales = (Array.isArray(sales) ? sales : [])
      .filter(sale => sale && isActiveSale(sale) && sale.shiftId != null && String(sale.shiftId) === String(shift.id ?? ''));
    ownSales.forEach(sale => {
      const label = sale.invoiceNo ?? sale.id ?? null;
      // دفعة 5 (B3): أجزاء دفع فاسدة تُرجع paymentPartsOf [] فيُحسب
      // نقد الفاتورة 0 فيختلف نقد الوردية المخزّن عن المحسوب فيُرفض
      // الإغلاق بـ permission-denied عام — تُعلَن هنا قبل الإغلاق
      // ليراها المدير برقم الفاتورة بدل الرفض الصامت.
      if (paymentPartsCorrupt(sale)) {
        invalidAmounts.push({ invoiceNo: label, field: 'paymentParts', raw: sale.paymentParts ?? sale.payments ?? sale.paymentMethod ?? null });
      }
      if (sale.total !== undefined && sale.total !== null
          && String(sale.total).trim() !== '' && parseArabicNumber(sale.total) === null) {
        invalidAmounts.push({ invoiceNo: label, field: 'total', raw: sale.total });
      }
      if (sale.deliveryFee !== undefined && sale.deliveryFee !== null
          && String(sale.deliveryFee).trim() !== '' && parseArabicNumber(sale.deliveryFee) === null) {
        invalidAmounts.push({ invoiceNo: label, field: 'deliveryFee', raw: sale.deliveryFee });
      }
    });
    // المرحلة 4 — مرتجع أمس النقدي: فاتورة وردية سابقة مرتجعة
    // نقدًا أثناء هذه الوردية تخرج من الدرج ولا تدخل مبيعاتها،
    // فالمتوقع كان يُحسب بلا خصمها فيظهر عجزًا وهميًا بقيمتها.
    // يُخصم نقد القيد فقط حين ورديته الأصلية ليست هذه الوردية
    // (وردية فاتورتها نفسها مستبعدة من مبيعاتها أصلًا فلا خصم
    // مكرر) وحين وقع القيد داخل نافذة الوردية. قيود بلا وردية
    // أصلية تُخصم أيضًا: مالها لم يدخل أي وردية.
    // دفعة 3 (7/14): وردية بلا تاريخ لا تبتلع قيود التاريخ كله؛
    // والقيد الفاسد/المكرر لا يُخصم (انظر validReturnAdjustment).
    const seenReturnSales = new Set();
    const cashReturnsOtherShift = roundMoney((Array.isArray(returnAdjustments) ? returnAdjustments : [])
      .filter(adj => adj && openedAt > 0 && String(adj.originalShiftId ?? '') !== String(shift.id ?? '')
        && overviewTimestamp(adj.createdAt || adj.date) >= openedAt
        && overviewTimestamp(adj.createdAt || adj.date) <= closedAt)
      .filter(adj => {
        if (!validReturnAdjustment(adj)) return false;
        const key = String(adj.saleId ?? '');
        if (seenReturnSales.has(key)) return false;
        seenReturnSales.add(key);
        return true;
      })
      .reduce((sum, adj) => sum + legacyNum(adj.cash), 0));
    // فواتير قديمة بلا shiftId ضمن زمن الوردية: لا تُنسب لها، لكن
    // تُحسب وتُعرض كتحذير عند الإغلاق بدل إسقاطها بصمت من النقد
    // المتوقع (تظهر كفارق موجب في الدرج بلا تفسير).
    const unassigned = openedAt > 0 ? (Array.isArray(sales) ? sales : [])
      .filter(sale => sale && isActiveSale(sale) && (sale.shiftId == null || sale.shiftId === '')
        && overviewTimestamp(sale.date) >= openedAt && overviewTimestamp(sale.date) <= closedAt) : [];
    return {
      cashSales: roundMoney(cashSales),
      shiftExpenses: roundMoney(shiftExpenses),
      // السالب يظهر كما هو: قصّه لصفر كان يخفي عجز الدرج.
      expectedCash: roundMoney((parseArabicNumber(shift.openingCash) ?? 0) + cashSales - shiftExpenses - cashReturnsOtherShift),
      cashReturnsOtherShift,
      returnAdjustmentsTruncated: returnAdjustmentsTruncated === true,
      unassignedCount: unassigned.length,
      unassignedTotal: roundMoney(unassigned.reduce((sum, sale) => sum + (parseArabicNumber(sale.total) || 0), 0)),
      unassignedCash: roundMoney(unassigned.reduce((sum, sale) => sum + paymentCashAmount(sale), 0)),
      deliveryFees: roundMoney(ownSales.reduce((sum, sale) => sum + (parseArabicNumber(sale.deliveryFee) || 0), 0)),
      deliveryCount: ownSales.filter(sale => isDeliverySale(sale)).length,
      invalidAmounts
    };
  }

  // ملخص إغلاق الوردية (2026-12-21): كل رقم يُعرض في تأكيد الإغلاق
  // من مصدر واحد حتى لا يختلف الملخص المعروض عن المحفوظ. فواتير
  // الوردية فقط (غير المرتجعة)؛ النقدي من أجزاء الدفع لا من الإجمالي
  // فالمقسّمة لا تدخل بكاملها؛ مبالغ نصية/ناقصة تُعامل كصفر؛ وردية
  // بلا فواتير = ملخص أصفار. الفارق يُقاس بتسامح نصف قرش كالواجهة.
  function shiftCloseSummary(shift, sales, expenses, closingCash, nowMs, allShifts, returnAdjustments, returnAdjustmentsTruncated) {
    const cash = shiftCashSummary(shift, sales, expenses, nowMs, allShifts, returnAdjustments, returnAdjustmentsTruncated);
    const ownSales = (Array.isArray(sales) ? sales : [])
      .filter(s => s && isActiveSale(s) && s.shiftId != null && String(s.shiftId) === String(shift.id ?? ''));
    const cardSales = ownSales.reduce((sum, s) => sum + paymentAmountOf(s, 'بطاقة'), 0);
    const walletSales = ownSales.reduce((sum, s) => sum + paymentAmountOf(s, 'محفظة'), 0);
    const salesTotal = ownSales.reduce((sum, s) => sum + (parseArabicNumber(s.total) || 0), 0);
    const actualCash = Math.max(0, parseArabicNumber(closingCash) || 0);
    const cashDifference = roundMoney(actualCash - cash.expectedCash);
    const invalidAmounts = [...(cash.invalidAmounts || [])];
    if (closingCash !== undefined && closingCash !== null
        && String(closingCash).trim() !== '' && parseArabicNumber(closingCash) === null) {
      invalidAmounts.push({ field: 'closingCash', raw: closingCash });
    }
    return {
      invoiceCount: ownSales.length,
      salesTotal: roundMoney(salesTotal),
      cashSales: cash.cashSales,
      cardSales: roundMoney(cardSales),
      walletSales: roundMoney(walletSales),
      deliveryFees: cash.deliveryFees,
      deliveryCount: cash.deliveryCount,
      openingCash: roundMoney(parseArabicNumber(shift.openingCash) ?? 0),
      shiftExpenses: cash.shiftExpenses,
      cashReturnsOtherShift: cash.cashReturnsOtherShift,
      returnAdjustmentsTruncated: cash.returnAdjustmentsTruncated,
      expectedCash: cash.expectedCash,
      actualCash: roundMoney(actualCash),
      cashDifference,
      hasDifference: Math.abs(cashDifference) >= 0.005,
      unassignedCount: cash.unassignedCount,
      unassignedTotal: cash.unassignedTotal,
      invalidAmounts
    };
  }

  // دفعة 6 (وردية #15): مطابقة ملخص محلي بأرصدة وردية مخزنة —
  // الوردية نفسها ميزان حداثة عند تعذّر تجديد مبيعاتها: معاملات البيع
  // والاسترجاع تحدث الأرصدة الثلاثة نفسها التي يعيد الملخص حسابها من
  // الفواتير (النقدي جزء النقدي فقط، والمرتجعة مستبعدة وتُنقص العدّاد)،
  // فتطابقها ≤ 0.01 يعني لا فاتورة فاتت الحالة المحلية. قيمة مخزنة
  // غائبة/غير مقروءة تُقرأ صفرًا (legacyNum) فتختلف عن ملخص فيه بيع
  // فيُمنع الإغلاق؛ ووردية بلا بيع تطابق أصفارًا فتمر.
  function shiftStoredBalancesMatch(storedShift, summary) {
    const stored = {
      cashSales: legacyNum(storedShift && storedShift.cashSales),
      totalSales: legacyNum(storedShift && storedShift.totalSales),
      salesCount: legacyNum(storedShift && storedShift.salesCount)
    };
    const local = {
      cashSales: (summary && summary.cashSales) || 0,
      totalSales: (summary && summary.salesTotal) || 0,
      salesCount: (summary && summary.invoiceCount) || 0
    };
    const mismatches = [];
    if (Math.abs(local.cashSales - stored.cashSales) > 0.01) mismatches.push({ field: 'cashSales', stored: stored.cashSales, local: local.cashSales });
    if (Math.abs(local.totalSales - stored.totalSales) > 0.01) mismatches.push({ field: 'totalSales', stored: stored.totalSales, local: local.totalSales });
    if (Math.abs(local.salesCount - stored.salesCount) > 0.01) mismatches.push({ field: 'salesCount', stored: stored.salesCount, local: local.salesCount });
    // 13: حقول إضافية تُقارن إن حضرت مقروءة فقط — الغائب/غير
    // المقروء (وردية قديمة؛ expensesTotal يُكتب عند الإغلاق فقط)
    // يُتخطى لا يُصفَّر فيمنع بلا سبب. cardSales المخزنة = كل غير
    // النقدي (بطاقة+محفظة) كما تكتبها معاملة البيع، لا البطاقة وحدها.
    const extra = [
      ['cardSales', ((summary && summary.cardSales) || 0) + ((summary && summary.walletSales) || 0)],
      ['walletSales', (summary && summary.walletSales) || 0],
      ['expensesTotal', (summary && summary.shiftExpenses) || 0],
      ['cashReturnsOtherShift', (summary && summary.cashReturnsOtherShift) || 0]
    ];
    extra.forEach(([field, localValue]) => {
      const storedValue = parseArabicNumber(storedShift && storedShift[field]);
      if (storedValue === null) return;
      stored[field] = storedValue;
      local[field] = localValue;
      if (Math.abs(localValue - storedValue) > 0.01) {
        mismatches.push({ field, stored: storedValue, local: localValue });
      }
    });
    return { match: mismatches.length === 0, stored, local, mismatches };
  }

  // المرحلة 4 — دفتر الخزينة والآجل: مجموعة واحدة بسيطة
  // `ledgerMoves` بدل ثلاث مجموعات منفصلة. الأنواع الستة فقط؛
  // أي نوع آخر أو مبلغ غير موجب يُتجاهل في الأرصدة (لا يصفّرها
  // بصمت). الخزينة = قبض − صرف؛ ودين كل طرف = دين − سداد.
  const LEDGER_KINDS = ['treasury-in', 'treasury-out', 'supplier-debt',
    'supplier-payment', 'customer-debt', 'customer-payment'];
  /* ================= دفتر الخزينة والمخزون ================= */
  function ledgerBalances(moves) {
    const balances = { treasury: 0, suppliers: {}, customers: {}, totalSupplierDebt: 0, totalCustomerDebt: 0, supplierNames: {}, customerNames: {} };
    // دفعة 3 (23): هوية الطرف معرّفه لا اسمه الحر — اسمان
    // متماثلان لا يندمجان، وإعادة التسمية لا تقسم الطرف.
    // #2 (دفعة 1): سداد يدوي بلا معرّف يطابق دينًا بالاسم إن كان
    // الاسم لمعرّف وحيد؛ اسم بمعرّفين يبقى مفتاحًا بذاته.
    const idByName = new Map();
    const ambiguousNames = new Set();
    (Array.isArray(moves) ? moves : []).forEach(move => {
      const id = String((move && move.partyId) || '').trim();
      const name = String((move && move.partyName) || '').trim();
      if (!id || !name) return;
      if (idByName.has(name) && idByName.get(name) !== id) ambiguousNames.add(name);
      else idByName.set(name, id);
    });
    const partyKey = move => {
      const id = String(move.partyId || '').trim();
      if (id) return id;
      const name = String(move.partyName || '').trim();
      if (name && idByName.has(name) && !ambiguousNames.has(name)) return idByName.get(name);
      return name;
    };
    (Array.isArray(moves) ? moves : []).forEach(move => {
      if (!move || !LEDGER_KINDS.includes(move.kind)) return;
      const amount = legacyNum(move.amount);
      if (!(amount > 0)) return;
      const party = partyKey(move);
      const displayName = String(move.partyName || '').trim();
      if (move.kind === 'treasury-in') balances.treasury = roundMoney(balances.treasury + amount);
      else if (move.kind === 'treasury-out') balances.treasury = roundMoney(balances.treasury - amount);
      else if (move.kind === 'supplier-debt' || move.kind === 'supplier-payment') {
        const signed = move.kind === 'supplier-debt' ? amount : -amount;
        balances.suppliers[party] = roundMoney((balances.suppliers[party] || 0) + signed);
        if (displayName) balances.supplierNames[party] = displayName;
      } else {
        const signed = move.kind === 'customer-debt' ? amount : -amount;
        balances.customers[party] = roundMoney((balances.customers[party] || 0) + signed);
        if (displayName) balances.customerNames[party] = displayName;
      }
    });
    balances.totalSupplierDebt = roundMoney(Object.values(balances.suppliers)
      .reduce((sum, value) => sum + Math.max(0, value), 0));
    balances.totalCustomerDebt = roundMoney(Object.values(balances.customers)
      .reduce((sum, value) => sum + Math.max(0, value), 0));
    return balances;
  }

  // فحص شكل حركة دفتر قبل كتابتها: رسالة عربية أو '' للصالح.
  // الخزينة بلا طرف؛ والمورّد/العميل باسم طرف إجباري.
  function ledgerMoveProblem(move) {
    const m = (move && typeof move === 'object') ? move : {};
    if (!LEDGER_KINDS.includes(m.kind)) return 'نوع حركة غير معروف';
    const amount = (typeof m.amount === 'number') ? m.amount : parseArabicNumber(m.amount);
    if (!(amount > 0)) return 'المبلغ يجب أن يكون رقمًا موجبًا';
    if (amount > 100000000) return 'المبلغ أكبر من الحد المسموح';
    if ((m.kind.startsWith('supplier-') || m.kind.startsWith('customer-'))
        && !String(m.partyName || '').trim()) return 'اكتب اسم الطرف (مورّد/عميل)';
    return '';
  }

  // بند 12 بقية: أطراف بنفس الاسم بمعرّفات صالحة للاختيار منها
  // في واجهة الدفتر، حتى يُحفظ partyId الصحيح بدل تركه فارغًا.
  // مورّد قديم نصي أو عميل بلا id/هاتف بلا معرّف فلا يُعرض.
  function ledgerPartyMatches(kind, partyName, suppliers, customers) {
    const name = String(partyName || '').trim();
    const isSupplier = String(kind || '').startsWith('supplier-');
    if (!name || (!isSupplier && !String(kind || '').startsWith('customer-'))) return [];
    return ((isSupplier ? suppliers : customers) || [])
      .filter(p => p && typeof p === 'object' && String(p.name || '').trim() === name)
      .map(p => {
        const id = String(p.id || (isSupplier ? '' : p.phone) || '').trim();
        const detail = String(p.phone || p.address || id).trim();
        return id ? { id, label: detail && detail !== name ? `${name} — ${detail}` : name } : null;
      })
      .filter(Boolean);
  }

  // ملخص «متابعة المحل» على الفون: حساب نقي من البيانات المحمّلة أصلًا في
  // state، بلا أي قراءة إضافية. الصلاحيات تُفرض هنا أيضًا كخط دفاع أخير:
  // المدير يرى كل ما حُمّل، وأي دور آخر لا يرى إلا مبيعاته وورديته هو،
  // ولا تُحسب له تنبيهات المخزون (شاشة المكونات للمدير فقط في الواجهة).
  // تنبيهات مخزون موحدة لكل الشاشات: صنف بوصفة يُقاس بحصصه المتاحة
  // من مكوناته لا بكميته هو (صفر غالبًا فكان يظهر «نافد» دائمًا)،
  // وخامة مخفية عن البيع لكنها مكون وصفة تدخل التنبيه، والمخفي
  // العادي لا يدخل. servings هي الرقم المعروض، وqty كمية المستند.
  function lowStockProducts(products) {
    const list = (Array.isArray(products) ? products : []).filter(product => product && !isDeletedFlag(product.deleted));
    const ingredientIds = new Set();
    list.forEach(product => {
      normalizeRecipe(product.recipe, product.id)
        .forEach(entry => ingredientIds.add(entry.productId));
    });
    return list
      .filter(product => isActiveFlag(product.active) || ingredientIds.has(String(product.id)))
      .map(product => ({
        id: product.id,
        name: String(product.name || ''),
        qty: parseArabicNumber(product.qty) || 0,
        servings: availableServings(product, list),
        hasRecipe: hasRecipe(product),
        minQty: parseArabicNumber(product.minQty) || 0,
        unit: String(product.unit || '')
      }))
      .filter(product => product.servings <= product.minQty)
      .sort((a, b) => (a.servings <= 0 ? 0 : 1) - (b.servings <= 0 ? 0 : 1)
        || (a.servings - a.minQty) - (b.servings - b.minQty)
        || a.name.localeCompare(b.name, 'ar'));
  }
  // الكميات الحالية للمخزون (مراجعة 2026-12-20: الشاشة كانت حركات
  // فقط فلا تُرى الكميات). صف لكل صنف غير محذوف بكل صيغ deleted
  // القديمة. المكون: مُشار إليه في وصفة صنف حي، أو type ingredient،
  // أو فئة خامات. صنف بوصفة يعرض حصصه المتاحة لا كميته (غالبًا صفر).
  // كمية/حد نصيان أو غائبان يُقرآن رقميًا أو صفرًا بلا كسر، والسالب
  // يظهر كما هو (negative) لا صفرًا — صفر كان يخفي عجزًا.
  function currentStockRows(products) {
    const list = (Array.isArray(products) ? products : [])
      .filter(product => product && !isDeletedFlag(product.deleted));
    const usedBy = new Map();
    list.forEach(product => {
      normalizeRecipe(product.recipe, product.id).forEach(entry => {
        usedBy.set(entry.productId, (usedBy.get(entry.productId) || 0) + 1);
      });
    });
    const statusRank = { out: 0, low: 1, ok: 2 };
    return list.map(product => {
      const recipe = hasRecipe(product);
      const qty = recipe
        ? availableServings(product, list)
        : roundQty(product.qty);
      const minQty = Math.max(0, legacyNum(product.minQty));
      const category = String(product.category || '').replace(/[-_]+/g, ' ');
      const usedByCount = usedBy.get(String(product.id)) || 0;
      return {
        id: product.id,
        name: String(product.name || ''),
        qty,
        negative: qty < 0,
        unit: recipe ? 'حصة' : String(product.unit || ''),
        minQty,
        status: qty <= 0 ? 'out' : (qty <= minQty ? 'low' : 'ok'),
        isIngredient: usedByCount > 0
          || String(product.type || '').trim().toLowerCase() === 'ingredient'
          || /خامات|خام|مكونات/.test(category),
        usedByCount,
        hasRecipe: recipe,
        hidden: !isActiveFlag(product.active)
      };
    }).sort((a, b) => statusRank[a.status] - statusRank[b.status]
      || a.name.localeCompare(b.name, 'ar'));
  }
  // ح-8: تاريخ نصي ISO («2026-12-15T10:00:00Z» من سجل قديم) كان
  // Number() عليه NaN فيرجع 0 فيسقط السجل من كل تقرير بصمت.
  // الرقمي (رقم أو نص رقمي) كما كان أولًا، ثم Date.parse للنص.
  function overviewTimestamp(value) {
    if (value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
    if (value && parseArabicNumber(value.seconds) !== null) return parseArabicNumber(value.seconds) * 1000;
    const numeric = parseArabicNumber(value);
    if (numeric !== null) return numeric || 0;
    if (typeof value === 'string') {
      const parsed = Date.parse(value.trim());
      if (Number.isFinite(parsed)) return parsed;
    }
    return 0;
  }
  // دفعة C م-6: وقت فتح الوردية بصيغه القديمة كلها — openedAt
  // أو date أو createdAt، رقمًا أو نصًا رقميًا أو ISO أو Timestamp.
  function shiftOpenedMs(shift) {
    if (!shift || typeof shift !== 'object') return 0;
    return overviewTimestamp(shift.openedAt) || overviewTimestamp(shift.date)
      || overviewTimestamp(shift.createdAt) || 0;
  }
  /* ================= ملخص المحل ================= */
  function storeOverviewSummary(input) {
    const data = input || {};
    const user = data.currentUser || {};
    const isAdmin = user.role === 'admin';
    const nowMs = Number(data.nowMs) || Date.now();
    // حدود «اليوم/أمس» بأيام القاهرة لا أيام الجهاز.
    const todayStart = cairoDayStartMs(nowMs);
    const tomorrowStart = cairoNextDayStartMs(nowMs);
    const yesterdayStart = cairoDayStartMs(todayStart - 3600 * 1000);
    const saleTime = sale => overviewTimestamp(sale && (sale.date || sale.createdAt));
    const visibleSales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && !isDeletedFlag(sale.deleted)
        && (isAdmin || String(sale.cashierId || '') === String(user.id || '')))
      .map(sale => ({ ...sale, _overviewTime: overviewTimestamp(sale.date || sale.createdAt) }))
      .sort((a, b) => b._overviewTime - a._overviewTime);
    const activeSales = visibleSales.filter(sale => isActiveSale(sale));
    const inRange = (sale, start, end) => sale._overviewTime >= start && sale._overviewTime < end;
    const todaySales = activeSales.filter(sale => inRange(sale, todayStart, tomorrowStart));
    const yesterdaySales = activeSales.filter(sale => inRange(sale, yesterdayStart, todayStart));
    const sumSales = list => list.reduce((sum, sale) => sum + legacyNum(sale.total), 0);
    const todayTotal = sumSales(todaySales);
    const yesterdayTotal = sumSales(yesterdaySales);

    const soldMap = new Map();
    todaySales.forEach(sale => {
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        const name = String((item && (item.name || item.nameSnapshot)) || '').trim();
        if (!name) return;
        const entry = soldMap.get(name) || { qty: 0, revenue: 0 };
        const qty = legacyNum(item.qty);
        entry.qty += qty;
        // سعر قديم نصي/مفقود لا يكسر الإيراد: يُحسب صفرًا أو بقيمته.
        entry.revenue += qty * legacyNum(item.price ?? item.unitPrice)
          - legacyNum(item.discount ?? item.lineDiscount);
        soldMap.set(name, entry);
      });
    });
    const topItems = [...soldMap.entries()]
      .map(([name, entry]) => ({ name, qty: entry.qty, revenue: roundMoney(entry.revenue) }))
      .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ar'))
      .slice(0, 5);
    // أقل صنف مبيعًا اليوم (من الأصناف اللي اتباعت فعلًا فقط): أقل كمية،
    // والتعادل يُحسم بالاسم ليبقى ثابتًا. بلا مبيعات اليوم = لا صنف.
    const worstItem = [...soldMap.entries()]
      .map(([name, entry]) => ({ name, qty: entry.qty, revenue: roundMoney(entry.revenue) }))
      .sort((a, b) => a.qty - b.qty || a.name.localeCompare(b.name, 'ar'))[0] || null;

    const openShifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && !isDeletedFlag(shift.deleted) && shift.status === 'open'
        && (isAdmin || String(shift.openedById || '') === String(user.id || '')))
      .sort((a, b) => overviewTimestamp(b.openedAt) - overviewTimestamp(a.openedAt));
    const openShift = openShifts[0] || null;
    const shiftCash = openShift
      // دفعة 3 (18): مرتجع أمس يمرَّر هنا — بلا قيود كان المتوقع
      // يتجاهلها فيتجاهلها ملخص اليوم أيضًا.
      ? shiftCashSummary(openShift, visibleSales, data.expenses, nowMs, data.shifts, data.returnAdjustments)
      : null;

    const kitchenStatuses = ['new', 'preparing', 'ready'];
    const kitchenPending = visibleSales
      .filter(sale => isActiveSale(sale) && kitchenStatuses.includes(sale.kitchenStatus))
      .sort((a, b) => a._overviewTime - b._overviewTime);
    const kitchenCounts = { new: 0, preparing: 0, ready: 0 };
    kitchenPending.forEach(sale => { kitchenCounts[sale.kitchenStatus] += 1; });
    const oldestKitchen = kitchenPending[0] || null;

    const lowStock = isAdmin ? lowStockProducts(data.products) : [];

    // ح-8: سجلات بلا تاريخ قابل للتحويل لا تُسقط بصمت من ملخص اليوم —
    // تُعدّ هنا وتُعلَّم جزئيًا؛ أرقام اليوم نفسها لا تضمّها لأنها بلا يوم.
    const undatedSales = visibleSales.filter(sale => sale._overviewTime <= 0);
    const undatedExpenses = (Array.isArray(data.expenses) ? data.expenses : [])
      .filter(expense => expense && !isDeletedFlag(expense.deleted)
        && overviewTimestamp(expense.date) <= 0);
    // دفعة C م-6: وردية بلا تاريخ تُعدّ هنا أيضًا، فلا تكذب
    // شارة «بيانات جزئية» بأن الملخص كامل وهي مستبعدة منه.
    const undatedShifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && !isDeletedFlag(shift.deleted) && shiftOpenedMs(shift) <= 0);
    const undated = {
      shiftsCount: undatedShifts.length,
      salesCount: undatedSales.length,
      salesTotal: roundMoney(undatedSales.filter(sale => !normalizeReturnedFlag(sale))
        .reduce((sum, sale) => sum + legacyNum(sale.total), 0)),
      salesReturnsCount: undatedSales.filter(sale => normalizeReturnedFlag(sale)).length,
      expensesCount: undatedExpenses.length,
      expensesTotal: roundMoney(undatedExpenses.reduce((sum, expense) => {
        const amount = expenseAmount(expense.amount);
        return sum + (amount !== null ? amount : 0);
      }, 0)),
      totalCount: undatedSales.length + undatedExpenses.length + undatedShifts.length
    };

    return {
      isAdmin,
      partial: undated.totalCount > 0,
      undated,
      today: {
        total: todayTotal,
        count: todaySales.length,
        average: todaySales.length ? todayTotal / todaySales.length : 0,
        yesterdayTotal,
        yesterdayCount: yesterdaySales.length,
        changePercent: yesterdayTotal > 0 ? ((todayTotal - yesterdayTotal) / yesterdayTotal) * 100 : null
      },
      shift: openShift ? {
        ...openShift,
        openedAtMs: overviewTimestamp(openShift.openedAt),
        // مبيعات الوردية حيًا من فواتيرها لا من عدّادات مخزنة قديمة
        // قد تبقى صفرًا في الوضع المحلي أو خاطئة النوع.
        salesCount: visibleSales.filter(sale => !normalizeReturnedFlag(sale) && sale.shiftId != null
          && String(sale.shiftId) === String(openShift.id ?? '')).length,
        salesTotal: roundMoney(visibleSales
          .filter(sale => !normalizeReturnedFlag(sale) && sale.shiftId != null
            && String(sale.shiftId) === String(openShift.id ?? ''))
          .reduce((sum, sale) => sum + legacyNum(sale.total), 0)),
        expectedCash: shiftCash.expectedCash,
        cashSales: shiftCash.cashSales,
        shiftExpenses: shiftCash.shiftExpenses,
        // دفعة 3 (18): مردود وردية أخرى يظهر في الملخص لا في
        // المتوقع فقط — وإلا اختفى المال المُرجع من الشاشة.
        cashReturnsOtherShift: shiftCash.cashReturnsOtherShift,
        openShiftCount: openShifts.length
      } : null,
      kitchen: {
        counts: kitchenCounts,
        total: kitchenPending.length,
        oldest: oldestKitchen ? {
          id: oldestKitchen.id,
          invoiceNo: oldestKitchen.invoiceNo,
          status: oldestKitchen.kitchenStatus || 'new',
          date: oldestKitchen._overviewTime,
          waitMinutes: Math.max(0, Math.floor((nowMs - oldestKitchen._overviewTime) / 60000))
        } : null
      },
      lowStock,
      topItems,
      worstItem,
      latestSales: visibleSales.slice(0, 5).map(sale => ({
        id: sale.id,
        invoiceNo: sale.invoiceNo,
        date: sale._overviewTime,
        total: legacyNum(sale.total),
        paymentMethod: paymentLabel(sale),
        returned: normalizeReturnedFlag(sale)
      }))
    };
  }

  /* ===== تقرير المحل الدوري والملخص الشهري وتحليل المنيو =====
     حساب نقي واحد من البيانات المحمّلة أصلًا في state (نافذة 90 يومًا
     وسقف حماية الحصة) — الشاشة والشيت يقرآن نفس الكائن فلا تختلف
     أرقامهما أبدًا. الفترة [startMs, endMs) والمقارنة بالفترة السابقة
     المماثلة (أو نطاق سابق صريح للملخص الشهري). الجزئية (قصّ السقف)
     يقررها المستدعي من salesHistoryCompleteFromMs ويعلّمها بوضوح. */
  // يوم العمل بتوقيت القاهرة (Africa/Cairo) لا بتوقيت الجهاز
  // (المرحلة 3-1): جهاز في أمريكا بعد منتصف الليل يرى «اليوم»
  // مختلفًا عن يوم المحل في مصر، فتدخل مبيعات بعد منتصف ليل
  // القاهرة في يوم الجهاز الخطأ. Intl بمنطقة صريحة — لا يعتمد
  // على TZ الجهاز ولا على DST. en-CA تعطي YYYY-MM-DD مباشرة.
  const CAIRO_TIME_ZONE = 'Africa/Cairo';
  let cairoDateFormatter = null;
  /* ================= توقيت القاهرة ================= */
  function cairoFormatter() {
    if (!cairoDateFormatter) {
      cairoDateFormatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: CAIRO_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit'
      });
    }
    return cairoDateFormatter;
  }
  function cairoDateKey(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return '';
    try {
      return cairoFormatter().format(new Date(value));
    } catch (_) {
      return '';
    }
  }
  function cairoDayStartMs(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return 0;
    const key = cairoDateKey(value);
    if (!key) return 0;
    const [year, month, day] = key.split('-').map(Number);
    // منتصف ليل القاهرة = UTC ذلك اليوم ناقص الإزاحة (+2/+3).
    // تخمين ثم تصحيح بخطوات ساعة حتى يطابق مفتاح اليوم (DST).
    let guess = Date.UTC(year, month - 1, day, 0, 0, 0) - 3 * 3600 * 1000;
    while (cairoDateKey(guess) !== key) guess += 3600 * 1000;
    return guess;
  }
  function cairoNextDayStartMs(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value <= 0) return 0;
    // +36 ساعة تقع حتمًا في اليوم التالي (اليوم 23/24/25 ساعة).
    return cairoDayStartMs(cairoDayStartMs(value) + 36 * 3600 * 1000);
  }
  // ت-15: بداية اليوم التقويمي التالي بيوم القاهرة لا +24 ساعة
  // ثابتة تزحزح الحد ساعة حول DST (يوم 23/25 ساعة).
  function nextCalendarDayMs(ms) {
    return cairoNextDayStartMs(ms);
  }
  function reportDayStart(ms) {
    return cairoDayStartMs(ms);
  }
  function reportDateKey(ms) {
    return cairoDateKey(ms);
  }
  // نطاق شهر منتهٍ: monthsAgo=1 الشهر الماضي كاملًا، 2 الذي قبله...
  // حدوده أيام القاهرة لا أيام الجهاز.
  function monthSummaryRange(nowMs, monthsAgo) {
    const now = Number(nowMs) || Date.now();
    const back = Math.max(1, Math.floor(Number(monthsAgo) || 1));
    const key = cairoDateKey(now);
    const [year, month] = key ? key.split('-').map(Number) : [1970, 1];
    // ظهر UTC يقع حتمًا في اليوم نفسه بالقاهرة (14:00/15:00).
    const start = cairoDayStartMs(Date.UTC(year, month - 1 - back, 1, 12, 0, 0));
    const end = cairoDayStartMs(Date.UTC(year, month - back, 1, 12, 0, 0));
    return {
      startMs: start,
      endMs: end,
      key: cairoDateKey(start).slice(0, 7),
      days: Math.round((end - start) / 86400000)
    };
  }
  /* ================= تقرير الفترة ================= */
  // دفعة 5 (ح-1/ح-2/م-1): كشف تدقيق دوري بلا تغيير قواعد — القواعد
  // لا تقارن سعر السطر بسعر المنتج ولا تفحص مجموع سلة فوق 12 صنفًا
  // ولا تربط كمية خصم المخزون (حد Spark موثّق: قراءة لكل صنف تتجاوز
  // حد الوصولات). يقارن أسعار أسطر فواتير الفترة بسعر المنيو الحالي
  // (currentSaleLinePrice: حجم+إضافات، null = لا يُحكم عليه)، ويعيد
  // حساب مجموع سلة فوق 12 صنفًا مقابل الفرعي، ويقارن حركات مخزون
  // البيع (source 'sale') بخصومات أسطر فواتيرها. دالة نقية تُعرض
  // للمدير في التقرير الدوري — انحراف السعر قد يكون تغيّر سعر شرعي
  // بعد البيع، فيُعرض كقائمة مراجعة لا كإدانة.
  function buildSalesAudit(input) {
    const data = input || {};
    const startMs = Number(data.startMs) || 0;
    const endMs = Number(data.endMs) || 0;
    const byId = new Map((Array.isArray(data.products) ? data.products : [])
      .filter(p => p && p.id !== undefined && p.id !== null)
      .map(p => [String(p.id), p]));
    const sales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && !isDeletedFlag(sale.deleted) && !normalizeReturnedFlag(sale))
      .filter(sale => {
        const at = overviewTimestamp(sale.date || sale.createdAt);
        if (at <= 0) return false;
        if (startMs > 0 && at < startMs) return false;
        if (endMs > 0 && at >= endMs) return false;
        return true;
      });
    const priceDeviations = [];
    const overTwelve = [];
    const stockMismatches = [];
    let skippedNoMenu = 0, skippedUnpriceable = 0;
    const movesLoaded = data.movesLoaded === true;
    const movesBySale = new Map();
    if (movesLoaded) {
      (Array.isArray(data.moves) ? data.moves : []).forEach(move => {
        if (!move || move.source !== 'sale' || !move.saleId || !move.productId) return;
        const qty = parseArabicNumber(move.qty);
        if (qty === null) return;
        const key = String(move.saleId);
        if (!movesBySale.has(key)) movesBySale.set(key, new Map());
        const perProduct = movesBySale.get(key);
        perProduct.set(String(move.productId), roundQty((perProduct.get(String(move.productId)) || 0) + qty));
      });
    }
    for (const sale of sales) {
      const label = sale.invoiceNo ?? sale.id ?? null;
      const items = Array.isArray(sale.items) ? sale.items : [];
      // ح-1: سعر السطر دون سعر المنيو الحالي (بيع مخفّض/مجاني).
      for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        const product = byId.get(String(item.productId || ''));
        if (!product) { skippedNoMenu += 1; continue; }
        const menuPrice = currentSaleLinePrice(item, product);
        if (menuPrice === null) { skippedUnpriceable += 1; continue; }
        const stored = parseArabicNumber(item.price ?? item.unitPrice);
        if (stored === null) continue;
        if (stored + 0.011 < menuPrice) {
          priceDeviations.push({ invoiceNo: label, productId: String(item.productId || ''),
            name: String(item.baseName || item.name || item.nameSnapshot || product.name || ''),
            menuPrice: roundMoney(menuPrice), linePrice: roundMoney(stored),
            qty: legacyNum(item.qty) });
        }
      }
      // ح-2: سلة فوق 12 صنفًا — مجموع أسطرها مقابل الفرعي المخزّن.
      if (items.length > 12) {
        const itemsSum = roundMoney(items.reduce((sum, item) => {
          if (!item || typeof item !== 'object') return sum;
          return sum + Math.max(0, legacyNum(item.price ?? item.unitPrice) * legacyNum(item.qty) - legacyNum(item.discount ?? item.lineDiscount));
        }, 0));
        const subtotal = parseArabicNumber(sale.subtotal);
        if (subtotal !== null && Math.abs(itemsSum - roundMoney(subtotal)) > 0.011) {
          overTwelve.push({ invoiceNo: label, items: items.length, itemsSum, subtotal: roundMoney(subtotal) });
        }
      }
      // م-1: حركات مخزون البيع مقابل خصومات أسطرها.
      if (movesLoaded) {
        const expected = new Map();
        for (const item of items) {
          if (!item || typeof item !== 'object') continue;
          const qty = parseArabicNumber(item.qty);
          if (qty === null || !(qty > 0)) continue;
          const recipe = normalizeRecipe(item.recipe);
          if (recipe.length) {
            recipeDeductions([{ qty, recipe, factor: item.factor }]).forEach(d =>
              expected.set(d.productId, roundQty((expected.get(d.productId) || 0) + d.qty)));
          } else {
            const factor = parseArabicNumber(item.factor);
            const f = factor !== null && factor > 0 ? factor : 1;
            expected.set(String(item.productId), roundQty((expected.get(String(item.productId)) || 0) + qty * f));
          }
        }
        const moved = movesBySale.get(String(sale.id || '')) || new Map();
        const productIds = new Set([...expected.keys(), ...moved.keys()]);
        for (const productId of productIds) {
          const exp = expected.get(productId) || 0;
          const got = moved.get(productId) || 0;
          if (Math.abs(roundQty(exp - got)) > 0.000001) {
            const product = byId.get(productId);
            stockMismatches.push({ invoiceNo: label, productId,
              name: String(product ? (product.name || '') : ''),
              expected: roundQty(exp), moved: roundQty(got) });
          }
        }
      }
    }
    // م-3: مجاميع وردية مغلقة مقابل إعادة حسابها من الفواتير —
    // كشف تدقيق لا قواعد (حد الوصولات يمنع فرضها خادميًا).
    // تُفحص وردية مغلقة فتحت داخل الفترة وبعد اكتمال النافذة
    // فقط، فمبيعاتها كلها محمّلة؛ وردية قبل الاكتمال أو مفتوحة
    // أو بلا مجاميع مخزنة لا يُحكم عليها (بلا إيجاب كاذب).
    const shiftTotalMismatches = [];
    const historyCompleteFromMs = Number(data.salesHistoryCompleteFromMs) || 0;
    if (historyCompleteFromMs > 0 && Array.isArray(data.shifts)) {
      const expensesCompleteFromMs = data.expensesHistoryCompleteFromMs;
      const allSales = (Array.isArray(data.sales) ? data.sales : [])
        .filter(sale => sale && !isDeletedFlag(sale.deleted) && !normalizeReturnedFlag(sale));
      for (const shift of data.shifts) {
        if (!shift || shift.status !== 'closed') continue;
        const openedAt = shiftOpenedMs(shift);
        if (!openedAt || openedAt < startMs || openedAt >= endMs || openedAt < historyCompleteFromMs) continue;
        if (shift.cashSales == null && shift.totalSales == null && shift.salesCount == null && shift.expectedCash == null) continue;
        const summary = shiftCloseSummary(shift, allSales, data.expenses, 0, endMs || Date.now(),
          data.shifts, data.returnAdjustments, data.returnAdjustmentsTruncated);
        const expensesComplete = expensesCompleteFromMs !== null && expensesCompleteFromMs !== undefined
          && Number(expensesCompleteFromMs) <= openedAt;
        const fieldChecks = [
          ['cashSales', shift.cashSales, summary.cashSales],
          ['totalSales', shift.totalSales, summary.salesTotal],
          ['salesCount', shift.salesCount, summary.invoiceCount]
        ];
        if (expensesComplete) fieldChecks.push(['expectedCash', shift.expectedCash, summary.expectedCash]);
        for (const [field, rawStored, computed] of fieldChecks) {
          if (rawStored === undefined || rawStored === null || String(rawStored).trim() === '') continue;
          const stored = roundMoney(legacyNum(rawStored));
          if (Math.abs(stored - roundMoney(computed)) > 0.011) {
            shiftTotalMismatches.push({
              shiftNo: shift.shiftNo ?? shift.id ?? null, field,
              stored, computed: roundMoney(computed)
            });
          }
        }
      }
    }
    // خطوة 7 (بنود 3/4/13): كشف لا منع — القواعد لا تفرض اكتمال
    // معاملة البيع (فاتورة بلا وردية/مخزون/تدقيق عبر API ممكنة،
    // حد Spark موثق) فالتقرير الدوري يعلّم: حركة مخزون بيع/استرجاع
    // يتيمة (فاتورتها غير موجودة في المحمّل) أو شاذة الاتجاه/الكمية،
    // وفاتورة فترة بلا وردية أو بلا أصناف. قيود ضد الإيجاب الكاذب:
    // اليتيمة تُحكم فقط إن اكتمل تاريخ مبيعات الفترة (وإلا غياب
    // الفاتورة نقص تحميل)، والحركة خارج الفترة أو بلا تاريخ/مصدر
    // صريح (قديمة) لا تُحكم، وفاتورة بلا وردية قد تكون قديمة قبل
    // نظام الورديات — قائمة مراجعة لا إدانة. قيد التدقيق نفسه لا
    // يُفحص هنا: سجل التدقيق غير محمّل في الحالة (قراءته عند الطلب
    // فقط) ففحصه يحتاج تحميلًا صريحًا — موثق في docs/SECURITY-LIMITS.md.
    const orphanMoves = [];
    const incompleteSales = [];
    for (const sale of sales) {
      const reasons = [];
      if (sale.shiftId === null || sale.shiftId === undefined
        || String(sale.shiftId).trim() === '') reasons.push('بلا وردية');
      if (!Array.isArray(sale.items) || sale.items.length === 0) reasons.push('بلا أصناف');
      if (reasons.length) {
        incompleteSales.push({ invoiceNo: sale.invoiceNo ?? sale.id ?? null, reasons });
      }
    }
    const orphanChecked = movesLoaded && historyCompleteFromMs > 0
      && (startMs === 0 || historyCompleteFromMs <= startMs);
    if (movesLoaded) {
      const allSaleIds = new Set((Array.isArray(data.sales) ? data.sales : [])
        .filter(sale => sale && sale.id !== undefined && sale.id !== null)
        .map(sale => String(sale.id)));
      for (const move of (Array.isArray(data.moves) ? data.moves : [])) {
        if (!move || (move.source !== 'sale' && move.source !== 'return')) continue;
        const at = overviewTimestamp(move.createdAt || move.date);
        if (at <= 0) continue;
        if (startMs > 0 && at < startMs) continue;
        if (endMs > 0 && at >= endMs) continue;
        const qty = parseArabicNumber(move.qty);
        const reasons = [];
        if (qty === null || !(qty > 0)) reasons.push('كمية غير صالحة');
        if (move.type && move.type !== (move.source === 'sale' ? 'out' : 'in')) {
          reasons.push('اتجاه معاكس للمصدر');
        }
        if (!move.saleId) reasons.push('بلا فاتورة مربوطة');
        else if (orphanChecked && !allSaleIds.has(String(move.saleId))) {
          reasons.push('فاتورتها غير موجودة');
        }
        if (reasons.length) {
          orphanMoves.push({ moveId: move.id ?? null, saleId: move.saleId || '',
            productId: String(move.productId || ''),
            name: String(move.productName || ''), qty, reasons });
        }
      }
    }
    return {
      checkedSales: sales.length,
      priceDeviations, overTwelve, stockMismatches,
      shiftTotalMismatches, orphanMoves, incompleteSales,
      skippedNoMenu, skippedUnpriceable,
      movesChecked: movesLoaded, orphanChecked,
      total: priceDeviations.length + overTwelve.length + stockMismatches.length
        + shiftTotalMismatches.length + orphanMoves.length + incompleteSales.length
    };
  }

  function storePeriodReport(input) {
    const data = input || {};
    const startMs = Number(data.startMs) || 0;
    const endMs = Number(data.endMs) || 0;
    const previousEndMs = Number(data.previousEndMs) || startMs;
    const previousStartMs = Number(data.previousStartMs) || (startMs - (endMs - startMs));
    const saleTime = sale => overviewTimestamp(sale && (sale.date || sale.createdAt));
    // محذوفة ناعمًا: تُستبعد من كل أرقام التقرير (كانت تُحسب إيرادًا
    // لأن المرشحات تفحص returned وحدها) وتُعلن بعدّها ومبلغها أدناه.
    const deletedSales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && isDeletedFlag(sale.deleted));
    const deletedSalesInfo = {
      count: deletedSales.length,
      total: roundMoney(deletedSales.reduce((sum, sale) => sum + (legacyNum(sale.total)), 0))
    };
    const allSales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && !isDeletedFlag(sale.deleted))
      .map(sale => ({ ...sale, _reportTime: overviewTimestamp(sale.date || sale.createdAt) }));
    const invalidExpenses = [];
    const allExpenses = (Array.isArray(data.expenses) ? data.expenses : [])
      .filter(expense => expense && !isDeletedFlag(expense.deleted))
      .map(expense => {
        const normalized = normalizeExpenseRecord(expense);
        // سالب/غير مقروء: لا يدخل أي مجموع ويُعلن في invalidExpenses
        // بدل تشويه المصاريف بصمت؛ والعربي يُقرأ بقيمته.
        if (!normalized.valid) {
          invalidExpenses.push({
            id: expense.id ?? null,
            category: normalized.category,
            rawAmount: expense.amount ?? null
          });
        }
        return { ...normalized, _reportTime: overviewTimestamp(expense.date) };
      });
    const inPeriod = (time, from, to) => time >= from && time < to;

    // تمريرة واحدة على المبيعات والمصاريف بدل مرشحات وتجميعات متكررة:
    // عند 3000 فاتورة محمّلة كان الحساب يمر على القائمة نحو عشر مرات.
    // ترتيب الجمع نفسه كما كان، فالأرقام مطابقة تمامًا.
    function totalsFor(from, to) {
      let revenue = 0, margin = 0, invoiceCount = 0, unknownCostItems = 0;
      let returnsCount = 0, returnsTotal = 0, discountTotal = 0, taxTotal = 0;
      // لقطة تكلفة وقت البيع تتقدم على تكلفة اليوم (المرحلة 3-3):
      // فاتورة قديمة بلقطة لا يتغير هامشها إن تغيّرت التكلفة بعدها.
      // بلا لقطة وبلا تكلفة معروفة يُعلَّم السطر تقديريًا في التقرير.
      const costKnown = (item, snapLines) => {
        // دفعة 5 (C6): سطر لقطة بلا تكلفة رقمية (عربية غير مقروءة
        // مثلًا) غير معروف — وجود productId وحده كان يخفي التقدير.
        if (snapLines && snapLines.some(line => line.productId === String(item.productId || '')
          && Number.isFinite(parseArabicNumber(line.unitCost)))) return true;
        if (item.buyPrice !== undefined && item.buyPrice !== null && item.buyPrice !== '') return true;
        if (Array.isArray(item.recipe) && item.recipe.length) {
          return normalizeRecipe(item.recipe)
            .every(entry => costValueOf(data.productCosts, entry.productId) > 0);
        }
        return costValueOf(data.productCosts, item.productId) > 0;
      };
      // خريطة لقطات التكلفة: saleId ← سطور اللقطة بترتيب الفاتورة.
      // دفعة 3 (16): الخريطة القديمة (productId ← unitCost) كانت
      // تنهار حجمي صنف واحد بتكلفتين مختلفتين في واحدة (الأخيرة
      // تفوز) — السطر يُطابَق بفهرسه أولًا، وبـ productId احتياطًا
      // للقطات أُعيد ترتيب سطورها.
      const costSnapshotBySale = new Map();
      (Array.isArray(data.saleCosts) ? data.saleCosts : []).forEach(entry => {
        if (!entry || typeof entry !== 'object' || entry.saleId === undefined) return;
        // دفعة 5 (C6): تكلفة عربية '١٢' تُقرأ 12 لا NaN؛ وبلا تكلفة
        // رقمية يُسقط السطر من الخريطة فيُعلَّم تقديريًا.
        const lines = (Array.isArray(entry.lines) ? entry.lines : [])
          .filter(line => line && line.productId !== undefined && parseArabicNumber(line.unitCost) !== null)
          .map(line => ({ productId: String(line.productId), unitCost: parseArabicNumber(line.unitCost) }));
        costSnapshotBySale.set(String(entry.saleId), lines);
      });
      let deliveryFees = 0, deliveryCount = 0, loyaltyDiscountTotal = 0;
      for (const sale of allSales) {
        // ح-8: بلا تاريخ قابل للتحويل لا ينتمي لأي فترة — يُستبعد من
        // مجاميع الفترة هنا ويُعرض في قسم «بلا تاريخ» أسفل التقرير.
        if (sale._reportTime <= 0) continue;
        if (!inPeriod(sale._reportTime, from, to)) continue;
        if (normalizeReturnedFlag(sale)) {
          returnsCount += 1;
          returnsTotal += legacyNum(sale.total);
          continue;
        }
        invoiceCount += 1;
        revenue += legacyNum(sale.total);
        taxTotal += legacyNum(sale.tax);
        let itemsMargin = 0, itemsDiscount = 0;
        const snapLines = costSnapshotBySale.get(String(sale.id || ''));
        const saleItems = Array.isArray(sale.items) ? sale.items : [];
        for (let lineIndex = 0; lineIndex < saleItems.length; lineIndex += 1) {
          const item = saleItems[lineIndex];
          if (!item || typeof item !== 'object') continue;
          const lineDiscount = legacyNum(item.discount ?? item.lineDiscount);
          // التكلفة: لقطة قديمة إن وُجدت، وإلا من مجموعة المدير
          // السرية (وصفة السطر أو buyPrice) — فاتورة الكاشير
          // الجديدة لا تحمل أي تكلفة أصلًا.
          const snapCost = snapshotLineCost(snapLines, item, lineIndex);
          itemsMargin += ((legacyNum(item.price ?? item.unitPrice))
            - saleItemUnitCost(item, data.productCosts, snapCost))
            * (legacyNum(item.qty)) - lineDiscount;
          itemsDiscount += lineDiscount;
          // هامش بلا تكلفة معروفة مضخّم بصمت؛ يُعدّ ويُعلَّم في
          // الشاشة والشيت بدل تقديمه كرقم مؤكد.
          if (!costKnown(item, snapLines)) unknownCostItems += 1;
        }
        // الهامش: خصم نقاط تاريخي تكلفة على المحل، ورسوم التوصيل إيراد بلا
        // تكلفة صنف (أجر التوصيل مصروف منفصل إن وُجد).
        margin += itemsMargin - (legacyNum(sale.discount))
          - (legacyNum(sale.loyaltyDiscount)) + (legacyNum(sale.deliveryFee));
        discountTotal += (legacyNum(sale.discount)) + itemsDiscount;
        deliveryFees += legacyNum(sale.deliveryFee);
        if (isDeliverySale(sale)) deliveryCount += 1;
        loyaltyDiscountTotal += legacyNum(sale.loyaltyDiscount);
      }
      let expensesTotal = 0;
      for (const expense of allExpenses) {
        if (!expense.valid) continue; // سالب/غير مقروء — يُعلن في invalidExpenses لا في المجموع
        if (expense._reportTime <= 0) continue; // ح-8: بلا تاريخ — قسمه الخاص لا الفترة
        if (inPeriod(expense._reportTime, from, to)) expensesTotal += expense.amount || 0;
      }
      // تقريب مالي عند المصدر: الشاشة تنسّق فلا يظهر غبار الفاصلة
      // العائمة (0.30000000000000004)، لكن الشيت يأخذ الرقم الخام.
      return {
        revenue: roundMoney(revenue),
        expenses: roundMoney(expensesTotal),
        net: roundMoney(revenue - expensesTotal),
        margin: roundMoney(margin),
        netProfit: roundMoney(margin - expensesTotal),
        invoiceCount,
        averageInvoice: invoiceCount ? roundMoney(revenue / invoiceCount) : 0,
        unknownCostItems,
        returnsCount,
        returnsTotal: roundMoney(returnsTotal),
        discountTotal: roundMoney(discountTotal),
        taxTotal: roundMoney(taxTotal),
        deliveryFees: roundMoney(deliveryFees),
        deliveryCount,
        loyaltyDiscountTotal: roundMoney(loyaltyDiscountTotal)
      };
    }

    const totals = totalsFor(startMs, endMs);
    const previous = totalsFor(previousStartMs, previousEndMs);
    const changePercent = (current, before) => before > 0 ? ((current - before) / before) * 100 : null;
    const comparison = {
      previousStartMs,
      previousEndMs,
      previous,
      revenueChangePercent: changePercent(totals.revenue, previous.revenue),
      expensesChangePercent: changePercent(totals.expenses, previous.expenses),
      netChangePercent: changePercent(totals.net, previous.net),
      invoiceChangePercent: changePercent(totals.invoiceCount, previous.invoiceCount)
    };

    const periodSales = allSales.filter(sale => sale._reportTime > 0 && inPeriod(sale._reportTime, startMs, endMs));
    const activeSales = periodSales.filter(sale => isActiveSale(sale));
    // مصروفات صالحة فقط في الفترة؛ السالبة/غير المقروءة في
    // invalidExpenses أدناه لا في أي رقم هنا.
    const validExpenses = allExpenses.filter(expense => expense.valid);
    const periodExpenses = validExpenses
      .filter(expense => expense._reportTime > 0 && inPeriod(expense._reportTime, startMs, endMs))
      .sort((a, b) => b._reportTime - a._reportTime);

    // ح-8: قسم «بلا تاريخ» — سجلات محمّلة بلا تاريخ قابل للتحويل:
    // لا تدخل أي رقم في الفترة، لكنها تُعرض بعدّها ومبالغها وقائمتها
    // بدل اختفائها بصمت. المرتجعة تُعدّ وحدها ولا تدخل إجمالي البيع.
    const undatedSales = allSales.filter(sale => sale._reportTime <= 0);
    const undatedExpenses = validExpenses.filter(expense => expense._reportTime <= 0);
    const undatedReturnAdjustments = (Array.isArray(data.returnAdjustments) ? data.returnAdjustments : [])
      .filter(adj => adj && overviewTimestamp(adj.createdAt || adj.date) <= 0);
    const undatedShiftsRaw = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && !isDeletedFlag(shift.deleted)
        && shiftOpenedMs(shift) <= 0);
    const undated = {
      sales: {
        count: undatedSales.length,
        total: roundMoney(undatedSales.filter(sale => !normalizeReturnedFlag(sale))
          .reduce((sum, sale) => sum + (legacyNum(sale.total)), 0)),
        returnsCount: undatedSales.filter(sale => normalizeReturnedFlag(sale)).length,
        returnsTotal: roundMoney(undatedSales.filter(sale => normalizeReturnedFlag(sale))
          .reduce((sum, sale) => sum + (legacyNum(sale.total)), 0)),
        items: undatedSales.map(sale => ({
          id: sale.id ?? null,
          invoiceNo: sale.invoiceNo ?? null,
          total: roundMoney(legacyNum(sale.total)),
          returned: normalizeReturnedFlag(sale),
          rawDate: String(sale.date ?? sale.createdAt ?? '')
        }))
      },
      expenses: {
        count: undatedExpenses.length,
        total: roundMoney(undatedExpenses.reduce((sum, expense) => sum + (legacyNum(expense.amount)), 0)),
        items: undatedExpenses.map(expense => ({
          id: expense.id ?? null,
          category: String(expense.category || 'أخرى'),
          note: String(expense.note || ''),
          amount: roundMoney(legacyNum(expense.amount)),
          rawDate: String(expense.date ?? '')
        }))
      },
      shifts: {
        count: undatedShiftsRaw.length,
        items: undatedShiftsRaw.map(shift => ({
          id: shift.id ?? null,
          shiftNo: shift.shiftNo ?? null,
          status: shift.status === 'open' ? 'open' : 'closed',
          openedByName: String(shift.openedByName || '')
        }))
      },
      returnAdjustments: {
        count: undatedReturnAdjustments.length,
        total: roundMoney(undatedReturnAdjustments.reduce((sum, adj) => sum + (legacyNum(adj.total)), 0))
      },
      totalCount: undatedSales.length + undatedExpenses.length
        + undatedShiftsRaw.length + undatedReturnAdjustments.length
    };
    const undatedPartial = undated.totalCount > 0;

    // كل جزء يُنسب لطريقته: فاتورة مقسّمة 60 نقدي + 40 بطاقة تظهر
    // في الطريقتين بمبلغيها، وعددها يُحسب في كل طريقة لمستها.
    const paymentMap = new Map();
    activeSales.forEach(sale => {
      paymentPartsOf(sale).forEach(part => {
        const entry = paymentMap.get(part.method) || { method: part.method, count: 0, total: 0 };
        entry.count += 1;
        entry.total = roundMoney(entry.total + part.amount);
        paymentMap.set(part.method, entry);
      });
    });
    const payments = [...paymentMap.values()]
      .map(entry => ({ ...entry, share: totals.revenue > 0 ? (entry.total / totals.revenue) * 100 : 0 }))
      .sort((a, b) => b.total - a.total);

    const expenseCategoryMap = new Map();
    periodExpenses.forEach(expense => {
      const category = expenseCategory(expense.category);
      const entry = expenseCategoryMap.get(category) || { category, count: 0, total: 0 };
      entry.count += 1;
      entry.total += expense.amount || 0;
      expenseCategoryMap.set(category, entry);
    });
    const expensesByCategory = [...expenseCategoryMap.values()]
      .map(entry => ({ ...entry, total: roundMoney(entry.total) }))
      .sort((a, b) => b.total - a.total);

    // تفصيل كل يوم تقويمي في الفترة، حتى الأيام الصفرية، حتى يقرأ
    // المدير إيقاع المحل يومًا بيوم لا المجموع فقط. التجميع في تمريرة
    // واحدة بمفتاح بداية اليوم بدل ترشيح كل المبيعات لكل يوم
    // (60 يومًا × 3000 فاتورة كانت 180 ألف مقارنة).
    const dailyBuckets = new Map();
    const bucketFor = time => {
      const key = reportDayStart(time);
      let bucket = dailyBuckets.get(key);
      if (!bucket) {
        bucket = { revenue: 0, expenses: 0, invoiceCount: 0, returnsCount: 0 };
        dailyBuckets.set(key, bucket);
      }
      return bucket;
    };
    for (const sale of periodSales) {
      const bucket = bucketFor(sale._reportTime);
      if (normalizeReturnedFlag(sale)) bucket.returnsCount += 1;
      else { bucket.revenue += legacyNum(sale.total); bucket.invoiceCount += 1; }
    }
    for (const expense of periodExpenses) {
      bucketFor(expense._reportTime).expenses += legacyNum(expense.amount);
    }
    const daily = [];
    // دفعة 3 (14/16): بداية بلا تاريخ (startMs=0 لنطاق «كل
    // الفترات») كانت reportDayStart=0 وnextCalendarDayMs(0)=0
    // فيدور التقرير للأبد ويعلّق التطبيق. تُقصر الأيام على أول
    // بيانات فعلية، وحارس يقطع أي تقدم صفر.
    let dayMs = reportDayStart(startMs);
    if (dayMs <= 0) {
      const firstMs = Math.min(
        ...allSales.map(sale => sale._reportTime).filter(t => t > 0),
        ...allExpenses.map(expense => expense._reportTime).filter(t => t > 0),
        endMs);
      dayMs = reportDayStart(firstMs > 0 ? firstMs : endMs);
    }
    for (; dayMs < endMs;) {
      const bucket = dailyBuckets.get(dayMs) || { revenue: 0, expenses: 0, invoiceCount: 0, returnsCount: 0 };
      daily.push({
        dateMs: dayMs,
        dateKey: reportDateKey(dayMs),
        revenue: roundMoney(bucket.revenue),
        expenses: roundMoney(bucket.expenses),
        net: roundMoney(bucket.revenue - bucket.expenses),
        invoiceCount: bucket.invoiceCount,
        returnsCount: bucket.returnsCount
      });
      const nextDayMs = nextCalendarDayMs(dayMs);
      if (!(nextDayMs > dayMs)) break;
      dayMs = nextDayMs;
    }

    // الورديات المتداخلة مع الفترة (فتحت قبلها وأُغلقت فيها تُحسب).
    // أرقام نقد الوردية من كل مبيعاتها المحمّلة لا من الفترة فقط.
    // تجميع المبيعات بالوردية مرة واحدة بدل ترشيح الكل لكل وردية.
    const salesByShift = new Map();
    for (const sale of allSales) {
      // تطبيع shiftId نصيًا: فاتورة قديمة بـ shiftId رقمي ووردية
      // بمعرّف نصي (أو العكس) كانتا لا تلتقيان فتختفي مبيعاتها من
      // الوردية. الفارغ بلا وردية صراحة.
      if (normalizeReturnedFlag(sale) || sale.shiftId === undefined
        || sale.shiftId === null || String(sale.shiftId).trim() === '') continue;
      const key = String(sale.shiftId);
      const own = salesByShift.get(key);
      if (own) own.push(sale); else salesByShift.set(key, [sale]);
    }
    const shifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && !isDeletedFlag(shift.deleted))
      .map(shift => {
        const openedAt = overviewTimestamp(shift.openedAt);
        const closedAt = shift.closedAt ? overviewTimestamp(shift.closedAt) : null;
        return { shift, openedAt, closedAt };
      })
      .filter(({ openedAt, closedAt }) => openedAt > 0 && openedAt < endMs && (closedAt === null || closedAt >= startMs))
      .sort((a, b) => a.openedAt - b.openedAt)
      .map(({ shift, openedAt, closedAt }) => {
        const ownSales = salesByShift.get(String(shift.id)) || [];
        const cash = shiftCashSummary(shift, ownSales, allExpenses, endMs, data.shifts);
        // قيمة مخزّنة عربية («٨٠٠») تُقرأ بقيمتها: Number عليها
        // NaN فيتجاهلها الاحتياطي المحسوب.
        const storedExpected = parseArabicNumber(shift.expectedCash);
        const expectedCash = closedAt !== null && storedExpected !== null
          ? storedExpected
          : cash.expectedCash;
        const storedActual = parseArabicNumber(shift.closingCash);
        const actualCash = closedAt !== null && shift.closingCash !== undefined && shift.closingCash !== null
          ? (storedActual ?? 0)
          : null;
        const storedDifference = parseArabicNumber(shift.cashDifference);
        const cashDifference = actualCash === null
          ? null
          : (storedDifference !== null
            ? storedDifference
            : actualCash - expectedCash);
        return {
          id: shift.id,
          shiftNo: shift.shiftNo ?? null,
          status: shift.status === 'open' ? 'open' : 'closed',
          openedAt,
          closedAt,
          openedByName: String(shift.openedByName || ''),
          invoiceCount: ownSales.length,
          salesTotal: roundMoney(ownSales.reduce((sum, sale) => sum + (legacyNum(sale.total)), 0)),
          cashSales: cash.cashSales,
          shiftExpenses: cash.shiftExpenses,
          openingCash: roundMoney(parseArabicNumber(shift.openingCash) ?? 0),
          expectedCash: roundMoney(expectedCash),
          actualCash: actualCash === null ? null : roundMoney(actualCash),
          cashDifference: cashDifference === null ? null : roundMoney(cashDifference)
        };
      });
    const closedShifts = shifts.filter(shift => shift.status === 'closed');
    const openShifts = shifts.filter(shift => shift.status === 'open');
    const sumShiftField = (list, field) => roundMoney(list.reduce((sum, shift) => sum + legacyNum(shift[field]), 0));
    const shiftTotals = {
      count: shifts.length,
      closedCount: closedShifts.length,
      openCount: openShifts.length,
      // مجموع مبيعات/فواتير الورديات المعروضة (كل مبيعاتها المحمّلة،
      // لا فترة التقرير فقط) حتى لا يُقارن نقد المغلقة بإيراد الفترة.
      salesTotal: sumShiftField(shifts, 'salesTotal'),
      invoiceCount: shifts.reduce((sum, shift) => sum + legacyNum(shift.invoiceCount), 0),
      closedSalesTotal: sumShiftField(closedShifts, 'salesTotal'),
      closedInvoiceCount: closedShifts.reduce((sum, shift) => sum + legacyNum(shift.invoiceCount), 0),
      openSalesTotal: sumShiftField(openShifts, 'salesTotal'),
      openInvoiceCount: openShifts.reduce((sum, shift) => sum + legacyNum(shift.invoiceCount), 0),
      expectedCash: roundMoney(closedShifts.reduce((sum, shift) => sum + legacyNum(shift.expectedCash), 0)),
      actualCash: roundMoney(closedShifts.reduce((sum, shift) => sum + legacyNum(shift.actualCash), 0)),
      cashDifference: roundMoney(closedShifts.reduce((sum, shift) => sum + legacyNum(shift.cashDifference), 0))
    };

    // ح-3: قيود مردود ورديات مغلقة/غائبة (returnAdjustments) —
    // المرتجعة مستبعدة من الإيراد أصلًا (activeSales)، فالقيد هنا
    // للظهور والمطابقة لا للخصم مرة ثانية: إجمالي الفترة + نصيب
    // كل وردية أصلية، حتى لا يختفي المال المُرجع من حساب الورديات.
    const periodAdjustmentsRaw = (Array.isArray(data.returnAdjustments) ? data.returnAdjustments : [])
      .filter(adj => adj && overviewTimestamp(adj.createdAt || adj.date) > 0
        && inPeriod(overviewTimestamp(adj.createdAt || adj.date), startMs, endMs)
        && validReturnAdjustment(adj));
    // دفعة 3 (14): قيد مكرر لنفس الفاتورة يُعدّ مرة واحدة (أول قيد).
    const seenAdjustmentSales = new Set();
    const periodAdjustments = periodAdjustmentsRaw.filter(adj => {
      const key = String(adj.saleId ?? '');
      if (seenAdjustmentSales.has(key)) return false;
      seenAdjustmentSales.add(key);
      return true;
    });
    const adjustmentsByShift = new Map();
    periodAdjustments.forEach(adj => {
      const key = adj.originalShiftId === undefined || adj.originalShiftId === null
        || String(adj.originalShiftId).trim() === '' ? '' : String(adj.originalShiftId);
      const entry = adjustmentsByShift.get(key) || { count: 0, total: 0, cash: 0 };
      entry.count += 1;
      entry.total = roundMoney(entry.total + (legacyNum(adj.total)));
      entry.cash = roundMoney(entry.cash + (legacyNum(adj.cash)));
      adjustmentsByShift.set(key, entry);
    });
    const returnAdjustments = {
      count: periodAdjustments.length,
      total: roundMoney(periodAdjustments.reduce((sum, adj) => sum + (legacyNum(adj.total)), 0)),
      cash: roundMoney(periodAdjustments.reduce((sum, adj) => sum + (legacyNum(adj.cash)), 0)),
      card: roundMoney(periodAdjustments.reduce((sum, adj) => sum + (legacyNum(adj.card)), 0)),
      wallet: roundMoney(periodAdjustments.reduce((sum, adj) => sum + (legacyNum(adj.wallet)), 0)),
      // سقف القراءة 500: إن قُصّت القيود فالعدد والإجمالي هنا ناقصان
      // ويُعلن ذلك في الواجهة والشيت بدل عرضهما كاملين بصمت.
      truncated: data.returnAdjustmentsTruncated === true,
      totalKnown: Number(data.returnAdjustmentsTotalKnown) || periodAdjustments.length,
      items: periodAdjustments.map(adj => ({
        id: adj.id, saleId: adj.saleId, invoiceNo: adj.invoiceNo ?? null,
        originalShiftId: adj.originalShiftId ?? null, shiftNo: adj.shiftNo ?? null,
        total: roundMoney(legacyNum(adj.total)), cash: roundMoney(legacyNum(adj.cash)),
        createdAt: overviewTimestamp(adj.createdAt || adj.date)
      }))
    };
    shifts.forEach(shift => {
      const entry = adjustmentsByShift.get(String(shift.id)) || { count: 0, total: 0 };
      shift.returnAdjustmentsCount = entry.count;
      shift.returnAdjustmentsTotal = entry.total;
    });

    /* سطر تسوية (مراجعة 2026-12-20: إيراد 475 مقابل نقد ورديات
       مغلقة 50 بدا تناقضًا وهو عرض مضلل): مبيعات الفترة نفسها
       مقسمة ورديات مغلقة/مفتوحة/بلا وردية أو غير معروفة (shiftId
       فارغ، أو وردية محذوفة/غير محمّلة)، بعدد ومبلغ، ومجموعها
       يساوي إيراد الفترة حرفيًا (فرق تقريب القرش على أكبر قسم). */
    const shiftStatusById = new Map();
    (Array.isArray(data.shifts) ? data.shifts : []).forEach(shift => {
      if (shift && shift.id !== undefined && shift.id !== null && !isDeletedFlag(shift.deleted)) {
        shiftStatusById.set(String(shift.id), shift.status === 'open' ? 'open' : 'closed');
      }
    });
    const reconciliationRaw = {
      closed: { count: 0, total: 0 },
      open: { count: 0, total: 0 },
      unknown: { count: 0, total: 0 }
    };
    activeSales.forEach(sale => {
      const key = sale.shiftId === undefined || sale.shiftId === null
        || String(sale.shiftId).trim() === ''
        ? 'unknown'
        : (shiftStatusById.get(String(sale.shiftId)) || 'unknown');
      reconciliationRaw[key].count += 1;
      reconciliationRaw[key].total += legacyNum(sale.total);
    });
    const reconciliationCents = {};
    let reconciliationSumCents = 0;
    for (const key of Object.keys(reconciliationRaw)) {
      reconciliationCents[key] = Math.round(reconciliationRaw[key].total * 100);
      reconciliationSumCents += reconciliationCents[key];
    }
    const reconciliationDiffCents = Math.round(totals.revenue * 100) - reconciliationSumCents;
    if (reconciliationDiffCents !== 0) {
      const largestKey = Object.keys(reconciliationRaw)
        .sort((a, b) => Math.abs(reconciliationRaw[b].total) - Math.abs(reconciliationRaw[a].total))[0];
      reconciliationCents[largestKey] += reconciliationDiffCents;
    }
    const reconciliation = {
      closed: { count: reconciliationRaw.closed.count, total: reconciliationCents.closed / 100 },
      open: { count: reconciliationRaw.open.count, total: reconciliationCents.open / 100 },
      unknown: { count: reconciliationRaw.unknown.count, total: reconciliationCents.unknown / 100 },
      total: totals.revenue,
      invoiceCount: totals.invoiceCount
    };

    // تحليل المنيو: كل صنف حالي (ظاهر أو مخفي) يبدأ من صفر حتى تظهر
    // الأصناف صفرية المبيعات في «الأقل سحبًا»، والمحذوف لا يدخل إلا إن
    // بيع في الفترة ويُعلَّم محذوفًا بدل خلطه صامتًا في الترتيب.
    const productById = new Map();
    (Array.isArray(data.products) ? data.products : []).forEach(product => {
      if (product && product.id !== undefined) productById.set(String(product.id), { product, deleted: product.deleted === true });
    });
    (Array.isArray(data.deletedProducts) ? data.deletedProducts : []).forEach(product => {
      if (product && product.id !== undefined && !productById.has(String(product.id))) {
        productById.set(String(product.id), { product, deleted: true });
      }
    });
    const itemMap = new Map();
    function itemEntry(key, seed) {
      if (!itemMap.has(key)) {
        itemMap.set(key, {
          key,
          productId: seed.productId ?? null,
          name: seed.name,
          category: seed.category || '',
          status: seed.status,
          qty: 0,
          revenue: 0,
          invoiceCount: 0
        });
      }
      return itemMap.get(key);
    }
    productById.forEach(({ product, deleted }, id) => {
      if (deleted) return;
      itemEntry(`id:${id}`, {
        productId: product.id,
        name: String(product.name || ''),
        category: String(product.category || ''),
        status: !isActiveFlag(product.active) ? 'hidden' : 'active'
      });
    });
    activeSales.forEach(sale => {
      const seenInInvoice = new Set();
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        if (!item) return;
        const productId = item.productId !== undefined && item.productId !== null && item.productId !== ''
          ? String(item.productId) : null;
        const known = productId ? productById.get(productId) : null;
        const snapshotName = String(item.baseName || item.name || item.nameSnapshot || '').trim();
        const key = productId ? `id:${productId}` : `name:${snapshotName.toLowerCase()}`;
        if (!productId && !snapshotName) return;
        const entry = itemEntry(key, {
          productId: item.productId ?? null,
          name: known ? String(known.product.name || snapshotName) : snapshotName,
          category: known ? String(known.product.category || '') : '',
          status: known ? (known.deleted ? 'deleted' : (!isActiveFlag(known.product.active) ? 'hidden' : 'active')) : 'unknown'
        });
        const qty = legacyNum(item.qty);
        entry.qty += qty;
        entry.revenue += Math.max(0, (legacyNum(item.price ?? item.unitPrice)) * qty
          - (legacyNum(item.discount ?? item.lineDiscount)));
        if (!seenInInvoice.has(key)) { entry.invoiceCount += 1; seenInInvoice.add(key); }
      });
    });
    const totalItemQty = [...itemMap.values()].reduce((sum, item) => sum + item.qty, 0);
    const totalItemRevenue = [...itemMap.values()].reduce((sum, item) => sum + item.revenue, 0);
    const items = [...itemMap.values()]
      .map(item => ({
        ...item,
        revenue: roundMoney(item.revenue),
        qtyShare: totalItemQty > 0 ? (item.qty / totalItemQty) * 100 : 0,
        revenueShare: totalItemRevenue > 0 ? (item.revenue / totalItemRevenue) * 100 : 0
      }))
      .sort((a, b) => b.qty - a.qty || b.revenue - a.revenue || a.name.localeCompare(b.name, 'ar'));
    const topItems = items.filter(item => item.qty > 0).slice(0, 10);
    const slowItems = [...items]
      .sort((a, b) => a.qty - b.qty || a.revenue - b.revenue || a.name.localeCompare(b.name, 'ar'))
      .slice(0, 10);

    return {
      startMs,
      endMs,
      days: daily.length,
      // ح-8: جزئي عند وجود سجلات محمّلة بلا تاريخ — أرقام الفترة
      // نفسها لا تضمّها، وقسم undated يبيّنها.
      partial: undatedPartial,
      undated,
      // فواتير محذوفة ناعمًا مستبعدة من كل رقم أعلاه — بعدّها
      // ومبلغها هنا حتى لا تختفي بصمت.
      deletedSales: deletedSalesInfo,
      // مصروفات سالبة/غير مقروءة مستبعدة من كل رقم أعلاه — بعدّها
      // وقائمتها هنا ليراجعها المدير ويصحّحها.
      invalidExpenses: {
        count: invalidExpenses.length,
        items: invalidExpenses.slice(0, 50)
      },
      totals,
      comparison,
      payments,
      expensesByCategory,
      expenses: periodExpenses.map(expense => ({
        dateMs: expense._reportTime,
        dateKey: reportDateKey(expense._reportTime),
        category: String(expense.category || 'أخرى'),
        note: String(expense.note || ''),
        amount: roundMoney(legacyNum(expense.amount)),
        byUserName: String(expense.byUserName || '')
      })),
      daily,
      shifts,
      shiftTotals,
      returnAdjustments,
      reconciliation,
      items,
      topItems,
      slowItems,
      zeroSalesCount: items.filter(item => item.qty <= 0).length,
      totalItemQty,
      totalItemRevenue: roundMoney(totalItemRevenue)
    };
  }

  // بصمة مدخلات التقرير: هاش حتمي على كل حقل يؤثر في رقم أو نص
  // بالتقرير (تواريخ، أسطر فاتورة، فئات مصاريف، توزيع التكاليف على
  // الأصناف، حقول الوردية). البصمة القديمة جمعت مجاميع فقط، فتبديل
  // تكلفتين بمجموع ثابت أو نقل فاتورة خارج الفترة كان يعيد تقريرًا
  // قديمًا من الكاش بأرقام خاطئة. تمريرة واحدة O(n) أرخص بكثير من
  // إعادة الحساب الكامل خمس مرات في كل رسم.
  function periodReportFingerprint(input) {
    const data = input || {};
    let hash = 5381;
    const mix = text => {
      const value = String(text ?? '');
      for (let i = 0; i < value.length; i += 1) {
        hash = (((hash << 5) + hash) ^ value.charCodeAt(i)) | 0;
      }
      hash = (((hash << 5) + hash) ^ 0x1f) | 0;
    };
    // دفعة 5 (C5): أرقام عربية تُبصم بقيمتها لا '' (parseArabicNumber)،
    // والأعلام النصية 'true'/'false' بحراسها لا === الصارم.
    const num = value => { const n = parseArabicNumber(value); return n !== null ? n : ''; };
    for (const sale of (Array.isArray(data.sales) ? data.sales : [])) {
      if (!sale) { mix('sale:null'); continue; }
      mix(['sale', sale.id, overviewTimestamp(sale.date || sale.createdAt), num(sale.total), normalizeReturnedFlag(sale) ? 1 : 0,
        isDeletedFlag(sale.deleted) ? 1 : 0,
        sale.shiftId, num(sale.discount), num(sale.tax), num(sale.deliveryFee),
        sale.deliveryStatus, sale.restaurantOrder?.orderType,
        num(sale.loyaltyDiscount), sale.paymentMethod,
        JSON.stringify(sale.paymentParts || sale.payments || '')].join('|'));
      for (const item of (Array.isArray(sale.items) ? sale.items : [])) {
        if (!item) { mix('item:null'); continue; }
        mix(['item', item.productId, item.baseName || item.name || item.nameSnapshot,
          num(item.qty), num(item.price ?? item.unitPrice),
          num(item.discount ?? item.lineDiscount), item.buyPrice ?? '',
          JSON.stringify(normalizeRecipe(item.recipe))].join('|'));
      }
    }
    // دفعة 3 (17): لقطات saleCosts تدخل البصمة — وصول لقطة بعد
    // البيع كان يعيد هامشًا قديمًا من الكاش.
    for (const snap of (Array.isArray(data.saleCosts) ? data.saleCosts : [])) {
      if (!snap) { mix('saleCost:null'); continue; }
      mix(['saleCost', snap.saleId, snap.soldAtMs].join('|'));
      for (const line of (Array.isArray(snap.lines) ? snap.lines : [])) {
        if (!line) { mix('saleCostLine:null'); continue; }
        mix(['saleCostLine', line.productId, num(line.unitCost)].join('|'));
      }
    }
    for (const expense of (Array.isArray(data.expenses) ? data.expenses : [])) {
      if (!expense) { mix('expense:null'); continue; }
      mix(['expense', expense.id, overviewTimestamp(expense.date),
        num(expense.amount), expense.category, expense.note,
        expense.byUserName, isDeletedFlag(expense.deleted) ? 1 : 0,
        expense.shiftId].join('|'));
    }
    for (const shift of (Array.isArray(data.shifts) ? data.shifts : [])) {
      if (!shift) { mix('shift:null'); continue; }
      mix(['shift', shift.id, shift.shiftNo, shift.status,
        overviewTimestamp(shift.openedAt), overviewTimestamp(shift.closedAt),
        shift.openedByName, num(shift.openingCash), num(shift.closingCash),
        shift.expectedCash ?? '', shift.cashDifference ?? '',
        isDeletedFlag(shift.deleted) ? 1 : 0].join('|'));
    }
    // ح-3: قيود المردود تدخل البصمة — وإلا أعاد الكاش تقريرًا قديمًا
    // بلا القيد الجديد.
    for (const adj of (Array.isArray(data.returnAdjustments) ? data.returnAdjustments : [])) {
      if (!adj) { mix('returnAdjustment:null'); continue; }
      mix(['returnAdjustment', adj.id, adj.saleId, adj.originalShiftId,
        overviewTimestamp(adj.createdAt || adj.date), num(adj.total),
        num(adj.cash), num(adj.card), num(adj.wallet)].join('|'));
    }
    // سقف القيود نفسه يدخل البصمة — وإلا بقي تقرير قديم بلا تحذير
    // القصّ بعد وصول القيد رقم 501.
    mix(['returnAdjustmentsTruncated', data.returnAdjustmentsTruncated === true ? 1 : 0,
      Number(data.returnAdjustmentsTotalKnown) || 0].join('|'));
    for (const product of [...(Array.isArray(data.products) ? data.products : []),
      ...(Array.isArray(data.deletedProducts) ? data.deletedProducts : [])]) {
      if (!product) { mix('product:null'); continue; }
      mix(['product', product.id, product.name, product.category,
        !isActiveFlag(product.active) ? 0 : 1, isDeletedFlag(product.deleted) ? 1 : 0].join('|'));
    }
    const costs = costMapOf(data.productCosts);
    for (const key of Object.keys(costs).sort()) {
      const entry = costs[key];
      const buyPrice = entry && typeof entry === 'object' ? entry.buyPrice : entry;
      const recipeCost = entry && typeof entry === 'object' ? entry.recipeCost : '';
      mix(['cost', key, buyPrice ?? '', recipeCost ?? ''].join('|'));
    }
    return String(hash >>> 0);
  }

  // تقرير مخزّن مؤقتًا في Map يملكها المستدعي: نفس المدخلات والفترة
  // ترجع نفس الكائن بلا إعادة حساب، وأي تغيّر في البصمة يعيد الحساب.
  // الخريطة محدودة الحجم حتى لا تنمو مع تبديل الفترات.
  function storePeriodReportCached(cache, input) {
    const data = input || {};
    const rangeKey = [data.startMs, data.endMs, data.previousStartMs, data.previousEndMs].join(':');
    const key = `${rangeKey}|${periodReportFingerprint(data)}`;
    if (cache && cache.has(key)) return cache.get(key);
    const report = storePeriodReport(data);
    if (cache) {
      if (cache.size >= 12) cache.clear();
      cache.set(key, report);
    }
    return report;
  }

  /* ===== ملفات Excel احترافية منظمة =====
     مكتبة xlsx الكسولة (SheetJS المجانية) تتجاهل الألوان والحدود فعليًا،
     فالشيتات كانت تنزل خامًا غير منظمة. هذا مولّد XLSX صغير يبني ملفًا
     حقيقيًا منسقًا بهوية المنصة الفاتحة: ورقة RTL، عناوين ملوّنة، حدود،
     أرقام كأرقام بتنسيق مالي، تجميد عناوين، وإعداد طباعة. بلا مكتبة
     جديدة وبلا ضغط (ZIP مخزّن) — الحجم صغير لملفات التقارير. */
  const XLSX_STYLE_IDS = {
    default: 0, title: 1, subtitle: 2, section: 3, header: 4, label: 5,
    labelBold: 6, money: 7, moneyTotal: 8, int: 9, percent: 10,
    text: 11, center: 12, date: 13, datetime: 14, warn: 15, total: 16, qty: 17,
    // نسخ متناوبة (صفوف زوجية داخل جدول Excel) بخلفية فاتحة واضحة.
    textAlt: 18, centerAlt: 19, moneyAlt: 20, intAlt: 21, qtyAlt: 22,
    percentAlt: 23, labelAlt: 24
  };
  const XLSX_ALT_STYLE = { text: 'textAlt', center: 'centerAlt', money: 'moneyAlt',
    int: 'intAlt', qty: 'qtyAlt', percent: 'percentAlt', label: 'labelAlt' };
  function xlsxEscape(value) {
    return String(value ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
  function xlsxColumnName(index) {
    let name = '';
    let n = index + 1;
    while (n > 0) { const rest = (n - 1) % 26; name = String.fromCharCode(65 + rest) + name; n = Math.floor((n - 1) / 26); }
    return name;
  }
  function xlsxDateSerial(ms) {
    const time = Number(ms);
    if (!Number.isFinite(time) || time <= 0) return null;
    // Excel serial: أيام منذ 1899-12-30 بتوقيت UTC؛ نعوّض فرق المنطقة
    // الزمنية المحلية حتى يظهر التاريخ/الوقت كما في المنصة.
    const local = new Date(time);
    const utc = Date.UTC(local.getFullYear(), local.getMonth(), local.getDate(),
      local.getHours(), local.getMinutes(), local.getSeconds());
    return utc / 86400000 + 25569;
  }
  const XLSX_CRC_TABLE = (() => {
    const table = new Int32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c;
    }
    return table;
  })();
  function xlsxCrc32(bytes) {
    let crc = -1;
    for (let i = 0; i < bytes.length; i += 1) crc = (crc >>> 8) ^ XLSX_CRC_TABLE[(crc ^ bytes[i]) & 0xFF];
    return (crc ^ -1) >>> 0;
  }
  function xlsxZipStored(files) {
    const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : {
      encode: text => Uint8Array.from(unescape(encodeURIComponent(text)), ch => ch.charCodeAt(0))
    };
    const chunks = [];
    const central = [];
    let offset = 0;
    const u16 = value => [value & 0xFF, (value >> 8) & 0xFF];
    const u32 = value => [value & 0xFF, (value >> 8) & 0xFF, (value >> 16) & 0xFF, (value >> 24) & 0xFF];
    for (const file of files) {
      const nameBytes = encoder.encode(file.name);
      const data = typeof file.data === 'string' ? encoder.encode(file.data) : file.data;
      const crc = xlsxCrc32(data);
      const local = new Uint8Array([
        ...u32(0x04034B50), ...u16(20), ...u16(0x0800), ...u16(0),
        ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length),
        ...u16(nameBytes.length), ...u16(0)
      ]);
      chunks.push(local, nameBytes, data);
      central.push(new Uint8Array([
        ...u32(0x02014B50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0),
        ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length),
        ...u16(nameBytes.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
        ...u32(0), ...u32(offset)
      ]), nameBytes);
      offset += local.length + nameBytes.length + data.length;
    }
    const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0);
    const end = new Uint8Array([
      ...u32(0x06054B50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length),
      ...u32(centralSize), ...u32(offset), ...u16(0)
    ]);
    const total = offset + centralSize + end.length;
    const out = new Uint8Array(total);
    let pos = 0;
    for (const chunk of [...chunks, ...central, end]) { out.set(chunk, pos); pos += chunk.length; }
    return out;
  }
  function xlsxStylesXml() {
    const font = (size, color, bold) =>
      `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${color}"/><name val="Calibri"/></font>`;
    const fill = color => `<fill><patternFill patternType="solid"><fgColor rgb="FF${color}"/><bgColor rgb="FF${color}"/></patternFill></fill>`;
    const border = '<border><left style="thin"><color rgb="FFC9DFD3"/></left><right style="thin"><color rgb="FFC9DFD3"/></right><top style="thin"><color rgb="FFC9DFD3"/></top><bottom style="thin"><color rgb="FFC9DFD3"/></bottom></border>';
    const xf = (fontId, fillId, borderId, numFmtId, alignment) =>
      `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0"` +
      `${numFmtId ? ' applyNumberFormat="1"' : ''} applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">` +
      `<alignment ${alignment}/></xf>`;
    const right = 'horizontal="right" vertical="center" wrapText="1"';
    const center = 'horizontal="center" vertical="center" wrapText="1"';
    const left = 'horizontal="left" vertical="center" wrapText="1"';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<numFmts count="5">' +
      '<numFmt numFmtId="164" formatCode="#,##0.00"/>' +
      '<numFmt numFmtId="165" formatCode="#,##0"/>' +
      '<numFmt numFmtId="166" formatCode="0.0&quot;%&quot;"/>' +
      '<numFmt numFmtId="167" formatCode="yyyy-mm-dd"/>' +
      '<numFmt numFmtId="168" formatCode="#,##0.###"/>' +
      '</numFmts>' +
      '<fonts count="7">' +
      font(11, '1D2B24', false) + font(16, 'FFFFFF', true) + font(11, '5A6B61', false) +
      font(12, 'FFFFFF', true) + font(11, 'FFFFFF', true) + font(11, '1D2B24', true) +
      font(11, '92560F', true) +
      '</fonts>' +
      '<fills count="8">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      fill('0C6F5A') + fill('D9EFE3') + fill('EEF7F2') + fill('095844') + fill('FAEAD2') + fill('E2F0E7') +
      '</fills>' +
      `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${border}</borders>` +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="25">' +
      xf(0, 0, 0, 0, right) +          // 0 default
      xf(1, 2, 0, 0, right) +          // 1 title
      xf(2, 4, 0, 0, right) +          // 2 subtitle
      xf(3, 5, 0, 0, right) +          // 3 section
      xf(4, 2, 1, 0, center) +         // 4 header
      xf(0, 0, 1, 0, right) +          // 5 label
      xf(5, 4, 1, 0, right) +          // 6 labelBold
      xf(0, 0, 1, 164, left) +         // 7 money
      xf(5, 3, 1, 164, left) +         // 8 moneyTotal
      xf(0, 0, 1, 165, center) +       // 9 int
      xf(0, 0, 1, 166, center) +       // 10 percent
      xf(0, 0, 1, 0, right) +          // 11 text
      xf(0, 0, 1, 0, center) +         // 12 center
      xf(0, 0, 1, 167, center) +       // 13 date
      xf(0, 0, 1, 167, center) +       // 14 datetime (نفس التنسيق؛ القيمة تحمل الوقت)
      xf(6, 6, 1, 0, right) +          // 15 warn
      xf(5, 3, 1, 0, right) +          // 16 total
      xf(0, 0, 1, 168, center) +       // 17 qty كمية كسرية (كيلو/لتر) لا تُقرَّب لعدد صحيح
      xf(0, 7, 1, 0, right) +          // 18 textAlt
      xf(0, 7, 1, 0, center) +         // 19 centerAlt
      xf(0, 7, 1, 164, left) +         // 20 moneyAlt
      xf(0, 7, 1, 165, center) +       // 21 intAlt
      xf(0, 7, 1, 168, center) +       // 22 qtyAlt
      xf(0, 7, 1, 166, center) +       // 23 percentAlt
      xf(0, 7, 1, 0, right) +          // 24 labelAlt
      '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
      '</styleSheet>';
  }
  function xlsxCellXml(cell, rowIndex, colIndex) {
    const ref = xlsxColumnName(colIndex) + (rowIndex + 1);
    if (cell === null || cell === undefined || cell === '') return '';
    const value = typeof cell === 'object' ? cell.v : cell;
    const styleName = typeof cell === 'object' && cell.style ? cell.style : (typeof value === 'number' ? 'money' : 'text');
    const styleId = XLSX_STYLE_IDS[styleName] ?? 0;
    if (value === null || value === undefined || value === '') {
      return `<c r="${ref}" s="${styleId}"/>`;
    }
    if (styleName === 'date' || styleName === 'datetime') {
      const serial = xlsxDateSerial(value);
      if (serial === null) return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${xlsxEscape(value)}</t></is></c>`;
      return `<c r="${ref}" s="${styleId}"><v>${serial}</v></c>`;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      // لا غبار فاصلة عائمة في الشيت: مال لمنزلتين، نسبة لمنزلة،
      // عدد صحيح لعدد صحيح، وغيرها لست منازل كحد أقصى.
      const clean = (styleName === 'money' || styleName === 'moneyTotal') ? roundMoney(value)
        : styleName === 'percent' ? Math.round(value * 10) / 10
        : styleName === 'int' ? Math.round(value)
        : Math.round(value * 1000000) / 1000000;
      return `<c r="${ref}" s="${styleId}"><v>${clean}</v></c>`;
    }
    return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${xlsxEscape(value)}</t></is></c>`;
  }
  // جدول Excel حقيقي (ListObject) اختياري: sheet.table = { headerRow, name }.
  // به يمتد التنسيق والفلتر تلقائيًا عند كتابة صف جديد أسفل الجدول
  // (بلاغ 2026-12-24: إضافة صنف في صف 13 لم تأخذ تنسيق الجدول).
  function xlsxTableInfo(sheet) {
    if (!sheet || !sheet.table) return null;
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    const headerRow = Math.max(1, Number(sheet.table.headerRow) || Number(sheet.freezeRows) || 1);
    const headerCells = Array.isArray(rows[headerRow - 1]) ? rows[headerRow - 1] : [];
    const colCount = Math.max(1, headerCells.length);
    const lastRow = Math.max(rows.length, headerRow + 1);
    const used = new Set();
    const names = headerCells.map((cell, i) => {
      let name = String(cell && typeof cell === 'object' ? (cell.v ?? '') : (cell ?? '')).trim() || ('عمود ' + (i + 1));
      let candidate = name; let n = 2;
      while (used.has(candidate)) { candidate = name + ' ' + n; n += 1; }
      used.add(candidate);
      return candidate;
    });
    while (names.length < colCount) names.push('عمود ' + (names.length + 1));
    const rawName = String(sheet.table.name || 'MatgarTable').replace(/[^A-Za-z0-9_]/g, '') || 'MatgarTable';
    return { headerRow, colCount, lastRow, names, name: rawName,
      ref: 'A' + headerRow + ':' + xlsxColumnName(colCount - 1) + lastRow };
  }
  function xlsxTableXml(info, id) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      `id="${id}" name="${info.name}" displayName="${info.name}" ref="${info.ref}" totalsRowShown="0">` +
      `<autoFilter ref="${info.ref}"/>` +
      `<tableColumns count="${info.names.length}">` +
      info.names.map((name, i) => `<tableColumn id="${i + 1}" name="${xlsxEscape(name)}"/>`).join('') +
      '</tableColumns>' +
      '<tableStyleInfo name="TableStyleMedium9" showFirstColumn="0" showLastColumn="0" showRowStripes="1" showColumnStripes="0"/>' +
      '</table>';
  }
  function xlsxSheetXml(sheet, tableRelId) {
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    const colCount = Math.max(1, ...rows.map(row => (Array.isArray(row) ? row.length : 0)));
    const widths = [];
    for (let col = 0; col < colCount; col += 1) {
      if (sheet.colWidths && sheet.colWidths[col]) { widths.push(sheet.colWidths[col]); continue; }
      let maxLen = 10;
      for (const row of rows) {
        const cell = Array.isArray(row) ? row[col] : null;
        const value = cell && typeof cell === 'object' ? cell.v : cell;
        if (value === null || value === undefined) continue;
        const text = typeof value === 'number' ? value.toLocaleString('en-US') : String(value);
        // الحرف العربي أعرض من اللاتيني في Excel؛ عامل تقريبي آمن.
        const len = [...text].reduce((sum, ch) => sum + (/[\u0600-\u06FF]/.test(ch) ? 1.35 : 1), 0);
        if (len > maxLen) maxLen = len;
      }
      widths.push(Math.min(44, Math.max(12, Math.ceil(maxLen) + 3)));
    }
    const merges = [];
    const tableInfo = xlsxTableInfo(sheet);
    const rowXml = rows.map((row, rowIndex) => {
      let cells = Array.isArray(row) ? row : [];
      if (tableInfo && rowIndex >= tableInfo.headerRow) {
        // تناوب واضح + حدود لكل خلايا الصف حتى الفارغة منها.
        const alt = (rowIndex - tableInfo.headerRow) % 2 === 1;
        cells = Array.from({ length: tableInfo.colCount }, (_, colIndex) => {
          const cell = cells[colIndex];
          const base = cell && typeof cell === 'object' ? cell : { v: cell ?? '', style: typeof cell === 'number' ? 'money' : 'text' };
          const style = alt && XLSX_ALT_STYLE[base.style] ? XLSX_ALT_STYLE[base.style] : (base.style || 'text');
          return { ...base, style };
        });
      }
      const first = cells[0];
      const firstStyle = first && typeof first === 'object' ? first.style : '';
      const height = firstStyle === 'title' ? 30 : firstStyle === 'section' ? 24 : firstStyle === 'header' ? 32 : 20;
      const cellXml = cells.map((cell, colIndex) => {
        if (cell && typeof cell === 'object' && cell.span > 1) {
          merges.push(`<mergeCell ref="${xlsxColumnName(colIndex)}${rowIndex + 1}:${xlsxColumnName(colIndex + cell.span - 1)}${rowIndex + 1}"/>`);
        }
        return xlsxCellXml(cell, rowIndex, colIndex);
      }).join('');
      return `<row r="${rowIndex + 1}" ht="${height}" customHeight="1">${cellXml}</row>`;
    }).join('');
    const freeze = Number(sheet.freezeRows) || 0;
    const pane = freeze > 0
      ? `<pane ySplit="${freeze}" topLeftCell="A${freeze + 1}" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A${freeze + 1}" sqref="A${freeze + 1}"/>`
      : '<selection activeCell="A1" sqref="A1"/>';
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      `<sheetViews><sheetView workbookViewId="0" rightToLeft="1" showGridLines="0">${pane}</sheetView></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="20"/>` +
      `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
      `<sheetData>${rowXml}</sheetData>` +
      (merges.length ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : '') +
      // ترتيب ECMA إلزامي: pageMargins قبل pageSetup قبل headerFooter،
      // ومحتوى oddFooter نصّي (&C توسيط) لا عنصر ابن — عكس ذلك يجعل
      // Excel يعرض رسالة استرداد ويفتح الملف فارغًا (بلاغ 2026-12-23).
      '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
      `<pageSetup paperSize="9" orientation="${sheet.landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>` +
      '<headerFooter><oddFooter>&amp;C&amp;P / &amp;N</oddFooter></headerFooter>' +
      (tableRelId ? `<tableParts count="1"><tablePart r:id="${tableRelId}"/></tableParts>` : '') +
      '</worksheet>';
  }
  // sheets: [{ name, rows, colWidths?, freezeRows?, landscape?, printTitleRows?, table?: {headerRow, name} }]
  // الخلية: قيمة خام أو { v, style, span }.
  function buildStyledXlsx(sheets) {
    const list = (Array.isArray(sheets) ? sheets : []).filter(sheet => sheet && sheet.name);
    if (!list.length) throw new Error('لا أوراق لبناء ملف Excel');
    const usedNames = new Set();
    const safeName = name => {
      let clean = String(name).replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'ورقة';
      let candidate = clean;
      let suffix = 2;
      while (usedNames.has(candidate)) { candidate = `${clean.slice(0, 28)} ${suffix}`; suffix += 1; }
      usedNames.add(candidate);
      return candidate;
    };
    const named = list.map(sheet => ({ ...sheet, name: safeName(sheet.name) }));
    let tableSeq = 0;
    const tables = named.map(sheet => {
      const info = xlsxTableInfo(sheet);
      if (!info) return null;
      tableSeq += 1;
      return { ...info, id: tableSeq };
    });
    const printTitles = named.map((sheet, index) => {
      const rows = Number(sheet.printTitleRows) || 0;
      if (!rows) return '';
      return `<definedName name="_xlnm.Print_Titles" localSheetId="${index}">'${xlsxEscape(sheet.name.replace(/'/g, "''"))}'!$1:$${rows}</definedName>`;
    }).join('');
    const workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
      'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<bookViews><workbookView activeTab="0"/></bookViews>' +
      `<sheets>${named.map((sheet, i) => `<sheet name="${xlsxEscape(sheet.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets>` +
      (printTitles ? `<definedNames>${printTitles}</definedNames>` : '') +
      '</workbook>';
    const workbookRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      named.map((_sheet, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') +
      `<Relationship Id="rId${named.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>';
    const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      named.map((_sheet, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') +
      tables.filter(Boolean).map(t => `<Override PartName="/xl/tables/table${t.id}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>`).join('') +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>';
    const rootRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>';
    return xlsxZipStored([
      { name: '[Content_Types].xml', data: contentTypes },
      { name: '_rels/.rels', data: rootRels },
      { name: 'xl/workbook.xml', data: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', data: workbookRels },
      { name: 'xl/styles.xml', data: xlsxStylesXml() },
      ...named.flatMap((sheet, i) => {
        const parts = [{ name: `xl/worksheets/sheet${i + 1}.xml`,
          data: xlsxSheetXml(sheet, tables[i] ? 'rId1' : null) }];
        if (tables[i]) {
          parts.push({ name: `xl/worksheets/_rels/sheet${i + 1}.xml.rels`,
            data: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
              '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
              `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/table" Target="../tables/table${tables[i].id}.xml"/>` +
              '</Relationships>' });
          parts.push({ name: `xl/tables/table${tables[i].id}.xml`, data: xlsxTableXml(tables[i], tables[i].id) });
        }
        return parts;
      })
    ]);
  }

  // أوراق تقرير المحل الدوري/الملخص الشهري من نفس كائن حساب الشاشة.
  /* ================= شيتات التقرير والنسخة الاحتياطية ================= */
  function periodReportXlsxSheets(report, meta) {
    const info = meta || {};
    // ح-8: سجلات بلا تاريخ لا تدخل أرقام التقرير — الشيت يعلّم ذلك
    // ويسردها في ورقة خاصة بدل إخفائها.
    const undated = report.undated || null;
    const undatedCount = undated ? (undated.totalCount || 0) : 0;
    const statusLabel = { active: 'ظاهر', hidden: 'مخفي', deleted: 'محذوف', unknown: 'غير موجود في المنيو الحالية' };
    const pct = value => value === null || value === undefined ? '' : Math.round(value * 10) / 10;
    const title = info.title || 'تقرير المحل الدوري';
    const header = cells => cells.map(v => ({ v, style: 'header' }));
    const summaryRows = [
      [{ v: title, style: 'title', span: 4 }],
      [{ v: `${info.storeName || ''} · ${info.periodLabel || ''}`, style: 'subtitle', span: 4 }],
      [{ v: 'المحل', style: 'labelBold' }, { v: info.storeName || '', style: 'text', span: 3 }],
      [{ v: 'الفترة', style: 'labelBold' }, { v: info.periodLabel || '', style: 'text', span: 3 }],
      [{ v: 'من', style: 'labelBold' }, { v: report.startMs, style: 'date' }, { v: 'إلى', style: 'labelBold' }, { v: report.endMs - 1, style: 'date' }],
      [{ v: 'تاريخ إنشاء التقرير', style: 'labelBold' }, { v: info.generatedLabel || '', style: 'text', span: 3 }],
      [{ v: 'حالة البيانات', style: 'labelBold' },
        { v: info.partial
            ? 'بيانات جزئية — لم تُجلب كل فواتير الفترة'
            : undatedCount > 0
              ? 'بيانات جزئية — سجلات بلا تاريخ غير محسوبة في الأرقام (انظر ورقة «بلا تاريخ»)'
              : info.comparisonPartial
                ? 'بيانات الفترة مكتملة — لكن المقارنة بالفترة السابقة جزئية (لم تُجلب كل فواتيرها)'
                : 'بيانات مكتملة',
          style: (info.partial || info.comparisonPartial || undatedCount > 0) ? 'warn' : 'text', span: 3 }],
      [],
      [{ v: 'الملخص', style: 'section', span: 4 }],
      header(['البند', 'القيمة', '', '']),
      [{ v: 'إجمالي الإيرادات', style: 'label' }, { v: report.totals.revenue, style: 'moneyTotal' }],
      [{ v: 'المصاريف', style: 'label' }, { v: report.totals.expenses, style: 'money' }],
      [{ v: 'الصافي (إيرادات - مصاريف)', style: 'labelBold' }, { v: report.totals.net, style: 'moneyTotal' }],
      [{ v: 'هامش الربح قبل المصاريف', style: 'label' }, { v: report.totals.margin, style: 'money' }],
      [{ v: 'صافي الربح (هامش - مصاريف)', style: 'labelBold' }, { v: report.totals.netProfit, style: 'moneyTotal' }],
      [{ v: 'أسطر بلا تكلفة معروفة (الهامش تقديري)', style: 'label' }, { v: report.totals.unknownCostItems || 0, style: 'int' }],
      [{ v: 'عدد الفواتير', style: 'label' }, { v: report.totals.invoiceCount, style: 'int' }],
      [{ v: 'متوسط الفاتورة', style: 'label' }, { v: Math.round(report.totals.averageInvoice * 100) / 100, style: 'money' }],
      [{ v: 'عدد المرتجعات', style: 'label' }, { v: report.totals.returnsCount, style: 'int' }],
      [{ v: 'إجمالي المرتجعات', style: 'label' }, { v: report.totals.returnsTotal, style: 'money' }],
      // ح-3: قيود مردود ورديات مغلقة — للظهور لا للخصم.
      [{ v: 'قيود مردود ورديات مغلقة (عدد)', style: 'label' }, { v: (report.returnAdjustments && report.returnAdjustments.count) || 0, style: 'int' }],
      [{ v: 'قيود مردود ورديات مغلقة (إجمالي)', style: 'label' }, { v: (report.returnAdjustments && report.returnAdjustments.total) || 0, style: 'money' }],
      ...((report.returnAdjustments && report.returnAdjustments.truncated) ? [[{ v: '⚠️ قيود المردود مقصوصة عند سقف القراءة (500) — العدد والإجمالي أعلاه ناقصان', style: 'warn', span: 2 }]] : []),
      [{ v: 'فواتير محذوفة مستبعدة من الإيراد (عدد)', style: 'label' }, { v: (report.deletedSales && report.deletedSales.count) || 0, style: 'int' }],
      [{ v: 'فواتير محذوفة مستبعدة من الإيراد (إجمالي)', style: 'label' }, { v: (report.deletedSales && report.deletedSales.total) || 0, style: 'money' }],
      [{ v: 'مصروفات سالبة/غير مقروءة مستبعدة من المصاريف (عدد)', style: 'label' }, { v: (report.invalidExpenses && report.invalidExpenses.count) || 0, style: 'int' }],
      [{ v: 'إجمالي الخصومات', style: 'label' }, { v: report.totals.discountTotal, style: 'money' }],
      [{ v: 'إجمالي الضريبة', style: 'label' }, { v: report.totals.taxTotal, style: 'money' }],
      [{ v: 'رسوم التوصيل', style: 'label' }, { v: report.totals.deliveryFees || 0, style: 'money' }],
      [{ v: 'طلبات التوصيل', style: 'label' }, { v: report.totals.deliveryCount || 0, style: 'int' }],
      [{ v: 'خصم نقاط تاريخي', style: 'label' }, { v: report.totals.loyaltyDiscountTotal || 0, style: 'money' }],
      [],
      [{ v: 'المقارنة بالفترة السابقة المماثلة', style: 'section', span: 4 }],
      header(['البند', 'الفترة الحالية', 'الفترة السابقة', 'نسبة التغير %']),
      ...[
        ['الإيرادات', report.totals.revenue, report.comparison.previous.revenue, pct(report.comparison.revenueChangePercent)],
        ['المصاريف', report.totals.expenses, report.comparison.previous.expenses, pct(report.comparison.expensesChangePercent)],
        ['الصافي', report.totals.net, report.comparison.previous.net, pct(report.comparison.netChangePercent)],
        ['عدد الفواتير', report.totals.invoiceCount, report.comparison.previous.invoiceCount, pct(report.comparison.invoiceChangePercent)]
      ].map(([label, current, previous, change]) => [
        { v: label, style: 'label' }, { v: current, style: 'money' },
        { v: previous, style: 'money' }, { v: change, style: 'percent' }
      ]),
      [],
      [{ v: 'طرق الدفع', style: 'section', span: 4 }],
      header(['طريقة الدفع', 'عدد الفواتير', 'الإجمالي', 'النسبة %']),
      ...report.payments.map(payment => [
        { v: payment.method, style: 'label' }, { v: payment.count, style: 'int' },
        { v: payment.total, style: 'money' }, { v: pct(payment.share), style: 'percent' }
      ])
    ];
    const dailyRows = [
      [{ v: `${title} — التفصيل اليومي`, style: 'title', span: 6 }],
      header(['اليوم', 'الإيرادات', 'المصاريف', 'الصافي', 'عدد الفواتير', 'المرتجعات']),
      ...report.daily.map(day => [
        { v: day.dateKey, style: 'center' }, { v: day.revenue, style: 'money' },
        { v: day.expenses, style: 'money' }, { v: day.net, style: 'money' },
        { v: day.invoiceCount, style: 'int' }, { v: day.returnsCount, style: 'int' }
      ]),
      [{ v: 'الإجمالي', style: 'total' },
        { v: report.totals.revenue, style: 'moneyTotal' },
        { v: report.totals.expenses, style: 'moneyTotal' },
        { v: report.totals.net, style: 'moneyTotal' },
        { v: report.totals.invoiceCount, style: 'int' },
        { v: report.totals.returnsCount, style: 'int' }]
    ];
    const shiftRows = [
      [{ v: `${title} — الورديات`, style: 'title', span: 13 }],
      header(['رقم الوردية', 'الحالة', 'فتحها', 'وقت الفتح', 'وقت الإغلاق', 'عدد الفواتير', 'إجمالي المبيعات', 'مبيعات نقدية', 'مصاريف الوردية', 'رصيد الافتتاح', 'النقد المتوقع', 'النقد الفعلي', 'الفارق']),
      ...report.shifts.map(shift => [
        { v: shift.shiftNo ?? '', style: 'center' },
        { v: shift.status === 'open' ? 'مفتوحة' : 'مغلقة', style: 'center' },
        { v: shift.openedByName, style: 'text' },
        { v: shift.openedAt, style: 'datetime' },
        { v: shift.closedAt || '', style: 'datetime' },
        { v: shift.invoiceCount, style: 'int' },
        { v: shift.salesTotal, style: 'money' },
        { v: shift.cashSales, style: 'money' },
        { v: shift.shiftExpenses, style: 'money' },
        { v: shift.openingCash, style: 'money' },
        { v: shift.expectedCash, style: 'money' },
        { v: shift.actualCash ?? '', style: 'money' },
        { v: shift.cashDifference ?? '', style: 'money' }
      ]),
      [{ v: 'إجمالي الورديات المغلقة', style: 'total' }, { v: report.shiftTotals.closedCount, style: 'int' },
        '', '', '', '', '', '', '', '',
        { v: report.shiftTotals.expectedCash, style: 'moneyTotal' },
        { v: report.shiftTotals.actualCash, style: 'moneyTotal' },
        { v: report.shiftTotals.cashDifference, style: 'moneyTotal' }]
    ];
    const menuRows = [
      [{ v: `${title} — تحليل المنيو`, style: 'title', span: 8 }],
      header(['الصنف', 'الفئة', 'الحالة', 'الكمية المباعة', 'الإيراد', 'نسبة الكمية %', 'نسبة الإيراد %', 'عدد الفواتير']),
      ...report.items.map(item => [
        { v: item.name, style: 'label' }, { v: item.category, style: 'text' },
        { v: statusLabel[item.status] || item.status, style: 'center' },
        { v: item.qty, style: 'qty' },
        { v: Math.round(item.revenue * 100) / 100, style: 'money' },
        { v: pct(item.qtyShare), style: 'percent' },
        { v: pct(item.revenueShare), style: 'percent' },
        { v: item.invoiceCount, style: 'int' }
      ])
    ];
    const expenseRows = [
      [{ v: `${title} — المصاريف`, style: 'title', span: 5 }],
      [{ v: 'المصاريف بالفئة', style: 'section', span: 5 }],
      header(['الفئة', 'العدد', 'الإجمالي', '', '']),
      ...report.expensesByCategory.map(entry => [
        { v: entry.category, style: 'label' }, { v: entry.count, style: 'int' },
        { v: entry.total, style: 'money' }
      ]),
      [],
      [{ v: 'تفصيل المصاريف', style: 'section', span: 5 }],
      header(['اليوم', 'الفئة', 'ملاحظة', 'المبلغ', 'سجلها']),
      ...report.expenses.map(expense => [
        { v: expense.dateKey, style: 'center' }, { v: expense.category, style: 'text' },
        { v: expense.note, style: 'text' }, { v: expense.amount, style: 'money' },
        { v: expense.byUserName, style: 'text' }
      ])
    ];
    // ح-8: ورقة «بلا تاريخ» — قائمة السجلات المتأثرة بمبالغها.
    const undatedRows = undatedCount > 0 ? [
      [{ v: `${title} — سجلات بلا تاريخ`, style: 'title', span: 5 }],
      [{ v: 'هذه السجلات محمّلة لكن بلا تاريخ قابل للتحويل، فلم تدخل أي رقم في الفترة ولا في المقارنة — أكمل تواريخها قبل الاعتماد على التقرير', style: 'warn', span: 5 }],
      [],
      [{ v: 'فواتير بلا تاريخ', style: 'section', span: 5 }],
      header(['رقم الفاتورة', 'الإجمالي', 'مرتجعة', 'التاريخ الخام', '']),
      ...(undated.sales.items.length ? undated.sales.items.map(item => [
        { v: item.invoiceNo ?? '—', style: 'center' },
        { v: item.total, style: 'money' },
        { v: item.returned ? 'نعم' : 'لا', style: 'center' },
        { v: item.rawDate || 'بلا تاريخ', style: 'text' }
      ]) : [[{ v: 'لا توجد فواتير بلا تاريخ', style: 'text', span: 5 }]]),
      [{ v: 'إجمالي فواتير بلا تاريخ (غير المرتجعة)', style: 'labelBold' }, { v: undated.sales.total, style: 'moneyTotal' }],
      [],
      [{ v: 'مصروفات بلا تاريخ', style: 'section', span: 5 }],
      header(['الفئة', 'ملاحظة', 'المبلغ', 'التاريخ الخام', '']),
      ...(undated.expenses.items.length ? undated.expenses.items.map(item => [
        { v: item.category, style: 'label' },
        { v: item.note, style: 'text' },
        { v: item.amount, style: 'money' },
        { v: item.rawDate || 'بلا تاريخ', style: 'text' }
      ]) : [[{ v: 'لا توجد مصروفات بلا تاريخ', style: 'text', span: 5 }]]),
      [{ v: 'إجمالي مصروفات بلا تاريخ', style: 'labelBold' }, { v: undated.expenses.total, style: 'moneyTotal' }],
      [],
      [{ v: 'ورديات بلا تاريخ', style: 'section', span: 5 }],
      header(['رقم الوردية', 'الحالة', 'فتحها', '', '']),
      ...(undated.shifts.items.length ? undated.shifts.items.map(item => [
        { v: item.shiftNo ?? '—', style: 'center' },
        { v: item.status === 'open' ? 'مفتوحة' : 'مغلقة', style: 'center' },
        { v: item.openedByName, style: 'text' }
      ]) : [[{ v: 'لا توجد ورديات بلا تاريخ', style: 'text', span: 5 }]])
    ] : null;
    const sheets = [
      { name: 'الملخص', rows: summaryRows, colWidths: [34, 20, 20, 18], freezeRows: 2, printTitleRows: 2 },
      { name: 'التفصيل اليومي', rows: dailyRows, colWidths: [16, 18, 18, 18, 16, 14], freezeRows: 2, printTitleRows: 2 },
      { name: 'الورديات', rows: shiftRows, freezeRows: 2, printTitleRows: 2, landscape: true },
      { name: 'تحليل المنيو', rows: menuRows, colWidths: [30, 20, 16, 16, 18, 16, 16, 16], freezeRows: 2, printTitleRows: 2, landscape: true },
      { name: 'المصاريف', rows: expenseRows, colWidths: [18, 20, 34, 18, 18], freezeRows: 2, printTitleRows: 2 }
    ];
    // دفعة D: ورقة تفصيل قيود المردود متى وُجدت — الشيت كان
    // يعرض عددها وإجماليها في الملخص ويفقد تفصيلها.
    const adjItems = (report.returnAdjustments && report.returnAdjustments.items) || [];
    if (adjItems.length) {
      sheets.push({ name: 'قيود المردود', freezeRows: 2, printTitleRows: 2,
        colWidths: [16, 18, 18, 18, 22],
        rows: [
          [{ v: `${title} — قيود مردود الورديات المغلقة`, style: 'title', span: 5 }],
          header(['رقم الفاتورة', 'رقم الوردية الأصلية', 'الإجمالي', 'نقدي', 'التاريخ']),
          ...adjItems.map(adj => [
            { v: adj.invoiceNo ?? '—', style: 'center' },
            { v: adj.shiftNo ?? '—', style: 'center' },
            { v: adj.total, style: 'money' },
            { v: adj.cash, style: 'money' },
            { v: adj.createdAt || '', style: 'datetime' }
          ])
        ] });
    }
    if (undatedRows) sheets.push({ name: 'بلا تاريخ', rows: undatedRows, colWidths: [18, 18, 14, 30, 10], freezeRows: 2, printTitleRows: 2 });
    return sheets;
  }

  // أوراق النسخة الاحتياطية المقروءة (Excel): نفس حمولة JSON الكاملة
  // (buildBackupPayload) لكن بصيغة تفتح بضغطة على ويندوز بلا تطبيق
  // مرتبط بـ .json. الأرقام أرقام، والتواريخ تواريخ، والأوراق RTL
  // بعناوين ملونة ومجمّدة عبر buildStyledXlsx. لا data URL للشعار
  // هنا (نعم/لا فقط) ولا أي كلمة مرور — هذا الملف للقراءة فقط،
  // والاستعادة تبقى من ملف JSON المنفصل.
  function backupXlsxSheets(backup, meta) {
    const data = backup && typeof backup === 'object' ? backup : {};
    const info = meta || {};
    const settings = (data.settings && typeof data.settings === 'object') ? data.settings : {};
    const header = cells => cells.map(v => ({ v, style: 'header' }));
    // دفعة 5 (C1): أرقام عربية تُقرأ بقيمتها (Number('٥٠٠') = NaN → 0)،
    // والتواريخ عبر overviewTimestamp (Timestamp/ISO/رقم) لا Number().
    const num = value => { const n = parseArabicNumber(value); return n !== null ? n : 0; };
    const moneyVal = value => Math.round(num(value) * 100) / 100;
    const dateVal = value => { const ms = overviewTimestamp(value); return ms > 0 ? ms : ''; };
    const emptyRow = (text, span) => [{ v: text, style: 'text', span }];
    const products = Array.isArray(data.products) ? data.products : [];
    const sales = Array.isArray(data.sales) ? data.sales : [];
    const moves = Array.isArray(data.moves) ? data.moves : [];
    const shifts = Array.isArray(data.shifts) ? data.shifts : [];
    const expenses = Array.isArray(data.expenses) ? data.expenses : [];
    const customers = Array.isArray(data.customers) ? data.customers : [];
    const ledgerMoves = Array.isArray(data.ledgerMoves) ? data.ledgerMoves : [];
    // دفعة 3 (25): ورقة دفتر في ملف المراجعة — كان ملف Excel بلا
    // دفتر أصلًا رغم تسجيله «نسخة ناجحة».
    const ledgerRows = [
      [{ v: 'الدفتر (الخزينة والآجل)', style: 'title', span: 5 }],
      header(['التاريخ', 'النوع', 'الطرف', 'المبلغ', 'ملاحظة']),
      ...(ledgerMoves.length ? ledgerMoves.map(move => [
        { v: dateVal(move.createdAt || move.date), style: 'datetime' },
        { v: String(move.kind || ''), style: 'text' },
        { v: String(move.partyName || ''), style: 'text' },
        { v: moneyVal(move.amount), style: 'money' },
        { v: String(move.note || ''), style: 'text' }
      ]) : [emptyRow('لا توجد حركات دفتر', 5)])
    ];
    // ح-7: وسم الجزئية في الملف المقروء نفسه — نسخة نافذة بلا هذا
    // السطر تُقرأ كاملة في Excel فيُظن أن التاريخ كله فيها.
    const completeness = backupCompleteness(data);
    const totalRevenue = sales.filter(sale => sale && isActiveSale(sale))
      .reduce((sum, sale) => sum + num(sale.total), 0);
    const totalExpenses = expenses
      .filter(expense => expense && !isDeletedFlag(expense.deleted))
      .reduce((sum, expense) => {
        const amount = expenseAmount(expense.amount);
        return sum + (amount !== null ? amount : 0);
      }, 0);
    const summaryRows = [
      [{ v: 'نسخة احتياطية — مطعم وكافيه العشري', style: 'title', span: 4 }],
      [{ v: `${info.storeName || settings.storeName || ''} · ${info.generatedLabel || ''}`, style: 'subtitle', span: 4 }],
      [{ v: 'تاريخ إنشاء النسخة', style: 'labelBold' }, { v: dateVal(data.exportedAt), style: 'datetime' }, { v: 'إصدار المخطط', style: 'labelBold' }, { v: num(data.schemaVersion) || '', style: 'int' }],
      [{ v: 'ملاحظة', style: 'labelBold' }, { v: 'ملف للقراءة والمراجعة فقط — الاستعادة تتم من ملف JSON المنفصل «نسخة الاستعادة»', style: 'warn', span: 3 }],
      ...(completeness.mergeOnly ? [[{ v: `⚠️ ${completeness.label} — لا تستعدها كأنها كاملة؛ الاستعادة تدمج بلا حذف`, style: 'warn', span: 4 }]] : []),
      [],
      [{ v: 'الملخص', style: 'section', span: 4 }],
      header(['البند', 'القيمة', '', '']),
      [{ v: 'عدد المنتجات', style: 'label' }, { v: products.length, style: 'int' }],
      [{ v: 'عدد الفواتير', style: 'label' }, { v: sales.length, style: 'int' }],
      [{ v: 'إجمالي الإيرادات', style: 'labelBold' }, { v: moneyVal(totalRevenue), style: 'moneyTotal' }],
      [{ v: 'عدد حركات المخزون', style: 'label' }, { v: moves.length, style: 'int' }],
      [{ v: 'عدد الورديات', style: 'label' }, { v: shifts.length, style: 'int' }],
      [{ v: 'عدد المصروفات', style: 'label' }, { v: expenses.length, style: 'int' }],
      [{ v: 'عدد حركات الدفتر', style: 'label' }, { v: ledgerMoves.length, style: 'int' }],
      [{ v: 'إجمالي المصروفات', style: 'label' }, { v: moneyVal(totalExpenses), style: 'money' }],
      [{ v: 'عدد العملاء', style: 'label' }, { v: customers.length, style: 'int' }]
    ];
    const settingsRows = [
      [{ v: 'الإعدادات', style: 'title', span: 2 }],
      header(['الإعداد', 'القيمة']),
      [{ v: 'اسم المتجر', style: 'label' }, { v: settings.storeName || '', style: 'text' }],
      [{ v: 'هاتف التواصل', style: 'label' }, { v: settings.contactPhone || '', style: 'text' }],
      [{ v: 'واتساب', style: 'label' }, { v: settings.contactWhatsapp || '', style: 'text' }],
      [{ v: 'واتساب صاحب المحل', style: 'label' }, { v: settings.ownerWhatsapp || '', style: 'text' }],
      [{ v: 'العنوان', style: 'label' }, { v: settings.contactAddress || '', style: 'text' }],
      [{ v: 'نسبة الضريبة %', style: 'label' }, { v: num(settings.taxRate), style: 'percent' }],
      [{ v: 'رمز العملة', style: 'label' }, { v: settings.currency || '', style: 'text' }],
      [{ v: 'شعار مرفوع', style: 'label' }, { v: settings.logoDataUrl ? 'نعم' : 'لا', style: 'center' }]
    ];
    const productRows = [
      [{ v: 'المنتجات', style: 'title', span: 6 }],
      header(['الصنف', 'الفئة', 'سعر البيع', 'الكمية', 'الوحدة', 'ظاهر للبيع']),
      ...(products.length ? products.map(product => [
        { v: product.name || '', style: 'label' }, { v: product.category || '', style: 'text' },
        { v: moneyVal(product.sellPrice), style: 'money' }, { v: num(product.qty), style: 'qty' },
        { v: product.unit || '', style: 'center' }, { v: !isActiveFlag(product.active) ? 'لا' : 'نعم', style: 'center' }
      ]) : [emptyRow('لا توجد منتجات', 6)])
    ];
    const saleRows = [
      [{ v: 'المبيعات', style: 'title', span: 6 }],
      header(['التاريخ', 'رقم الفاتورة', 'الإجمالي', 'طريقة الدفع', 'الكاشير', 'عدد الأصناف']),
      ...(sales.length ? sales.map(sale => [
        { v: dateVal(sale.date), style: 'datetime' },
        { v: sale.invoiceNo ?? sale.invoiceNumber ?? sale.id ?? '', style: 'center' },
        { v: moneyVal(sale.total), style: 'money' },
        { v: sale.paymentMethod || '', style: 'text' },
        { v: sale.cashierName || '', style: 'text' },
        { v: Array.isArray(sale.items) ? sale.items.length : 0, style: 'int' }
      ]) : [emptyRow('لا توجد مبيعات', 6)])
    ];
    const moveRows = [
      [{ v: 'حركات المخزون', style: 'title', span: 5 }],
      header(['التاريخ', 'الصنف', 'النوع', 'الكمية', 'ملاحظة']),
      ...(moves.length ? moves.map(move => [
        { v: dateVal(move.createdAt || move.date), style: 'datetime' },
        { v: move.productName || move.name || '', style: 'label' },
        { v: move.type || '', style: 'center' },
        { v: num(move.qty), style: 'qty' },
        { v: move.note || '', style: 'text' }
      ]) : [emptyRow('لا توجد حركات مخزون', 5)])
    ];
    const shiftRows = [
      [{ v: 'الورديات', style: 'title', span: 6 }],
      header(['فتحت', 'أغلقت', 'فتحها', 'رصيد الافتتاح', 'رصيد الإغلاق', 'الحالة']),
      ...(shifts.length ? shifts.map(shift => [
        { v: dateVal(shift.openedAt), style: 'datetime' },
        { v: dateVal(shift.closedAt), style: 'datetime' },
        { v: shift.openedByName || '', style: 'text' },
        { v: moneyVal(shift.openingCash), style: 'money' },
        { v: moneyVal(shift.closingCash), style: 'money' },
        { v: shift.status === 'open' ? 'مفتوحة' : 'مغلقة', style: 'center' }
      ]) : [emptyRow('لا توجد ورديات', 6)])
    ];
    const expenseRows = [
      [{ v: 'المصروفات', style: 'title', span: 4 }],
      header(['التاريخ', 'الفئة', 'المبلغ', 'ملاحظة']),
      ...(expenses.length ? expenses.map(expense => [
        { v: dateVal(expense.date), style: 'datetime' },
        { v: expense.category || '', style: 'text' },
        { v: moneyVal(expense.amount), style: 'money' },
        { v: expense.note || '', style: 'text' }
      ]) : [emptyRow('لا توجد مصروفات', 4)])
    ];
    const sheets = [
      { name: 'الملخص', rows: summaryRows, colWidths: [34, 20, 20, 18], freezeRows: 2, printTitleRows: 2 },
      { name: 'الإعدادات', rows: settingsRows, colWidths: [26, 44], freezeRows: 2, printTitleRows: 2 },
      { name: 'المنتجات', rows: productRows, colWidths: [30, 18, 16, 12, 12, 14], freezeRows: 2, printTitleRows: 2, landscape: true },
      { name: 'المبيعات', rows: saleRows, colWidths: [20, 16, 16, 16, 18, 14], freezeRows: 2, printTitleRows: 2, landscape: true },
      { name: 'حركات المخزون', rows: moveRows, colWidths: [20, 30, 14, 12, 34], freezeRows: 2, printTitleRows: 2, landscape: true },
      { name: 'الورديات', rows: shiftRows, colWidths: [20, 20, 18, 16, 16, 12], freezeRows: 2, printTitleRows: 2, landscape: true },
      { name: 'المصروفات', rows: expenseRows, colWidths: [20, 18, 16, 34], freezeRows: 2, printTitleRows: 2 },
      { name: 'الدفتر', rows: ledgerRows, colWidths: [20, 20, 26, 16, 34], freezeRows: 2, printTitleRows: 2 }
    ];
    if (customers.length) {
      sheets.push({
        name: 'العملاء',
        rows: [
          [{ v: 'العملاء', style: 'title', span: 3 }],
          header(['الاسم', 'الهاتف', 'إجمالي المشتريات']),
          ...customers.map(customer => [
            { v: customer.name || '', style: 'label' }, { v: customer.phone || '', style: 'text' },
            { v: moneyVal(customer.totalSpent), style: 'money' }
          ])
        ],
        colWidths: [30, 18, 18], freezeRows: 2, printTitleRows: 2
      });
    }
    return sheets;
  }

  // محقّق كلمة مرور جلسة الأوفلاين: PBKDF2-SHA256 بملح عشوائي بدل
  // simpleHash الضعيف في localStorage. يرجع null لو WebCrypto غير متاح
  // (سياق غير آمن) فيسقط المستدعي للهاش القديم مع نفس مدة الانتهاء.
  function bytesToBase64(bytes) {
    let binary = '';
    bytes.forEach(byte => { binary += String.fromCharCode(byte); });
    return global.btoa(binary);
  }
  function base64ToBytes(value) {
    const binary = global.atob(String(value || ''));
    return Uint8Array.from(binary, char => char.charCodeAt(0));
  }
  async function derivePasswordBits(password, salt, iterations) {
    const key = await global.crypto.subtle.importKey(
      'raw', new TextEncoder().encode(String(password)), 'PBKDF2', false, ['deriveBits']);
    return global.crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
  }
  // خطوة 7 (بند 22): 600k تكرار (توصية OWASP لـ PBKDF2-HMAC-SHA256)
  // بدل 120k. التحقق يقرأ تكرارات الجلسة المخزنة فالقديمة 120k
  // تتحقق كما هي وتُرقّى عند أول دخول أونلاين؛ وسقف التحقق يمنع
  // عبث devtools بتكرارات ضخمة تعلّق الجهاز عند كل محاولة.
  const PBKDF2_ITERATIONS = 600000;
  const PBKDF2_MAX_VERIFY_ITERATIONS = 2000000;
  function validPbkdf2Iterations(value) {
    const n = Number(value);
    return Number.isInteger(n) && n >= 1 && n <= PBKDF2_MAX_VERIFY_ITERATIONS ? n : 0;
  }
  async function createPasswordVerifier(password) {
    if (!global.crypto || !global.crypto.subtle || typeof global.btoa !== 'function') return null;
    const iterations = PBKDF2_ITERATIONS;
    const salt = global.crypto.getRandomValues(new Uint8Array(16));
    const bits = await derivePasswordBits(password, salt, iterations);
    return { algo: 'PBKDF2-SHA256', iterations, salt: bytesToBase64(salt), hash: bytesToBase64(new Uint8Array(bits)) };
  }
  async function verifyPasswordVerifier(password, verifier) {
    if (!verifier || verifier.algo !== 'PBKDF2-SHA256' || !global.crypto || !global.crypto.subtle) return false;
    const iterations = validPbkdf2Iterations(verifier.iterations);
    if (!iterations) return false;
    try {
      const bits = await derivePasswordBits(password, base64ToBytes(verifier.salt), iterations);
      const actual = bytesToBase64(new Uint8Array(bits));
      const expected = String(verifier.hash || '');
      let diff = actual.length ^ expected.length;
      for (let i = 0; i < actual.length; i += 1) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
      return diff === 0;
    } catch (_) { return false; }
  }

  // توقيع حمولة جلسة الأوفلاين (بند 8، إصلاح C): HMAC-SHA256
  // بمفتاح مشتق من كلمة المرور نفسها عبر PBKDF2 بملح وغرض
  // مختلفين عن المحقّق — المفتاح لا يُحفظ أبدًا، والتوقيع
  // يُعاد حسابه عند كل دخول أوفلاين من كلمة المرور المدخلة.
  // أي تعديل للدور/المعرّف/الانتهاء في localStorage (devtools)
  // يفشل التحقق. بلا WebCrypto يرجع null فيسقط المستدعي
  // للمسار القديم المقيّد بـ24 ساعة. تحذير صريح: من يعرف كلمة
  // المرور يستطيع التوقيع — كلمة المرور هي الاعتماد نفسه،
  // والتوقيع يوقف العبث بالمخزّن لا من يملك الاعتماد؛ ودور
  // الخادم عند المزامنة هو الحكم النهائي (revalidateOfflineSessionRole).
  const SESSION_SIG_PURPOSE = 'matgar-offline-session-sig-v1';
  function sessionSignaturePayload(payload) {
    const p = payload && typeof payload === 'object' ? payload : {};
    return JSON.stringify({
      u: String(p.username || ''), id: String(p.userId || ''),
      r: String(p.role || ''), e: Number(p.expiresAt) || 0
    });
  }
  async function createSessionSignature(password, payload) {
    if (!global.crypto || !global.crypto.subtle || typeof global.btoa !== 'function') return null;
    try {
      const iterations = PBKDF2_ITERATIONS;
      const salt = global.crypto.getRandomValues(new Uint8Array(16));
      const bits = await derivePasswordBits(SESSION_SIG_PURPOSE + ':' + String(password), salt, iterations);
      const key = await global.crypto.subtle.importKey(
        'raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const tag = await global.crypto.subtle.sign(
        'HMAC', key, new TextEncoder().encode(sessionSignaturePayload(payload)));
      return { algo: 'PBKDF2-HMAC-SHA256', iterations, salt: bytesToBase64(salt), tag: bytesToBase64(new Uint8Array(tag)) };
    } catch (_) { return null; }
  }
  async function verifySessionSignature(password, payload, signature) {
    if (!signature || signature.algo !== 'PBKDF2-HMAC-SHA256'
      || !global.crypto || !global.crypto.subtle) return false;
    const iterations = validPbkdf2Iterations(signature.iterations);
    if (!iterations) return false;
    try {
      const bits = await derivePasswordBits(SESSION_SIG_PURPOSE + ':' + String(password),
        base64ToBytes(signature.salt), iterations);
      const key = await global.crypto.subtle.importKey(
        'raw', bits, { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
      return await global.crypto.subtle.verify(
        'HMAC', key, base64ToBytes(signature.tag),
        new TextEncoder().encode(sessionSignaturePayload(payload)));
    } catch (_) { return false; }
  }

  // حجز فاتورة معلّقة عبر الأجهزة (المرحلة 3-4): الاسترجاع حجز
  // على مستند المعلّقة نفسه لا حالة محلية — جهازان يسترجعان
  // نفس المعلّقة فيُباعا مرتين. الحجز resumedById/resumedAtMs،
  // بمهلة 30 دقيقة (إغلاق صفحة بلا تحرير لا يحبسها للأبد)،
  // والبيع الناجح يحذفها فيُبطل الحجز. أوفلاين لا حجز — الحارس
  // المحلي (الطابور) وحده.
  const PARKED_CLAIM_TTL_MS = 30 * 60 * 1000;
  function parkedClaimStatus(order, uid, nowMs) {
    const o = order && typeof order === 'object' ? order : {};
    if (isDeletedFlag(o.deleted)) return { state: 'gone' };
    const by = String(o.resumedById || '');
    const at = parseArabicNumber(o.resumedAtMs) || 0;
    const now = Number(nowMs) || Date.now();
    // 15: حجز مستقبلي بأكثر من 5 دقائق (ساعة جهاز متقدمة) لا
    // يحبس المعلّقة حتى تلحقها الساعات الأخرى — يُعامل حرًا.
    if (!by || !at || at - now > 5 * 60 * 1000 || now - at > PARKED_CLAIM_TTL_MS) return { state: 'free' };
    if (by === String(uid || '')) return { state: 'mine' };
    return { state: 'theirs', byName: String(o.resumedByName || o.createdByName || 'كاشير آخر') };
  }

  // حدود حجم النسخة الاحتياطية السحابية: مستند Firestore حدّه 1MB، والنسخة
  // الكاملة في مستند واحد كانت تفشل بصمت عند تجاوزه. القرار هنا نقي قابل
  // للاختبار: فوق الحد الآمن لا تُكتب النسخة أصلًا ويُنصح بالتنزيل، وقرب
  // الحد تحذير قبل الكتابة.
  const CLOUD_BACKUP_WARN_BYTES = 750000;
  const CLOUD_BACKUP_MAX_BYTES = 950000;
  /* ================= النسخ الاحتياطي السحابي والمُجزأ ================= */
  function estimateJsonBytes(value) {
    const text = JSON.stringify(value) || '';
    return typeof TextEncoder !== 'undefined'
      ? new TextEncoder().encode(text).length
      : text.length;
  }
  function cloudBackupDecision(bytes) {
    const size = Number(bytes) || 0;
    if (size > CLOUD_BACKUP_MAX_BYTES) return 'too-large';
    if (size > CLOUD_BACKUP_WARN_BYTES) return 'warn';
    return 'ok';
  }
  // تجزئة نص نسخة احتياطية لأجزاء تحت حد مستند Firestore (المرحلة 3-6):
  // النسخة الكاملة في مستند واحد كانت تفشل فوق 950KB. كل جزء نص JSON
  // خام (بلا ترميز إضافي) بحد بايتات آمن 600KB، والتجميع لصق بالترتيب.
  const BACKUP_CHUNK_MAX_BYTES = 600000;
  function splitBackupText(text, maxBytes) {
    const source = String(text ?? '');
    const limit = Math.max(1, Number(maxBytes) || BACKUP_CHUNK_MAX_BYTES);
    if (estimateJsonBytes(source) <= limit) return [source];
    const chunks = [];
    let rest = source;
    while (rest) {
      let low = 1, high = rest.length, best = 1;
      while (low <= high) {
        const mid = Math.floor((low + high) / 2);
        if (estimateJsonBytes(rest.slice(0, mid)) <= limit) { best = mid; low = mid + 1; }
        else high = mid - 1;
      }
      chunks.push(rest.slice(0, best));
      rest = rest.slice(best);
    }
    return chunks;
  }
  function joinBackupChunks(chunks) {
    return (Array.isArray(chunks) ? chunks : []).map(chunk => String(chunk ?? '')).join('');
  }
  // ملخص نسخة قبل استعادتها للتأكيد الصريح: اسم الملف وتاريخها وعدد
  // سجلاتها، حتى يعرف المدير ما الذي سيستبدل بياناته قبل الضغط.
  // نسخة قديمة بلا exportedAt = «بلا تاريخ» لا تعطل التأكيد ولا
  // القائمة؛ وحقول غير مصفوفات تُعدّ صفرًا لا تكسر الملخص.
  // ح-7: اكتمال النسخة معلن صراحة في حمولتها — «كاملة» فقط إن قالت
  // complete: true؛ جزئية صريحة أو قديمة بلا وسم تُستعاد دمجًا بلا
  // حذف (mergeOnly)، لأن نسخة نافذة 90 يومًا بلا وسم تبدو كاملة
  // فتمسح الأقدم عند استعادتها كأنها كاملة.
  function backupCompleteness(data) {
    const d = data && typeof data === 'object' ? data : {};
    const windowStartMs = Number(d.windowStartMs) || 0;
    if (d.complete === true) {
      return { status: 'complete', complete: true, partial: false, mergeOnly: false, windowStartMs: 0, label: 'نسخة كاملة — كل التاريخ' };
    }
    if (d.partial === true || d.complete === false) {
      return {
        status: 'partial', complete: false, partial: true, mergeOnly: true, windowStartMs,
        label: windowStartMs > 0
          ? `نسخة جزئية — تغطي من ${new Date(windowStartMs).toLocaleDateString('ar-EG')} فقط؛ بيانات أقدم من ذلك ليست فيها`
          : 'نسخة جزئية — نافذة محدودة؛ بيانات أقدم من ذلك ليست فيها'
      };
    }
    return { status: 'unknown', complete: false, partial: false, mergeOnly: true, windowStartMs: 0, label: 'اكتمال النسخة غير معلن (نسخة قديمة بلا وسم) — ستُستعاد دمجًا بلا حذف' };
  }
  function backupRestoreSummary(data, fileName) {
    const name = String(fileName || '').trim() || 'نسخة احتياطية';
    const ms = Number(data && data.exportedAt);
    const dateText = Number.isFinite(ms) && ms > 0
      ? new Date(ms).toLocaleString('ar-EG')
      : 'بلا تاريخ';
    const countOf = key => Array.isArray(data && data[key]) ? data[key].length : 0;
    const parts = [`${countOf('products')} منتج`, `${countOf('sales')} فاتورة`];
    const extra = [
      ['moves', 'حركة مخزون'], ['shifts', 'وردية'],
      ['expenses', 'مصروف'], ['customers', 'عميل'],
      ['saleCosts', 'لقطة تكلفة']
    ];
    for (const [key, label] of extra) {
      const count = countOf(key);
      if (count) parts.push(`${count} ${label}`);
    }
    // سجل التدقيق محفوظ في الملف مرجعًا ولا يُستعاد (المرحلة 3-6).
    if (countOf('auditLog')) parts.push(`${countOf('auditLog')} قيد تدقيق (في الملف فقط)`);
    // ح-7: الملخص يصرّح بالاكتمال والدمج قبل أي تأكيد استعادة.
    const completeness = backupCompleteness(data);
    return { name, dateText, countsText: parts.join('، '), completeness, partial: completeness.partial, mergeOnly: completeness.mergeOnly, completenessText: completeness.label };
  }

  // ح-3: استعادة محلية (بلا سحابة) بنفس قواعد restoreBackup
  // السحابية: جزئية/بلا وسم تدمج بلا حذف في كل المجموعات —
  // ومنها الفئات والمورّدون والتكاليف والعملاء وقيود المردود،
  // وكانت تُستبدل أو تُهمل محليًا رغم وسم «دُمجت بلا حذف».
  // كاملة معلنة تستبدل ما أعلنت اكتماله فقط (معلقة/ورديات/قيود
  // لها أعلامها)، وحقل غائب لا يمس الحالي أبدًا. دالة نقية:
  // ترجع المجموعات الجديدة، والحفظ للمستدعي.
  function mergeLocalBackupRestore(current, data) {
    const cur = current || {};
    const backup = data || {};
    const complete = backup.complete === true;
    const mergeBy = (existing, incoming, keyOf) => {
      const byKey = new Map();
      (Array.isArray(existing) ? existing : []).forEach(item => {
        if (item) byKey.set(keyOf(item) || `__noid-${byKey.size}`, item);
      });
      (Array.isArray(incoming) ? incoming : []).forEach(item => {
        if (item) byKey.set(keyOf(item) || `__new-${byKey.size}`, item);
      });
      return [...byKey.values()];
    };
    const byId = item => (item.id !== undefined && item.id !== null && String(item.id) !== '')
      ? String(item.id) : '';
    // مجموعة واحدة: غائبة تبقى، معلنة الاكتمال تُستبدل كما هي
    // (لا إسقاط صامت لمكرر معرّف)، غيرها تدمج. الفئات والعملاء
    // وحدهم يُدمج مكررهم عند الاستبدال كما تفعل السحابة.
    const restoreList = (name, replaceAllowed, keyOf, normalize, dedupeOnReplace) => {
      if (!Array.isArray(backup[name])) return Array.isArray(cur[name]) ? cur[name] : [];
      const incoming = normalize ? backup[name].map(normalize).filter(Boolean) : backup[name];
      if (!replaceAllowed) return mergeBy(cur[name], incoming, keyOf);
      return dedupeOnReplace ? mergeBy([], incoming, keyOf) : [...incoming];
    };
    const products = restoreList('products', complete, byId, item => {
      if (!item || typeof item !== 'object') return item;
      const { buyPrice: _ignored, ...clean } = item;
      return clean;
    });
    // التكلفة: مصفوفة معلنة تستبدل في الكاملة فقط؛ مستخرجة من
    // buyPrice قديمة على الأصناف تدمج دائمًا ولا تحذف تكلفة قائمة.
    let productCosts;
    if (Array.isArray(backup.productCosts)) {
      productCosts = restoreList('productCosts', complete, byId);
    } else {
      const extracted = (Array.isArray(backup.products) ? backup.products : [])
        .filter(item => item && item.id !== undefined && item.buyPrice !== undefined)
        .map(item => ({ id: item.id, buyPrice: Math.max(0, legacyNum(item.buyPrice)) }));
      productCosts = extracted.length
        ? mergeBy(cur.productCosts, extracted, byId)
        : (Array.isArray(cur.productCosts) ? cur.productCosts : []);
    }
    return {
      products,
      sales: restoreList('sales', complete, byId),
      moves: restoreList('moves', complete && Array.isArray(backup.moves), byId),
      categories: restoreList('categories', complete && Array.isArray(backup.categories),
        name => String(name),
        item => String((item && typeof item === 'object' ? item.name : item) || '').trim() || null, true),
      suppliers: restoreList('suppliers', complete && Array.isArray(backup.suppliers),
        item => byId(item) || String(item.name || ''),
        item => (typeof item === 'string' ? { name: item } : item)),
      parked: restoreList('parked', complete && backup.parkedComplete === true, byId),
      expenses: restoreList('expenses', complete && Array.isArray(backup.expenses), byId),
      shifts: restoreList('shifts', complete && backup.shiftsComplete === true, byId),
      // عميل قديم معرّفه لا يساوي تليفونه: المفتاح هو التليفون
      // كما في السحابة، فلا يتكرر العميل نفسه بمعرّفين.
      customers: restoreList('customers', complete && Array.isArray(backup.customers),
        item => String(item.phone || item.id || ''),
        item => (item && typeof item === 'object' && item.phone
          ? { ...item, id: String(item.phone) } : item), true),
      productCosts,
      purchaseOrders: restoreList('purchaseOrders', complete && Array.isArray(backup.purchaseOrders), byId),
      stockCounts: restoreList('stockCounts', complete && Array.isArray(backup.stockCounts), byId),
      // لقطات تكلفة وقت البيع (المرحلة 3-3): معرّفها معرّف فاتورتها.
      saleCosts: restoreList('saleCosts', complete && Array.isArray(backup.saleCosts), byId),
      // دفتر الخزينة والآجل (المرحلة 4): يُستبدل في الكاملة
      // المعلن اكتمالها فقط، وإلا يُدمج — نسخة مقصوصة لا تمسح.
      ledgerMoves: restoreList('ledgerMoves',
        complete && backup.ledgerMovesComplete === true, byId),
      // قيد المردود معرّفه حتمي من فاتورته كما تنشئه المعاملة:
      // مكرر لنفس الفاتورة أوله المعتمد، فلا يتضاعف المردود.
      returnAdjustments: (() => {
        if (!Array.isArray(backup.returnAdjustments)) {
          return Array.isArray(cur.returnAdjustments) ? cur.returnAdjustments : [];
        }
        const seen = new Set();
        const incoming = backup.returnAdjustments.filter(item => {
          const saleId = item && typeof item === 'object' ? String(item.saleId || '') : '';
          if (!saleId || seen.has(saleId)) return !saleId;
          seen.add(saleId);
          return true;
        }).map(item => (item && item.saleId
          ? { ...item, id: `${item.saleId}_return` } : item));
        const keyOf = item => String(item.saleId || item.id || '');
        return complete && backup.returnAdjustmentsComplete === true
          ? mergeBy([], incoming, keyOf)
          : mergeBy(cur.returnAdjustments, incoming, keyOf);
      })()
    };
  }


  /* ===== صحة النظام وسجل الأخطاء =====
     أي خطأ في النظام ولو بسيطًا يجب أن يظهر للمدير في لوحة صحة النظام
     بدل أن يضيع في console أو toast عابر. السجل محلي محدود (آخر 50
     نوع خطأ) ويبقى بعد التحديث في localStorage عند المستدعي؛ التكرار
     نفسه يُجمَّع بعدّاد حتى لا يُغرق السجل. الرسائل تُنقّى من البريد
     وكلمات السر والرموز الطويلة قبل الحفظ، ولا تُحفظ أي بيانات حساسة.
     الفحوص حساب نقي من الحالة المحمّلة والقياسات الموجودة — صفر قراءات
     Firestore إضافية؛ فحص الاتصال الحي بزر صريح عند المستدعي فقط. */
  const HEALTH_ERROR_LOG_MAX = 50;
  /* ================= صحة النظام ================= */
  function sanitizeHealthMessage(value) {
    let text = String(value === null || value === undefined ? '' : value);
    text = text.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[بريد مخفي]');
    text = text.replace(/(password|passwd|pwd|باسورد|كلمة المرور|كلمه المرور)\s*[:=]?\s*\S+/gi, '$1 [مخفي]');
    text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[رمز مخفي]');
    // خطوة 7 (بند 25): هواتف العملاء لا تبقى في سجل صحة محلي —
    // تسلسل 10 أرقام فأكثر (بفواصل/مسافات/+ اختياري) يُخفى،
    // وأرقام الفواتير والمبالغ القصيرة تبقى للتشخيص.
    text = text.replace(/\+?\d[\d\s-]{8,}\d/g, match =>
      match.replace(/\D/g, '').length >= 10 ? '[هاتف مخفي]' : match);
    text = text.replace(/\s+/g, ' ').trim();
    return text.slice(0, 300);
  }
  function addHealthError(list, entry, nowMs, maxEntries) {
    const now = Number(nowMs) || Date.now();
    const max = Math.max(1, Number(maxEntries) || HEALTH_ERROR_LOG_MAX);
    const source = sanitizeHealthMessage(entry && entry.source).slice(0, 80) || 'النظام';
    const message = sanitizeHealthMessage(entry && entry.message) || 'خطأ غير معروف';
    const existing = (Array.isArray(list) ? list : [])
      .filter(item => item && item.source && item.message)
      .map(item => ({ ...item }));
    const index = existing.findIndex(item => item.source === source && item.message === message);
    let record;
    if (index >= 0) {
      record = { ...existing[index], count: (Number(existing[index].count) || 1) + 1, lastAt: now };
      existing.splice(index, 1);
    } else {
      record = { source, message, at: now, lastAt: now, count: 1 };
    }
    return [record, ...existing].slice(0, max);
  }
  function healthErrorSummary(list) {
    const items = (Array.isArray(list) ? list : []).filter(Boolean);
    return {
      distinct: items.length,
      occurrences: items.reduce((sum, item) => sum + (Number(item.count) || 1), 0),
      latestAt: items.reduce((max, item) => Math.max(max, Number(item.lastAt || item.at) || 0), 0)
    };
  }
  // تصنيف أخطاء السجل بالنسبة لآخر نجاح للعملية نفسها قدر الإمكان:
  // مزامنة سحابية عامة لا تثبت أن عملية أخرى (مثل حفظ الإعدادات)
  // عادت تعمل — فخطأ حفظ إعدادات لا يُوسم «قديمًا» لمجرد أن مزامنة
  // مبيعات نجحت بعده. المعامل الثالث خريطة اختيارية
  // {مصدر الخطأ: آخر نجاح موثّق له بالمللي ثانية}؛ إن وُجدت فهي
  // الحَكَم: الخطأ قديم فقط إن نجحت عمليته نفسها بعد آخر وقوع له،
  // وبلا نجاح موثّق لعمليته يبقى حديثًا مهما نجحت عمليات أخرى.
  // بلا الخريطة (متصلون قدامى) يبقى السلوك القديم: آخر مزامنة
  // عامة هي الحَكَم، لأن markCloudSyncSuccess تُسجَّل عند التحميل
  // والحفظ والاشتراكات أيضًا لا عند مزامنة الأوفلاين وحدها.
  // لا فحص استباقي لكتابة العدّاد هنا: التحقق من كتابة عدّاد
  // الفواتير يتطلب كتابة فعلية تستهلك رقم فاتورة وتخاطر بتكراره؛
  // دليله بدلًا من ذلك نجاح البيع نفسه (تقدّم أرقام الفواتير)
  // وآخر مزامنة ناجحة، وهما ظاهران في اللوحة أصلًا.
  function healthErrorFreshness(list, lastSyncAt, lastSuccessBySource) {
    const items = (Array.isArray(list) ? list : []).filter(Boolean);
    const syncAt = Number(lastSyncAt) || 0;
    const perSource = lastSuccessBySource && typeof lastSuccessBySource === 'object'
      ? lastSuccessBySource : null;
    const hasPerSource = !!perSource && Object.keys(perSource).length > 0;
    const isStale = item => {
      const lastAt = Number(item.lastAt || item.at) || 0;
      if (hasPerSource) {
        const ownSuccess = Number(perSource[item.source]) || 0;
        return ownSuccess > 0 && lastAt <= ownSuccess;
      }
      return syncAt > 0 && lastAt <= syncAt;
    };
    const stale = items.filter(isStale);
    const fresh = items.filter(item => !isStale(item));
    const count = rows => rows.reduce((sum, item) => sum + (Number(item.count) || 1), 0);
    return {
      fresh, stale,
      freshOccurrences: count(fresh), staleOccurrences: count(stale),
      freshLatestAt: fresh.reduce((max, item) => Math.max(max, Number(item.lastAt || item.at) || 0), 0)
    };
  }
  function healthAgeLabel(fromMs, nowMs) {
    const from = Number(fromMs) || 0;
    if (!from) return 'غير معروف';
    const diff = Math.max(0, (Number(nowMs) || Date.now()) - from);
    const minutes = Math.floor(diff / 60000);
    if (minutes < 1) return 'الآن';
    if (minutes < 60) return `منذ ${minutes} دقيقة`;
    const hours = Math.floor(minutes / 60);
    if (hours < 48) return `منذ ${hours} ساعة`;
    return `منذ ${Math.floor(hours / 24)} يوم`;
  }

  // فحوص صحة شاملة: كل فحص حالة (ok/warn/bad/info) وتفصيل عربي قصير
  // وما يفعله المدير. الصلاحيات تُفرض هنا كخط دفاع أخير مثل ملخص
  // المتابعة: النسخ الاحتياطي والمخزون للمدير فقط، وأي دور آخر لا يرى
  // إلا ورديته وطلبات مطبخه هو. المدخلات كلها من الحالة المحمّلة.
  function systemHealthChecks(input) {
    const data = input || {};
    const nowMs = Number(data.nowMs) || Date.now();
    const isAdmin = !!data.isAdmin;
    const userId = String(data.currentUserId || '');
    const checks = [];
    const add = (id, title, status, detail, action) =>
      checks.push({ id, title, status, detail: detail || '', action: action || '' });

    // ج: «متصل» لا تثبتها قاعدة بيانات مهيأة — بل مزامنة ناجحة
    // فعلية قريبة (أو زر «فحص الاتصال الآن»)، وإلا تحذير صريح.
    const lastSyncAt = Number(data.lastSyncAt) || 0;
    const syncFresh = lastSyncAt > 0 && (nowMs - lastSyncAt) <= 24 * 60 * 60 * 1000;
    if (!data.online) {
      add('connection', 'الاتصال بقاعدة البيانات', 'warn',
        'بدون إنترنت — العمل المحلي مستمر والمبيعات تُحفظ في طابور المزامنة',
        'تحقق من الشبكة؛ ستتم المزامنة تلقائيًا عند عودتها');
    } else if (data.cloud && syncFresh) {
      add('connection', 'الاتصال بقاعدة البيانات', 'ok', 'متصل بقاعدة البيانات السحابية');
    } else if (data.cloud) {
      add('connection', 'الاتصال بقاعدة البيانات', 'warn',
        lastSyncAt
          ? `الاتصال غير مثبَت — آخر مزامنة ناجحة ${healthAgeLabel(lastSyncAt, nowMs)} رغم توفر الشبكة`
          : 'الاتصال غير مثبَت — لم تُسجَّل مزامنة ناجحة بعد على هذا الجهاز',
        'اضغط «فحص الاتصال الآن» للتأكد من الوصول للسحابة');
    } else if (data.storageMode === 'browser' || data.storageMode === 'claude') {
      add('connection', 'الاتصال بقاعدة البيانات', 'warn',
        'الحفظ محلي على هذا الجهاز فقط — البيانات لا تصل للأجهزة الأخرى',
        'تحقق من إعدادات Firebase والاتصال بالسحابة');
    } else {
      add('connection', 'الاتصال بقاعدة البيانات', 'bad',
        'الإنترنت متاح لكن قاعدة البيانات السحابية غير متاحة',
        'حدّث الصفحة؛ إن استمرت المشكلة راجع سجل الأخطاء بالأسفل');
    }

    const latency = Number(data.lastSyncLatencyMs);
    const latencyText = Number.isFinite(latency) && latency >= 0 && data.lastSyncLatencyMs !== null && data.lastSyncLatencyMs !== undefined
      ? ` · زمن آخر فحص اتصال ${Math.round(latency)} مللي ثانية` : '';
    if (!lastSyncAt) {
      add('lastSync', 'آخر مزامنة ناجحة', 'warn',
        `لم تُسجَّل مزامنة سحابية ناجحة على هذا الجهاز بعد${latencyText}`,
        isAdmin ? 'اضغط «فحص الاتصال الآن» للتأكد من الوصول للسحابة' : 'أخبر المدير إن استمرت المشكلة');
    } else if (nowMs - lastSyncAt > 24 * 60 * 60 * 1000) {
      add('lastSync', 'آخر مزامنة ناجحة', 'warn',
        `آخر مزامنة ناجحة ${healthAgeLabel(lastSyncAt, nowMs)}${latencyText}`,
        'تحقق من الاتصال وحدّث الصفحة');
    } else {
      add('lastSync', 'آخر مزامنة ناجحة', 'ok',
        `آخر مزامنة ناجحة ${healthAgeLabel(lastSyncAt, nowMs)}${latencyText}`);
    }

    const queueItems = (Array.isArray(data.queueItems) ? data.queueItems : []).filter(Boolean);
    // سجل قديم بلا حالة يُعامل كمعلّق (2026-12-21) مثل المؤشر والعدّاد؛
    // «غير معروف» تبقى للحالة النصية الغريبة فقط، لا للسجل بلا حالة.
    const queuePending = queueItems.filter(item => item.status === 'pending' || item.status === 'syncing' || !item.status);
    const queueFailed = queueItems.filter(item => item.status === 'failed');
    const queueUnknown = queueItems.filter(item =>
      item.status && !['pending', 'syncing', 'failed'].includes(item.status));
    // هـ: createdAt عربي/ISO/Timestamp يُقرأ بقيمته لا Number()
    // (NaN كان يُسقط عمر أقدم عملية بصمت).
    const queueOldest = [...queuePending, ...queueFailed]
      .reduce((oldest, item) => {
        const at = overviewTimestamp(item.createdAt);
        return Math.min(oldest, at > 0 ? at : Infinity);
      }, Infinity);
    const queueAge = Number.isFinite(queueOldest) ? `، أقدمها ${healthAgeLabel(queueOldest, nowMs)}` : '';
    if (data.queueReadFailed) {
      add('queue', 'عمليات دون اتصال', 'warn',
        'تعذرت قراءة طابور المزامنة على هذا الجهاز — لا نعرف إن كانت هناك عمليات معلقة',
        'حدّث الصفحة؛ إن استمرت المشكلة راجع سجل الأخطاء بالأسفل');
    } else if (queueFailed.length) {
      const reason = sanitizeHealthMessage((queueFailed.find(item => item.lastError) || {}).lastError);
      add('queue', 'عمليات دون اتصال', 'bad',
        `${queueFailed.length} عملية فشلت ولم تصل للسحابة${queuePending.length ? ` و${queuePending.length} بانتظار المزامنة` : ''}${queueAge}${reason ? ` · آخر سبب: ${reason}` : ''}`,
        'افتح مركز المزامنة من الإعدادات، راجع السبب، ثم أعد المحاولة');
    } else if (queueUnknown.length) {
      add('queue', 'عمليات دون اتصال', 'warn',
        `${queueUnknown.length} عملية بحالة غير معروفة في طابور المزامنة`,
        'افتح مركز المزامنة من الإعدادات وراجعها');
    } else if (queuePending.length) {
      add('queue', 'عمليات دون اتصال', 'warn',
        `${queuePending.length} عملية بانتظار المزامنة ولم تصل للسحابة بعد${queueAge}`,
        data.online ? 'افتح مركز المزامنة من الإعدادات واضغط «مزامنة الآن»' : 'ستتم مزامنتها تلقائيًا عند عودة الإنترنت');
    } else {
      add('queue', 'عمليات دون اتصال', 'ok', 'لا عمليات معلقة — كل شيء وصل للسحابة');
    }

    if (isAdmin && data.backup) {
      // ب: فشل النسخة مرئي — آخر محاولة فاشلة أحدث من آخر ناجحة
      // تحذير لا معلومة؛ والتنزيل اليدوي وحده يبقى معلومة.
      const lastBackupAt = parseArabicNumber(data.backup.lastSuccessAt) || 0;
      const lastBackupFail = parseArabicNumber(data.backup.lastFailureAt) || 0;
      if (lastBackupFail > lastBackupAt) {
        add('backup', 'النسخة الاحتياطية', 'warn',
          lastBackupAt
            ? `آخر محاولة نسخ فشلت ${healthAgeLabel(lastBackupFail, nowMs)} — آخر نسخة ناجحة ${healthAgeLabel(lastBackupAt, nowMs)}`
            : `آخر محاولة نسخ فشلت ${healthAgeLabel(lastBackupFail, nowMs)} — لا توجد نسخة ناجحة بعد على هذا الجهاز`,
          'أعد تنزيل النسخة من الإعدادات وراجع سجل الأخطاء بالأسفل');
      } else {
        add('backup', 'النسخة الاحتياطية', 'info',
          lastBackupAt ? `آخر نسخة ناجحة ${healthAgeLabel(lastBackupAt, nowMs)}` : 'لا توجد نسخة ناجحة بعد على هذا الجهاز',
          'نزّل نسخة يدويًا من الإعدادات عند الحاجة');
      }
    }

    if (isAdmin && data.cloudBackup) {
      // ب: النسخ السحابية فحص مستقل — نجاحها من الإعدادات
      // السحابية (عبر الأجهزة) وفشلها من هذا الجهاز.
      const lastCloudAt = parseArabicNumber(data.cloudBackup.lastSuccessAt) || 0;
      const lastCloudFail = parseArabicNumber(data.cloudBackup.lastFailureAt) || 0;
      if (lastCloudFail > lastCloudAt) {
        add('cloudBackup', 'النسخة الاحتياطية السحابية', 'warn',
          lastCloudAt
            ? `آخر نسخة سحابية فشلت ${healthAgeLabel(lastCloudFail, nowMs)} — آخر ناجحة ${healthAgeLabel(lastCloudAt, nowMs)}`
            : `آخر نسخة سحابية فشلت ${healthAgeLabel(lastCloudFail, nowMs)} — لا توجد نسخة سحابية ناجحة بعد`,
          'أعد إنشاء النسخة السحابية من الإعدادات وراجع سجل الأخطاء بالأسفل');
      } else {
        add('cloudBackup', 'النسخة الاحتياطية السحابية', 'info',
          lastCloudAt ? `آخر نسخة سحابية ناجحة ${healthAgeLabel(lastCloudAt, nowMs)}` : 'لا توجد نسخة سحابية بعد',
          'أنشئ نسخة سحابية من الإعدادات عند الحاجة');
      }
    }

    const openShifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && !isDeletedFlag(shift.deleted) && shift.status === 'open'
        && (isAdmin || String(shift.openedById || '') === userId))
      .sort((a, b) => overviewTimestamp(a.openedAt) - overviewTimestamp(b.openedAt));
    if (!openShifts.length) {
      add('shift', 'الوردية', 'info', 'لا وردية مفتوحة حاليًا');
    } else {
      const oldestShift = openShifts[0];
      const openedAt = overviewTimestamp(oldestShift.openedAt);
      const shiftAgeHours = openedAt ? (nowMs - openedAt) / 3600000 : 0;
      const multi = openShifts.length > 1 ? ` · ${openShifts.length} ورديات مفتوحة` : '';
      if (shiftAgeHours > 72) {
        add('shift', 'الوردية', 'bad',
          `وردية #${oldestShift.shiftNo ?? '—'} مفتوحة ${healthAgeLabel(openedAt, nowMs)}${multi}`,
          'أغلق الوردية إن انتهت؛ بقاؤها مفتوحة يخلط نقد الأيام');
      } else if (shiftAgeHours > 24 || openShifts.length > 1) {
        add('shift', 'الوردية', 'warn',
          `وردية #${oldestShift.shiftNo ?? '—'} مفتوحة ${healthAgeLabel(openedAt, nowMs)}${multi}`,
          'راجع الوردية وأغلقها إن انتهت');
      } else {
        add('shift', 'الوردية', 'ok',
          `وردية #${oldestShift.shiftNo ?? '—'} مفتوحة ${healthAgeLabel(openedAt, nowMs)}`);
      }
    }

    const visibleSales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && !isDeletedFlag(sale.deleted)
        && (isAdmin || String(sale.cashierId || '') === userId));
    const kitchenStatuses = ['new', 'preparing', 'ready'];
    const kitchenPending = visibleSales
      .filter(sale => isActiveSale(sale) && kitchenStatuses.includes(sale.kitchenStatus))
      .sort((a, b) => overviewTimestamp(a.date || a.createdAt) - overviewTimestamp(b.date || b.createdAt));
    if (!kitchenPending.length) {
      add('kitchen', 'طلبات المطبخ', 'ok', 'لا طلبات مطبخ معلقة');
    } else {
      const counts = { new: 0, preparing: 0, ready: 0 };
      kitchenPending.forEach(sale => { counts[sale.kitchenStatus] += 1; });
      const oldest = kitchenPending[0];
      const oldestAt = overviewTimestamp(oldest.date || oldest.createdAt);
      const waitMinutes = oldestAt ? Math.max(0, Math.floor((nowMs - oldestAt) / 60000)) : 0;
      const detail = `${kitchenPending.length} طلب معلق (جديد ${counts.new} · قيد التحضير ${counts.preparing} · جاهز ${counts.ready})، أقدمها #${oldest.invoiceNo ?? '—'} منتظر ${healthAgeLabel(oldestAt, nowMs)}`;
      if (waitMinutes > 240) {
        add('kitchen', 'طلبات المطبخ', 'bad', detail,
          'افتح شاشة المطبخ: حدّث حالة الطلبات القديمة أو سلّمها');
      } else if (waitMinutes > 60) {
        add('kitchen', 'طلبات المطبخ', 'warn', detail,
          'افتح شاشة المطبخ وراجع الطلب الأقدم');
      } else {
        add('kitchen', 'طلبات المطبخ', 'ok', detail);
      }
    }

    if (isAdmin) {
      // نفس حساب المتابعة/التقارير: صنف بوصفة يُقاس بحصص مكوناته
      // لا بكميته هو (صفر غالبًا فكان يظهر نافدًا دائمًا).
      const lowAll = lowStockProducts(data.products);
      const outOfStock = lowAll.filter(product => product.servings <= 0);
      const lowStock = lowAll.filter(product => product.servings > 0);
      const names = list => list.slice(0, 5).map(product => String(product.name || '')).filter(Boolean).join('، ');
      if (outOfStock.length) {
        add('stock', 'المخزون', 'bad',
          `${outOfStock.length} صنف نافد${names(outOfStock) ? `: ${names(outOfStock)}` : ''}${lowStock.length ? ` · و${lowStock.length} صنف منخفض` : ''}`,
          'زوّد المخزون أو أخفِ الأصناف النافدة من المنيو');
      } else if (lowStock.length) {
        add('stock', 'المخزون', 'warn',
          `${lowStock.length} صنف منخفض المخزون${names(lowStock) ? `: ${names(lowStock)}` : ''}`,
          'راجع شاشة المكونات واطلب الناقص قبل نفاده');
      } else {
        add('stock', 'المخزون', 'ok', 'لا أصناف نافدة أو منخفضة المخزون');
      }
    }

    const productCount = (Array.isArray(data.products) ? data.products : [])
      .filter(product => product && !isDeletedFlag(product.deleted)).length;
    // د: نافذة التحميل المقتطعة معلَنة — الورديات/المبيعات
    // الأقدم غير المحمّلة لا تُخفى خلف «سليم».
    const history = (data.history && typeof data.history === 'object') ? data.history : null;
    const truncated = Array.isArray(history && history.truncated) ? history.truncated.filter(Boolean) : [];
    const windowStartMs = Number(history && history.windowStartMs) || 0;
    const windowNote = truncated.length
      ? (windowStartMs > 0
        ? ` · نافذة جزئية تبدأ من ${new Date(windowStartMs).toLocaleDateString('ar-EG')}: ${truncated.join('، ')} الأقدم غير محمّلة`
        : ` · نافذة جزئية: ${truncated.join('، ')} الأقدم غير محمّلة`)
      : '';
    const windowAction = truncated.length
      ? 'من شاشة التقارير اضغط «جلب باقي الفترة» لعرض التاريخ الكامل قبل الحكم على الأرقام القديمة'
      : '';
    if (data.dataLoadFailed) {
      add('data', 'بيانات المحل', 'bad',
        `فشل تحميل بيانات المحل — المعروض قد لا يكون كاملًا${windowNote}`,
        'حدّث الصفحة؛ إن استمرت المشكلة راجع سجل الأخطاء بالأسفل');
    } else if (!productCount) {
      add('data', 'بيانات المحل', 'warn',
        `المنيو فارغ — لا أصناف محمّلة للبيع${windowNote}`,
        windowAction || (isAdmin ? 'استورد المنيو أو أضف أصنافًا من شاشة المنيو' : 'أخبر المدير أن المنيو فارغ'));
    } else if (truncated.length) {
      add('data', 'بيانات المحل', 'warn',
        `${productCount} صنف في المنيو · ${visibleSales.length} فاتورة محمّلة${windowNote}`,
        windowAction);
    } else {
      add('data', 'بيانات المحل', 'ok',
        `${productCount} صنف في المنيو · ${visibleSales.length} فاتورة محمّلة`);
    }

    const sw = data.sw;
    if (!sw || !sw.supported) {
      add('sw', 'نسخة التطبيق والتحديثات', 'warn',
        'غير مدعوم في هذا المتصفح — العمل دون إنترنت والتحديث التلقائي محدودان',
        'استخدم متصفحًا حديثًا مثل Chrome');
    } else if (sw.waiting) {
      add('sw', 'نسخة التطبيق والتحديثات', 'warn',
        'يوجد تحديث جديد بانتظار التفعيل',
        'حدّث الصفحة لتفعيل أحدث نسخة');
    } else if (sw.active) {
      add('sw', 'نسخة التطبيق والتحديثات', 'ok',
        `يعمل${sw.cacheVersion ? ` · إصدار الكاش ${sw.cacheVersion}` : ''}`);
    } else {
      add('sw', 'نسخة التطبيق والتحديثات', 'warn',
        'مسجّل لكنه لم يُفعَّل بعد',
        'حدّث الصفحة مرة واحدة');
    }

    const localBytes = Number(data.localBytes) || 0;
    const quotaBytes = Number(data.quotaBytes) || 0;
    if (!quotaBytes) {
      add('storage', 'التخزين المحلي', 'info', 'حجم التخزين المحلي غير متاح في هذا المتصفح');
    } else {
      const ratio = localBytes / quotaBytes;
      const detail = `المستخدم ${(localBytes / 1024 / 1024).toFixed(2)} ميجابايت من ${(quotaBytes / 1024 / 1024).toFixed(0)} ميجابايت (${Math.round(ratio * 100)}٪)`;
      if (ratio >= 0.95) {
        add('storage', 'التخزين المحلي', 'bad', detail,
          'فرّغ مساحة على الجهاز؛ امتلاء التخزين يوقف الحفظ المحلي');
      } else if (ratio >= 0.8) {
        add('storage', 'التخزين المحلي', 'warn', detail,
          'اقترب التخزين المحلي من الامتلاء — فرّغ مساحة قريبًا');
      } else {
        add('storage', 'التخزين المحلي', 'ok', detail);
      }
    }

    const perfDurations = data.perfDurations || {};
    const loadPerf = perfDurations.loadAll || {};
    if (!Number(loadPerf.samples)) {
      add('perf', 'الأداء', 'info', 'لا قياسات أداء بعد في هذه الجلسة');
    } else if (Number(loadPerf.lastMs) > 8000) {
      add('perf', 'الأداء', 'warn',
        `تحميل البيانات أخذ ${(Number(loadPerf.lastMs) / 1000).toFixed(1)} ثانية آخر مرة`,
        'تحقق من سرعة الشبكة؛ إن تكرر البطء راجع سجل الأخطاء');
    } else {
      add('perf', 'الأداء', 'ok',
        `تحميل البيانات ${Number(loadPerf.lastMs || 0).toFixed(0)} مللي ثانية آخر مرة`);
    }

    const errorSummary = healthErrorSummary(data.errorLog);
    // نجاحات كل عملية على حدة (إن وفّرها المتصل) تحكم التصنيف بدل
    // المزامنة العامة؛ بلا خريطة يبقى الحُكم القديم بالمزامنة العامة.
    const perSource = data.lastSuccessBySource
      && typeof data.lastSuccessBySource === 'object'
      && Object.keys(data.lastSuccessBySource).length > 0
      ? data.lastSuccessBySource : null;
    const freshness = healthErrorFreshness(data.errorLog, lastSyncAt, perSource);
    if (!errorSummary.distinct) {
      add('errors', 'سجل الأخطاء', 'ok', 'لا أخطاء مسجلة على هذا الجهاز');
    } else if (!freshness.fresh.length) {
      // كل المسجل قبل آخر نجاح لعمليته (أو آخر مزامنة عامة بلا
      // خريطة) ولم يتكرر بعدها: أثر قديم (غالبًا قبل إصلاح سببه)
      // لا مشكلة قائمة — معلومة لا تحذير، فلا تبقى شارة الصحة
      // تصرخ بعد أن عاد العمل سليمًا.
      add('errors', 'سجل الأخطاء', 'info',
        perSource
          ? `${freshness.staleOccurrences} خطأ قديم (${freshness.stale.length} نوعًا) وقع قبل آخر نجاح موثَّق للعملية نفسها ولم يتكرر بعدها — غالبًا من قبل إصلاح سببه`
          : `${freshness.staleOccurrences} خطأ قديم (${freshness.stale.length} نوعًا) وقع قبل آخر مزامنة ناجحة ولم يتكرر بعدها — غالبًا من قبل إصلاح سببه`,
        isAdmin ? 'امسح السجل من الأسفل لبدء صفحة نظيفة؛ أي خطأ جديد سيظهر هنا فورًا' : 'لا إجراء مطلوبًا منك');
    } else {
      add('errors', 'سجل الأخطاء', 'warn',
        perSource
          ? `${freshness.freshOccurrences} خطأ مسجل لم ينجح بعده حفظ العملية نفسها (${freshness.fresh.length} نوعًا)، أحدثها ${healthAgeLabel(freshness.freshLatestAt, nowMs)}${freshness.stale.length ? ` · و${freshness.staleOccurrences} خطأ قديم قبلها لم يتكرر` : ''}`
          : `${freshness.freshOccurrences} خطأ مسجل بعد آخر مزامنة ناجحة (${freshness.fresh.length} نوعًا)، أحدثها ${healthAgeLabel(freshness.freshLatestAt, nowMs)}${freshness.stale.length ? ` · و${freshness.staleOccurrences} خطأ قديم قبلها لم يتكرر` : ''}`,
        isAdmin ? 'راجع سجل الأخطاء بالأسفل؛ امسحه بعد معالجة السبب' : 'أخبر المدير بوجود أخطاء مسجلة');
    }

    const badCount = checks.filter(check => check.status === 'bad').length;
    const warnCount = checks.filter(check => check.status === 'warn').length;
    return {
      checks,
      badCount,
      warnCount,
      overall: badCount ? 'bad' : (warnCount ? 'warn' : 'ok')
    };
  }

  /* ===== ملخص واتساب يومي لصاحب المحل =====
     بلا أي API مدفوع وبلا إرسال تلقائي صامت: الزر يفتح wa.me برسالة
     جاهزة، والمدير يضغط إرسال بنفسه داخل واتساب. الأرقام من البيانات
     المحمّلة أصلًا في state — صفر قراءات Firestore إضافية. */
  // تطبيع رقم واتساب إلى صيغة دولية بالأرقام فقط كما يطلب wa.me:
  // يقبل +20… أو 0020… أو المحلي المصري 01… (11 رقمًا) فيحوّله،
  // ويرفض ما عداه (طول 8–15 رقمًا ولا يبدأ بصفر بعد التطبيع).
  /* ================= واتساب ================= */
  function normalizeWhatsappNumber(value) {
    let text = arabicDigitsToLatin(String(value || '').trim())
      .replace(/[\s\-().]/g, '');
    if (text.startsWith('+')) text = text.slice(1);
    else if (text.startsWith('00')) text = text.slice(2);
    if (!/^\d+$/.test(text)) return '';
    if (/^01\d{9}$/.test(text)) text = '20' + text.slice(1);
    if (text.length < 8 || text.length > 15 || text.startsWith('0')) return '';
    return text;
  }
  function dailyWhatsappSummary(input) {
    const data = input || {};
    const nowMs = Number(data.nowMs) || Date.now();
    // حدود اليوم بأيام القاهرة لا أيام الجهاز.
    const startMs = cairoDayStartMs(nowMs);
    const endMs = cairoNextDayStartMs(nowMs);
    const inToday = time => time >= startMs && time < endMs;
    const currency = String(data.currency || 'ج.م');
    const moneyText = amount => formatMoney(amount, currency);

    const todaySales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && isActiveSale(sale)
        && inToday(overviewTimestamp(sale.date || sale.createdAt)));
    const salesTotal = roundMoney(todaySales.reduce((sum, sale) => sum + legacyNum(sale.total), 0));
    const invoiceCount = todaySales.length;
    // فواتير معلقة في طابور الأوفلاين: محفوظة محليًا ولم تصل للسحابة
    // بعد، فلا تدخل في مبيعات اليوم المزامَنة أعلاه — لكن إخفاءها
    // كان يجعل الملخص ناقصًا بصمت. تُعدّ وتُجمع هنا (جزئية حتى
    // المزامنة) وتُذكر صراحة في الرسالة. شكل الطابور: عناصر
    // {type:'SALE', status:'pending'|'syncing', createdAt,
    //  payload:{total, items, soldAtMs}}؛ ويُقبل أيضًا مصفوفة
    // pendingSales بفاتورات عادية {total, date} لمنادٍ آخر.
    const queueSales = [
      ...(Array.isArray(data.queueItems) ? data.queueItems : [])
        .filter(item => item && (item.type === 'SALE' || !item.type)
          && (item.status === 'pending' || item.status === 'syncing'))
        .map(item => item.payload || {}),
      ...(Array.isArray(data.pendingSales) ? data.pendingSales : [])
    ];
    const todayPending = queueSales
      .filter(sale => sale && isActiveSale(sale)
        && inToday(overviewTimestamp(
          sale.soldAtMs || sale.date || sale.createdAt)));
    const pendingCount = todayPending.length;
    const pendingTotal = roundMoney(todayPending.reduce(
      (sum, sale) => sum + legacyNum(sale.total), 0));
    const average = invoiceCount ? roundMoney(salesTotal / invoiceCount) : 0;
    const expensesTotal = roundMoney((Array.isArray(data.expenses) ? data.expenses : [])
      .filter(expense => expense && !isDeletedFlag(expense.deleted)
        && inToday(overviewTimestamp(expense.date)))
      .reduce((sum, expense) => sum + legacyNum(expense.amount), 0));
    const net = roundMoney(salesTotal - expensesTotal);

    const soldMap = new Map();
    todaySales.forEach(sale => {
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        const name = String((item && (item.name || item.nameSnapshot)) || '').trim();
        if (!name) return;
        soldMap.set(name, (soldMap.get(name) || 0) + legacyNum(item.qty));
      });
    });
    const topItem = [...soldMap.entries()]
      .map(([name, qty]) => ({ name, qty }))
      .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ar'))[0] || null;

    const lowStock = lowStockProducts(data.products)
      .map(product => ({
        name: product.name,
        qty: product.servings,
        unit: product.hasRecipe ? 'حصة' : product.unit
      }));

    const shifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && !isDeletedFlag(shift.deleted))
      .sort((a, b) => overviewTimestamp(b.openedAt) - overviewTimestamp(a.openedAt));
    const openShift = shifts.find(shift => shift.status === 'open') || null;
    const lastShift = shifts[0] || null;

    const dateLabel = new Date(nowMs).toLocaleDateString('ar-EG', {
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
    });
    const lines = [
      `ملخص اليوم — ${String(data.storeName || 'مطعم وكافيه العشري')}`,
      dateLabel,
      `المبيعات: ${moneyText(salesTotal)}`,
      `عدد الفواتير: ${invoiceCount}`,
      pendingCount
        ? `فواتير معلقة في طابور الأوفلاين (جزئية حتى المزامنة): ${pendingCount} فاتورة · ${moneyText(pendingTotal)} — غير محسوبة في المبيعات أعلاه`
        : 'فواتير معلقة في طابور الأوفلاين: لا يوجد',
      `متوسط الفاتورة: ${moneyText(average)}`,
      `مصاريف اليوم: ${moneyText(expensesTotal)}`,
      `الصافي (مبيعات - مصاريف): ${moneyText(net)}`,
      topItem
        ? `أفضل صنف: ${topItem.name} (${topItem.qty})`
        : 'أفضل صنف: لا مبيعات بعد اليوم',
      lowStock.length
        ? `تنبيهات مخزون منخفض (${lowStock.length}): ${lowStock.slice(0, 5)
            .map(product => product.qty <= 0 ? `${product.name} (نافد)` : `${product.name} (${product.qty}${product.unit ? ' ' + product.unit : ''})`)
            .join('، ')}${lowStock.length > 5 ? `، و${lowStock.length - 5} صنف آخر` : ''}`
        : 'تنبيهات المخزون: لا توجد أصناف منخفضة',
      openShift
        ? `الوردية: مفتوحة (#${openShift.shiftNo ?? '—'})`
        : `الوردية: مغلقة${lastShift ? ` (آخر وردية #${lastShift.shiftNo ?? '—'})` : ''}`
    ];
    return {
      salesTotal, invoiceCount, average, expensesTotal, net,
      pendingCount, pendingTotal,
      topItem, lowStock, openShift, message: lines.join('\n')
    };
  }
  // رابط wa.me جاهز أو سبب واضح بالعربية إن لم يُضبط الرقم/كان غير صالح.
  function whatsappDailyLink(input) {
    const data = input || {};
    const digits = normalizeWhatsappNumber(data.ownerWhatsapp);
    if (!digits) {
      return {
        ok: false,
        href: '',
        message: '',
        reason: String(data.ownerWhatsapp || '').trim()
          ? 'رقم واتساب صاحب المحل غير صالح — راجعه من الإعدادات (مثال: 201000000000 أو 01000000000)'
          : 'لم يُضبط رقم واتساب صاحب المحل بعد — أضفه من الإعدادات ثم حاول مرة أخرى'
      };
    }
    const summary = dailyWhatsappSummary(data);
    return {
      ok: true,
      digits,
      summary,
      message: summary.message,
      href: `https://wa.me/${digits}?text=${encodeURIComponent(summary.message)}`
    };
  }
  // لماذا لا يرسل الملخص ملف Excel عبر واتساب؟ رابط wa.me نص فقط
  // ولا يحمل مرفقًا أبدًا — لا معامل ملف فيه ولا API مجاني يرسل
  // ملفًا. التدفق الصحيح: حيث يدعم المتصفح مشاركة الملفات
  // (Web Share API مع canShare) يُشارك ملف Excel + النص مباشرة
  // فيختار المدير واتساب؛ وإلا يُنزَّل الملف أولًا ثم يُفتح واتساب
  // بالنص ويرفق المدير الملف يدويًا من المحادثة.
  function whatsappExcelSharePlan(input) {
    const data = input || {};
    if (data.canShareFiles) {
      return {
        mode: 'share-file',
        note: 'ستُشارك ملف Excel مع نص الملخص مباشرة — اختر واتساب من قائمة المشاركة ثم أرسل'
      };
    }
    return {
      mode: 'download-then-whatsapp',
      note: 'رابط واتساب لا يحمل ملفًا: نُزّل ملف Excel أولًا، ثم سيُفتح واتساب بالنص — أرفق الملف من المحادثة (＋ ← مستند) ثم أرسل'
    };
  }

  /* ===== الوصفات والتكلفة السرية وأوامر الشراء والجرد =====
     الوصفة (مكونات وكميات لكل وحدة مباعة) على مستند الصنف نفسه لأن
     معاملة البيع بيد الكاشير تحتاجها للخصم، أما التكلفة ففي مجموعة
     productCosts للمدير فقط: buyPrice لكل صنف/خامة، وتكلفة الوصفة
     تُحسب منها عند العرض/التقرير. فاتورة الكاشير الجديدة بلا أي
     تكلفة؛ الفواتير القديمة تحمل buyPrice لقطةً تاريخية وتُقرأ كما
     هي في الهامش. كل ما هنا نقي قابل للاختبار بلا DOM ولا Firestore. */
  const PURCHASE_STATUS_LABELS = {
    draft: 'مسودة', sent: 'مُرسل', partial: 'مستلم جزئيًا', received: 'مستلم'
  };
  // رقم عربي قديم («٥٠») يُقرأ بقيمته لا يُصفَّر: Number عليه
  // NaN فيصفّره؛ التحويل العربي أولًا، وNumber احتياطًا لصيغ
  // يقبلها هو وحده («1e3»).
  /* ================= الوصفات والتكاليف ================= */
  function roundQty(value) {
    const parsed = parseArabicNumber(value);
    const number = parsed === null ? Number(value) : parsed;
    return Math.round((number || 0) * 1000000) / 1000000;
  }
  // تطبيع وصفة: دمج تكرار نفس المكون، إسقاط غير الصالح والصنف نفسه،
  // وسقف 50 مكونًا. كمية المكون لكل وحدة مباعة واحدة (قد تكون كسرية:
  // 0.2 كيلو بن مثلًا) بوحدة قياس المكون نفسه.
  function normalizeRecipe(recipe, selfId) {
    const byId = new Map();
    (Array.isArray(recipe) ? recipe : []).forEach(entry => {
      const productId = String((entry && entry.productId) || '').trim();
      const qty = parseArabicNumber(entry && entry.qty);
      if (!productId || productId === String(selfId || '')) return;
      if (qty === null || qty <= 0 || qty > 1000000) return;
      byId.set(productId, roundQty((byId.get(productId) || 0) + qty));
    });
    return [...byId.entries()].slice(0, 50)
      .map(([productId, qty]) => ({ productId, qty }));
  }
  // تحقق صريح لسطور وصفة قبل الحفظ (لا إسقاط صامت): كل سطر يحتاج
  // productId غير فارغ وكمية رقمية > 0. تُستخدم من نموذج المنتج
  // فتُرفض الوصفة الفاسدة برسالة بدل حفظها ناقصة.
  function validateRecipeLines(recipe, selfId) {
    const errors = [];
    (Array.isArray(recipe) ? recipe : []).forEach((entry, index) => {
      const line = index + 1;
      const productId = String((entry && entry.productId) || '').trim();
      const qty = parseArabicNumber(entry && entry.qty);
      // سطر فارغ تمامًا (بلا صنف وبلا كمية) = صف لم يُملأ بعد،
      // يُتجاهل لا يُرفض؛ أما كمية بلا صنف أو صنف بلا كمية فخطأ.
      if (!productId && (qty === null || qty === 0)) return;
      if (!productId) {
        errors.push(`سطر الوصفة ${line}: بلا صنف مكون — اختر صنفًا أو احذف السطر`);
        return;
      }
      if (selfId !== undefined && selfId !== null && productId === String(selfId)) {
        errors.push(`سطر الوصفة ${line}: الصنف لا يمكن أن يكون مكونًا في وصفته`);
        return;
      }
      if (qty === null || qty <= 0 || qty > 1000000) {
        errors.push(`سطر الوصفة ${line} («${productId}»): الكمية يجب أن تكون رقمًا أكبر من صفر`);
      }
    });
    return { valid: errors.length === 0, errors };
  }
  function hasRecipe(product) {
    // وصفة كل مكوناتها غير صالحة ليست وصفة: اعتماد الخام كان
    // يجعل المتاح صفرًا لصنف كميته موجودة.
    return !!(product && normalizeRecipe(product.recipe, product.id).length);
  }
  // خصومات مكونات مجمّعة عبر أسطر البيع وأحجامها: كل سطر
  // { qty, recipe, factor } ومعامل الحجم يضاعف الوصفة (كبير = 1.5×).
  function recipeDeductions(lines) {
    const totals = new Map();
    (Array.isArray(lines) ? lines : []).forEach(line => {
      const soldQty = parseArabicNumber(line && line.qty) || 0;
      const rawFactor = parseArabicNumber(line && line.factor);
      const factor = rawFactor > 0 ? rawFactor : 1;
      normalizeRecipe(line && line.recipe).forEach(ingredient => {
        const need = roundQty(ingredient.qty * factor * soldQty);
        if (need > 0) {
          totals.set(ingredient.productId,
            roundQty((totals.get(ingredient.productId) || 0) + need));
        }
      });
    });
    return [...totals.entries()].map(([productId, qty]) => ({ productId, qty }));
  }
  // تكلفة وحدة من خريطة التكاليف السرية: { id: { buyPrice } } أو
  // { id: رقم } أو مصفوفة مستندات productCosts.
  function costMapOf(productCosts) {
    if (Array.isArray(productCosts)) {
      const map = {};
      productCosts.forEach(entry => {
        if (entry && entry.id !== undefined) map[String(entry.id)] = entry;
      });
      return map;
    }
    return productCosts && typeof productCosts === 'object' ? productCosts : {};
  }
  function costValueOf(productCosts, productId) {
    const entry = costMapOf(productCosts)[String(productId || '')];
    const raw = entry && typeof entry === 'object' ? entry.buyPrice : entry;
    // دفعة 3 (19): تكلفة عربية «١٢» تُقرأ لا تُصفَّر بـ Number().
    const parsed = parseArabicNumber(raw);
    const value = parsed !== null ? parsed : (Number(raw) || 0);
    return Number.isFinite(value) && value > 0 ? roundMoney(value) : 0;
  }
  // تكلفة وصفة وحدة واحدة من تكاليف مكوناتها الحالية (للمدير فقط).
  function recipeUnitCost(recipe, productCosts) {
    return roundMoney(normalizeRecipe(recipe).reduce(
      (sum, ingredient) => sum + ingredient.qty * costValueOf(productCosts, ingredient.productId), 0));
  }
  // تكلفة وحدة صنف: وصفته إن وُجدت، وإلا buyPrice السرية، وإلا
  // buyPrice قديمة على المستند قبل الترحيل (عرض مدير فقط).
  function productUnitCost(product, productCosts) {
    if (!product) return 0;
    if (hasRecipe(product)) return recipeUnitCost(product.recipe, productCosts);
    const secret = costValueOf(productCosts, product.id);
    // دفعة 3 (19): buyPrice عربية على المنتج تُقرأ لا تُصفَّر.
    const legacy = parseArabicNumber(product.buyPrice);
    return secret || roundMoney(Math.max(0, legacy !== null ? legacy : (Number(product.buyPrice) || 0)));
  }
  // تكلفة وحدة سطر فاتورة للهامش: لقطة buyPrice القديمة أولًا (رقم
  // تاريخي دقيق)، ثم وصفة السطر المجمدة بتكاليف اليوم، ثم تكلفة
  // الصنف السرية الحالية. بلا تكلفة معروفة ترجع صفرًا ويُعلَّم ذلك
  // في التقارير بدل اختراع رقم.
  // تكلفة سطر بيع لحظة البيع: لقطة saleCosts أولًا (المرحلة 3-3)،
  // ثم buyPrice قديم على السطر نفسه، ثم وصفة/تكلفة اليوم.
  function saleItemUnitCost(item, productCosts, snapshotCost) {
    if (!item) return 0;
    if (typeof snapshotCost === 'number' && Number.isFinite(snapshotCost) && snapshotCost >= 0) {
      return roundMoney(snapshotCost);
    }
    if (item.buyPrice !== undefined && item.buyPrice !== null && item.buyPrice !== '') {
      // دفعة 3 (19): buyPrice عربية «١٢» تُقرأ لا تُصفَّر بـ Number().
      const parsed = parseArabicNumber(item.buyPrice);
      return roundMoney(Math.max(0, parsed !== null ? parsed : (Number(item.buyPrice) || 0)));
    }
    if (Array.isArray(item.recipe) && item.recipe.length) {
      return recipeUnitCost(item.recipe, productCosts);
    }
    return costValueOf(productCosts, item.productId);
  }
  // دفعة 3 (16/18): تكلفة سطر من لقطة saleCosts — بفهرس السطر
  // أولًا (حجمان لصنف واحد بتكلفتين)، وبـ productId احتياطًا.
  // buildSaleCostSnapshots يبني الخريطة مرة واحدة للتقرير العلوي
  // والدوري معًا بدل بنائها لكل سطر.
  function buildSaleCostSnapshots(saleCosts) {
    const map = new Map();
    (Array.isArray(saleCosts) ? saleCosts : []).forEach(entry => {
      if (!entry || typeof entry !== 'object' || entry.saleId === undefined) return;
      // دفعة 5 (C6): كما في خريطة التقرير الدوري — عربية بقيمتها،
      // وبلا تكلفة رقمية يُسقط السطر فيُعلَّم تقديريًا.
      map.set(String(entry.saleId), (Array.isArray(entry.lines) ? entry.lines : [])
        .filter(line => line && line.productId !== undefined && parseArabicNumber(line.unitCost) !== null)
        .map(line => ({ productId: String(line.productId), unitCost: parseArabicNumber(line.unitCost) })));
    });
    return map;
  }
  function snapshotLineCost(snapLines, item, index) {
    if (!Array.isArray(snapLines) || !snapLines.length) return undefined;
    const byIndex = snapLines[index];
    if (byIndex && byIndex.productId === String(item && item.productId || '')) return byIndex.unitCost;
    const byProduct = snapLines.find(line => line.productId === String(item && item.productId || ''));
    return byProduct ? byProduct.unitCost : undefined;
  }
  // تكلفة سطر بيع من خريطة تكاليف {productId: buyPrice} لحظة البيع
  // (تُستخدم في معاملة البيع، مدير فقط — الكاشير لا يقرأ التكاليف):
  // الوصفة المجمدة كمياتها لكل وحدة نهائية (معامل الحجم مطبَّق
  // فيها أصلًا) فتُجمع كما هي بلا معامل ثانٍ، وإلا تكلفة الصنف نفسه.
  function saleLineUnitCost(line, costById) {
    const costs = costById && typeof costById === 'object' ? costById : {};
    const costOf = id => {
      // دفعة 3 (19): تكلفة نصية عربية تُقرأ لا تُصفَّر.
      const raw = costs[String(id || '')];
      const parsed = parseArabicNumber(raw);
      const value = parsed !== null ? parsed : (Number(raw) || 0);
      return Number.isFinite(value) && value > 0 ? value : 0;
    };
    if (line && Array.isArray(line.recipe) && line.recipe.length) {
      return roundMoney(line.recipe.reduce(
        (sum, ingredient) => sum + ((parseArabicNumber(ingredient.qty) ?? (Number(ingredient.qty) || 0))) * costOf(ingredient.productId), 0));
    }
    return roundMoney(costOf(line && line.productId));
  }
  // تسمية سطر فاتورة: الاسم + الحجم/الإضافات المحفوظة فيه.
  // بنود الفواتير لها صيغتان: القديمة {name, price} (كائن محلي
  // لحظة البيع) والجديدة {nameSnapshot, unitPrice} (مخزنة في
  // Firestore) — وكل عرض يقبل الصيغتين. الإضافات قد تكون كائنات
  // {name} أو نصوصًا في سطور قديمة، فيُقبل الشكلان.
  function saleItemLabel(item) {
    const base = (item && (item.name || item.nameSnapshot)) || '';
    const modifiers = (item && Array.isArray(item.modifiers) ? item.modifiers : [])
      .map(m => (m && (m.name || m)) || '')
      .filter(value => value !== '' && value !== null && value !== undefined)
      .join(' + ');
    const detail = [item && item.size, modifiers].filter(Boolean).join(' · ');
    return detail ? `${base} · ${detail}` : base;
  }
  // فحص مخزون محلي قبل بيع دون اتصال: يجمّع الخصومات لكل مستند
  // كما يفعل الخادم في processSaleRequest، ويرجع رسالة عربية
  // بنفس صيغ رسائل الخادم أو null إن كان المخزون كافيًا.
  // lines: [{ productId, qty, recipe?, factor?, name? }]، وproducts
  // مصفوفة أصناف محلية تشمل المحذوفة ليُميَّز سبب الرفض.
  function checkLocalSaleStock(lines, products) {
    const byId = new Map((Array.isArray(products) ? products : [])
      .filter(p => p && p.id !== undefined && p.id !== null)
      .map(p => [String(p.id), p]));
    const deductions = new Map();
    const add = (id, qty, forName, isIngredient) => {
      const entry = deductions.get(String(id))
        || { totalQty: 0, forName: '', isIngredient: false };
      entry.totalQty = roundQty(entry.totalQty + qty);
      if (forName && !entry.forName) entry.forName = forName;
      entry.isIngredient = entry.isIngredient || isIngredient;
      deductions.set(String(id), entry);
    };
    for (const line of (Array.isArray(lines) ? lines : [])) {
      const productId = String((line && line.productId) || '');
      if (!productId) return 'معرف المنتج مطلوب';
      // دفعة ب (7): كمية كسرية (1.5 كيلو مثلًا، أو سطر قديم)
      // تُطبَّع بقاعدة الكميات نفسها roundQty (6 خانات) لا تُرفض
      // بشرط العدد الصحيح — القواعد تقبل أي رقم موجب، والمخزون
      // والمكونات كسرية أصلًا. الصفر/السالب/غير الرقمي مرفوض كما هو.
      // الكمية النصية/العربية («٢»، «٢٫٥») تُقرأ هنا بنفس دالة
      // البيع الحي parseArabicNumber لا بـ Number (يعطي NaN عليها).
      const qty = roundQty(parseArabicNumber(line && line.qty) ?? NaN);
      if (!Number.isFinite(qty) || qty <= 0) return 'كمية المنتج غير صالحة';
      const product = byId.get(productId);
      if (!product) return 'أحد المنتجات غير موجود';
      if (isDeletedFlag(product.deleted)) return 'أحد المنتجات محذوف';
      // دفعة 5 (B2/C3): صنف قديم بـ active نصي 'false'/'0' كان يمر
      // هنا ثم تموت مزامنته بعد القبض — نفس حارس المعاملة isActiveFlag.
      if (!isActiveFlag(product.active)) return 'المنتج غير متاح للبيع: ' + String(product.name || '');
      const soldName = String((line && (line.baseName || line.name)) || product.name || '');
      const recipe = normalizeRecipe(line && line.recipe);
      const rawFactor = parseArabicNumber(line && line.factor);
      const factor = rawFactor > 0 ? rawFactor : 1;
      if (recipe.length) {
        recipeDeductions([{ qty, recipe, factor }])
          .forEach(deduction => add(deduction.productId, deduction.qty, soldName, true));
      } else {
        // 23: بلا وصفة يخصم معامل الحجم من مخزون الصنف نفسه.
        add(productId, roundQty(qty * factor), '', false);
      }
    }
    for (const [id, entry] of deductions) {
      const product = byId.get(id);
      if (!product) {
        return entry.isIngredient
          ? `مكون الوصفة غير موجود أو محذوف (لازم لصنف: ${entry.forName})`
          : 'أحد المنتجات غير موجود';
      }
      if (isDeletedFlag(product.deleted)) {
        return entry.isIngredient
          ? `مكون الوصفة غير موجود أو محذوف (لازم لصنف: ${entry.forName})`
          : 'أحد المنتجات محذوف';
      }
      // مخزون نصي/عربي قديم («١٠») يُقرأ بقيمته بنفس دالة البيع
      // الحي parseArabicNumber — typeof number كان يرفضه برسالة
      // «ناقصة» المضللة؛ الفاسد فعلًا (null) يُرفض كما هو.
      if (parseArabicNumber(product.qty) === null) {
        return entry.isIngredient
          ? `كمية مخزون المكوّن ناقصة (لازم لصنف: ${entry.forName})`
          : 'كمية المخزون ناقصة لهذا الصنف: ' + String(product.name || '');
      }
      if (roundQty(parseArabicNumber(product.qty)) < entry.totalQty) {
        return entry.isIngredient
          ? `مخزون المكون غير كافٍ: ${String(product.name || '')} (لازم لصنف: ${entry.forName}، المتاح ${roundQty(parseArabicNumber(product.qty))} والمطلوب ${entry.totalQty})`
          : 'المخزون غير كافٍ للمنتج: ' + String(product.name || '');
      }
    }
    return null;
  }
  // ح-6: كميات محجوزة بفواتير الطابور المعلّقة (لم تُزامَن بعد).
  // بلا حجز كان كل بيع أوفلاين يرى نفس الكمية فيُباع آخر قطعة
  // مرتين وتموت الفاتورة الزائدة عند المزامنة بعد قبض الثمن.
  // سجل بلا حالة = معلّق قديم يُحجز؛ failed/done لا يُحجز.
  function queuedReservedQuantities(records) {
    const totals = new Map();
    const add = (id, qty) => {
      if (!id || !(qty > 0)) return;
      totals.set(String(id), roundQty((totals.get(String(id)) || 0) + qty));
    };
    (Array.isArray(records) ? records : []).forEach(record => {
      // ت-8: الحجز للمنتظر فقط (معلّق/قيد إرسال/بلا حالة)؛ حالة
      // مجهولة فاشلة بعد تطبيع الطابور فلا تحجز مخزونًا للأبد.
      const status = record && record.status;
      const text = status ? String(status).trim().toLowerCase() : '';
      if (text && text !== 'pending' && text !== 'syncing') return;
      // 15: pending استنفدت محاولاتها فاشلة نهائية بعد تطبيع
      // الطابور — لا تحجز مخزونًا للأبد ولو وصلت هنا خامًا.
      if (text !== 'syncing' && Number(record && record.attempts) >= 5) return;
      const items = record && record.payload && Array.isArray(record.payload.items)
        ? record.payload.items : [];
      items.forEach(line => {
        // 27: كمية/معامل عربي في الطابور يُحجز بقيمته لا صفرًا.
        const qty = parseArabicNumber(line && line.qty) || 0;
        if (!(qty > 0)) return;
        const recipe = normalizeRecipe(line && line.recipe);
        if (recipe.length) {
          recipeDeductions([{ qty, recipe, factor: line.factor }])
            .forEach(d => add(d.productId, d.qty));
        } else if (line && line.productId) {
          const rawFactor = parseArabicNumber(line.factor);
          const factor = rawFactor > 0 ? rawFactor : 1;
          add(line.productId, roundQty(qty * factor));
        }
      });
    });
    return totals;
  }
  // نسخ من المنتجات بكميات منقوص منها حجز الطابور، للفحص المحلي
  // وحساب المتاح. الكمية غير الرقمية (قديمة ناقصة) تبقى كما هي
  // ليُبلَّغ سببها الصحيح بدل «غير كافٍ» المضللة.
  function productsWithQueuedReservations(products, records) {
    const reserved = queuedReservedQuantities(records);
    if (!reserved.size) return Array.isArray(products) ? products : [];
    return (Array.isArray(products) ? products : []).map(product => {
      // 27: مخزون نصي/عربي قديم تُخصم منه الحجوزات بقيمته؛
      // الفاسد فعلًا يبقى كما هو ليُبلَّغ سببه الصحيح.
      const qty = product ? parseArabicNumber(product.qty) : null;
      if (!product || qty === null) return product;
      const held = reserved.get(String(product.id)) || 0;
      return held > 0 ? { ...product, qty: roundQty(qty - held) } : product;
    });
  }
  // أخطاء مزامنة دائمة: إعادة المحاولة لن تصلحها (5 محاولات بلا
  // داعٍ)، فتُعلَّم فاشلة من أول مرة وتبقى للمراجعة اليدوية.
  // القائمة الصريحة لرسائل ثابتة، والبادئات لرسائل الخادم التي
  // تحمل اسم صنف أو أرقامًا (نفاد المخزون في processSaleRequest).
  const PERMANENT_SYNC_ERROR_MESSAGES = ['insufficient-stock', 'insufficient-payment',
    'insufficient-wallet-balance', 'payment-parts-mismatch', 'invalid-payment-parts',
    'الوردية المحددة ليست مفتوحة',
    'طلب التوصيل يحتاج اسم العميل وتليفونه وعنوانه',
    'طلب تاريخي بخصم نقاط يحتاج عميلًا معروفًا بالتليفون',
    'طلب تاريخي بخصم نقاط غير مفعّل في إعداداته',
    'إكمال طلب تاريخي بخصم نقاط للمدير فقط',
    'رصيد نقاط العميل لا يكفي لإكمال الطلب التاريخي',
    'خصم النقاط في الطلب التاريخي يتجاوز حده الأقصى',
    // دفعة 5 (B8): خطأ نافذة لقطة الـ90 يومًا دائم — إعادة المحاولة
    // 5 مرات بلا داعٍ؛ يبقى للمراجعة اليدوية من أول مرة.
    'تاريخ لقطة البيع دون اتصال خارج النافذة المقبولة'];
  const PERMANENT_SYNC_ERROR_PREFIXES = ['المخزون غير كافٍ', 'مخزون المكون غير كافٍ',
    'كمية المخزون ناقصة', 'كمية مخزون المكوّن ناقصة',
    'مكون الوصفة غير موجود أو محذوف', 'المنتج غير متاح للبيع',
    'وصفة الصنف ناقصة كمية مكون', 'بيانات الصنف ناقصة',
    'لقطة البيع دون اتصال غير متطابقة مع الطلب',
    'أحد المنتجات غير موجود', 'أحد المنتجات محذوف',
    'معرف المنتج مطلوب', 'كمية المنتج غير صالحة'];
  function isPermanentSyncError(message) {
    const text = String(message || '');
    if (!text) return false;
    if (PERMANENT_SYNC_ERROR_MESSAGES.includes(text)) return true;
    return PERMANENT_SYNC_ERROR_PREFIXES.some(prefix => text.startsWith(prefix));
  }
  // م-5: فشل شبكي/مهلة أثناء بيع «متصل شكليًا» (onLine=true
  // والخادم لا يردّ) — يُدرج في الطابور بنفس operationId بدل
  // ضياع البيع. أخطاء الصلاحية/المخزون/التحقق ليست شبكية:
  // إدراجها يخفي خطأً يحتاج تصحيحًا فوريًا من الكاشير.
  const NETWORK_SYNC_ERROR_CODES = ['unavailable', 'deadline-exceeded',
    'operation-timeout', 'resource-exhausted', 'aborted', 'internal'];
  function isNetworkSyncError(error) {
    if (!error) return false;
    const code = String(error.code || '').toLowerCase().replace(/^firestore\//, '');
    if (code === 'permission-denied' || code === 'unauthenticated'
      || code === 'invalid-argument' || code === 'failed-precondition'
      || code === 'not-found' || code === 'already-exists') return false;
    if (NETWORK_SYNC_ERROR_CODES.includes(code)) return true;
    const text = String(error.message || error || '');
    if (!text) return false;
    return /انتهت مهلة|الاتصال بالسحابة غير متاح|لا يوجد اتصال|network|failed to fetch|fetch failed|err_internet|err_network|timed?\s*out|socket|connection (?:closed|reset|refused|lost)|offline/i.test(text);
  }
  // م-7: مهلة مؤقّت إعادة المزامنة = أقرب nextAttemptAt مستقبلي
  // بين المنتظرين (معلّق/بلا حالة، محاولات لم تُستنفد). النصي
  // الرقمي يُقرأ بقيمته والفاسد يُتجاهل (مستحق الآن بعد تطبيع
  // الطابور — ت-8). لا مستقبلي = null فلا مؤقّت.
  function nextOfflineRetryDelayMs(records, nowMs) {
    const now = Number(nowMs) || Date.now();
    let nearest = null;
    (Array.isArray(records) ? records : []).forEach(record => {
      if (!record) return;
      const status = record.status ? String(record.status).trim().toLowerCase() : '';
      if (status && status !== 'pending') return;
      const attempts = Number(record.attempts);
      if (Number.isFinite(attempts) && attempts >= 5) return;
      const at = Number(record.nextAttemptAt);
      if (!Number.isFinite(at) || at <= now) return;
      if (nearest === null || at < nearest) nearest = at;
    });
    return nearest === null ? null : nearest - now;
  }
  // المتاح للبيع فعليًا: صنف بوصفة يتحدد بأضيق مكوناته، وغيره بكمية
  // مخزونه — والسالب يُرجَع كما هو لا صفرًا: صفر كان يخفي عجزًا
  // حقيقيًا عن شاشة المخزون، والسالب يمنع البيع أصلًا (<= 0).
  // د-5: الحصص المتاحة من مكونات الوصفة. مكون بوصفة هو نفسه
  // (وصفة متداخلة) لا يُخزَّن مباشرة فكميته صفر دائمًا — كان
  // يعطي صفر حصص للصنف كله. الآن: حصص المكون المتداخل تُحسب
  // من مكوناته هو، والحارس seen يمنع حلقة وصفة تستدعي نفسها.
  function availableServings(product, products, seen) {
    if (!product) return 0;
    if (!hasRecipe(product)) return parseArabicNumber(product.qty) || 0;
    const byId = Array.isArray(products)
      ? new Map(products.map(item => [String(item && item.id), item]))
      : products;
    const visited = seen || new Set();
    const selfKey = String(product.id || '');
    if (selfKey && visited.has(selfKey)) return 0;
    if (selfKey) visited.add(selfKey);
    let servings = Infinity;
    normalizeRecipe(product.recipe, product.id).forEach(ingredient => {
      const stock = byId && typeof byId.get === 'function'
        ? byId.get(ingredient.productId)
        : (byId || {})[ingredient.productId];
      if (!stock || isDeletedFlag(stock.deleted)) { servings = 0; return; }
      // مكون متداخل: حصصه من وصفته، لا كميته المخزنة (صفر).
      const available = hasRecipe(stock)
        ? availableServings(stock, products, new Set(visited))
        : Math.max(0, parseArabicNumber(stock.qty) || 0);
      servings = Math.min(servings, Math.floor(available / ingredient.qty));
    });
    return Number.isFinite(servings) ? Math.max(0, servings) : 0;
  }
  // م-25: دمج سطور شراء مكررة لنفس الصنف — الكمية مجموع،
  // والتكلفة متوسط مرجح، والمستلم مجموع مقصوص على المطلوب المدمج.
  // بلا دمج كان كل سطر مكرر يأخذ كامل المستلم فيتضاعف الاستلام.
  /* ================= الشراء والجرد ================= */
  function mergePurchaseLines(lines) {
    const byId = new Map();
    (Array.isArray(lines) ? lines : []).forEach(line => {
      const productId = String((line && line.productId) || '').trim();
      const qty = roundQty(line && line.qty);
      if (!productId || !(qty > 0)) return;
      // دفعة 5 (L6 كامن): تكلفة عربية '٥' تُقرأ 5 لا 0 عند دمج سطور
      // الشراء المكررة (النموذج يحلّل العربية قبلها فليس حيًا من
      // الواجهة، لكن أي مستدعٍ مباشر كان يقع فيه).
      const unitCost = roundMoney(Math.max(0, parseArabicNumber(line.unitCost) ?? 0));
      const receivedQty = Math.max(0, roundQty(line.receivedQty));
      const existing = byId.get(productId);
      if (!existing) {
        byId.set(productId, {
          productId, qty, unitCost,
          receivedQty: Math.min(qty, receivedQty)
        });
        return;
      }
      const mergedQty = roundQty(existing.qty + qty);
      existing.unitCost = mergedQty > 0
        ? roundMoney((existing.qty * existing.unitCost + qty * unitCost) / mergedQty)
        : existing.unitCost;
      existing.qty = mergedQty;
      existing.receivedQty = Math.min(mergedQty,
        roundQty(existing.receivedQty + receivedQty));
    });
    return [...byId.values()];
  }
  // تحقق سطور أمر شراء الخام قبل الدمج: الدمج كان يُسقط بصمت سطرًا
  // بلا صنف أو بلا كمية، فيُحفظ الأمر ناقصًا بلا أي تنبيه. هنا تُسمّى
  // المشكلة قبل الحفظ (اسم الصنف من nameOf أو من السطر نفسه).
  function validatePurchaseLines(lines, nameOf) {
    const problems = [];
    (Array.isArray(lines) ? lines : []).forEach((line, index) => {
      const productId = String((line && line.productId) || '').trim();
      const qty = parseArabicNumber(line && line.qty) ?? NaN;
      const name = typeof nameOf === 'function'
        ? (nameOf(productId) || '') : String((line && line.name) || '');
      if (!productId) {
        problems.push('سطر بلا صنف — اختر صنفًا أو احذف السطر'
          + (Number.isFinite(qty) && qty > 0 ? ` (كمية ${qty})` : ''));
        return;
      }
      if (!Number.isFinite(qty) || !(qty > 0)) {
        problems.push(`سطر «${name || ('السطر ' + (index + 1))}» بلا كمية صحيحة — اكتب كمية أو احذف السطر`);
      }
    });
    return problems;
  }
  // إجماليات أمر شراء من سطوره: المطلوب والمستلم والمتبقي وقيمتها.
  function purchaseOrderTotals(order) {
    const lines = Array.isArray(order && order.items) ? order.items : [];
    const totals = lines.reduce((sum, line) => {
      const qty = Math.max(0, legacyNum(line && line.qty));
      const receivedQty = Math.min(qty, Math.max(0, legacyNum(line && line.receivedQty)));
      const unitCost = Math.max(0, legacyNum(line && line.unitCost));
      sum.orderedQty += qty;
      sum.receivedQty += receivedQty;
      sum.remainingQty += qty - receivedQty;
      sum.totalCost = roundMoney(sum.totalCost + qty * unitCost);
      sum.receivedCost = roundMoney(sum.receivedCost + receivedQty * unitCost);
      return sum;
    }, { orderedQty: 0, receivedQty: 0, remainingQty: 0, totalCost: 0, receivedCost: 0 });
    totals.status = !lines.length || totals.receivedQty <= 0
      ? (order && order.status === 'sent' ? 'sent' : 'draft')
      : (totals.remainingQty > 0 ? 'partial' : 'received');
    return totals;
  }
  // تطبيق استلام على أمر شراء (نقي): receipts = { productId: كمية }.
  // يرفض الاستلام فوق المتبقي أو لصنف خارج الأمر، ويرجع السطور
  // المحدّثة وحالة الأمر وما استُلم الآن فعلًا لكتابة حركاته.
  function applyPurchaseReceipt(order, receipts) {
    const lines = (Array.isArray(order && order.items) ? order.items : [])
      .map(line => ({ ...line }));
    const receivedNow = [];
    Object.entries(receipts || {}).forEach(([productId, rawQty]) => {
      const qty = roundQty(rawQty);
      if (!(qty > 0)) return;
      // سطور مكررة لنفس الصنف (أمر قديم/مستعاد): الاستلام يستهلك
      // متبقي كل سطر بالترتيب، لا أول سطر فقط فيُرفض ما هو متاح.
      const own = lines.filter(item => String(item.productId) === String(productId));
      if (!own.length) throw new Error('صنف الاستلام غير موجود في أمر الشراء');
      const remaining = roundQty(own.reduce((sum, line) => sum
        + Math.max(0, legacyNum(line.qty) - legacyNum(line.receivedQty)), 0));
      if (qty > remaining) {
        throw new Error(`كمية الاستلام أكبر من المتبقي في الأمر للصنف: ${own[0].name || productId}`);
      }
      let left = qty, costTotal = 0;
      for (const line of own) {
        if (left <= 0) break;
        const room = Math.max(0, legacyNum(line.qty) - legacyNum(line.receivedQty));
        const take = Math.min(room, left);
        if (take <= 0) continue;
        line.receivedQty = roundQty(legacyNum(line.receivedQty) + take);
        costTotal += take * Math.max(0, legacyNum(line.unitCost));
        left = roundQty(left - take);
      }
      receivedNow.push({
        productId: String(productId), name: String(own[0].name || ''),
        qty, unitCost: qty > 0 ? roundMoney(costTotal / qty) : 0
      });
    });
    if (!receivedNow.length) throw new Error('اكتب كمية مستلمة واحدة على الأقل');
    const updated = { ...(order || {}), items: lines };
    updated.status = purchaseOrderTotals(updated).status;
    return { order: updated, receivedNow, status: updated.status };
  }
  // سطور جرد من العدّ الفعلي: الفرق = فعلي − نظام، وقيمته بتكلفة
  // المدير السرية. counted = { productId: كمية فعلية }؛ صنف بلا عدّ
  // لا يدخل الجلسة أصلًا (جرد جزئي مقصود). عدّ سالب أو غير رقمي
  // يُرفض مسمّيًا الصنف — قصّه لصفر كان يصفّر مخزونه عند التسوية.
  function stockCountLines(products, counted, productCosts) {
    const counts = counted || {};
    return (Array.isArray(products) ? products : [])
      // م-25: صنف بوصفة لا يُعدّ كمخزون — كميته غير مستخدمة
      // ومكوناته هي المخزون الفعلي الذي يُجرد.
      .filter(product => product && !isDeletedFlag(product.deleted)
        && !hasRecipe(product)
        && counts[String(product.id)] !== undefined
        && counts[String(product.id)] !== null
        && String(counts[String(product.id)]).trim() !== '')
      .map(product => {
        const rawCounted = parseArabicNumber(counts[String(product.id)]);
        if (rawCounted === null || rawCounted < 0) {
          throw new Error('العدّ الفعلي يجب أن يكون رقمًا (0 أو أكثر) للصنف: '
            + String(product.name || product.id || ''));
        }
        const systemQty = roundQty(product.qty);
        const countedQty = Math.max(0, roundQty(counts[String(product.id)]));
        const diff = roundQty(countedQty - systemQty);
        const unitCost = productUnitCost(product, productCosts);
        return {
          productId: String(product.id), name: String(product.name || ''),
          unit: String(product.unit || ''), systemQty, countedQty, diff,
          unitCost, diffValue: roundMoney(diff * unitCost)
        };
      });
  }
  // أصناف الوصفات التي أُدخل لها عدّ فعلي: تُسقَط من سطور الجرد
  // (مكوناتها هي المخزون) لكنها تُسجَّل هنا لتظهر في الجلسة بدل
  // أن تُمحى بصمت — انظر createStockCount والمسودة المحلية.
  function stockCountSkippedRecipes(products, counted) {
    const counts = counted || {};
    return (Array.isArray(products) ? products : [])
      .filter(product => product && !isDeletedFlag(product.deleted)
        && hasRecipe(product)
        && counts[String(product.id)] !== undefined
        && counts[String(product.id)] !== null
        && String(counts[String(product.id)]).trim() !== '')
      .map(product => ({
        productId: String(product.id), name: String(product.name || ''),
        countedQty: roundQty(counts[String(product.id)])
      }));
  }
  function stockCountTotals(lines) {
    const list = (Array.isArray(lines) ? lines : [])
      .filter(line => line && typeof line === 'object');
    const diffOf = line => legacyNum(line.diff);
    const valueOf = line => legacyNum(line.diffValue);
    const systemOf = line => legacyNum(line.systemQty);
    // تصحيح رصيد سالب ليس فائضًا: الجزء الذي يرفع رصيدًا سالبًا
    // إلى الصفر يُحسب وحده (قيمةً وعددًا) ولا يدخل قيمة الزيادة.
    const healedQtyOf = line => {
      const diff = diffOf(line);
      if (!(diff > 0)) return 0;
      return Math.min(diff, Math.max(0, -systemOf(line)));
    };
    const healedNegativeItems = list.filter(line => healedQtyOf(line) > 0).length;
    return {
      countedItems: list.length,
      diffItems: list.filter(line => diffOf(line) !== 0).length,
      shortageValue: roundMoney(list.filter(line => diffOf(line) < 0)
        .reduce((sum, line) => sum + Math.abs(valueOf(line)), 0)),
      surplusValue: roundMoney(list.filter(line => diffOf(line) > 0)
        .reduce((sum, line) => sum + valueOf(line) * (diffOf(line) - healedQtyOf(line)) / diffOf(line), 0)),
      healedNegativeValue: roundMoney(list.filter(line => diffOf(line) > 0)
        .reduce((sum, line) => sum + valueOf(line) * healedQtyOf(line) / diffOf(line), 0)),
      healedNegativeItems,
      netDiffValue: roundMoney(list.reduce((sum, line) => sum + valueOf(line), 0))
    };
  }
  // ح-6: تحضير تسوية جرد محليًا بنفس حراس تأكيد السحابة
  // (confirmStockCount) حرفيًا: سطور مكررة آخر عدّ فيها هو
  // المعتمد، وجلسة بلا سطور تُرفض، وعدّ غير رقمي النوع أو سالب
  // يُرفض مسمّيًا، وصنف مفقود/محذوف (شبح مسودة قديمة) يُرفض بدل
  // تسويته على نظام صفر، وسطر الوصفة يُسقط وحده. دالة نقية:
  // ترجع السطور المسوّاة ومواصفات الحركات، والحفظ للمستدعي.
  function prepareStockCountSettlement(count, products) {
    const byId = new Map((Array.isArray(products) ? products : [])
      .filter(product => product && product.id !== undefined && product.id !== null)
      .map(product => [String(product.id), product]));
    const dedupedLines = [...new Map((Array.isArray(count && count.lines) ? count.lines : [])
      .filter(line => line && line.productId)
      .map(line => [String(line.productId), line])).values()];
    if (!dedupedLines.length) throw new Error('جلسة الجرد بلا سطور');
    const lines = [];
    for (const line of dedupedLines) {
      // 26: عدّ عربي نصي في مسودة قديمة بقيمته لا مرفوضًا.
      const countedParsed = parseArabicNumber(line.countedQty);
      if (countedParsed === null) {
        throw new Error('سطر جرد بلا عدّ فعلي: ' + String(line.name || line.productId));
      }
      const product = byId.get(String(line.productId));
      if (!product || isDeletedFlag(product.deleted)) {
        throw new Error('صنف الجرد غير موجود: ' + String(line.name || line.productId));
      }
      if (hasRecipe(product)) continue;
      if (countedParsed < 0) {
        throw new Error('عدّ سالب أو غير رقمي في سطر الجرد: '
          + String(line.name || line.productId));
      }
      const systemQty = roundQty(product.qty);
      const countedQty = roundQty(countedParsed);
      const diff = roundQty(countedQty - systemQty);
      const healedNegativeQty = diff > 0
        ? Math.min(diff, Math.max(0, -systemQty)) : 0;
      // دفعة 5 (C7): تكلفة عربية '٥' تُقرأ 5 لا 0 في قيمة الفرق.
      const unitCost = roundMoney(Math.max(0, parseArabicNumber(line.unitCost) ?? 0));
      lines.push({
        ...line, name: String(line.name || product.name || ''),
        unit: String(line.unit || product.unit || ''),
        systemQty, countedQty, diff, healedNegativeQty,
        unitCost, diffValue: roundMoney(diff * unitCost)
      });
    }
    const moves = lines.filter(line => line.diff !== 0).map(line => ({
      productId: line.productId, productName: line.name,
      type: line.diff > 0 ? 'in' : 'out',
      qty: Math.abs(line.diff),
      reason: line.healedNegativeQty > 0 ? 'جرد — تصحيح رصيد سالب' : 'جرد',
      newQty: line.countedQty
    }));
    return { lines, moves };
  }
  // شيت تقرير فروق الجرد بنفس مولّد الشيتات الاحترافي الحالي.
  function stockCountXlsxSheets(count, meta) {
    const info = meta || {};
    const lines = Array.isArray(count && count.lines) ? count.lines : [];
    const totals = stockCountTotals(lines);
    const header = cells => cells.map(v => ({ v, style: 'header' }));
    const rows = [
      [{ v: `تقرير جرد — ${info.storeName || 'مطعم وكافيه العشري'}`, style: 'title', span: 7 }],
      [{ v: `${info.dateLabel || ''} · الحالة: ${count && count.status === 'confirmed' ? 'مؤكد ومسوّى' : 'مسودة لم تُسوَّ بعد'} · أصناف معدودة ${totals.countedItems} · بفروق ${totals.diffItems}`, style: 'subtitle', span: 7 }],
      header(['الصنف', 'الوحدة', 'كمية النظام', 'العدّ الفعلي', 'الفرق', 'تكلفة الوحدة', 'قيمة الفرق']),
      ...lines.map(line => [
        { v: line.name, style: 'label' },
        { v: line.unit || '', style: 'center' },
        { v: line.systemQty, style: 'qty' },
        { v: line.countedQty, style: 'qty' },
        { v: line.diff, style: 'qty' },
        { v: line.unitCost, style: 'money' },
        { v: line.diffValue, style: 'money' }
      ]),
      [{ v: 'الإجمالي', style: 'total' }, '', '', '',
        { v: roundQty(lines.reduce((sum, line) => sum + legacyNum(line.diff), 0)), style: 'qty' },
        '', { v: totals.netDiffValue, style: 'moneyTotal' }],
      [],
      [{ v: 'قيمة العجز', style: 'label' }, { v: totals.shortageValue, style: 'money' }],
      [{ v: 'قيمة الزيادة', style: 'label' }, { v: totals.surplusValue, style: 'money' }],
      ...(totals.healedNegativeValue > 0
        ? [[{ v: `تصحيح أرصدة سالبة (${totals.healedNegativeItems} صنف)`, style: 'label' }, { v: totals.healedNegativeValue, style: 'money' }]]
        : []),
      [{ v: 'صافي قيمة الفروق', style: 'labelBold' }, { v: totals.netDiffValue, style: 'moneyTotal' }]
    ];
    return [{
      name: 'فروق الجرد', rows, landscape: true,
      colWidths: [30, 14, 16, 16, 14, 18, 18], freezeRows: 3, printTitleRows: 3
    }];
  }

  // النسخة الاحتياطية الأسبوعية التلقائية: تُستحق بعد 7 أيام كاملة منذ
  // آخر نسخة ناجحة. بلا آخر نسخة تُستحق فورًا. منطق نقي قابل للاختبار.
  const WEEKLY_BACKUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
  /* ================= النسخة الأسبوعية والدخول ================= */
  function weeklyBackupDue(lastSuccessMs, nowMs) {
    const now = Number(nowMs) || Date.now();
    const last = Number(lastSuccessMs) || 0;
    if (!last) return true;
    return now - last >= WEEKLY_BACKUP_INTERVAL_MS;
  }


  // خطوة 7 (بند 14): قفل محاولات الدخول المحلي يتصاعد — أول قفل
  // 5 دقائق ويتضاعف مع كل قفل متتالٍ حتى ساعة. العدّاد نفسه في
  // localStorage (لا خادم على Spark فمسحه يهزم القفل — حد موثق،
  // والخنق الفعلي من Firebase + App Check عند إنفاذه). النجاح
  // يمسح العدّاد كله فيبدأ من جديد.
  function loginLockoutDurationMs(lockCount) {
    const n = Math.max(1, Math.floor(Number(lockCount) || 1));
    return Math.min(60 * 60 * 1000, 5 * 60 * 1000 * Math.pow(2, n - 1));
  }

  // المرحلة 4 — دخول: اتحاد كل البريدات المعروفة لا أول فائز.
  // قبلها كان `trusted || derived` يختار بريدًا واحدًا فقط، فبريد
  // محفوظ قديم خاطئ (ذاكرة جهاز/سجل) كان يحجب المشتق الصحيح،
  // فيفشل الدخول برسالة «كلمة المرور غلط» رغم كلمة سر صحيحة.
  // الآن كل مصدر مرشح: المكتوب صراحةً، ثم بريد السجل، ثم ذاكرة
  // الجهاز، ثم الاسم المستعار، ثم المشتق من الاسم، ثم admin2@
  // القديم لـ manager1. التكرار يُحذف؛ والترتيب هو ترتيب التجربة.
  function loginEmailCandidates(username, knownAuthEmail, cachedEmail, aliasEmail) {
    const normalized = String(username || '').trim().toLowerCase();
    const supplied = normalized.includes('@') ? normalized : '';
    const candidates = [
      supplied,
      knownAuthEmail,
      cachedEmail,
      aliasEmail,
      internalEmailForUsername(username)
    ];
    if (normalized === 'manager1') candidates.push('admin2@matgar-elashry.app');
    return [...new Set(candidates.filter(Boolean)
      .map(email => String(email).trim().toLowerCase()))];
  }

  // المرحلة 4 — دخول: رسالة عربية مميزة لكل سبب رفض، بدل ابتلاع
  // كل شيء في «اسم المستخدم أو كلمة المرور غير صحيحة». التعطيل
  // وانقطاع الشبكة وكثرة المحاولات وغياب التهيئة أسباب مختلفة عن
  // كلمة سر خاطئة، وإظهارها يوجه الإصلاح الصحيح بدل إعادة كتابة
  // كلمة سر صحيحة. الأكواد غير المذكورة تبقى الرسالة العامة.
  function loginFailureMessage(error) {
    const code = (error && error.code) || '';
    const message = String((error && error.message) || '');
    if (message.includes('مهلة')) return 'انتهت مهلة تحميل بيانات المحل — تحقق من الاتصال وحاول مرة أخرى.';
    if (message === 'no-auth' || code === 'no-auth') return 'تعذّرت تهيئة الدخول — أعد تحميل الصفحة وحاول مرة أخرى.';
    switch (code) {
      case 'auth/username-changed': return 'اسم المستخدم القديم لم يعد صالحًا. استخدم اسم المستخدم الجديد.';
      case 'auth/user-record-missing': return 'هذا الحساب محذوف من سجل المتجر. تواصل مع المدير.';
      case 'auth/user-inactive': return 'هذا الحساب موقوف حاليًا. تواصل مع المدير.';
      case 'auth/user-role-missing': return 'هذا الحساب بلا صلاحية محددة. اطلب من المدير تحديد صلاحيتك من شاشة المستخدمين.';
      case 'auth/record-check-failed': return 'تعذر التحقق من سجل المتجر — تحقق من الاتصال وحاول مرة أخرى.';
      case 'auth/user-disabled': return 'هذا الحساب معطّل في Firebase — اطلب من المدير إعادة تفعيله من Firebase Console.';
      case 'auth/network-request-failed': return 'تعذّر الاتصال بخادم الدخول — تحقق من الإنترنت وحاول مرة أخرى.';
      case 'auth/too-many-requests': return 'محاولات كثيرة فاشلة من هذا الجهاز — انتظر قليلًا ثم حاول مرة أخرى.';
      default: return 'اسم المستخدم أو كلمة المرور غير صحيحة';
    }
  }

  // دفعة 3 (5): أعطال البنية ليست محاولات كلمة مرور فاشلة —
  // شبكة/مهلة/no-auth/خنق Firebase لا تُحتسب نحو قفل المحاولات.
  function isInfraLoginError(error) {
    const code = String((error && error.code) || '');
    const message = String((error && error.message) || '');
    if (message.includes('مهلة') || message.toLowerCase().includes('timeout')) return true;
    return ['auth/network-request-failed', 'no-auth', 'auth/too-many-requests',
      'auth/network-error', 'operation-timeout', 'timeout'].includes(code);
  }

  // قرار سجل المتجر عند الدخول: غياب active يعني نشط (سجل قديم)،
  // والإيقاف/الحذف صريحان فقط. يُستخدم لكل بريد مرشح على حدة.
  // دفعة 3 (1): كتابة البريد نفسه تُقبل — المقارنة مع username
  // وحدها كانت ترفض بريد السجل دائمًا بـ username-changed.
  function loginRecordDecision(recordData, username) {
    if (!recordData) return 'missing';
    // boolean قديم نصي/رقمي: 'true'/1 حذف، و'false'/0 إيقاف.
    // ح-3: نفس جدول القواعد flagOn — '1'/'TRUE'/مسافات حذف،
    // وactive موجود بغير قيمة «نعم» إيقاف (لا نشط ضمنيًا).
    if (isTrueFlag(recordData.deleted)) return 'deleted';
    if (recordData.active !== undefined && !isTrueFlag(recordData.active)) return 'inactive';
    const recordUsername = String(recordData.username || '').trim().toLowerCase();
    const recordEmail = String(recordData.authEmail || '').trim().toLowerCase();
    const wanted = String(username || '').trim().toLowerCase();
    if (recordUsername && wanted && recordUsername !== wanted) {
      const emailMatch = wanted.includes('@') && recordEmail && recordEmail === wanted;
      if (!emailMatch) return 'username-changed';
    }
    // سجل قديم بلا role: الدخول كان ينجح ثم تُرفض كل قراءة سحابية
    // بـ permission-denied فيرى المستخدم متجرًا فارغًا برسالة عامة
    // مضللة — ارفضه هنا برسالة تحدد السبب. بعد فحص الاسم حتى لا
    // يحجب سجل مستخدم آخر بلا دور المرشح الشرعي التالي.
    const roleValue = String(recordData.role == null ? '' : recordData.role)
      .trim().toLowerCase();
    if (!isAdminRole(roleValue) && roleValue !== 'cashier'
        && roleValue !== 'كاشير') return 'role-missing';
    return 'ok';
  }
  // تجربة البريدات المرشحة بالترتيب مع التحقق من سجل المتجر لكل حساب
  // نجحت مصادقته: حساب بلا سجل (أو بسجل موقوف/محذوف/اسم مختلف) لا
  // يحجب المرشح التالي الشرعي — كان أول نجاح مصادقة يوقف التجربة
  // فيُقفل manager1 إن وُجد حساب manager1@ بلا سجل بنفس كلمة المرور
  // قبل الوصول إلى admin2@ صاحب السجل. لا يُقبل أي حساب بلا سجل.
  async function attemptLoginCandidates(candidates, username, hooks) {
    const { signIn, fetchRecord, signOut, onReject } = hooks || {};
    let authErr = null;
    let rejection = null;
    let checkFailed = false;
    for (const email of candidates || []) {
      let cred;
      try { cred = await signIn(email); }
      catch (e) {
        authErr = e;
        // خطوة 7 (بند 22): خنق/شبكة/مهلة — تجربة باقي المرشحين
        // تضاعف الخنق وتستهلك محاولات بلا فائدة؛ توقف فورًا.
        if (isInfraLoginError(e)) break;
        continue;
      }
      let recordData;
      try { recordData = await fetchRecord(cred); }
      catch (e) {
        checkFailed = true;
        try { await signOut(); } catch (_e) {}
        if (onReject) onReject(email, 'check-failed');
        continue;
      }
      const decision = loginRecordDecision(recordData, username);
      if (decision === 'ok') return { cred, recordData, email };
      rejection = decision;
      try { await signOut(); } catch (_e) {}
      if (onReject) onReject(email, decision);
    }
    if (rejection) {
      const code = rejection === 'inactive' ? 'auth/user-inactive'
        : rejection === 'username-changed' ? 'auth/username-changed'
        : rejection === 'role-missing' ? 'auth/user-role-missing'
        : 'auth/user-record-missing';
      throw Object.assign(new Error(rejection), { code });
    }
    if (checkFailed) {
      throw Object.assign(new Error('record-check-failed'), { code: 'auth/record-check-failed' });
    }
    throw authErr || Object.assign(new Error('no-candidates'), { code: 'auth/no-candidates' });
  }

  // معرّف عملية البيع الأونلاين المعلق: يُحفظ في التخزين المحلي حتى
  // تنجو إعادة المحاولة من إعادة تحميل الصفحة. بلا ذلك كان المعرّف
  // يعيش في الذاكرة فقط: إن نجحت معاملة البيع على الخادم ثم انقطع
  // الرد قبل وصوله للعميل، تبني إعادة المحاولة بعد التحديث معرّفًا
  // جديدًا فيُباع البيع نفسه مرتين (فاتورتان وخصم مخزون مضاعف).
  // البصمة تشمل المستخدم والوردية والسلة والدفع، فبيع مماثل لاحق
  // ببصمة مختلفة يأخذ معرّفًا جديدًا كما يجب.
  const PENDING_ONLINE_SALE_KEY = 'matgar-pending-online-sale-v1';
  // ح-8: خانة لكل عملية معلقة (خريطة بصمة ← معرّف، سقف 10) —
  // خانة واحدة كان تبويب ثانٍ يكتب فوقها فيضيع معرّف الأول.
  // الصيغة القديمة {fingerprint,id} تُقرأ كما هي للتوافق.
  function pendingOnlineSaleMap(storage) {
    try {
      const raw = storage ? storage.getItem(PENDING_ONLINE_SALE_KEY) : null;
      if (!raw) return {};
      const entry = JSON.parse(raw);
      if (!entry || typeof entry !== 'object') return {};
      if (typeof entry.fingerprint === 'string' && typeof entry.id === 'string') {
        return { [entry.fingerprint]: entry.id };
      }
      const map = {};
      Object.entries(entry).forEach(([key, value]) => {
        if (typeof value === 'string' && value) map[key] = value;
      });
      return map;
    } catch (_e) { return {}; }
  }
  function readPendingOnlineSaleOperation(storage, fingerprint) {
    return pendingOnlineSaleMap(storage)[fingerprint] || null;
  }
  function writePendingOnlineSaleOperation(storage, fingerprint, id) {
    try {
      if (storage) {
        const map = pendingOnlineSaleMap(storage);
        map[fingerprint] = id;
        const keys = Object.keys(map);
        while (keys.length > 10) delete map[keys.shift()];
        storage.setItem(PENDING_ONLINE_SALE_KEY, JSON.stringify(map));
      }
    } catch (_e) {}
    return id;
  }
  function clearPendingOnlineSaleOperation(storage, fingerprint) {
    try {
      if (!storage) return;
      if (!fingerprint) { storage.removeItem(PENDING_ONLINE_SALE_KEY); return; }
      const map = pendingOnlineSaleMap(storage);
      delete map[fingerprint];
      if (Object.keys(map).length) storage.setItem(PENDING_ONLINE_SALE_KEY, JSON.stringify(map));
      else storage.removeItem(PENDING_ONLINE_SALE_KEY);
    } catch (_e) {}
  }

  /* ---------- مسح بيانات الجهاز (بند 15) ----------
     جهاز مشترك: محادثة المساعد (قد تحمل أرقام مدير) ونيات
     الطباعة (اسم/هاتف/عنوان عميل) ومفتاح Gemini لا تبقى بعد
     أي خروج — صريح أو تلقائي لعدم النشاط — ولكل المستخدمين لا
     الخارج وحده. مسح الجهاز الصريح أوسع: جلسة الأوفلاين والسلة
     المحفوظة وسجل الصحة وآخر حفظ إعدادات وبصمة المفتاح والعملية
     المعلقة القديمة. ما يبقى عمدًا في الحالين: السمة/اللغة، قفل
     محاولات الدخول (مسحه يهزم القفل)، عدّاد استخدام المساعد
     (مسحه يصفّر الحد اليومي)، ربط اسم المستخدم ببريده (مسحه قد
     يعطّل دخول حساب مُعاد تسميته)، وحالة النسخ الاحتياطي. */
  const LOGOUT_CLEAR_PREFIXES = ['matgar-ai-chat-v1-'];
  const LOGOUT_CLEAR_KEYS = ['matgar-pending-print-v1', 'matgar-gemini-key-v1',
    'matgar-last-sale-error'];
  const DEVICE_WIPE_EXTRA_KEYS = ['matgar-gemini-key-meta-v1',
    'matgar-offline-session-v2', 'matgar-stashed-cart-v1',
    'matgar-health-errors-v1', 'matgar-health-success-v1',
    'matgar-last-settings-save-v1', PENDING_ONLINE_SALE_KEY];
  function localKeysToClearOnLogout(keys) {
    return (Array.isArray(keys) ? keys : []).filter(key => typeof key === 'string'
      && (LOGOUT_CLEAR_KEYS.includes(key)
        || LOGOUT_CLEAR_PREFIXES.some(prefix => key.startsWith(prefix))));
  }
  function localKeysToClearOnDeviceWipe(keys) {
    return (Array.isArray(keys) ? keys : []).filter(key => typeof key === 'string'
      && (LOGOUT_CLEAR_KEYS.includes(key) || DEVICE_WIPE_EXTRA_KEYS.includes(key)
        || LOGOUT_CLEAR_PREFIXES.some(prefix => key.startsWith(prefix))));
  }
  // غير المزامن من طابور الأوفلاين: كل ما ليس منتهيًا صراحة —
  // القديم بلا حالة والفاشل والمجهول تُحسب، فلا يضيع شيء بصمت.
  function unsyncedQueueRecords(records) {
    return (Array.isArray(records) ? records : []).filter(record =>
      record && typeof record === 'object'
      && !['done', 'synced', 'completed'].includes(
        String(record.status || '').trim().toLowerCase()));
  }
  function deviceWipeWarning(queueCount, online) {
    const count = Math.max(0, Math.floor(Number(queueCount) || 0));
    const lines = [
      'سيُمسح من هذا الجهاز: كاش بيانات المحل والعملاء، محادثة المساعد، ' +
      'نيات الطباعة المعلقة، مفتاح المساعد، وجلسة الدخول دون إنترنت — ' +
      'وستسجّل خروجك وتحتاج إنترنت للدخول التالي. بيانات المحل على ' +
      'السحابة لا تُمس. يبقى: السمة واللغة وقفل محاولات الدخول وربط ' +
      'اسم المستخدم ببريده حتى لا يتعطل الدخول.'
    ];
    if (count > 0) {
      lines.push('تحذير: توجد ' + count + ' عملية غير مزامنة في طابور ' +
        'الأوفلاين — مسح الجهاز الآن سيفقدها نهائيًا ولن تصل للسحابة. ' +
        'الأأمن: زامِن أولًا من «المزامنة المحلية» ثم امسح.');
    }
    if (!online) {
      lines.push('أنت دون إنترنت الآن: أي تعديلات لم تصل للسحابة بعد ستُفقد مع المسح.');
    }
    return lines.join('\n');
  }

  // مهلة لأي عملية قد تنتظر الشبكة بلا نهاية: معاملة Firestore
  // تنتظر وصول الخادم، فإن انقطع الاتصال أثناءها يبقى الوعد معلقًا
  // للأبد والزر معطلًا بلا أي رسالة — هذا ما علّق إغلاق الوردية.
  // السباق لا يلغي العملية نفسها (قد تُتمّ على الخادم بعد المهلة)،
  // فالمتصل يجب أن يتحقق من الحالة قبل إعادة المحاولة؛ إعادة إغلاق
  // وردية مغلقة أصلًا مرفوضة برسالة صريحة فإعادة المحاولة آمنة.
  const OPERATION_TIMEOUT_MS = 20000;
  // تحميل سكربت عند الطلب فقط (تقليل الفتح البارد): وعد واحد لكل
  // مسار — استدعاء ثانٍ أثناء التحميل يعيد نفس الوعد بلا وسم جديد.
  // مهلة 10 ثوانٍ افتراضيًا؛ الفشل يزيل الوسم ويمسح الوعد فتعيد
  // المحاولة لاحقًا. docOverride للاختبار (مستند وهمي)؛ بدونه
  // يستخدم document العام إن وجد.
  const scriptLoadPromises = new Map();
  function loadScriptOnce(src, docOverride, timeoutMs) {
    const cached = scriptLoadPromises.get(src);
    if (cached) return cached;
    const promise = new Promise((resolve, reject) => {
      const doc = docOverride || (typeof document !== 'undefined' ? document : null);
      if (!doc || typeof doc.createElement !== 'function' || !doc.head || typeof doc.head.appendChild !== 'function') {
        reject(new Error('script-load-no-document'));
        return;
      }
      const script = doc.createElement('script');
      script.src = src;
      const limit = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 10000;
      const timer = setTimeout(() => {
        if (typeof script.remove === 'function') script.remove();
        scriptLoadPromises.delete(src);
        reject(Object.assign(new Error('انتهت مهلة تحميل السكربت'), { code: 'script-load-timeout' }));
      }, limit);
      script.onload = () => { clearTimeout(timer); resolve(true); };
      script.onerror = () => {
        clearTimeout(timer);
        if (typeof script.remove === 'function') script.remove();
        scriptLoadPromises.delete(src);
        reject(Object.assign(new Error('تعذر تحميل السكربت'), { code: 'script-load-failed' }));
      };
      doc.head.appendChild(script);
    });
    scriptLoadPromises.set(src, promise);
    return promise;
  }

  // م-20: جلب تاريخ مفتاح بالفترة — طلب أقدم أثناء جلب أضيق
  // لا يرث وعد الأضيق فيظن الفترة اكتملت؛ يُسلسل بعده ويجلب
  // فترته هو. طلب داخل فترة جارية أو أضيق منها يشارك وعدها.
  function createKeyedHistoryLoader() {
    let current = null; // { fromMs, promise }
    return {
      run(fromMs, task) {
        const from = Math.max(0, Number(fromMs) || 0);
        if (current && current.fromMs <= from) return current.promise;
        const previous = current ? current.promise : null;
        const entry = { fromMs: from, promise: null };
        entry.promise = (async () => {
          if (previous) { try { await previous; } catch (_e) { /* مهمة الأضيق فشلت؛ الأوسع يحاول بنفسه */ } }
          return task();
        })();
        current = entry;
        const clear = () => { if (current === entry) current = null; };
        entry.promise.then(clear, clear);
        return entry.promise;
      }
    };
  }

  function withTimeout(promise, ms, message) {
    const limit = Number.isFinite(ms) && ms > 0 ? ms : OPERATION_TIMEOUT_MS;
    let timer = null;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error(message || 'انتهت المهلة'), { code: 'operation-timeout' }));
      }, limit);
    });
    return Promise.race([
      Promise.resolve(promise).then(
        (value) => { clearTimeout(timer); return value; },
        (err) => { clearTimeout(timer); throw err; }
      ),
      timeout
    ]);
  }

  /* ================= دفعة C (المهم، 2026-12-24) ================= */
  // م-3: بيانات طلب المعلقة بصيغتيها — الحديثة داخل
  // restaurantOrder والقديمة على المستوى الأعلى (customerName/
  // customerPhone/orderType/...). الحديثة تكسب عند وجودها،
  // والقديمة تملأ الغائب فقط فلا يفقد الاسترجاع عميله.
  function parkedOrderMeta(order) {
    const src = (order && typeof order === 'object') ? order : {};
    const nested = (src.restaurantOrder && typeof src.restaurantOrder === 'object')
      ? src.restaurantOrder : {};
    const pick = key => {
      const value = nested[key];
      return (value !== undefined && value !== null && String(value).trim() !== '')
        ? value : src[key];
    };
    const fee = parseArabicNumber(pick('deliveryFee'));
    return {
      orderType: String(pick('orderType') || ''),
      reference: String(pick('reference') || ''),
      note: String(pick('note') || ''),
      customerName: String(pick('customerName') || ''),
      customerPhone: String(pick('customerPhone') || ''),
      customerAddress: String(pick('customerAddress') || ''),
      deliveryZone: String(pick('deliveryZone') || ''),
      deliveryFee: fee === null ? null : Math.max(0, fee)
    };
  }
  // م-17: بحث التوصيل واحد للقسمين الحالي والقديم — رقم فاتورة
  // أو اسم عميل أو تليفون أو عنوان، بصيغتي العميل الحديثة والقديمة.
  function deliverySearchMatches(sale, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return true;
    if (!sale || typeof sale !== 'object') return false;
    const meta = parkedOrderMeta(sale);
    const haystack = [sale.invoiceNo, meta.customerName, meta.customerPhone,
      meta.customerAddress, sale.customerName, sale.customerPhone]
      .map(value => String(value ?? '').toLowerCase()).join(' ');
    return haystack.includes(q);
  }

  /* ================= دفعة د (2026-12-24) ================= */
  // د-1: تحرير صنف بلا فئة لا يختمه «شوربة» — القيمة الفارغة في
  // النموذج تعني «بلا فئة» وتُحفظ كما هي (تعرض «عام»).
  function categoryForEditForm(product) {
    return String((product && product.category) || '').trim();
  }
  function categoryForSave(selectedValue) {
    // دفعة C م-19: اختيار «عام (بلا فئة)» مسح صريح — إعادة
    // الفئة القديمة كانت تجعل المسح مستحيلًا.
    return String(selectedValue ?? '').trim();
  }
  // د-6: تغيّرات الكمية من الاستيراد — تُسجَّل حركة مخزون لكل
  // صنف موجود تغيّرت كميته، لا تغيير صامت بلا أثر.
  function importQtyChanges(oldProducts, newProducts) {
    // 28: مخزون عربي/نصي بقيمته — Number كان يصفّره فيُسجَّل
    // فرق حركة وهمي (من صفر أو إلى صفر) عند كل استيراد.
    const qtyOf = p => parseArabicNumber(p && p.qty) || 0;
    const before = new Map((Array.isArray(oldProducts) ? oldProducts : [])
      .filter(p => p && p.id).map(p => [String(p.id), qtyOf(p)]));
    const out = [];
    (Array.isArray(newProducts) ? newProducts : []).forEach(p => {
      if (!p || !p.id || !before.has(String(p.id))) return;
      const delta = Math.round((qtyOf(p) - before.get(String(p.id))) * 1000000) / 1000000;
      if (delta !== 0) {
        out.push({
          productId: String(p.id), productName: String(p.name || ''),
          delta, previousQty: before.get(String(p.id)), newQty: qtyOf(p)
        });
      }
    });
    return out;
  }
  // د-8: عدّادات الأقسام من القائمة الكاملة لا المعروض فقط.
  function menuSectionTotals(products) {
    const totals = { all: 0 };
    MENU_SECTIONS.forEach(sec => { totals[sec.key] = 0; });
    (Array.isArray(products) ? products : []).forEach(p => {
      if (!p) return;
      totals.all += 1;
      const sec = menuSectionOf(p);
      if (sec in totals) totals[sec] += 1;
    });
    return totals;
  }
  // د-8: البحث داخل تبويب القسم الحالي فقط — كان يعبر التبويبات.
  function filterMenuSectionSearch(products, section, term) {
    const pool = (Array.isArray(products) ? products : [])
      .filter(p => p && (section === 'all' || menuSectionOf(p) === section));
    const q = String(term || '').trim().toLowerCase();
    if (!q) return pool;
    const qBarcode = barcodeKey(q);
    return pool.filter(p =>
      String(p.name || '').toLowerCase().includes(q)
      || normalizeBarcode(p.barcode).toLowerCase().includes(normalizeBarcode(q).toLowerCase())
      || (qBarcode && barcodeKey(p.barcode) === qBarcode));
  }
  // د-9: زر رجوع العملاء يعود لنقطة الدخول لا للتقارير دائمًا.
  function customersBackTarget(entryView) {
    const valid = ['overview', 'cashier', 'stock', 'products', 'kitchen', 'tables', 'reports'];
    return valid.includes(entryView) ? entryView : 'reports';
  }
  // د-10: «المزيد» يظهر فقط حين يوجد المزيد فعلًا.
  function shouldShowMore(total, shown) { return Number(total) > Number(shown); }
  // د-13: شرح شاشة المطبخ (KDS) بالعربي — ماذا تعرض والشارات ماذا تعني.
  function kdsExplanation() {
    return 'شاشة عرض المطبخ: تعرض طلبات الصالة والتوصيل المفتوحة فقط، كل طلب بطاقة بمرحلته (جديد ثم قيد التحضير ثم جاهز ثم تم التسليم). الأقدم أولًا؛ والطلب الذي يتجاوز حد التأخير يظهر بشارة «متأخر». الشارات أعلى الشاشة إحصاءات للحالة الحالية، لا أزرار تصفية.';
  }
  // د-13: نص سقف لوحة التوصيل — الأحدث أولًا (كما ترتب فعلًا)،
  // لا «أقدم» عكس الترتيب.
  function deliveryBoardLimitLabel(shown, total) {
    if (!(total > shown)) return '';
    return `يُعرض أحدث ${shown} طلب توصيل من ${total} مفتوحًا.`;
  }
  function kitchenBoardLimitLabel(shown, total) {
    if (!(total > shown)) return '';
    return `يُعرض أقدم ${shown} طلب من ${total} مفتوحًا.`;
  }
  // د-17: أكواد auth/... والرسائل التقنية تُعرض عربية مفهومة.
  function friendlyAuthError(error) {
    const code = String((error && (error.code || error.message)) || '');
    const map = {
      'auth/wrong-password': 'كلمة المرور غير صحيحة',
      'auth/invalid-credential': 'بيانات الدخول غير صحيحة',
      'auth/user-not-found': 'لا يوجد حساب بهذا الاسم',
      'auth/user-disabled': 'هذا الحساب موقوف — راجع المدير',
      'auth/too-many-requests': 'محاولات كثيرة — انتظر دقائق ثم حاول مرة أخرى',
      'auth/network-request-failed': 'انقطع الاتصال — تحقق من الإنترنت وحاول مرة أخرى',
      'auth/email-already-in-use': 'اسم المستخدم مستخدم بالفعل',
      'auth/weak-password': 'كلمة المرور ضعيفة — 6 أحرف على الأقل',
      'auth/requires-recent-login': 'سجّل الخروج ثم ادخل مرة أخرى قبل هذا التغيير',
      'permission-denied': 'ليست لديك صلاحية لهذا الإجراء — راجع المدير',
      'unavailable': 'الخدمة غير متاحة الآن — حاول مرة أخرى بعد قليل'
    };
    if (map[code]) return map[code];
    if (code.startsWith('auth/')) return 'تعذر الدخول — تحقق من البيانات وحاول مرة أخرى';
    return '';
  }
  // د-16: رسائل استرجاع عربية واضحة بدل التحذير التقني.
  function returnResultMessage(result) {
    const r = result || {};
    if (r.ok) return `تم الاسترجاع بنجاح — أُعيدت ${Number(r.restoredQty || 0)} قطعة للمخزون${r.total ? ` بقيمة ${formatMoney(r.total)}` : ''}.`;
    if (r.reason === 'already-returned') return 'هذه الفاتورة مرتجعة بالفعل — لا يمكن استرجاعها مرة أخرى.';
    if (r.reason === 'offline') return 'الاسترجاع يحتاج اتصالًا — سيُرسل تلقائيًا عند عودة الاتصال.';
    return 'تعذر الاسترجاع — تحقق من الاتصال وحاول مرة أخرى.';
  }
  // د-تحسين (ح-1): نسخ التبويب ينسخ sessionStorage فيتشارك
  // التبويبان معرّف العملية المعلقة فينهار بيعان في فاتورة واحدة.
  // علامة حياة في localStorage: إن كانت حديثة (أقل من 5 ثوانٍ)
  // فالمعرّف المخزّن مملوك لتبويب حي آخر → معرّف جديد ولا تبنّي
  // للعملية المعلقة. إعادة تحميل التبويب نفسه (علامة قديمة/غائبة)
  // تحتفظ بمعرّفه فتستعيد عمليته كما كان.
  function resolveTabId(input) {
    const now = Number((input && input.nowMs) || Date.now());
    const stored = String((input && input.storedTabId) || '').trim();
    const markerMs = Number((input && input.liveMarkerMs) || 0);
    const fresh = Number.isFinite(markerMs) && markerMs > 0 && (now - markerMs) < 5000;
    if (stored && !fresh) return { tabId: stored, duplicated: false };
    const makeId = (input && input.makeId)
      || (() => `tab-${now}-${Math.floor(Math.random() * 1e9)}`);
    return { tabId: makeId(), duplicated: Boolean(stored) };
  }
  // د-تحسين: بحث العملاء كان تعدادًا بلا سقف — الآن 20 نتيجة
  // كحد أقصى وبلا نتائج قبل كتابة بحث.
  function customerSearchResults(customers, query, limit) {
    const max = Math.max(1, Math.min(Number(limit) || 20, 20));
    const q = String(query || '').trim().toLowerCase();
    const list = Array.isArray(customers) ? customers : [];
    if (!q) return [];
    return list.filter(c => c && (
      String(c.phone || '').toLowerCase().includes(q) ||
      String(c.name || '').toLowerCase().includes(q)
    )).slice(0, max);
  }
  // سجل شاشات نقي لزر رجوع الهاتف: الرجوع يمشي الصفحات داخل
  // المنصة ولا يخرج منها؛ في الجذر لا صفحة سابقة فيبقى.
  // دفع الشاشة الحالية لا يكررها.
  function createViewHistory(initialView) {
    const stack = [String(initialView || 'cashier')];
    return {
      current() { return stack[stack.length - 1]; },
      depth() { return stack.length; },
      canGoBack() { return stack.length > 1; },
      push(view) {
        const next = String(view || '');
        if (!next || next === stack[stack.length - 1]) return false;
        stack.push(next);
        // دفعة 5 (د-3): سقف 50 — يُبقي الجذر وآخر 49 تنقلًا، فلا
        // يكبر المكدس بلا حد مع كل تنقل.
        if (stack.length > 50) stack.splice(1, stack.length - 50);
        return true;
      },
      back() {
        if (stack.length <= 1) return null;
        stack.pop();
        return stack[stack.length - 1];
      }
    };
  }

  // د-تحسين: اختصارات لوحة المفاتيح بلا فائدة على الهاتف وتتداخل
  // مع لوحته — تُكشف اللمسية هنا وتُعطَّل هناك.
  function isTouchDevice() {
    try {
      if (typeof window !== 'undefined' && window.matchMedia
        && window.matchMedia('(pointer: coarse)').matches) return true;
    } catch (_) {}
    try {
      return typeof navigator !== 'undefined' && Number(navigator.maxTouchPoints || 0) > 0;
    } catch (_) { return false; }
  }

  global.MatgarUtils = Object.freeze({
    escapeHtml, isAdminRole, normalizeRole, internalEmailForUsername, usernameEmailProblem, isAdminUser, assistantAllowed, sameId, findById, mergeSettingsForm, validateSettingsForm, auditTimeMs, expensesInRange, isTrueFlag, isFalseFlag, isReturned, isDeletedFlag, isActiveFlag, isActiveSale, normalizeReturnedFlag, parseArabicNumber, expenseAmount, expenseCategory, normalizeExpenseRecord, normalizeBarcode, barcodeKey, roundMoney, sumMoneyField, formatMoney, daysToExpiry, todayArabic, formatDateShort, safeImageDataUrl, settingsRemovedKeys,
    csvCells, mapCsvHeader, parseCSV, parseCSVWithMeta, prepareMenuImport, importNumber,
    IMPORT_MAX_ROWS, IMPORT_MAX_COLS, IMPORT_MAX_CELLS, IMPORT_MAX_CELL_CHARS, importLimitProblem, importTextLimitProblem,
    csvCell, findDuplicateProduct, shiftCashSummary, shiftCloseSummary, shiftStoredBalancesMatch, expenseBelongsToShift, expenseShiftIdFor, storeOverviewSummary, lowStockProducts, currentStockRows, isAlreadyReturnedError, validReturnAdjustment, expiryAlertProducts,
    PAYMENT_METHODS, paymentPartsOf, paymentPartsCorrupt, paymentAmountOf, paymentCashAmount, paymentLabel,
    normalizeWhatsappNumber, dailyWhatsappSummary, whatsappDailyLink, whatsappExcelSharePlan,
    normalizeCustomerPhone, createSearchRateLimiter, deliverySettings, deliveryFeeForZone, deliveryFeeCheck, isDeliverySale, openDeliveryOrders, staleDeliveryOrders, isKitchenBoardSale, deliveryCustomerSummary, ORDER_TYPES, orderTypeMeta,
    normalizeSupplierName, hasSupplierName,
    normalizeOrderType, orderLabelForSale, TABLE_STATUS, tablePickerOptions, normalizeTableReference, ownOpenShifts, otherOpenShifts, kitchenOrderAge, staleKitchenOrders, isStuckKitchenSale, stuckTableSales, kitchenStuckReleasePlan, findZeroPriceSaleLines, zeroPriceSaleMessage, kitchenOrderGroups, KITCHEN_WARN_MS, KITCHEN_BULK_SERVE_MS, kitchenLateSettings, kitchenSimpleModeSettings, kitchenAdvancePlan, canChangeKitchenSimpleMode, applyKitchenSimpleModeSetting, kitchenOrderLate, kitchenStageStartMs, KITCHEN_LATE_DEFAULT_MINUTES, userRoleLabel, userLastLoginMs, userLastLoginText, defaultMinQtySettings, DEFAULT_MIN_QTY_DEFAULT, nextShiftNo, offlineShiftMessage, mergeOwnShifts, mergeSalesById, resolveOfflineShiftId, queuedInvoicesForShift,
    MENU_SECTIONS, MENU_CATEGORIES, normalizeMenuCategory, menuCategoryOrder, sortProductsByMenuCategory, menuSectionOf, menuTypeOf, groupMenuBySection, rankProductsBySales,
    receiptPreviewData, lastSuccessfulSale,
    describeFirestoreError,
    withTimeout, OPERATION_TIMEOUT_MS, loadScriptOnce, createKeyedHistoryLoader,
    normalizeRecipe, hasRecipe, validateRecipeLines, recipeDeductions, costMapOf, costValueOf, roundQty, legacyNum,
    recipeUnitCost, productUnitCost, saleItemUnitCost, saleLineUnitCost, saleItemLabel,
    buildSaleCostSnapshots, snapshotLineCost,
    checkLocalSaleStock, queuedReservedQuantities, productsWithQueuedReservations,
    isPermanentSyncError, isNetworkSyncError, nextOfflineRetryDelayMs, availableServings,
    currentSaleLinePrice, parkedPriceDrift, mergeShiftSales, parkedOrderMeta, deliverySearchMatches, shiftOpenedMs,
    PURCHASE_STATUS_LABELS, purchaseOrderTotals,
    applyPurchaseReceipt, mergePurchaseLines, validatePurchaseLines, stockCountLines, stockCountSkippedRecipes, stockCountTotals, prepareStockCountSettlement, stockCountXlsxSheets,
    nextCalendarDayMs, cairoDateKey, cairoDayStartMs, cairoNextDayStartMs, reportDayStart, reportDateKey, storePeriodReport, storePeriodReportCached, periodReportFingerprint, buildSalesAudit,
    periodReportXlsxSheets, backupXlsxSheets, buildStyledXlsx, monthSummaryRange,
    createPasswordVerifier, verifyPasswordVerifier,
    createSessionSignature, verifySessionSignature,
    estimateJsonBytes, cloudBackupDecision, CLOUD_BACKUP_WARN_BYTES, CLOUD_BACKUP_MAX_BYTES, splitBackupText, joinBackupChunks, BACKUP_CHUNK_MAX_BYTES, backupRestoreSummary, backupCompleteness, mergeLocalBackupRestore, overviewTimestamp,
    parkedClaimStatus, PARKED_CLAIM_TTL_MS,
    weeklyBackupDue, WEEKLY_BACKUP_INTERVAL_MS,
    sanitizeHealthMessage, addHealthError, healthErrorSummary, healthErrorFreshness, healthAgeLabel,
    systemHealthChecks, HEALTH_ERROR_LOG_MAX,
    loginRecordDecision, attemptLoginCandidates, loginLockoutDurationMs, loginEmailCandidates, loginFailureMessage, isInfraLoginError,
    ledgerBalances, ledgerMoveProblem, ledgerPartyMatches,
    PENDING_ONLINE_SALE_KEY, readPendingOnlineSaleOperation, writePendingOnlineSaleOperation, clearPendingOnlineSaleOperation,
    localKeysToClearOnLogout, localKeysToClearOnDeviceWipe, unsyncedQueueRecords, deviceWipeWarning,
    categoryForEditForm, categoryForSave, importQtyChanges,
    menuSectionTotals, filterMenuSectionSearch, customersBackTarget, shouldShowMore,
    kdsExplanation,
    createViewHistory,
    deliveryBoardLimitLabel, kitchenBoardLimitLabel, friendlyAuthError, returnResultMessage,
    resolveTabId, customerSearchResults, isTouchDevice
  });
}(window));
