import { state, save, currentUser, db, debounce, money, esc, fmtDateShort, safeLogoSrc, saleItemName, saleItemPrice, saleItemLabel, findProduct, activeProducts, searchProducts, scheduleRender, logAudit, uid, createClientOperationId, requireCloudForSensitiveWrite, syncDirtyLocalData, dispatchOfflineQueueChanged, markCloudSyncSuccess, recordHealthError, updateShiftBadge, currentOpenShift, COLLECTIONS_BACKEND_ENABLED, storageMode, saleInProgress, offlineSyncInProgress, activeOfflineOperationId, applyPlatformLanguage, setSaleInProgress, setOfflineSyncInProgress, setActiveOfflineOperationId } from './app.js';
/* ---------------- cart state (in-memory only) ---------------- */
let cart = []; // {productId, name, price, buyPrice, qty, discount} — discount = خصم مبلغ ثابت على السطر كله
export function setCart(value){ cart = value; }
let restaurantOrder = { orderType:'dine_in', reference:'', note:'' };
function readRestaurantOrder(){
  return {
    orderType: document.getElementById('payOrderType')?.value || document.getElementById('orderType')?.value || restaurantOrder.orderType || 'dine_in',
    reference: document.getElementById('payOrderReference')?.value.trim() || document.getElementById('orderReference')?.value.trim() || '',
    note: document.getElementById('payOrderNote')?.value.trim() || document.getElementById('orderNote')?.value.trim() || ''
  };
}
function restoreRestaurantOrder(meta){
  restaurantOrder = Object.assign({orderType:'dine_in', reference:'', note:''}, meta || {});
  const type = document.getElementById('orderType');
  const ref = document.getElementById('orderReference');
  const note = document.getElementById('orderNote');
  if(type) type.value = restaurantOrder.orderType;
  if(ref) ref.value = restaurantOrder.reference;
  if(note) note.value = restaurantOrder.note;
}
let cartRenderFrame = null;
function scheduleCartRender(){
  if(cartRenderFrame !== null) return;
  const run = () => { cartRenderFrame = null; renderCart(); };
  cartRenderFrame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(run) : setTimeout(run, 16);
}
function cartLineKey(c){ return String(c.lineKey || c.productId); }
function addConfiguredLine(p, options){
  const size = options?.size || null;
  const modifiers = Array.isArray(options?.modifiers) ? options.modifiers : [];
  const extra = modifiers.reduce((sum, item) => sum + Number(item.price || 0), 0);
  const price = Math.max(0, Number(size?.price ?? p.sellPrice ?? 0) + extra);
  const suffix = [size?.name, modifiers.map(m => m.name).join(' + ')].filter(Boolean).join(' · ');
  const lineKey = `${p.id}::${size?.name || ''}::${modifiers.map(m => m.name).join('|')}`;
  const line = cart.find(c => cartLineKey(c) === lineKey);
  const already = cart.filter(c => String(c.productId) === String(p.id))
    .reduce((sum, c) => sum + Number(c.qty || 0), 0);
  if(already + 1 > p.qty){ toast('الكمية المتاحة في المخزون: ' + p.qty); return; }
  if(line) line.qty += 1;
  else cart.push({ productId:p.id, lineKey, name: suffix ? `${p.name} · ${suffix}` : p.name, baseName:p.name, price, buyPrice:p.buyPrice, qty:1, discount:0, size:size?.name || '', modifiers:modifiers.map(m => ({name:m.name, price:Number(m.price||0)})) });
  scheduleCartRender();
}
function openMenuOptions(p){
  const sizes = Array.isArray(p.sizes) ? p.sizes : [];
  const modifiers = Array.isArray(p.modifiers) ? p.modifiers : [];
  openModal(`
    <div class="modal-title">تخصيص الطلب · ${esc(p.name)}</div>
    ${sizes.length ? `<div class="field"><label>اختيار الحجم</label><div class="menu-option-list">${sizes.map((s,i)=>`<label class="menu-option"><input type="radio" name="menuSize" value="${i}" ${i===0?'checked':''}><span>${esc(s.name)} <b>${money(s.price)}</b></span></label>`).join('')}</div></div>` : ''}
    ${modifiers.length ? `<div class="field"><label>الإضافات</label><div class="menu-option-list">${modifiers.map((m,i)=>`<label class="menu-option"><input type="checkbox" name="menuModifier" value="${i}"><span>${esc(m.name)} <b>+ ${money(m.price||0)}</b></span></label>`).join('')}</div></div>` : ''}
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
  if(p.qty <= 0){ toast('هذا الصنف غير متوفر بالمخزون'); return; }
  if((p.sizes?.length || p.modifiers?.length)) return openMenuOptions(p);
  addConfiguredLine(p, {});
}
function changeCartQty(lineKey, delta){
  let line = cart.find(c => cartLineKey(c) === String(lineKey));
  if(!line && cart.some(c => c.productId === String(lineKey))) line = cart.find(c => c.productId === String(lineKey));
  if(!line) return;
  const p = findProduct(line.productId);
  const next = line.qty + delta;
  if(next <= 0){ cart = cart.filter(c => cartLineKey(c) !== String(lineKey)); scheduleCartRender(); return; }
  const otherQty = cart.filter(c => c !== line && String(c.productId) === String(line.productId))
    .reduce((sum, c) => sum + Number(c.qty || 0), 0);
  if(p && otherQty + next > p.qty){ toast('الكمية المتاحة في المخزون: ' + p.qty); return; }
  line.qty = next;
  scheduleCartRender();
}
function setLineDiscount(lineKey, value){
  const line = cart.find(c => cartLineKey(c) === String(lineKey));
  if(!line) return;
  if(currentUser?.role !== 'admin' && Number(value) > 0){ toast('الخصم يحتاج صلاحية المدير'); line.discount = 0; return; }
  const maxD = line.price * line.qty;
  line.discount = Math.max(0, Math.min(parseFloat(value) || 0, maxD));
}
function removeCartLine(lineKey){
  cart = cart.filter(c => cartLineKey(c) !== String(lineKey));
  scheduleCartRender();
}
function lineTotal(c){ return Math.max(0, c.price*c.qty - (c.discount||0)); }
// إجمالي سطر فاتورة محفوظة بعد خصم السطر نفسه (سعر الوحدة قد يكون في
// price أو unitPrice للفواتير القديمة). سطور الإيصال كانت تعرض
// السعر × الكمية وتتجاهل خصم السطر فلا تجمع للإجمالي.
function saleLineTotal(i){ return Math.max(0, saleItemPrice(i) * Number(i.qty || 0) - Number(i.discount ?? i.lineDiscount ?? 0)); }
function cartTotal(){ return cart.reduce((s,c) => s + lineTotal(c), 0); }

/* ---------------- toast ---------------- */
let toastTimer;
function toast(msg){
  let el = document.getElementById('toastEl');
  if(!el){
    el = document.createElement('div');
    el.id = 'toastEl';
    el.style.cssText = 'position:fixed;bottom:135px;right:50%;transform:translateX(50%);background:var(--ink);color:var(--bg);padding:10px 18px;border-radius:99px;font-size:13px;font-weight:500;z-index:80;max-width:88%;text-align:center;box-shadow:var(--shadow-lg);animation:toastIn .22s cubic-bezier(.2,.8,.2,1);';
    document.body.appendChild(el);
  }
  el.style.animation = 'none'; void el.offsetWidth; el.style.animation = 'toastIn .22s cubic-bezier(.2,.8,.2,1)';
  el.textContent = msg;
  el.style.display = 'block';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(()=> el.style.display='none', 2200);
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
function openModal(html){
  modalCloseOverride = null;
  modalBody.innerHTML = '<button class="modal-close" data-close>✕</button>' + html;
  modalBack.classList.add('open');
  if(typeof applyPlatformLanguage === 'function') applyPlatformLanguage();
}
function closeModal(){
  if(typeof stopBarcodeScan === 'function') stopBarcodeScan();
  if(modalCloseOverride){ const fn = modalCloseOverride; modalCloseOverride = null; fn(); return; }
  modalBack.classList.remove('open'); modalBody.innerHTML='';
}
modalBack.addEventListener('click', (e) => {
  if(e.target === modalBack || e.target.hasAttribute('data-close')) closeModal();
});

/* ================= RENDER: CASHIER ================= */
let posFilterCat = 'الكل';
let posSearchTerm = '';
let posRenderLimit = 60;

function renderPosChips(){
  // الفئات مشتقة من المنتجات الموجودة فعلًا (بعدّاداتها) بدل قائمة الفئات
  // المحفوظة، حتى لا تظهر فئة فارغة ولا يختفي صنف بلا فئة مسجلة.
  // كان هذا المنطق في category-filter-patch.js عبر MatgarUI المكسورة
  // (تعيين لمتغير مستورد يرمي TypeError في ESM) — دُمج هنا مباشرة.
  const counts = new Map();
  activeProducts().forEach(p => {
    const category = String(p.category || 'عام').trim() || 'عام';
    counts.set(category, (counts.get(category) || 0) + 1);
  });
  const categories = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0], 'ar'));
  if(posFilterCat !== 'الكل' && !counts.has(posFilterCat)) posFilterCat = 'الكل';
  const total = activeProducts().length;
  document.getElementById('posChips').innerHTML = [
    `<div class="chip ${posFilterCat==='الكل'?'active':''}" data-cat="الكل">الكل <span>${total}</span></div>`,
    ...categories.map(([name, count]) =>
      `<div class="chip ${name===posFilterCat?'active':''}" data-cat="${esc(name)}">${esc(name)} <span>${count}</span></div>`)
  ].join('');
}

function renderPosList(){
  const term = posSearchTerm.trim().toLowerCase();
  let list = (term ? searchProducts(term) : activeProducts()).filter(p => posFilterCat === 'الكل' || p.category === posFilterCat);
  const wrap = document.getElementById('posList');
  const moreWrap = document.getElementById('posLoadMoreWrap');
  if(list.length === 0){
    wrap.innerHTML = '<div class="empty">لا توجد منتجات مطابقة. أضف منتجات من تبويب "المنيو".</div>';
    moreWrap.innerHTML = '';
    return;
  }
  const shown = list.slice(0, posRenderLimit);
  wrap.innerHTML = shown.map(p => {
    const qty = Number(p.qty || 0);
    const low = qty <= Number(p.minQty || 0);
    const initial = esc(String(p.name || 'م').trim().charAt(0) || 'م');
    return `
      <button class="product-tile ${qty <= 0 ? 'is-empty' : ''}" data-add="${p.id}" type="button" aria-label="إضافة ${esc(p.name)} إلى السلة">
        <span class="product-tile-head">
          <span class="product-avatar">${initial}</span>
          <span class="product-category">${esc(p.category || 'عام')}</span>
        </span>
        <span class="product-tile-name">${esc(p.name)}</span>
        <span class="menu-meta">${p.type==='drink' ? '<span class="menu-badge">مشروب</span>' : p.type==='dessert' ? '<span class="menu-badge">حلوى</span>' : '<span class="menu-badge">وجبة</span>'}${p.sizes?.length ? `<span class="menu-badge">${p.sizes.length} أحجام</span>` : ''}${p.modifiers?.length ? `<span class="menu-badge">${p.modifiers.length} إضافات</span>` : ''}${p.preparationTime ? `<span class="menu-badge">${p.preparationTime} د</span>` : ''}</span>
        <span class="product-tile-footer">
          <span class="product-stock ${low ? 'is-low' : ''}">${qty > 0 ? `متاح ${qty} ${esc(p.unit || '')}` : 'نفد المخزون'}</span>
          <strong class="product-price num">${money(p.sellPrice)}</strong>
        </span>
      </button>
    `;
  }).join('');
  if(list.length > shown.length){
    moreWrap.innerHTML = `<button class="btn btn-ghost btn-block" id="posLoadMoreBtn" style="margin-top:6px;">عرض المزيد (متبقي ${list.length - shown.length})</button>`;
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
  if(cart.length === 0){ wrap.innerHTML = ''; return; }
  wrap.innerHTML = `
    <div class="card cart-card" style="margin-top:12px; margin-bottom:80px;">
      <div class="h2">السلة (${cart.length} صنف)</div>
      ${cart.map(c => `
        <div class="cart-line">
          <div class="cname">${esc(c.name)}</div>
          <div class="stepper">
            <button data-dec="${esc(cartLineKey(c))}">−</button>
            <span class="qty num">${c.qty}</span>
            <button data-inc="${esc(cartLineKey(c))}">+</button>
          </div>
          <input type="number" inputmode="decimal" class="line-discount" data-line-discount="${esc(cartLineKey(c))}" value="${c.discount||0}" title="خصم الصنف" style="width:56px; font-size:12px;">
          <div class="cline-total num">${money(lineTotal(c))}</div>
          <button class="rm" data-rm="${esc(cartLineKey(c))}">✕</button>
        </div>
      `).join('')}
    </div>
  `;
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
  if(state.parked.filter(o => o.deleted !== true).length === 0){ wrap.innerHTML = ''; return; }
  wrap.innerHTML = `
    <div class="card" style="margin-bottom:10px;">
      <div class="h2">فواتير معلّقة (${state.parked.filter(o => o.deleted !== true).length})</div>
      ${state.parked.filter(o => o.deleted !== true).map(o => `
        <div class="row between" style="padding:6px 0; border-bottom:1px solid var(--line-soft);">
          <div>
            <div style="font-weight:700; font-size:13.5px;">${esc(o.name)}</div>
            <div class="muted">${o.items.length} صنف · ${money(o.items.reduce((s,i)=>s+i.price*i.qty,0))} · ${fmtDateShort(o.date)}</div>
          </div>
          <div class="row">
            <button class="btn btn-primary btn-sm" data-resume="${o.id}">استرجاع</button>
            <button class="btn btn-danger btn-sm" data-dropparked="${o.id}">حذف</button>
          </div>
        </div>
      `).join('')}
    </div>
  `;
}
document.getElementById('parkedSection').addEventListener('click', async e => {
  const resume = e.target.closest('[data-resume]');
  const drop = e.target.closest('[data-dropparked]');
  if(resume){
    const id = resume.getAttribute('data-resume');
    const order = state.parked.find(o => o.id === id);
    if(!order) return;
    if(cart.length && !confirm('في سلة حالية مفتوحة، هل تريد استبدالها بالفاتورة المعلّقة؟')) return;
    const shortages = order.items
      .map(i => ({ i, p: findProduct(i.productId) }))
      .filter(({i, p}) => !p || (p.qty||0) < i.qty)
      .map(({i, p}) => `${i.name} (متاح دلوقتي: ${p ? p.qty : 0}، كان محجوز: ${i.qty})`);
    if(shortages.length){
      toast('تنبيه: الكمية المتاحة قلّت لبعض الأصناف من ساعة ما اتعلّقت الفاتورة — راجع السلة قبل الدفع');
    }
    const previousCart = cart;
    cart = order.items.map(i => ({...i}));
    restoreRestaurantOrder(order.restaurantOrder);
    order.deleted = true;
    if(!await save('parked')){
      order.deleted = false;
      cart = previousCart;
      toast('تعذر استرجاع الفاتورة المعلّقة — لم تُمس السلة الحالية');
      return;
    }
    window.dispatchEvent(new CustomEvent('parked-invoices-changed'));
    renderParkedSection(); renderCart();
  }
  if(drop){
    if(!confirm('حذف هذه الفاتورة المعلّقة نهائيًا؟')) return;
    const order = state.parked.find(o => o.id === drop.getAttribute('data-dropparked'));
    if(order) order.deleted = true;
    if(order && !await save('parked')){
      order.deleted = false;
      toast('تعذر حذف الفاتورة المعلّقة');
      return;
    }
    window.dispatchEvent(new CustomEvent('parked-invoices-changed'));
    renderParkedSection();
  }
});
document.getElementById('holdBtn').addEventListener('click', async () => {
  if(cart.length === 0) return;
  const name = prompt('اسم أو ملاحظة للفاتورة المعلّقة (مثال: طاولة 3 أو اسم العميل):', '');
  if(name === null) return;
  const parkedOrder = { id: uid(), date: Date.now(), name: name.trim() || 'طلب معلّق', items: cart.map(c => ({...c})), restaurantOrder: readRestaurantOrder(), deleted: false, createdById: currentUser?.id || '', createdByName: currentUser?.name || '' };
  state.parked.push(parkedOrder);
  if(!await save('parked')){
    state.parked = state.parked.filter(item => item.id !== parkedOrder.id);
    toast('تعذر تعليق الفاتورة — السلة كما هي');
    return;
  }
  window.dispatchEvent(new CustomEvent('parked-invoices-changed'));
  cart = [];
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
document.addEventListener('keydown', e => {
  if(!currentUser) return;
  if(e.key === 'F2' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')){ e.preventDefault(); document.getElementById('posSearch')?.focus(); document.getElementById('posSearch')?.select(); return; }
  if(e.key === 'F4'){ e.preventDefault(); document.getElementById('scanBarcodeBtn')?.click(); return; }
  if(e.key === 'Escape' && document.getElementById('modalBack').classList.contains('open')){ closeModal(); return; }
  if(e.ctrlKey && e.key === 'Enter' && document.getElementById('confirmSaleBtn')){ e.preventDefault(); confirmSale(); }
});
document.getElementById('posSearch').addEventListener('keydown', e => {
  if(e.key !== 'Enter') return;
  const term = posSearchTerm.trim();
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

function renderPayModal(){
  const subtotal = cartTotal();
  openModal(`
    <div class="modal-title">إتمام عملية البيع</div>
    <div class="card" style="margin-bottom:12px;">
      ${cart.map(c => `
        <div class="cart-line">
          <div class="cname">${esc(c.name)}</div>
          <div class="stepper">
            <button data-dec="${esc(cartLineKey(c))}">−</button>
            <span class="qty num">${c.qty}</span>
            <button data-inc="${esc(cartLineKey(c))}">+</button>
          </div>
          <div class="cline-total num">${money(lineTotal(c))}</div>
          <button class="rm" data-rm="${esc(cartLineKey(c))}">✕</button>
        </div>
      `).join('')}
    </div>
    <div class="field" style="margin-bottom:10px;">
      <div class="muted" style="font-size:12px;">خصومات الأصناف الفردية معمولة من شاشة السلة قبل الدفع، ومحسوبة تلقائيًا في الإجمالي الفرعي هنا.</div>
    </div>
    <div class="field-row">
      <div class="field"><label>الخصم (مبلغ)</label><input type="number" inputmode="decimal" id="discountInput" value="0"></div>
      <div class="field"><label>طريقة الدفع</label>
        <select id="paymentMethod">
          <option value="نقدي">نقدي</option>
          <option value="بطاقة">بطاقة</option>
          <option value="محفظة">محفظة إلكترونية</option>
        </select>
      </div>
    </div>
    <div class="field-row">
      <div class="field"><label>نوع الطلب</label><select id="payOrderType"><option value="dine_in">داخل المطعم</option><option value="takeaway">سفري</option><option value="delivery">دليفري</option><option value="pickup">استلام من الفرع</option></select></div>
      <div class="field"><label>الطاولة / العميل</label><input id="payOrderReference" value="${esc(readRestaurantOrder().reference)}"></div>
    </div>
    <div class="field"><label>ملاحظات الطلب</label><input id="payOrderNote" value="${esc(readRestaurantOrder().note)}"></div>
    <div class="receipt card" style="margin-bottom:10px;">
      <div class="rline"><span>الإجمالي الفرعي</span><span class="num" id="sumSubtotal">${money(subtotal)}</span></div>
      <div class="rline"><span>الخصم</span><span class="num" id="sumDiscount">${money(0)}</span></div>
      <div class="rline"><span>الضريبة (${state.settings.taxRate||0}%)</span><span class="num" id="sumTax">${money(0)}</span></div>
      <div class="rline tot"><span>الإجمالي المطلوب</span><span class="num" id="sumTotal">${money(subtotal)}</span></div>
    </div>
    <div class="field">
      <label>المبلغ المستلم من العميل</label>
      <input type="number" inputmode="decimal" id="cashReceived" placeholder="0.00">
    </div>
    <div class="field" id="walletBalanceField" style="display:none;">
      <label>الرصيد المتاح في المحفظة</label>
      <input type="number" inputmode="decimal" id="walletBalance" placeholder="0.00">
    </div>
    <div class="field">
      <label>الباقي للعميل</label>
      <input id="changeDue" value="${money(0)}" disabled>
    </div>
    <button class="btn btn-primary btn-block" id="confirmSaleBtn">تأكيد البيع وطباعة الفاتورة</button>
  `);
  document.getElementById('payOrderType').value = readRestaurantOrder().orderType;
      function recalc(){
      const payment = MatgarSales.calculateSale({
        lines: cart,
        discount: document.getElementById('discountInput').value,
        taxRate: state.settings.taxRate || 0,
        paymentMethod: document.getElementById('paymentMethod').value,
        received: document.getElementById('cashReceived').value,
        walletBalance: document.getElementById('walletBalance')?.value
      });
        document.getElementById('sumDiscount').textContent = money(payment.discount);
        document.getElementById('sumTax').textContent = money(payment.tax);
        document.getElementById('sumTotal').textContent = money(payment.total);
        document.getElementById('changeDue').value = money(payment.change);
        return payment;
  }
  document.getElementById('discountInput').addEventListener('input', recalc);
  document.getElementById('cashReceived').addEventListener('input', recalc);
  document.getElementById('walletBalance').addEventListener('input', recalc);
  document.getElementById('paymentMethod').addEventListener('change', () => {
    const isWallet = document.getElementById('paymentMethod').value === 'محفظة';
    document.getElementById('walletBalanceField').style.display = isWallet ? 'block' : 'none';
    recalc();
  });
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
  document.getElementById('payBtn').click();
}

let pendingOnlineSaleOperation = null;
function onlineSaleOperationId(payment, shiftId){
  const fingerprint = JSON.stringify({
    userId: currentUser?.id || '',
    shiftId: shiftId || null,
    items: cart.map(line => [line.productId, line.qty, line.price, line.size || '', (line.modifiers || []).map(m => m.name), line.discount || 0]),
    discount: payment.discount,
    total: payment.total,
    paymentMethod: payment.paymentMethod,
    received: payment.received,
    restaurantOrder
  });
  if(!pendingOnlineSaleOperation || pendingOnlineSaleOperation.fingerprint !== fingerprint){
    pendingOnlineSaleOperation = { fingerprint, id: createClientOperationId() };
  }
  return pendingOnlineSaleOperation.id;
}
async function confirmSaleViaCollections(payment, shiftId, payload){
  const operationId = activeOfflineOperationId || onlineSaleOperationId(payment, shiftId);
  const offlineSnapshot = payload ? {
    soldAtMs: Number(payload.soldAtMs || payload.createdAt || Date.now()),
    taxRate: Number(payload.taxRate ?? state.settings.taxRate ?? 0),
    items: cart.map(line => ({
      productId: line.productId,
      qty: line.qty,
      unitPrice: Number(line.price || 0)
    }))
  } : null;
  const requestId = await MatgarCollections.createSaleRequest({
    cashierId: currentUser.id,
    cashierName: currentUser.name,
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
    received: payment.received,
    walletBalance: payment.walletBalance,
    restaurantOrder: restaurantOrder,
    offlineSnapshot,
    clientOperationId: operationId
  }, operationId);
  const result = await MatgarCollections.processSaleRequest(requestId);
  if(!activeOfflineOperationId) pendingOnlineSaleOperation = null;
  return result;
}

async function confirmSale(options = {}){
  const fromOfflineQueue = options.fromOfflineQueue === true;
  const silent = options.silent === true;
  const saleShiftId = fromOfflineQueue ? (options.payload?.shiftId || null) : (currentOpenShift()?.id || null);
  const orderMeta = fromOfflineQueue ? Object.assign({orderType:'dine_in', reference:'', note:''}, options.payload?.restaurantOrder || {}) : readRestaurantOrder();
  restaurantOrder = orderMeta;
  if(cart.length === 0 || saleInProgress) return null;
  if(currentUser?.role !== 'admin' && !saleShiftId){
    toast('افتح وردية أولًا قبل البيع');
    return null;
  }
  const earlyConfirmBtn = document.getElementById('confirmSaleBtn');
  setSaleInProgress(true);
  if(earlyConfirmBtn){ earlyConfirmBtn.disabled = true; earlyConfirmBtn.textContent = 'جاري الحفظ...'; }
  if(!fromOfflineQueue && !navigator.onLine){
    try{
    if(!window.MatgarOfflineQueue){ toast('التخزين المحلي غير متاح؛ لم يتم حفظ البيع'); return null; }
    const paymentMethod = document.getElementById('paymentMethod').value;
    const received = parseFloat(document.getElementById('cashReceived').value) || 0;
    const walletBalance = parseFloat(document.getElementById('walletBalance')?.value) || 0;
    const cartLines = cart.map(c => ({...c}));
    const payment = MatgarSales.calculateSale({
      lines: cartLines,
      discount: document.getElementById('discountInput').value,
      taxRate: state.settings.taxRate || 0,
      paymentMethod,
      received,
      walletBalance
    });
    MatgarSales.validatePayment(payment);
    if(currentUser?.role !== 'admin' && (payment.discount > 0 || cartLines.some(line => Number(line.discount || 0) > 0))){
      toast('الخصم يحتاج صلاحية المدير');
      return null;
    }
    const clientOperationId = createClientOperationId();
    await window.MatgarOfflineQueue.enqueue({
      clientOperationId,
      cashierId: currentUser?.id || null,
      cashierName: currentUser?.name || '',
      items: cartLines,
      subtotal: payment.subtotal,
      discount: payment.discount,
      tax: payment.tax,
      total: payment.total,
      paymentMethod,
      received: payment.received,
      walletBalance: payment.walletBalance,
      change: payment.change,
      restaurantOrder: orderMeta,
      shiftId: saleShiftId,
      soldAtMs: Date.now(),
      taxRate: Number(state.settings.taxRate || 0)
    });
    cart = [];
    closeModal();
    renderCart();
    dispatchOfflineQueueChanged();
    toast('تم حفظ البيع محليًا وسيتم ترحيله تلقائيًا عند عودة الاتصال');
    window.MatgarOfflineQueue.requestBackgroundSync();
    return { queued: true, clientOperationId };
    }catch(e){
      toast('تعذر حفظ البيع محليًا — ' + (e.message || 'حاول مرة أخرى'));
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
  try{
    const paymentMethodEl = document.getElementById('paymentMethod');
    const cashReceivedEl = document.getElementById('cashReceived');
    const discountInputEl = document.getElementById('discountInput');
    const paymentMethod = fromOfflineQueue
      ? (options.payload?.paymentMethod || 'نقدي')
      : (paymentMethodEl?.value || 'نقدي');
    const received = fromOfflineQueue
      ? (Number(options.payload?.received) || 0)
      : (parseFloat(cashReceivedEl?.value) || 0);
    const walletBalance = fromOfflineQueue
      ? (Number(options.payload?.walletBalance) || 0)
      : (parseFloat(document.getElementById('walletBalance')?.value) || 0);
    const cartLines = cart.map(c => ({...c}));
    const calculatedPayment = MatgarSales.calculateSale({
      lines: cartLines,
      discount: fromOfflineQueue
        ? (Number(options.payload?.discount) || 0)
        : (discountInputEl?.value || 0),
      taxRate: fromOfflineQueue
        ? Number(options.payload?.taxRate ?? state.settings.taxRate ?? 0)
        : (state.settings.taxRate || 0),
      paymentMethod,
      received,
      walletBalance
    });
    // فاتورة أوفلاين مدفوعة: أرقام لحظة البيع هي الحقيقة، لا إعادة حساب
    // بأسعار/ضريبة يوم المزامنة.
    const payment = fromOfflineQueue ? {
      ...calculatedPayment,
      subtotal: Number(options.payload?.subtotal ?? calculatedPayment.subtotal),
      discount: Number(options.payload?.discount ?? calculatedPayment.discount),
      tax: Number(options.payload?.tax ?? calculatedPayment.tax),
      total: Number(options.payload?.total ?? calculatedPayment.total),
      received,
      change: Number(options.payload?.change ?? calculatedPayment.change),
      walletBalance
    } : calculatedPayment;
    MatgarSales.validatePayment(payment);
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
        items: cartLines.map(c => ({ productId:c.productId, name:c.name, qty:c.qty, price:c.price, buyPrice:c.buyPrice||0, discount:c.discount||0 })),
        subtotal, discount, tax, total, paymentMethod, received, walletBalance: payment.walletBalance, change, shiftId: saleShiftId,
        cashierName: currentUser ? currentUser.name : '', restaurantOrder: orderMeta, returned:false
      };
      // مزامنة أوفلاين معادة لفاتورة اكتملت أصلًا: الفاتورة موجودة في
      // القائمة من التحميل، فلا نكررها محليًا.
      if(!state.sales.some(s => s.id === sale.id)){
        state.sales = [sale, ...state.sales];
        // حركات المخزون بلا اشتراك لحظي: تُضاف محليًا فورًا مجمّعة لكل
        // منتج كما كتبتها المعاملة، وتُستبدل بنسخة الخادم عند تحديث
        // شاشة المخزون.
        const soldByProduct = new Map();
        cartLines.forEach(c => {
          const group = soldByProduct.get(String(c.productId)) || { qty: 0, name: c.name };
          group.qty += Number(c.qty || 0);
          soldByProduct.set(String(c.productId), group);
        });
        soldByProduct.forEach((group, productId) => {
          state.moves.unshift({ id: uid(), date: Date.now(), productId, productName: group.name, type:'out', qty: group.qty, reason:'بيع فاتورة #'+sale.invoiceNo });
        });
      }
    } else if(db){
      // معاملة ذرية (transaction): بتقرأ أحدث نسخة من المخزون والفواتير في
      // نفس لحظة الحفظ، مش النسخة القديمة المخزّنة عندك في المتصفح.
      // فلو كاشيرين اتنين بيبيعوا في نفس اللحظة بالظبط، Firebase بيعيد
      // المحاولة تلقائيًا عشان محدش يمسح بيانات التاني أو المخزون يبقى غلط.
      // ملحوظة: عداد الفواتير متخزن في مستند منفصل عن الإعدادات (مش جوه
      // settings) عشان الكاشير يقدر يزوّده وقت البيع من غير ما يحتاج
      // صلاحية كتابة على إعدادات المتجر نفسها (اللي المفروض للمدير بس).
      await db.runTransaction(async (tx) => {
        const prodRef = db.collection('storeData').doc('products');
        const salesRef = db.collection('storeData').doc('sales');
        const movesRef = db.collection('storeData').doc('moves');
        const counterRef = db.collection('storeData').doc('invoiceCounter');
        // Firestore على بعض إصدارات WebView لا يتعامل بثبات مع tx.get المتوازي؛
        // كل القراءات تظل قبل أي كتابة، لكن بشكل متسلسل وآمن.
        const prodSnap = await tx.get(prodRef);
        const salesSnap = await tx.get(salesRef);
        const movesSnap = await tx.get(movesRef);
        const counterSnap = await tx.get(counterRef);
        const liveProducts = prodSnap.exists ? JSON.parse(prodSnap.data().value) : [];
        const liveSales   = salesSnap.exists ? JSON.parse(salesSnap.data().value) : [];
        const liveMoves   = movesSnap.exists ? JSON.parse(movesSnap.data().value) : [];
        if(activeOfflineOperationId){
          const existing = liveSales.find(item => item.clientOperationId === activeOfflineOperationId);
          if(existing){ sale = existing; saleAlreadyPresent = true; return; }
        }
        const invoiceNo = counterSnap.exists ? (counterSnap.data().value || 1000) : 1000;

        // تحقق نهائي من الكمية المتاحة على أحدث بيانات وقت الحفظ نفسه —
        // مهم جدًا لأن السلة ممكن تكون جاية من فاتورة معلّقة (Hold) اتعملت
        // من زمان، وممكن الكمية تكون نفدت من ساعتها على جهاز تاني.
        const insufficient = [];
        cartLines.forEach(c => {
          const p = liveProducts.find(x => x.id === c.productId);
          const available = p ? (p.qty||0) : 0;
          if(available < c.qty) insufficient.push({ name:c.name, available, requested:c.qty });
        });
        if(insufficient.length) throw Object.assign(new Error('insufficient-stock'), { insufficient });

        sale = {
          id: uid(), invoiceNo, date: Date.now(), clientOperationId: activeOfflineOperationId || null,
          items: cartLines.map(c => ({ productId:c.productId, name:c.name, qty:c.qty, price:c.price, buyPrice:c.buyPrice, discount:c.discount||0 })),
          subtotal, discount, tax, total, paymentMethod, received, walletBalance: payment.walletBalance, change, shiftId:saleShiftId,
          cashierName: currentUser ? currentUser.name : '', restaurantOrder: orderMeta, returned:false
        };
        cartLines.forEach(c => {
          const p = liveProducts.find(x => x.id === c.productId);
          if(p){
            p.qty = Math.max(0, (p.qty||0) - c.qty);
            liveMoves.unshift({ id: uid(), date: Date.now(), productId:p.id, productName:p.name, type:'out', qty:c.qty, reason:'بيع فاتورة #'+invoiceNo });
          }
        });
        liveSales.unshift(sale);
        tx.set(prodRef, { value: JSON.stringify(liveProducts), updatedAt: Date.now() });
        tx.set(salesRef, { value: JSON.stringify(liveSales), updatedAt: Date.now() });
        tx.set(movesRef, { value: JSON.stringify(liveMoves), updatedAt: Date.now() });
        tx.set(counterRef, { value: invoiceNo + 1, updatedAt: Date.now() });
        state.products = liveProducts;
        state.moves = liveMoves;
      });
      if(!saleAlreadyPresent) state.sales = [sale, ...state.sales];
    } else {
      // من غير Firebase (تخزين محلي بس على نفس الجهاز) — مفيش خطر تعارض بين أجهزة
      const existingLocal = activeOfflineOperationId && state.sales.find(item => item.clientOperationId === activeOfflineOperationId);
      if(existingLocal){
        sale = existingLocal;
        saleAlreadyPresent = true;
      } else {
        const insufficient = [];
        cartLines.forEach(c => {
          const p = findProduct(c.productId);
          const available = p ? (p.qty||0) : 0;
          if(available < c.qty) insufficient.push({ name:c.name, available, requested:c.qty });
        });
        if(insufficient.length) throw Object.assign(new Error('insufficient-stock'), { insufficient });

        const invoiceNo = state.settings.invoiceCounter || 1000;
        state.settings.invoiceCounter = invoiceNo + 1;
        sale = {
          id: uid(), invoiceNo, date: Date.now(), clientOperationId: activeOfflineOperationId || null,
          items: cartLines.map(c => ({ productId:c.productId, name:c.name, qty:c.qty, price:c.price, buyPrice:c.buyPrice, discount:c.discount||0 })),
          subtotal, discount, tax, total, paymentMethod, received, walletBalance: payment.walletBalance, change, shiftId:saleShiftId,
          cashierName: currentUser ? currentUser.name : '', restaurantOrder: orderMeta, returned:false
        };
        cartLines.forEach(c => {
          const p = findProduct(c.productId);
          if(p){
            p.qty = Math.max(0, p.qty - c.qty);
            state.moves.unshift({ id: uid(), date: Date.now(), productId:p.id, productName:p.name, type:'out', qty:c.qty, reason:'بيع فاتورة #'+invoiceNo });
          }
        });
        state.sales.unshift(sale);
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
    if(sale?.shiftId){
      const shift = (state.shifts||[]).find(item => item.id === sale.shiftId);
      if(shift && !shift.closedSaleIds?.includes(sale.id)){
        shift.closedSaleIds = [...(shift.closedSaleIds||[]), sale.id];
        shift.salesCount = Number(shift.salesCount||0) + 1;
        shift.totalSales = Number(shift.totalSales||0) + Number(sale.total||0);
        if(sale.paymentMethod === 'نقدي') shift.cashSales = Number(shift.cashSales||0) + Number(sale.total||0);
        else shift.cardSales = Number(shift.cardSales||0) + Number(sale.total||0);
        if(!COLLECTIONS_BACKEND_ENABLED) await save('shifts');
        updateShiftBadge();
      }
    }
    // معاملة البيع في النموذج الجديد تسجّل قيد المراجعة بنفسها؛ هذا
    // التسجيل للمسار المحلي فقط حتى لا يتكرر القيد.
    if(!COLLECTIONS_BACKEND_ENABLED) logAudit('بيع فاتورة', 'sales', { invoiceNo: sale.invoiceNo, total: sale.total, shiftId: sale.shiftId || null, clientOperationId: activeOfflineOperationId || null });
    if(!silent) showReceipt(sale);
    if(!fromOfflineQueue){
      cart = [];
      scheduleRender();
    }
    return sale;
      }catch(e){
        if(fromOfflineQueue) throw e;
        if(e && e.message === 'insufficient-payment'){
          toast('المبلغ المستلم أقل من إجمالي الفاتورة');
        } else if(e && e.message === 'insufficient-wallet-balance'){
          toast('رصيد المحفظة أقل من إجمالي الفاتورة');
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
      toast(`${reason}${detail ? ` (${detail})` : ''}. حاول مرة أخرى`);
    }
  }finally{
    setSaleInProgress(false);
    if(confirmBtn){ confirmBtn.disabled = false; confirmBtn.textContent = 'تأكيد البيع وطباعة الفاتورة'; }
  }
}

async function syncOfflineSales(manual = false){
  if(!window.MatgarOfflineQueue || !navigator.onLine || offlineSyncInProgress || !currentUser) return;
  let pending;
  try{
    // إذا أُغلقت الصفحة أثناء الإرسال فلا نترك الفاتورة عالقة إلى الأبد.
    await window.MatgarOfflineQueue.recoverStaleSyncing?.();
    pending = await window.MatgarOfflineQueue.pending();
  }catch(error){
    console.error('offline queue read failed', error);
    recordHealthError('قراءة طابور المزامنة', error);
    if(manual) toast('تعذر فتح الفواتير المعلقة؛ أعد فتح المنصة وحاول مرة أخرى');
    return;
  }
  if(!pending.length){
    if(manual) toast('لا توجد مبيعات معلقة للمزامنة');
    dispatchOfflineQueueChanged();
    return;
  }
  setOfflineSyncInProgress(true);
  let synced = 0;
  try{
    let skippedOtherUser = 0;
    for(const operation of pending){
      if(!navigator.onLine) break;
      const payload = operation.payload || {};
      if(String(payload.cashierId || '') !== String(currentUser.id)){
        // لا تُنسب فاتورة غيرك إليك على جهاز مشترك؛ تبقى لصاحبها.
        skippedOtherUser += 1;
        continue;
      }
      const originalCart = cart;
      const originalFields = ['paymentMethod','cashReceived','walletBalance','discountInput'].reduce((all, id) => {
        const el = document.getElementById(id);
        all[id] = el ? el.value : null;
        return all;
      }, {});
      setActiveOfflineOperationId(operation.clientOperationId);
      cart = (payload.items || []).map(item => ({...item}));
      const paymentMethod = document.getElementById('paymentMethod');
      const cashReceived = document.getElementById('cashReceived');
      const walletBalance = document.getElementById('walletBalance');
      const discountInput = document.getElementById('discountInput');
      if(paymentMethod) paymentMethod.value = payload.paymentMethod || 'نقدي';
      if(cashReceived) cashReceived.value = payload.received || 0;
      if(walletBalance) walletBalance.value = payload.walletBalance || 0;
      if(discountInput) discountInput.value = payload.discount || 0;
      const attempt = (operation.attempts || 0) + 1;
      await window.MatgarOfflineQueue.update(operation.clientOperationId, {
        status:'syncing', attempts:attempt, lastAttemptAt:Date.now(), lastError:null, nextAttemptAt:0
      });
      try{
        const sale = await confirmSale({ fromOfflineQueue:true, silent:true, payload });
        if(!sale) throw new Error('offline-sale-not-completed');
        await window.MatgarOfflineQueue.remove(operation.clientOperationId);
        synced += 1;
      }catch(error){
        const permanent = error && (error.message === 'insufficient-stock' || error.message === 'insufficient-payment' || error.message === 'insufficient-wallet-balance');
        const exhausted = attempt >= 5;
        const retryDelay = Math.min(60000, 2000 * (2 ** Math.max(0, attempt - 1)));
        recordHealthError('مزامنة فاتورة دون اتصال', error);
        await window.MatgarOfflineQueue.update(operation.clientOperationId, {
          status: permanent || exhausted ? 'failed' : 'pending',
          lastError: error?.message || 'sync-failed',
          lastErrorAt: Date.now(),
          nextAttemptAt: permanent || exhausted ? 0 : Date.now() + retryDelay
        });
        if(!navigator.onLine) break;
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
  }
  if(synced){ markCloudSyncSuccess(); }
  if(manual) toast(synced
    ? `تمت مزامنة ${synced} فاتورة بنجاح${skippedOtherUser ? ` — و${skippedOtherUser} فاتورة لمستخدم آخر بقيت لصاحبها` : ''}`
    : skippedOtherUser
      ? 'الفواتير المعلقة تخص مستخدمًا آخر — يجب أن يدخل صاحبها لمزامنتها'
      : 'لم تتم مزامنة أي فاتورة؛ راجع مركز المزامنة');
}

async function retryOfflineQueue(){
  if(!window.MatgarOfflineQueue){ toast('طابور المزامنة غير متاح في هذا المتصفح'); return; }
  if(!navigator.onLine){ toast('لا يوجد اتصال بالإنترنت حاليًا'); return; }
  let failed;
  try{ failed = (await window.MatgarOfflineQueue.list()).filter(item => item.status === 'failed'); }
  catch(error){ console.error('offline queue list failed', error); recordHealthError('قراءة طابور المزامنة', error); toast('تعذر قراءة الفواتير المعلقة'); return; }
  await Promise.all(failed.map(item => window.MatgarOfflineQueue.update(item.clientOperationId, { status:'pending', lastError:null, nextAttemptAt:0 })));
  await syncOfflineSales(true);
}

async function openOfflineSalesViewer(){
  if(!window.MatgarOfflineQueue){ toast('طابور المزامنة غير متاح في هذا المتصفح'); return; }
  const items = await window.MatgarOfflineQueue.list();
  openModal(`
    <div class="modal-title">مركز المزامنة المحلية</div>
    <div class="muted" style="margin-bottom:12px;">المبيعات لا تخصم المخزون المشترك إلا بعد اعتمادها من الخادم. العمليات الفاشلة تظل محفوظة حتى تراجعها.</div>
    <div class="row" style="gap:8px;margin-bottom:12px;">
      <button class="btn btn-primary" id="syncOfflineNowBtn">مزامنة الآن</button>
      <span class="pill ${navigator.onLine ? 'pill-ok' : 'pill-warn'}">${navigator.onLine ? 'متصل' : 'بدون إنترنت'}</span>
    </div>
    <div class="stack">
      ${items.length ? items.map(item => `<div class="card" style="padding:10px;">
        <div class="row between"><b>${item.status === 'failed' ? 'فشل الترحيل' : 'بانتظار المزامنة'}</b><span class="muted">${fmtDateShort(item.createdAt)}</span></div>
        <div class="muted">${(item.payload?.items || []).length} صنف · ${money(item.payload?.total || 0)} · محلي: ${esc(item.clientOperationId.slice(0,8))}</div>
        ${item.lastError ? `<div style="color:var(--danger);font-size:12px;margin-top:5px;">السبب: ${esc(item.lastError === 'insufficient-stock' ? 'المخزون غير كافٍ حاليًا' : item.lastError)}</div>` : ''}
      </div>`).join('') : '<div class="muted">لا توجد عمليات معلقة.</div>'}
    </div>
  `);
  document.getElementById('syncOfflineNowBtn')?.addEventListener('click', async () => {
    await retryOfflineQueue();
    openOfflineSalesViewer();
  });
}

window.addEventListener('matgar:sync-offline-queue', () => { syncOfflineSales(false); });
window.addEventListener('online', async () => {
  await syncDirtyLocalData();
  await syncOfflineSales(false);
  if(storageMode === 'firebase') toast('تمت مزامنة البيانات المحلية مع السحابة ✅');
});
if(navigator.serviceWorker){
  navigator.serviceWorker.addEventListener('message', event => {
    if(event.data?.type === 'matgar-offline-sync') syncOfflineSales(false);
  });
}

function printSale(sale){
  const logoSrc = safeLogoSrc()
    || new URL('icon-192.png', window.location.href).href;
  const logo = `<img src="${logoSrc}" alt="شعار المتجر" class="print-logo">`;
  const rows = (sale.items||[]).map(i => `<tr><td>${esc(saleItemLabel(i))}</td><td>${esc(i.qty)}</td><td>${money(saleItemPrice(i))}</td><td>${money(saleLineTotal(i))}</td></tr>`).join('');
  const popup = window.open('', '_blank', 'width=420,height=720');
  if(!popup){ toast('اسمح بالنوافذ المنبثقة لإعادة طباعة الفاتورة'); return; }
  popup.document.write(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>فاتورة #${esc(sale.invoiceNo)}</title>
    <style>@page{size:80mm auto;margin:5mm}*{box-sizing:border-box}body{font-family:Arial,Tahoma,sans-serif;color:#111;margin:0;font-size:12px;font-variant-numeric:tabular-nums}.receipt{width:100%;max-width:360px;margin:auto}.head{text-align:center;border-bottom:1px dashed #999;padding-bottom:10px;margin-bottom:10px}.print-logo{display:block;max-width:180px;max-height:70px;object-fit:contain;margin:0 auto 7px}.store{font-size:18px;font-weight:700}.meta{color:#444;font-size:12px;margin-top:4px}table{width:100%;border-collapse:collapse;margin:8px 0}th,td{padding:5px 2px;border-bottom:1px solid #ddd;text-align:right}th{font-size:12px;color:#444}td:nth-child(n+2),th:nth-child(n+2){text-align:left}.total{border-top:1px dashed #777;margin-top:8px;padding-top:8px;font-weight:700;font-size:15px}.line{display:flex;justify-content:space-between;padding:3px 0}.foot{text-align:center;border-top:1px dashed #999;margin-top:12px;padding-top:9px;font-size:12px;color:#444}</style></head><body><div class="receipt"><div class="head">${logo}<div class="store">${esc(state.settings.storeName||'مطعم وكافيه العشري')}</div><div class="meta">فاتورة رقم #${esc(sale.invoiceNo)} · ${fmtDateShort(sale.date)}</div><div class="meta">الكاشير: ${esc(sale.cashierName||'—')}</div></div><table><thead><tr><th>الصنف</th><th>ك</th><th>سعر</th><th>الإجمالي</th></tr></thead><tbody>${rows}</tbody></table><div class="line"><span>الإجمالي الفرعي</span><span>${money(sale.subtotal ?? sale.total)}</span></div>${sale.discount ? `<div class="line"><span>الخصم</span><span>-${money(sale.discount)}</span></div>` : ''}${sale.tax ? `<div class="line"><span>الضريبة</span><span>${money(sale.tax)}</span></div>` : ''}<div class="line total"><span>الإجمالي</span><span>${money(sale.total)}</span></div><div class="line"><span>طريقة الدفع</span><span>${esc(sale.paymentMethod||'نقدي')}</span></div><div class="line"><span>المستلم</span><span>${money(sale.received)}</span></div><div class="line"><span>الباقي</span><span>${money(sale.change)}</span></div><div class="foot">شكرًا لزيارتكم</div></div><script>window.onload=()=>{window.print();window.onafterprint=()=>window.close()}<\/script>
</body></html>`);
  popup.document.close();
}

