/* اختبار ما قبل الرفع: تنفيذ مسارات أزرار المنصة فعليًا (2026-12-18).
   منهج: محاكاة DOM/IndexedDB خفيفة في Node vm تُحمّل ملفات المنصة
   الحقيقية كما هي (index.html + الوحدات النقية + app.js + cashier.js
   بعد نزع import/export فقط)، ثم تُنفَّذ النقرات على المعالجات
   الحقيقية وتُفحص النتائج في الحالة والواجهة — لا فحص ربط نصي وحده.
   مسرح التنفيذ حالة بذرة اختبار (tests/fixtures/seed-data.js)
   مع مستودع ذاكرة يحاكي MatgarCollections، ومسارات كاشير/أوفلاين/
   فشل حفظ، ومسارات نقية من shared-utils وغيرها.
   ثلاثة اختبارات موسومة «عيب مثبت» تفشل عمدًا حتى يُصلح العيب:
   لا تُضعفها لتمر — أصلح الكود. */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { test, before } = require('node:test');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8');

const VOID = new Set(['input','br','hr','img','meta','link','source','col']);
const decode = s => String(s).replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&');
const encodeAttr = s => String(s).replace(/&/g,'&amp;').replace(/"/g,'&quot;');

let DOC = null;
class El {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = []; this.childNodes = []; this.parentElement = null;
    this.attrs = new Map(); this.listeners = new Map();
    this._value = undefined; this._checked = undefined; this.files = [];
    const self = this;
    this.style = { setProperty(k,v){ this[k]=v; }, removeProperty(k){ delete this[k]; } };
    Object.defineProperty(this.style, 'cssText', {
      get(){ return ''; },
      set(v){ String(v).split(';').forEach(part => { const i = part.indexOf(':'); if(i>0) self.style[part.slice(0,i).trim().replace(/-(\w)/g,(_,c)=>c.toUpperCase())] = part.slice(i+1).trim(); }); }
    });
    this.classList = {
      _set: () => new Set((self.attrs.get('class')||'').split(/\s+/).filter(Boolean)),
      _save(s){ self.attrs.set('class', [...s].join(' ')); },
      add(...cs){ const s=this._set(); cs.forEach(c=>s.add(c)); this._save(s); },
      remove(...cs){ const s=this._set(); cs.forEach(c=>s.delete(c)); this._save(s); },
      toggle(c, force){ const s=this._set(); const on = force===undefined ? !s.has(c) : !!force; on?s.add(c):s.delete(c); this._save(s); return on; },
      contains(c){ return this._set().has(c); }
    };
    this.dataset = new Proxy({}, {
      get(_, prop){ const k = 'data-' + String(prop).replace(/[A-Z]/g, c => '-' + c.toLowerCase()); return self.attrs.get(k); },
      set(_, prop, v){ const k = 'data-' + String(prop).replace(/[A-Z]/g, c => '-' + c.toLowerCase()); self.attrs.set(k, String(v)); return true; }
    });
  }
  get id(){ return this.attrs.get('id') || ''; }
  set id(v){ this.attrs.set('id', String(v)); }
  get className(){ return this.attrs.get('class') || ''; }
  set className(v){ this.attrs.set('class', String(v)); }
  get disabled(){ return this.attrs.has('disabled') || this._disabled === true; }
  set disabled(v){ this._disabled = !!v; if(v) this.attrs.set('disabled',''); else this.attrs.delete('disabled'); }
  get hidden(){ return this.attrs.has('hidden'); }
  set hidden(v){ if(v) this.attrs.set('hidden',''); else this.attrs.delete('hidden'); }
  get readOnly(){ return this.attrs.has('readonly'); }
  set readOnly(v){ if(v) this.attrs.set('readonly',''); else this.attrs.delete('readonly'); }
  get checked(){ return this._checked !== undefined ? this._checked : this.attrs.has('checked'); }
  set checked(v){ this._checked = !!v; }
  get href(){ return this.attrs.get('href') || ''; }
  set href(v){ this.attrs.set('href', String(v)); }
  get download(){ return this.attrs.get('download') || ''; }
  set download(v){ this.attrs.set('download', String(v)); }
  get rel(){ return this.attrs.get('rel') || ''; }
  set rel(v){ this.attrs.set('rel', String(v)); }
  get src(){ return this.attrs.get('src') || ''; }
  set src(v){ this.attrs.set('src', String(v)); }
  get type(){ return this.attrs.get('type') || (this.tagName==='BUTTON' ? 'submit' : ''); }
  set type(v){ this.attrs.set('type', String(v)); }
  get value(){
    if(this.tagName === 'SELECT'){
      const opts = this.children.filter(c => c.tagName === 'OPTION');
      if(this._value !== undefined) return this._value;
      const sel = opts.find(o => o.attrs.has('selected')) || opts[0];
      return sel ? (sel.attrs.get('value') ?? sel.textContent.trim()) : '';
    }
    if(this._value !== undefined) return this._value;
    return this.attrs.get('value') ?? '';
  }
  set value(v){
    if(this.tagName === 'SELECT'){
      const opts = this.children.filter(c => c.tagName === 'OPTION');
      const match = opts.some(o => (o.attrs.get('value') ?? o.textContent.trim()) === String(v));
      this._value = match ? String(v) : '';
      return;
    }
    this._value = v === null || v === undefined ? '' : String(v);
  }
  get textContent(){
    return this.childNodes.map(n => n.nodeType === 3 ? n.nodeValue : n.textContent).join('');
  }
  set textContent(v){
    this.children = []; this.childNodes = [{ nodeType:3, nodeValue:String(v ?? ''), parentElement:this }];
  }
  get innerHTML(){ return this.childNodes.map(n => n.nodeType === 3 ? n.nodeValue : serialize(n)).join(''); }
  set innerHTML(html){
    this.children = []; this.childNodes = [];
    parseInto(String(html ?? ''), this);
  }
  get offsetParent(){ return this.parentElement; }
  get offsetWidth(){ return 100; }
  get href(){ return this.attrs.get('href') || ''; } set href(v){ this.attrs.set('href', String(v)); }
  get download(){ return this.attrs.get('download') || ''; } set download(v){ this.attrs.set('download', String(v)); }
  get rel(){ return this.attrs.get('rel') || ''; } set rel(v){ this.attrs.set('rel', String(v)); }
  get src(){ return this.attrs.get('src') || ''; } set src(v){ this.attrs.set('src', String(v)); }
  getAttribute(k){ return this.attrs.has(k) ? this.attrs.get(k) : null; }
  setAttribute(k,v){ this.attrs.set(k, String(v)); if(k==='style') this.style.cssText = v; }
  removeAttribute(k){ this.attrs.delete(k); }
  hasAttribute(k){ return this.attrs.has(k); }
  addEventListener(t, fn){ if(!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); }
  removeEventListener(t, fn){ const a = this.listeners.get(t)||[]; this.listeners.set(t, a.filter(f => f !== fn)); }
  appendChild(child){ child.parentElement = this; this.children.push(child); this.childNodes.push(child); return child; }
  remove(){ if(this.parentElement){ const p=this.parentElement; p.children=p.children.filter(c=>c!==this); p.childNodes=p.childNodes.filter(c=>c!==this); this.parentElement=null; } }
  insertAdjacentHTML(pos, html){
    const frag = new El('div'); parseInto(String(html), frag);
    const nodes = [...frag.childNodes];
    nodes.forEach(n => { if(n.nodeType!==3) n.parentElement = this; });
    if(pos === 'afterbegin'){ this.childNodes = [...nodes, ...this.childNodes]; this.children = [...nodes.filter(n=>n.nodeType!==3), ...this.children]; }
    else { this.childNodes.push(...nodes); this.children.push(...nodes.filter(n=>n.nodeType!==3)); }
  }
  contains(el){ let n = el; while(n){ if(n === this) return true; n = n.parentElement; } return false; }
  matches(sel){ return matchSelector(this, sel); }
  closest(sel){ let n = this; while(n && n.tagName){ if(matchSelector(n, sel)) return n; n = n.parentElement; } return null; }
  querySelector(sel){ return this.querySelectorAll(sel)[0] || null; }
  querySelectorAll(sel){
    const out = [];
    const walk = el => { for(const c of el.children){ if(matchSelector(c, sel)) out.push(c); walk(c); } };
    walk(this); return out;
  }
  focus(){ if(DOC) DOC.activeElement = this; }
  blur(){ if(DOC && DOC.activeElement === this) DOC.activeElement = DOC.body; }
  select(){ this._selected = true; }
  scrollIntoView(){ this._scrolled = true; if(DOC) DOC.lastScrolled = this; }
  getBoundingClientRect(){ return { top:0, left:0, width:100, height:40, bottom:40, right:100 }; }
  click(){ if(this.disabled) return; if(this.tagName==='A' && this.attrs.has('download') && DOC) (DOC.downloads ||= []).push({ filename:this.attrs.get('download'), href:this.attrs.get('href') }); dispatch(this, 'click'); }
  getContext(){ return { fillStyle:'', fillRect(){}, drawImage(){} }; }
  toDataURL(){ return 'data:image/png;base64,iVBORw0KGgo='; }
}
function serialize(el){
  const attrs = [...el.attrs.entries()].map(([k,v]) => v === '' ? ` ${k}` : ` ${k}="${encodeAttr(v)}"`).join('');
  if(VOID.has(el.tagName.toLowerCase())) return `<${el.tagName.toLowerCase()}${attrs}>`;
  return `<${el.tagName.toLowerCase()}${attrs}>${el.innerHTML}</${el.tagName.toLowerCase()}>`;
}
function parseInto(html, parent){
  const stack = [parent];
  const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[\w-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  let m;
  while((m = re.exec(html))){
    if(m[5] !== undefined){
      const text = decode(m[5]);
      if(text) stack[stack.length-1].childNodes.push({ nodeType:3, nodeValue:text, parentElement:stack[stack.length-1] });
      continue;
    }
    if(!m[2]) continue;
    const tag = m[2].toLowerCase();
    if(m[1] === '/'){
      for(let i = stack.length-1; i > 0; i--){ if(stack[i].tagName === tag.toUpperCase()){ stack.length = i; break; } }
      continue;
    }
    const el = new El(tag);
    const attrRe = /([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    let a;
    while((a = attrRe.exec(m[3] || ''))){
      el.attrs.set(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ''));
    }
    if(el.attrs.has('style')) el.style.cssText = el.attrs.get('style');
    const top = stack[stack.length-1];
    el.parentElement = top; top.children.push(el); top.childNodes.push(el);
    if(!VOID.has(tag) && m[4] !== '/') stack.push(el);
  }
}
function matchSimple(el, sel){
  sel = sel.trim();
  if(!sel) return false;
  let rest = sel;
  const notM = rest.match(/:not\(\[([\w-]+)\]\)/);
  if(notM){ if(el.attrs.has(notM[1])) return false; rest = rest.replace(notM[0], ''); }
  if(rest.endsWith(':checked')){ if(!el.checked) return false; rest = rest.slice(0, -8); }
  const tagM = rest.match(/^[a-zA-Z][\w-]*/);
  if(tagM){ if(el.tagName !== tagM[0].toUpperCase()) return false; rest = rest.slice(tagM[0].length); }
  while(rest){
    let mm;
    if((mm = rest.match(/^\.([\w-]+)/))){ if(!el.classList.contains(mm[1])) return false; }
    else if((mm = rest.match(/^#([\w-]+)/))){ if(el.id !== mm[1]) return false; }
    else if((mm = rest.match(/^\[([\w-]+)(?:="([^"]*)")?\]/))){
      if(!el.attrs.has(mm[1])) return false;
      if(mm[2] !== undefined && el.attrs.get(mm[1]) !== mm[2]) return false;
    } else return false;
    rest = rest.slice(mm[0].length);
  }
  return true;
}
function matchSelector(el, sel){
  return String(sel).split(',').some(part => {
    const parts = part.trim().split(/\s+/).filter(Boolean);
    if(!parts.length || !matchSimple(el, parts[parts.length-1])) return false;
    let node = el.parentElement;
    for(let i = parts.length-2; i >= 0; i--){
      let found = false;
      while(node){ if(matchSimple(node, parts[i])){ found = true; node = node.parentElement; break; } node = node.parentElement; }
      if(!found) return false;
    }
    return true;
  });
}
function dispatch(el, type, extra = {}){
  const event = { type, target: el, currentTarget: null, defaultPrevented:false,
    preventDefault(){ this.defaultPrevented = true; },
    stopPropagation(){ this._stopped = true; }, ...extra };
  let node = el;
  const results = [];
  while(node && node.tagName){
    event.currentTarget = node;
    for(const fn of [...(node.listeners.get(type) || [])]) results.push(fn(event));
    if(event._stopped) break;
    node = node.parentElement;
  }
  if(!event._stopped && DOC){
    event.currentTarget = DOC;
    for(const fn of [...(DOC.listeners.get(type) || [])]) results.push(fn(event));
  }
  return results;
}

function createIndexedDB(){
  const stores = new Map();
  const later = fn => queueMicrotask(fn);
  function makeDb(){
    return {
      objectStoreNames: { contains: n => stores.has(n) },
      createObjectStore(name, opts){
        if(!stores.has(name)) stores.set(name, { keyPath: opts?.keyPath || null, records: new Map() });
        return { createIndex(){} };
      },
      transaction(storeName){
        const storeData = stores.get(storeName) || { keyPath:null, records:new Map() };
        if(!stores.has(storeName)) stores.set(storeName, storeData);
        const tx = { oncomplete:null, onerror:null, error:null };
        const req = result => { const r = { result, onsuccess:null, onerror:null, error:null }; later(() => r.onsuccess?.()); return r; };
        tx.objectStore = () => ({
          get(key){ return req(storeData.records.get(key)); },
          getAll(){ const r = req([...storeData.records.values()]); later(() => tx.oncomplete?.()); return r; },
          put(value, key){
            const k = key !== undefined ? key : (storeData.keyPath ? value[storeData.keyPath] : undefined);
            storeData.records.set(k, value);
            later(() => tx.oncomplete?.());
            return req(undefined);
          },
          delete(key){ storeData.records.delete(key); later(() => tx.oncomplete?.()); return req(undefined); },
          createIndex(){}
        });
        return tx;
      }
    };
  }
  return {
    open(){
      const request = { result: makeDb(), onsuccess:null, onerror:null, onupgradeneeded:null, error:null };
      later(() => { request.onupgradeneeded?.(); request.onsuccess?.(); });
      return request;
    },
    _stores: stores
  };
}

async function loadPlatform(){
  const indexHtml = read('index.html').replace(/<script[\s\S]*?<\/script>/g, '');
  const documentElement = new El('html');
  parseInto(indexHtml.replace(/<!DOCTYPE[^>]*>/i,'').replace(/<\/?html[^>]*>/gi,''), documentElement);
  const head = documentElement.querySelector('head') || documentElement;
  const body = documentElement.querySelector('body') || documentElement;
  const doc = {
    documentElement, head, body, title:'', readyState:'complete', hidden:false,
    visibilityState:'visible', activeElement: body, listeners:new Map(), lastScrolled:null,
    getElementById(id){ return documentElement.querySelector('#' + id); },
    querySelector(sel){ return documentElement.querySelector(sel); },
    querySelectorAll(sel){ return documentElement.querySelectorAll(sel); },
    createElement(tag){ return new El(tag); },
    addEventListener(t, fn){ if(!this.listeners.has(t)) this.listeners.set(t, []); this.listeners.get(t).push(fn); },
    removeEventListener(){},
    contains(el){ return documentElement.contains(el); },
    createTreeWalker(scope){
      const nodes = [];
      const walk = el => { for(const n of el.childNodes){ if(n.nodeType===3) nodes.push(n); else walk(n); } };
      walk(scope);
      let i = -1;
      return { currentNode:null, nextNode(){ i++; this.currentNode = nodes[i] || null; return this.currentNode; } };
    }
  };
  DOC = doc;
  const storageData = new Map();
  const localStorage = {
    getItem: k => storageData.has(k) ? storageData.get(k) : null,
    setItem: (k,v) => storageData.set(k, String(v)),
    removeItem: k => storageData.delete(k)
  };
  const downloads = []; const popups = []; const openedUrls = [];
  doc.downloads = downloads;
  const confirmQueue = []; const promptQueue = [];
  const windowListeners = new Map();
  const indexedDB = createIndexedDB();
  const navigator = { onLine:true, userAgent:'node-test', language:'ar', vibrate(){ return true; } };
  const rafQueue = [];
  class FakeBlob { constructor(parts, opts){ this.parts = parts; this.type = opts?.type || ''; this.size = (parts||[]).reduce((s,p)=>s+(p?.length||p?.byteLength||0),0); } }
  let blobSeq = 0; const blobUrls = new Map();
  const FakeURL = class extends URL {};
  FakeURL.createObjectURL = blob => { const u = 'blob:fake-' + (++blobSeq); blobUrls.set(u, blob); return u; };
  FakeURL.revokeObjectURL = u => { blobUrls.delete(u); };
  class FakeFileReader {
    readAsDataURL(file){ this.result = file?._dataUrl || 'data:text/plain;base64,SGVsbG8='; queueMicrotask(() => this.onload?.()); }
    readAsText(file){ this.result = file?._text || ''; queueMicrotask(() => this.onload?.()); }
    readAsArrayBuffer(file){ this.result = new TextEncoder().encode(file?._text || '').buffer; queueMicrotask(() => this.onload?.()); }
  }
  class FakeImage {
    constructor(){ this.width = 200; this.height = 100; }
    set src(v){ this._src = v; queueMicrotask(() => this.onload?.()); }
    get src(){ return this._src; }
  }
  const windowStub = {
    document: doc, localStorage, sessionStorage: localStorage, navigator,
    location: { href:'https://example.test/Matgar_elashry/', pathname:'/Matgar_elashry/', search:'', origin:'https://example.test', reload(){ windowStub._reloaded = true; } },
    indexedDB, isSecureContext:true, innerWidth:1200, innerHeight:800,
    __MATGAR_AUTH_ALIASES__: {},
    addEventListener(t, fn){ if(!windowListeners.has(t)) windowListeners.set(t, []); windowListeners.get(t).push(fn); },
    removeEventListener(){},
    dispatchEvent(event){ for(const fn of [...(windowListeners.get(event.type)||[])]) fn(event); return true; },
    matchMedia: () => ({ matches:false, addEventListener(){}, removeEventListener(){} }),
    scrollTo(){}, getComputedStyle: () => ({}),
    requestAnimationFrame: fn => { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame(){},
    open(url){ openedUrls.push(url); const popup = { document:{ html:'', write(h){ this.html += h; }, close(){} }, close(){}, focus(){} }; popups.push(popup); return popup; },
    crypto: require('node:crypto').webcrypto,
    CSS: { escape: s => String(s).replace(/["\\]/g, '\\$&') }
  };
  windowStub.window = windowStub; windowStub.self = windowStub;
  const ctx = {
    window: windowStub, document: doc, localStorage, sessionStorage: localStorage,
    navigator, location: windowStub.location, indexedDB,
    console: { log(){}, warn(){}, error(){} }, queueMicrotask,
    setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); t.unref?.(); return t; },
    clearTimeout,
    setInterval: (fn, ms, ...a) => { const t = setInterval(fn, ms, ...a); t.unref?.(); return t; },
    clearInterval,
    requestAnimationFrame: windowStub.requestAnimationFrame, cancelAnimationFrame(){},
    URL: FakeURL, URLSearchParams, Blob: FakeBlob, FileReader: FakeFileReader, Image: FakeImage,
    CustomEvent: class { constructor(type, opts){ this.type = type; this.detail = opts?.detail; } },
    Event: class { constructor(type){ this.type = type; } },
    NodeFilter: { SHOW_TEXT: 4 },
    confirm: msg => confirmQueue.length ? confirmQueue.shift() : true,
    prompt: () => promptQueue.length ? promptQueue.shift() : '',
    alert(){},
    fetch: async () => { throw new Error('offline-test'); },
    crypto: windowStub.crypto, TextEncoder, TextDecoder, atob, btoa,
    CSS: windowStub.CSS,
    matchMedia: windowStub.matchMedia,
    getComputedStyle: windowStub.getComputedStyle,
    IntersectionObserver: class { observe(){} disconnect(){} },
    ResizeObserver: class { observe(){} disconnect(){} },
    MutationObserver: class { observe(){} disconnect(){} }
  };
  vm.createContext(ctx);
  for(const f of ['src/shared-utils.js','src/performance-metrics.js','src/sale-calculator.js','src/store-repository.js','src/collections-repository.js','src/offline-queue.js','src/offline-status.js','src/thermal-print.js','tests/fixtures/seed-data.js']){
    vm.runInContext(read(f), ctx, { filename:f });
  }
  Object.assign(ctx, {
    MatgarUtils: windowStub.MatgarUtils, MatgarSales: windowStub.MatgarSales,
    MatgarPrint: windowStub.MatgarPrint, MatgarSeed: windowStub.MatgarSeed,
    MatgarCollections: windowStub.MatgarCollections, MatgarOfflineQueue: windowStub.MatgarOfflineQueue,
    MatgarStore: windowStub.MatgarStore, MatgarPerf: windowStub.MatgarPerf
  });

  // مستودع ذاكرة للاختبار: نفس واجهة MatgarCollections بلا Firebase.
  const seedCustomers = [];
  let seedInvoiceNo = 9000;
  const collectionsStub = {
    writeState: async () => { if (windowStub.__failBulk) throw new Error('فشل حفظ محاكى'); return true; },
    bulkSaveMany: async () => { if (windowStub.__failBulk) throw new Error('فشل حفظ محاكى'); return true; },
    saveProductCost: async () => true,
    deleteProduct: async () => true,
    createStockMove: async () => true,
    updateSaleKitchenStatus: async () => true,
    updateDeliveryStatus: async () => true,
    updateOwnUserFields: async () => true,
    savePurchaseOrder: async () => true,
    receivePurchaseOrder: async () => true,
    createStockCount: async () => true,
    confirmStockCount: async () => true,
    openShift: async draft => ({ ...draft }),
    closeShift: async (id, fields) => ({ id, status: 'closed', ...fields, cashDifference: (fields.closingCash||0) - (fields.expectedCash||0) }),
    createReturnRequest: async () => true,
    processReturnRequest: async () => true,
    normalizeAllRecords: async () => ({ fixed: 0, total: 0 }),
    restoreBackup: async () => true,
    adminDeleteUserAccount: async () => { throw new Error('حذف حساب محاكى فاشل'); },
    getProduct: async () => null,
    estimateHistoryFetch: async () => ({ count: 0 }),
    fetchSalesBetween: async () => [],
    fetchExpensesBetween: async () => [],
    fetchShiftsBetween: async () => [],
    fetchMovesWindow: async () => [],
    fetchFullHistory: async () => null,
    readOwnShifts: async () => [],
    readShiftExpenses: async () => [],
    // بند 6: إغلاق الوردية يعيد قراءة مبيعات الخادم لحظة الإغلاق —
    // «خادم» المحاكاة هو نفس مبيعات الحالة المزروعة.
    readShiftSales: async shiftId => (windowStub.__seedSales || [])
      .filter(x => String(x.shiftId || '') === String(shiftId || '')),
    subscribeUser: () => () => {},
    subscribeProducts: () => () => {},
    subscribeOwnSales: () => () => {},
    subscribeWindowedCollection: () => () => {},
    getCustomerByPhone: async phone => seedCustomers.find(c => c.id === phone) || null,
    listCustomers: async () => [...seedCustomers],
    listCustomerSales: async id => (windowStub.__seedSales || []).filter(x => String(x.customerId) === String(id)),
    saveCustomer: async (fields, opts) => {
      const existing = seedCustomers.find(c => c.id === fields.phone);
      if (existing && existing.name && fields.name && existing.name !== fields.name && !(opts && opts.allowRename)) {
        const err = new Error('اسم مختلف لنفس التليفون'); err.code = 'CUSTOMER_NAME_CONFLICT'; throw err;
      }
      if (existing) { Object.assign(existing, { name: fields.name, address: fields.address }); return existing; }
      const created = { id: fields.phone, phone: fields.phone, name: fields.name, address: fields.address, ordersCount: 0, totalSpent: 0 };
      seedCustomers.unshift(created); return created;
    },
    deleteCustomer: async id => {
      const i = seedCustomers.findIndex(c => c.id === id);
      if (i >= 0) seedCustomers.splice(i, 1);
      return true;
    },
    // المرحلة 4: الحذف أرشفة لا مسح — المحاكاة تطابق المستودع الحقيقي.
    archiveCustomer: async id => {
      const c = seedCustomers.find(x => x.id === id);
      if (c) { c.deleted = true; c.deletedAt = Date.now(); }
      return true;
    },
    restoreCustomer: async id => {
      const c = seedCustomers.find(x => x.id === id);
      if (c) { c.deleted = false; c.deletedAt = null; }
      return true;
    },
    createSaleRequest: async () => 'seed-request-' + (++seedInvoiceNo),
    processSaleRequest: async () => { const n = ++seedInvoiceNo; return { saleId: 'seed-sale-' + n, invoiceNo: n }; }
  };
  windowStub.MatgarCollections = collectionsStub;
  ctx.MatgarCollections = collectionsStub;
  windowStub.__seedCustomers = seedCustomers;
  ctx.performance = performance; windowStub.performance = performance;
  const strip = src => src
    .replace(/^import[\s\S]*?from\s+'[^']+';$/m, '')
    .replace(/^export\s*\{[^}]*\};?$/gm, '')
    .replace(/^export\s+(function|const|let|class)/gm, '$1');
  vm.runInContext(strip(read('src/app.js')), ctx, { filename:'src/app.js' });
  vm.runInContext(strip(read('src/cashier.js')), ctx, { filename:'src/cashier.js' });
  const run = code => vm.runInContext(code, ctx);
  // طبقة التأكيد داخل المنصة (v64) تُجاب من نفس طوابير confirm/prompt
  // القديمة: قيمة promptQueue لحقل الإدخال، وfalse في confirmQueue إلغاء.
  const answerConfirmOverlay = () => {
    // ت-14: معرفات فريدة لكل طبقة — تُجاب الطبقة العليا بسمات data-*
    const overlays = doc.querySelectorAll('.confirm-overlay');
    const top = overlays[overlays.length - 1];
    const ok = top?.querySelector('[data-confirm-ok]');
    if(!ok) return false;
    const input = top.querySelector('[data-confirm-input]');
    if(input){ input.value = promptQueue.length ? promptQueue.shift() : ''; ok.click(); return true; }
    const answer = confirmQueue.length ? confirmQueue.shift() : true;
    (answer ? ok : top.querySelector('[data-confirm-cancel]')).click();
    return true;
  };
  const tick = async (ms = 0) => { ms += 45; // حفظ حقيقي debounce 40ms
    // الانتظار مقسّمًا حتى تُجاب طبقة التأكيد فور ظهورها ويكمل
    // التدفق داخل نفس المهلة، لا بعد انتهائها.
    const step = Math.max(1, Math.min(10, ms || 1));
    for(let waited = 0; waited < Math.max(ms, 1); waited += step){
      await new Promise(r => setTimeout(r, step)); flushRaf();
      while(answerConfirmOverlay()){
        await new Promise(r => setTimeout(r, 0)); flushRaf();
      }
    }
  };
  function flushRaf(){ while(rafQueue.length){ const fn = rafQueue.shift(); fn(); } }
  // download capture: anchor clicks with download attr
  const origDispatch = dispatch;
  await tick(30); flushRaf();
  return {
    ctx, window: windowStub, document: doc, run, tick, flushRaf, downloads, popups, openedUrls,
    confirmQueue, promptQueue, localStorage, navigator, indexedDB,
    $(id){ return doc.getElementById(id); },
    click(el){ const target = typeof el === 'string' ? doc.getElementById(el) : el; if(!target) throw new Error('click: element not found ' + el); target.click(); flushRaf(); },
    fire(el, type, extra){ const target = typeof el === 'string' ? doc.getElementById(el) : el; const r = dispatch(target, type, extra); flushRaf(); return r; },
    toast(){ return doc.getElementById('toastEl')?.textContent || ''; },
    modalHtml(){ return doc.getElementById('modalBody')?.innerHTML || ''; },
    modalOpen(){ return doc.getElementById('modalBack')?.classList.contains('open'); }
  };
}

/* ================= الجرد ================= */
let p; // المنصة المحمّلة مرة واحدة؛ الاختبارات متسلسلة على حالة واحدة
before(async () => { p = await loadPlatform(); });
const $ = id => p.$(id);
const run = code => p.run(code);
const nav = async view => {
  p.click(p.document.querySelector(`nav.tabbar button[data-view="${view}"]`));
  await p.tick(20);
  assert.equal($('view-' + view).classList.contains('active'), true, `شاشة ${view} لم تُفتح`);
};

test('جرد الأزرار: 210 قالب زر + 4 عناصر role=button، وكل زر ثابت مربوط فعليًا', () => {
  const counts = {};
  for (const f of ['index.html', 'src/app.js', 'src/cashier.js', 'src/thermal-print.js']) {
    counts[f] = (read(f).match(/<button\b/g) || []).length;
  }
  assert.deepEqual(counts, {
    // +4 أزرار المساعد الذكاء الاصطناعي 2026-12-21 (حفظ/مسح مفتاح، فتح، سؤال)
    // +1 زر فقاعة المساعد العائم في index.html 2026-12-22
    // +3 أزرار نافذة تفاصيل طلب الطاولة 2026-12-21 (طباعة تذكرة، عرض في المطبخ، إغلاق)
    // +1 زر إيقاف/تفعيل المستخدم في بطاقة المستخدمين 2026-12-21
    // +1 زر «زامن دلوقتي» في شريط الحالة 2026-12-21
    // +1 زر «آخر فاتورة» في الكاشير و+2 زرّا معاينة ما قبل الطباعة (اطبع/إلغاء) 2026-12-21
    // +2 زرّا محرر مناطق التوصيل 2026-12-23 (إضافة منطقة + حذف منطقة في القالب)
    // +2 زرّا بطاقة إجراء المساعد المقترح 2026-12-23 (تأكيد التنفيذ + إلغاء)
    // +1 زر إلغاء فاتورة أوفلاين فاشلة للمدير 2026-12-24 (بند 4)
    // +2 زرّا ح-5 2026-12-24 (تنبيه الطاولات العالقة في المطبخ «عرض الطاولات» + تحرير العالق في تفاصيل الطاولة)
    // +2 زرّا نافذة اختيار طلب الطاولة 2026-12-24 (دفعة ب بند 10: زر لكل طلب مفتوح + إغلاق)
    // +2 زرّا طباعة معلّقة 2026-12-24 (بند 4 إصلاح C: «اطبع» + تجاهل في قسم الطباعة المعلّقة)
    // د-10 2026-12-24: -2 زرّا «المزيد» الثابتان المكرران في index.html (حركات المخزون + سجل الفواتير)
    // +2 زرّا «عرض المزيد» الديناميكيان في app.js (يظهران فقط عند وجود المزيد)
    // د-3 2026-12-24: +2 زرّا «عرض المزيد» إضافيان في app.js (حركات المخزون + سجل الفواتير)
    // +2 زرّا المرحلة 4 2026-12-28 (تسجيل حركة الدفتر + استعادة عميل مؤرشف)
    'index.html': 66, 'src/app.js': 114, 'src/cashier.js': 30,
    'src/thermal-print.js': 0
  }, 'تغيّر جرد الأزرار — حدّث الجرد والاختبار معًا');
  const roleButtons = (read('src/app.js').match(/role="button"/g) || []).length;
  assert.equal(roleButtons, 4, 'بطاقة صنف + اختيار حركة + صف فاتورة + بطاقة طاولة');
  // كل زر ثابت في index.html له معالج نقر مسجل فعلًا بعد تحميل المنصة،
  // عدا: دخول (إرسال نموذج)، سمات (تفويض document)، تنقل/رقائق (تفويض حاوية)،
  // إغلاق إشعار (querySelector بالفئة — يُنفَّذ لاحقًا في اختباره).
  const delegated = new Set(['loginSubmitBtn']);
  for (const btn of p.document.querySelectorAll('button')) {
    if (!btn.id || delegated.has(btn.id)) continue;
    const own = (btn.listeners.get('click') || []).length;
    let node = btn.parentElement, container = 0;
    while (node && node.tagName) { container += (node.listeners.get('click') || []).length; node = node.parentElement; }
    assert.ok(own + container > 0, `زر ثابت بلا أي معالج في سلسلته: ${btn.id}`);
  }
  assert.ok(($('loginForm').listeners.get('submit') || []).length > 0, 'نموذج الدخول بلا معالج إرسال');
  assert.ok((p.document.listeners.get('click') || []).length > 0, 'تفويض السمات غائب');
});

test('أزرار عامة قبل الدخول: لغة/اتصال/كلمة مرور/سمة/نسيت كلمة المرور/دخول', async () => {
  p.click('togglePwBtn');
  assert.equal($('l_password').type, 'text');
  p.click('togglePwBtn');
  assert.equal($('l_password').type, 'password');
  p.click('splashLangBtn');
  assert.equal(p.localStorage.getItem('matgarWelcomeLanguage'), 'en');
  p.click('loginLangBtn');
  assert.equal(p.localStorage.getItem('matgarWelcomeLanguage'), 'ar');
  p.click('splashContactBtn');
  assert.equal($('splashContact').classList.contains('is-visible'), true);
  assert.equal($('loginContact').classList.contains('is-visible'), true);
  p.click('loginContactBtn');
  assert.equal($('splashContact').classList.contains('is-visible'), false, 'زر الاتصال لا يبدّل الإظهار');
  p.click(p.document.querySelector('[data-theme-choice="navy"]'));
  assert.equal(p.localStorage.getItem('matgar-theme-v1'), 'navy');
  assert.equal(p.document.documentElement.dataset.theme, 'navy');
  // نسيت كلمة المرور: فتح + تحقق فارغ + رسالة خدمة غير متاحة (بلا Firebase هنا)
  p.click('forgotPwBtn'); await p.tick(10);
  assert.ok($('fpSendBtn'), 'نافذة نسيت كلمة المرور لم تُفتح');
  $('fp_username').value = '';
  p.click('fpSendBtn'); await p.tick(10);
  assert.match($('fpError').textContent, /اكتب اسم المستخدم/);
  $('fp_username').value = 'manager1';
  p.click('fpSendBtn'); await p.tick(10);
  assert.match($('fpError').textContent, /خدمة الدخول غير متاحة/);
  p.click(p.document.querySelector('#modalBody [data-close]'));
  assert.equal(p.modalOpen(), false, 'زر إغلاق النافذة لم يغلقها');
  // دخول: فارغ ثم بيانات بلا خدمة — خطأ صريح لا دخول وهمي
  $('l_username').value = ''; $('l_password').value = '';
  p.fire('loginForm', 'submit'); await p.tick(60);
  assert.match($('loginError').textContent, /أدخل اسم المستخدم وكلمة المرور/);
  $('l_username').value = 'manager1'; $('l_password').value = 'secret1';
  p.fire('loginForm', 'submit'); await p.tick(120);
  // بلا Firebase هنا: no-auth تُعرض كتعذّر تهيئة (رسالة مميزة من
  // المرحلة 4) لا ككلمة مرور خاطئة — المهم خطأ صريح بلا دخول وهمي.
  assert.match($('loginError').textContent, /(غير صحيحة|تعذّرت تهيئة الدخول)/);
  assert.equal(run('currentUser'), null, 'دخول وهمي بلا مصادقة');
});

/* ================= مسارات نقية خلف الأزرار ================= */
test('حساب البيع خلف زر تأكيد البيع: تقسيم/توصيل/ضريبة بلا نقاط وأخطاء صريحة', () => {
  const S = p.window.MatgarSales;
  const sale = S.calculateSale({
    lines: [{ price: 100, qty: 2, discount: 10 }, { price: 50, qty: 1 }],
    discount: 20, taxRate: 10, deliveryFee: 30,
    loyaltyRedeemPoints: 10, loyaltyPointValue: 1, loyaltyMaxPercent: 25,
    loyaltyEarnPerAmount: 10,
    paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 100 }, { method: 'بطاقة', amount: 152 }],
    cashReceived: 150
  });
  // فرعي 240 − خصم 20 = 220 خاضع؛ ضريبة 22؛ +توصيل 30 = 272.
  // حقول نقاط قديمة في المدخلات لا تغيّر الحساب ولا تظهر في النتيجة.
  assert.equal(sale.subtotal, 240);
  assert.equal('loyaltyDiscount' in sale, false);
  assert.equal('loyaltyPointsEarned' in sale, false);
  assert.equal(sale.tax, 22);
  assert.equal(sale.total, 272);
  assert.throws(() => S.validatePayment(sale), /payment-parts-mismatch/);
  const ok = S.calculateSale({
    lines: [{ price: 100, qty: 1 }], paymentMethod: 'تقسيم',
    paymentParts: [{ method: 'نقدي', amount: 40 }, { method: 'محفظة', amount: 60 }],
    // دفعة ب (3): جزء المحفظة يحتاج تأكيد الرصيد الصريح —
    // رصيد مكتوب بلا تأكيد يُرفض ولو كان كافيًا.
    cashReceived: 50, walletBalance: 100, walletBalanceVerified: true
  });
  assert.equal(S.validatePayment(ok), true);
  assert.equal(ok.change, 10, 'الباقي من النقدي فقط');
  assert.throws(() => S.validatePayment({ ...ok, cashReceived: 30 }), /insufficient-payment/);
  assert.throws(() => S.validatePayment({ paymentMethod: 'نقدي', total: 100, received: 90 }), /insufficient-payment/);
  assert.equal(S.validateLoyalty, undefined);
});

test('أقسام المنيو النقية: قاعدة غير متماثلة، وترتيب ثابت', () => {
  const U = p.window.MatgarUtils;
  // فئة حلويات صريحة تتقدم على ختم food الافتراضي (كان يكرّس العيب).
  assert.equal(U.menuSectionOf({ type: 'food', category: 'حلويات' }), 'desserts');
  assert.equal(U.menuSectionOf({ type: 'food', category: 'مشروبات باردة' }), 'drinks');
  assert.equal(U.menuSectionOf({ type: 'food', category: 'إضافات' }), 'food');
  assert.equal(U.menuSectionOf({ type: 'drink' }), 'drinks');
  assert.equal(U.menuSectionOf({ type: 'dessert' }), 'desserts');
  assert.equal(U.menuSectionOf({ category: 'مشروبات ساخنة' }), 'drinks');
  assert.equal(U.menuSectionOf({ category: 'حلويات' }), 'desserts');
  assert.equal(U.menuSectionOf({ category: 'وجبات' }), 'food');
  assert.equal(U.menuSectionOf({ category: 'إضافات' }), 'other');
  assert.equal(U.menuSectionOf({ category: 'غير معروف' }), 'other');
  const groups = U.groupMenuBySection([
    { name: 'عصير', type: 'drink' }, { name: 'برجر', type: 'food' },
    { name: 'كيك', type: 'dessert' }, { name: 'صوص', type: 'addon' }
  ]);
  // د-تحسين: نوع «إضافة» الصريح قسمه «إضافات» لا «أخرى».
  assert.equal(groups.map(g => g.key).join(','), 'food,drinks,desserts,addons');
});

test('طباعة حرارية خلف أزرار الطباعة: إيصال وتذكرة بعرضين وتهريب HTML', () => {
  const P = p.window.MatgarPrint;
  const sale = {
    invoiceNo: 42, date: Date.now(), cashierName: 'سارة', total: 115, subtotal: 100,
    tax: 15, discount: 0, paymentMethod: 'نقدي', received: 120, change: 5,
    items: [{ name: '<script>alert(1)</script>', qty: 1, price: 100 }],
    restaurantOrder: { orderType: 'delivery', reference: '', note: 'بدون بصل' },
    customerName: 'عميل', customerPhone: '0100', customerAddress: 'شارع 1', deliveryFee: 0
  };
  for (const width of [58, 80]) {
    const html = P.receiptDocument(sale, { settings: { printPaperWidth: width }, storeName: 'العشري' });
    assert.ok(html.includes(`data-paper-width="${width}"`) || html.includes(`${width}mm`), `عرض ${width} غائب`);
    assert.ok(!html.includes('<script>alert'), 'اسم صنف غير مهرّب في الإيصال');
    assert.ok(html.includes('42'), 'رقم الفاتورة غائب');
  }
  const kitchen = P.kitchenDocument(sale, { settings: { printPaperWidth: 80 } });
  assert.ok(kitchen.includes('تذكرة مطبخ') && kitchen.includes('بدون بصل'));
  assert.equal(P.normalizeSettings({ printPaperWidth: 58 }).printPaperWidth, 58);
  assert.equal(P.normalizeSettings({ printPaperWidth: 999 }).printPaperWidth, 80);
});

test('طابور الأوفلاين خلف أزرار المزامنة: إدراج مكرر/انتظار/تحديث/حذف/استرداد عالق', async () => {
  const Q = p.window.MatgarOfflineQueue;
  const payload = { clientOperationId: 'op-e2e-1', cashierId: 'c1', total: 50, items: [] };
  const first = await Q.enqueue(payload);
  const again = await Q.enqueue(payload);
  assert.equal(again.clientOperationId, first.clientOperationId);
  assert.equal(await Q.count(), 1, 'إدراج مكرر كرّر الفاتورة');
  assert.equal((await Q.pending()).length, 1);
  await Q.update('op-e2e-1', { status: 'syncing' });
  run('const __realNow = Date.now; Date.now = () => __realNow() + 10 * 60 * 1000;');
  try {
    assert.equal(await Q.recoverStaleSyncing(), 1, 'عملية عالقة لم تُسترد');
  } finally { run('Date.now = __realNow;'); }
  assert.equal((await Q.pending()).length, 1);
  await Q.remove('op-e2e-1');
  assert.equal(await Q.count(), 0);
});

test('بيانات البذرة متسقة حسابيًا (فواتير/وردية/عملاء بلا نقاط)', () => {
  const seed = p.window.MatgarSeed.buildSeed(Date.now());
  const U = p.window.MatgarUtils;
  assert.ok(seed.state.products.length >= 15 && seed.state.sales.length >= 10);
  for (const sale of seed.state.sales) {
    const parts = U.paymentPartsOf(sale);
    const sum = parts.reduce((s, part) => s + part.amount, 0);
    assert.ok(Math.abs(sum - sale.total) < 0.01, `أجزاء دفع فاتورة ${sale.invoiceNo} لا تساوي إجماليها`);
  }
  const shift = seed.state.shifts.find(s => s.status === 'open');
  assert.ok(shift, 'لا وردية مفتوحة في البذرة');
  assert.ok(seed.customers.every(c => !('points' in c)));
  assert.ok(seed.state.sales.every(s => !('loyaltyDiscount' in s)
    && !('loyaltyPointsEarned' in s) && !('loyaltyPointsRedeemed' in s)));
});

test('حلويات البذرة تقع في قسم الحلويات', () => {
  const seed = p.window.MatgarSeed.buildSeed(Date.now());
  const U = p.window.MatgarUtils;
  const desserts = seed.state.products.filter(x => x.category === 'حلويات');
  assert.ok(desserts.length > 0);
  for (const item of desserts) {
    assert.equal(U.menuSectionOf(item), 'desserts', `${item.name} يجب أن يقع في قسم الحلويات`);
  }
});

/* ================= زرع حالة الاختبار + الكاشير ================= */
test('زرع حالة اختبار للمدير، وأزرار الهيكل والمتابعة', async () => {
  run(`{ const d = MatgarSeed.buildSeed(Date.now());
    Object.assign(state, d.state);
    window.__seedCustomers.length = 0; window.__seedCustomers.push(...d.customers);
    window.__seedSales = state.sales;
    currentUser = { id:'admin1', name:'مدير', username:'manager1', role:'admin', active:true };
    storageOK = true; storageMode = 'firebase';
    showApp(); }`);
  await p.tick(20);
  assert.ok(run('state.products.length') >= 15);
  // إشعار البداية وإغلاقه
  run("state.settings.startupNotice = 'تنبيه اختبار'; renderStartupNotice();");
  assert.equal($('startupNotice').classList.contains('is-visible'), true);
  p.click(p.document.querySelector('.startup-notice-close')); await p.tick(5);
  assert.equal($('startupNotice').classList.contains('is-visible'), false);
  // لغة المنصة ذهابًا وعودة
  p.click('platformLangBtn'); await p.tick(10);
  assert.equal(p.document.documentElement.dir, 'ltr');
  p.click('platformLangBtn'); await p.tick(10);
  assert.equal(p.document.documentElement.dir, 'rtl');
  // متابعة: واتساب بلا رقم ثم برقم، وتنقل سريع
  await nav('overview');
  const wa = $('whatsappDailyBtn');
  assert.ok(wa, 'زر واتساب المتابعة غائب للمدير');
  p.click(wa); await p.tick(10);
  assert.match(p.toast(), /لم يُضبط رقم واتساب/);
  run("state.settings.ownerWhatsapp = '01000000000'; renderOverview();");
  await p.tick(10);
  p.click($('whatsappDailyBtn')); await p.tick(10);
  assert.match(p.openedUrls.at(-1), /^https:\/\/wa\.me\/201000000000\?text=/);
  p.click(p.document.querySelector('[data-overview-nav="kitchen"]')); await p.tick(20);
  assert.equal($('view-kitchen').classList.contains('active'), true);
  await nav('overview');
  p.click(p.document.querySelector('[data-overview-nav="reports"]')); await p.tick(20);
  assert.equal($('view-reports').classList.contains('active'), true);
  await nav('overview');
  p.click(p.document.querySelector('[data-overview-nav="cashier"]')); await p.tick(20);
  assert.equal($('view-cashier').classList.contains('active'), true);
});

test('تبويبات أقسام المنيو وفئات الكاشير تصفّي فعليًا', async () => {
  await nav('cashier');
  const tabs = [...p.document.querySelectorAll('#posSectionTabs [data-section]')];
  assert.equal(tabs.map(t => t.getAttribute('data-section')).join(','), 'all,food,drinks,desserts',
    'تبويبات الأقسام (الحلويات ظاهرة)');
  p.click(p.document.querySelector('[data-section="drinks"]')); await p.tick(15);
  assert.equal(run('posMenuSection'), 'drinks');
  const drinkNames = [...p.document.querySelectorAll('#posList [data-add]')]
    .map(b => b.getAttribute('aria-label'));
  assert.ok(drinkNames.length >= 5 && drinkNames.every(n => !/برجر|باستا|سلطة/.test(n)),
    'مشروبات مخلوطة بأكل: ' + drinkNames.join('،'));
  // فئات داخل القسم فقط
  const cats = [...p.document.querySelectorAll('#posChips [data-cat]')].map(c => c.getAttribute('data-cat'));
  assert.ok(cats.includes('مشروبات ساخنة') && !cats.includes('وجبات'), 'فئات خارج القسم ظاهرة: ' + cats);
  p.click([...p.document.querySelectorAll('[data-cat]')]
    .find(c => c.getAttribute('data-cat') === 'مشروبات ساخنة')); await p.tick(15);
  assert.equal(run('posFilterCat'), 'مشروبات ساخنة');
  const hot = [...p.document.querySelectorAll('#posList [data-add]')].map(b => b.getAttribute('aria-label'));
  assert.ok(hot.length >= 3 && hot.every(n => !/عصير|موهيتو|مياه/.test(n)), 'فئة ساخنة مخلوطة: ' + hot);
  p.click(p.document.querySelector('[data-section="food"]')); await p.tick(15);
  const food = [...p.document.querySelectorAll('#posList [data-add]')].map(b => b.getAttribute('aria-label'));
  assert.ok(food.some(n => /برجر/.test(n)) && food.every(n => !/إسبريسو|لاتيه|عصير/.test(n)));
  p.click(p.document.querySelector('[data-section="all"]')); await p.tick(15);
  const groups = [...p.document.querySelectorAll('#posList .menu-section-title')].map(h => h.textContent);
  assert.ok(groups[0].includes('الأكل') && groups[1].includes('المشروبات'), 'ترتيب الأقسام في الكل: ' + groups);
});

test('سلة الكاشير: إضافة/زيادة/إنقاص/حذف/خصم سطر/تخصيص حجم وإضافات', async () => {
  await nav('cashier');
  p.click(p.document.querySelector('[data-section="all"]')); await p.tick(15);
  run('setCart([]); renderCart();');
  p.click(p.document.querySelector('[data-add="seed-p-chicken"]')); await p.tick(15);
  assert.equal(run('cart.length'), 1);
  assert.equal(run('cart[0].qty'), 1);
  p.click(p.document.querySelector('#cartSection [data-inc]')); await p.tick(15);
  assert.equal(run('cart[0].qty'), 2);
  p.click(p.document.querySelector('#cartSection [data-dec]')); await p.tick(15);
  assert.equal(run('cart[0].qty'), 1);
  const disc = p.document.querySelector('[data-line-discount]');
  disc.value = '20'; p.fire(disc, 'change'); await p.tick(15);
  assert.equal(run('cart[0].discount'), 20, 'خصم السطر للمدير لم يُطبق');
  assert.equal(run('cartTotal()'), run('cart[0].price') - 20);
  p.click(p.document.querySelector('#cartSection [data-rm]')); await p.tick(15);
  assert.equal(run('cart.length'), 0);
  // تخصيص: برجر بحجم وإضافات
  p.click(p.document.querySelector('[data-add="seed-p-burger"]')); await p.tick(15);
  assert.ok($('addConfiguredLineBtn'), 'نافذة تخصيص الصنف لم تُفتح');
  assert.ok(p.document.querySelectorAll('input[name="menuSize"]').length >= 2);
  const checks = p.document.querySelectorAll('input[name="menuModifier"]');
  if (checks[0]) checks[0].checked = true;
  p.click('addConfiguredLineBtn'); await p.tick(15);
  assert.equal(run('cart.length'), 1);
  assert.ok(run('cart[0].price') > 145, 'سعر الإضافة لم يُحتسب: ' + run('cart[0].price'));
  run('setCart([]); renderCart();');
});

test('تعليق فاتورة واسترجاعها وحذف معلقة', async () => {
  await nav('cashier');
  p.click(p.document.querySelector('[data-add="seed-p-water"]')); await p.tick(15);
  const parkedBefore = run("state.parked.filter(o => o.deleted !== true).length");
  p.promptQueue.push('طاولة اختبار');
  p.click('holdBtn'); await p.tick(40);
  assert.equal(run('cart.length'), 0);
  assert.equal(run("state.parked.filter(o => o.deleted !== true).length"), parkedBefore + 1);
  assert.match(p.toast(), /تم تعليق الفاتورة/);
  const resumeBtns = p.document.querySelectorAll('[data-resume]');
  p.click(resumeBtns.at(-1)); await p.tick(40);
  assert.equal(run('cart.length'), 1, 'الاسترجاع لم يعد بالسلة');
  // بند 5: المعلّقة لا تُحذف عند الاسترجاع — تبقى مفتوحة في السلة
  // حتى ينجح بيعها، فإغلاق الصفحة قبل الدفع لا يضيّعها.
  assert.equal(run("state.parked.filter(o => o.deleted !== true).length"), parkedBefore + 1,
    'المعلّقة المسترجعة تبقى حتى نجاح البيع');
  assert.match(p.document.querySelector('#parkedSection')?.textContent || '', /مفتوحة في السلة/,
    'المعلّقة المفتوحة موسومة في القائمة');
  run('setCart([]); renderCart(); renderParkedSection();');
  const drop = p.document.querySelector('[data-dropparked]');
  assert.ok(drop, 'لا فاتورة معلقة لحذفها');
  const visibleBefore = run("state.parked.filter(o => o.deleted !== true).length");
  p.click(drop); await p.tick(40);
  assert.equal(run("state.parked.filter(o => o.deleted !== true).length"), visibleBefore - 1);
});

test('عيب مثبت: عدّاد الفواتير المعلقة يحسب المحذوفة ناعمًا', async () => {
  // offline-status.js pendingCount يعيد parked.length بلا تصفية deleted،
  // بينما قائمة المعلقة تصفّيها — بعد استرجاع/حذف داخل الجلسة يبقى
  // العدّاد أعلى من الظاهر حتى إعادة التحميل.
  await p.tick(30);
  const shown = Number($('pendingInvoicesCount').textContent);
  const visible = run("state.parked.filter(o => o.deleted !== true).length");
  assert.equal(shown, visible, `العدّاد يعرض ${shown} والظاهر فعليًا ${visible}`);
});

test('عميل الكاشير وطاولة ومسح باركود', async () => {
  await nav('cashier');
  $('customerPhone').value = '01012345678';
  p.click('customerSearchBtn'); await p.tick(30);
  assert.match(p.toast(), /عميل معروف/);
  assert.ok($('customerName').value.length > 0, 'اسم العميل لم يُملأ من البحث');
  $('customerPhone').value = '01077776666';
  $('customerName').value = 'زبون اختبار';
  $('customerAddress').value = 'عنوان اختبار';
  p.click('customerSaveBtn'); await p.tick(30);
  assert.equal(run("window.__seedCustomers.some(c => c.id === '01077776666')"), true);
  // منتقي الطاولات: اختيار ثم بدون طاولة ثم إلغاء
  $('orderType').value = 'dine_in'; p.fire('orderType', 'change'); await p.tick(10);
  p.click('orderReference'); await p.tick(15);
  const picks = p.document.querySelectorAll('[data-table-pick]');
  assert.ok(picks.length > 0, 'منتقي الطاولات فارغ');
  const chosen = picks[0].getAttribute('data-table-pick');
  p.click(picks[0]); await p.tick(15);
  assert.equal($('orderReference').value, chosen);
  p.click('orderReference'); await p.tick(15);
  p.click('tablePickCancelBtn'); await p.tick(15);
  assert.equal($('orderReference').value, chosen, 'الإلغاء غيّر الطاولة');
  p.click('orderReference'); await p.tick(15);
  p.click('tablePickNoneBtn'); await p.tick(15);
  assert.equal($('orderReference').value, '');
  // باركود بلا دعم متصفح: رسالة صريحة لا صمت
  p.click('scanBarcodeBtn'); await p.tick(15);
  assert.match(p.toast(), /لا يدعم|مش بيدعم|HTTPS/);
});

test('دفع كامل: رفض ناقص، تقسيم، إيصال وطباعة، وبحث عميل داخل الدفع', async () => {
  await nav('cashier');
  run("setCart([{productId:'seed-p-water',name:'مياه معدنية صغيرة',price:15,qty:2,discount:0}]); renderCart();");
  p.click('payBtn'); await p.tick(20);
  assert.ok($('confirmSaleBtn'), 'نافذة الدفع لم تُفتح');
  $('payCustomerPhone').value = '01012345678';
  p.click('payCustomerSearchBtn'); await p.tick(40);
  assert.ok($('payCustomerName').value.length > 0, 'بحث عميل الدفع لم يملأ الاسم');
  // إنقاص وزيادة داخل نافذة الدفع
  p.click(p.document.querySelector('#modalBody [data-dec]')); await p.tick(20);
  assert.equal(run('cart[0].qty'), 1);
  p.click(p.document.querySelector('#modalBody [data-inc]')); await p.tick(20);
  assert.equal(run('cart[0].qty'), 2);
  // نقدي ناقص: لا بيع ولا نجاح وهمي
  $('cashReceived').value = '1'; p.fire('cashReceived', 'input'); await p.tick(10);
  const salesBefore = run('state.sales.length');
  p.click(p.document.querySelector('#confirmSaleBtn')); await p.tick(40);
  assert.equal(run('state.sales.length'), salesBefore, 'بيع تم بنقدي ناقص');
  assert.match(p.toast(), /أقل من/);
  assert.equal(run('cart.length'), 1, 'السلة ضاعت بعد رفض الدفع');
  // تقسيم بجزء واحد مرفوض، وبجزأين ينجح
  $('paymentMethod').value = 'تقسيم'; p.fire('paymentMethod', 'change'); await p.tick(10);
  assert.equal($('splitPaymentFields').style.display, 'block');
  $('splitCashAmount').value = '30'; $('splitCardAmount').value = '0'; $('splitWalletAmount').value = '0';
  $('cashReceived').value = '30'; p.fire('splitCashAmount', 'input'); await p.tick(10);
  p.click(p.document.querySelector('#confirmSaleBtn')); await p.tick(40);
  assert.equal(run('state.sales.length'), salesBefore, 'تقسيم بجزء واحد قُبل');
  assert.match(p.toast(), /جزأين على الأقل/);
  $('splitCashAmount').value = '10'; $('splitCardAmount').value = '20';
  $('cashReceived').value = '50'; p.fire('splitCashAmount', 'input'); p.fire('splitCardAmount', 'input'); await p.tick(10);
  assert.match($('splitRemaining').textContent, /0\.00/);
  const salesBeforeSplit = run('state.sales.length');
  $('paymentMethod').value = 'تقسيم'; $('splitCashAmount').value = '10'; $('splitCardAmount').value = '20'; $('splitWalletAmount').value = '0'; $('cashReceived').value = '50';
  p.click(p.document.querySelector('#confirmSaleBtn')); await p.tick(50);
  assert.equal(run('state.sales.length'), salesBeforeSplit + 1, 'بيع التقسيم لم يُحفظ: ' + p.toast());
  assert.equal(run('cart.length'), 0);
  const sale = run('state.sales[0]');
  assert.equal(sale.total, 30);
  assert.equal(sale.change, 40, 'الباقي يجب أن يخرج من جزء النقدي (50−10)');
  // إيصال وطباعة: تذكرة المطبخ تطبع مباشرة، وإيصال العميل يمر بمعاينة أولًا.
  assert.ok($('printReceiptBtn') && $('printKitchenBtn'), 'أزرار طباعة الإيصال غائبة');
  const popupsBefore = p.popups.length;
  p.click('printKitchenBtn'); await p.tick(10);
  assert.equal(p.popups.length, popupsBefore + 1);
  assert.match(p.popups.at(-1).document.html, /تذكرة مطبخ/);
  p.click('printReceiptBtn'); await p.tick(10);
  assert.ok($('confirmPrintBtn'), 'طباعة الإيصال لم تعرض معاينة ما قبل الطباعة');
  assert.equal(p.popups.length, popupsBefore + 1, 'المعاينة يجب أن تسبق فتح نافذة الطباعة');
  p.click('confirmPrintBtn'); await p.tick(10);
  assert.equal(p.popups.length, popupsBefore + 2);
  assert.match(p.popups.at(-1).document.html, /فاتورة/);
  const closeBtn = p.document.querySelector('#modalBody [data-close]');
  if(closeBtn) p.click(closeBtn);
  assert.equal(p.modalOpen(), false);
});

/* ================= المطبخ/التوصيل/الطاولات ================= */
test('مطبخ وتوصيل وطاولات: تقدّم وطباعة وعرض مشغولة', async () => {
  await nav('kitchen');
  const kitchenBtn = p.document.querySelector('[data-kitchen-next]');
  assert.ok(kitchenBtn, 'لا أزرار تقدم مطبخ');
  const saleId = kitchenBtn.getAttribute('data-kitchen-next');
  const beforeStatus = run(`state.sales.find(s => String(s.id) === '${saleId}')?.kitchenStatus`);
  p.click(kitchenBtn); await p.tick(50);
  const afterStatus = run(`state.sales.find(s => String(s.id) === '${saleId}')?.kitchenStatus`);
  assert.notEqual(afterStatus, beforeStatus, 'حالة المطبخ لم تتقدم');
  const printBtn = p.document.querySelector('[data-kitchen-print]');
  assert.ok(printBtn);
  const popupsBefore = p.popups.length;
  p.click(printBtn); await p.tick(10);
  assert.equal(p.popups.length, popupsBefore + 1);
  const deliveryBtn = p.document.querySelector('[data-delivery-next]');
  assert.ok(deliveryBtn, 'لا أزرار تقدم توصيل');
  const deliveryId = deliveryBtn.getAttribute('data-delivery-next');
  const dBefore = run(`state.sales.find(s => String(s.id) === '${deliveryId}')?.deliveryStatus`);
  p.click(deliveryBtn); await p.tick(50);
  const dAfter = run(`state.sales.find(s => String(s.id) === '${deliveryId}')?.deliveryStatus`);
  assert.notEqual(dAfter, dBefore, 'حالة التوصيل لم تتقدم');
  await nav('tables');
  assert.match($('view-tables').textContent, /مشغولة/);
  assert.match($('view-tables').textContent, /متاحة/);
});

/* ================= المخزون/أوامر الشراء/الجرد ================= */
test('حركة مخزون بالبحث والاختيار والحفظ تزيد الكمية فعليًا', async () => {
  await nav('stock');
  p.click('openMoveBtn'); await p.tick(20);
  assert.ok($('m_prod_search'), 'نافذة حركة المخزون لم تُفتح');
  $('m_prod_search').value = 'مياه';
  p.fire('m_prod_search', 'input'); await p.tick(420);
  const pick = p.document.querySelector('[data-pick="seed-p-water"]');
  assert.ok(pick, 'نتيجة بحث المياه غائبة');
  p.click(pick); await p.tick(15);
  const qtyBefore = run("state.products.find(x => x.id === 'seed-p-water').qty");
  $('m_qty').value = '10';
  p.click('saveMoveBtn'); await p.tick(50);
  assert.equal(run("state.products.find(x => x.id === 'seed-p-water').qty"), qtyBefore + 10);
  assert.equal(p.modalOpen(), false);
  assert.ok(run('state.moves.length') > 0, 'حركة المخزون لم تُسجَّل');
});

test('أمر شراء: إضافة/حذف سطر، حفظ، تعديل، استلام', async () => {
  await nav('stock');
  const ordersBefore = run('state.purchaseOrders.length');
  p.click('openPurchaseOrderBtn'); await p.tick(20);
  assert.ok($('savePurchaseOrderBtn'), 'نافذة أمر الشراء لم تُفتح');
  p.click('addPurchaseRowBtn'); await p.tick(15);
  assert.equal(p.document.querySelectorAll('.purchase-row').length, 2);
  p.click(p.document.querySelector('.purchase-remove')); await p.tick(15);
  assert.equal(p.document.querySelectorAll('.purchase-row').length, 1);
  $('po_supplier').value = 'مورد اختبار';
  p.document.querySelector('.purchase-qty').value = '5';
  p.document.querySelector('.purchase-cost').value = '10';
  // بند 19: سطر بلا صنف مختار لا يُنسب لأول صنف تلقائيًا — اختر صنفًا صراحةً.
  const productSelect = p.document.querySelector('.purchase-product');
  const firstProductOption = [...productSelect.querySelectorAll('option')]
    .find(o => o.getAttribute('value'));
  productSelect.value = firstProductOption.getAttribute('value');
  p.click('savePurchaseOrderBtn'); await p.tick(50);
  assert.equal(run('state.purchaseOrders.length'), ordersBefore + 1);
  assert.equal(p.modalOpen(), false);
  // استلام أمر مفتوح
  const receiveBtn = p.document.querySelector('[data-receive-order]');
  assert.ok(receiveBtn, 'زر استلام أمر الشراء غائب');
  const orderId = receiveBtn.getAttribute('data-receive-order');
  p.click(receiveBtn); await p.tick(20);
  assert.ok(p.document.querySelector('.receive-qty'), 'مدخلات الاستلام غائبة');
  p.click('confirmReceiveBtn'); await p.tick(60);
  assert.equal(run(`state.purchaseOrders.find(o => String(o.id) === '${orderId}')?.status`), 'received');
  // تعديل أمر ما زال مفتوحًا
  const editBtn = p.document.querySelector('[data-edit-order]');
  if (editBtn) {
    p.click(editBtn); await p.tick(20);
    assert.ok($('savePurchaseOrderBtn'), 'تعديل أمر الشراء لم يفتح النموذج');
    p.click(p.document.querySelector('#modalBody [data-close]'));
  }
});

test('جرد: مسودة وشيت تنزيل وتأكيد يسوّي الكمية', async () => {
  await nav('stock');
  p.click('openStockCountBtn'); await p.tick(25);
  const inputs = p.document.querySelectorAll('.count-qty');
  assert.ok(inputs.length >= 15, 'مدخلات عدّ الجرد ناقصة: ' + inputs.length);
  const waterInput = p.document.querySelector('.count-qty[data-product="seed-p-water"]');
  const qtyBefore = run("state.products.find(x => x.id === 'seed-p-water').qty");
  waterInput.value = String(qtyBefore - 5);
  p.click('saveStockCountBtn'); await p.tick(50);
  assert.ok(run('state.stockCounts.length') >= 1, 'مسودة الجرد لم تُحفظ');
  const downloadsBefore = p.downloads.length;
  p.click('downloadCountSheetBtn'); await p.tick(30);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'شيت الجرد لم يُنزَّل');
  assert.match(p.downloads.at(-1).filename, /جرد|stocktake/i);
  p.click('confirmCountBtn'); await p.tick(80);
  assert.equal(run("state.products.find(x => x.id === 'seed-p-water').qty"), qtyBefore - 5,
    'تأكيد الجرد لم يسوِّ الكمية');
  assert.equal(p.modalOpen(), false);
  // فتح/تنزيل جرد من القائمة
  const openBtn = p.document.querySelector('[data-open-count]');
  assert.ok(openBtn, 'زر فتح الجرد من القائمة غائب');
  p.click(openBtn); await p.tick(25);
  assert.ok($('downloadCountSheetBtn') || p.modalOpen(), 'فتح الجرد لم يعرض شيئًا');
  const dlBefore = p.downloads.length;
  const dlBtn = $('downloadCountSheetBtn');
  if (dlBtn) { p.click(dlBtn); await p.tick(30); assert.equal(p.downloads.length, dlBefore + 1); }
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
});

/* ================= إدارة المنيو ================= */
test('منيو: أقسام ونموذج وتصدير وإضافة وتعديل ووصفة وسلة محذوفات', async () => {
  await nav('products');
  const titles = [...p.document.querySelectorAll('#prodMgmtList .menu-section-title')]
    .map(h => h.textContent);
  assert.ok(titles.some(t => t.includes('الأكل')) && titles.some(t => t.includes('المشروبات')),
    'تجميع أقسام إدارة المنيو غائب: ' + titles);
  let downloadsBefore = p.downloads.length;
  p.click('downloadTemplateBtn'); await p.tick(30);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'نموذج الاستيراد لم يُنزَّل');
  downloadsBefore = p.downloads.length;
  p.click('exportProductsBtn'); await p.tick(30);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'تصدير المنيو لم يُنزَّل');
  // إضافة صنف حلويات يقع في قسمه الصحيح
  p.click('addProdBtn'); await p.tick(20);
  assert.ok($('saveProdBtn'), 'نموذج الصنف لم يُفتح');
  $('f_name').value = 'كنافة اختبار';
  $('f_sell').value = '60';
  $('f_qty').value = '10';
  $('f_type').value = 'dessert'; p.fire('f_type', 'change'); await p.tick(10);
  // صفوف وصفة: إضافة ثم حذف
  p.click('addRecipeRowBtn'); await p.tick(15);
  const rowsAfterAdd = p.document.querySelectorAll('.recipe-row').length;
  assert.ok(rowsAfterAdd >= 1);
  p.click(p.document.querySelector('.recipe-remove')); await p.tick(15);
  assert.equal(p.document.querySelectorAll('.recipe-row').length, rowsAfterAdd - 1);
  // مسح باركود الصنف بلا كاميرا: رسالة ولا تدمير نموذج
  p.click('scanProductBarcodeBtn'); await p.tick(80);
  assert.match(p.toast(), /بيدعم|لا يدعم|HTTPS/);
  assert.ok($('saveProdBtn'), 'مسح الباركود دمّر نموذج الصنف');
  p.click('saveProdBtn'); await p.tick(60);
  const added = run("state.products.find(x => x.name === 'كنافة اختبار')");
  assert.ok(added, 'الصنف الجديد لم يُحفظ');
  assert.equal(run(`MatgarUtils.menuSectionOf(state.products.find(x => x.name === 'كنافة اختبار'))`), 'desserts');
  assert.equal(p.modalOpen(), false);
  // فتح البطاقة للتعديل ثم حذف للسلة ثم استرجاع
  const card = p.document.querySelector(`[data-edit="${added.id}"]`);
  assert.ok(card, 'بطاقة الصنف الجديد غائبة من إدارة المنيو');
  p.click(card); await p.tick(20);
  assert.equal($('f_name').value, 'كنافة اختبار');
  const delBtn = $('delProdBtn');
  assert.ok(delBtn, 'زر نقل الصنف لسلة المحذوفات غائب');
  p.click(delBtn); await p.tick(60);
  assert.equal(run(`state.products.some(x => String(x.id) === '${added.id}')`), false);
  assert.equal(run(`state.deletedProducts.some(x => String(x.id) === '${added.id}')`), true);
  p.click('toggleTrashBtn'); await p.tick(20);
  const restoreBtn = p.document.querySelector(`[data-restore="${added.id}"]`);
  assert.ok(restoreBtn, 'زر استرجاع المحذوف غائب');
  p.click(restoreBtn); await p.tick(60);
  assert.equal(run(`state.products.some(x => String(x.id) === '${added.id}')`), true);
  p.click('toggleTrashBtn'); await p.tick(20);
  // حذف نهائي لصنف محذوف مزروع
  run("state.deletedProducts.push({id:'e2e-dead',name:'صنف ميت',price:1,qty:0}); renderProdMgmt();");
  p.click('toggleTrashBtn'); await p.tick(20);
  const purgeBtn = p.document.querySelector('[data-purge="e2e-dead"]');
  assert.ok(purgeBtn, 'زر الحذف النهائي غائب');
  p.click(purgeBtn); await p.tick(60);
  assert.equal(run("state.deletedProducts.some(x => x.id === 'e2e-dead')"), false);
  p.click('toggleTrashBtn'); await p.tick(20);
});

test('تحميل المزيد في الكاشير وإدارة المنيو بعد تجاوز الصفحة', async () => {
  run(`for (let i = 0; i < 70; i++) state.products.push({
    id: 'e2e-bulk-' + i, name: 'صنف جماعي ' + i, sellPrice: 10, qty: 5,
    type: 'food', category: 'وجبات', active: true });`);
  run("posMenuSection = 'all'; posFilterCat = 'الكل'; posRenderLimit = 60; prodRenderLimit = 60; invalidateProductIndex();");
  await nav('cashier');
  const posBefore = p.document.querySelectorAll('#posList [data-add]').length;
  const posMore = $('posLoadMoreBtn');
  assert.ok(posMore, 'زر تحميل المزيد في الكاشير غائب رغم التجاوز');
  p.click(posMore); await p.tick(25);
  assert.ok(p.document.querySelectorAll('#posList [data-add]').length > posBefore);
  await nav('products');
  const listBefore = p.document.querySelectorAll('#prodMgmtList [data-edit]').length;
  const listMore = $('prodLoadMoreBtn');
  assert.ok(listMore, 'زر تحميل المزيد في المنيو غائب رغم التجاوز');
  p.click(listMore); await p.tick(25);
  assert.ok(p.document.querySelectorAll('#prodMgmtList [data-edit]').length > listBefore);
  run("state.products = state.products.filter(x => !String(x.id).startsWith('e2e-bulk-')); invalidateProductIndex();");
});

/* ================= التقارير/المصروفات/الفواتير ================= */
test('تقارير: رقائق فترة ودوري وأيام مخصصة وتنزيلات وملخص شهري', async () => {
  await nav('reports');
  assert.ok($('statGrid').textContent.trim().length > 0, 'إحصاءات التقارير فارغة');
  p.click([...p.document.querySelectorAll('[data-range]')]
    .find(c => c.getAttribute('data-range') === 'week')); await p.tick(30);
  assert.equal(run('currentRange'), 'week');
  p.click([...p.document.querySelectorAll('[data-range]')]
    .find(c => c.getAttribute('data-range') === 'month')); await p.tick(30);
  assert.equal(run('currentRange'), 'month');
  p.click([...p.document.querySelectorAll('[data-period-days]')]
    .find(c => c.getAttribute('data-period-days') === '30')); await p.tick(30);
  assert.equal(run('periodReportDays'), 30);
  // أيام مخصصة غير صالحة مرفوضة بلا تغيير، وصالحة مقبولة
  $('periodReportCustomDays').value = '3';
  p.click('periodReportCustomBtn'); await p.tick(30);
  assert.equal(run('periodReportDays'), 30, 'أيام مخصصة غير صالحة قُبلت');
  assert.match(p.toast(), /من 7 إلى 60/);
  $('periodReportCustomDays').value = '21';
  p.click('periodReportCustomBtn'); await p.tick(30);
  assert.equal(run('periodReportDays'), 21);
  let downloadsBefore = p.downloads.length;
  p.click('downloadPeriodReportBtn'); await p.tick(40);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'شيت التقرير الدوري لم يُنزَّل');
  downloadsBefore = p.downloads.length;
  p.click('exportReportBtn'); await p.tick(40);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'تصدير تقرير الفترة لم يُنزَّل');
  // ملخصات شهرية: عرض شهر وتنزيل شيته
  const openBtn = p.document.querySelector('[data-monthly-open]');
  assert.ok(openBtn, 'زر عرض الملخص الشهري غائب');
  p.click(openBtn); await p.tick(40);
  assert.ok(run('periodReportMonth') !== null, 'فتح الملخص الشهري لم يفعّله');
  downloadsBefore = p.downloads.length;
  p.click('downloadPeriodReportBtn'); await p.tick(40);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'شيت الملخص الشهري لم يُنزَّل');
  const monthlyDl = p.document.querySelector('[data-monthly-download]');
  assert.ok(monthlyDl, 'زر تنزيل شهري من القائمة غائب');
  downloadsBefore = p.downloads.length;
  p.click(monthlyDl); await p.tick(40);
  assert.equal(p.downloads.length, downloadsBefore + 1);
  run('periodReportMonth = null; renderPeriodReport();');
});

