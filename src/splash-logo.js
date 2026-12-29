/* شعار شاشة البداية من آخر إعدادات محفوظة محليًا — كان مضمّنًا
   في index.html ونُقل خارجيًا (خطوة 7، بند 17) لحذف
   'unsafe-inline' من script-src. يُحمَّل حاجبًا بعد عنصر الشعار
   مباشرة بنفس موضع المضمّن القديم. */
  // نعرض آخر شعار محفوظ محليًا فورًا قبل تحميل Firebase، ثم تحدّثه updateBranding بعد القراءة السحابية.
  (function showCachedSplashLogo(){
try{
  const req = indexedDB.open('storeSystemDB_v1', 2);
  req.onupgradeneeded = () => {
    const db = req.result;
    if(!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    if(!db.objectStoreNames.contains('outbox')){
      const outbox = db.createObjectStore('outbox', { keyPath: 'clientOperationId' });
      outbox.createIndex('status', 'status', { unique: false });
      outbox.createIndex('createdAt', 'createdAt', { unique: false });
    }
  };
  req.onsuccess = () => {
    const db = req.result;
    db.onversionchange = () => db.close();
    if(!db.objectStoreNames.contains('kv')){ db.close(); return; }
    const tx = db.transaction('kv', 'readonly');
    const get = tx.objectStore('kv').get('settings');
    get.onerror = () => db.close();
    get.onsuccess = () => {
      db.close();
      try{
        const settings = JSON.parse(get.result || '{}');
        const src = String(settings.logoDataUrl || '');
        if(/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(src)){
          const logo = document.getElementById('splashLogo');
          if(logo) logo.innerHTML = '<img src="' + src.replace(/"/g, '&quot;') + '" alt="شعار مطعم وكافيه العشري">';
        }
      }catch(_e){}
    };
  };
}catch(_e){}
  })();
