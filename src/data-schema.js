/* سجل البيانات الموحد — مخطط واحد يقود المنصة كلها.
   لا «بيانات قديمة» و«بيانات جديدة»: كل سجل في كل مجموعة له نفس
   الحقول والأنواع والافتراضيات (موثقة في docs/DATA-SCHEMA.md)،
   والتطبيع الشامل (زر «تنظيف وتطبيع السجلات» في الإعدادات) يكمل
   أي سجل تاريخي ناقص أو خاطئ النوع مرة واحدة، بلا حذف أي سجل
   وبلا تغيير مبلغ أو كمية حقيقية: الرقم النصي يصبح رقمًا بنفس
   القيمة، والحقل الغائب يأخذ افتراضيه الموثق، والقيمة المستحيلة
   (سالب حيث تشترط القواعد موجبًا، عدّاد كسري، اسم أطول من الحد)
   تُصحَّح وتُذكر في التقرير. ما لا يمكن إصلاحه دون اختراع بيانات
   (أمر شراء بلا سطور، مصروف بمبلغ سالب) يبقى كما هو ويُبلَّغ عنه.
   الدوال هنا نقية (بلا Firestore) لتُختبر بمحاكاة بيانات قديمة
   مخلوطة؛ الكتابة الفعلية في collections-repository. */