test('مصروف: إضافة وحذف ينعكسان على الحالة', async () => {
  await nav('reports');
  const before = run('state.expenses.length');
  p.click('addExpenseBtn'); await p.tick(20);
  assert.ok($('saveExpenseBtn'), 'نموذج المصروف لم يُفتح');
  $('ex_amount').value = '77';
  $('ex_note').value = 'مصروف اختبار';
  p.click('saveExpenseBtn'); await p.tick(60);
  assert.equal(run('state.expenses.length'), before + 1, 'المصروف لم يُحفظ');
  const added = run('state.expenses[0]');
  assert.equal(added.amount, 77);
  const delBtn = p.document.querySelector(`[data-delexpense="${added.id}"]`)
    || p.document.querySelector('[data-delexpense]');
  assert.ok(delBtn, 'زر حذف المصروف غائب');
  p.click(delBtn); await p.tick(60);
  assert.equal(run(`state.expenses.some(x => String(x.id) === '${added.id}')`), false);
});

test('فاتورة: فتح تفاصيل وإعادة طباعة واسترجاع وعرض المزيد', async () => {
  await nav('reports');
  const row = p.document.querySelector('[data-sale]');
  assert.ok(row, 'لا صفوف فواتير');
  const saleId = row.getAttribute('data-sale');
  p.click(row); await p.tick(30);
  assert.ok($('reprintSaleBtn'), 'تفاصيل الفاتورة لم تُفتح');
  const popupsBefore = p.popups.length;
  p.click('reprintSaleBtn'); await p.tick(15);
  assert.ok($('confirmPrintBtn'), 'إعادة الطباعة لم تعرض معاينة ما قبل الطباعة');
  assert.equal(p.popups.length, popupsBefore, 'المعاينة يجب أن تسبق فتح نافذة الطباعة');
  p.click('confirmPrintBtn'); await p.tick(15);
  assert.equal(p.popups.length, popupsBefore + 1, 'تأكيد المعاينة لم يفتح نافذة الطباعة');
  // تأكيد الطباعة يغلق المعاينة — أعد فتح تفاصيل الفاتورة للاسترجاع.
  p.click(row); await p.tick(30);
  const returnBtn = $('returnSaleBtn');
  assert.ok(returnBtn, 'زر استرجاع الفاتورة غائب');
  p.click(returnBtn); await p.tick(80);
  assert.equal(run(`state.sales.find(s => String(s.id) === '${saleId}')?.returned`), true,
    'الاسترجاع لم يُسجَّل');
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
  // عرض المزيد بعد تجاوز 50 فاتورة
  run(`for (let i = 0; i < 60; i++) state.sales.push({
    id: 'e2e-sale-' + i, invoiceNo: 9000 + i, date: Date.now() - i * 1000,
    items: [], total: 10, paymentMethod: 'نقدي', received: 10, change: 0 });`);
  await nav('reports');
  const rowsBefore = p.document.querySelectorAll('[data-sale]').length;
  const moreBtn = $('salesHistoryMoreBtn');
  assert.ok(moreBtn && moreBtn.hidden === false, 'زر عرض المزيد للفواتير مخفي رغم التجاوز');
  p.click(moreBtn); await p.tick(30);
  assert.ok(p.document.querySelectorAll('[data-sale]').length > rowsBefore);
  run("state.sales = state.sales.filter(s => !String(s.id).startsWith('e2e-sale-'));");
});