function showReceipt(sale){
  openModal(`
    <div class="modal-title">تمت عملية البيع بنجاح ✅</div>
    <div class="receipt card">
      <div style="text-align:center; margin-bottom:6px;"><img src="${safeLogoSrc() || 'icon-192.png'}" alt="شعار المتجر" style="max-height:56px; max-width:100%;object-fit:contain;"></div>
      <div class="row between"><b>${esc(state.settings.storeName)}</b><span class="muted">${fmtDateShort(sale.date)}</span></div>
      <div class="muted" style="margin-bottom:2px;">فاتورة رقم #${esc(sale.invoiceNo)} · الكاشير: ${esc(sale.cashierName || '—')}</div>
      <hr class="line">
      ${sale.items.map(i => `
        <div class="rline"><span>${esc(saleItemLabel(i))} × ${esc(i.qty)}</span><span class="num">${money(saleLineTotal(i))}</span></div>
      `).join('')}
      <hr class="line">
      <div class="rline"><span>الإجمالي الفرعي</span><span class="num">${money(sale.subtotal)}</span></div>
      ${sale.discount ? `<div class="rline"><span>الخصم</span><span class="num">-${money(sale.discount)}</span></div>` : ''}
      ${sale.tax ? `<div class="rline"><span>الضريبة</span><span class="num">${money(sale.tax)}</span></div>` : ''}
      <div class="rline tot"><span>الإجمالي</span><span class="num">${money(sale.total)}</span></div>
      <div class="rline"><span>طريقة الدفع</span><span class="num">${esc(sale.paymentMethod||'نقدي')}</span></div>
      <div class="rline"><span>المستلم</span><span class="num">${money(sale.received)}</span></div>
      <div class="rline"><span>الباقي</span><span class="num">${money(sale.change)}</span></div>
    </div>
    <div class="row" style="margin-top:12px;">
      <button class="btn btn-outline btn-block" id="printReceiptBtn">🖨️ طباعة الفاتورة كاملة</button>
      <button class="btn btn-primary btn-block" data-close>تم</button>
    </div>
  `);
  document.getElementById('printReceiptBtn').addEventListener('click', () => printSale(sale));
}

export { cart, toast, openModal, closeModal, renderPosChips, renderPosList, renderCart, renderParkedSection, printSale, openBarcodeScanner, barcodeSuccessFeedback, openOfflineSalesViewer, retryOfflineQueue, posFilterCat, posSearchTerm, posRenderLimit, addConfiguredLine, addToCart, cartLineKey, cartTotal, changeCartQty, confirmSale, confirmSaleViaCollections, lineTotal, openMenuOptions, readRestaurantOrder, removeCartLine, renderCartSection, renderPayModal, reopenPayModalIfCartNotEmpty, restoreRestaurantOrder, scheduleCartRender, setLineDiscount, showReceipt, stopBarcodeScan, syncOfflineSales };