(function (global) {
  'use strict';

  const SCHEMA_VERSION = 1;
  // قيمة خاصة تعني «احذف الحقل فعليًا» — المستودع يحوّلها إلى
  // FieldValue.delete() عند الكتابة.
  const DELETE_FIELD = '__matgarDeleteField__';

  const COLLECTIONS = [
    { name: 'products', label: 'المنتجات' },
    { name: 'categories', label: 'الفئات' },
    { name: 'suppliers', label: 'الموردون' },
    { name: 'productCosts', label: 'التكلفة السرية' },
    { name: 'customers', label: 'العملاء' },
    { name: 'users', label: 'المستخدمون' },
    { name: 'shifts', label: 'الورديات' },
    { name: 'sales', label: 'الفواتير' },
    { name: 'expenses', label: 'المصروفات' },
    { name: 'parkedOrders', label: 'الطلبات المعلقة' },
    { name: 'purchaseOrders', label: 'أوامر الشراء' },
    { name: 'stockCounts', label: 'جلسات الجرد' },
    { name: 'invoiceCounters', label: 'العدّادات' }
  ];
  // مجموعات لا تُطبَّع كتابةً فليست في القائمة أعلاه: حركات المخزون
  // سجل محاسبي ثابت (القواعد تمنع تحديثها أصلًا)، وطلبات
  // البيع/الاسترجاع سجل معاملات مكتملة، وسجل المراجعة والنسخ
  // السحابية أرشيف. (stockMoves/saleRequests/returnRequests/auditLog/backups)
  // وحركات الدفتر ledgerMoves سجل محاسبي ثابت مثلها (المرحلة 4:
  // بلا تعديل ولا حذف، التصحيح بحركة عكسية).
  // ومستند مفتاح المساعد adminSecrets/aiKey سر مدير فقط: لا يدخل
  // التطبيع ولا أي نسخة احتياطية أبدًا.

  const has = (data, field) => !!data && Object.prototype.hasOwnProperty.call(data, field)
    && data[field] !== undefined;

  // رقم من قيمة قديمة: الرقم كما هو، والنص الرقمي («١٢٥٫٥» أو
  // "125.5") بقيمته، وما عداه null (غير قابل للقراءة كرقم).
  /* ================= تطبيع الحقول الأساسية ================= */
  function num(value) {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') {
      let cleaned = value.trim()
        .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
        .replace(/٫/g, '.').replace(/٬/g, '');
      if (!cleaned) return null;
      // فاصلة عشرية «12,5» لا تصبح 125، وفواصل آلاف «1,000» تُحذف،
      // وما عداهما (hex وغيره) غير مقروء لا يُخمَّن.
      if (/^-?\d+,\d{1,2}$/.test(cleaned)) cleaned = cleaned.replace(',', '.');
      else if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(cleaned)) cleaned = cleaned.replace(/,/g, '');
      else if (cleaned.includes(',')) return null;
      if (!/^-?(\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
      const parsed = Number(cleaned);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }
  // ت-6: تقريب عشري آمن لنصف القرش.
  const roundCents = value => {
    const num = Number(value) || 0;
    const sign = num < 0 ? -1 : 1;
    const abs = Math.abs(num);
    const shifted = Number(abs + 'e2');
    return sign * Math.round(Number.isFinite(shifted) ? shifted : abs * 100) / 100;
  };
  function tsMillis(value) {
    if (!value) return 0;
    if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
    if (typeof value.toMillis === 'function') return value.toMillis();
    if (typeof value.seconds === 'number') return value.seconds * 1000;
    const parsed = num(value);
    if (parsed !== null) return parsed;
    // ح-9: تاريخ ISO نصي («2026-12-20T10:00:00Z») يُقرأ بدل
    // إبلاغه «بلا تاريخ»؛ غيره من النصوص لا يُخمَّن.
    if (typeof value === 'string'
      && /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.test(value.trim())) {
      const ms = Date.parse(value.trim());
      return Number.isFinite(ms) ? ms : 0;
    }
    return 0;
  }
  const isBool = value => typeof value === 'boolean';
  // مفتاح تليفون من معرّف مستند: نفس تطبيع customerPhoneKey في
  // المستودع (أرقام عربية ← لاتينية، ‎+‎/00 تُحذف، ‎20‎+1… ← ‎0‎…).
  // معرّف مولّد (‎cust-…‎/عشوائي) لا يطابق رقمًا فيرجع '' — فلا
  // يُختم معرّف مولّد كهاتف أبدًا (عيب 19).
  function phoneKeyFromId(id) {
    let text = String(id || '').trim()
      .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
      .replace(/[\s\-().]/g, '');
    if (text.startsWith('+')) text = text.slice(1);
    else if (text.startsWith('00')) text = text.slice(2);
    if (!/^\d+$/.test(text)) return '';
    if (/^20(1\d{9})$/.test(text)) text = '0' + text.slice(2);
    return text.length >= 8 && text.length <= 15 ? text : '';
  }
  // قيمة منطقية قديمة: true/false كما هي، والنصوص الشائعة تُقرأ،
  // والغائب/غير المفهوم يرجع الافتراضي الموثق للحقل.
  function boolOr(value, fallback, unfixable, field) {
    if (isBool(value)) return value;
    // نفس جدول flagOn/isTrueFlag: قصّ وحالة أحرف (' 1 '/' TRUE ').
    if (value === 1 || (typeof value === 'string'
      && ['true', '1'].includes(value.trim().toLowerCase()))) return true;
    if (value === 0 || (typeof value === 'string'
      && ['false', '0'].includes(value.trim().toLowerCase()))) return false;
    if (value === undefined || value === null) return fallback;
    // قيمة حاضرة غير مفهومة («yes»/«disabled») لا تنقلب للافتراضي
    // الخطر (نشط/غير محذوف/غير مرتجع): تذهب للاتجاه المقيّد الآمن
    // وتُبلَّغ ليراجعها المدير — وبقاؤها كما هي كان سيرفض رقعة
    // التطبيع كلها من القواعد.
    if (Array.isArray(unfixable)) {
      unfixable.push(`قيمة غير مفهومة في حقل ${field || 'منطقي'} — جُعلت بالاتجاه الآمن، راجعها`);
    }
    return field && field.endsWith('active') ? false : true;
  }
  function str(value, max) {
    const text = value === null || value === undefined ? '' : String(value);
    return max ? text.slice(0, max) : text;
  }
  const sameJson = (a, b) => JSON.stringify(a === undefined ? null : a)
    === JSON.stringify(b === undefined ? null : b);

  // باني التصحيح: لا يكتب إلا الحقول المتغيرة فعلًا — إعادة تشغيل
  // التطبيع على سجل مطبَّع ترجع تصحيحًا فارغًا (idempotent).
  function patcher(data) {
    const patch = {};
    const fields = [];
    return {
      patch,
      fields,
      set(field, value) {
        if (!sameJson(data[field], value)) { patch[field] = value; fields.push(field); }
      },
      // حقل مطلوب في المخطط: يُكتب إن غاب أو اختلف نوعه/قيمته.
      ensure(field, value) {
        if (!has(data, field) || !sameJson(data[field], value)) {
          patch[field] = value; fields.push(field);
        }
      }
    };
  }

  // مبلغ تشترط القواعد أن يكون رقمًا بين 0 و100 مليون: النصي
  // بقيمته، والغائب/غير المقروء/السالب صفرًا (ويُذكر في التقرير
  // عبر اسم الحقل)، والأكبر من الحد يُقصّ للحد.
  function moneyValue(value) {
    const parsed = num(value);
    if (parsed === null || parsed < 0) return 0;
    return roundCents(Math.min(100000000, parsed));
  }
  // ح-9: مبلغ حاضر غير مقروء («125.50 ج.م») لا يُصفَّر بصمت —
  // يُترك كما هو ويُبلَّغ؛ الغائب وحده يأخذ صفر الافتراضي الموثق.
  function moneyField(p, data, field, unfixable, onlyIfHas, zeroIfBad) {
    if (!has(data, field)) {
      if (!onlyIfHas) p.ensure(field, 0);
      return;
    }
    const parsed = num(data[field]);
    if (parsed === null || parsed < 0) {
      // حقول تشترطها القواعد رقمية (مجاميع وردية): تركها فاسدة
      // يرفض رقعة السجل كله، فتُصفَّر مع بلاغ صريح لا بصمت.
      if (zeroIfBad) {
        p.ensure(field, 0);
        unfixable.push(`مبلغ غير مقروء في حقل ${field} — جُعل صفرًا، راجعه`);
      } else {
        unfixable.push(`مبلغ غير مقروء في حقل ${field} — تُرك كما هو، راجعه`);
      }
      return;
    }
    p.ensure(field, roundCents(Math.min(100000000, parsed)));
  }
  function countValue(value) {
    const parsed = num(value);
    if (parsed === null || parsed < 0) return 0;
    return Math.floor(parsed);
  }
  function qtyValue(value, max) {
    const parsed = num(value);
    if (parsed === null || parsed < 0) return 0;
    return Math.min(max || 1000000, Math.round(parsed * 1000000) / 1000000);
  }

  function normalizeRecipeList(recipe, selfId, unfixable) {
    const byId = new Map();
    let droppedInvalid = 0;
    (Array.isArray(recipe) ? recipe : []).forEach(entry => {
      const productId = str(entry && entry.productId).trim();
      const qty = num(entry && entry.qty);
      if (!productId || productId === String(selfId || '')) return;
      if (qty === null || qty <= 0 || qty > 1000000) { droppedInvalid += 1; return; }
      byId.set(productId, Math.round(((byId.get(productId) || 0) + qty) * 1000000) / 1000000);
    });
    if (droppedInvalid > 0 && Array.isArray(unfixable)) {
      unfixable.push(`وصفة فيها ${droppedInvalid} سطر بلا صنف أو بكمية غير صالحة — أُسقطت، راجعها`);
    }
    const entries = [...byId.entries()];
    if (entries.length > 50 && Array.isArray(unfixable)) {
      unfixable.push(`وصفة أطول من 50 مكونًا — قُصّت ${entries.length - 50} مكونًا، راجعها`);
    }
    return entries.slice(0, 50).map(([productId, qty]) => ({ productId, qty }));
  }
  // أحجام/إضافات: قائمة عناصر {name, price} بأنواع سليمة؛ العنصر
  // بلا اسم يُحذف من القائمة (لا يُباع حجم مجهول)، والسعر النصي
  // يصبح رقمًا بقيمته.
  function normalizeOptionsList(list, unfixable, field) {
    if (!Array.isArray(list)) return [];
    const mapped = list
      .map(entry => {
        if (!entry || typeof entry !== 'object') return null;
        const name = str(entry.name, 100).trim();
        if (!name) return null;
        const out = { ...entry, name, price: moneyValue(entry.price) };
        if (has(entry, 'factor')) {
          const factor = num(entry.factor);
          out.factor = factor !== null && factor > 0 ? factor : 1;
        }
        return out;
      })
      .filter(Boolean);
    if (mapped.length > 50 && Array.isArray(unfixable)) {
      unfixable.push(`قائمة ${field || 'أحجام/إضافات'} أطول من 50 — قُصّت ${mapped.length - 50} عنصرًا، راجعها`);
    }
    return mapped.slice(0, 50);
  }
  // ح-9 (إعادة مراجعة): مبلغ حاضر غير مقروء داخل قائمة (سعر
  // سطر/جزء دفع/تكلفة شراء) لا يُصفَّر بصمت — القواعد لا
  // تتحقق من هذه الحقول الداخلية عند تحديث المدير، فيُترك
  // كما هو ويُبلَّغ. المقروء يصبح رقمًا بقيمته كالمعتاد.
  function moneyOrKeep(value, unfixable, label) {
    const parsed = num(value);
    if (parsed === null || parsed < 0) {
      if (Array.isArray(unfixable)) {
        unfixable.push(`مبلغ غير مقروء في حقل ${label} — تُرك كما هو، راجعه`);
      }
      return value;
    }
    return roundCents(Math.min(100000000, parsed));
  }
  // سطور فاتورة/طلب: الكمية والسعر أرقام بقيمتهما، والاسم مقصوص
  // لحد القواعد. السطر نفسه لا يُحذف أبدًا من فاتورة تاريخية.
  /* ================= تطبيع سطور البيع وجدول المجموعات ================= */
  function normalizeSaleItems(items, unfixable) {
    if (!Array.isArray(items)) return null;
    return items.map(item => {
      if (!item || typeof item !== 'object') return item;
      const out = { ...item };
      if (has(item, 'name')) out.name = str(item.name, 200);
      if (has(item, 'qty')) out.qty = qtyValue(item.qty);
      ['price', 'sellPrice', 'unitPrice', 'total', 'lineTotal', 'lineDiscount', 'discount'].forEach(field => {
        if (has(item, field)) out[field] = moneyOrKeep(item[field], unfixable, `items.${field}`);
      });
      return out;
    });
  }

  const NORMALIZERS = {
    products(id, data, ctx, p, unfixable) {
      const name = str(data.name, 200).trim();
      p.ensure('name', name || 'صنف بدون اسم');
      p.ensure('qty', qtyValue(data.qty));
      // صنف بلا سعر لا يُباع مجانًا: سعر صفر + علامة needsPrice
      // حتى يدخل المدير سعرًا صريحًا (نفس اتفاق الاستيراد).
      const sellPrice = moneyValue(data.sellPrice);
      // سعر منتج غير مقروء: صفر + needsPrice (علامة صريحة لا صمت)،
      // وتركه نصيًا كان سيرفض رقعة التطبيع كلها من validProduct.
      p.ensure('sellPrice', sellPrice);
      if (!has(data, 'sellPrice') || num(data.sellPrice) === null || num(data.sellPrice) < 0) p.set('needsPrice', true);
      else if (data.needsPrice === true && sellPrice > 0) p.set('needsPrice', false);
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
      p.ensure('active', boolOr(data.active, true, unfixable, 'data.active'));
      p.ensure('category', str(data.category, 100));
      p.ensure('barcode', str(data.barcode, 64).trim());
      p.ensure('unit', str(data.unit, 30));
      p.ensure('minQty', qtyValue(data.minQty));
      p.ensure('sizes', normalizeOptionsList(data.sizes, unfixable, 'sizes'));
      p.ensure('modifiers', normalizeOptionsList(data.modifiers, unfixable, 'modifiers'));
      p.ensure('recipe', normalizeRecipeList(data.recipe, id, unfixable));
      // buyPrice مكانه productCosts؛ الترحيل يسبق التطبيع في
      // المستودع، وما بقي هنا تعارض تكلفة يُبلَّغ ولا يُمسح.
      if (has(data, 'buyPrice')) {
        moneyField(p, data, 'buyPrice', unfixable, true);
        unfixable.push('تكلفة شراء باقية على المنتج (تعارض مع التكلفة السرية) — راجعها من شاشة المنيو');
      }
      if (has(data, 'deletedAt') && num(data.deletedAt) === null) p.set('deletedAt', 0);
    },
    categories(id, data, ctx, p, unfixable) {
      p.ensure('name', str(data.name, 100).trim() || str(id, 100));
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
    },
    suppliers(id, data, ctx, p, unfixable) {
      p.ensure('name', str(data.name, 200).trim() || 'مورد');
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
      if (has(data, 'phone')) p.set('phone', str(data.phone, 30));
      if (has(data, 'address')) p.set('address', str(data.address, 300));
    },
    productCosts(id, data, ctx, p, unfixable) {
      moneyField(p, data, 'buyPrice', unfixable);
      moneyField(p, data, 'recipeCost', unfixable, true);
      if (has(data, 'updatedBy')) p.set('updatedBy', str(data.updatedBy, 128));
    },
    customers(id, data, ctx, p, unfixable) {
      p.ensure('name', str(data.name, 100).trim());
      // الهاتف = المعرّف فقط إن كان المعرّف رقم تليفون فعلًا (الحالة
      // الطبيعية: المعرّف مفتاح التليفون). معرّف مولّد لا يُختم
      // كهاتف؛ وإن كان التليفون الحاضر صالحًا يُترك كما هو، وإلا
      // يُبلَّغ العميل بلا تليفون صالح بدل اختراع رقم (عيب 19).
      const idPhone = phoneKeyFromId(id);
      // يُكتب هاتف المعرّف فقط إن كان الهاتف الحاضر غائبًا أو غير
      // صالح؛ هاتف صالح مختلف (تغيّر بعد التسجيل) يُترك كما هو.
      if (idPhone && (!has(data, 'phone') || !phoneKeyFromId(data.phone))) p.ensure('phone', idPhone);
      else if (!has(data, 'phone') || !phoneKeyFromId(data.phone)) {
        unfixable.push('عميل بلا تليفون صالح — معرّفه مولّد وليس رقم تليفون، تُرك بلا تليفون');
      }
      p.ensure('address', str(data.address, 300));
      // نقاط تاريخية إن وُجدت تُحفظ كما هي بنوع سليم، ولا تُنشأ لعميل جديد.
      if (has(data, 'points')) p.set('points', Math.min(1000000000, countValue(data.points)));
      p.ensure('ordersCount', countValue(data.ordersCount));
      moneyField(p, data, 'totalSpent', unfixable);
      p.ensure('lastSaleId', str(data.lastSaleId, 128));
      p.ensure('createdBy', str(data.createdBy, 128));
      p.ensure('updatedBy', str(data.updatedBy, 128) || str(ctx.adminUid, 128));
      const knownCreatedMs = tsMillis(data.createdAt) || tsMillis(data.lastOrderAt)
        || tsMillis(data.date);
      const createdMs = knownCreatedMs || ctx.now;
      if (!knownCreatedMs && !has(data, 'createdAt')) {
        unfixable.push('عميل بلا تاريخ إنشاء — خُتم بتاريخ التطبيع لأن القواعد تشترطه');
      }
      if (!has(data, 'createdAt') || tsMillis(data.createdAt) === 0) p.set('createdAt', createdMs);
      const updatedMs = tsMillis(data.updatedAt) || createdMs;
      if (!has(data, 'updatedAt') || tsMillis(data.updatedAt) === 0) p.set('updatedAt', updatedMs);
      if (has(data, 'lastOrderAt') && data.lastOrderAt !== null
        && tsMillis(data.lastOrderAt) === 0) p.set('lastOrderAt', null);
      if (has(data, 'deleted')) p.set('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
    },
    users(id, data, ctx, p, unfixable) {
      const username = str(data.username, 100).trim();
      const name = str(data.name, 100).trim();
      p.ensure('username', username || name || str(id, 100));
      p.ensure('name', name || username || 'مستخدم');
      // دور غائب/غير معروف: لا يُخمَّن ولا يُختم «كاشير» بصمت —
      // الختم الصامت كان يعطي صلاحية بيع لمن لا دور له أصلًا ويخفي
      // أن سجله ناقص. يُترك بلا دور ويُبلَّغ، والمدير يحدّده صراحةً
      // من شاشة المستخدمين؛ حتى ذلك الحين يرفضه الدخول برسالة
      // «بلا دور» (loginRecordDecision). صيغ المدير القديمة
      // (manager/مدير/Admin) مدير فعلًا فتُطبع «admin».
      const roleRaw = String(data.role || '').trim().toLowerCase();
      if (roleRaw === 'admin' || roleRaw === 'manager' || roleRaw === 'administrator' || roleRaw === 'مدير') {
        p.set('role', 'admin');
      } else if (roleRaw === 'كاشير' || roleRaw === 'cashier') {
        // 'Cashier' تُكتب cashier صراحة (p.set لا يكتب إن تطابقت).
        p.set('role', 'cashier');
      } else {
        unfixable.push('دور غير معروف أو غائب — لم يُختم «كاشير»؛ حدّد الدور صراحةً من شاشة المستخدمين');
      }
      p.ensure('active', boolOr(data.active, true, unfixable, 'data.active'));
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
      if (has(data, 'authEmail') && typeof data.authEmail !== 'string') p.set('authEmail', DELETE_FIELD);
      if (has(data, 'activeShiftId') && data.activeShiftId !== null
        && typeof data.activeShiftId !== 'string') p.set('activeShiftId', null);
      // دفعة 3 (29): الهاش يُحذف فقط لمن له حساب Auth (authEmail
      // أو معرّف 28 حرفًا) — مستخدم قديم وحيد بلا Auth يدخل
      // بهاشه فقط، وحذفه يقفل دخوله نهائيًا.
      const hasAuth = (typeof data.authEmail === 'string' && data.authEmail.trim() !== '')
        || (typeof id === 'string' && id.length === 28);
      if (hasAuth) {
        if (has(data, 'password')) p.set('password', DELETE_FIELD);
        if (has(data, 'passwordHash')) p.set('passwordHash', DELETE_FIELD);
      } else if (has(data, 'password') || has(data, 'passwordHash')) {
        unfixable.push('مستخدم قديم بلا حساب Auth — أُبقي هاش كلمة المرور؛ أنشئ له حساب Auth أولًا ثم احذف الهاش');
      }
    },
    shifts(id, data, ctx, p, unfixable) {
      const shiftNoRaw = num(data.shiftNo);
      const shiftNo = countValue(data.shiftNo);
      if (shiftNoRaw !== null && !Number.isInteger(shiftNoRaw)) {
        unfixable.push('رقم وردية كسري — تُرك كما هو');
      } else p.ensure('shiftNo', shiftNo >= 1 ? shiftNo : ctx.nextShiftNo());
      if (data.status === 'open' || data.status === 'closed') p.ensure('status', data.status);
      else if (has(data, 'status') && data.status !== '') {
        p.ensure('status', 'closed');
        unfixable.push('حالة وردية غير معروفة — جُعلت مغلقة بالاتجاه الآمن، راجعها');
      } else if (ctx.forCreation) p.ensure('status', 'open');
      else {
        // م-15: وردية تاريخية بلا حالة لا تولد «مفتوحة» شبحًا —
        // تُغلق بالاتجاه الآمن وتُبلَّغ ليراجعها المدير.
        p.ensure('status', 'closed');
        unfixable.push('حالة وردية غائبة — جُعلت مغلقة بالاتجاه الآمن لا مفتوحة، راجعها');
      }
      const openedMs = tsMillis(data.openedAt) || tsMillis(data.date)
        || tsMillis(data.createdAt) || tsMillis(data.closedAt);
      if (typeof data.openedAt !== 'number' || !Number.isFinite(data.openedAt)) {
        p.set('openedAt', openedMs);
      }
      p.ensure('openedById', str(data.openedById, 128));
      if (has(data, 'openedByName')) p.set('openedByName', str(data.openedByName, 100));
      moneyField(p, data, 'openingCash', unfixable, false, true);
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
      ['totalSales', 'cashSales', 'cardSales', 'walletSales', 'deliveryFees']
        .forEach(field => moneyField(p, data, field, unfixable, false, true));
      p.ensure('salesCount', countValue(data.salesCount));
      // عدّادا نقاط تاريخيان إن وُجدا يُحفظان، ولا يُنشآن لوردية جديدة.
      ['loyaltyPointsEarned', 'loyaltyPointsRedeemed'].forEach(field => {
        if (has(data, field)) p.set(field, countValue(data[field]));
      });
      p.ensure('lastSaleId', str(data.lastSaleId, 128));
      // نقد الإغلاق وفارقه قد يكونان سالبين شرعًا (فارق الدرج) —
      // النوع يُظبط والقيمة لا تُمس.
      ['closingCash', 'expectedCash', 'cashDifference'].forEach(field => {
        if (has(data, field)) {
          const parsed = num(data[field]);
          if (parsed === null) unfixable.push(`مبلغ غير مقروء في حقل ${field} — تُرك كما هو، راجعه`);
          else p.set(field, roundCents(parsed));
        }
      });
      if (has(data, 'closedAt') && typeof data.closedAt !== 'number') {
        p.set('closedAt', tsMillis(data.closedAt));
      }
    },
    sales(id, data, ctx, p, unfixable) {
      const invoiceNoRaw = num(data.invoiceNo);
      const invoiceNo = countValue(data.invoiceNo);
      if (invoiceNoRaw !== null && !Number.isInteger(invoiceNoRaw)) {
        unfixable.push('رقم فاتورة كسري — تُرك كما هو حتى لا يتكرر رقم آخر');
      } else if (invoiceNo >= 1) p.ensure('invoiceNo', invoiceNo);
      else unfixable.push('فاتورة بلا رقم صالح — تُركت كما هي');
      p.ensure('cashierId', str(data.cashierId, 128));
      const items = normalizeSaleItems(data.items, unfixable);
      if (items === null || items.length === 0) unfixable.push('فاتورة بلا سطور صالحة — تُركت كما هي');
      else p.set('items', items);
      ['subtotal', 'discount', 'tax', 'total', 'received', 'change',
        'deliveryFee', 'loyaltyDiscount', 'cashReceived'].forEach(field => {
        moneyField(p, data, field, unfixable, true);
      });
      ['loyaltyPointsEarned', 'loyaltyPointsRedeemed'].forEach(field => {
        if (has(data, field)) p.set(field, countValue(data[field]));
      });
      if (has(data, 'loyaltyBalanceAfter') && data.loyaltyBalanceAfter !== null) {
        p.set('loyaltyBalanceAfter', countValue(data.loyaltyBalanceAfter));
      }
      // م-15: غياب جوهري يُبلَّغ ولا يُخترع — إجمالي غائب لا
      // يصبح صفرًا، وطريقة غائبة لا تصبح نقديًا إلا اشتقاقًا
      // من أجزاء دفع موجودة فعلًا.
      if (!has(data, 'total')) {
        unfixable.push('فاتورة بلا إجمالي (total) — تُركت بلا إجمالي، راجعها');
      }
      if (!has(data, 'paymentMethod')) {
        if (Array.isArray(data.paymentParts) && data.paymentParts.length) {
          p.set('paymentMethod', 'تقسيم');
        } else {
          unfixable.push('فاتورة بلا طريقة دفع (paymentMethod) — تُركت كما هي، راجعها');
        }
      }
      const methods = ['نقدي', 'بطاقة', 'محفظة', 'تقسيم'];
      if (has(data, 'paymentMethod') && !methods.includes(data.paymentMethod)) {
        p.set('paymentMethod', Array.isArray(data.paymentParts) && data.paymentParts.length
          ? 'تقسيم' : 'نقدي');
        unfixable.push('طريقة دفع غير معروفة جُعلت «نقدي» — راجع الفاتورة');
      }
      if (Array.isArray(data.paymentParts)) {
        p.set('paymentParts', data.paymentParts.map(part => {
          if (!part || typeof part !== 'object') return part;
          // مبلغ غائب أصلًا: صفر مع بلاغ (تركه غائبًا يكسر
          // بنية الجزء)؛ الحاضر غير المقروء يُترك ويُبلَّغ.
          if (!has(part, 'amount')) {
            unfixable.push('جزء دفع بلا مبلغ — جُعل صفرًا، راجع الفاتورة');
            return { method: str(part.method, 20), amount: 0 };
          }
          return { method: str(part.method, 20),
            amount: moneyOrKeep(part.amount, unfixable, 'paymentParts.amount') };
        }));
      }
      p.ensure('returned', boolOr(data.returned, false, unfixable, 'data.returned'));
      // التاريخان وجهان لحقيقة واحدة: يُكمل أحدهما من الآخر، ولا
      // يُختم أيٌّ منهما بتاريخ اليوم أبدًا.
      const dateMs = tsMillis(data.date) || tsMillis(data.createdAt);
      if (dateMs) {
        if (typeof data.date !== 'number') p.set('date', dateMs);
        if (!has(data, 'createdAt') || tsMillis(data.createdAt) === 0) p.set('createdAt', dateMs);
      } else {
        unfixable.push('فاتورة بلا تاريخ — تُركت بلا تاريخ');
      }
      if (has(data, 'shiftId') && data.shiftId !== null) p.set('shiftId', str(data.shiftId, 128));
      else if (!has(data, 'shiftId')) p.set('shiftId', null);
      // حالة مطبخ/توصيل غائبة على فاتورة تاريخية تبقى غائبة —
      // إضافتها «جديد» كانت ستغرق المطبخ بطلبات قديمة. عيب 33: الغائبة
      // تُستبعد من المطبخ صراحة في كل مكان (renderKitchen و
      // readKitchenPending وعدّادات المطبخ في shared-utils)، فلا تُحسب
      // «جديد» ضمنيًا في أي موضع. الحاضرة بقيمة مجهولة تُغلق
      // («تم التقديم»/«تم التوصيل»).
      if (has(data, 'kitchenStatus')
        && !['new', 'preparing', 'ready', 'served'].includes(data.kitchenStatus)) {
        p.set('kitchenStatus', 'served');
      }
      if (has(data, 'deliveryStatus') && data.deliveryStatus !== null
        && !['new', 'on_way', 'delivered'].includes(data.deliveryStatus)) {
        p.set('deliveryStatus', 'delivered');
      }
      if (has(data, 'customerId') && data.customerId !== null) {
        const customerId = str(data.customerId, 15).trim();
        p.set('customerId', customerId.length >= 8 ? customerId : null);
      }
      if (has(data, 'customerName')) p.set('customerName', str(data.customerName, 100));
      if (has(data, 'customerPhone')) p.set('customerPhone', str(data.customerPhone, 15));
      if (has(data, 'customerAddress')) p.set('customerAddress', str(data.customerAddress, 300));
      if (has(data, 'deleted')) p.set('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
    },
    expenses(id, data, ctx, p, unfixable) {
      const amount = num(data.amount);
      // مبلغ غائب/غير مقروء لا يُصفَّر بصمت: التصفير كان يخفي
      // مصروفًا مجهول القيمة في التقارير كأنه صفر حقيقي. يُبلَّغ
      // ويُترك بلا مبلغ ليراجعه المدير ويضع القيمة الصحيحة (عيب 19).
      if (amount === null) unfixable.push('مصروف بلا مبلغ صالح — تُرك بلا مبلغ');
      else if (amount < 0) unfixable.push('مصروف بمبلغ سالب — تُرك كما هو');
      else p.ensure('amount', roundCents(amount));
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
      if (has(data, 'title')) p.set('title', str(data.title, 200));
      if (has(data, 'category')) p.set('category', str(data.category, 100).trim());
      if (has(data, 'note')) p.set('note', str(data.note, 500));
      const dateMs = tsMillis(data.date) || tsMillis(data.createdAt);
      if (dateMs && typeof data.date !== 'number') p.set('date', dateMs);
      else if (!dateMs) unfixable.push('مصروف بلا تاريخ — تُرك بلا تاريخ');
    },
    parkedOrders(id, data, ctx, p, unfixable) {
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
      p.ensure('createdById', str(data.createdById, 128));
      const items = normalizeSaleItems(data.items, unfixable);
      if (items === null) { p.set('items', []); unfixable.push('طلب معلق بلا سطور — فُرّغت سطوره'); }
      else p.set('items', items);
      const dateMs = tsMillis(data.date) || tsMillis(data.createdAt);
      if (dateMs && typeof data.date !== 'number') p.set('date', dateMs);
      // إجمالي معلق غير مقروء يُترك ويُبلَّغ (القواعد لا تشترط نوعه).
      moneyField(p, data, 'total', unfixable, true);
      if (has(data, 'customerName')) p.set('customerName', str(data.customerName, 100));
      if (has(data, 'customerPhone')) p.set('customerPhone', str(data.customerPhone, 15));
    },
    purchaseOrders(id, data, ctx, p, unfixable) {
      p.ensure('supplierName', str(data.supplierName, 200).trim() || 'مورد');
      if (!Array.isArray(data.items) || data.items.length === 0) {
        unfixable.push('أمر شراء بلا سطور صالحة — تُرك كما هو');
      } else {
        if (data.items.length > 200) {
          unfixable.push(`أمر شراء أطول من 200 سطر — قُصّت ${data.items.length - 200} سطرًا، راجعه`);
        }
        p.set('items', data.items.slice(0, 200).map(item => {
          if (!item || typeof item !== 'object') return item;
          const out = { ...item };
          if (has(item, 'qty')) out.qty = qtyValue(item.qty);
          if (has(item, 'receivedQty')) out.receivedQty = qtyValue(item.receivedQty);
          ['cost', 'unitCost', 'buyPrice', 'total'].forEach(field => {
            if (has(item, field)) out[field] = moneyOrKeep(item[field], unfixable, `items.${field}`);
          });
          if (has(item, 'name')) out.name = str(item.name, 200);
          return out;
        }));
      }
      if (['draft', 'sent', 'partial', 'received'].includes(data.status)) p.ensure('status', data.status);
      else if (has(data, 'status') && data.status !== '') {
        p.ensure('status', 'received');
        unfixable.push('حالة أمر شراء غير معروفة — جُعلت مستلمة حتى لا يُستلم مرتين، راجعها');
      } else p.ensure('status', 'draft');
      // totalCost تشترطه القواعد رقمًا (validPurchaseOrder):
      // غير المقروء يُصفَّر مع بلاغ صريح لا بصمت، كالمجاميع.
      moneyField(p, data, 'totalCost', unfixable, false, true);
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
      const dateMs = tsMillis(data.date) || tsMillis(data.createdAt);
      if (dateMs && typeof data.date !== 'number') p.set('date', dateMs);
    },
    stockCounts(id, data, ctx, p, unfixable) {
      if (data.status === 'confirmed' || data.status === 'draft') p.ensure('status', data.status);
      else if (has(data, 'status') && data.status !== '') {
        p.ensure('status', 'confirmed');
        unfixable.push('حالة جلسة جرد غير معروفة — جُعلت مؤكدة حتى لا تُسوّى مرتين، راجعها');
      } else p.ensure('status', 'draft');
      if (!Array.isArray(data.lines) || data.lines.length === 0) {
        unfixable.push('جلسة جرد بلا سطور — تُركت كما هي');
      } else {
        if (data.lines.length > 500) {
          unfixable.push(`جلسة جرد أطول من 500 سطر — قُصّت ${data.lines.length - 500} سطرًا، راجعها`);
        }
        p.set('lines', data.lines.slice(0, 500).map(line => {
          if (!line || typeof line !== 'object') return line;
          const out = { ...line };
          // عيب 26: حقل diff نفسه يُطبَّع رقميًا مثل إخوته — كان يبقى
          // نصيًا إن وصل نصيًا، فيكسر حسابات الفروق لاحقًا.
          ['systemQty', 'countedQty', 'diffQty', 'diff'].forEach(field => {
            if (has(line, field) && line[field] !== null) {
              const parsed = num(line[field]);
              out[field] = parsed === null ? null : Math.round(parsed * 1000000) / 1000000;
            }
          });
          if (has(line, 'name')) out.name = str(line.name, 200);
          return out;
        }));
      }
      p.ensure('deleted', boolOr(data.deleted, false, unfixable, 'data.deleted'));
      const dateMs = tsMillis(data.date) || tsMillis(data.createdAt);
      if (dateMs && typeof data.date !== 'number') p.set('date', dateMs);
    },
    invoiceCounters(id, data, ctx, p, unfixable) {
      if (id === 'main') {
        // العدّاد لا يرجع أبدًا: إن كان خلف أعلى فاتورة موجودة
        // رُفع فوقها حتى لا تتكرر أرقام الفواتير.
        const next = countValue(data.nextInvoiceNo);
        p.ensure('nextInvoiceNo', Math.max(next, ctx.maxInvoiceNo + 1, 1000));
        p.ensure('lastCashierId', str(data.lastCashierId, 128));
        p.ensure('lastSaleId', str(data.lastSaleId, 128));
      } else if (id === 'shift') {
        const next = countValue(data.nextShiftNo);
        p.ensure('nextShiftNo', Math.max(next, ctx.maxShiftNo + 1, 1));
        p.ensure('lastCashierId', str(data.lastCashierId, 128));
        p.ensure('lastShiftId', str(data.lastShiftId, 128));
      }
    }
  };

  /* ================= تطبيع سجل واحد وكل المجموعات ================= */
  function normalizeRecord(collection, id, data, ctx) {
    const context = { now: Date.now(), adminUid: '', maxInvoiceNo: 0, maxShiftNo: 0,
      nextShiftNo: () => 1, ...(ctx || {}) };
    const record = data && typeof data === 'object' ? data : {};
    const p = patcher(record);
    const unfixable = [];
    const normalizer = NORMALIZERS[collection];
    if (normalizer) normalizer(String(id), record, context, p, unfixable);
    return { patch: p.patch, fields: p.fields, unfixable };
  }

  // تطبيع كل المجموعات دفعة واحدة: أعلى رقم فاتورة/وردية يُحسب
  // أولًا حتى تُسند الأرقام الناقصة فوقه بلا تكرار، والعدّادات
  // تُرفع فوق الموجود فعلًا.
  function normalizeAll(docsByCollection, ctx) {
    const source = docsByCollection || {};
    const maxInvoiceNo = (source.sales || []).reduce(
      (max, sale) => Math.max(max, countValue(sale && sale.invoiceNo)), 0);
    let maxShiftNo = (source.shifts || []).reduce(
      (max, shift) => Math.max(max, countValue(shift && shift.shiftNo)), 0);
    const context = { now: Date.now(), adminUid: '', ...(ctx || {}),
      maxInvoiceNo, maxShiftNo,
      nextShiftNo: () => { maxShiftNo += 1; return maxShiftNo; } };
    const report = { schemaVersion: SCHEMA_VERSION, collections: {}, totalDocs: 0,
      totalChanged: 0, totalUnfixable: 0 };
    const patches = [];
    COLLECTIONS.forEach(({ name, label }) => {
      const docs = Array.isArray(source[name]) ? source[name] : [];
      const entry = { label, total: docs.length, changed: 0, unfixable: [] };
      docs.forEach(doc => {
        const { patch, fields, unfixable } = normalizeRecord(name, doc.id, doc, context);
        if (fields.length) {
          entry.changed += 1;
          patches.push({ collection: name, id: String(doc.id), patch, fields });
        }
        unfixable.forEach(reason => entry.unfixable.push({ id: String(doc.id), reason }));
      });
      report.collections[name] = entry;
      report.totalDocs += entry.total;
      report.totalChanged += entry.changed;
      report.totalUnfixable += entry.unfixable.length;
    });
    return { report, patches };
  }

  // إنشاء سجل جديد: نفس المخطط من أول لحظة — الافتراضيات تُملأ
  // والأنواع تُظبط قبل أي كتابة، فلا يولد سجل ناقص أبدًا.
  function withDefaults(collection, data, ctx) {
    const record = { ...(data && typeof data === 'object' ? data : {}) };
    const { patch } = normalizeRecord(collection, record.id || '', record, { ...(ctx || {}), forCreation: true });
    Object.entries(patch).forEach(([field, value]) => {
      if (value === DELETE_FIELD) delete record[field];
      else record[field] = value;
    });
    return record;
  }

  const api = Object.freeze({
    SCHEMA_VERSION, DELETE_FIELD, COLLECTIONS,
    normalizeRecord, normalizeAll, withDefaults, num, tsMillis
  });
  global.MatgarSchema = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