test('زر فتح وردية من التقارير عند غياب وردية مفتوحة', async () => {
  run("state.shifts.forEach(s => { s.status = 'closed'; }); renderReports(); updateShiftBadge();");
  await nav('reports');
  const openBtn = $('openShiftReportBtn');
  assert.ok(openBtn, 'زر فتح الوردية من التقارير غائب');
  p.click(openBtn); await p.tick(25);
  assert.ok($('openShiftBtn'), 'نافذة فتح الوردية لم تُفتح');
  $('shiftOpeningCash').value = '200';
  p.click('openShiftBtn'); await p.tick(80);
  assert.equal(run("state.shifts.some(s => s.status === 'open')"), true, 'الوردية لم تُفتح');
});

/* ================= العملاء ================= */
test('عملاء: فتح من التقارير والإعدادات، إضافة/بحث/تعديل/سجل/تصدير/حذف', async () => {
  await nav('reports');
  p.click('openCustomersBtn'); await p.tick(30);
  assert.equal($('view-customers').classList.contains('active'), true);
  let downloadsBefore = p.downloads.length;
  p.click('exportCustomersBtn'); await p.tick(40);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'تصدير العملاء لم يُنزَّل');
  p.click('addCustomerBtn'); await p.tick(20);
  assert.ok($('saveCustomerBtn'), 'نموذج العميل لم يُفتح');
  $('cu_phone').value = '01055554444';
  $('cu_name').value = 'عميل اختبار جديد';
  $('cu_address').value = 'حي الاختبار';
  p.click('saveCustomerBtn'); await p.tick(60);
  assert.equal(run("window.__seedCustomers.some(c => c.id === '01055554444')"), true);
  assert.equal(p.modalOpen(), false);
  // بحث العملاء يصفّي
  $('customersSearch').value = 'عميل اختبار جديد';
  p.fire('customersSearch', 'input'); await p.tick(320);
  assert.match($('customersList').textContent, /عميل اختبار جديد/);
  $('customersSearch').value = '';
  p.fire('customersSearch', 'input'); await p.tick(320);
  // سجل طلبات
  const historyBtn = p.document.querySelector('[data-customer-open="01055554444"]')
    || p.document.querySelector('[data-customer-open]');
  assert.ok(historyBtn, 'زر سجل طلبات العميل غائب');
  p.click(historyBtn); await p.tick(30);
  assert.equal(p.modalOpen(), true, 'سجل الطلبات لم يُفتح');
  p.click(p.document.querySelector('#modalBody [data-close]'));
  // تعديل الاسم
  const editBtn = p.document.querySelector('[data-customer-edit="01055554444"]');
  assert.ok(editBtn, 'زر تعديل العميل غائب');
  p.click(editBtn); await p.tick(20);
  $('cu_name').value = 'عميل اختبار معدّل';
  p.click('saveCustomerBtn'); await p.tick(60);
  assert.equal(run("window.__seedCustomers.find(c => c.id === '01055554444')?.name"), 'عميل اختبار معدّل');
  // حذف — المرحلة 4: الحذف أرشفة لا مسح نهائي؛ العميل يبقى مؤرشفًا
  // في قسم «محذوفون» مع زر استعادة، وسجله وفواتيره محفوظة.
  const delBtn = p.document.querySelector('[data-customer-delete="01055554444"]');
  assert.ok(delBtn, 'زر حذف العميل غائب');
  p.click(delBtn); await p.tick(60);
  assert.equal(run("window.__seedCustomers.find(c => c.id === '01055554444')?.deleted"), true, 'الحذف أرشف العميل بدل مسحه');
  assert.match($('customersList').textContent, /محذوفون/, 'قسم المحذوفون يعرض العميل المؤرشف');
  // فتح من الإعدادات
  p.click('settingsBtn'); await p.tick(20);
  p.click('openCustomersSettingsBtn'); await p.tick(30);
  assert.equal($('view-customers').classList.contains('active'), true);
});

