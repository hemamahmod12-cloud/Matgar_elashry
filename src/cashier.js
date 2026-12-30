import { state, save, currentUser, debounce, money, esc, fmtDateShort, safeLogoSrc, saleItemPrice, saleItemLabel, findProduct, activeProducts, searchProducts, scheduleRender, logAudit, uid, createClientOperationId, requireCloudForSensitiveWrite, isOfflineSessionUser, revalidateOfflineSessionRole, dispatchOfflineQueueChanged, markCloudSyncSuccess, recordHealthError, recordHealthSuccess, updateShiftBadge, currentOpenShift, refreshOwnShifts, COLLECTIONS_BACKEND_ENABLED, storageMode, saleInProgress, offlineSyncInProgress, activeOfflineOperationId, applyPlatformLanguage, availableServingsFor, confirmInApp, promptInApp, setSaleInProgress, setOfflineSyncInProgress, setActiveOfflineOperationId, recordLocalSaleCostSnapshot } from './app.js';
/* ---------------- cart state (in-memory only) ---------------- */
let cart = []; // {productId, name, price, qty, discount, size, factor, modifiers} — بلا أي تكلفة: سرية للمدير
// ح-2 (بند 9): قفل تعديل السلة أثناء بيع حي أو مزامنة أوفلاين —
// الإضافة والكمية كانتا حيّتين أثناء استبدال السلة بحمولة
// المزامنة: النقرة كانت تُفسد سلة المزامنة أو تضيع بصمت عند
// استعادتها، ونقرة أثناء بيع حي كانت تخلط فاتورته.
function cartEditLocked(){
  return saleInProgress || offlineSyncInProgress || !!activeOfflineOperationId;
}
function guardCartEdit(){
  if(!cartEditLocked()) return false;
  toast('السلة مقفلة مؤقتًا — بيع أو مزامنة جارية، انتظر لحظات ثم أعد المحاولة');
  return true;
}
// 5: معلّقة مفتوحة في السلة حاليًا — تُحذف بعد بيعها (حي أو
// إدراجه في طابور المزامنة)، لا لحظة استرجاعها: حذفها قبل
// البيع كان يضيّعها بإغلاق الصفحة قبل الدفع.
let resumedParkedId = null;
export function setCart(value){ cart = value; }
// م-14: offline-status يؤجل إعادة تحميل تحديث SW ما دامت سلة
// مفتوحة (السلة في الذاكرة فقط) — عدّاد فقط، بلا بيانات سلة.
window.__matgarCartCount = () => cart.length;
let restaurantOrder = { orderType:'dine_in', reference:'', note:'', deliveryZone:'' };
function readRestaurantOrder(){
  const orderType = MatgarUtils.normalizeOrderType(document.getElementById('payOrderType')?.value || document.getElementById('orderType')?.value || restaurantOrder.orderType || 'dine_in');
  const customer = readOrderCustomer();
  const feeRaw = document.getElementById('payDeliveryFee')?.value ?? document.getElementById('deliveryFee')?.value;
  // المرجع طاولة فقط: لغير الصالة يُفرغ، واسم قديم كُتب فيه
  // (قبل الفصل) يُرقّى لاسم العميل مرة واحدة حتى لا يضيع
  // طلب استلام/توصيل قديم ولا يتكرر الاسم في حقلين.
  const rawReference = document.getElementById('payOrderReference')?.value.trim() || document.getElementById('orderReference')?.value.trim() || '';
  const reference = orderType === 'dine_in' ? rawReference : '';
  const customerName = orderType === 'dine_in'
    ? customer.name
    : (customer.name || rawReference);
  return {
    orderType,
    reference,
    note: document.getElementById('payOrderNote')?.value.trim() || document.getElementById('orderNote')?.value.trim() || '',
    customerName,
    customerPhone: customer.phone,
    customerAddress: customer.address,
    deliveryFee: orderType === 'delivery' ? Math.max(0, MatgarUtils.parseArabicNumber(feeRaw) || 0) : 0,
    deliveryZone: orderType === 'delivery'
      ? (document.getElementById('payDeliveryZone')?.value || document.getElementById('deliveryZone')?.value || '')
      : ''
  };
}
export function getRestaurantOrderSnapshot(){
  // قراءة DOM الحالية هي الحقيقة (حقول العميل/الرسوم قد تغيرت
  // بعد آخر حفظ في restaurantOrder)؛ بلا DOM نرجع المحفوظ.
  try { return { ...restaurantOrder, ...readRestaurantOrder() }; }
  catch (_e) { return { ...restaurantOrder }; }
}
function restoreRestaurantOrder(meta){
  const clean = (meta && typeof meta === 'object') ? meta : {};
  restaurantOrder = {
    orderType: MatgarUtils.normalizeOrderType(clean.orderType || 'dine_in'),
    reference: String(clean.reference || ''), note: String(clean.note || ''),
    customerName: String(clean.customerName || ''), customerPhone: String(clean.customerPhone || ''),
    customerAddress: String(clean.customerAddress || ''),
    deliveryFee: Math.max(0, MatgarUtils.parseArabicNumber(clean.deliveryFee) || 0),
    deliveryZone: String(clean.deliveryZone || '')
  };
  const type = document.getElementById('orderType');
  const ref = document.getElementById('orderReference');
  const note = document.getElementById('orderNote');
  if(type) type.value = restaurantOrder.orderType;
  if(ref) ref.value = restaurantOrder.reference;
  if(note) note.value = restaurantOrder.note;
  fillCustomerFields('', {
    phone: restaurantOrder.customerPhone || '',
    name: restaurantOrder.customerName || '',
    address: restaurantOrder.customerAddress || ''
  });
  const feeEl = document.getElementById('deliveryFee');
  if(feeEl) feeEl.value = restaurantOrder.deliveryFee ?? '';
  // طلب معلّق قديم قد يحمل استبدال نقاط؛ لم يُدفع بعد، فيُتجاهل بعد إلغاء النقاط.
  delete restaurantOrder.loyaltyRedeemPoints;
  selectedCustomer = null;
  showCustomerInfo(restaurantOrder.customerPhone
    ? 'ابحث بالتليفون لعرض بيانات العميل قبل الدفع.'
    : customerInfoText(null));
  syncDeliveryZoneSelect('', restaurantOrder.deliveryZone);
  syncDeliveryFeeField('');
  syncReferenceField('');
}
/* ---------------- العميل والتوصيل في الكاشير ----------------
   البحث بالتليفون يملأ الاسم والعنوان ويعرض طلبات العميل السابقة.
   نقاط الولاء ملغاة: لا كسب ولا استبدال في أي بيع جديد. */
