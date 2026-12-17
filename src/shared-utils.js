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

  function escapeHtml(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[char]));
  }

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
    let text = String(value).trim()
      .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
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

  function roundMoney(value) {
    const num = Number(value) || 0;
    return Math.round(num * 100) / 100;
  }

  function formatMoney(value, currency = 'ج.م') {
    return roundMoney(value).toFixed(2) + ' ' + String(currency);
  }

  function daysToExpiry(dateStr, now = new Date()) {
    if (!dateStr) return null;
    try {
      const expiry = new Date(dateStr).setHours(0, 0, 0, 0);
      const today = new Date(now).setHours(0, 0, 0, 0);
      return Math.round((expiry - today) / 86400000);
    } catch (_) {
      return null;
    }
  }

  function todayArabic(now = new Date()) {
    try {
      return new Date(now).toLocaleDateString('ar-EG', {
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric'
      });
    } catch (_) {
      return '';
    }
  }

  function formatDateShort(timestamp) {
    try {
      const date = new Date(timestamp);
      return date.toLocaleDateString('ar-EG', { month: '2-digit', day: '2-digit' }) + ' ' +
        date.toLocaleTimeString('ar-EG', { hour: '2-digit', minute: '2-digit' });
    } catch (_) {
      return '';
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

  function csvCells(line, delimiter) {
    const cells = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const char = line[i];
      if (char === '"' && line[i + 1] === '"') { cell += '"'; i += 1; continue; }
      if (char === '"') { quoted = !quoted; continue; }
      if (char === delimiter && !quoted) { cells.push(cell.trim()); cell = ''; continue; }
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
      headers.forEach((key, index) => { if (key) values[key] = (cells[index] || '').trim(); });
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

    function parseMenuOptions(value, label) {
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
        return { name, price };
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
      const numericFields = [
        ['buyPrice', 'تكلفة الصنف', false],
        ['sellPrice', 'سعر البيع', false],
        ['qty', 'الكمية', true],
        ['minQty', 'حد التنبيه', true],
        ['preparationTime', 'مدة التحضير', true]
      ];
      for (const [field, label, integer] of numericFields) {
        if (!present.has(field) || isBlank(values[field])) continue;
        const number = importNumber(values[field], NaN);
        if (!Number.isFinite(number) || number < 0) {
          invalidReason = `${label} ليست رقمًا صحيحًا غير سالب`;
          break;
        }
        patch[field] = integer ? Math.floor(number) : number;
      }
      if (invalidReason) { reject(entry, invalidReason); continue; }

      if (present.has('barcode')) patch.barcode = barcode;
      if (present.has('category') && !isBlank(values.category)) {
        const category = String(values.category).trim();
        if (category.length > 100) { reject(entry, 'اسم الفئة أطول من 100 حرف'); continue; }
        patch.category = category;
      }
      if (present.has('unit') && !isBlank(values.unit)) patch.unit = String(values.unit).trim();
      if (present.has('type') && !isBlank(values.type)) {
        const type = String(values.type).trim();
        if (!['food', 'drink', 'dessert', 'addon', 'other'].includes(type)) {
          reject(entry, 'نوع الصنف غير معروف');
          continue;
        }
        patch.type = type;
      }
      if (present.has('description')) {
        const description = String(values.description ?? '').trim();
        if (description.length > 300) { reject(entry, 'الوصف أطول من 300 حرف'); continue; }
        patch.description = description;
      }
      try {
        if (present.has('sizes')) patch.sizes = parseMenuOptions(values.sizes, 'الأحجام');
        if (present.has('modifiers')) patch.modifiers = parseMenuOptions(values.modifiers, 'الإضافات');
      } catch (error) {
        reject(entry, error.message);
        continue;
      }
      if (present.has('kitchenStation') && !isBlank(values.kitchenStation)) {
        patch.kitchenStation = String(values.kitchenStation).trim();
      }
      if (present.has('active') && !isBlank(values.active)) {
        const activeText = norm(values.active);
        if (['لا', 'no', 'false', '0', 'مخفي'].includes(activeText)) patch.active = false;
        else if (['نعم', 'yes', 'true', '1', 'ظاهر'].includes(activeText)) patch.active = true;
        else { reject(entry, 'قيمة «ظاهر للبيع» غير مفهومة'); continue; }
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
          restored: existing.deleted === true, matchedBy,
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
  function importNumber(value, fallback = 0) {
    let normalized = String(value ?? '').trim()
      .replace(/[٠-٩]/g, digit => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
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
    const number = parseFloat(normalized);
    return Number.isFinite(number) ? number : fallback;
  }

  // خلية CSV واحدة مع تهريب علامات التنصيص (RFC 4180).
  function csvCell(value) {
    return `"${String(value ?? '').replace(/"/g, '""')}"`;
  }

  // بناء نص CSV من صفوف (كل صف مصفوفة خلايا) بفاصل ; كما في قوالب المنصة.
  function toCsvRows(rows) {
    return rows.map(row => row.map(csvCell).join(';')).join('\r\n') + '\r\n';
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

  // ملخص نقد الوردية: رصيد الافتتاح + مبيعات نقدية غير مرتجعة للوردية
  // − مصروفات الوردية (تاريخها داخل زمن الوردية). النقد المتوقع القديم
  // كان يتجاهل المصروفات فيضخّم الدرج.
  function shiftCashSummary(shift, sales, expenses, nowMs) {
    const openedAt = Number(shift.openedAt || 0);
    const closedAt = Number(shift.closedAt || nowMs || Date.now());
    const cashSales = (Array.isArray(sales) ? sales : [])
      .filter(s => s.shiftId === shift.id && !s.returned && s.paymentMethod === 'نقدي')
      .reduce((sum, s) => sum + Number(s.total || 0), 0);
    const shiftExpenses = (Array.isArray(expenses) ? expenses : [])
      .filter(e => e.deleted !== true && Number(e.date || 0) >= openedAt && Number(e.date || 0) <= closedAt)
      .reduce((sum, e) => sum + Number(e.amount || 0), 0);
    return {
      cashSales,
      shiftExpenses,
      expectedCash: Math.max(0, Number(shift.openingCash || 0) + cashSales - shiftExpenses)
    };
  }

  // ملخص «متابعة المحل» على الفون: حساب نقي من البيانات المحمّلة أصلًا في
  // state، بلا أي قراءة إضافية. الصلاحيات تُفرض هنا أيضًا كخط دفاع أخير:
  // المدير يرى كل ما حُمّل، وأي دور آخر لا يرى إلا مبيعاته وورديته هو،
  // ولا تُحسب له تنبيهات المخزون (شاشة المكونات للمدير فقط في الواجهة).
  function overviewTimestamp(value) {
    if (value && typeof value.toMillis === 'function') return Number(value.toMillis()) || 0;
    if (value && Number.isFinite(Number(value.seconds))) return Number(value.seconds) * 1000;
    return Number(value) || 0;
  }
  function storeOverviewSummary(input) {
    const data = input || {};
    const user = data.currentUser || {};
    const isAdmin = user.role === 'admin';
    const nowMs = Number(data.nowMs) || Date.now();
    const today = new Date(nowMs);
    today.setHours(0, 0, 0, 0);
    const todayStart = today.getTime();
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    const tomorrowStart = tomorrow.getTime();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStart = yesterday.getTime();
    const saleTime = sale => overviewTimestamp(sale && (sale.date || sale.createdAt));
    const visibleSales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(sale => sale && (isAdmin || String(sale.cashierId || '') === String(user.id || '')))
      .map(sale => ({ ...sale, _overviewTime: saleTime(sale) }))
      .sort((a, b) => b._overviewTime - a._overviewTime);
    const activeSales = visibleSales.filter(sale => !sale.returned);
    const inRange = (sale, start, end) => sale._overviewTime >= start && sale._overviewTime < end;
    const todaySales = activeSales.filter(sale => inRange(sale, todayStart, tomorrowStart));
    const yesterdaySales = activeSales.filter(sale => inRange(sale, yesterdayStart, todayStart));
    const sumSales = list => list.reduce((sum, sale) => sum + (Number(sale.total) || 0), 0);
    const todayTotal = sumSales(todaySales);
    const yesterdayTotal = sumSales(yesterdaySales);

    const soldMap = new Map();
    todaySales.forEach(sale => {
      (Array.isArray(sale.items) ? sale.items : []).forEach(item => {
        const name = String((item && (item.name || item.nameSnapshot)) || '').trim();
        if (!name) return;
        soldMap.set(name, (soldMap.get(name) || 0) + (Number(item.qty) || 0));
      });
    });
    const topItems = [...soldMap.entries()]
      .map(([name, qty]) => ({ name, qty }))
      .sort((a, b) => b.qty - a.qty || a.name.localeCompare(b.name, 'ar'))
      .slice(0, 5);

    const openShifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && shift.deleted !== true && shift.status === 'open'
        && (isAdmin || String(shift.openedById || '') === String(user.id || '')))
      .sort((a, b) => overviewTimestamp(b.openedAt) - overviewTimestamp(a.openedAt));
    const openShift = openShifts[0] || null;
    const shiftCash = openShift
      ? shiftCashSummary(openShift, visibleSales, data.expenses, nowMs)
      : null;

    const kitchenStatuses = ['new', 'preparing', 'ready'];
    const kitchenPending = visibleSales
      .filter(sale => !sale.returned && kitchenStatuses.includes(sale.kitchenStatus || 'new'))
      .sort((a, b) => a._overviewTime - b._overviewTime);
    const kitchenCounts = { new: 0, preparing: 0, ready: 0 };
    kitchenPending.forEach(sale => { kitchenCounts[sale.kitchenStatus || 'new'] += 1; });
    const oldestKitchen = kitchenPending[0] || null;

    const lowStock = isAdmin
      ? (Array.isArray(data.products) ? data.products : [])
        .filter(product => product && product.deleted !== true && product.active !== false
          && (Number(product.qty) || 0) <= (Number(product.minQty) || 0))
        .map(product => ({
          id: product.id,
          name: String(product.name || ''),
          qty: Number(product.qty) || 0,
          minQty: Number(product.minQty) || 0,
          unit: String(product.unit || '')
        }))
        .sort((a, b) => (a.qty <= 0 ? 0 : 1) - (b.qty <= 0 ? 0 : 1)
          || (a.qty - a.minQty) - (b.qty - b.minQty)
          || a.name.localeCompare(b.name, 'ar'))
      : [];

    return {
      isAdmin,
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
        expectedCash: shiftCash.expectedCash,
        cashSales: shiftCash.cashSales,
        shiftExpenses: shiftCash.shiftExpenses,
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
      latestSales: visibleSales.slice(0, 5).map(sale => ({
        id: sale.id,
        invoiceNo: sale.invoiceNo,
        date: sale._overviewTime,
        total: Number(sale.total) || 0,
        paymentMethod: String(sale.paymentMethod || 'نقدي'),
        returned: !!sale.returned
      }))
    };
  }

  /* ===== تقرير المحل الدوري والملخص الشهري وتحليل المنيو =====
     حساب نقي واحد من البيانات المحمّلة أصلًا في state (نافذة 90 يومًا
     وسقف حماية الحصة) — الشاشة والشيت يقرآن نفس الكائن فلا تختلف
     أرقامهما أبدًا. الفترة [startMs, endMs) والمقارنة بالفترة السابقة
     المماثلة (أو نطاق سابق صريح للملخص الشهري). الجزئية (قصّ السقف)
     يقررها المستدعي من salesHistoryCompleteFromMs ويعلّمها بوضوح. */
  function reportDayStart(ms) {
    const day = new Date(Number(ms) || 0);
    day.setHours(0, 0, 0, 0);
    return day.getTime();
  }
  function reportDateKey(ms) {
    const day = new Date(Number(ms) || 0);
    const pad = value => String(value).padStart(2, '0');
    return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  }
  // نطاق شهر منتهٍ: monthsAgo=1 الشهر الماضي كاملًا، 2 الذي قبله...
  function monthSummaryRange(nowMs, monthsAgo) {
    const now = new Date(Number(nowMs) || Date.now());
    const back = Math.max(1, Math.floor(Number(monthsAgo) || 1));
    const start = new Date(now.getFullYear(), now.getMonth() - back, 1);
    const end = new Date(now.getFullYear(), now.getMonth() - back + 1, 1);
    return {
      startMs: start.getTime(),
      endMs: end.getTime(),
      key: `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}`,
      days: Math.round((end.getTime() - start.getTime()) / 86400000)
    };
  }
  function storePeriodReport(input) {
    const data = input || {};
    const startMs = Number(data.startMs) || 0;
    const endMs = Number(data.endMs) || 0;
    const previousEndMs = Number(data.previousEndMs) || startMs;
    const previousStartMs = Number(data.previousStartMs) || (startMs - (endMs - startMs));
    const saleTime = sale => overviewTimestamp(sale && (sale.date || sale.createdAt));
    const allSales = (Array.isArray(data.sales) ? data.sales : [])
      .filter(Boolean)
      .map(sale => ({ ...sale, _reportTime: saleTime(sale) }));
    const allExpenses = (Array.isArray(data.expenses) ? data.expenses : [])
      .filter(expense => expense && expense.deleted !== true)
      .map(expense => ({ ...expense, _reportTime: overviewTimestamp(expense.date) }));
    const inPeriod = (time, from, to) => time >= from && time < to;

    // تمريرة واحدة على المبيعات والمصاريف بدل مرشحات وتجميعات متكررة:
    // عند 3000 فاتورة محمّلة كان الحساب يمر على القائمة نحو عشر مرات.
    // ترتيب الجمع نفسه كما كان، فالأرقام مطابقة تمامًا.
    function totalsFor(from, to) {
      let revenue = 0, margin = 0, invoiceCount = 0;
      let returnsCount = 0, returnsTotal = 0, discountTotal = 0, taxTotal = 0;
      for (const sale of allSales) {
        if (!inPeriod(sale._reportTime, from, to)) continue;
        if (sale.returned) {
          returnsCount += 1;
          returnsTotal += Number(sale.total) || 0;
          continue;
        }
        invoiceCount += 1;
        revenue += Number(sale.total) || 0;
        taxTotal += Number(sale.tax) || 0;
        let itemsMargin = 0, itemsDiscount = 0;
        for (const item of (Array.isArray(sale.items) ? sale.items : [])) {
          const lineDiscount = Number(item.discount ?? item.lineDiscount) || 0;
          itemsMargin += ((Number(item.price ?? item.unitPrice) || 0) - (Number(item.buyPrice) || 0))
            * (Number(item.qty) || 0) - lineDiscount;
          itemsDiscount += lineDiscount;
        }
        margin += itemsMargin - (Number(sale.discount) || 0);
        discountTotal += (Number(sale.discount) || 0) + itemsDiscount;
      }
      let expensesTotal = 0;
      for (const expense of allExpenses) {
        if (inPeriod(expense._reportTime, from, to)) expensesTotal += Number(expense.amount) || 0;
      }
      return {
        revenue,
        expenses: expensesTotal,
        net: revenue - expensesTotal,
        margin,
        netProfit: margin - expensesTotal,
        invoiceCount,
        averageInvoice: invoiceCount ? revenue / invoiceCount : 0,
        returnsCount,
        returnsTotal,
        discountTotal,
        taxTotal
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

    const periodSales = allSales.filter(sale => inPeriod(sale._reportTime, startMs, endMs));
    const activeSales = periodSales.filter(sale => !sale.returned);
    const periodExpenses = allExpenses
      .filter(expense => inPeriod(expense._reportTime, startMs, endMs))
      .sort((a, b) => b._reportTime - a._reportTime);

    const paymentMap = new Map();
    activeSales.forEach(sale => {
      const method = String(sale.paymentMethod || 'نقدي');
      const entry = paymentMap.get(method) || { method, count: 0, total: 0 };
      entry.count += 1;
      entry.total += Number(sale.total) || 0;
      paymentMap.set(method, entry);
    });
    const payments = [...paymentMap.values()]
      .map(entry => ({ ...entry, share: totals.revenue > 0 ? (entry.total / totals.revenue) * 100 : 0 }))
      .sort((a, b) => b.total - a.total);

    const expenseCategoryMap = new Map();
    periodExpenses.forEach(expense => {
      const category = String(expense.category || 'أخرى');
      const entry = expenseCategoryMap.get(category) || { category, count: 0, total: 0 };
      entry.count += 1;
      entry.total += Number(expense.amount) || 0;
      expenseCategoryMap.set(category, entry);
    });
    const expensesByCategory = [...expenseCategoryMap.values()].sort((a, b) => b.total - a.total);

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
      if (sale.returned) bucket.returnsCount += 1;
      else { bucket.revenue += Number(sale.total) || 0; bucket.invoiceCount += 1; }
    }
    for (const expense of periodExpenses) {
      bucketFor(expense._reportTime).expenses += Number(expense.amount) || 0;
    }
    const daily = [];
    for (let dayMs = reportDayStart(startMs); dayMs < endMs;) {
      const next = new Date(dayMs);
      next.setDate(next.getDate() + 1);
      const bucket = dailyBuckets.get(dayMs) || { revenue: 0, expenses: 0, invoiceCount: 0, returnsCount: 0 };
      daily.push({
        dateMs: dayMs,
        dateKey: reportDateKey(dayMs),
        revenue: bucket.revenue,
        expenses: bucket.expenses,
        net: bucket.revenue - bucket.expenses,
        invoiceCount: bucket.invoiceCount,
        returnsCount: bucket.returnsCount
      });
      dayMs = next.getTime();
    }

    // الورديات المتداخلة مع الفترة (فتحت قبلها وأُغلقت فيها تُحسب).
    // أرقام نقد الوردية من كل مبيعاتها المحمّلة لا من الفترة فقط.
    // تجميع المبيعات بالوردية مرة واحدة بدل ترشيح الكل لكل وردية.
    const salesByShift = new Map();
    for (const sale of allSales) {
      if (sale.returned || sale.shiftId === undefined || sale.shiftId === null) continue;
      const own = salesByShift.get(sale.shiftId);
      if (own) own.push(sale); else salesByShift.set(sale.shiftId, [sale]);
    }
    const shifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && shift.deleted !== true)
      .map(shift => {
        const openedAt = overviewTimestamp(shift.openedAt);
        const closedAt = shift.closedAt ? overviewTimestamp(shift.closedAt) : null;
        return { shift, openedAt, closedAt };
      })
      .filter(({ openedAt, closedAt }) => openedAt < endMs && (closedAt === null || closedAt >= startMs))
      .sort((a, b) => a.openedAt - b.openedAt)
      .map(({ shift, openedAt, closedAt }) => {
        const ownSales = salesByShift.get(shift.id) || [];
        const cash = shiftCashSummary(shift, ownSales, allExpenses, endMs);
        const expectedCash = closedAt !== null && Number.isFinite(Number(shift.expectedCash)) && shift.expectedCash !== undefined && shift.expectedCash !== null
          ? Number(shift.expectedCash)
          : cash.expectedCash;
        const actualCash = closedAt !== null && shift.closingCash !== undefined && shift.closingCash !== null
          ? Number(shift.closingCash) || 0
          : null;
        const cashDifference = actualCash === null
          ? null
          : (Number.isFinite(Number(shift.cashDifference)) && shift.cashDifference !== undefined && shift.cashDifference !== null
            ? Number(shift.cashDifference)
            : actualCash - expectedCash);
        return {
          id: shift.id,
          shiftNo: shift.shiftNo ?? null,
          status: shift.status === 'open' ? 'open' : 'closed',
          openedAt,
          closedAt,
          openedByName: String(shift.openedByName || ''),
          invoiceCount: ownSales.length,
          salesTotal: ownSales.reduce((sum, sale) => sum + (Number(sale.total) || 0), 0),
          cashSales: cash.cashSales,
          shiftExpenses: cash.shiftExpenses,
          openingCash: Number(shift.openingCash) || 0,
          expectedCash,
          actualCash,
          cashDifference
        };
      });
    const closedShifts = shifts.filter(shift => shift.status === 'closed');
    const shiftTotals = {
      count: shifts.length,
      closedCount: closedShifts.length,
      openCount: shifts.length - closedShifts.length,
      expectedCash: closedShifts.reduce((sum, shift) => sum + shift.expectedCash, 0),
      actualCash: closedShifts.reduce((sum, shift) => sum + (shift.actualCash || 0), 0),
      cashDifference: closedShifts.reduce((sum, shift) => sum + (shift.cashDifference || 0), 0)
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
        status: product.active === false ? 'hidden' : 'active'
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
          status: known ? (known.deleted ? 'deleted' : (known.product.active === false ? 'hidden' : 'active')) : 'unknown'
        });
        const qty = Number(item.qty) || 0;
        entry.qty += qty;
        entry.revenue += Math.max(0, (Number(item.price ?? item.unitPrice) || 0) * qty
          - (Number(item.discount ?? item.lineDiscount) || 0));
        if (!seenInInvoice.has(key)) { entry.invoiceCount += 1; seenInInvoice.add(key); }
      });
    });
    const totalItemQty = [...itemMap.values()].reduce((sum, item) => sum + item.qty, 0);
    const totalItemRevenue = [...itemMap.values()].reduce((sum, item) => sum + item.revenue, 0);
    const items = [...itemMap.values()]
      .map(item => ({
        ...item,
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
      totals,
      comparison,
      payments,
      expensesByCategory,
      expenses: periodExpenses.map(expense => ({
        dateMs: expense._reportTime,
        dateKey: reportDateKey(expense._reportTime),
        category: String(expense.category || 'أخرى'),
        note: String(expense.note || ''),
        amount: Number(expense.amount) || 0,
        byUserName: String(expense.byUserName || '')
      })),
      daily,
      shifts,
      shiftTotals,
      items,
      topItems,
      slowItems,
      zeroSalesCount: items.filter(item => item.qty <= 0).length,
      totalItemQty,
      totalItemRevenue
    };
  }

  // صفوف شيت التقرير من نفس كائن الحساب الذي تعرضه الشاشة — مصدر واحد
  // للأرقام، فلا يختلف الشيت عن الشاشة. الأرقام خام لتُحسب في Excel.
  function periodReportCsvRows(report, meta) {
    const info = meta || {};
    const statusLabel = { active: 'ظاهر', hidden: 'مخفي', deleted: 'محذوف', unknown: 'غير موجود في المنيو الحالية' };
    const percent = value => value === null || value === undefined ? '' : Math.round(value * 10) / 10;
    const rows = [
      [info.title || 'تقرير المحل الدوري'],
      ['المحل', info.storeName || ''],
      ['الفترة', info.periodLabel || ''],
      ['من', reportDateKey(report.startMs)],
      ['إلى', reportDateKey(report.endMs - 1)],
      ['تاريخ إنشاء التقرير', info.generatedLabel || ''],
      ['حالة البيانات', info.partial ? 'بيانات جزئية — لم تُجلب كل فواتير الفترة' : 'بيانات مكتملة'],
      [],
      ['الملخص'],
      ['البند', 'القيمة'],
      ['إجمالي الإيرادات', report.totals.revenue],
      ['المصاريف', report.totals.expenses],
      ['الصافي (إيرادات - مصاريف)', report.totals.net],
      ['هامش الربح قبل المصاريف', report.totals.margin],
      ['صافي الربح (هامش - مصاريف)', report.totals.netProfit],
      ['عدد الفواتير', report.totals.invoiceCount],
      ['متوسط الفاتورة', Math.round(report.totals.averageInvoice * 100) / 100],
      ['عدد المرتجعات', report.totals.returnsCount],
      ['إجمالي المرتجعات', report.totals.returnsTotal],
      ['إجمالي الخصومات', report.totals.discountTotal],
      ['إجمالي الضريبة', report.totals.taxTotal],
      [],
      ['المقارنة بالفترة السابقة المماثلة'],
      ['البند', 'الفترة الحالية', 'الفترة السابقة', 'نسبة التغير %'],
      ['الإيرادات', report.totals.revenue, report.comparison.previous.revenue, percent(report.comparison.revenueChangePercent)],
      ['المصاريف', report.totals.expenses, report.comparison.previous.expenses, percent(report.comparison.expensesChangePercent)],
      ['الصافي', report.totals.net, report.comparison.previous.net, percent(report.comparison.netChangePercent)],
      ['عدد الفواتير', report.totals.invoiceCount, report.comparison.previous.invoiceCount, percent(report.comparison.invoiceChangePercent)],
      [],
      ['طرق الدفع'],
      ['طريقة الدفع', 'عدد الفواتير', 'الإجمالي', 'النسبة %'],
      ...report.payments.map(payment => [payment.method, payment.count, payment.total, percent(payment.share)]),
      [],
      ['تفصيل كل يوم'],
      ['اليوم', 'الإيرادات', 'المصاريف', 'الصافي', 'عدد الفواتير', 'المرتجعات'],
      ...report.daily.map(day => [day.dateKey, day.revenue, day.expenses, day.net, day.invoiceCount, day.returnsCount]),
      [],
      ['الورديات'],
      ['رقم الوردية', 'الحالة', 'فتحها', 'وقت الفتح', 'وقت الإغلاق', 'عدد الفواتير', 'إجمالي المبيعات', 'مبيعات نقدية', 'مصاريف الوردية', 'رصيد الافتتاح', 'النقد المتوقع', 'النقد الفعلي', 'الفارق'],
      ...report.shifts.map(shift => [
        shift.shiftNo ?? '',
        shift.status === 'open' ? 'مفتوحة' : 'مغلقة',
        shift.openedByName,
        new Date(shift.openedAt).toISOString(),
        shift.closedAt ? new Date(shift.closedAt).toISOString() : '',
        shift.invoiceCount,
        shift.salesTotal,
        shift.cashSales,
        shift.shiftExpenses,
        shift.openingCash,
        shift.expectedCash,
        shift.actualCash ?? '',
        shift.cashDifference ?? ''
      ]),
      ['إجمالي الورديات المغلقة', report.shiftTotals.closedCount, '', '', '', '', '', '', '', '', report.shiftTotals.expectedCash, report.shiftTotals.actualCash, report.shiftTotals.cashDifference],
      [],
      ['تحليل المنيو — كل الأصناف'],
      ['الصنف', 'الفئة', 'الحالة', 'الكمية المباعة', 'الإيراد', 'نسبة الكمية %', 'نسبة الإيراد %', 'عدد الفواتير'],
      ...report.items.map(item => [
        item.name,
        item.category,
        statusLabel[item.status] || item.status,
        item.qty,
        Math.round(item.revenue * 100) / 100,
        percent(item.qtyShare),
        percent(item.revenueShare),
        item.invoiceCount
      ]),
      [],
      ['المصاريف بالفئة'],
      ['الفئة', 'العدد', 'الإجمالي'],
      ...report.expensesByCategory.map(entry => [entry.category, entry.count, entry.total]),
      [],
      ['تفصيل المصاريف'],
      ['اليوم', 'الفئة', 'ملاحظة', 'المبلغ', 'سجلها'],
      ...report.expenses.map(expense => [expense.dateKey, expense.category, expense.note, expense.amount, expense.byUserName])
    ];
    return rows;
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
    text: 11, center: 12, date: 13, datetime: 14, warn: 15, total: 16
  };
  function xlsxEscape(value) {
    return String(value ?? '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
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
      '<numFmts count="4">' +
      '<numFmt numFmtId="164" formatCode="#,##0.00"/>' +
      '<numFmt numFmtId="165" formatCode="#,##0"/>' +
      '<numFmt numFmtId="166" formatCode="0.0&quot;%&quot;"/>' +
      '<numFmt numFmtId="167" formatCode="yyyy-mm-dd"/>' +
      '</numFmts>' +
      '<fonts count="7">' +
      font(11, '1D2B24', false) + font(16, 'FFFFFF', true) + font(11, '5A6B61', false) +
      font(12, 'FFFFFF', true) + font(11, 'FFFFFF', true) + font(11, '1D2B24', true) +
      font(11, '92560F', true) +
      '</fonts>' +
      '<fills count="7">' +
      '<fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill>' +
      fill('0C6F5A') + fill('D9EFE3') + fill('EEF7F2') + fill('095844') + fill('FAEAD2') +
      '</fills>' +
      `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${border}</borders>` +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="17">' +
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
      return `<c r="${ref}" s="${styleId}"><v>${value}</v></c>`;
    }
    return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${xlsxEscape(value)}</t></is></c>`;
  }
  function xlsxSheetXml(sheet) {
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
    const rowXml = rows.map((row, rowIndex) => {
      const cells = Array.isArray(row) ? row : [];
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
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      `<sheetViews><sheetView workbookViewId="0" rightToLeft="1" showGridLines="0">${pane}</sheetView></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="20"/>` +
      `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
      `<sheetData>${rowXml}</sheetData>` +
      (merges.length ? `<mergeCells count="${merges.length}">${merges.join('')}</mergeCells>` : '') +
      `<pageSetup paperSize="9" orientation="${sheet.landscape ? 'landscape' : 'portrait'}" fitToWidth="1" fitToHeight="0"/>` +
      '<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>' +
      '<headerFooter><oddFooter><C>&amp;P / &amp;N</C></oddFooter></headerFooter>' +
      '</worksheet>';
  }
  // sheets: [{ name, rows, colWidths?, freezeRows?, landscape?, printTitleRows? }]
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
      ...named.map((sheet, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: xlsxSheetXml(sheet) }))
    ]);
  }

  // أوراق تقرير المحل الدوري/الملخص الشهري من نفس كائن حساب الشاشة.
  function periodReportXlsxSheets(report, meta) {
    const info = meta || {};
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
        { v: info.partial ? 'بيانات جزئية — لم تُجلب كل فواتير الفترة' : 'بيانات مكتملة', style: info.partial ? 'warn' : 'text', span: 3 }],
      [],
      [{ v: 'الملخص', style: 'section', span: 4 }],
      header(['البند', 'القيمة', '', '']),
      [{ v: 'إجمالي الإيرادات', style: 'label' }, { v: report.totals.revenue, style: 'moneyTotal' }],
      [{ v: 'المصاريف', style: 'label' }, { v: report.totals.expenses, style: 'money' }],
      [{ v: 'الصافي (إيرادات - مصاريف)', style: 'labelBold' }, { v: report.totals.net, style: 'moneyTotal' }],
      [{ v: 'هامش الربح قبل المصاريف', style: 'label' }, { v: report.totals.margin, style: 'money' }],
      [{ v: 'صافي الربح (هامش - مصاريف)', style: 'labelBold' }, { v: report.totals.netProfit, style: 'moneyTotal' }],
      [{ v: 'عدد الفواتير', style: 'label' }, { v: report.totals.invoiceCount, style: 'int' }],
      [{ v: 'متوسط الفاتورة', style: 'label' }, { v: Math.round(report.totals.averageInvoice * 100) / 100, style: 'money' }],
      [{ v: 'عدد المرتجعات', style: 'label' }, { v: report.totals.returnsCount, style: 'int' }],
      [{ v: 'إجمالي المرتجعات', style: 'label' }, { v: report.totals.returnsTotal, style: 'money' }],
      [{ v: 'إجمالي الخصومات', style: 'label' }, { v: report.totals.discountTotal, style: 'money' }],
      [{ v: 'إجمالي الضريبة', style: 'label' }, { v: report.totals.taxTotal, style: 'money' }],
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
        { v: item.qty, style: 'int' },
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
    return [
      { name: 'الملخص', rows: summaryRows, colWidths: [34, 20, 20, 18], freezeRows: 2, printTitleRows: 2 },
      { name: 'التفصيل اليومي', rows: dailyRows, colWidths: [16, 18, 18, 18, 16, 14], freezeRows: 2, printTitleRows: 2 },
      { name: 'الورديات', rows: shiftRows, freezeRows: 2, printTitleRows: 2, landscape: true },
      { name: 'تحليل المنيو', rows: menuRows, colWidths: [30, 20, 16, 16, 18, 16, 16, 16], freezeRows: 2, printTitleRows: 2, landscape: true },
      { name: 'المصاريف', rows: expenseRows, colWidths: [18, 20, 34, 18, 18], freezeRows: 2, printTitleRows: 2 }
    ];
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
  async function createPasswordVerifier(password) {
    if (!global.crypto || !global.crypto.subtle || typeof global.btoa !== 'function') return null;
    const iterations = 120000;
    const salt = global.crypto.getRandomValues(new Uint8Array(16));
    const bits = await derivePasswordBits(password, salt, iterations);
    return { algo: 'PBKDF2-SHA256', iterations, salt: bytesToBase64(salt), hash: bytesToBase64(new Uint8Array(bits)) };
  }
  async function verifyPasswordVerifier(password, verifier) {
    if (!verifier || verifier.algo !== 'PBKDF2-SHA256' || !global.crypto || !global.crypto.subtle) return false;
    try {
      const bits = await derivePasswordBits(password, base64ToBytes(verifier.salt), Number(verifier.iterations) || 120000);
      const actual = bytesToBase64(new Uint8Array(bits));
      const expected = String(verifier.hash || '');
      let diff = actual.length ^ expected.length;
      for (let i = 0; i < actual.length; i += 1) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
      return diff === 0;
    } catch (_) { return false; }
  }

  // حدود حجم النسخة الاحتياطية السحابية: مستند Firestore حدّه 1MB، والنسخة
  // الكاملة في مستند واحد كانت تفشل بصمت عند تجاوزه. القرار هنا نقي قابل
  // للاختبار: فوق الحد الآمن لا تُكتب النسخة أصلًا ويُنصح بالتنزيل، وقرب
  // الحد تحذير قبل الكتابة.
  const CLOUD_BACKUP_WARN_BYTES = 750000;
  const CLOUD_BACKUP_MAX_BYTES = 950000;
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


  /* ===== صحة النظام وسجل الأخطاء =====
     أي خطأ في النظام ولو بسيطًا يجب أن يظهر للمدير في لوحة صحة النظام
     بدل أن يضيع في console أو toast عابر. السجل محلي محدود (آخر 50
     نوع خطأ) ويبقى بعد التحديث في localStorage عند المستدعي؛ التكرار
     نفسه يُجمَّع بعدّاد حتى لا يُغرق السجل. الرسائل تُنقّى من البريد
     وكلمات السر والرموز الطويلة قبل الحفظ، ولا تُحفظ أي بيانات حساسة.
     الفحوص حساب نقي من الحالة المحمّلة والقياسات الموجودة — صفر قراءات
     Firestore إضافية؛ فحص الاتصال الحي بزر صريح عند المستدعي فقط. */
  const HEALTH_ERROR_LOG_MAX = 50;
  function sanitizeHealthMessage(value) {
    let text = String(value === null || value === undefined ? '' : value);
    text = text.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[بريد مخفي]');
    text = text.replace(/(password|passwd|pwd|باسورد|كلمة المرور|كلمه المرور)\s*[:=]?\s*\S+/gi, '$1 [مخفي]');
    text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[رمز مخفي]');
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

    if (!data.online) {
      add('connection', 'الاتصال بقاعدة البيانات', 'warn',
        'بدون إنترنت — العمل المحلي مستمر والمبيعات تُحفظ في طابور المزامنة',
        'تحقق من الشبكة؛ ستتم المزامنة تلقائيًا عند عودتها');
    } else if (data.cloud) {
      add('connection', 'الاتصال بقاعدة البيانات', 'ok', 'متصل بقاعدة البيانات السحابية');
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
    const lastSyncAt = Number(data.lastSyncAt) || 0;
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
    const queuePending = queueItems.filter(item => item.status === 'pending' || item.status === 'syncing');
    const queueFailed = queueItems.filter(item => item.status === 'failed');
    const queueOldest = [...queuePending, ...queueFailed]
      .reduce((oldest, item) => Math.min(oldest, Number(item.createdAt) || Infinity), Infinity);
    const queueAge = Number.isFinite(queueOldest) ? `، أقدمها ${healthAgeLabel(queueOldest, nowMs)}` : '';
    if (queueFailed.length) {
      const reason = sanitizeHealthMessage((queueFailed.find(item => item.lastError) || {}).lastError);
      add('queue', 'عمليات دون اتصال', 'bad',
        `${queueFailed.length} عملية فشلت ولم تصل للسحابة${queuePending.length ? ` و${queuePending.length} بانتظار المزامنة` : ''}${queueAge}${reason ? ` · آخر سبب: ${reason}` : ''}`,
        'افتح مركز المزامنة من الإعدادات، راجع السبب، ثم أعد المحاولة');
    } else if (queuePending.length) {
      add('queue', 'عمليات دون اتصال', 'warn',
        `${queuePending.length} عملية بانتظار المزامنة ولم تصل للسحابة بعد${queueAge}`,
        data.online ? 'افتح مركز المزامنة من الإعدادات واضغط «مزامنة الآن»' : 'ستتم مزامنتها تلقائيًا عند عودة الإنترنت');
    } else {
      add('queue', 'عمليات دون اتصال', 'ok', 'لا عمليات معلقة — كل شيء وصل للسحابة');
    }

    if (isAdmin && data.backup) {
      const lastBackupAt = Number(data.backup.lastSuccessAt) || 0;
      const backupFailedAt = Number(data.backup.lastFailureAt) || 0;
      if (backupFailedAt > lastBackupAt) {
        add('backup', 'النسخة الاحتياطية', 'bad',
          `آخر محاولة نسخ احتياطي فشلت ${healthAgeLabel(backupFailedAt, nowMs)}${lastBackupAt ? `، وآخر نسخة ناجحة ${healthAgeLabel(lastBackupAt, nowMs)}` : '، ولا توجد نسخة ناجحة بعد'}`,
          'نزّل نسخة احتياطية الآن من الإعدادات وتحقق من مجلد التنزيلات');
      } else if (!lastBackupAt) {
        add('backup', 'النسخة الاحتياطية', 'warn',
          'لم تُنزَّل أي نسخة احتياطية بعد على هذا الجهاز',
          'نزّل نسخة احتياطية من الإعدادات الآن');
      } else if (weeklyBackupDue(lastBackupAt, nowMs)) {
        add('backup', 'النسخة الاحتياطية', 'warn',
          `آخر نسخة ناجحة ${healthAgeLabel(lastBackupAt, nowMs)} — النسخة الأسبوعية مستحقة`,
          'نزّل النسخة الأسبوعية من الإعدادات أو من بانر المتابعة');
      } else {
        add('backup', 'النسخة الاحتياطية', 'ok',
          `آخر نسخة ناجحة ${healthAgeLabel(lastBackupAt, nowMs)}`);
      }
    }

    const openShifts = (Array.isArray(data.shifts) ? data.shifts : [])
      .filter(shift => shift && shift.deleted !== true && shift.status === 'open'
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
      .filter(sale => sale && (isAdmin || String(sale.cashierId || '') === userId));
    const kitchenStatuses = ['new', 'preparing', 'ready'];
    const kitchenPending = visibleSales
      .filter(sale => !sale.returned && kitchenStatuses.includes(sale.kitchenStatus || 'new'))
      .sort((a, b) => overviewTimestamp(a.date || a.createdAt) - overviewTimestamp(b.date || b.createdAt));
    if (!kitchenPending.length) {
      add('kitchen', 'طلبات المطبخ', 'ok', 'لا طلبات مطبخ معلقة');
    } else {
      const counts = { new: 0, preparing: 0, ready: 0 };
      kitchenPending.forEach(sale => { counts[sale.kitchenStatus || 'new'] += 1; });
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
      const activeProducts = (Array.isArray(data.products) ? data.products : [])
        .filter(product => product && product.deleted !== true && product.active !== false);
      const outOfStock = activeProducts.filter(product => (Number(product.qty) || 0) <= 0);
      const lowStock = activeProducts.filter(product =>
        (Number(product.qty) || 0) > 0 && (Number(product.qty) || 0) <= (Number(product.minQty) || 0));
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
      .filter(product => product && product.deleted !== true).length;
    if (data.dataLoadFailed) {
      add('data', 'بيانات المحل', 'bad',
        'فشل تحميل بيانات المحل — المعروض قد لا يكون كاملًا',
        'حدّث الصفحة؛ إن استمرت المشكلة راجع سجل الأخطاء بالأسفل');
    } else if (!productCount) {
      add('data', 'بيانات المحل', 'warn',
        'المنيو فارغ — لا أصناف محمّلة للبيع',
        isAdmin ? 'استورد المنيو أو أضف أصنافًا من شاشة المنيو' : 'أخبر المدير أن المنيو فارغ');
    } else {
      add('data', 'بيانات المحل', 'ok',
        `${productCount} صنف في المنيو · ${visibleSales.length} فاتورة محمّلة`);
    }

    const sw = data.sw;
    if (!sw || !sw.supported) {
      add('sw', 'نسخة التطبيق (Service Worker)', 'warn',
        'غير مدعوم في هذا المتصفح — العمل دون إنترنت والتحديث التلقائي محدودان',
        'استخدم متصفحًا حديثًا مثل Chrome');
    } else if (sw.waiting) {
      add('sw', 'نسخة التطبيق (Service Worker)', 'warn',
        'يوجد تحديث جديد بانتظار التفعيل',
        'حدّث الصفحة لتفعيل أحدث نسخة');
    } else if (sw.active) {
      add('sw', 'نسخة التطبيق (Service Worker)', 'ok',
        `يعمل${sw.cacheVersion ? ` · إصدار الكاش ${sw.cacheVersion}` : ''}`);
    } else {
      add('sw', 'نسخة التطبيق (Service Worker)', 'warn',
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
    if (!errorSummary.distinct) {
      add('errors', 'سجل الأخطاء', 'ok', 'لا أخطاء مسجلة على هذا الجهاز');
    } else {
      add('errors', 'سجل الأخطاء', 'warn',
        `${errorSummary.occurrences} خطأ مسجل (${errorSummary.distinct} نوعًا)، أحدثها ${healthAgeLabel(errorSummary.latestAt, nowMs)}`,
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

  // النسخة الاحتياطية الأسبوعية التلقائية: تُستحق بعد 7 أيام كاملة منذ
  // آخر نسخة ناجحة. بلا آخر نسخة تُستحق فورًا. منطق نقي قابل للاختبار.
  const WEEKLY_BACKUP_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000;
  function weeklyBackupDue(lastSuccessMs, nowMs) {
    const now = Number(nowMs) || Date.now();
    const last = Number(lastSuccessMs) || 0;
    if (!last) return true;
    return now - last >= WEEKLY_BACKUP_INTERVAL_MS;
  }

  global.MatgarUtils = Object.freeze({
    escapeHtml, normalizeBarcode, barcodeKey, roundMoney, formatMoney, daysToExpiry, todayArabic, formatDateShort, safeImageDataUrl, settingsRemovedKeys,
    csvCells, mapCsvHeader, parseCSV, parseCSVWithMeta, prepareMenuImport, importNumber,
    csvCell, toCsvRows, findDuplicateProduct, shiftCashSummary, storeOverviewSummary,
    storePeriodReport, periodReportCsvRows, periodReportXlsxSheets, buildStyledXlsx, monthSummaryRange,
    createPasswordVerifier, verifyPasswordVerifier,
    estimateJsonBytes, cloudBackupDecision, CLOUD_BACKUP_WARN_BYTES, CLOUD_BACKUP_MAX_BYTES,
    weeklyBackupDue, WEEKLY_BACKUP_INTERVAL_MS,
    sanitizeHealthMessage, addHealthError, healthErrorSummary, healthAgeLabel,
    systemHealthChecks, HEALTH_ERROR_LOG_MAX
  });
}(window));