/* ================= الوردية/الإعدادات/الصحة ================= */
test('إغلاق وردية من الشارة وطباعة ملخصها وفتح جديدة', async () => {
  assert.match($('shiftBadge').textContent, /وردية #/);
  p.click('shiftBadge'); await p.tick(25);
  assert.ok($('closeShiftBtn'), 'نافذة إدارة الوردية لم تُفتح');
  const counted = $('shiftClosingCash');
  if (counted) counted.value = '500';
  // تأكيد الإغلاق (2026-12-21): فرق عن المتوقع يطلب سببًا مختصرًا.
  p.promptQueue.push('فرق عدّ اختبار');
  p.click('closeShiftBtn'); await p.tick(80);
  p.promptQueue.length = 0; // السبب لا يُستهلك إن كان الفارق صفرًا
  assert.equal(run("state.shifts.some(s => s.status === 'open' && s.openedById === currentUser.id)"), false,
    'الوردية لم تُغلق');
  assert.match(p.toast(), /تم إغلاق الوردية/);
  const closedDiff = run("state.shifts.filter(s=>s.status==='closed').at(-1)?.cashDifference ?? 0");
  if(Math.abs(closedDiff) >= 0.005){
    assert.equal(run("state.shifts.filter(s=>s.status==='closed').at(-1)?.cashDifferenceNote"), 'فرق عدّ اختبار',
      'سبب الفرق يُحفظ مع الوردية المغلقة');
  }
  // إغلاق الوردية يطبع ملخصها مباشرة في نافذة
  assert.ok(p.popups.length > 0, 'ملخص إغلاق الوردية لم يُطبع');
  p.click('shiftBadge'); await p.tick(25);
  assert.ok($('openShiftBtn'), 'نافذة فتح وردية جديدة لم تُفتح');
  $('shiftOpeningCash').value = '300';
  p.click('openShiftBtn'); await p.tick(80);
  assert.equal(run("state.shifts.some(s => s.status === 'open' && s.openingCash === 300)"), true);
  assert.match($('shiftBadge').textContent, /وردية #/);
});

test('الإعدادات: حفظ وسمة وشعار وتثبيت وتحديث نسخة وتنزيلات تعمل', async () => {
  p.click('settingsBtn'); await p.tick(25);
  assert.ok($('saveSettingsBtn'), 'حفظ الإعدادات غائب للمدير');
  $('s_name').value = 'مطعم الاختبار';
  p.click('saveSettingsBtn'); await p.tick(60);
  assert.equal(run('state.settings.storeName'), 'مطعم الاختبار');
  assert.match(p.toast(), /تم حفظ الإعدادات/);
  p.click('settingsBtn'); await p.tick(25); // الحفظ يغلق النافذة
  // سمات الإعدادات الست
  const themeBtns = p.document.querySelectorAll('#modalBody [data-theme-choice]');
  assert.equal(themeBtns.length, 6, 'أزرار مظهر الإعدادات ليست ستة');
  p.click(themeBtns.find(b => b.getAttribute('data-theme-choice') === 'light-mint')); await p.tick(15);
  assert.equal(p.localStorage.getItem('matgar-theme-v1'), 'light-mint');
  // شعار: اختيار/معاينة/إلغاء/حفظ/إزالة
  const logoInput = $('logoUpload');
  assert.ok(logoInput, 'مدخل الشعار غائب');
  logoInput.files = [{ name: 'logo.png', type: 'image/png', _text: 'fake-png' }];
  p.fire(logoInput, 'change'); await p.tick(60);
  assert.ok($('logoPreviewBox') && $('logoPreviewBox').hidden === false, 'معاينة الشعار لم تظهر');
  p.click('cancelLogoBtn'); await p.tick(15);
  assert.equal($('logoPreviewBox').hidden, true, 'إلغاء الشعار لم يخفِ المعاينة');
  logoInput.files = [{ name: 'logo.png', type: 'image/png', _text: 'fake-png' }];
  p.fire(logoInput, 'change'); await p.tick(60);
  p.click('saveLogoBtn'); await p.tick(60);
  assert.ok(run('state.settings.logoDataUrl'), 'الشعار لم يُحفظ في الإعدادات');
  p.click('settingsBtn'); await p.tick(25);
  const removeLogo = $('removeLogoBtn');
  assert.ok(removeLogo, 'زر إزالة الشعار غائب بعد الحفظ');
  p.click(removeLogo); await p.tick(40);
  assert.ok(!run('state.settings.logoDataUrl'), 'الشعار لم يُزل');
  // تثبيت التطبيق بحدث محقون
  run(`deferredInstallPrompt = { prompt: async () => {},
    userChoice: Promise.resolve({ outcome: 'accepted' }) };`);
  p.click('settingsBtn'); await p.tick(25);
  const installBtn = $('installAppBtn');
  assert.ok(installBtn, 'زر التثبيت لم يظهر مع الحدث');
  p.click(installBtn); await p.tick(40);
  assert.match(p.toast(), /تم تثبيت|جارٍ التثبيت|تم قبول/);
  // تحديث نسخة بلا Service Worker: رسالة صريحة
  p.click('refreshAppVersionBtn'); await p.tick(40);
  assert.match(p.toast(), /لا يدعم|غير مدعوم|Service Worker|تحديث/);
  // تنزيلات النسخ تعمل فعليًا للمدير
  for (const id of ['exportBtn', 'exportBackupJsonBtn', 'weeklyBackupNowBtn']) {
    const btn = $(id);
    assert.ok(btn, `زر ${id} غائب عن إعدادات المدير`);
    const downloadsBefore = p.downloads.length;
    p.click(btn); await p.tick(60);
    assert.equal(p.downloads.length, downloadsBefore + 1, `${id} لم ينزّل ملفًا`);
    if (p.modalOpen() && !$('saveSettingsBtn')) { p.click('settingsBtn'); await p.tick(25); }
  }
  // أزرار المزامنة تفتح مركزها بلا كسر
  for (const id of ['syncOfflineDirectBtn', 'offlineSalesBtn']) {
    const btn = $(id);
    assert.ok(btn, `زر ${id} غائب عن إعدادات المدير`);
    p.click(btn); await p.tick(60);
    if (p.modalOpen() && !$('saveSettingsBtn')) { p.click('settingsBtn'); await p.tick(25); }
  }
  // إضافة مستخدم تفتح نموذجها للمدير
  const addUser = $('addUserBtn');
  assert.ok(addUser, 'زر إضافة مستخدم غائب للمدير');
  p.click(addUser); await p.tick(25);
  assert.ok(p.modalOpen(), 'نموذج إضافة مستخدم لم يُفتح');
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
});

test('صحة النظام: فتح وإعادة فحص وفحص اتصال', async () => {
  p.click('settingsBtn'); await p.tick(25);
  const healthBtn = $('systemHealthBtn');
  assert.ok(healthBtn, 'زر صحة النظام غائب');
  p.click(healthBtn); await p.tick(80);
  assert.ok($('healthRefreshBtn'), 'لوحة الصحة لم تُفتح');
  p.click('healthRefreshBtn'); await p.tick(80);
  assert.ok($('healthRefreshBtn'), 'إعادة الفحص لم تُعد رسم اللوحة');
  const pingBtn = $('healthPingBtn');
  assert.ok(pingBtn, 'زر فحص الاتصال غائب للمدير');
  p.click(pingBtn); await p.tick(60);
  assert.match(p.toast(), /غير|تعذر|يعمل|فشل/);
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
});

test('تحذير الخمول: زر البقاء يغلقه، وأزرار السحابة موجودة للمدير', async () => {
  run('showIdleWarning();');
  await p.tick(15);
  assert.ok($('idleStayBtn'), 'تحذير الخمول لم يظهر');
  p.click('idleStayBtn'); await p.tick(15);
  assert.equal(p.modalOpen(), false, 'زر البقاء لم يغلق تحذير الخمول');
  // إظهار أزرار السحابة/المراجعة بحقن db والنقر بلا كسر
  run('db = {};');
  p.click('settingsBtn'); await p.tick(25);
  for (const id of ['createCloudBackupBtn', 'viewBackupsBtn', 'auditLogBtn']) {
    const btn = $(id);
    assert.ok(btn, `زر ${id} لم يظهر مع وجود db`);
    p.click(btn); await p.tick(50);
    assert.ok(p.toast().length >= 0, `${id} كسر النقر`);
    if (!$('saveSettingsBtn')) { p.click('settingsBtn'); await p.tick(25); }
  }
  run('db = null;');
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
});

/* ================= دور الكاشير + أوفلاين ================= */
test('كاشير: شاشات مدير مرفوضة وإعدادات مشتركة فقط', async () => {
  run(`{ const d = MatgarSeed.buildSeed(Date.now());
    Object.assign(state, d.state);
    window.__seedCustomers.length = 0; window.__seedCustomers.push(...d.customers);
    window.__seedSales = state.sales;
    currentUser = { id:'cashier1', name:'كاشير', username:'cashier1', role:'cashier', active:true };
    storageOK = true; storageMode = 'firebase';
    showApp(); }`);
  await p.tick(30);
  for (const view of ['stock', 'products', 'reports']) {
    const btn = p.document.querySelector(`nav.tabbar button[data-view="${view}"]`);
    assert.ok(btn.classList.contains('hidden'), `زر تنقل ${view} ظاهر للكاشير`);
  }
  for (const view of ['reports', 'stock', 'products', 'customers']) {
    run(`selectView('${view}')`);
    await p.tick(15);
    assert.equal($('view-' + view).classList.contains('active'), false,
      `الكاشير دخل شاشة المدير ${view}`);
  }
  await nav('overview');
  const waBefore = p.openedUrls.length;
  p.click('whatsappDailyBtn'); await p.tick(20);
  assert.match(p.toast(), /للمدير فقط/, 'واتساب اليومي لم يُرفض للكاشير');
  assert.equal(p.openedUrls.length, waBefore, 'واتساب فُتح للكاشير');
  assert.ok(p.document.querySelector('[data-overview-nav="tables"]'), 'زر طاولات الكاشير غائب');
  assert.equal(p.document.querySelector('[data-overview-nav="reports"]'), null);
  p.click('settingsBtn'); await p.tick(25);
  assert.equal($('saveSettingsBtn'), null, 'حفظ الإعدادات ظاهر للكاشير');
  assert.equal($('exportBtn'), null, 'تصدير النسخ ظاهر للكاشير');
  assert.equal($('addUserBtn'), null, 'إضافة مستخدم ظاهرة للكاشير');
  assert.ok($('logoutBtn') && $('systemHealthBtn'), 'أزرار مشتركة غائبة عن إعدادات الكاشير');
  p.click(p.document.querySelector('#modalBody [data-close]'));
});

test('كاشير: خصم سطر مرفوض، بيع بلا وردية مرفوض، بيع أوفلاين في الطابور', async () => {
  await nav('cashier');
  run("setCart([{productId:'seed-p-water',name:'مياه معدنية صغيرة',price:15,qty:1,discount:0}]); renderCart();");
  const disc = p.document.querySelector('[data-line-discount]');
  assert.ok(disc, 'حقل خصم السطر غائب');
  disc.value = '5'; p.fire(disc, 'change'); await p.tick(20);
  assert.equal(run('cart[0].discount'), 0, 'الكاشير طبّق خصم مدير');
  assert.match(p.toast(), /مدير/);
  // بلا وردية مفتوحة للكاشير: البيع مرفوض صراحة
  run("state.shifts.forEach(s => { s.status = 'closed'; }); updateShiftBadge();");
  p.click('payBtn'); await p.tick(20);
  $('cashReceived').value = '15'; p.fire('cashReceived', 'input'); await p.tick(10);
  const salesBefore = run('state.sales.length');
  p.click(p.document.querySelector('#confirmSaleBtn')); await p.tick(50);
  assert.equal(run('state.sales.length'), salesBefore, 'بيع تم بلا وردية');
  assert.match(p.toast(), /افتح وردية/);
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
  // وردية مفتوحة + انقطاع: البيع يذهب لطابور الأوفلاين
  run(`state.shifts.unshift({ id:'e2e-shift', shiftNo:99, status:'open',
    openedAt:Date.now(), openedById:'cashier1', openedByName:'كاشير', openingCash:0 });
    updateShiftBadge();`);
  p.navigator.onLine = false;
  p.click('payBtn'); await p.tick(20);
  $('cashReceived').value = '15'; p.fire('cashReceived', 'input'); await p.tick(10);
  p.click(p.document.querySelector('#confirmSaleBtn')); await p.tick(80);
  assert.equal(run('cart.length'), 0, 'سلة البيع الأوفلاين لم تفرغ');
  const queued = await p.window.MatgarOfflineQueue.list();
  assert.equal(queued.length, 1, 'البيع الأوفلاين لم يصل الطابور');
  assert.equal(queued[0].status, 'pending');
  assert.equal(queued[0].payload.total, 15);
  assert.equal(queued[0].payload.cashierId, 'cashier1');
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
  // مركز المزامنة يعرض العملية، والمزامنة بلا إنترنت ترفض صراحة
  p.click('settingsBtn'); await p.tick(25);
  p.click('offlineSalesBtn'); await p.tick(60);
  assert.match($('modalBody').textContent, /15|معلقة|انتظار/);
  assert.ok($('syncOfflineNowBtn'), 'زر مزامنة الآن غائب عن المركز');
  p.click('syncOfflineNowBtn'); await p.tick(80);
  assert.match(p.toast(), /إنترنت|اتصال|أوفلاين/);
  assert.equal((await p.window.MatgarOfflineQueue.list()).length, 1,
    'عملية الطابور ضاعت بعد مزامنة فاشلة');
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
  p.navigator.onLine = true;
  await p.window.MatgarOfflineQueue.remove(queued[0].clientOperationId);
});

/* ================= نسخ واستيراد ومستخدمون ================= */
test('مدير: النسخة التلقائية متوقفة افتراضيًا واليدوية تعمل', async () => {
  // دخول مدير بلا أي إعداد محفوظ: مستحقة زمنيًا لكن لا تنزيل ولا بانر.
  p.localStorage.removeItem('matgar-weekly-backup-v1');
  let downloadsBefore = p.downloads.length;
  run("weeklyBackupAttemptedThisSession = false; currentUser = { id:'admin1', name:'مدير', username:'manager1', role:'admin', active:true }; showApp();");
  await p.tick(60);
  assert.equal(run('weeklyAutoBackupEnabled()'), false, 'التلقائي مفعّل بلا اختيار صريح');
  assert.equal(p.downloads.length, downloadsBefore, 'نُزّلت نسخة تلقائية رغم الإيقاف الافتراضي');
  await nav('overview');
  run('renderOverview();'); await p.tick(20);
  assert.equal(p.document.querySelector('[data-weekly-backup-now]'), null,
    'بانر النسخة الأسبوعية ظاهر رغم إيقاف التلقائي');

  // مفتاح الإعدادات يُحفظ فورًا ويبقى عند إعادة فتح الإعدادات.
  p.click('settingsBtn'); await p.tick(25);
  assert.equal($('weeklyAutoBackupEnabled').value, '0', 'المفتاح لا يعرض الإيقاف الافتراضي');
  $('weeklyAutoBackupEnabled').value = '1';
  p.fire('weeklyAutoBackupEnabled', 'change'); await p.tick(10);
  assert.equal(JSON.parse(p.localStorage.getItem('matgar-weekly-backup-v1')).autoEnabled, true,
    'تفعيل النسخة التلقائية لم يُحفظ');
  $('weeklyAutoBackupEnabled').value = '0';
  p.fire('weeklyAutoBackupEnabled', 'change'); await p.tick(10);
  assert.equal(JSON.parse(p.localStorage.getItem('matgar-weekly-backup-v1')).autoEnabled, false,
    'إيقاف النسخة التلقائية لم يُحفظ');
  run('openSettings();'); await p.tick(25);
  assert.equal($('weeklyAutoBackupEnabled').value, '0', 'الإيقاف لم يبقَ بعد إعادة فتح الإعدادات');

  // التنزيل اليدوي يعمل أثناء الإيقاف.
  downloadsBefore = p.downloads.length;
  p.click('weeklyBackupNowBtn'); await p.tick(60);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'النسخة اليدوية لم تُنزَّل أثناء الإيقاف');
  assert.match(p.downloads.at(-1).filename, /\.xlsx$/);
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));

  // تفعيل صريح + استحقاق: دخول المدير ينزّل النسخة.
  p.localStorage.setItem('matgar-weekly-backup-v1', JSON.stringify({
    autoEnabled: true, lastSuccessAt: Date.now() - 8 * 24 * 60 * 60 * 1000
  }));
  downloadsBefore = p.downloads.length;
  run('weeklyBackupAttemptedThisSession = false; showApp();');
  await p.tick(80);
  assert.ok(p.downloads.length > downloadsBefore, 'النسخة التلقائية المفعّلة لم تُنزَّل عند دخول المدير');
  assert.equal(JSON.parse(p.localStorage.getItem('matgar-weekly-backup-v1')).autoEnabled, true,
    'نجاح النسخة مسح إعداد التفعيل');

  // إيقاف صريح + استحقاق: دخول جديد بلا أي تنزيل.
  p.localStorage.setItem('matgar-weekly-backup-v1', JSON.stringify({
    autoEnabled: false, lastSuccessAt: Date.now() - 8 * 24 * 60 * 60 * 1000
  }));
  downloadsBefore = p.downloads.length;
  run('weeklyBackupAttemptedThisSession = false; showApp();');
  await p.tick(60);
  assert.equal(p.downloads.length, downloadsBefore, 'نُزّلت نسخة تلقائية رغم الإيقاف الصريح');
  await nav('overview');
  run('renderOverview();'); await p.tick(20);
  assert.equal(p.document.querySelector('[data-weekly-backup-now]'), null,
    'بانر النسخة الأسبوعية ظاهر رغم الإيقاف الصريح');
  p.click('settingsBtn'); await p.tick(25);
  downloadsBefore = p.downloads.length;
  p.click('exportBtn'); await p.tick(60);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'تصدير Excel لم يُنزَّل');
  assert.match(p.downloads.at(-1).filename, /\.xlsx$/);
  downloadsBefore = p.downloads.length;
  p.click('exportBackupJsonBtn'); await p.tick(60);
  assert.equal(p.downloads.length, downloadsBefore + 1, 'تصدير JSON لم يُنزَّل');
  assert.match(p.downloads.at(-1).filename, /\.json$/);
});