let selectedCustomer = null;
function deliveryCfg(){ return MatgarUtils.deliverySettings(state.settings); }
function customerFieldIds(prefix){
  return prefix === 'pay'
    ? { phone:'payCustomerPhone', name:'payCustomerName', address:'payCustomerAddress', fee:'payDeliveryFee', info:'payCustomerInfo' }
    : { phone:'customerPhone', name:'customerName', address:'customerAddress', fee:'deliveryFee', info:'customerInfo' };
}
function readCustomerFields(prefix){
  const ids = customerFieldIds(prefix);
  const rawPhone = document.getElementById(ids.phone)?.value.trim() || '';
  return {
    name: document.getElementById(ids.name)?.value.trim() || '',
    phone: MatgarUtils.normalizeCustomerPhone(rawPhone),
    rawPhone,
    address: document.getElementById(ids.address)?.value.trim() || ''
  };
}
// بيانات العميل الحالية: نافذة الدفع إن كانت مفتوحة، وإلا شاشة الكاشير.
function readOrderCustomer(){
  return document.getElementById('payCustomerPhone')
    ? readCustomerFields('pay')
    : readCustomerFields('');
}
function fillCustomerFields(prefix, customer){
  const ids = customerFieldIds(prefix);
  const set = (id, value) => { const el = document.getElementById(id); if(el) el.value = value || ''; };
  set(ids.phone, customer.phone);
  set(ids.name, customer.name);
  set(ids.address, customer.address);
}
function customerInfoText(customer){
  if(!customer) return 'ابحث بالتليفون لعرض بيانات العميل، أو اكتب بياناته وسيُحفظ مع أول طلب.';
  return `${customer.name || customer.phone} · طلبات سابقة: ${Number(customer.ordersCount || 0)} · إجمالي مشترياته: ${money(customer.totalSpent || 0)}`;
}
function showCustomerInfo(text){
  ['customerInfo', 'payCustomerInfo'].forEach(id => {
    const el = document.getElementById(id);
    if(el) el.textContent = text;
  });
}
// إظهار رسوم التوصيل عند اختيار نوع التوصيل وملؤها بالافتراضي من الإعدادات.
// التوصيل يحتاج الاسم والتليفون والعنوان — تُفتح «تفاصيل الطلب
// والعميل» تلقائيًا عند التوصيل (ولا تُغلق من الكود أبدًا)،
// وتُملأ الرسوم من المنطقة المختارة عند وجودها.
function syncDeliveryFeeField(prefix){
  const isDelivery = readRestaurantOrder().orderType === 'delivery';
  const wrapId = prefix === 'pay' ? 'payDeliveryFeeField' : 'deliveryFeeField';
  const wrap = document.getElementById(wrapId);
  if(wrap) wrap.style.display = isDelivery ? 'block' : 'none';
  if(prefix === '' && isDelivery){
    const details = document.getElementById('orderDetails');
    if(details) details.open = true;
  }
  syncDeliveryZoneSelect(prefix);
  const feeEl = document.getElementById(customerFieldIds(prefix).fee);
  if(isDelivery && feeEl){
    const zoneEl = document.getElementById(prefix === 'pay' ? 'payDeliveryZone' : 'deliveryZone');
    if(zoneEl && zoneEl.value){
      feeEl.value = MatgarUtils.deliveryFeeForZone(state.settings, zoneEl.value);
    } else if(feeEl.value === ''){
      feeEl.value = deliveryCfg().deliveryFee;
    }
  }
}
// قائمة مناطق التوصيل: تظهر للتوصيل فقط عند وجود مناطق محفوظة.
// preferred قيمة اختيارية (استعادة طلب معلّق)؛ بلا قيمة يُحفظ
// الاختيار الحالي إن كان ما زال موجودًا.
function syncDeliveryZoneSelect(prefix, preferred){
  const zones = deliveryCfg().deliveryZones;
  const zoneEl = document.getElementById(prefix === 'pay' ? 'payDeliveryZone' : 'deliveryZone');
  const wrap = document.getElementById(prefix === 'pay' ? 'payDeliveryZoneField' : 'deliveryZoneField');
  if(!zoneEl || !wrap) return;
  const isDelivery = readRestaurantOrder().orderType === 'delivery';
  wrap.style.display = isDelivery && zones.length ? 'block' : 'none';
  if(!isDelivery || !zones.length) return;
  const previous = preferred !== undefined ? preferred : zoneEl.value;
  zoneEl.innerHTML = '<option value="">بدون منطقة (الرسوم الافتراضية)</option>'
    + zones.map(z => `<option value="${esc(z.name)}">${esc(z.name)} — ${money(z.fee)}</option>`).join('');
  if(previous && zones.some(z => z.name === previous)) zoneEl.value = previous;
}
// اختيار منطقة يملأ خانة الرسوم بقيمتها تلقائيًا — المنطقة هي المصدر.
function applyDeliveryZoneFee(prefix){
  const zoneEl = document.getElementById(prefix === 'pay' ? 'payDeliveryZone' : 'deliveryZone');
  const feeEl = document.getElementById(customerFieldIds(prefix).fee);
  if(!zoneEl || !feeEl) return;
  feeEl.value = MatgarUtils.deliveryFeeForZone(state.settings, zoneEl.value);
}
// خانة الطاولة للصالة فقط: تُقرأ وتُفتح منها قائمة اختيار
// طاولة (الضغط عليها). لغير الصالة تُخفى تمامًا — اسم العميل
// له حقل واحد في قسم «العميل والتوصيل»، فلا يظهر مرتين.
// تلميح النوع سطر واحد فقط؛ تلميح الطاولة يظهر للصالة فقط
// (قبله كان نفس نص النوع يُكتب في السطرين فيتكرر حرفيًا).
function syncReferenceField(prefix){
  const ids = prefix === 'pay'
    ? { type: 'payOrderType', ref: 'payOrderReference', typeHint: 'payOrderTypeHint', refHint: 'payReferenceHint', refField: 'payReferenceField', name: 'payCustomerName' }
    : { type: 'orderType', ref: 'orderReference', typeHint: 'orderTypeHint', refHint: 'orderReferenceHint', refField: 'referenceField', name: 'customerName' };
  const typeEl = document.getElementById(ids.type);
  const refEl = document.getElementById(ids.ref);
  if(!typeEl || !refEl) return;
  const meta = MatgarUtils.orderTypeMeta(typeEl.value);
  const isTable = meta.value === 'dine_in';
  // اسم قديم كُتب في خانة الطاولة (قبل الفصل) يُنقل لحقل
  // اسم العميل إن كان فارغًا، ثم تُفرغ الخانة.
  if(!isTable && refEl.value.trim()){
    const nameEl = document.getElementById(ids.name);
    if(nameEl && !nameEl.value.trim()) nameEl.value = refEl.value.trim();
    refEl.value = '';
  }
  const refField = document.getElementById(ids.refField);
  if(refField) refField.style.display = isTable ? '' : 'none';
  refEl.readOnly = isTable;
  refEl.placeholder = 'اضغط لاختيار طاولة — أو «بدون طاولة»';
  refEl.style.cursor = isTable ? 'pointer' : '';
  const typeHint = document.getElementById(ids.typeHint);
  if(typeHint) typeHint.textContent = meta.hint;
  const refHint = document.getElementById(ids.refHint);
  if(refHint) refHint.textContent = isTable
    ? (refEl.value.trim() ? `الطاولة: ${refEl.value.trim()} — اضغط لتغييرها` : 'بدون طاولة — اضغط لاختيار طاولة')
    : '';
  // اسم العميل ورقم هاتفه في الصالة اختياريان تمامًا — التسمية
  // تقول ذلك صراحة حتى لا يظنهما الكاشير شرطًا لحفظ الفاتورة.
  // التوصيل يشترطهما مع العنوان، والاستلام يشترط اسم المستلم.
  const phoneLabel = document.getElementById(prefix === 'pay' ? 'payCustomerPhoneLabel' : 'customerPhoneLabel');
  if(phoneLabel) phoneLabel.textContent = meta.value === 'delivery'
    ? 'تليفون العميل (للتوصيل)' : 'تليفون العميل (اختياري)';
  const nameLabel = document.getElementById(prefix === 'pay' ? 'payCustomerNameLabel' : 'customerNameLabel');
  if(nameLabel) nameLabel.textContent = meta.value === 'pickup'
    ? 'اسم العميل المستلم' : meta.value === 'delivery'
    ? 'اسم العميل (للتوصيل)' : 'اسم العميل (اختياري)';
}
// حفظ حقول نافذة الدفع في شاشة الكاشير قبل استبدال محتوى النافذة
// (إعادة فتح بعد تعديل كمية، أو فتح منتقي الطاولات) حتى لا تضيع.
function savePayFieldsToMain(){
  if(!document.getElementById('payCustomerPhone')) return;
  fillCustomerFields('', readCustomerFields('pay'));
  const feeEl = document.getElementById('deliveryFee');
  if(feeEl) feeEl.value = document.getElementById('payDeliveryFee')?.value || '';
  const zonePay = document.getElementById('payDeliveryZone');
  const zoneMain = document.getElementById('deliveryZone');
  if(zonePay && zoneMain){
    syncDeliveryZoneSelect('');
    zoneMain.value = zonePay.value || '';
  }
  const typeEl = document.getElementById('orderType');
  if(typeEl) typeEl.value = document.getElementById('payOrderType')?.value || typeEl.value;
  const refEl = document.getElementById('orderReference');
  if(refEl) refEl.value = document.getElementById('payOrderReference')?.value || '';
  const noteEl = document.getElementById('orderNote');
  if(noteEl) noteEl.value = document.getElementById('payOrderNote')?.value || '';
}
function applyTableChoice(prefix, tableName){
  const refIds = prefix === 'pay' ? ['payOrderReference', 'orderReference'] : ['orderReference', 'payOrderReference'];
  const typeIds = prefix === 'pay' ? ['payOrderType', 'orderType'] : ['orderType', 'payOrderType'];
  typeIds.forEach(id => { const el = document.getElementById(id); if(el) el.value = 'dine_in'; });
  refIds.forEach(id => { const el = document.getElementById(id); if(el) el.value = tableName || ''; });
  restaurantOrder.orderType = 'dine_in';
  restaurantOrder.reference = tableName || '';
  syncDeliveryFeeField(prefix);
  syncReferenceField(prefix);
  syncReferenceField(prefix === 'pay' ? '' : 'pay');
}
// منتقي الطاولات: يفتح من خانة الطاولة نفسها. «بدون طاولة» حالة
// صريحة (طلب صالة بلا طاولة محددة)، لا فراغ صامت. من نافذة الدفع
// يعود إليها بعد الاختيار حتى لا يضيع ما كُتب فيها.
function capturePayDraft(){
  payModalDraft = {
    discount: document.getElementById('discountInput')?.value || '0',
    method: document.getElementById('paymentMethod')?.value || 'نقدي',
    cashReceived: document.getElementById('cashReceived')?.value || '',
    walletBalance: document.getElementById('walletBalance')?.value || '',
    walletBalanceVerified: document.getElementById('walletBalanceVerified')?.checked === true,
    splitCash: document.getElementById('splitCashAmount')?.value || '',
    splitCard: document.getElementById('splitCardAmount')?.value || '',
    splitWallet: document.getElementById('splitWalletAmount')?.value || ''
  };
}
function openTablePicker(prefix){
  if(prefix === 'pay'){ capturePayDraft(); savePayFieldsToMain(); }
  // طاولة مشغولة بطلب زميل مفتوح تظهر مشغولة: التشغيلية مع
  // مبيعاتي في المنتقي فقط (تقاريري تبقى مبيعاتي وحدها).
  const options = MatgarUtils.tablePickerOptions(
    MatgarUtils.mergeSalesById(state.operationalSales, state.sales),
    state.parked, state.settings && state.settings.tables);
  openModal(`
    <div class="modal-title">اختيار طاولة</div>
    <div class="muted" style="margin-bottom:10px;">اختر طاولة الطلب — المشغولة عليها طلب لم يُسلَّم بعد، والتي بتنتظر الحساب عليها فاتورة معلّقة لم تُدفع، ويمكن إضافة طلب جديد على أي منهما. أو اختر «بدون طاولة» لطلب صالة بلا طاولة محددة. إضافة طاولة جديدة من صفحة الطاولات (المدير).</div>
    <div class="stack" id="tablePickerList" style="max-height:46vh;overflow:auto;">
      ${options.map(o => {
        const label = o.status === 'awaiting_payment' ? ' · بتنتظر الحساب (فاتورة معلّقة)'
          : o.busy ? (o.openCount > 1
            ? ` · مشغولة (${o.openCount} طلبات: ${o.openSales.map(s => '#' + (s.invoiceNo ?? '—')).join('، ')})`
            : ` · مشغولة (طلب #${esc(o.invoiceNo)})`) : ' · متاحة';
        return `<button class="btn ${o.status === 'free' ? 'btn-primary' : 'btn-outline'} btn-block" type="button" data-table-pick="${esc(o.name)}" style="margin-bottom:6px;">🪑 ${esc(o.name)}${label}</button>`;
      }).join('')}
    </div>
    <button class="btn btn-ghost btn-block" type="button" id="tablePickNoneBtn" style="margin-top:6px;">بدون طاولة</button>
    <button class="btn btn-ghost btn-block" type="button" id="tablePickCancelBtn" data-i18n>إلغاء</button>
  `);
  const finish = () => {
    if(prefix === 'pay'){ closeModal(); document.getElementById('payBtn').click(); }
    else closeModal();
  };
  document.getElementById('tablePickerList').addEventListener('click', e => {
    const btn = e.target.closest('[data-table-pick]');
    if(!btn) return;
    const name = btn.getAttribute('data-table-pick');
    applyTableChoice(prefix, name);
    toast(`تم اختيار ${name} للطلب`);
    finish();
  });
  document.getElementById('tablePickNoneBtn').addEventListener('click', () => {
    applyTableChoice(prefix, '');
    toast('بدون طاولة — الطلب صالة بلا طاولة محددة');
    finish();
  });
  document.getElementById('tablePickCancelBtn').addEventListener('click', finish);
}
// ت-2: سقف سخي لبحوث الهاتف في التبويب (60/5دقائق) ضد التعداد
// السريع من الواجهة؛ الكاشير المشغول لا يبلغه في عمل طبيعي.
const phoneSearchLimiter = MatgarUtils.createSearchRateLimiter({ max: 60, windowMs: 5 * 60 * 1000 });
async function searchCustomerByPhone(prefix){
  const fields = readCustomerFields(prefix);
  if(!fields.phone){ toast('اكتب رقم تليفون صحيح للبحث عن العميل'); return null; }
  if(!navigator.onLine){ toast('البحث عن العميل يحتاج إنترنت — اكتب بياناته وستُحفظ مع البيع عند المزامنة'); return null; }
  if(!phoneSearchLimiter.tryAcquire()){
    toast('بحوث كتير في وقت قصير — استنى دقيقة وحاول تاني، أو اكتب بيانات العميل يدويًا');
    return null;
  }
  try{
    const customer = await MatgarCollections.getCustomerByPhone(fields.phone);
    if(customer){
      selectedCustomer = customer;
      fillCustomerFields('', customer);
      fillCustomerFields('pay', customer);
      showCustomerInfo(customerInfoText(customer));
      toast(`عميل معروف: ${customer.name || customer.phone}`);
    } else {
      selectedCustomer = null;
      showCustomerInfo('عميل جديد بهذا الرقم — اكتب الاسم والعنوان وسيُحفظ مع أول طلب.');
      toast('لا يوجد عميل بهذا الرقم بعد');
    }
    return customer;
  }catch(e){
    toast('تعذر البحث عن العميل — تحقق من الاتصال وحاول مرة أخرى');
    return null;
  }
}
async function saveCustomerFromCashier(){
  const fields = readCustomerFields('');
  if(!fields.phone){ toast('اكتب رقم تليفون صحيح للعميل'); return; }
  if(!fields.name){ toast('اكتب اسم العميل'); return; }
  if(!navigator.onLine){ toast('حفظ العميل يحتاج إنترنت — بياناته ستُحفظ مع البيع عند المزامنة'); return; }
  try{
    const saved = await MatgarCollections.saveCustomer(fields);
    selectedCustomer = saved;
    showCustomerInfo(customerInfoText(saved));
    toast(saved.existed ? 'تم تحديث بيانات العميل' : 'تم حفظ العميل الجديد');
  }catch(e){
    if(e.code === 'CUSTOMER_NAME_CONFLICT'){
      const ok = await confirmInApp('اسم مختلف لنفس التليفون', e.message + '\nعايز تغيّر الاسم المحفوظ؟', 'غيّر الاسم');
      if(!ok){ toast('ما اتغيرش حاجة — الاسم المحفوظ زي ما هو'); return; }
      try{
        const saved = await MatgarCollections.saveCustomer(fields, { allowRename: true });
        selectedCustomer = saved;
        showCustomerInfo(customerInfoText(saved));
        toast('تم تحديث اسم العميل');
      }catch(e2){
        toast('تعذر حفظ العميل — ' + (e2.message || 'حاول مرة أخرى'));
      }
      return;
    }
    toast('تعذر حفظ العميل — ' + (e.message || 'حاول مرة أخرى'));
  }
}
function clearCustomerAfterSale(){
  selectedCustomer = null;
  fillCustomerFields('', { phone:'', name:'', address:'' });
  const feeEl = document.getElementById('deliveryFee');
  if(feeEl) feeEl.value = '';
  const zoneEl = document.getElementById('deliveryZone');
  if(zoneEl) zoneEl.value = '';
  showCustomerInfo(customerInfoText(null));
}
document.getElementById('customerSearchBtn')?.addEventListener('click', () => searchCustomerByPhone(''));
document.getElementById('customerSaveBtn')?.addEventListener('click', saveCustomerFromCashier);
document.getElementById('orderType')?.addEventListener('change', () => { syncDeliveryFeeField(''); syncReferenceField(''); });
document.getElementById('deliveryZone')?.addEventListener('change', () => { applyDeliveryZoneFee(''); });
document.getElementById('orderReference')?.addEventListener('click', () => {
  if(MatgarUtils.orderTypeMeta(document.getElementById('orderType')?.value).value === 'dine_in') openTablePicker('');
});
syncReferenceField('');
let phoneSearchTimer = null;
document.getElementById('customerPhone')?.addEventListener('input', e => {
  const phone = MatgarUtils.normalizeCustomerPhone(e.target.value);
  if(selectedCustomer && phone !== selectedCustomer.id){
    selectedCustomer = null;
    showCustomerInfo(customerInfoText(null));
  }
  // بحث تلقائي أول ما الرقم يكمل 11 رقمًا (موبايل مصري)، بعد
  // توقف قصير عن الكتابة — بلا زر بحث وبلا طلب لكل حرف.
  clearTimeout(phoneSearchTimer);
  if(phone.length === 11){
    phoneSearchTimer = setTimeout(() => searchCustomerByPhone(''), 400);
  }
});
let cartRenderFrame = null;
function scheduleCartRender(){
  if(cartRenderFrame !== null) return;
  const run = () => { cartRenderFrame = null; renderCart(); };
  cartRenderFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 16);
}
function cartLineKey(c){ return String(c.lineKey || c.productId); }
// وصفة مجمدة لسطر بيع: مكونات الصنف الحالية مضروبة في معامل الحجم،
// بلا تكلفة. تُحفظ في الفاتورة والطابور الأوفلاين فيعيد الاسترجاع
// والمزامنة نفس المكونات حتى لو تغيرت الوصفة بعدها.
function frozenRecipeFor(line){
  const product = findProduct(line.productId);
  const recipe = Array.isArray(line.recipe) && line.recipe.length
    ? line.recipe : MatgarUtils.normalizeRecipe(product?.recipe, line.productId);
  const factor = Number(line.factor) > 0 ? Number(line.factor) : 1;
  return recipe.map(entry => ({
    productId: entry.productId,
    qty: Math.round(entry.qty * factor * 1000000) / 1000000
  }));
}
// 23: معامل سطر للقطة/طابور الأوفلاين — الوصفة المجمدة مضروبة
// في المعامل أصلًا (frozenRecipeFor) فمعاملها 1 حتى لا تُضاعف،
// وبلا وصفة يُحمل معامل الحجم نفسه ليخصم الخادم qty×factor من
// مخزون الصنف (كان ثابتًا بواحد فيضيع خصم الحجم الكبير).
function offlineLineFactor(line, recipe){
  if(Array.isArray(recipe) && recipe.length) return 1;
  const factor = MatgarUtils.parseArabicNumber(line && line.factor);
  return factor > 0 ? factor : 1;
}
function saleItemsFromCart(cartLines){
  return cartLines.map(c => {
    const recipe = frozenRecipeFor(c);
    return { productId:c.productId, name:c.name, qty:c.qty, price:c.price,
      discount:c.discount||0, ...(recipe.length ? { recipe } : {}) };
  });
}
// خصومات مخزون مجمعة: مكونات الوصفة لصنف بوصفة، وكميته هو لغيره.
// دفعة ب (7): كميات السلة تُطبَّع بقاعدة الكميات نفسها
// roundQty (6 خانات) قبل أي حساب/حفظ — سطر معلَّق قديم
// بكمية 1.5000001 لا يصل الخادم بغباره العشري فيُرفض أو
// يُخصم خطأً. الصفر/السالب يُكشفان لاحقًا برسالة صريحة.
function normalizeCartQtys(lines){
  return (Array.isArray(lines) ? lines : []).map(line => ({
    ...line, qty: MatgarUtils.roundQty(Number(line && line.qty))
  }));
}
function stockDeductionsForCart(cartLines){
  const totals = new Map();
  const add = (productId, qty, name) => {
    const group = totals.get(String(productId)) || { qty: 0, name: name || '' };
    group.qty = Math.round((group.qty + qty) * 1000000) / 1000000;
    totals.set(String(productId), group);
  };
  cartLines.forEach(c => {
    const recipe = frozenRecipeFor(c);
    if(recipe.length){
      MatgarUtils.recipeDeductions([{ qty: c.qty, recipe }]).forEach(deduction => {
        add(deduction.productId, deduction.qty, findProduct(deduction.productId)?.name || deduction.productId);
      });
    } else {
      // 23: بلا وصفة يخصم معامل الحجم من مخزون الصنف نفسه.
      add(c.productId, (Number(c.qty) || 0) * offlineLineFactor(c, recipe),
        c.baseName || c.name);
    }
  });
  return totals;
}
function cleanMenuOptions(value){
  return (Array.isArray(value) ? value : [])
    .filter(item => item && typeof item === 'object' && String(item.name || '').trim())
    .map(item => ({ ...item, name: String(item.name), price: Math.max(0, MatgarUtils.parseArabicNumber(item.price) || 0) }));
}
function addConfiguredLine(p, options){
  if(guardCartEdit()) return;
  // د-7: deleted/active موحّدة — نص 'true' محذوفة ونص 'false' مخفية.
  if(!p || MatgarUtils.isDeletedFlag(p.deleted) || !MatgarUtils.isActiveFlag(p.active)){
    toast('هذا الصنف مخفي عن البيع أو محذوف'); return;
  }
  // د-4: السعر الحي من المنيو الحالية لا علم needsPrice القديم —
  // علم بقي true بعد تحديد السعر كان يمنع إضافة صنف مسعّر،
  // وصفر حي يُرفض هنا لا عند التأكيد.
  const size = options?.size || null;
  const modifiers = cleanMenuOptions(options?.modifiers);
  const livePrice = MatgarUtils.currentSaleLinePrice(
    { productId: p.id, size: size?.name || '', modifiers }, p);
  if(livePrice === null || livePrice <= 0){ toast('سعر الصنف غير محدد — حدد سعره من إدارة المنتجات أولًا'); return; }
  const extra = modifiers.reduce((sum, item) => sum + (MatgarUtils.parseArabicNumber(item.price) || 0), 0);
  const rawPrice = (MatgarUtils.parseArabicNumber(size?.price ?? p.sellPrice ?? 0) ?? NaN) + extra;
  if(!Number.isFinite(rawPrice)){
    toast('سعر الصنف غير صالح — حدد سعره من إدارة المنتجات أولًا'); return;
  }
  const price = Math.max(0, rawPrice);
  const suffix = [size?.name, modifiers.map(m => m.name).join(' + ')].filter(Boolean).join(' · ');
  const lineKey = `${p.id}::${size?.name || ''}::${modifiers.map(m => m.name).join('|')}`;
  const line = cart.find(c => cartLineKey(c) === lineKey);
  const factor = MatgarUtils.parseArabicNumber(size?.factor) > 0 ? MatgarUtils.parseArabicNumber(size.factor) : 1;
  const already = cart.filter(c => String(c.productId) === String(p.id))
    .reduce((sum, c) => sum + Number(c.qty || 0) * (Number(c.factor) > 0 ? Number(c.factor) : 1), 0);
  const available = availableServingsFor(p);
  if(already + factor > available){ toast('المتاح في المخزون: ' + available + (MatgarUtils.hasRecipe(p) ? ' حصة' : '')); return; }
  // بند 2: القواعد تسقّف الفاتورة عند 12 سطرًا حتى يُفحص مجموعها
  // كاملًا — سطر جديد فوقها يُرفض هنا برسالة واضحة، وزيادة كمية
  // سطر موجود تمر.
  if(!line && cart.length >= 12){ toast('الفاتورة 12 سطرًا كحد أقصى — قسّم الفاتورة على فاتورتين'); return; }
  if(line) line.qty += 1;
  else cart.push({ productId:p.id, lineKey, name: suffix ? `${p.name} · ${suffix}` : p.name, baseName:p.name, price, qty:1, discount:0, size:size?.name || '', factor, modifiers:modifiers.map(m => ({name:m.name, price:Number(m.price||0)})) });
  scheduleCartRender();
}
function openMenuOptions(p){
  const sizes = cleanMenuOptions(p.sizes);
  const modifiers = cleanMenuOptions(p.modifiers);
  openModal(`
    <div class="modal-title">تخصيص الطلب · ${esc(p.name)}</div>
    ${sizes.length ? `<div class="field"><label>اختيار الحجم</label><div class="menu-option-list">${sizes.map((s,i)=>`<label class="menu-option"><input type="radio" name="menuSize" value="${esc(i)}" ${i===0?'checked':''}><span>${esc(s.name)} <b>${money(s.price)}</b></span></label>`).join('')}</div></div>` : ''}
    ${modifiers.length ? `<div class="field"><label>الإضافات</label><div class="menu-option-list">${modifiers.map((m,i)=>`<label class="menu-option"><input type="checkbox" name="menuModifier" value="${esc(i)}"><span>${esc(m.name)} <b>+ ${money(m.price||0)}</b></span></label>`).join('')}</div></div>` : ''}
    <button class="btn btn-primary btn-block" id="addConfiguredLineBtn">إضافة للسلة</button>
  `);
  document.getElementById('addConfiguredLineBtn').addEventListener('click', () => {
    const sizeEl = document.querySelector('input[name="menuSize"]:checked');
    const selectedSize = sizeEl ? sizes[Number(sizeEl.value)] : null;
    const selectedModifiers = [...document.querySelectorAll('input[name="menuModifier"]:checked')].map(el => modifiers[Number(el.value)]);
    addConfiguredLine(p, {size:selectedSize, modifiers:selectedModifiers});
    closeModal();
  });
}
function addToCart(p){
  if(guardCartEdit()) return;
  if(availableServingsFor(p) <= 0){ toast('«' + (p.name || 'الصنف') + '» خلص من المخزون'); return; }
  if(cleanMenuOptions(p.sizes).length || cleanMenuOptions(p.modifiers).length) return openMenuOptions(p);
  addConfiguredLine(p, {});
}
function changeCartQty(lineKey, delta){
  if(guardCartEdit()) return;
  let line = cart.find(c => cartLineKey(c) === String(lineKey));
  if(!line && cart.some(c => c.productId === String(lineKey))) line = cart.find(c => c.productId === String(lineKey));
  if(!line) return;
  const p = findProduct(line.productId);
  const next = (Number(line.qty) || 0) + delta;
  if(next <= 0){ cart = cart.filter(c => cartLineKey(c) !== String(lineKey)); scheduleCartRender(); return; }
  const lineFactor = Number(line.factor) > 0 ? Number(line.factor) : 1;
  const otherQty = cart.filter(c => c !== line && String(c.productId) === String(line.productId))
    .reduce((sum, c) => sum + Number(c.qty || 0) * (Number(c.factor) > 0 ? Number(c.factor) : 1), 0);
  if(p && otherQty + next * lineFactor > availableServingsFor(p)){ toast('المتاح في المخزون: ' + availableServingsFor(p)); return; }
  line.qty = next;
  // م-16: إعادة قصّ خصم السطر على قيمته الجديدة — إنقاص الكمية
  // كان يترك خصمًا أكبر من السطر فيُحفظ كاملًا ويختلف الحساب عن الخادم.
  const maxDiscount = Math.max(0, (Number(line.price) || 0) * next);
  line.discount = Math.max(0, Math.min(Number(line.discount) || 0, maxDiscount));
  scheduleCartRender();
}
function setLineDiscount(lineKey, value){
  if(guardCartEdit()) return;
  const line = cart.find(c => cartLineKey(c) === String(lineKey));
  if(!line) return;
  // دفعة C م-2: الخصم يُقرأ مرة واحدة بالعربية واللاتينية —
  // Number('٥٠') كان NaN فيتجاوز الكاشير حارس الصلاحية ثم
  // importNumber يثبّت الخصم فعلًا.
  const parsedDiscount = MatgarUtils.parseArabicNumber(value) || 0;
  if(currentUser?.role !== 'admin' && parsedDiscount > 0){ toast('الخصم يحتاج صلاحية المدير'); line.discount = 0; return; }
  const maxD = Math.max(0, (MatgarUtils.parseArabicNumber(line.price) || 0) * (MatgarUtils.parseArabicNumber(line.qty) || 0));
  line.discount = Math.max(0, Math.min(parsedDiscount, maxD));
}
function removeCartLine(lineKey){
  if(guardCartEdit()) return;
  cart = cart.filter(c => cartLineKey(c) !== String(lineKey));
  scheduleCartRender();
}
function lineTotal(c){ return Math.max(0, (Number(c.price)||0)*(Number(c.qty)||0) - (Number(c.discount)||0)); }
// إجمالي سطر فاتورة محفوظة بعد خصم السطر نفسه (سعر الوحدة قد يكون في
// price أو unitPrice للفواتير القديمة). سطور الإيصال كانت تعرض
// السعر × الكمية وتتجاهل خصم السطر فلا تجمع للإجمالي.
// 25: حساب سطر موحّد للمعلّقة والإيصال — unitPrice بديل price،
// وخصم lineDiscount بديل discount، وأرقام عربية بقيمتها. سعر
// السطر يشمل الإضافات أصلًا (addConfiguredLine) والمعامل للمخزون
// لا للسعر، فلا يُضاف أيٌّ منهما هنا ثانية.
function saleLineTotal(i){
  const price = MatgarUtils.parseArabicNumber(i && (i.price ?? i.unitPrice)) || 0;
  const qty = MatgarUtils.parseArabicNumber(i && i.qty) || 0;
  const discount = MatgarUtils.parseArabicNumber(i && (i.discount ?? i.lineDiscount)) || 0;
  return Math.max(0, price * qty - discount);
}
function cartTotal(){ return cart.reduce((s,c) => s + lineTotal(c), 0); }

/* ---------------- toast ---------------- */
let toastTimer;
function toast(msg){
  let el = document.getElementById('toastEl');
  if(!el){
    el = document.createElement('div');
    el.id = 'toastEl';
    // role=status: قارئ الشاشة يسمع الرسالة بدل أن تمر صامتة.
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
    el.style.cssText = 'position:fixed;bottom:calc(135px + env(safe-area-inset-bottom));right:50%;transform:translateX(50%);background:var(--ink);color:var(--bg);padding:10px 18px;border-radius:99px;font-size:13px;font-weight:500;line-height:1.6;z-index:80;max-width:min(88%,560px);text-align:center;overflow-wrap:anywhere;box-shadow:var(--shadow-lg);animation:toastIn .22s cubic-bezier(.2,.8,.2,1);';
    document.body.appendChild(el);
  }
  el.style.animation = 'none'; void el.offsetWidth; el.style.animation = 'toastIn .22s cubic-bezier(.2,.8,.2,1)';
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toastTimer);
  // رسالة طويلة تحتاج وقت قراءة أطول من 2.2 ثانية ثابتة.
  const duration = Math.min(7000, Math.max(2400, String(msg || '').length * 55));
  toastTimer = setTimeout(()=> el.style.display='none', duration);
}
function barcodeSuccessFeedback(name){
  try{ if(navigator.vibrate) navigator.vibrate([35,45,35]); }catch(e){}
  try{
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if(Ctx){ const ctx = new Ctx(), osc = ctx.createOscillator(), gain = ctx.createGain();
      osc.frequency.value = 880; gain.gain.value = .045; osc.connect(gain); gain.connect(ctx.destination);
      osc.start(); osc.stop(ctx.currentTime + .09); }
  }catch(e){}
  toast('تم مسح الباركود: ' + name);
}

/* ---------------- modal ---------------- */
const modalBack = document.getElementById('modalBack');
const modalBody = document.getElementById('modalBody');
let modalCloseOverride = null; // لو محتاجين "الإلغاء" يرجّع لمكان معيّن بدل ما يقفل كل حاجة (مستخدمة في ماسح الباركود)
let modalOpener = null; // العنصر الذي فتح النافذة ليعود إليه التركيز عند الإغلاق
let modalPrevOverflow = '';
function openModal(html){
  modalCloseOverride = null;
  const wasOpen = modalBack.classList.contains('open');
  // إعادة فتح فوق نافذة مفتوحة (تحديث صحة/إعدادات) لا تستبدل صاحب
  // التركيز الأصلي بعنصر داخل النافذة سيُحذف مع إعادة الرسم.
  if(!wasOpen){
    modalOpener = document.activeElement && document.activeElement !== document.body
      ? document.activeElement : null;
    modalPrevOverflow = document.body.style.overflow || '';
    // قفل تمرير الخلفية: تمرير الصفحة خلف الورقة على الفون قفزة مربكة.
    document.body.style.overflow = 'hidden';
  }
  modalBody.innerHTML = '<button type="button" class="modal-close" data-close aria-label="إغلاق">✕</button>' + html;
  modalBack.classList.add('open');
  modalBody.setAttribute('role', 'dialog');
  modalBody.setAttribute('aria-modal', 'true');
  const title = modalBody.querySelector('.modal-title');
  if(title && title.textContent.trim()) modalBody.setAttribute('aria-label', title.textContent.trim());
  else modalBody.removeAttribute('aria-label');
  if(typeof applyPlatformLanguage === 'function') applyPlatformLanguage();
  // التركيز يدخل النافذة (حاوية لا زر إغلاق، حتى لا يُغلق بـEnter
  // بالخطأ) ما لم تكن إعادة رسم فوق نافذة مفتوحة والمستخدم يكتب فيها.
  const active = document.activeElement;
  const typingInside = wasOpen && active && modalBody.contains(active)
    && /INPUT|SELECT|TEXTAREA/.test(active.tagName || '');
  if(!typingInside){
    modalBody.setAttribute('tabindex', '-1');
    modalBody.focus({ preventScroll: true });
  }
}
function closeModal(){
  if(typeof stopBarcodeScan === 'function') stopBarcodeScan();
  if(modalCloseOverride){ const fn = modalCloseOverride; modalCloseOverride = null; fn(); return; }
  modalBack.classList.remove('open'); modalBody.innerHTML='';
  document.body.style.overflow = modalPrevOverflow;
  if(modalOpener && document.contains(modalOpener)) modalOpener.focus({ preventScroll: true });
  modalOpener = null;
}
modalBack.addEventListener('click', (e) => {
  if(e.target === modalBack || e.target.hasAttribute('data-close')) closeModal();
});

/* ================= RENDER: CASHIER ================= */
let posFilterCat = 'الكل';
let posSearchTerm = '';
let posRenderLimit = 60;
let posMenuSection = 'all'; // 'all' | 'food' | 'drinks' | 'desserts' | 'other'
let bestSellerTopIds = new Set(); // معرّفات أول 5 أصناف مبيعًا لشارة البلاطة

function renderPosSectionTabs(){
  // تبويبات أقسام المنيو فوق فئات الكاشير: الأكل وحده والمشروبات
  // وحدها — القسم «أخرى» يظهر تبويبه فقط عند وجود أصناف فيه.
  const counts = new Map();
  activeProducts().forEach(p => {
    const section = MatgarUtils.menuSectionOf(p);
    counts.set(section, (counts.get(section) || 0) + 1);
  });
  if(posMenuSection !== 'all' && !counts.has(posMenuSection)) posMenuSection = 'all';
  const total = activeProducts().length;
  const tabs = [{ key: 'all', label: 'الكل', count: total },
    ...MatgarUtils.MENU_SECTIONS.filter(s => counts.has(s.key))
      .map(s => ({ key: s.key, label: s.label, count: counts.get(s.key) }))];
  document.getElementById('posSectionTabs').innerHTML = tabs.map(t =>
    `<button type="button" class="chip ${t.key===posMenuSection?'active':''}" data-section="${esc(t.key)}" role="tab" aria-selected="${t.key===posMenuSection}">${esc(t.label)} <span>${t.count}</span></button>`
  ).join('');
}

function renderPosChips(){
  renderPosSectionTabs();
  // الفئات مشتقة من المنتجات الموجودة فعلًا (بعدّاداتها) بدل قائمة الفئات
  // المحفوظة، حتى لا تظهر فئة فارغة ولا يختفي صنف بلا فئة مسجلة.
  // كان هذا المنطق في category-filter-patch.js عبر MatgarUI المكسورة
  // (تعيين لمتغير مستورد يرمي TypeError في ESM) — دُمج هنا مباشرة.
  // الفئات هنا داخل القسم المختار فقط (مثلًا «مشروبات ساخنة» لا تظهر
  // تحت تبويب الأكل).
  const counts = new Map();
  activeProducts().forEach(p => {
    if(posMenuSection !== 'all' && MatgarUtils.menuSectionOf(p) !== posMenuSection) return;
    const category = MatgarUtils.normalizeMenuCategory(p.category);
    counts.set(category, (counts.get(category) || 0) + 1);
  });
  const categories = [...counts.entries()].sort((a, b) => (MatgarUtils.menuCategoryOrder(a[0]) - MatgarUtils.menuCategoryOrder(b[0])) || a[0].localeCompare(b[0], 'ar'));
  if(posFilterCat !== 'الكل' && !counts.has(posFilterCat)) posFilterCat = 'الكل';
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  document.getElementById('posChips').innerHTML = [
    `<button type="button" class="chip ${posFilterCat==='الكل'?'active':''}" data-cat="الكل" aria-pressed="${posFilterCat==='الكل'}" data-i18n>الكل <span>${total}</span></button>`,
    ...categories.map(([name, count]) =>
      `<button type="button" class="chip ${name===posFilterCat?'active':''}" data-cat="${esc(name)}" aria-pressed="${name===posFilterCat}">${esc(name)} <span>${count}</span></button>`)
  ].join('');
}

function posTileHtml(p){
  const qty = availableServingsFor(p);
  const low = qty <= Number(p.minQty || 0);
  const initial = esc(String(p.name || 'م').trim().charAt(0) || 'م');
  return `
    <button class="product-tile ${qty <= 0 ? 'is-empty' : ''}" data-add="${esc(p.id)}" type="button" aria-label="إضافة ${esc(p.name)} إلى السلة">
      <span class="product-tile-head">
        <span class="product-avatar">${initial}</span>
        <span class="product-category">${esc(MatgarUtils.normalizeMenuCategory(p.category))}</span>
      </span>
      <span class="product-tile-name">${esc(p.name)}</span>
      <span class="menu-meta">${(()=>{const section=MatgarUtils.menuSectionOf(p); return `<span class="menu-badge">${section==='drinks'?'مشروب':section==='desserts'?'حلوى':section==='food'?'وجبة':'أخرى'}</span>`;})()}${bestSellerTopIds.has(String(p.id)) ? '<span class="menu-badge">الأكثر مبيعًا</span>' : ''}${cleanMenuOptions(p.sizes).length ? `<span class="menu-badge">${cleanMenuOptions(p.sizes).length} أحجام</span>` : ''}${cleanMenuOptions(p.modifiers).length ? `<span class="menu-badge">${cleanMenuOptions(p.modifiers).length} إضافات</span>` : ''}${Number(p.preparationTime) > 0 ? `<span class="menu-badge">${Number(p.preparationTime)} د</span>` : ''}</span>
      <span class="product-tile-footer">
        <span class="product-stock ${low ? 'is-low' : ''}">${qty > 0 ? `متاح ${qty} ${MatgarUtils.hasRecipe(p) ? 'حصة' : esc(p.unit || '')}` : 'نفد المخزون'}</span>
        <strong class="product-price num">${money(p.sellPrice)}</strong>
      </span>
    </button>
  `;
}

function renderPosList(){
  const term = posSearchTerm.trim().toLowerCase();
  // القسم أولًا (أكل/مشروبات/...) ثم فئة الكاشير داخله — فلا يظهر
  // مشروب تحت تبويب الأكل ولا وجبة تحت تبويب المشروبات أبدًا.
  let list = (term ? searchProducts(term) : activeProducts())
    .filter(p => posMenuSection === 'all' || MatgarUtils.menuSectionOf(p) === posMenuSection)
    .filter(p => posFilterCat === 'الكل' || MatgarUtils.normalizeMenuCategory(p.category) === posFilterCat);
  // الأكثر مبيعًا أولًا من فواتير المحل الفعلية؛ بلا مبيعات يبقى
  // ترتيب المنيو العادي. الضغطة الواحدة على البلاطة تضيف للسلة
  // فورًا (معالج data-add موجود أصلًا) — فالفاتورة أسرع بلا كتابة.
  const ranked = MatgarUtils.rankProductsBySales(list, state.sales, 5);
  list = ranked.sorted;
  bestSellerTopIds = new Set(ranked.topIds);
  const wrap = document.getElementById('posList');
  const moreWrap = document.getElementById('posLoadMoreWrap');
  if(list.length === 0){
    wrap.innerHTML = '<div class="empty">لا توجد منتجات مطابقة. أضف منتجات من تبويب "المنيو".</div>';
    moreWrap.innerHTML = '';
    return;
  }
  const shown = list.slice(0, posRenderLimit);
  const activeTile = document.activeElement && wrap.contains(document.activeElement)
    ? document.activeElement.getAttribute('data-add') : null;
  if(posMenuSection === 'all'){
    // «الكل» يعرض الأقسام متتابعة بعناوينها، لا شبكة واحدة مخلوطة:
    // الأكل أولًا، ثم المشروبات، ثم الحلويات، ثم «أخرى» إن وجدت.
    wrap.innerHTML = MatgarUtils.groupMenuBySection(shown).map(g => `
      <div class="menu-section-group">
        <h3 class="menu-section-title">${esc(g.label)} <span>(${g.items.length})</span></h3>
        <div class="product-grid pos-product-grid">${g.items.map(posTileHtml).join('')}</div>
      </div>
    `).join('');
  } else {
    wrap.innerHTML = shown.map(posTileHtml).join('');
  }
  if(activeTile){
    const nextTile = wrap.querySelector(`[data-add="${(window.CSS && CSS.escape ? CSS.escape(activeTile) : activeTile)}"]`);
    if(nextTile) nextTile.focus({ preventScroll: true });
  }
  if(list.length > shown.length){
    moreWrap.innerHTML = `<button type="button" class="btn btn-ghost btn-block" id="posLoadMoreBtn" style="margin-top:6px;">عرض المزيد (متبقي ${list.length - shown.length})</button>`;
    document.getElementById('posLoadMoreBtn').addEventListener('click', () => { posRenderLimit += 60; renderPosList(); });
  } else {
    moreWrap.innerHTML = '';
  }
}

function renderCart(){
  const bar = document.getElementById('checkoutBar');
  renderCartSection();
  const cashierActive = document.getElementById('view-cashier')?.classList.contains('active');
  if(cart.length === 0 || !cashierActive){ bar.style.display = 'none'; return; }
  bar.style.display = 'block';
  document.getElementById('cartTotal').textContent = money(cartTotal());
}

function renderCartSection(){
  const wrap = document.getElementById('cartSection');
  if(!wrap) return;
  // إعادة الرسم (لقطة لحظية/تغيّر كمية) كانت تُسقط التركيز من زر
  // الكمية أو حقل الخصم إلى جسم الصفحة؛ نحفظ موضعه ونعيده لمثيله.
  const active = document.activeElement;
  const focusKey = active && wrap.contains(active)
    ? (active.getAttribute('data-inc') ? ['data-inc', active.getAttribute('data-inc')]
      : active.getAttribute('data-dec') ? ['data-dec', active.getAttribute('data-dec')]
      : active.getAttribute('data-line-discount') ? ['data-line-discount', active.getAttribute('data-line-discount')]
      : null)
    : null;
  const focusValue = focusKey && focusKey[0] === 'data-line-discount' ? active.value : null;
  if(cart.length === 0){ wrap.innerHTML = ''; return; }
  wrap.innerHTML = `
    <div class="card cart-card" style="margin-top:12px; margin-bottom:80px;">
      <div class="h2">السلة (${cart.length} صنف)</div>
      ${cart.map(c => `
        <div class="cart-line">
          <div class="cname">${esc(c.name)}</div>
          <div class="stepper">
            <button data-dec="${esc(cartLineKey(c))}" aria-label="إنقاص الكمية">−</button>
            <span class="qty num">${c.qty}</span>
            <button data-inc="${esc(cartLineKey(c))}" aria-label="زيادة الكمية">+</button>
          </div>
          <input type="number" inputmode="decimal" min="0" class="line-discount" data-line-discount="${esc(cartLineKey(c))}" value="${esc(c.discount||0)}" title="خصم الصنف" aria-label="خصم ${esc(c.name)}" style="width:56px; font-size:12px;">
          <div class="cline-total num">${money(lineTotal(c))}</div>
          <button class="rm" data-rm="${esc(cartLineKey(c))}" aria-label="حذف من السلة">✕</button>
        </div>
      `).join('')}
    </div>
  `;
  if(focusKey){
    const next = wrap.querySelector(`[${focusKey[0]}="${(window.CSS && CSS.escape ? CSS.escape(focusKey[1]) : focusKey[1])}"]`);
    if(next){
      if(focusValue !== null && document.activeElement !== next) next.value = focusValue;
      next.focus({ preventScroll: true });
    }
  }
}
document.getElementById('view-cashier').addEventListener('click', (e) => {
  const inc = e.target.closest('[data-inc]');
  const dec = e.target.closest('[data-dec]');
  const rm = e.target.closest('[data-rm]');
  if(inc){ changeCartQty(inc.getAttribute('data-inc'), 1); }
  if(dec){ changeCartQty(dec.getAttribute('data-dec'), -1); }
  if(rm){ removeCartLine(rm.getAttribute('data-rm')); }
});
document.getElementById('view-cashier').addEventListener('change', (e) => {
  const dEl = e.target.closest('[data-line-discount]');
  if(dEl){ setLineDiscount(dEl.getAttribute('data-line-discount'), dEl.value); scheduleCartRender(); }
});

/* ---------------- hold / park orders ---------------- */
function renderParkedSection(){
  const wrap = document.getElementById('parkedSection');
  if(!wrap) return;
  const parkedList = (Array.isArray(state.parked) ? state.parked : [])
    // د-7: deleted نصي 'true' محذوفة أيضًا — الفحص الخام !== true
    // كان يعرضها معلّقة بينما مواضع أخرى تخفيها.
    .filter(o => o && typeof o === 'object' && !MatgarUtils.isDeletedFlag(o.deleted));
  if(parkedList.length === 0){ wrap.innerHTML = ''; return; }
  wrap.innerHTML = `
    <div class="card" style="margin-bottom:10px;">
      <div class="h2">فواتير معلّقة (${parkedList.length})</div>
      ${state.parkedOrdersTruncated ? '<div class="muted" style="margin-bottom:6px;">يوجد فواتير معلّقة أقدم غير محمّلة (يُعرض أحدث 200 فقط).</div>' : ''}
      ${parkedList.map(o => {
        const items = (Array.isArray(o.items) ? o.items : []).filter(i => i && typeof i === 'object');
        // معلّقة زميل تظهر تشغيليًا (طاولتها بتنتظر الحساب) لكن
        // استرجاعها/حذفها لصاحبها أو المدير فقط — القواعد تفرضه
        // والواجهة لا تعرض زرًا سيفشل.
        // 24: معلّقة قديمة بلا مالك للمدير فقط — غياب createdById
        // كان يجعلها «لي» عند كل كاشير فيسترجعها/يحذفها أيٌّ منهم.
        const mine = currentUser?.role === 'admin'
          || (Boolean(o.createdById)
            && String(o.createdById) === String(currentUser?.id || ''));
        // 5: معلّقة مفتوحة في السلة (أو بيعها في طابور المزامنة):
        // بلا زر استرجاع ثانٍ يكرر سطورها في السلة.
        const resumed = String(o.id) === String(resumedParkedId || '');
        return `
        <div class="row between" style="padding:6px 0; border-bottom:1px solid var(--line-soft);">
          <div>
            <div style="font-weight:700; font-size:13.5px;">${esc(o.name || 'طلب معلّق')}${mine ? '' : ` <span class="muted">· ${esc(o.createdByName || 'كاشير آخر')}</span>`}${resumed ? ' <span class="pill pill-warn">مفتوحة في السلة</span>' : ''}</div>
            <div class="muted">${items.length} صنف · ${money(items.reduce((sum,i)=>sum+saleLineTotal(i),0))} · ${fmtDateShort(o.date)}</div>
          </div>
          <div class="row">
            ${mine && !resumed ? `<button class="btn btn-primary btn-sm" data-resume="${esc(o.id)}">استرجاع</button>` : ''}
            ${mine ? `<button class="btn btn-danger btn-sm" data-dropparked="${esc(o.id)}">حذف</button>`
              : '<span class="pill pill-warn">بتنتظر الحساب</span>'}
          </div>
        </div>`;
      }).join('')}
    </div>
  `;
}
// تحرير حجز معلّقة عادَت للقائمة (تعليق جديد/استبدال سلة) —
// أفضل جهد بلا انتظار: مهلة 30 دقيقة تغطي أي فشل تحرير.
function releaseResumedParkedClaim(){
  if(!resumedParkedId || typeof MatgarCollections === 'undefined'
      || !MatgarCollections.releaseParkedClaim || !COLLECTIONS_BACKEND_ENABLED) return;
  MatgarCollections.releaseParkedClaim(resumedParkedId, currentUser?.id).catch(() => {});
}
/* استرجاع فاتورة معلّقة إلى السلة (مصدَّرة لشاشة الطاولات: الضغطة
   على طاولة «بتنتظر الحساب» تفتح فاتورتها المعلّقة مباشرة).
   ترجع true عند النجاح، false عند أي فشل — والسلة الحالية لا
   تُمس عند الفشل. */
async function resumeParkedInvoice(id){
  // حرجة5: لا استرجاع/تعليق أثناء بيع حي — سلة البيع لا تُستبدل تحته.
  if(saleInProgress){ toast('بيع جارٍ الآن — انتظر اكتماله قبل استرجاع معلّقة'); return false; }
  const order = (state.parked || []).find(o => o && String(o.id) === String(id));
  if(!order){ toast('الفاتورة المعلّقة غير موجودة — حدّث الشاشة'); return false; }
  // د-7: معلّقة محذوفة (bool أو نص 'true') لا تُسترجع أبدًا.
  if(MatgarUtils.isDeletedFlag(order.deleted)){ toast('هذه الفاتورة المعلّقة محذوفة'); return false; }
  // 5: مفتوحة في السلة أصلًا — استرجاع ثانٍ يكرر سطورها.
  if(String(order.id) === String(resumedParkedId || '')){
    toast('الفاتورة المعلّقة دي مفتوحة في السلة حاليًا');
    return false;
  }
  // 11: استرجاع أوفلاين يُمنع صراحة لا بتحذير وإكمال — لا حجز
  // ذري بلا اتصال، وجهازان أوفلاين يبيعان نفس المعلّقة. لا تمييز
  // موثق لمعلّقة نفس الجهاز (لا معرّف جهاز في المستند)، فالمنع عام.
  if(COLLECTIONS_BACKEND_ENABLED && typeof navigator !== 'undefined' && navigator.onLine === false){
    toast('دون اتصال: لا تُسترجع الفاتورة المعلّقة — لا يمكن حجزها ضد جهاز آخر؛ اتصل بالإنترنت وحاول مرة أخرى');
    return false;
  }
  // ح-8: بيعها محفوظ في طابور المزامنة (أوفلاين/فشل شبكي) —
  // الحارس ذاكرة فقط كان يضيع بإعادة التحميل فتُسترجع وتُباع
  // ثانيةً قبل مزامنة الأولى. الطابور نفسه هو السجل الدائم:
  // أي سجل يحمل معرّفها يمنع استرجاعها حتى تُزامَن وتُحذف.
  try{
    const queued = window.MatgarOfflineQueue
      ? await window.MatgarOfflineQueue.list() : [];
    if(queued.some(record => record && record.payload
      && String(record.payload.parkedId || '') === String(order.id))){
      toast('الفاتورة المعلّقة دي اتباعت وبيعها في طابور المزامنة — لا تُباع مرة ثانية');
      return false;
    }
  }catch(_e){
    // حرجة9: فشل قراءة الطابور يمنع الاسترجاع — السماح به قد يبيع معلّقة مباعة.
    toast('تعذّر التحقق من طابور المزامنة — لم تُسترجع المعلّقة؛ تحقق من الاتصال وحاول مرة أخرى');
    return false;
  }
  // 24: بلا مالك (قديمة) للمدير فقط، ومالك آخر لصاحبه أو المدير.
  if(currentUser?.role !== 'admin'
    && (!order.createdById
      || String(order.createdById) !== String(currentUser?.id || ''))){
    toast(order.createdById
      ? `الفاتورة المعلّقة دي بتاعة ${order.createdByName || 'كاشير آخر'} — هو أو المدير يسترجعها`
      : 'الفاتورة المعلّقة دي قديمة بلا صاحب مسجّل — المدير يسترجعها');
    return false;
  }
  // 22: الحجز الذري بعد كل الفحوص والتأكيدات وبناء السلة (أسفل) —
  // حجزه هنا كان يحبس المعلّقة عند أي إلغاء/رفض لاحق حتى مهلة
  // الحجز، فيتعطل الزميل بلا ذنب.
  const orderItems = (Array.isArray(order.items) ? order.items : [])
    .filter(i => i && typeof i === 'object' && i.productId != null);
  if(!orderItems.length){ toast('الفاتورة المعلّقة بلا أصناف صالحة'); return false; }
  // ح-6: صنف بلا سعر (needsPrice) أو بسعر صفر في الفاتورة المعلّقة
  // كان يُبنى في السلة بلا أي فحص فيُباع مجانًا — ارفض الاسترجاع
  // كله برسالة تحدد الصنف، والسلة الحالية لا تُمس.
  const zeroPrice = MatgarUtils.findZeroPriceSaleLines(orderItems, findProduct);
  if(zeroPrice.length){ toast(MatgarUtils.zeroPriceSaleMessage(orderItems, findProduct)); return false; }
  // 5: أسعار تغيّرت منذ التعليق — بيعها بسعرها المخزّن القديم
  // يرفضه الخادم (إجمالي لا يطابق الأسعار الحالية) فتصبح الفاتورة
  // بلا بيع. مسار تصحيح: حدّث الأسعار للمنيو الحالية قبل البناء،
  // والسطر الذي حُذف حجمه/إضافته من المنيو يُحذف من السلة صراحةً.
  // الرفض يبقي المعلّقة والسلة الحالية كما هما.
  const drift = MatgarUtils.parkedPriceDrift(orderItems, findProduct);
  const driftByLine = new Map();
  const droppedNames = [];
  if(drift.length){
    const driftText = drift.slice(0, 5).map(entry => {
      const current = entry.currentPrice === null
        ? 'غير متاح حاليًا — سيُحذف من السلة'
        : `${money(entry.storedPrice)} ← ${money(entry.currentPrice)}`;
      return `«${entry.name}»: ${current}`;
    }).join('\n');
    const extra = drift.length > 5 ? `\nو${drift.length - 5} صنف آخر تغيّر سعره` : '';
    if(!await confirmInApp('أسعار تغيّرت منذ التعليق',
      `تغيّرت أسعار بعض أصناف هذه الفاتورة منذ تعليقها:\n${driftText}${extra}\n\nحدّث الأسعار للمنيو الحالية واسترجع الفاتورة؟`,
      'تحديث الأسعار والاسترجاع')) return false;
    drift.forEach(entry => {
      if(entry.currentPrice === null) droppedNames.push(entry.name);
      else driftByLine.set(entry.line, entry.currentPrice);
    });
  }
  if(cart.length && !await confirmInApp('استرجاع فاتورة معلّقة', 'في سلة حالية مفتوحة، هل تريد استبدالها بالفاتورة المعلّقة؟', 'استبدال السلة')) return false;
  // التجميع عبر السطور: نفس الصنف بحجمين قد يجتاز كل سطر وحده
  // ويتجاوز المتاح بمجموعه (مع معامل الحجم)، فالفحص على المجموع.
  const neededByProduct = new Map();
  orderItems.forEach(i => {
    const key = String(i.productId);
    const group = neededByProduct.get(key) || { name: i.baseName || i.name, qty: 0 };
    group.qty += (MatgarUtils.parseArabicNumber(i.qty) || 0) * (MatgarUtils.parseArabicNumber(i.factor) > 0 ? MatgarUtils.parseArabicNumber(i.factor) : 1);
    neededByProduct.set(key, group);
  });
  const shortages = [...neededByProduct.entries()]
    .map(([productId, group]) => ({ group, p: findProduct(productId) }))
    .filter(({group, p}) => !p || availableServingsFor(p) < group.qty)
    .map(({group, p}) => `${group.name} (متاح دلوقتي: ${p ? availableServingsFor(p) : 0}، كان محجوز: ${group.qty})`);
  // دفعة C م-4: النقص تأكيد صريح بالأصناف لا تحذير عابر —
  // الكاشير يقرر الاسترجاع وتعديل الكمية في السلة أو الإلغاء،
  // وفحص الخادم عند البيع يبقى الحسم.
  if(shortages.length){
    if(!await confirmInApp('مخزون ناقص عن المعلّقة',
      `الكمية المتاحة قلّت من ساعة ما اتعلّقت الفاتورة:\n${shortages.slice(0, 5).join('\n')}${shortages.length > 5 ? `\nو${shortages.length - 5} صنف آخر` : ''}\n\nاسترجعها للسلة وعدّل الكميات قبل الدفع؟`,
      'استرجاع وتعديل الكمية')) return false;
  }
  const previousCart = cart;
  const previousOrder = { ...restaurantOrder };
  const seenKeys = new Set();
  cart = orderItems.map((i, index) => {
    // 5: سطر بلا تسعير حالي (حجم/إضافة حُذفت) يُسقَط من السلة —
    // وافق الكاشير على ذلك في تأكيد تحديث الأسعار أعلاه.
    if(drift.some(entry => entry.line === i && entry.currentPrice === null)) return { __drop: true };
    const line = { ...i };
    delete line.buyPrice;
    // تطبيع سطور قديمة: كمية/سعر/خصم نصية أرقامًا، ومفتاح فريد لكل سطر
    // حتى لا تتشارك أحجام مختلفة مفتاحًا واحدًا في الحذف والإنقاص.
    line.qty = Math.max(0, MatgarUtils.parseArabicNumber(i.qty) || 0);
    // 5: سعر محدَّث للمنيو الحالية إن تغيّر، وإلا المخزّن كما هو.
    line.price = driftByLine.has(i)
      ? driftByLine.get(i)
      : Math.max(0, MatgarUtils.parseArabicNumber(i.price ?? i.unitPrice) || 0);
    line.discount = Math.max(0, MatgarUtils.parseArabicNumber(i.discount ?? i.lineDiscount) || 0);
    line.factor = MatgarUtils.parseArabicNumber(i.factor) > 0 ? MatgarUtils.parseArabicNumber(i.factor) : 1;
    line.modifiers = cleanMenuOptions(i.modifiers);
    let key = String(i.lineKey || `${i.productId}::${i.size || ''}::${line.modifiers.map(m => m.name).join('|')}`);
    if(seenKeys.has(key)) key = `${key}::${index}`;
    seenKeys.add(key);
    line.lineKey = key;
    return line;
  }).filter(line => line.qty > 0 && !line.__drop);
  if(!cart.length){
    cart = previousCart;
    restoreRestaurantOrder(previousOrder);
    toast('كل أصناف الفاتورة المعلّقة غير متاحة بأسعار المنيو الحالية — بقيت المعلّقة كما هي');
    return false;
  }
  // 22: الحجز الذري عبر الأجهزة الآن فقط — بعد الفحوص والتأكيدات
  // وبناء سلة صالحة، فلا إلغاء بعده يحبس المعلّقة. جهازان وصلا
  // هنا معًا يحسمهما الحجز: الخاسر يرجع بسلته السابقة كما هي.
  // أوفلاين مع الخادم مفعّلًا ممنوع أصلًا (11 أعلى)؛ فرع التحذير
  // أسفل للوضع المحلي وحده حيث لا جهاز ثانٍ يشارك المعلّقة.
  if(typeof MatgarCollections !== 'undefined' && MatgarCollections.claimParkedOrder
      && COLLECTIONS_BACKEND_ENABLED && typeof navigator !== 'undefined' && navigator.onLine !== false){
    try{
      await MatgarCollections.claimParkedOrder(order.id, currentUser?.id, currentUser?.name, currentUser?.role === 'admin');
    }catch(claimError){
      cart = previousCart;
      restoreRestaurantOrder(previousOrder);
      // حرجة5: فشل الحجز أونلاين يوقف الاسترجاع — إكماله يبيع مرتين.
      toast(claimError && claimError.code === 'parked-claimed'
        ? claimError.message
        : 'تعذّر تأكيد حجز الفاتورة المعلّقة — لم تُسترجع؛ تحقق من الاتصال وحاول مرة أخرى');
      return false;
    }
  }else if(typeof navigator !== 'undefined' && navigator.onLine === false){
    toast('بلا اتصال: لا يمكن التأكد أن جهازًا آخر لم يسترجع هذه الفاتورة — تحقق قبل الدفع');
  }
  restoreRestaurantOrder(MatgarUtils.parkedOrderMeta(order));
  // 5: لا حذف قبل البيع — المعلّقة تبقى في القائمة (معلَمة
  // «مفتوحة في السلة») حتى ينجح بيعها فيحذفها تأكيد البيع؛
  // إغلاق الصفحة قبل الدفع يبقيها معلّقة لا تضيع.
  // استبدال معلّقة بأخرى يحرر حجز الأولى لتعود قابلة للاسترجاع.
  if(resumedParkedId && String(resumedParkedId) !== String(order.id)) releaseResumedParkedClaim();
  resumedParkedId = order.id;
  window.dispatchEvent(new CustomEvent('parked-invoices-changed'));
  renderParkedSection(); renderCart();
  if(droppedNames.length) toast(`حُذف من السلة لعدم توفره حاليًا: ${[...new Set(droppedNames)].slice(0, 3).join('، ')}`);
  return true;
}
// ح-8: بيع معلّقة أُدرج في طابور المزامنة = بيع تمّ — يُفك
// ارتباطها وتُحذف فورًا لا عند المزامنة، وإلا استُرجعت بعد
// إعادة تحميل وبِيعت ثانيةً. الحذف السحابي قد ينتظر الشبكة
// فلا يُنتظر هنا حتى لا يعلّق البيع؛ وإن فشل حفظه يبقى سجل
// الطابور حارسًا يمنع استرجاعها حتى تنجح المزامنة فتحذفها.
function clearParkedAfterQueueing(parkedId){
  if(!parkedId) return;
  if(String(resumedParkedId || '') === String(parkedId)) resumedParkedId = null;
  deleteParkedAfterSale(parkedId);
}
// 5: حذف معلّقة بعد نجاح بيعها فقط — فشل الحفظ هنا لا يلغي
// البيع (تمّ فعلًا)؛ تبقى المعلّقة في القائمة ليحذفها الكاشير يدويًا.
async function deleteParkedAfterSale(parkedId){
  const order = (state.parked || []).find(o => o && String(o.id) === String(parkedId));
  if(!order) return;
  order.deleted = true;
  if(!await save('parked')){
    order.deleted = false;
    toast('تم البيع، لكن تعذّر حذف الفاتورة المعلّقة — احذفها يدويًا من القائمة');
    return;
  }
  window.dispatchEvent(new CustomEvent('parked-invoices-changed'));
  renderParkedSection();
}
document.getElementById('parkedSection').addEventListener('click', async e => {
  const resume = e.target.closest('[data-resume]');
  const drop = e.target.closest('[data-dropparked]');
  if(resume){ await resumeParkedInvoice(resume.getAttribute('data-resume')); }
  if(drop){
    if(!await confirmInApp('حذف فاتورة معلّقة', 'حذف هذه الفاتورة المعلّقة نهائيًا؟', 'حذف')) return;
    const order = (state.parked || []).find(o => o && String(o.id) === String(drop.getAttribute('data-dropparked')));
    if(order) order.deleted = true;
    if(order && !await save('parked')){
      order.deleted = false;
      toast('تعذر حذف الفاتورة المعلّقة');
      return;
    }
    // 5: حذف المعلّقة المفتوحة آمن — سطورها في السلة (أو بيعها
    // في الطابور) لا تُمس؛ يُفك ارتباطها فقط فتُسترجع من جديد.
    if(order && String(order.id) === String(resumedParkedId || '')) resumedParkedId = null;
    window.dispatchEvent(new CustomEvent('parked-invoices-changed'));
    renderParkedSection();
  }
});
document.getElementById('holdBtn').addEventListener('click', async () => {
  if(cart.length === 0 || saleInProgress) return;
  const name = await promptInApp('تعليق الفاتورة', 'اسم أو ملاحظة للفاتورة المعلّقة (مثال: طاولة 3 أو اسم العميل):', 'تعليق');
  if(name === null) return;
  // قفل ضد الضغط المزدوج حتى لا تتكرر الفاتورة المعلّقة.
  const holdBtn = document.getElementById('holdBtn');
  if(holdBtn.disabled) return;
  holdBtn.disabled = true;
  const parkedOrder = { id: uid(), date: Date.now(), name: name.trim() || 'طلب معلّق', items: cart.map(c => ({...c})), restaurantOrder: readRestaurantOrder(), deleted: false, createdById: currentUser?.id || '', createdByName: currentUser?.name || '' };
  state.parked.push(parkedOrder);
  if(!await save('parked')){
    state.parked = state.parked.filter(item => item.id !== parkedOrder.id);
    holdBtn.disabled = false;
    toast('تعذر تعليق الفاتورة — السلة كما هي');
    return;
  }
  holdBtn.disabled = false;
  window.dispatchEvent(new CustomEvent('parked-invoices-changed'));
  cart = [];
  // 5: السلة عُلّقت كفاتورة جديدة؛ المعلّقة الأصلية (إن كانت
  // مفتوحة) تبقى في القائمة قابلة للاسترجاع من جديد — وحجزها
  // يُحرَّر لتعود متاحة للأجهزة الأخرى.
  releaseResumedParkedClaim();
  resumedParkedId = null;
  renderCart(); renderParkedSection();
  toast('تم تعليق الفاتورة');
});

document.getElementById('posSearch').addEventListener('input', debounce(e => { posSearchTerm = e.target.value; posRenderLimit = 60; (window.renderPosList || renderPosList)(); }, 150));

/* ---------------- مسح باركود بالكاميرا ----------------
   نستخدم الصيغ التي يدعمها الهاتف فعليًا فقط؛ بعض إصدارات Chrome تدعم
   BarcodeDetector لكن ترفض إنشاءه إذا احتوت القائمة على صيغة غير مدعومة. */
let scanStream = null;
async function stopBarcodeScan(){
  if(scanStream){ scanStream.getTracks().forEach(t => t.stop()); scanStream = null; }
}
async function openBarcodeScanner(onDetected, title='مسح باركود الصنف', onDone){
  const finish = typeof onDone === 'function' ? onDone : closeModal;
  if(!window.isSecureContext){
    toast('الكاميرا تحتاج فتح الموقع عبر HTTPS');
    return;
  }
  if(!('BarcodeDetector' in window) || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){
    toast('المتصفح ده مش بيدعم مسح الباركود بالكاميرا — استخدم البحث اليدوي');
    return;
  }
  openModal(`
    <div class="modal-title">${esc(title)}</div>
    <div style="border-radius:12px; overflow:hidden; background:#000; position:relative;">
      <video id="scanVideo" autoplay playsinline muted style="width:100%; max-height:60vh; object-fit:cover;"></video>
    </div>
    <div class="muted" style="text-align:center; margin-top:8px;">وجّه الكاميرا على باركود الصنف</div>
  `);
  modalCloseOverride = finish; // لو دوس "✕" والكاميرا لسه شغالة، يرجع لنفس المكان بدل ما يضيع الفورم
  try{
    let formats = ['ean_13','ean_8','upc_a','upc_e','code_128','code_39','itf','codabar','qr_code'];
    if(typeof BarcodeDetector.getSupportedFormats === 'function'){
      const supported = await BarcodeDetector.getSupportedFormats();
      formats = formats.filter(f => supported.includes(f));
    }
    if(!formats.length) throw new Error('barcode-format-not-supported');
    scanStream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }
    });
    const video = document.getElementById('scanVideo');
    if(!video) throw new Error('scanner-closed');
    video.srcObject = scanStream;
    await new Promise((resolve, reject) => {
      video.onloadedmetadata = () => video.play().then(resolve).catch(reject);
      video.onerror = reject;
      setTimeout(() => reject(new Error('camera-timeout')), 8000);
    });
    const detector = new BarcodeDetector({ formats });
    let scanning = true;
    (async function loop(){
      while(scanning && scanStream){
        try{
          const codes = await detector.detect(video);
          if(codes.length){
            const value = String(codes[0].rawValue || '').trim();
            scanning = false;
            stopBarcodeScan();
            modalCloseOverride = null;
            if(typeof onDetected === 'function') onDetected(value);
            finish();
            return;
          }
        }catch(e){ /* استمر في المحاولة */ }
        await new Promise(r => setTimeout(r, 250));
      }
    })();
  }catch(e){
    await stopBarcodeScan();
    modalCloseOverride = null;
    finish();
    const msg = e && e.name === 'NotAllowedError'
      ? 'تم رفض إذن الكاميرا — اسمح بالكاميرا من إعدادات المتصفح ثم جرّب مرة أخرى'
      : e && e.message === 'barcode-format-not-supported'
        ? 'الهاتف لا يدعم قراءة الباركود مباشرة — استخدم البحث اليدوي'
        : 'تعذر تشغيل الكاميرا — تأكد من HTTPS وإذن الكاميرا ثم جرّب مرة أخرى';
    toast(msg);
  }
}
document.getElementById('scanBarcodeBtn').addEventListener('click', () => openBarcodeScanner(value => {
  const match = activeProducts().find(p => MatgarUtils.barcodeKey(p.barcode) && MatgarUtils.barcodeKey(p.barcode) === MatgarUtils.barcodeKey(value));
  if(match){ addToCart(match); barcodeSuccessFeedback(match.name); }
  else toast('مفيش منتج بالباركود ده: ' + value);
}));
// إعادة طباعة آخر فاتورة ناجحة بلمسة واحدة من الكاشير — من بيانات
// الجهاز المحمّلة (تعمل أوفلاين)، وبلا إعادة بيع؛ وتمر بمعاينة ما
// قبل الطباعة كأي فاتورة، فالضغطة تفتح المعاينة لا الطابعة مباشرة.
document.getElementById('reprintLastSaleBtn').addEventListener('click', () => {
  const sale = MatgarUtils.lastSuccessfulSale(state.sales);
  if(!sale){ toast('لا توجد فاتورة سابقة لإعادة طباعتها'); return; }
  printSale(sale);
});
document.addEventListener('keydown', e => {
  if(!currentUser) return;
  // د-تحسين: اختصارات لوحة المفاتيح (F2/F4/Ctrl+K/Ctrl+Enter)
  // على الهاتف بلا فائدة — تُعطَّل على الشاشات اللمسية، ويبقى
  // Escape وحبس Tab داخل النوافذ المنبثقة.
  if(MatgarUtils.isTouchDevice()
    && (e.key === 'F2' || e.key === 'F4'
      || ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'k' || e.key === 'Enter')))) return;
  const cashierVisible = document.getElementById('view-cashier')?.classList.contains('active');
  const modalOpen = document.getElementById('modalBack')?.classList.contains('open');
  if((e.key === 'F2' || e.key === 'F4' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) && (!cashierVisible || modalOpen)) return;
  if(e.key === 'F2' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')){ e.preventDefault(); document.getElementById('posSearch')?.focus(); document.getElementById('posSearch')?.select(); return; }
  if(e.key === 'F4'){ e.preventDefault(); document.getElementById('scanBarcodeBtn')?.click(); return; }
  if(e.key === 'Escape' && document.getElementById('modalBack').classList.contains('open')){ closeModal(); return; }
  // حبس Tab داخل النافذة المفتوحة: التركيز لا يهرب لعناصر خلفها.
  if(e.key === 'Tab' && modalBack.classList.contains('open')){
    const focusables = [...modalBody.querySelectorAll('button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex="0"]')]
      .filter(el => el.offsetParent !== null || el === document.activeElement);
    if(!focusables.length) return;
    const first = focusables[0], last = focusables[focusables.length - 1];
    if(e.shiftKey && (document.activeElement === first || document.activeElement === modalBody)){ e.preventDefault(); last.focus(); }
    else if(!e.shiftKey && document.activeElement === last){ e.preventDefault(); first.focus(); }
    return;
  }
  if(e.ctrlKey && e.key === 'Enter' && document.getElementById('confirmSaleBtn')){ e.preventDefault(); confirmSale(); }
});
document.getElementById('posSearch').addEventListener('keydown', e => {
  if(e.key !== 'Enter') return;
  // دفعة 3 (28): قيمة الحقل الحية لا posSearchTerm — الـ debounce
  // 150ms كان يجعل باركود + Enter سريعًا يقرأ قيمة قديمة.
  const term = String((e.target && e.target.value) || '').trim();
  if(!term) return;
  const match = activeProducts().find(p => MatgarUtils.barcodeKey(p.barcode) && MatgarUtils.barcodeKey(p.barcode) === MatgarUtils.barcodeKey(term));
  if(match){
    addToCart(match);
    barcodeSuccessFeedback(match.name);
    e.target.value = '';
    posSearchTerm = '';
    posRenderLimit = 60;
    (window.renderPosList || renderPosList)();
  }
});
document.getElementById('posSectionTabs').addEventListener('click', e => {
  const tab = e.target.closest('[data-section]');
  if(!tab) return;
  posMenuSection = tab.getAttribute('data-section');
  posFilterCat = 'الكل';
  posRenderLimit = 60;
  (window.renderPosChips || renderPosChips)();
  (window.renderPosList || renderPosList)();
});
document.getElementById('posChips').addEventListener('click', e => {
  const chip = e.target.closest('[data-cat]');
  if(!chip) return;
  posFilterCat = chip.getAttribute('data-cat');
  posRenderLimit = 60;
  (window.renderPosChips || renderPosChips)();
  (window.renderPosList || renderPosList)();
});
document.getElementById('posList').addEventListener('click', e => {
  const item = e.target.closest('[data-add]');
  if(!item) return;
  const p = findProduct(item.getAttribute('data-add'));
  if(p) addToCart(p);
});

document.getElementById('payBtn').addEventListener('click', () => {
  if(cart.length === 0) return;
  renderPayModal();
});

/* ---------------- تقسيم الدفع في نافذة الدفع ----------------
   قراءة واحدة لحقول الدفع يستخدمها العرض الحي والتأكيد والأوفلاين،
   حتى لا تختلف الأرقام بين ما يراه الكاشير وما يُحفظ. في وضع
   «تقسيم» تُقرأ مبالغ الأجزاء الثلاثة، وحقل المستلم يصبح النقدي
   المسلَّم فعليًا الذي يخرج منه الباقي. */
const SPLIT_PART_FIELDS = [
  ['نقدي', 'splitCashAmount'],
  ['بطاقة', 'splitCardAmount'],
  ['محفظة', 'splitWalletAmount']
];
/* ---------------- نافذة الدفع وتقسيمه ---------------- */
function readSplitPartsFromModal(){
  return SPLIT_PART_FIELDS.map(([method, id]) => ({
    method,
    amount: MatgarUtils.importNumber(document.getElementById(id)?.value)
  }));
}
function calculateModalPayment(lines){
  const method = document.getElementById('paymentMethod')?.value || 'نقدي';
  const order = readRestaurantOrder();
  const base = {
    lines,
    discount: document.getElementById('discountInput')?.value || 0,
    taxRate: state.settings.taxRate || 0,
    walletBalance: document.getElementById('walletBalance')?.value,
    // دفعة ب (3): تأكيد الكاشير أنه تحقق من رصيد المحفظة
    // بنفسه — بلا مصدر موثَّق في المنصة، والرقم المكتوب وحده
    // لا يكفي (انظر خانة التأكيد في النافذة).
    walletBalanceVerified: document.getElementById('walletBalanceVerified')?.checked === true,
    deliveryFee: order.deliveryFee
  };
  if(method === 'تقسيم'){
    return MatgarSales.calculateSale({
      ...base,
      paymentMethod: 'تقسيم',
      paymentParts: readSplitPartsFromModal(),
      cashReceived: MatgarUtils.importNumber(document.getElementById('cashReceived')?.value)
    });
  }
  return MatgarSales.calculateSale({
    ...base,
    paymentMethod: method,
    received: MatgarUtils.importNumber(document.getElementById('cashReceived')?.value)
  });
}
// رسالة عربية واحدة لأخطاء الدفع، بدل رموز إنجليزية تصل للكاشير.
function paymentErrorMessage(error){
  const code = String(error?.message || '');
  if(code === 'insufficient-payment') return 'النقدي المستلم أقل من جزء النقدي في الفاتورة';
  if(code === 'insufficient-wallet-balance') return 'رصيد المحفظة أقل من جزء المحفظة في الفاتورة';
  if(code === 'unverified-wallet-balance') return 'رصيد المحفظة غير موثَّق — أكّد أنك تحققت من الرصيد قبل التأكيد (الرصيد يُدخل يدويًا ولا يوجد مصدر موثَّق له في المنصة)';
  if(code === 'payment-parts-mismatch') return 'مجموع أجزاء الدفع لا يساوي إجمالي الفاتورة — عدّل الأجزاء حتى يكتمل المجموع';
  if(code === 'invalid-payment-parts') return 'تقسيم الدفع يحتاج جزأين على الأقل بمبالغ موجبة';
  if(code === 'invalid-payment-method') return 'طريقة الدفع غير صالحة';
  if(code === 'invalid-total') return 'إجمالي الفاتورة صفر — لا بيع بلا مبلغ';
  return '';
}
// سطور الدفع في الإيصال المعروض والمطبوع: الأجزاء بمبالغها عند
// التقسيم، والطريقة والمستلم كما كانا في الفاتورة الأحادية/القديمة.
function receiptPaymentLines(sale, lineClass){
  const parts = MatgarUtils.paymentPartsOf(sale);
  const lines = [];
  if(parts.length > 1){
    lines.push(`<div class="${lineClass}"><span>طريقة الدفع</span><span class="num">تقسيم</span></div>`);
    parts.forEach(part => {
      lines.push(`<div class="${lineClass}"><span>${esc(part.method)}</span><span class="num">${money(part.amount)}</span></div>`);
    });
    if(MatgarUtils.paymentCashAmount(sale) > 0){
      lines.push(`<div class="${lineClass}"><span>النقدي المستلم</span><span class="num">${money(sale.cashReceived ?? sale.received)}</span></div>`);
    }
  } else {
    lines.push(`<div class="${lineClass}"><span>طريقة الدفع</span><span class="num">${esc(MatgarUtils.paymentLabel(sale))}</span></div>`);
    lines.push(`<div class="${lineClass}"><span>المستلم</span><span class="num">${money(sale.received)}</span></div>`);
  }
  lines.push(`<div class="${lineClass}"><span>الباقي</span><span class="num">${money(sale.change)}</span></div>`);
  return lines.join('');
}

// سطور العميل والتوصيل في الإيصال المعروض والمطبوع وتذكرة التوصيل.
// سطور النقاط تظهر فقط على فاتورة تاريخية تحملها أصلًا، فتبقى
// إعادة طباعتها كما كانت؛ البيع الجديد لا يكتب أي حقل نقاط.
function receiptCustomerLines(sale, lineClass){
  const lines = [];
  const isDelivery = sale.restaurantOrder?.orderType === 'delivery' || sale.deliveryStatus;
  if(isDelivery){
    lines.push(`<div class="${lineClass}"><span>طلب توصيل</span><span class="num">${esc({new:'جديد',on_way:'في الطريق',delivered:'تم التسليم'}[sale.deliveryStatus] || 'جديد')}</span></div>`);
  }
  if(sale.customerName) lines.push(`<div class="${lineClass}"><span>العميل</span><span class="num">${esc(sale.customerName)}</span></div>`);
  if(sale.customerPhone) lines.push(`<div class="${lineClass}"><span>تليفون العميل</span><span class="num">${esc(sale.customerPhone)}</span></div>`);
  if(isDelivery && sale.customerAddress) lines.push(`<div class="${lineClass}"><span>العنوان</span><span class="num">${esc(sale.customerAddress)}</span></div>`);
  if(Number(sale.loyaltyPointsRedeemed) > 0){
    lines.push(`<div class="${lineClass}"><span>نقاط مستبدلة</span><span class="num">${esc(sale.loyaltyPointsRedeemed)} نقطة</span></div>`);
  }
  if(Number(sale.loyaltyPointsEarned) > 0){
    lines.push(`<div class="${lineClass}"><span>نقاط مكتسبة</span><span class="num">${esc(sale.loyaltyPointsEarned)} نقطة</span></div>`);
  }
  if(sale.loyaltyBalanceAfter !== null && sale.loyaltyBalanceAfter !== undefined && sale.customerId){
    lines.push(`<div class="${lineClass}"><span>رصيد نقاطك</span><span class="num">${esc(sale.loyaltyBalanceAfter)} نقطة</span></div>`);
  }
  return lines.join('');
}
function receiptTotalsLines(sale, lineClass){
  const lines = [];
  if(Number(sale.loyaltyDiscount) > 0){
    lines.push(`<div class="${lineClass}"><span>خصم نقاط تاريخي</span><span class="num">-${money(sale.loyaltyDiscount)}</span></div>`);
  }
  if(Number(sale.deliveryFee) > 0){
    lines.push(`<div class="${lineClass}"><span>رسوم التوصيل</span><span class="num">${money(sale.deliveryFee)}</span></div>`);
  }
  return lines.join('');
}

let payModalDraft = null;
function renderPayModal(){
  const subtotal = cartTotal();
  // دفعة ب (8): خصم الفاتورة للمدير فقط — كان ظاهرًا للكاشير
  // ويُحسب في الإجمالي ثم يُرفض لحظة التأكيد، فيعيد الكاشير
  // الحساب كله بعدما رأى إجماليًا مخفَّضًا. لغير المدير الخانة
  // معطَّلة من أول فتح النافذة لا لحظة التأكيد، وقيمتها صفر.
  // خصم السطر الفردي محكوم أصلًا في setLineDiscount.
  const isManagerDiscount = currentUser?.role === 'admin';
  // بيانات الطلب والعميل كما هي في شاشة الكاشير قبل فتح النافذة —
  // قراءتها بعد فتح النافذة كانت تقرأ حقول النافذة الفارغة نفسها.
  const orderBefore = readRestaurantOrder();
  openModal(`
    <div class="modal-title">إتمام عملية البيع</div>
    <div class="card" style="margin-bottom:12px;">
      ${cart.map(c => `
        <div class="cart-line">
          <div class="cname">${esc(c.name)}</div>
          <div class="stepper">
            <button data-dec="${esc(cartLineKey(c))}" aria-label="إنقاص الكمية">−</button>
            <span class="qty num">${c.qty}</span>
            <button data-inc="${esc(cartLineKey(c))}" aria-label="زيادة الكمية">+</button>
          </div>
          <div class="cline-total num">${money(lineTotal(c))}</div>
          <button class="rm" data-rm="${esc(cartLineKey(c))}" aria-label="حذف من السلة">✕</button>
        </div>
      `).join('')}
    </div>
    <div class="field" style="margin-bottom:10px;">
      <div class="muted" style="font-size:12px;">خصومات الأصناف الفردية معمولة من شاشة السلة قبل الدفع، ومحسوبة تلقائيًا في الإجمالي الفرعي هنا.</div>
    </div>
    <div class="field-row">
      <div class="field"><label for="discountInput">الخصم (مبلغ)${isManagerDiscount ? '' : ' — للمدير فقط'}</label><input type="number" inputmode="decimal" min="0" id="discountInput" value="0" ${isManagerDiscount ? '' : 'disabled'}>${isManagerDiscount ? '' : '<div class="muted" style="font-size:12px;">خصم الفاتورة للمدير فقط — الكاشير لا يخصم من الإجمالي.</div>'}</div>
      <div class="field"><label for="paymentMethod">طريقة الدفع</label>
        <select id="paymentMethod">
          <option value="نقدي">نقدي</option>
          <option value="بطاقة">بطاقة</option>
          <option value="محفظة">محفظة إلكترونية</option>
          <option value="تقسيم">تقسيم دفع (أكثر من طريقة)</option>
        </select>
      </div>
    </div>
    <div class="field-row">
      <div class="field"><label for="payOrderType" data-i18n>نوع الطلب</label><select id="payOrderType"><option value="dine_in" data-i18n>صالة</option><option value="takeaway" data-i18n>سفري</option><option value="delivery" data-i18n>توصيل</option><option value="pickup" data-i18n>استلام</option></select></div>
      <div class="field" id="payReferenceField"><label for="payOrderReference">الطاولة</label><input id="payOrderReference" value="${esc(orderBefore.reference)}" placeholder="اضغط لاختيار طاولة"></div>
    </div>
    <div class="muted" id="payOrderTypeHint" style="font-size:12.5px;margin:-2px 0 2px;"></div>
    <div class="muted" id="payReferenceHint" style="font-size:12.5px;margin:0 0 8px;"></div>
    <div class="field"><label for="payOrderNote" data-i18n>ملاحظات الطلب</label><input id="payOrderNote" value="${esc(orderBefore.note)}"></div>
    <div class="card" style="margin-bottom:10px;padding:12px;">
      <div class="h2" style="margin-top:0;">العميل والتوصيل</div>
      <div class="row" style="gap:8px;align-items:end;">
        <div class="field" style="flex:1;margin:0;"><label for="payCustomerPhone" id="payCustomerPhoneLabel">تليفون العميل (اختياري)</label><input id="payCustomerPhone" type="tel" inputmode="tel" value="${esc(orderBefore.customerPhone)}" placeholder="مثال: 01000000000"></div>
        <button class="btn btn-outline btn-sm" id="payCustomerSearchBtn" type="button" style="flex:0 0 auto;min-height:46px;">بحث</button>
      </div>
      <div class="field" id="payDeliveryZoneField" style="display:none;margin-top:8px;"><label for="payDeliveryZone">منطقة التوصيل</label><select id="payDeliveryZone"></select></div>
      <div class="field-row" style="margin-top:8px;">
        <div class="field"><label for="payCustomerName" id="payCustomerNameLabel">اسم العميل (اختياري)</label><input id="payCustomerName" value="${esc(orderBefore.customerName)}"></div>
        <div class="field" id="payDeliveryFeeField" style="display:none;"><label for="payDeliveryFee">رسوم التوصيل</label><input id="payDeliveryFee" type="number" inputmode="decimal" min="0" value="${esc(orderBefore.deliveryFee || '')}" placeholder="0.00"><div class="muted" id="payDeliveryFeeNote" style="font-size:12px;"></div></div>
      </div>
      <div class="field"><label for="payCustomerAddress">عنوان العميل (للتوصيل)</label><input id="payCustomerAddress" value="${esc(orderBefore.customerAddress)}"></div>
      <div class="muted" id="payCustomerInfo" style="font-size:12.5px;">${esc(selectedCustomer ? customerInfoText(selectedCustomer) : 'ابحث بالتليفون لعرض بيانات العميل.')}</div>
    </div>
    <div class="receipt card" style="margin-bottom:10px;">
      <div class="rline"><span>الإجمالي الفرعي</span><span class="num" id="sumSubtotal">${money(subtotal)}</span></div>
      <div class="rline"><span>الخصم</span><span class="num" id="sumDiscount">${money(0)}</span></div>
      <div class="rline"><span>الضريبة (${state.settings.taxRate||0}%)</span><span class="num" id="sumTax">${money(0)}</span></div>
      <div class="rline" id="sumDeliveryRow" style="display:none;"><span>رسوم التوصيل</span><span class="num" id="sumDelivery">${money(0)}</span></div>
      <div class="rline tot"><span>الإجمالي المطلوب</span><span class="num" id="sumTotal">${money(subtotal)}</span></div>
    </div>
    <div id="splitPaymentFields" style="display:none;">
      <div class="muted" style="font-size:12px;margin-bottom:8px;">وزّع إجمالي الفاتورة على الطرق: مجموع الأجزاء يجب أن يساوي الإجمالي بالضبط، والباقي يخرج من النقدي فقط.</div>
      <div class="split-pay-grid">
        <div class="field"><label for="splitCashAmount">نقدي</label><input type="number" inputmode="decimal" min="0" id="splitCashAmount" placeholder="0.00"></div>
        <div class="field"><label for="splitCardAmount">بطاقة</label><input type="number" inputmode="decimal" min="0" id="splitCardAmount" placeholder="0.00"></div>
        <div class="field"><label for="splitWalletAmount">محفظة</label><input type="number" inputmode="decimal" min="0" id="splitWalletAmount" placeholder="0.00"></div>
      </div>
      <div class="rline" style="margin-bottom:10px;"><span>المتبقي من الإجمالي</span><strong class="num" id="splitRemaining">${money(subtotal)}</strong></div>
    </div>
    <div class="field">
      <label id="cashReceivedLabel" for="cashReceived">المبلغ المستلم من العميل</label>
      <input type="number" inputmode="decimal" min="0" id="cashReceived" placeholder="0.00">
    </div>
    <div class="field" id="walletBalanceField" style="display:none;">
      <label for="walletBalance">الرصيد المتاح في المحفظة</label>
      <input type="number" inputmode="decimal" min="0" id="walletBalance" placeholder="0.00">
      <label for="walletBalanceVerified" style="display:flex;gap:6px;align-items:flex-start;font-size:12.5px;margin-top:6px;"><input type="checkbox" id="walletBalanceVerified" style="margin-top:2px;"> أكدت رصيد المحفظة بنفسي — الرصيد يُدخل يدويًا ولا يوجد مصدر موثَّق له في المنصة، فتأكد منه قبل التأكيد</label>
    </div>
    <div class="field">
      <label for="changeDue">الباقي للعميل</label>
      <input id="changeDue" value="${esc(money(0))}" disabled>
    </div>
    <button class="btn btn-primary btn-block" id="confirmSaleBtn">تأكيد البيع وطباعة الفاتورة</button>
  `);
  document.getElementById('payOrderType').value = orderBefore.orderType;
  if(payModalDraft){
    const draft = payModalDraft; payModalDraft = null;
    document.getElementById('discountInput').value = draft.discount;
    document.getElementById('paymentMethod').value = draft.method;
    document.getElementById('cashReceived').value = draft.cashReceived;
    document.getElementById('walletBalance').value = draft.walletBalance;
    const walletVerifiedEl = document.getElementById('walletBalanceVerified');
    if(walletVerifiedEl) walletVerifiedEl.checked = draft.walletBalanceVerified === true;
    document.getElementById('splitCashAmount').value = draft.splitCash;
    document.getElementById('splitCardAmount').value = draft.splitCard;
    document.getElementById('splitWalletAmount').value = draft.splitWallet;
    // دفعة ب (8): مسودة قديمة بخصم لا تعيد فتحه لكاشير — الخانة
    // معطَّلة وقيمتها صفر مهما حملت المسودة.
    if(!isManagerDiscount) document.getElementById('discountInput').value = '0';
    document.getElementById('paymentMethod').dispatchEvent?.(new Event('change'));
  }
  syncDeliveryFeeField('pay');
  syncReferenceField('pay');
  document.getElementById('payOrderReference').addEventListener('click', () => {
    if(document.getElementById('payOrderType').value === 'dine_in') openTablePicker('pay');
  });
  function recalc(){
    // 25: خطأ حساب الدفع لا يقطع النافذة بصمت — رسالة عربية
    // وتعطيل التأكيد حتى يصحَّح الإدخال.
    try{
      const payment = calculateModalPayment(cart);
        document.getElementById('sumDiscount').textContent = money(payment.discount);
        document.getElementById('sumDelivery').textContent = money(payment.deliveryFee);
        document.getElementById('sumDeliveryRow').style.display = payment.deliveryFee > 0 ? 'flex' : 'none';
        document.getElementById('sumTax').textContent = money(payment.tax);
        document.getElementById('sumTotal').textContent = money(payment.total);
        document.getElementById('changeDue').value = money(payment.change);
        // دفعة ب (9): رسوم معدَّلة عن سعر المنطقة تُعلَّم لحظيًا
        // تحت الخانة مع سعر المنطقة الأصلي — لا تمر بصمت.
        const feeNoteEl = document.getElementById('payDeliveryFeeNote');
        if(feeNoteEl){
          const orderNow = readRestaurantOrder();
          const zoneEl = document.getElementById('payDeliveryZone');
          const zoneFee = MatgarUtils.deliveryFeeForZone(state.settings, zoneEl?.value || '');
          const feeCheck = MatgarUtils.deliveryFeeCheck(
            document.getElementById('payDeliveryFee')?.value, zoneFee);
          feeNoteEl.textContent = orderNow.orderType === 'delivery' && feeCheck.deviates
            ? `⚠️ الرسوم مختلفة عن سعر المنطقة (${money(feeCheck.zoneFee)}) — ستُحفظ كرسوم معدَّلة يدويًا`
            : '';
        }
        // دفعة ب (12): إجمالي صفر يُقفل زر التأكيد من النافذة
        // نفسها — لا يصل الكاشير لنهاية التأكيد ليرفض هناك.
        const confirmEl = document.getElementById('confirmSaleBtn');
        if(confirmEl) confirmEl.disabled = !(payment.total > 0);
        const remainingEl = document.getElementById('splitRemaining');
        if(remainingEl){
          remainingEl.textContent = money(payment.partsRemaining);
          remainingEl.style.color = Math.round(payment.partsRemaining * 100) === 0
            ? 'var(--primary)'
            : 'var(--danger)';
        }
        return payment;
    }catch(error){
      const confirmEl = document.getElementById('confirmSaleBtn');
      if(confirmEl) confirmEl.disabled = true;
      toast(paymentErrorMessage(error)
        || 'تعذّر حساب الدفع — راجع المبالغ المدخلة');
      return null;
    }
  }
  document.getElementById('payOrderType').addEventListener('change', () => { syncDeliveryFeeField('pay'); syncReferenceField('pay'); recalc(); });
  document.getElementById('payDeliveryFee').addEventListener('input', recalc);
  document.getElementById('payDeliveryZone')?.addEventListener('change', () => { applyDeliveryZoneFee('pay'); recalc(); });
  document.getElementById('payCustomerPhone').addEventListener('input', e => {
    const phone = MatgarUtils.normalizeCustomerPhone(e.target.value);
    if(selectedCustomer && phone !== selectedCustomer.id){
      selectedCustomer = null;
      showCustomerInfo('ابحث بالتليفون لعرض بيانات العميل.');
    }
    recalc();
  });
  document.getElementById('payCustomerSearchBtn').addEventListener('click', async () => {
    await searchCustomerByPhone('pay');
    recalc();
  });
  document.getElementById('discountInput').addEventListener('input', recalc);
  document.getElementById('cashReceived').addEventListener('input', recalc);
  document.getElementById('walletBalance').addEventListener('input', recalc);
  // بسيط: تغيير تأكيد رصيد المحفظة يعيد الحساب فورًا كالمبلغ نفسه.
  document.getElementById('walletBalanceVerified')?.addEventListener('change', recalc);
  SPLIT_PART_FIELDS.forEach(([, id]) => {
    document.getElementById(id)?.addEventListener('input', recalc);
  });
  document.getElementById('paymentMethod').addEventListener('change', () => {
    const method = document.getElementById('paymentMethod').value;
    const isSplit = method === 'تقسيم';
    document.getElementById('splitPaymentFields').style.display = isSplit ? 'block' : 'none';
    document.getElementById('walletBalanceField').style.display =
      (method === 'محفظة' || isSplit) ? 'block' : 'none';
    document.getElementById('cashReceivedLabel').textContent = isSplit
      ? 'النقدي المستلم من العميل (الباقي منه فقط)'
      : 'المبلغ المستلم من العميل';
    recalc();
  });
  recalc();
  document.getElementById('cashReceived').focus();
}

// delegated handlers inside the payment modal (cart stepper / remove)
modalBody.addEventListener('click', (e) => {
  const inc = e.target.closest('[data-inc]');
  const dec = e.target.closest('[data-dec]');
  const rm = e.target.closest('[data-rm]');
  const confirmBtn = e.target.closest('#confirmSaleBtn');
  if(inc){ changeCartQty(inc.getAttribute('data-inc'), 1); reopenPayModalIfCartNotEmpty(); }
  if(dec){ changeCartQty(dec.getAttribute('data-dec'), -1); reopenPayModalIfCartNotEmpty(); }
  if(rm){ removeCartLine(rm.getAttribute('data-rm')); reopenPayModalIfCartNotEmpty(); }
  if(confirmBtn){ confirmSale(); }
});
function reopenPayModalIfCartNotEmpty(){
  if(cart.length === 0){ closeModal(); return; }
  // حفظ بيانات العميل والتوصيل والدفع المكتوبة قبل إعادة فتح
  // النافذة بتعديل كمية/طاولة، حتى لا يتصفر الخصم والمستلم والتقسيم.
  capturePayDraft();
  savePayFieldsToMain();
  document.getElementById('payBtn').click();
}

let pendingOnlineSaleOperation = null;
// ح-1: تخزين المعرّف المعلق في sessionStorage (لكل تبويب على
// حدة) لا localStorage (مشترك بين التبويبات): بصمة بيع متطابقان
// في تبويبين كانت تعيد المعرّف نفسه فينهار البيعان في فاتورة
// واحدة. إعادة تحميل التبويب نفسه ما زالت تستعيد معرّفه (ح-8)،
// وتبويب آخر لا يراها أبدًا. بلا sessionStorage يبقى المعرّف في
// الذاكرة فقط — آمن (لا مشاركة) لكن إعادة التحميل تبني جديدًا.
/* ---------------- البيع أونلاين والتبويب الحالي ---------------- */
function pendingOnlineSaleStorage(){
  try{ return typeof sessionStorage !== 'undefined' ? sessionStorage : null; }
  catch(_e){ return null; }
}
// د-تحسين (ح-1): معرّف تبويب لا ينسخه تكرار التبويب — نسخ
// التبويب ينسخ sessionStorage فيتشارك التبويبان العملية المعلقة
// فينهار بيعان في فاتورة واحدة. علامة حياة في localStorage
// تكشف التكرار: علامة حديثة تعني تبويبًا حيًا آخر يملك المعرّف
// المخزّن → معرّف جديد ولا تبنّي لعمليته. إعادة تحميل التبويب
// نفسه تحذف علامته عند الإغلاق (beforeunload) فيحتفظ بمعرّفه
// وتستعيد عمليته كما كان (ح-8).
let tabInstanceId = null;
function currentTabId(){
  if(tabInstanceId) return tabInstanceId;
  let stored = null, markerMs = 0;
  try{ stored = sessionStorage.getItem('matgar-tab-id'); }catch(_e){}
  try{ markerMs = Number(localStorage.getItem('matgar-tab-live-' + (stored || '')) || 0); }catch(_e){}
  const resolved = MatgarUtils.resolveTabId({ storedTabId: stored, liveMarkerMs: markerMs, nowMs: Date.now() });
  tabInstanceId = resolved.tabId;
  try{
    sessionStorage.setItem('matgar-tab-id', tabInstanceId);
    localStorage.setItem('matgar-tab-live-' + tabInstanceId, String(Date.now()));
  }catch(_e){}
  return tabInstanceId;
}
function storageFingerprint(fingerprint){
  return fingerprint + '\n tab:' + currentTabId();
}
try{
  // د-تحسين: نبضة علامة الحياة كل ثانيتين. unref() حتى لا يبقي
  // النبضة عملية اختبار تحمّل cashier.js في vm حيّة للأبد —
  // في المتصفح setInterval يرجع رقمًا بلا unref فيُتجاهل.
  const tabHeartbeat = setInterval(() => {
    try{ if(tabInstanceId) localStorage.setItem('matgar-tab-live-' + tabInstanceId, String(Date.now())); }catch(_e){}
  }, 2000);
  if(tabHeartbeat && typeof tabHeartbeat.unref === 'function') tabHeartbeat.unref();
  // 29: pagehide أيضًا — إعادة تحميل خلال 5 ثوانٍ (خصوصًا على
  // الهاتف حيث beforeunload لا يُطلق دائمًا) كانت تترك علامة
  // «حية» فيفقد التبويب معرّفه وعمليته المعلقة. التكرار الحقيقي
  // لا يمر بـ pagehide في التبويب الأصل فيبقى مكشوفًا.
  const clearTabLiveMarker = () => {
    try{ if(tabInstanceId) localStorage.removeItem('matgar-tab-live-' + tabInstanceId); }catch(_e){}
  };
  window.addEventListener('beforeunload', clearTabLiveMarker);
  window.addEventListener('pagehide', clearTabLiveMarker);
}catch(_e){}
function onlineSaleOperationId(payment, shiftId){
  // ح-8: بصمة جوهر البيع فقط (مستخدم/وردية/أصناف/إجمالي) —
  // تغيير المستلم أو الملاحظة أو اسم العميل عند إعادة المحاولة
  // بعد نجاح خادمي بلا ردّ كان يصنع عملية جديدة وفاتورة مكررة.
  // دفعة ب (11): البصمة تشمل أيضًا طريقة الدفع والطاولة
  // والعميل (تليفونه) — بيعان متطابقا الأصناف والإجمالي لكن
  // بطريقة دفع أو طاولة أو عميل مختلفين كانا ينهاران في
  // عملية واحدة فيُفقد أحدهما. الاسم والملاحظة والمستلم
  // خارج البصمة كما في ح-8: تغييرها عند إعادة المحاولة لا
  // يصنع فاتورة مكررة.
  const fingerprint = JSON.stringify({
    userId: currentUser?.id || '',
    shiftId: shiftId || null,
    items: cart.map(line => [line.productId, line.qty, line.price, line.size || '', (line.modifiers || []).map(m => m.name), line.discount || 0]),
    discount: payment.discount,
    total: payment.total,
    deliveryFee: payment.deliveryFee,
    paymentMethod: payment.paymentMethod,
    paymentParts: (payment.paymentParts || []).map(part => [part.method, part.amount]),
    orderType: restaurantOrder.orderType || '',
    tableReference: restaurantOrder.orderType === 'dine_in' ? (restaurantOrder.reference || '') : '',
    customerPhone: MatgarUtils.normalizeCustomerPhone(restaurantOrder.customerPhone),
    // ح-8: المعلّقة المسترجعة جزء من هوية العملية — معلّقتان
    // متطابقتان لا تنهاران في فاتورة واحدة، ونفس المعلّقة بعد
    // إعادة تحميل تستعيد عمليتها فلا تتكرر إن نجحت بلا ردّ.
    parkedId: resumedParkedId || '',
    // مفتاح توافق في البصمة فقط: حذفه يغيّر معرّف عملية بيع بدأ
    // قبل التحديث، فتتكرر فاتورة نجحت ولم يصل ردها. قيمته صفر
    // في البيع الجديد، ولا يعني كسبًا أو استبدالًا.
    loyaltyPointsRedeemed: Number(payment.loyaltyPointsRedeemed || 0)
  });
  if(!pendingOnlineSaleOperation || pendingOnlineSaleOperation.fingerprint !== fingerprint){
    // المعرّف المعلق محفوظ في تخزين التبويب: إعادة المحاولة بعد
    // إعادة تحميل الصفحة (معاملة نجحت على الخادم دون وصول ردها)
    // تعيد استخدام المعرّف نفسه فيرجع الخادم الفاتورة الموجودة
    // بدل بيع مكرر — وتبويب آخر ببيع مماثل لا يراها.
    const storage = pendingOnlineSaleStorage();
    // د-تحسين (ح-1): مفتاح التخزين يشمل معرّف التبويب — تبويب
    // مكرَّر لا يرى عملية التبويب الأصل المعلقة ولا يتبناها.
    let storedId = MatgarUtils.readPendingOnlineSaleOperation(storage, storageFingerprint(fingerprint));
    if(!storedId){
      // توافق: عملية بدأت قبل هذا التحديث وحُفظت في المفتاح
      // المشترك — يتبناها هذا التبويب وحده ويُمسح من المشترك
      // فورًا حتى لا يتبناها تبويب آخر ببيع مماثل.
      try{
        const legacyStorage = typeof localStorage !== 'undefined' ? localStorage : null;
        storedId = MatgarUtils.readPendingOnlineSaleOperation(legacyStorage, fingerprint);
        if(storedId) MatgarUtils.clearPendingOnlineSaleOperation(legacyStorage, fingerprint);
      }catch(_e){}
    }
    const id = storedId || createClientOperationId();
    pendingOnlineSaleOperation = { fingerprint, id };
    MatgarUtils.writePendingOnlineSaleOperation(storage, storageFingerprint(fingerprint), id);
  }
  return pendingOnlineSaleOperation.id;
}
async function confirmSaleViaCollections(payment, shiftId, payload){
  // ح-2: بيع حي (payload فارغ) لا يستخدم معرّف عملية أوفلاين
  // أبدًا — معرّف الأوفلاين لمسار المزامنة وحده (payload موجود).
  const operationId = payload
    ? (activeOfflineOperationId || onlineSaleOperationId(payment, shiftId))
    : onlineSaleOperationId(payment, shiftId);
  const offlineSnapshot = payload ? {
    soldAtMs: Number(payload.soldAtMs || payload.createdAt || Date.now()),
    taxRate: Number(payload.taxRate ?? state.settings.taxRate ?? 0),
    // إعدادات نقاط تاريخية فقط لطلب قديم مدفوع بخصم نقاط قبل الإلغاء،
    // حتى يُكمل بنفس إجماليه؛ البيع الجديد لا يحملها.
    ...(Number(payload.loyaltyRedeemPoints) > 0 && payload.loyaltySettings
      ? { loyaltySettings: payload.loyaltySettings } : {}),
    items: cart.map(line => {
      // وصفة مجمدة لحظة البيع الأوفلاين بلا تكلفة وبلا ازدواج.
      const recipe = Array.isArray(line.recipe) && line.recipe.length
        ? line.recipe : frozenRecipeFor(line);
      return {
        productId: line.productId,
        qty: line.qty,
        unitPrice: Number(line.price || 0),
        recipe,
        factor: offlineLineFactor(line, recipe)
      };
    })
  } : null;
  // رسالة محددة بالمرحلة بدل permission-denied العامة: إنشاء طلب
  // البيع مرحلة، وحفظ الفاتورة داخل المعاملة مرحلة أخرى، ولكل
  // منهما بوابات قواعد مختلفة — التحديد يوجه التشخيص مباشرة.
  let requestId;
  try{
    // مهلة صريحة: وعد Firestore العالق كان يجمّد البيع والمزامنة
    // بلا نهاية. إعادة المحاولة آمنة — نفس operationId يرجع نفس
    // الطلب/الفاتورة بدل بيع مكرر.
    // دفعة ب (3): مصدر رصيد المحفظة يُرحَّل مع الطلب حتى
    // يُكتب في الفاتورة — يدوي موثَّق أو يدوي غير موثَّق.
    const walletBalanceSource = MatgarUtils.paymentAmountOf(payment, 'محفظة') > 0
      ? (payment.walletBalanceVerified ? 'manual-verified' : 'manual-unverified')
      : null;
    requestId = await MatgarUtils.withTimeout(MatgarCollections.createSaleRequest({
    // م-9: القواعد تشترط cashierId = المزامِن الحالي، فالنسبة
    // الأصلية تُحفظ صراحة والاسم الظاهر اسم صاحب البيع.
    cashierId: currentUser.id,
    cashierName: payload && 'originalCashierId' in payload
      ? (payload.originalCashierName || currentUser.name)
      : currentUser.name,
    ...(payload && 'originalCashierId' in payload ? {
      originalCashierId: payload.originalCashierId || null,
      originalCashierName: payload.originalCashierName || ''
    } : {}),
    shiftId: shiftId || null,
    items: cart.map(line => ({
      productId: line.productId,
      name: line.name,
      price: line.price,
      size: line.size || '',
      modifiers: line.modifiers || [],
      qty: line.qty,
      lineDiscount: line.discount || 0
    })),
    subtotal: payment.subtotal,
    discount: payment.discount,
    tax: payment.tax,
    total: payment.total,
    paymentMethod: payment.paymentMethod,
    paymentParts: payment.paymentParts,
    cashReceived: payment.cashReceived,
    received: payment.received,
    walletBalance: payment.walletBalance,
    ...(walletBalanceSource ? { walletBalanceSource } : {}),
    restaurantOrder: { ...restaurantOrder }, // دفعة D: نسخة لا مرجع — تعديل لاحق لا يغيّر طلبًا مرسلًا
    customer: {
      name: restaurantOrder.customerName || '',
      phone: restaurantOrder.customerPhone || '',
      address: restaurantOrder.customerAddress || ''
    },
    deliveryFee: Number(payment.deliveryFee || 0),
    // طلب تاريخي مدفوع قبل إلغاء النقاط فقط: يُمرَّر استبداله ليُكمل
    // بنفس الخصم والإجمالي. البيع الجديد لا يرسل الحقل أصلًا.
    ...(Number(payment.loyaltyPointsRedeemed) > 0
      ? { loyaltyRedeemPoints: Number(payment.loyaltyPointsRedeemed) } : {}),
    offlineSnapshot,
    // حرجة5: معرّف المعلّقة يصل معاملة البيع فتحذفها ذريًا.
    ...((payload && payload.parkedId) || resumedParkedId
      ? { parkedId: String((payload && payload.parkedId) || resumedParkedId) } : {}),
    clientOperationId: operationId
    }, operationId),
    MatgarUtils.OPERATION_TIMEOUT_MS, 'انتهت مهلة إنشاء طلب البيع — تحقق من الاتصال وحاول مرة أخرى');
  }catch(e){
    if(String(e?.code || '').includes('permission-denied')){
      throw Object.assign(new Error('رفضت قاعدة البيانات إنشاء طلب البيع — راجع بيانات العميل ونوع الطلب ثم حاول مرة أخرى'), { code: e.code });
    }
    throw e;
  }
  let result;
  try{
    result = await MatgarUtils.withTimeout(MatgarCollections.processSaleRequest(requestId),
      MatgarUtils.OPERATION_TIMEOUT_MS, 'انتهت مهلة حفظ الفاتورة — تحقق من الاتصال وحاول مرة أخرى، لن يتكرر البيع');
  }catch(e){
    if(String(e?.code || '').includes('permission-denied')){
      throw Object.assign(new Error('رفضت قاعدة البيانات حفظ الفاتورة داخل معاملة البيع — لم يُخصم مخزون ولم تُحفظ فاتورة، حاول مرة أخرى'), { code: e.code });
    }
    throw e;
  }
  if(!payload){
    // اكتمل البيع الحي: معرّف هذه العملية وحده يُمسح من تخزين
    // التبويب (ح-8: معلّقات تبويب آخر تبقى) حتى لا تعيد فاتورة
    // مماثلة استخدام منتهٍ؛ وأي أثر قديم له في المفتاح المشترك
    // يُمسح أيضًا. مسار المزامنة لا يمسح شيئًا هنا.
    MatgarUtils.clearPendingOnlineSaleOperation(
      pendingOnlineSaleStorage(),
      pendingOnlineSaleOperation ? storageFingerprint(pendingOnlineSaleOperation.fingerprint) : pendingOnlineSaleOperation?.fingerprint);
    try{
      MatgarUtils.clearPendingOnlineSaleOperation(
        typeof localStorage !== 'undefined' ? localStorage : null,
        pendingOnlineSaleOperation?.fingerprint);
    }catch(_e){}
    pendingOnlineSaleOperation = null;
  }
  return result;
}

// تحقق العميل والتوصيل قبل أي حفظ — رسائل عربية واضحة.
function validateCustomer(orderMeta){
  const customer = {
    name: String(orderMeta.customerName || '').trim(),
    phone: MatgarUtils.normalizeCustomerPhone(orderMeta.customerPhone),
    address: String(orderMeta.customerAddress || '').trim()
  };
  const rawPhone = document.getElementById('payCustomerPhone')?.value.trim()
    || document.getElementById('customerPhone')?.value.trim() || '';
  // طلب الصالة: الاسم ورقم الهاتف اختياريان تمامًا — هاتف مكتوب
  // ناقص لا يمنع حفظ الفاتورة، يُعامل كعميل غير معروف.
  if(rawPhone && !customer.phone && orderMeta.orderType !== 'dine_in'){
    throw new Error('رقم تليفون العميل غير صالح');
  }
  if(orderMeta.orderType === 'delivery' && (!customer.name || !customer.phone || !customer.address)){
    throw new Error('طلب التوصيل يحتاج اسم العميل وتليفونه وعنوانه');
  }
  // الاستلام طلب محجوز يستلمه العميل لاحقًا — اسم المستلم هو ما
  // يفرّقه عن السفري الفوري ويظهر على تذكرة المطبخ.
  if(orderMeta.orderType === 'pickup' && !customer.name){
    throw new Error('طلب الاستلام يحتاج اسم العميل المستلم — اكتب اسمه قبل تأكيد البيع');
  }
  return customer;
}
function saleCustomerFields(orderMeta, payment, result){
  const phone = MatgarUtils.normalizeCustomerPhone(orderMeta.customerPhone);
  return {
    deliveryFee: Number(payment.deliveryFee || 0),
    deliveryStatus: orderMeta.orderType === 'delivery' ? 'new' : null,
    customerId: phone || null,
    customerName: String(orderMeta.customerName || ''),
    customerPhone: phone,
    customerAddress: String(orderMeta.customerAddress || ''),
    // فاتورة تاريخية مدفوعة قبل إلغاء النقاط فقط تحمل حقولها كما
    // حُفظت؛ البيع الجديد لا يكتب أي حقل نقاط.
    ...(Number(result?.loyaltyDiscount ?? payment.loyaltyDiscount) > 0
      ? { loyaltyDiscount: Number(result?.loyaltyDiscount ?? payment.loyaltyDiscount) } : {}),
    ...(Number(result?.loyaltyPointsRedeemed ?? payment.loyaltyPointsRedeemed) > 0
      ? { loyaltyPointsRedeemed: Number(result?.loyaltyPointsRedeemed ?? payment.loyaltyPointsRedeemed) } : {}),
    ...(Number(result?.loyaltyPointsEarned ?? payment.loyaltyPointsEarned) > 0
      ? { loyaltyPointsEarned: Number(result?.loyaltyPointsEarned ?? payment.loyaltyPointsEarned) } : {}),
    ...(result?.loyaltyBalanceAfter !== undefined && result?.loyaltyBalanceAfter !== null
      ? { loyaltyBalanceAfter: result.loyaltyBalanceAfter } : {})
  };
}

// لقطة بيع للطابور المحلي — مسار واحد للبيع الأوفلاين (م-5:
// وللفشل الشبكي أثناء «متصل شكليًا» بنفس operationId).
/* ---------------- البيع دون اتصال والمزامنة ---------------- */
async function enqueueOfflineSaleSnapshot({ cartLines, payment, orderMeta, customer, shiftId, clientOperationId, nextAttemptAt, parkedId }){
  return window.MatgarOfflineQueue.enqueue({
    clientOperationId,
    cashierId: currentUser?.id || null,
    cashierName: currentUser?.name || '',
    // ح-8: معرّف المعلّقة في السجل حارس استرجاعها بعد إعادة
    // تحميل، وحذفها عند نجاح المزامنة تأكيد أخير.
    ...(parkedId ? { parkedId } : {}),
    items: cartLines.map(line => {
      const recipe = frozenRecipeFor(line);
      return { ...line, recipe, factor: offlineLineFactor(line, recipe) };
    }),
    subtotal: payment.subtotal,
    discount: payment.discount,
    tax: payment.tax,
    total: payment.total,
    paymentMethod: payment.paymentMethod,
    // لقطة الأوفلاين تحفظ أجزاء الدفع كما دُفعت لحظة البيع،
    // فلا تُعاد قراءتها من نافذة يوم المزامنة.
    paymentParts: payment.paymentParts,
    cashReceived: payment.cashReceived,
    received: payment.received,
    walletBalance: payment.walletBalance,
    // دفعة ب (3): تأكيد رصيد المحفظة يُرحَّل مع اللقطة حتى
    // يُعاد التحقق منه عند المزامنة؛ لقطة قديمة بلا الحقل
    // تُعامل كغير موثَّقة عند مزامنتها (انظر confirmSale).
    walletBalanceVerified: payment.walletBalanceVerified === true,
    change: payment.change,
    restaurantOrder: orderMeta,
    // لقطة العميل والتوصيل: تُرحَّل مرة واحدة عند المزامنة
    // بمعرّف العملية نفسه، فلا ازدواج مهما تكررت المحاولة.
    customer,
    deliveryFee: Number(payment.deliveryFee || 0),
    shiftId,
    soldAtMs: Date.now(),
    taxRate: Number(state.settings.taxRate || 0)
  }, { nextAttemptAt: nextAttemptAt || 0 });
}

async function confirmSale(options = {}){
  const fromOfflineQueue = options.fromOfflineQueue === true;
  const silent = options.silent === true;
  // ح-2: بيع حي أثناء مزامنة أوفلاين جارية يُرفض قبل لمس السلة —
  // المزامنة تكون قد استبدلت السلة بسلتها وتنتظر قبل confirmSale،
  // فبلا هذا الحارس كان البيع الحي ينشر بمعرّف عمليتها وبسلتها.
  // مسار المزامنة نفسه (fromOfflineQueue) لا يمر من هنا. السلة
  // والزر يبقيان كما هما ليعيد الكاشير المحاولة بعد لحظات.
  if(!fromOfflineQueue && (offlineSyncInProgress || activeOfflineOperationId)){
    toast('تتم مزامنة فواتير معلقة الآن — انتظر لحظات ثم أعد تأكيد البيع');
    return null;
  }
  const saleShiftId = fromOfflineQueue ? (options.payload?.shiftId || null) : (currentOpenShift()?.id || null);
  const orderMeta = fromOfflineQueue ? Object.assign({orderType:'dine_in', reference:'', note:''}, options.payload?.restaurantOrder || {}) : readRestaurantOrder();
  restaurantOrder = orderMeta;
  if(cart.length === 0 || saleInProgress) return null;
  // بند 2: سلة مسترجعة/معلّقة قديمة فوق 12 سطرًا لا تصل للقواعد
  // فتُرفض رفضًا عامًا — رسالة تقسيم صريحة قبل أي حفظ. مزامنة
  // الطابور مستثناة: فاتورة مدفوعة قديمة يحكمها رفض الخادم الصريح.
  if(!fromOfflineQueue && cart.length > 12){
    toast('الفاتورة فوق 12 سطرًا — قسّم الفاتورة على فاتورتين');
    return null;
  }
  if(currentUser?.role !== 'admin' && !saleShiftId){
    toast('افتح وردية أولًا قبل البيع');
    return null;
  }
  // ح-6: فحص أخير قبل أي حفظ — سلة وصلت بسطر سعر صفر (استرجاع
  // قديم، أو سطر بُني قبل تثبيت السعر) لا تُباع مجانًا. قبل
  // setSaleInProgress حتى لا يعلق الزر عند الرفض، ويغطي البيع
  // الحي والأوفلاين ومزامنة الطابور (كلها تمر من هنا بسلتها).
  const zeroPriceLines = MatgarUtils.findZeroPriceSaleLines(cart, findProduct);
  if(zeroPriceLines.length){
    toast(MatgarUtils.zeroPriceSaleMessage(cart, findProduct));
    return null;
  }
  // دفعة ب (12): إجمالي صفر يُرفض في أول التأكيد برسالة واضحة —
  // كان يصل لآخر التحقق (أو لقواعد الخادم) بعد انتظار الحفظ.
  // دفعة ب (9): رسوم توصيل سالبة تُرفض هنا أيضًا — القراءة
  // كانت تصفّرها بصمت فيُباع التوصيل بلا رسوم.
  const earlyPayment = fromOfflineQueue
    ? { total: Number(options.payload?.total ?? NaN) }
    : (() => { try { return calculateModalPayment(cart); } catch(_e) { return { total: NaN }; } })();
  if(Number.isFinite(earlyPayment.total) && earlyPayment.total <= 0){
    toast('إجمالي الفاتورة صفر — لا بيع بلا مبلغ');
    return null;
  }
  if(!fromOfflineQueue && orderMeta.orderType === 'delivery'){
    const feeRawEl = document.getElementById('payDeliveryFee') || document.getElementById('deliveryFee');
    const feeRaw = feeRawEl ? MatgarUtils.parseArabicNumber(feeRawEl.value) : null;
    // رسوم غير رقمية تُرفض صراحة بدل تصفيرها بصمت فيُباع
    // التوصيل بلا رسوم؛ الفارغة صفر شرعي.
    if(feeRawEl && String(feeRawEl.value ?? '').trim() !== '' && feeRaw === null){
      toast('رسوم التوصيل غير رقمية — اكتب رقمًا أو اتركها فارغة');
      return null;
    }
    if(feeRaw !== null && feeRaw < 0){
      toast('رسوم التوصيل لا يمكن أن تكون سالبة — راجع الرسوم قبل التأكيد');
      return null;
    }
    // دفعة ب (9): انحراف الرسوم عن سعر المنطقة يُعلَّم على
    // الطلب نفسه فيُحفظ مع الفاتورة ويراه المدير.
    const zoneFee = MatgarUtils.deliveryFeeForZone(state.settings, orderMeta.deliveryZone || '');
    const feeCheck = MatgarUtils.deliveryFeeCheck(orderMeta.deliveryFee, zoneFee);
    orderMeta.deliveryFeeDeviatesFromZone = feeCheck.deviates;
    if(feeCheck.deviates) orderMeta.deliveryFeeZoneFee = feeCheck.zoneFee;
  }
  const earlyConfirmBtn = document.getElementById('confirmSaleBtn');
  setSaleInProgress(true);
  if(earlyConfirmBtn){ earlyConfirmBtn.disabled = true; earlyConfirmBtn.textContent = 'جاري الحفظ...'; }
  if(!fromOfflineQueue && !navigator.onLine){
    try{
    if(!window.MatgarOfflineQueue){ toast('التخزين المحلي غير متاح؛ لم يتم حفظ البيع'); return null; }
    const cartLines = normalizeCartQtys(cart.map(c => ({...c})));
    const payment = calculateModalPayment(cartLines);
    MatgarSales.validatePayment(payment);
    const offlineCustomer = validateCustomer(orderMeta);
    if(currentUser?.role !== 'admin' && (payment.discount > 0 || cartLines.some(line => Number(line.discount || 0) > 0))){
      toast('الخصم يحتاج صلاحية المدير');
      return null;
    }
    // فحص مخزون محلي لحظة البيع: بلا فحص كانت الفاتورة تُدرج في
    // الطابور ثم تموت عند المزامنة بعد 5 محاولات. الوصفة المجمدة
    // للسطر تُفحص مكوناتها، والكميات مجمّعة لكل مستند كما يفعل
    // الخادم — ورسائله هي رسائل الخادم نفسها فتُعامل كدائمة.
    // ح-6: فواتير الطابور المعلّقة تحجز كمياتها محليًا، فلا يُباع
    // آخر قطعة مرتين أوفلاين. فشل قراءة الطابور لا يمنع البيع
    // (الحجز حماية إضافية، والخادم هو الحكم عند المزامنة).
    let queuedRecords = [];
    try{ queuedRecords = await window.MatgarOfflineQueue.list(); }catch(e){ queuedRecords = []; }
    const offlineStockError = MatgarUtils.checkLocalSaleStock(
      cartLines.map(line => {
        const recipe = frozenRecipeFor(line);
        return { ...line, recipe, factor: offlineLineFactor(line, recipe) };
      }),
      MatgarUtils.productsWithQueuedReservations(
        [...state.products, ...(state.deletedProducts || [])], queuedRecords));
    if(offlineStockError){
      toast(offlineStockError);
      return null;
    }
    const clientOperationId = createClientOperationId();
    await enqueueOfflineSaleSnapshot({
      cartLines, payment, orderMeta, customer: offlineCustomer,
      shiftId: saleShiftId, clientOperationId, parkedId: resumedParkedId
    });
    clearParkedAfterQueueing(resumedParkedId);
    // بند 4 (إصلاح C): البيع الأوفلاين كان بلا إيصال — الآن نافذة
    // نجاح بإيصال وزر طباعة (إيماءة مستخدم فلا حجب)، برقم مؤقت
    // حتى تتزامن الفاتورة ويأخذ رقمها الرسمي. لا طباعة تلقائية
    // هنا: window.open بلا إيماءة يُحجب بصمت.
    const offlineSale = {
      invoiceNo: 'مؤقت-' + String(clientOperationId).slice(0, 8),
      clientOperationId,
      date: Date.now(),
      cashierName: currentUser?.name || '',
      items: cartLines,
      subtotal: payment.subtotal,
      discount: payment.discount,
      tax: payment.tax,
      deliveryFee: Number(payment.deliveryFee || 0),
      total: payment.total,
      paymentMethod: payment.paymentMethod,
      paymentParts: payment.paymentParts,
      cashReceived: payment.cashReceived,
      received: payment.received,
      change: payment.change,
      restaurantOrder: orderMeta,
      customerName: offlineCustomer?.name || '',
      customerPhone: offlineCustomer?.phone || '',
      customerAddress: offlineCustomer?.address || ''
    };
    cart = [];
    clearCustomerAfterSale();
    closeModal();
    renderCart();
    dispatchOfflineQueueChanged();
    toast('تم حفظ البيع محليًا وسيتم ترحيله تلقائيًا عند عودة الاتصال');
    showReceipt(offlineSale);
    window.MatgarOfflineQueue.requestBackgroundSync();
    return { queued: true, clientOperationId };
    }catch(e){
      toast(paymentErrorMessage(e) || ('تعذر حفظ البيع محليًا — ' + (e.message || 'حاول مرة أخرى')));
      return null;
    }finally{
      setSaleInProgress(false);
      if(earlyConfirmBtn){ earlyConfirmBtn.disabled = false; earlyConfirmBtn.textContent = 'تأكيد البيع وطباعة الفاتورة'; }
    }
  }
  const confirmBtn = earlyConfirmBtn;
  if(!requireCloudForSensitiveWrite()){
    setSaleInProgress(false);
    if(confirmBtn){ confirmBtn.disabled = false; confirmBtn.textContent = 'تأكيد البيع وطباعة الفاتورة'; }
    return null;
  }
  let cartLines = [];
  let payment = null;
  try{
    cartLines = normalizeCartQtys(cart.map(c => ({...c})));
    if(fromOfflineQueue){
      // فاتورة أوفلاين مدفوعة: أرقام وأجزاء لحظة البيع هي الحقيقة،
      // لا إعادة حساب بأسعار/ضريبة/نافذة يوم المزامنة. لقطة قديمة
      // بلا أجزاء تُقرأ بطريقتها الواحدة كما كانت.
      const payload = options.payload || {};
      const payloadParts = Array.isArray(payload.paymentParts) ? payload.paymentParts : null;
      const calculatedPayment = MatgarSales.calculateSale({
        lines: cartLines,
        discount: Number(payload.discount) || 0,
        taxRate: Number(payload.taxRate ?? state.settings.taxRate ?? 0),
        paymentMethod: payload.paymentMethod || 'نقدي',
        paymentParts: payloadParts,
        cashReceived: payload.cashReceived,
        received: Number(payload.received) || 0,
        walletBalance: Number(payload.walletBalance) || 0,
        deliveryFee: Number(payload.deliveryFee ?? orderMeta.deliveryFee) || 0
      });
      const total = Number(payload.total ?? calculatedPayment.total);
      const cashPart = MatgarUtils.paymentCashAmount({
        total, paymentMethod: payload.paymentMethod, paymentParts: payloadParts
      });
      payment = {
        ...calculatedPayment,
        subtotal: Number(payload.subtotal ?? calculatedPayment.subtotal),
        discount: Number(payload.discount ?? calculatedPayment.discount),
        tax: Number(payload.tax ?? calculatedPayment.tax),
        total,
        paymentParts: payloadParts || calculatedPayment.paymentParts,
        cashReceived: payload.cashReceived !== undefined && payload.cashReceived !== null
          ? Number(payload.cashReceived) || 0
          : (cashPart > 0
              ? Math.max(0, (Number(payload.received) || 0) - (total - cashPart))
              : 0),
        // مستلم البطاقة/المحفظة القديم قد يكون صفرًا في الطابور؛
        // الصحيح تاريخيًا أنه الإجمالي، فلا تموت فاتورة مدفوعة.
        received: payloadParts || cashPart > 0
          ? Number(payload.received ?? calculatedPayment.received)
          : total,
        change: Number(payload.change ?? calculatedPayment.change),
        walletBalance: Number(payload.walletBalance) || 0,
        // دفعة ب (3): الحقل كما هو في اللقطة — لقطة قديمة بلا
        // الحقل تبقى false هنا، ويُعامل إرثها عند التحقق
        // (انظر walletLegacyGrandfathered) لا بتزوير الحقل.
        walletBalanceVerified: payload.walletBalanceVerified === true,
        deliveryFee: Number(payload.deliveryFee ?? calculatedPayment.deliveryFee) || 0,
        // فاتورة أوفلاين تاريخية مدفوعة بخصم نقاط قبل الإلغاء تبقى
        // بإجماليها وخصمها كما دُفعت؛ كسب نقاط قديم لا يُرحَّل.
        ...(Number(payload.loyaltyDiscount) > 0
          ? { loyaltyDiscount: Number(payload.loyaltyDiscount) } : {}),
        ...(Number(payload.loyaltyRedeemPoints) > 0
          ? { loyaltyPointsRedeemed: Number(payload.loyaltyRedeemPoints) } : {})
      };
      payment.paymentMethod = payment.paymentParts.length > 1
        ? 'تقسيم'
        : (payment.paymentParts[0]?.method || payload.paymentMethod || 'نقدي');
    } else {
      payment = calculateModalPayment(cartLines);
    }
    const paymentMethod = payment.paymentMethod;
    const received = payment.received;
    // دفعة ب (3): لقطة أوفلاين قديمة بلا حقل تأكيد الرصيد (قبل
    // هذا الإصلاح) تُزامَن كما هي — البيع تم وقُبض ثمنه، فمنع
    // مزامنتها يفقد فاتورة مدفوعة؛ مصدر رصيدها يُسجَّل
    // manual-unverified في الفاتورة. لقطة جديدة بلا تأكيد لا
    // تصل هنا أصلًا (التحقق يرفضها لحظة البيع قبل الإدراج).
    const walletLegacyGrandfathered = fromOfflineQueue
      && options.payload?.walletBalanceVerified === undefined
      && MatgarUtils.paymentAmountOf(payment, 'محفظة') > 0;
    MatgarSales.validatePayment(walletLegacyGrandfathered
      ? { ...payment, walletBalanceVerified: true } : payment);
    // مصدر رصيد المحفظة كما هو فعلًا: يدوي موثَّق بتأكيد
    // الكاشير، أو يدوي غير موثَّق (ومنها الإرث القديم).
    const walletBalanceSource = MatgarUtils.paymentAmountOf(payment, 'محفظة') > 0
      ? (payment.walletBalanceVerified ? 'manual-verified' : 'manual-unverified')
      : null;
    if(!fromOfflineQueue) validateCustomer(orderMeta);
    if(currentUser?.role !== 'admin' && (payment.discount > 0 || cartLines.some(line => Number(line.discount || 0) > 0))){
      throw new Error('الخصم يحتاج صلاحية المدير');
    }
    const { subtotal, discount, tax, total, change } = payment;
    let sale;
    let saleAlreadyPresent = false;

    if(COLLECTIONS_BACKEND_ENABLED){
      const result = await confirmSaleViaCollections(payment, saleShiftId, fromOfflineQueue ? options.payload : null);
      sale = {
        id: result.saleId,
        invoiceNo: result.invoiceNo,
        date: fromOfflineQueue ? Number(options.payload?.soldAtMs || Date.now()) : Date.now(),
        items: saleItemsFromCart(cartLines),
        subtotal, discount, tax, total, paymentMethod, paymentParts: payment.paymentParts, cashReceived: payment.cashReceived, received, walletBalance: payment.walletBalance, ...(walletBalanceSource ? { walletBalanceSource } : {}), change, shiftId: saleShiftId,
        cashierName: fromOfflineQueue && options.payload && 'originalCashierId' in options.payload
          ? (options.payload.originalCashierName || (currentUser ? currentUser.name : ''))
          : (currentUser ? currentUser.name : ''),
        ...(fromOfflineQueue && options.payload && 'originalCashierId' in options.payload ? {
          originalCashierId: options.payload.originalCashierId || null,
          originalCashierName: options.payload.originalCashierName || ''
        } : {}),
        restaurantOrder: orderMeta, returned:false,
        ...saleCustomerFields(orderMeta, payment, result)
      };
      // مزامنة أوفلاين معادة لفاتورة اكتملت أصلًا: الفاتورة موجودة في
      // القائمة من التحميل، فلا نكررها محليًا.
      if(state.sales.some(s => String(s.id) === String(sale.id))){
        // موجودة من تحميل سابق ومجاميع ورديتها محسوبة: لا زيادة
        // محلية ثانية عند إعادة مزامنة نفس العملية.
        saleAlreadyPresent = true;
      } else {
        state.sales = [sale, ...state.sales];
        // حركات المخزون بلا اشتراك لحظي: تُضاف محليًا فورًا مجمّعة لكل
        // منتج كما كتبتها المعاملة، وتُستبدل بنسخة الخادم عند تحديث
        // شاشة المخزون.
        const soldByProduct = stockDeductionsForCart(cartLines);
        soldByProduct.forEach((group, productId) => {
          state.moves.unshift({ id: uid(), date: Date.now(), productId, productName: group.name, type:'out', qty: group.qty, reason:'بيع فاتورة #'+sale.invoiceNo });
        });
      }
    } else {
      // من غير Firebase (تخزين محلي بس على نفس الجهاز) — مفيش خطر تعارض بين أجهزة
      // ح-2: معرّف الأوفلاين لمسار المزامنة وحده؛ بيع حي لا يلتصق به.
      const existingLocal = fromOfflineQueue && activeOfflineOperationId && state.sales.find(item => item.clientOperationId === activeOfflineOperationId);
      if(existingLocal){
        sale = existingLocal;
        saleAlreadyPresent = true;
      } else {
        const deductions = stockDeductionsForCart(cartLines);
        const insufficient = [];
        deductions.forEach((group, productId) => {
          const p = findProduct(productId);
          const available = p ? (Number(p.qty) || 0) : 0;
          if(available < group.qty) insufficient.push({ name:group.name, available, requested:group.qty });
        });
        if(insufficient.length) throw Object.assign(new Error('insufficient-stock'), { insufficient });

        const invoiceNo = state.settings.invoiceCounter || 1000;
        state.settings.invoiceCounter = invoiceNo + 1;
        sale = {
          id: uid(), invoiceNo, date: Date.now(), clientOperationId: fromOfflineQueue ? (activeOfflineOperationId || null) : null,
          items: saleItemsFromCart(cartLines),
          subtotal, discount, tax, total, paymentMethod, paymentParts: payment.paymentParts, cashReceived: payment.cashReceived, received, walletBalance: payment.walletBalance, ...(walletBalanceSource ? { walletBalanceSource } : {}), change, shiftId:saleShiftId,
          cashierName: currentUser ? currentUser.name : '', restaurantOrder: orderMeta, returned:false,
          ...saleCustomerFields(orderMeta, payment, null)
        };
        deductions.forEach((group, productId) => {
          const p = findProduct(productId);
          if(p){
            p.qty = Math.round(Math.max(0, (Number(p.qty) || 0) - group.qty) * 1000000) / 1000000;
            state.moves.unshift({ id: uid(), date: Date.now(), productId:p.id, productName:p.name, type:'out', qty:group.qty, reason:'بيع فاتورة #'+invoiceNo });
          }
        });
        state.sales.unshift(sale);
        // لقطة تكلفة وقت البيع محليًا (المرحلة 3-3): تبنيها app.js
        // (المدير فقط)؛ الكاشير لا يلمس التكلفة إطلاقًا.
        await recordLocalSaleCostSnapshot(sale);
        await save('products'); await save('moves'); await save('sales'); await save('settings');
      }
    }
    if(sale && !saleAlreadyPresent && Array.isArray(sale.items) && sale.items.length){
      sale.kitchenStatus = sale.kitchenStatus || 'new';
      sale.kitchenCreatedAt = sale.kitchenCreatedAt || Date.now();
      // معاملة البيع تكتب kitchenStatus/kitchenCreatedAt في مستند
      // الفاتورة نفسه — كتابة إضافية من هنا كانت حرقًا لحصة الكتابة
      // بلا أي أثر. المسار المحلي فقط يحفظ الحالة مع الفاتورة.
      if(!COLLECTIONS_BACKEND_ENABLED) await save('sales');
    }
    // حارس مزدوج: مجاميع الوردية تُضاف مرة واحدة فقط للفاتورة.
    // closedSaleIds وحده لا يكفي: فاتورة مكتملة على الخادم ثم
    // تعود مزامنتها (فشل حذفها من الطابور) كانت تضيف مجاميعها
    // محليًا مرة أخرى مع كل إعادة — saleAlreadyPresent يمنعها.
    if(sale?.shiftId && !saleAlreadyPresent){
      const shift = (state.shifts||[]).find(item => item.id === sale.shiftId);
      if(shift && !shift.closedSaleIds?.includes(sale.id)){
        shift.closedSaleIds = [...(shift.closedSaleIds||[]), sale.id];
        shift.salesCount = Number(shift.salesCount||0) + 1;
        shift.totalSales = Number(shift.totalSales||0) + Number(sale.total||0);
        // الدرج يأخذ جزء النقدي فقط من الفاتورة المقسّمة.
        shift.cashSales = Number(shift.cashSales||0) + MatgarUtils.paymentCashAmount(sale);
        shift.cardSales = Number(shift.cardSales||0)
          + MatgarUtils.paymentAmountOf(sale, 'بطاقة') + MatgarUtils.paymentAmountOf(sale, 'محفظة');
        shift.walletSales = Number(shift.walletSales||0) + MatgarUtils.paymentAmountOf(sale, 'محفظة');
        shift.deliveryFees = Number(shift.deliveryFees||0) + Number(sale.deliveryFee || 0);
        if(!COLLECTIONS_BACKEND_ENABLED) await save('shifts');
        updateShiftBadge();
      }
    }
    // معاملة البيع في النموذج الجديد تسجّل قيد المراجعة بنفسها؛ هذا
    // التسجيل للمسار المحلي فقط حتى لا يتكرر القيد.
    if(!COLLECTIONS_BACKEND_ENABLED) logAudit('بيع فاتورة', 'sales', { invoiceNo: sale.invoiceNo, total: sale.total, shiftId: sale.shiftId || null, clientOperationId: fromOfflineQueue ? (activeOfflineOperationId || null) : null });
    if(!silent){ showReceipt(sale); autoPrintAfterSale(sale); }
    if(!fromOfflineQueue){
      cart = [];
      clearCustomerAfterSale();
      scheduleRender();
    }
    // 5: نجح البيع — الآن فقط تُحذف المعلّقة التي بيعها (حية، أو
    // مزامنة طابور حملت معرّفها). بيع حي فشل فلا يمسّها.
    const completedParkedId = fromOfflineQueue
      ? (options.payload && options.payload.parkedId)
      : resumedParkedId;
    if(completedParkedId){
      if(!fromOfflineQueue) resumedParkedId = null;
      await deleteParkedAfterSale(completedParkedId);
    }
    recordHealthSuccess('تأكيد البيع');
    return sale;
      }catch(e){
        // فشل البيع بسبب وردية (أُغلقت من جهاز آخر مثلًا) يعني أن
        // الحالة المحلية للورديات قديمة: جدّدها فورًا حتى لا يبقى
        // الكاشير عالقًا على وردية مغلقة يراها مفتوحة ويعيد المحاولة
        // بالخطأ نفسه. التجديد صامت ولا يغيّر رسالة الخطأ المعروضة.
        if(/الوردية/.test(String(e?.message || ''))){
          try{ refreshOwnShifts().catch(() => {}); }catch(_refreshError){}
        }
        if(fromOfflineQueue) throw e;
        // م-5: «متصل شكليًا» — onLine=true والخادم لا يردّ
        // (فشل شبكي/مهلة): البيع يُدرج في الطابور بنفس
        // operationId الذي حاول الخادم، فلو نجح خادميًا بلا ردّ
        // رجعت المزامنة بالفاتورة نفسها لا بيعًا مكررًا. بصمة
        // العملية المعلقة تُحرَّر بعد الإدراج لأن الطابور صار
        // صاحب المعرّف، وبيع مماثل جديد عملية جديدة.
        if(COLLECTIONS_BACKEND_ENABLED && payment && cartLines.length
          && window.MatgarOfflineQueue && MatgarUtils.isNetworkSyncError(e)){
          try{
            const clientOperationId = pendingOnlineSaleOperation?.id || createClientOperationId();
            await enqueueOfflineSaleSnapshot({
              cartLines, payment, orderMeta,
              customer: validateCustomer(orderMeta),
              shiftId: saleShiftId, clientOperationId,
              nextAttemptAt: Date.now() + 30000, parkedId: resumedParkedId
            });
            clearParkedAfterQueueing(resumedParkedId);
            // ح-1: حرر معلّق هذا التبويب (وأثره القديم في المشترك)
            // بعد أن صار الطابور صاحب المعرّف.
            MatgarUtils.clearPendingOnlineSaleOperation(
              pendingOnlineSaleStorage(),
              pendingOnlineSaleOperation ? storageFingerprint(pendingOnlineSaleOperation.fingerprint) : pendingOnlineSaleOperation?.fingerprint);
            try{
              MatgarUtils.clearPendingOnlineSaleOperation(
                typeof localStorage !== 'undefined' ? localStorage : null,
                pendingOnlineSaleOperation?.fingerprint);
            }catch(_e){}
            pendingOnlineSaleOperation = null;
            cart = [];
            clearCustomerAfterSale();
            closeModal();
            renderCart();
            dispatchOfflineQueueChanged();
            recordHealthError('تأكيد البيع', e);
            toast('الاتصال بالخادم متعذر — تم حفظ البيع محليًا وسيتم ترحيله تلقائيًا');
            window.MatgarOfflineQueue.requestBackgroundSync();
            scheduleOfflineRetry();
            return { queued: true, clientOperationId };
          }catch(queueError){
            recordHealthError('حفظ البيع محليًا بعد فشل شبكي', queueError);
            toast('الاتصال بالخادم متعذر وتعذر حفظ البيع محليًا — السلة كما هي، حاول مرة أخرى');
            return null;
          }
        }
        if(paymentErrorMessage(e)){
          toast(paymentErrorMessage(e));
          return null;
        } else if(e && e.message === 'insufficient-stock' && Array.isArray(e.insufficient)){
      const lines = e.insufficient.map(x => `${x.name} (متاح: ${x.available}، مطلوب: ${x.requested})`);
      openModal(`
        <div class="modal-title">الكمية المتاحة تغيّرت ⚠️</div>
        <div class="muted" style="margin-bottom:10px;">في صنف في السلة مخزونه أقل من اللي طالبه، غالبًا لأن الفاتورة دي كانت معلّقة والكمية اتباعت من جهاز تاني في الوقت ده. عدّل الكمية في السلة وكمّل:</div>
        <div class="card" style="margin-bottom:12px;">
          ${lines.map(l => `<div class="rline" style="font-size:13px; padding:4px 0;">${esc(l)}</div>`).join('')}
        </div>
        <button class="btn btn-primary btn-block" data-close>تمام، هعدّل السلة</button>
      `);
    } else {
      const code = String(e?.code || e?.message || '').toLowerCase();
      const reason = code.includes('permission-denied') ? 'لا توجد صلاحية لحفظ الفاتورة' :
        code.includes('failed-precondition') ? 'قاعدة البيانات غير جاهزة للمزامنة' :
        code.includes('unavailable') || code.includes('network') ? 'الاتصال بالسحابة غير متاح' :
        'تعذر حفظ الفاتورة';
      console.error('confirmSale failed', e);
      recordHealthError('تأكيد البيع', e);
      try{ localStorage.setItem('matgar-last-sale-error', JSON.stringify({ code: e?.code || '', message: e?.message || '', at: Date.now() })); }catch(_e){}
      const detail = e?.code || e?.message;
      const arabicReason = /[\u0600-\u06FF]/.test(String(e?.message || '')) ? e.message : '';
      toast(arabicReason || `${reason}${detail ? ` (${detail})` : ''}. حاول مرة أخرى`);
    }
  }finally{
    setSaleInProgress(false);
    if(confirmBtn){ confirmBtn.disabled = false; confirmBtn.textContent = 'تأكيد البيع وطباعة الفاتورة'; }
  }
}

// م-7: مؤقّت إعادة محاولة بأقرب nextAttemptAt — فشل عابر كان
// يضبط الاستحقاق ولا شيء يوقظ المزامنة عند حلوله فتنتظر الفاتورة
// حدث online/فتح/يدوي رغم عودة الخادم. سقف 60 ثانية (أقصى
// تراجع) وإطلاق مبكر يعيد الجدولة من syncOfflineSales نفسها.
let offlineRetryTimer = null;
async function scheduleOfflineRetry(){
  if(!window.MatgarOfflineQueue) return;
  let delay = null;
  try{
    delay = MatgarUtils.nextOfflineRetryDelayMs(
      await window.MatgarOfflineQueue.list(), Date.now());
  }catch(_error){ return; }
  if(offlineRetryTimer){ clearTimeout(offlineRetryTimer); offlineRetryTimer = null; }
  if(delay === null) return;
  offlineRetryTimer = setTimeout(() => {
    offlineRetryTimer = null;
    syncOfflineSales(false);
  }, Math.min(delay, 60000));
  if(offlineRetryTimer && typeof offlineRetryTimer.unref === 'function') offlineRetryTimer.unref();
}

// دفعة ب (5): حالة وردية طازجة من الخادم لحظة القرار،
// وتُزامَن النسخة المحلية بها حتى لا يتكرر القرار القديم.
// ترجع الحالة ('open'/'closed'/...) أو null عند فشل القراءة
// أو غياب المستند — عندها يبقى القرار المحلي كما هو.
async function freshShiftStatus(shiftId){
  if(!shiftId || typeof MatgarCollections === 'undefined' || !MatgarCollections.readShiftById) return null;
  try{
    const fresh = await MatgarCollections.readShiftById(String(shiftId));
    if(fresh && typeof fresh === 'object' && fresh.id){
      const list = state.shifts || [];
      const idx = list.findIndex(item => String(item && item.id || '') === String(fresh.id));
      if(idx >= 0) list[idx] = { ...list[idx], ...fresh };
      else state.shifts = [...list, fresh];
      return fresh.status || null;
    }
  }catch(_e){ /* القراءة الفاشلة لا تُسقط وردية — القرار المحلي يبقى */ }
  return null;
}

async function syncOfflineSales(manual = false){
  if(!window.MatgarOfflineQueue || !navigator.onLine || offlineSyncInProgress || !currentUser) return;
  if(saleInProgress){
    // ح-2: بيع حي جارٍ — استبدال السلة الآن كان يسرق سلة الكاشير
    // ويخلط فاتورته بفاتورة المزامنة. لا نبدأ، ونعيد الجدولة بعد
    // انتهائه بدل انتظار حدث قادم قد يتأخر (المؤقّت الدوري يوقظ
    // المستحقة مستقبلًا فقط، وهذه مستحقة الآن).
    if(manual) toast('بيع جارٍ الآن — ستتم المزامنة تلقائيًا بعد انتهائه');
    const deferredTimer = setTimeout(() => { syncOfflineSales(false); }, 2000);
    if(deferredTimer && typeof deferredTimer.unref === 'function') deferredTimer.unref();
    return;
  }
  // ح-2 (بند 9): القفل من لحظة بدء المزامنة لا من لحظة استبدال
  // السلة — نقرة بين قراءة الطابور والاستبدال كانت تضيع بصمت.
  setOfflineSyncInProgress(true);
  let pending;
  try{
    // إذا أُغلقت الصفحة أثناء الإرسال فلا نترك الفاتورة عالقة إلى الأبد.
    await window.MatgarOfflineQueue.recoverStaleSyncing?.();
    pending = await window.MatgarOfflineQueue.pending();
  }catch(error){
    console.error('offline queue read failed', error);
    recordHealthError('قراءة طابور المزامنة', error);
    if(manual) toast('تعذر فتح الفواتير المعلقة؛ أعد فتح المنصة وحاول مرة أخرى');
    setOfflineSyncInProgress(false);
    return;
  }
  if(!pending.length){
    if(manual) toast('لا توجد مبيعات معلقة للمزامنة');
    dispatchOfflineQueueChanged();
    scheduleOfflineRetry();
    setOfflineSyncInProgress(false);
    return;
  }
  let synced = 0;
  let skippedOtherUser = 0;
  // م-9: مزامنة المدير اليدوية الصريحة وحدها تُزامن فاتورة
  // مستخدم آخر/قديمة بلا cashierId (كاشير ترك العمل فلا تعلق
  // للأبد) مع بقاء النسبة لصاحبها أسفل. التلقائية لا تمسها.
  const adminManualSync = manual && MatgarUtils.isAdminRole(currentUser?.role);
  // دفعة ب (5): قرارات الوردية في المزامنة تُبنى على حالة
  // الخادم لا على نسخة state.shifts المحلية — وردية مفتوحة
  // فعلًا قد تظهر مغلقة/غائبة محليًا فتُسقطها المزامنة.
  // تجديد وردياتي أولًا (للمسار العادي)، وقراءة وردية كل
  // فاتورة طازجة قبل قرارها في مسار المدير أسفل.
  try{ await refreshOwnShifts(); }catch(_e){ /* المحلي يبقى — القرار الحاسم يقرأ ورديته طازجة */ }
  try{
    for(const operation of pending){
      if(!navigator.onLine) break;
      if(saleInProgress){
        // ح-2: بيع حي بدأ أثناء قراءة الطابور (قبل أن يُرفع علم
        // المزامنة) — لا تستبدل سلته؛ أعد الجدولة بعد انتهائه.
        const deferredTimer = setTimeout(() => { syncOfflineSales(false); }, 2000);
        if(deferredTimer && typeof deferredTimer.unref === 'function') deferredTimer.unref();
        break;
      }
      const payload = operation.payload || {};
      const isOtherUser = String(payload.cashierId || '') !== String(currentUser.id);
      if(isOtherUser && !adminManualSync){
        // لا تُنسب فاتورة غيرك إليك على جهاز مشترك؛ تبقى لصاحبها
        // أو لمزامنة مدير يدوية صريحة.
        skippedOtherUser += 1;
        continue;
      }
      const originalCart = cart;
      const originalFields = ['paymentMethod','cashReceived','walletBalance','discountInput','splitCashAmount','splitCardAmount','splitWalletAmount'].reduce((all, id) => {
        const el = document.getElementById(id);
        all[id] = el ? el.value : null;
        return all;
      }, {});
      // م-17: كل ما بعد استبدال السلة داخل try استعادتها — فشل
      // تحديث حالة الطابور كان يرمي خارجها فيفقد سلة العميل
      // الحالي ويوقف بقية الطابور.
      try{
      setActiveOfflineOperationId(operation.clientOperationId);
      cart = (payload.items || []).map(item => ({...item}));
      const paymentMethod = document.getElementById('paymentMethod');
      const cashReceived = document.getElementById('cashReceived');
      const walletBalance = document.getElementById('walletBalance');
      const discountInput = document.getElementById('discountInput');
      if(paymentMethod) paymentMethod.value = payload.paymentMethod || 'نقدي';
      if(cashReceived) cashReceived.value = payload.cashReceived ?? payload.received ?? 0;
      if(walletBalance) walletBalance.value = payload.walletBalance || 0;
      if(discountInput) discountInput.value = payload.discount || 0;
      // أجزاء الدفع من اللقطة تعود لحقولها إن كانت النافذة مفتوحة.
      SPLIT_PART_FIELDS.forEach(([method, id]) => {
        const el = document.getElementById(id);
        const part = (payload.paymentParts || []).find(item => item.method === method);
        if(el) el.value = part ? part.amount : 0;
      });
      const attempt = (operation.attempts || 0) + 1;
      await window.MatgarOfflineQueue.update(operation.clientOperationId, {
        status:'syncing', attempts:attempt, lastAttemptAt:Date.now(), lastError:null, nextAttemptAt:0
      });
      // ح-4: حمولة أوفلاين على وردية مغلقة/غائبة لا تُعاد إسنده
      // لوردية أخرى أبدًا — resolveOfflineShiftId يعيد معرّفها
      // الأصلي، والمعاملة ترفضه برسالة واضحة (خطأ دائم) فتبقى
      // الفاتورة معلقة لصاحبها بدل نسبتها لوردية/مالك غيرها.
      const openShiftNow = currentOpenShift();
      let resolvedShiftId = MatgarUtils.resolveOfflineShiftId(
        payload.shiftId, state.shifts, openShiftNow ? openShiftNow.id : null);
      // مزامنة المدير اليدوية الصريحة وحدها تضع فاتورة ورديتها
      // مغلقة/غائبة بلا وردية (لا وردية المدير المفتوحة ولا أي
      // وردية أخرى) مع بقاء النسبة لصاحبها الأصلي أسفل —
      // المدير يبيع بلا وردية أصلًا، والفاتورة لا تعلق.
      // دفعة ب (5): حالة الوردية تُقرأ طازجة من الخادم قبل
      // القرار — نسخة محلية قديمة كانت تُسقط وردية مفتوحة
      // فعلًا. فشل القراءة يبقي القرار المحلي لا يُسقط بصمت.
      if(adminManualSync && payload.shiftId){
        const freshStatus = await freshShiftStatus(payload.shiftId);
        const foundShift = (state.shifts || [])
          .find(item => String(item && item.id || '') === String(payload.shiftId));
        const status = freshStatus || (foundShift ? foundShift.status : null);
        if(!foundShift && !freshStatus || status !== 'open') resolvedShiftId = null;
      }
      const syncPayload = {
        ...payload,
        shiftId: resolvedShiftId,
        // م-9: النسبة الأصلية تبقى مع الفاتورة ولو زامَنها المدير؛
        // cashierId في الطلب/الفاتورة للمزامِن بقيد القواعد.
        ...(isOtherUser ? {
          originalCashierId: payload.cashierId || null,
          originalCashierName: payload.cashierName || ''
        } : {})
      };
      // 13: original مزروع في حمولة الطابور لا يمر بيد كاشير —
      // النسبة لغير المزامِن تُكتب هنا فقط في مزامنة مدير يدوية
      // لفاتورة غيره (isOtherUser لا يصل هنا إلا بها)، وما عداها
      // يُجرَّد فلا تُنسب فاتورة لزميل من حمولة محلية معدّلة.
      if(!isOtherUser){
        delete syncPayload.originalCashierId;
        delete syncPayload.originalCashierName;
      }
      try{
        const sale = await confirmSale({ fromOfflineQueue:true, silent:true, payload: syncPayload });
        if(!sale) throw new Error('offline-sale-not-completed');
        await window.MatgarOfflineQueue.remove(operation.clientOperationId);
        synced += 1;
        // فاتورة أوفلاين لم تصل المطبخ لحظة البيع: حالتها الآن new
        // فتظهر في KDS، وتُطبع تذكرتها هنا إن كان إعداد الطباعة
        // التلقائية مفعّلًا — حجب النافذة المنبثقة لا يكسر المزامنة.
        try{
          if((await ensurePrintModule(true)) && MatgarPrint.normalizeSettings(state.settings).printAutoKitchen) printKitchenTicket(sale);
        }catch(_printError){}
      }catch(error){
        // أخطاء دائمة (ومنها نفاد مخزون الخادم في processSaleRequest)
        // تُعلَّم فاشلة من أول مرة ولا تُعاد 5 مرات بلا داعٍ.
        const permanent = MatgarUtils.isPermanentSyncError(error && error.message);
        const exhausted = attempt >= 5;
        const retryDelay = Math.min(60000, 2000 * (2 ** Math.max(0, attempt - 1)));
        recordHealthError('مزامنة فاتورة دون اتصال', error);
        try{
          await window.MatgarOfflineQueue.update(operation.clientOperationId, {
            status: permanent || exhausted ? 'failed' : 'pending',
            lastError: error?.message || 'sync-failed',
            lastErrorAt: Date.now(),
            nextAttemptAt: permanent || exhausted ? 0 : Date.now() + retryDelay
          });
        }catch(updateError){
          // تعذر تسجيل الفشل محليًا: الفاتورة تبقى syncing وتُستعاد
          // بعد مهلة الركود، ولا يضيع خطأ المزامنة الأصلي ولا السلة.
          recordHealthError('تحديث حالة طابور المزامنة', updateError);
        }
        if(!navigator.onLine) break;
      }
      }catch(queueError){
        recordHealthError('تحديث حالة طابور المزامنة', queueError);
      }finally{
        setActiveOfflineOperationId(null);
        cart = originalCart;
        Object.entries(originalFields).forEach(([id, value]) => {
          const el = document.getElementById(id);
          if(el && value !== null) el.value = value;
        });
      }
    }
  }finally{
    setActiveOfflineOperationId(null);
    setOfflineSyncInProgress(false);
    scheduleRender();
    dispatchOfflineQueueChanged();
    scheduleOfflineRetry();
  }
  if(synced){ markCloudSyncSuccess(); recordHealthSuccess('مزامنة فاتورة دون اتصال'); }
  if(manual) toast(synced
    ? `تمت مزامنة ${synced} فاتورة بنجاح${skippedOtherUser ? ` — و${skippedOtherUser} فاتورة لمستخدم آخر بقيت لصاحبها أو للمدير` : ''}`
    : skippedOtherUser
      ? 'الفواتير المعلقة تخص مستخدمًا آخر — يدخل صاحبها أو يزامنها المدير يدويًا من حسابه'
      : 'لم تتم مزامنة أي فاتورة؛ راجع مركز المزامنة');
}

// نقطة دخول واحدة لكل مزامنة أوفلاين (بند 6، إصلاح C):
// الترتيب: (1) يدويًا فقط: إحياء الفاشلة بتصفير محاولاتها
// (م-9: الكاشير يحيي فاشله هو فقط، والمدير يحيي فاشل غيره
// أيضًا)؛ (2) مزامنة طابور البيع — الطابور الدائم الوحيد —
// عبر syncOfflineSales: كل فاتورة في معاملة خادم بمعرّف
// عمليتها فلا تكرار؛ (3) كتابات الحالة الناتجة عن إعادة
// التشغيل تمر بسلسلة الكتابة لكل مفتاح (saveChains) فلا تدهس
// الأحدث، وح-2 يمنع بيعًا حيًا أثناء المزامنة. القائمة dirty
// القديمة على storeData أُزيلت (docs/OFFLINE-SYNC.md) —
// كانت ميتة: لا شيء يملؤها في البناء المشحون.
async function syncAllOfflineQueues(manual = false){
  if(manual) await reviveFailedOfflineSales();
  // بند 8: دخول بجلسة أوفلاين — دور الخادم يُعاد التحقق منه
  // قبل أي إرسال؛ حساب موقوف/محذوف يوقف المزامنة برسالة،
  // ودور مختلف يُخفَّض في الذاكرة وتتم المزامنة. فشل القراءة
  // (شبكة) لا يمنع المزامنة.
  if(isOfflineSessionUser()){
    const revalidated = await revalidateOfflineSessionRole();
    if(!revalidated){
      if(manual) toast('هذا الحساب موقوف أو محذوف على الخادم — المزامنة متوقفة؛ راجع المدير');
      return;
    }
  }
  await syncOfflineSales(manual);
}

// ح-7: إعادة المحاولة اليدوية تصفّر attempts وإلا استبعدتها
// pending() (attempts>=5) فتبقى عالقة للأبد رغم الزر.
// م-9: الكاشير يحيي فاشله هو فقط؛ المدير يحيي فاشل غيره أيضًا
// لأن مزامنته اليدوية الصريحة هي مسار إكمالها.
async function reviveFailedOfflineSales(){
  if(!window.MatgarOfflineQueue){ toast('طابور المزامنة غير متاح في هذا المتصفح'); return false; }
  if(!navigator.onLine){ toast('لا يوجد اتصال بالإنترنت حاليًا'); return false; }
  let failed;
  try{ failed = (await window.MatgarOfflineQueue.list()).filter(item => item.status === 'failed'); }
  catch(error){ console.error('offline queue list failed', error); recordHealthError('قراءة طابور المزامنة', error); toast('تعذر قراءة الفواتير المعلقة'); return false; }
  const revive = failed.filter(item =>
    MatgarUtils.isAdminRole(currentUser?.role)
    || String(item.payload?.cashierId || '') === String(currentUser?.id || ''));
  await Promise.all(revive.map(item => window.MatgarOfflineQueue.update(item.clientOperationId, { status:'pending', attempts:0, lastError:null, nextAttemptAt:0 })));
  return true;
}

async function retryOfflineQueue(){
  await syncAllOfflineQueues(true);
}

// 4: إلغاء فاتورة أوفلاين فاشلة نهائيًا — كانت تمنع إغلاق
// ورديتها للأبد بلا أي مخرج. مسار آمن فقط: مدير (بأي صيغة
// دور قديمة) + سبب إجباري + تأكيد صريح + قيد تدقيق ناجح
// قبل الحذف من الطابور؛ فشل التدقيق/غياب الاتصال يوقف
// الإلغاء فلا يختفي مال بلا أثر. الكاشير صاحبها لا يلغيها
// بنفسه (إخفاء بيع)، والمنتظرة/الجارية لا تُلغى من هنا.
async function cancelFailedOfflineSale(clientOperationId){
  if(!window.MatgarOfflineQueue){ toast('طابور المزامنة غير متاح في هذا المتصفح'); return false; }
  if(!MatgarUtils.isAdminRole(currentUser?.role)){
    toast('إلغاء فاتورة فاشلة للمدير فقط — راجع المدير من مركز المزامنة');
    return false;
  }
  if(!navigator.onLine){
    toast('لا يوجد اتصال بالإنترنت — الإلغاء يحتاج تسجيل تدقيق على الخادم أولًا');
    return false;
  }
  let item = null;
  try{
    item = (await window.MatgarOfflineQueue.list())
      .find(record => String(record.clientOperationId) === String(clientOperationId)) || null;
  }catch(_error){ toast('تعذر قراءة الفواتير المعلقة'); return false; }
  if(!item){ toast('الفاتورة غير موجودة في الطابور الآن'); return false; }
  if(item.status !== 'failed'){
    toast('الإلغاء للفواتير الفاشلة نهائيًا فقط — المنتظرة تُزامَن أولًا');
    return false;
  }
  const payload = item.payload || {};
  const reasonRaw = await promptInApp('إلغاء فاتورة فاشلة',
    'سبب الإلغاء (إجباري، يُسجَّل في التدقيق):', 'متابعة');
  const reason = String(reasonRaw || '').trim().slice(0, 200);
  if(!reason){ toast('اكتب سبب الإلغاء أولًا — لا إلغاء بلا سبب'); return false; }
  const alreadySynced = (state.sales || [])
    .some(sale => sale.clientOperationId === item.clientOperationId);
  const confirmed = await confirmInApp('تأكيد إلغاء فاتورة فاشلة',
    `إلغاء فاتورة ${money(payload.total || 0)} لصاحبها ${payload.cashierName || 'غير معروف'} نهائيًا من الطابور؟\nسبب الفشل: ${item.lastError || 'غير معروف'}\n${alreadySynced
      ? 'الفاتورة موجودة أصلًا في المبيعات — هذا تنظيف لنسخة الطابور فقط.'
      : 'إن لم تكن وصلت الخادم فلن تُسجَّل مبيعاتها ولا مخزونها. جرّب المزامنة أولًا إن شككت.'}\nالسبب: ${reason}`,
    'إلغاء نهائي');
  if(!confirmed) return false;
  const audited = await MatgarUtils.withTimeout(logAudit(
    'إلغاء فاتورة أوفلاين فاشلة', 'offlineQueue', {
      clientOperationId: item.clientOperationId,
      total: Number(payload.total) || 0,
      cashierId: payload.cashierId || null,
      cashierName: payload.cashierName || '',
      shiftId: payload.shiftId || null,
      attempts: Number(item.attempts) || 0,
      lastError: item.lastError || null,
      alreadySynced,
      reason
    }), 15000, 'انتهت مهلة تسجيل التدقيق').catch(() => false);
  if(!audited){
    toast('تعذر تسجيل قيد التدقيق — لم تُلغَ الفاتورة؛ تحقق من الاتصال وحاول مرة أخرى');
    return false;
  }
  try{
    await window.MatgarOfflineQueue.remove(item.clientOperationId);
  }catch(_error){
    toast('سُجّل التدقيق لكن تعذر حذف الفاتورة من الطابور — أعد المحاولة');
    return false;
  }
  dispatchOfflineQueueChanged();
  toast('أُلغيت الفاتورة الفاشلة وسُجّل الإلغاء في التدقيق');
  return true;
}

async function openOfflineSalesViewer(){
  if(!window.MatgarOfflineQueue){ toast('طابور المزامنة غير متاح في هذا المتصفح'); return; }
  const items = await window.MatgarOfflineQueue.list();
  openModal(`
    <div class="modal-title">مركز المزامنة المحلية</div>
    <div class="muted" style="margin-bottom:12px;">المبيعات لا تخصم المخزون المشترك إلا بعد اعتمادها من الخادم. العمليات الفاشلة تظل محفوظة حتى تراجعها.</div>
    <div class="row" style="gap:8px;margin-bottom:12px;">
      <button class="btn btn-primary" id="syncOfflineNowBtn" data-i18n>مزامنة الآن</button>
      <span class="pill ${navigator.onLine ? 'pill-ok' : 'pill-warn'}">${navigator.onLine ? 'متصل' : 'بدون إنترنت'}</span>
    </div>
    <div class="stack">
      ${items.length ? items.map(item => `<div class="card" style="padding:10px;">
        <div class="row between"><b>${item.status === 'failed' ? 'فشل الترحيل' : 'بانتظار المزامنة'}</b><span class="muted">${fmtDateShort(item.createdAt)}</span></div>
        <div class="muted">${(item.payload?.items || []).length} صنف · ${money(item.payload?.total || 0)} · محلي: ${esc(item.clientOperationId.slice(0,8))}${item.payload?.cashierName ? ` · صاحبها: ${esc(item.payload.cashierName)}` : ''}</div>
        ${item.lastError ? `<div style="color:var(--danger);font-size:12px;margin-top:5px;">السبب: ${esc(item.lastError === 'insufficient-stock' ? 'المخزون غير كافٍ حاليًا' : item.lastError === 'الوردية المحددة ليست مفتوحة' ? 'وردية الفاتورة مغلقة — لن تُنسب لوردية أخرى؛ يزامنها المدير يدويًا أو تُراجع معه' : item.lastError === 'sync-attempts-exhausted' ? 'استنفدت محاولات المزامنة — «مزامنة الآن» تحييها من جديد' : item.lastError)}</div>` : ''}
        ${item.status === 'failed' && MatgarUtils.isAdminRole(currentUser?.role)
          ? `<div class="row" style="margin-top:8px;"><button class="btn btn-danger btn-sm" type="button" data-cancel-failed="${esc(item.clientOperationId)}">إلغاء نهائي بسبب وتدقيق</button></div>`
          : item.status === 'failed' ? '<div class="muted" style="margin-top:6px;">الإلغاء النهائي للمدير فقط بسبب وتدقيق.</div>' : ''}
      </div>`).join('') : '<div class="muted">لا توجد عمليات معلقة.</div>'}
    </div>
  `);
  document.getElementById('syncOfflineNowBtn')?.addEventListener('click', async () => {
    await retryOfflineQueue();
    openOfflineSalesViewer();
  });
  document.querySelectorAll('[data-cancel-failed]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if(btn.disabled) return;
      btn.disabled = true;
      await cancelFailedOfflineSale(btn.getAttribute('data-cancel-failed'));
      openOfflineSalesViewer();
    });
  });
}

window.addEventListener('matgar:sync-offline-queue', () => { syncOfflineSales(false); });
// بند 5 (إصلاح C): شريط الحالة الأحمر يفتح مركز المزامنة حيث
// إلغاء الفاشلة للمدير — بلا وحدة كاشير محمّلة لا شيء.
window.addEventListener('matgar:open-offline-sync-center', () => { openOfflineSalesViewer(); });
// فتح المنصة وفاتورة تنتظر استحقاقها: المؤقّت يُجدول من الآن
// لا من أول مزامنة (م-7).
scheduleOfflineRetry();
// بند 4 (إصلاح C): نوايا طباعة معلّقة من جلسة سابقة تظهر عند
// الفتح — بلا حاوية أو بلا وحدة طباعة لا شيء، وبلا رمي.
try{ renderPendingPrintSection(); }catch(_e){}
// المزامنة اليدوية من شريط الحالة: نفس مسار الإرسال لكن بنتيجة
// معلنة (toast)؛ إشعار الانتهاء يعيد زر الشريط لحالته، والنتيجة
// نفسها تظهر للمستخدم سواء نجحت أو فشلت.
window.addEventListener('matgar:manual-sync-request', async () => {
  try { await retryOfflineQueue(); }
  catch (error) { console.error('manual sync failed', error); }
  finally { window.dispatchEvent(new CustomEvent('matgar:manual-sync-done')); }
});
window.addEventListener('online', async () => {
  await syncAllOfflineQueues(false);
  if(storageMode === 'firebase') toast('تمت مزامنة البيانات المحلية مع السحابة ✅');
});
if(navigator.serviceWorker){
  navigator.serviceWorker.addEventListener('message', event => {
    if(event.data?.type === 'matgar-offline-sync') syncAllOfflineQueues(false);
  });
}

/* ===== الطباعة الحرارية =====
   الإيصال وتذكرة المطبخ يُنسَّقان في MatgarPrint بعرض الورق
   المضبوط (58/80مم) ويُطبعان من نافذة متصفح: حوار الطباعة يظهر
   والمستخدم يختار الطابعة — لا طباعة صامتة مضمونة من الويب. */
function openPrintDocument(html, blockedMessage){
  const popup = window.open('', '_blank', 'width=420,height=720');
  if(!popup){ if(blockedMessage) toast(blockedMessage); return false; }
  // خطوة 7 (بند 17): الطباعة من الفاتح لا سكربت مضمّن في المستند
  // (يرث CSP بلا unsafe-inline فيُحجب). تُضبط قبل الكتابة حتى لا
  // يفوت حدث التحميل.
  popup.onload = () => { popup.print(); };
  popup.onafterprint = () => { popup.close(); };
  popup.document.write(html);
  popup.document.close();
  return true;
}
// بند 4 (إصلاح C): نافذة محجوبة لا تفشل بصمت — النية تُحفظ
// في طابور الطباعة المعلّقة ويظهر زرها في شاشة الكاشير، مع
// رسالة تقول أين يطبعها الكاشير.
function queueBlockedPrint(sale, kind){
  let queuedIntent = null;
  try{
    queuedIntent = window.MatgarPrint
      ? MatgarPrint.queuePrintIntent(null, sale, kind) : null;
  }catch(_e){ queuedIntent = null; }
  if(queuedIntent){
    if(queuedIntent.droppedInvoiceNo !== undefined){
      toast('طابور الطباعة المعلّقة ممتلئ — سقط أقدم إيصال #' + queuedIntent.droppedInvoiceNo + '؛ اطبع المعلّقة أسفل شاشة الكاشير');
      renderPendingPrintSection();
      return true;
    }
    renderPendingPrintSection();
    toast(kind === 'kitchen'
      ? 'حُجبت نافذة طباعة تذكرة المطبخ — التذكرة محفوظة في «طباعة معلّقة» أسفل شاشة الكاشير'
      : 'حُجبت نافذة طباعة الإيصال — الإيصال محفوظ في «طباعة معلّقة» أسفل شاشة الكاشير');
  }else{
    toast('اسمح بالنوافذ المنبثقة لطباعة الفاتورة على الطابعة الحرارية');
  }
  // دفعة 3 (27): return !!queuedIntent لا queued — المعرّف
  // الثاني غير معرّف فيرمِ ReferenceError فيمنع تذكرة المطبخ.
  return !!queuedIntent;
}
// قسم «طباعة معلّقة» في شاشة الكاشير: نوايا محجوبة بلا طباعة.
// الزر ضغطة مستخدم مباشرة فلا حجب؛ نجاح الفتح يمسح النية،
// وحجبها يبقيها ورسالة صريحة. بلا وحدة طباعة محمّلة يُحمَّل
// صامتًا ثم يُرسم؛ وبلا حاوية (شاشة أخرى) لا شيء.
async function renderPendingPrintSection(){
  const wrap = document.getElementById('pendingPrintSection');
  if(!wrap) return;
  if(!window.MatgarPrint){
    const ok = await ensurePrintModule(true).catch(() => false);
    if(!ok || !window.MatgarPrint){ wrap.innerHTML = ''; return; }
  }
  let intents = [];
  try{ intents = window.MatgarPrint.listPrintIntents(null); }catch(_e){ intents = []; }
  if(!intents.length){ wrap.innerHTML = ''; return; }
  wrap.innerHTML = `
    <div class="card" style="margin:10px 0;padding:10px;border-color:var(--warn, #b7791f);">
      <div class="h2">🖨️ طباعة معلّقة (${intents.length})</div>
      <div class="muted" style="margin-bottom:8px;">حجب المتصفح طباعة ${intents.length === 1 ? 'هذا الإيصال' : 'هذه الإيصالات'} تلقائيًا — اضغط «اطبع» لطباعتها الآن.</div>
      ${intents.map(intent => `
        <div class="row between" style="gap:8px;margin-bottom:6px;">
          <span>${esc(intent.kind === 'kitchen' ? 'تذكرة مطبخ' : 'إيصال')} #${esc(intent.sale?.invoiceNo ?? '—')} · ${esc(fmtDateShort(intent.at))}</span>
          <span class="row" style="gap:6px;">
            <button class="btn btn-primary btn-sm" type="button" data-print-intent="${esc(intent.id)}">اطبع</button>
            <button class="btn btn-ghost btn-sm" type="button" data-dismiss-intent="${esc(intent.id)}" aria-label="تجاهل">✕</button>
          </span>
        </div>`).join('')}
    </div>`;
  wrap.querySelectorAll('[data-print-intent]').forEach(btn => {
    btn.addEventListener('click', () => printPendingIntent(btn.getAttribute('data-print-intent')));
  });
  wrap.querySelectorAll('[data-dismiss-intent]').forEach(btn => {
    btn.addEventListener('click', () => {
      try{ window.MatgarPrint.clearPrintIntent(null, btn.getAttribute('data-dismiss-intent')); }catch(_e){}
      renderPendingPrintSection();
    });
  });
}
async function printPendingIntent(id){
  if(!(await ensurePrintModule())) return;
  let intent = null;
  try{ intent = (window.MatgarPrint.listPrintIntents(null) || []).find(item => item.id === String(id)) || null; }
  catch(_e){ intent = null; }
  if(!intent){ renderPendingPrintSection(); return; }
  const doc = intent.kind === 'kitchen'
    ? window.MatgarPrint.kitchenDocument(intent.sale, printOptions())
    : window.MatgarPrint.receiptDocument(intent.sale, printOptions());
  const opened = openPrintDocument(doc, 'اسمح بالنوافذ المنبثقة لطباعة الفاتورة على الطابعة الحرارية');
  if(opened){
    try{ window.MatgarPrint.clearPrintIntent(null, id); }catch(_e){}
    renderPendingPrintSection();
  }
}
function printOptions(){
  return {
    settings: state.settings,
    storeName: state.settings.storeName || 'مطعم وكافيه العشري',
    currency: state.settings.currency || 'ج.م',
    logoSrc: safeLogoSrc() || new URL('icon-192.png', window.location.href).href  };
}
// مكوّن الطباعة يُحمّل عند الطلب لا عند الفتح البارد (16KB):
// أول طباعة تحمّله، وبعدها يبقى محمّلًا. الفشل برسالة صريحة إلا في
// مسار المزامنة الصامت (silent) حيث حجب النافذة لا يكسر المزامنة.
function ensurePrintModule(silent){
  if(window.MatgarPrint) return Promise.resolve(true);
  return window.MatgarUtils.loadScriptOnce('src/thermal-print.js').then(() => {
    if(window.MatgarPrint) return true;
    if(!silent) toast('تعذر تحميل مكوّن الطباعة — تحقق من الاتصال وحاول مرة أخرى');
    return false;
  }).catch(() => {
    if(!silent) toast('تعذر تحميل مكوّن الطباعة — تحقق من الاتصال وحاول مرة أخرى');
    return false;
  });
}
function doPrintSale(sale){
  if(!window.MatgarPrint){ ensurePrintModule().then(ok => { if(ok) doPrintSale(sale); }); return; }
  const opened = openPrintDocument(
    MatgarPrint.receiptDocument(sale, printOptions()),
    ''
  );
  if(!opened) queueBlockedPrint(sale, 'receipt');
}
// معاينة قبل طباعة أي فاتورة — يدوية كانت أو تلقائية بعد البيع:
// الكاشير يرى الفاتورة كما ستُطبع (أصناف وكميات وأسعار وإجمالي
// وتاريخ) ويؤكد «اطبع» أو يلغي، فلا ورق يضيع على فاتورة خاطئة.
function printSale(sale){
  if(!sale || typeof sale !== 'object'){ toast('لا توجد فاتورة للطباعة'); return; }
  const preview = MatgarUtils.receiptPreviewData(sale);
  openModal(`
    <div class="modal-title">معاينة الفاتورة قبل الطباعة</div>
    ${preview.empty
      ? '<div class="card" style="padding:14px;text-align:center;"><b>الفاتورة بلا بيانات</b><div class="muted" style="margin-top:4px;">لا أصناف ولا إجمالي في هذه الفاتورة — لا يمكن طباعتها.</div></div>'
      : receiptCardHtml(sale)}
    <div class="row" style="margin-top:12px;flex-wrap:wrap;">
      ${preview.empty ? '' : '<button class="btn btn-primary" id="confirmPrintBtn" style="flex:1;">🖨️ اطبع</button>'}
      <button class="btn btn-outline" data-close style="flex:1;" data-i18n>إلغاء</button>
    </div>
  `);
  document.getElementById('confirmPrintBtn')?.addEventListener('click', () => { doPrintSale(sale); closeModal(); });
}
function printKitchenTicket(sale){
  if(!window.MatgarPrint){ ensurePrintModule().then(ok => { if(ok) printKitchenTicket(sale); }); return; }
  const opened = openPrintDocument(
    MatgarPrint.kitchenDocument(sale, printOptions()),
    ''
  );
  if(!opened) queueBlockedPrint(sale, 'kitchen');
}
// طباعة تلقائية حسب إعدادات المدير: إيصال بعد البيع، وتذكرة مطبخ
// عند إرسال الطلب (لحظة البيع نفسها). الإيصال التلقائي يطبع
// مباشرة من نافذة الطباعة بلا معاينة وسيطة — المعاينة قبل الطباعة
// لزر «طباعة الإيصال» اليدوي فقط، حتى لا يضيع ورق على فاتورة خاطئة.
// كانت الطباعة التلقائية تستدعي printSale فتفتح المعاينة وتنتظر
// ضغطة «اطبع»، فلم تكن تلقائية أصلًا، وكانت تستبدل نافذة نجاح البيع.
// نافذتان (إيصال + تذكرة) قد يحجب المتصفح ثانيتهما — يُعلَن ذلك
// في الإعدادات، والزر اليدوي متاح دائمًا.
async function autoPrintAfterSale(sale){
  if(!(await ensurePrintModule())) return;
  const cfg = MatgarPrint.normalizeSettings(state.settings);
  if(cfg.printAutoReceipt) doPrintSale(sale);
  if(cfg.printAutoKitchen) printKitchenTicket(sale);
}

// بطاقة الإيصال كما ستُطبع: مصدر واحد لنافذة نجاح البيع ولمعاينة
// ما قبل الطباعة — حتى لا تختلف المعاينة عن المطبوع. سطور بلا
// أصناف تُعرض فارغة (لا تعطيل)؛ الفاتورة الفارغة تمامًا يمنعها
// باب المعاينة قبل الوصول هنا.
function receiptCardHtml(sale){
  const items = Array.isArray(sale.items) ? sale.items : [];
  return `<div class="receipt card">
      <div style="text-align:center; margin-bottom:6px;"><img src="${esc(safeLogoSrc() || 'icon-192.png')}" alt="شعار المتجر" style="max-height:56px; max-width:100%;object-fit:contain;"></div>
      <div class="row between"><b>${esc(state.settings.storeName)}</b><span class="muted">${fmtDateShort(sale.date)}</span></div>
      <div class="muted" style="margin-bottom:2px;">فاتورة رقم #${esc(sale.invoiceNo)} · الكاشير: ${esc(sale.cashierName || '—')}</div>
      <hr class="line">
      ${items.map(i => `
        <div class="rline"><span>${esc(saleItemLabel(i))} × ${esc(i.qty)}</span><span class="num">${money(saleLineTotal(i))}</span></div>
      `).join('')}
      <hr class="line">
      <div class="rline"><span>الإجمالي الفرعي</span><span class="num">${money(sale.subtotal)}</span></div>
      ${sale.discount ? `<div class="rline"><span>الخصم</span><span class="num">-${money(sale.discount)}</span></div>` : ''}
      ${receiptTotalsLines(sale, 'rline')}
      ${sale.tax ? `<div class="rline"><span>الضريبة</span><span class="num">${money(sale.tax)}</span></div>` : ''}
      <div class="rline tot"><span>الإجمالي</span><span class="num">${money(sale.total)}</span></div>
      ${receiptCustomerLines(sale, 'rline')}
      ${receiptPaymentLines(sale, 'rline')}
    </div>`;
}

function showReceipt(sale){
  openModal(`
    <div class="modal-title">تمت عملية البيع بنجاح ✅</div>
    ${receiptCardHtml(sale)}
    <div class="row" style="margin-top:12px;flex-wrap:wrap;">
      <button class="btn btn-outline" id="printReceiptBtn" style="flex:1;">🖨️ طباعة الإيصال</button>
      <button class="btn btn-outline" id="printKitchenBtn" style="flex:1;">🖨️ تذكرة المطبخ</button>
      <button class="btn btn-primary" data-close style="flex:1;">تم</button>
    </div>
  `);
  document.getElementById('printReceiptBtn').addEventListener('click', () => printSale(sale));
  document.getElementById('printKitchenBtn').addEventListener('click', () => printKitchenTicket(sale));
}

export function setModalCloseOverride(fn){ modalCloseOverride = fn; }
export { cart, toast, openModal, closeModal, renderPosSectionTabs, renderPosChips, renderPosList, renderCart, renderParkedSection, resumeParkedInvoice, printSale, printKitchenTicket, openBarcodeScanner, barcodeSuccessFeedback, openOfflineSalesViewer, retryOfflineQueue, cancelFailedOfflineSale, posFilterCat, posRenderLimit, posMenuSection, cartTotal, confirmSale, restoreRestaurantOrder, syncOfflineSales, receiptCustomerLines, receiptTotalsLines };