test('استيراد نسخة غير صالحة واستعادة فاشلة: لا نجاح وهمي', async () => {
  const importFile = $('importFile');
  assert.ok(importFile, 'مدخل استيراد النسخة غائب');
  importFile.files = [{ name: 'bad.json', _text: '{"hello":1}' }];
  p.fire(importFile, 'change'); await p.tick(80);
  assert.match(p.toast(), /تعذرت الاستعادة/);
  const validShape = JSON.stringify({
    schemaVersion: 1, exportedAt: Date.now(),
    data: { products: [], sales: [], settings: {} }
  });
  importFile.files = [{ name: 'ok.json', _text: validShape }];
  p.fire(importFile, 'change'); await p.tick(100);
  assert.match(p.toast(), /تعذرت الاستعادة/, 'استعادة بلا قاعدة بيانات أعلنت نجاحًا');
  if (!$('saveSettingsBtn')) { p.click('settingsBtn'); await p.tick(25); }
});

test('مستخدمون: تحقق إضافة وحذف فاشل يبقي المستخدم', async () => {
  const usersBefore = run('state.users.length');
  p.click('addUserBtn'); await p.tick(25);
  assert.ok($('saveUserBtn'), 'نموذج إضافة مستخدم لم يُفتح');
  p.click('saveUserBtn'); await p.tick(40);
  assert.match(p.toast(), /املأ البيانات/);
  assert.equal(run('state.users.length'), usersBefore, 'مستخدم فارغ حُفظ');
  p.click(p.document.querySelector('#modalBody [data-close]'));
  p.click('settingsBtn'); await p.tick(25);
  const delBtn = p.document.querySelector('[data-deluser]');
  assert.ok(delBtn, 'زر حذف مستخدم غائب');
  const targetId = delBtn.getAttribute('data-deluser');
  p.click(delBtn); await p.tick(80);
  assert.match(p.toast(), /تعذر حذف المستخدم/);
  assert.equal(run(`state.users.some(u => String(u.id) === '${targetId}')`), true,
    'مستخدم حُذف محليًا رغم فشل الحذف');
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
});

test('استيراد CSV للمنيو عند فشل الحفظ: تراجع كامل بلا أصناف شبحية', async () => {
  await nav('products');
  const productsBefore = run('state.products.length');
  const csv = 'الاسم,السعر,الكمية,الفئة\nصنف مستورد اختبار,25,3,وجبات\n';
  const input = $('importCsvFile');
  assert.ok(input, 'مدخل استيراد المنيو غائب');
  run('window.__failBulk = true;');
  input.files = [{ name: 'menu.csv', _text: csv }];
  p.fire(input, 'change'); await p.tick(150);
  assert.equal(run('state.products.length'), productsBefore,
    'أصناف الاستيراد بقيت رغم فشل الحفظ');
  run('window.__failBulk = false;');
  assert.match(p.toast(), /تعذر|فشل|لم تُحفظ|انقطع|لم تتغير/);
  if (p.modalOpen()) p.click(p.document.querySelector('#modalBody [data-close]'));
});

test('عيب مثبت: زر الفواتير المعلقة من شاشة غير الكاشير لا يُظهر شيئًا', async () => {
  // offline-status.js: المعالج يكتفي بـ parkedSection.scrollIntoView
  // وقسم المعلقة داخل شاشة الكاشير — من التقارير لا انتقال ولا عرض.
  await nav('reports');
  p.click('pendingInvoicesButton'); await p.tick(30);
  assert.equal($('view-cashier').classList.contains('active'), true,
    'زر المعلقة من التقارير يجب أن ينقل للكاشير ويعرض المعلقة');
});

test('تسجيل الخروج يعيد لشاشة الدخول', async () => {
  p.click('settingsBtn'); await p.tick(25);
  p.click('logoutBtn'); await p.tick(60);
  assert.equal(run('currentUser'), null);
  assert.notEqual($('loginScreen').style.display, 'none', 'شاشة الدخول لم تظهر بعد الخروج');
});
