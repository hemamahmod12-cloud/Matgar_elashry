/* إقلاع المنصة قبل أي وحدة — كان سكربتات مضمّنة في index.html
   ونُقل لملف خارجي (خطوة 7، بند 17) حتى تُحذف 'unsafe-inline'
   من script-src في CSP: أي سكربت مضمّن محقون بعد اليوم يُحجب.
   يُحمَّل حاجبًا في <head> بنفس موضع المضمّن القديم: التقاط
   الأخطاء من أول لحظة، والسمة قبل أول رسم. */
window.__MATGAR_AUTH_ALIASES__ = {};
// التقاط أخطاء النظام من أول لحظة — قبل أي وحدة — حتى لا يضيع أي خطأ
// ولو بسيطًا: يُسجَّل في سجل محلي محدود (آخر 50 نوعًا، التكرار بعدّاد)
// يبقى بعد التحديث ويظهر في «لوحة صحة النظام» للمدير. الرسائل تُنقّى
// من البريد وكلمات السر والرموز الطويلة قبل الحفظ. المنطق النقي نفسه
// في MatgarUtils.addHealthError؛ هذه نسخة مبكرة لأن shared-utils لم
// تُحمَّل بعد في هذه النقطة.
(function installHealthErrorCapture(){
  var KEY = 'matgar-health-errors-v1';
  var MAX = 50;
  function sanitize(value){
    var text = String(value === null || value === undefined ? '' : value);
    text = text.replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[بريد مخفي]');
    text = text.replace(/(password|passwd|pwd|باسورد|كلمة المرور|كلمه المرور)\s*[:=]?\s*\S+/gi, '$1 [مخفي]');
    text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[رمز مخفي]');
      text = text.replace(/\+?\d[\d\s-]{8,}\d/g, function(match){
        return match.replace(/\D/g, '').length >= 10 ? '[هاتف مخفي]' : match;
      });
    return text.replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  function readLog(){
    try{
      var parsed = JSON.parse(localStorage.getItem(KEY) || '[]');
      return Array.isArray(parsed) ? parsed : [];
    }catch(_e){ return []; }
  }
  function record(source, message){
    try{
      var src = sanitize(source).slice(0, 80) || 'النظام';
      var msg = sanitize(message) || 'خطأ غير معروف';
      if(msg.indexOf('ResizeObserver loop') === 0) return; // ضجيج متصفح حميد
      var log = readLog().filter(function(item){ return item && item.source && item.message; });
      var now = Date.now();
      var found = null;
      for(var i = 0; i < log.length; i++){
        if(log[i].source === src && log[i].message === msg){ found = log.splice(i, 1)[0]; break; }
      }
      if(found){ found.count = (Number(found.count) || 1) + 1; found.lastAt = now; }
      else found = { source: src, message: msg, at: now, lastAt: now, count: 1 };
      log.unshift(found);
      localStorage.setItem(KEY, JSON.stringify(log.slice(0, MAX)));
      if(window.__matgarHealthBadgeRefresh) window.__matgarHealthBadgeRefresh();
    }catch(_e){ /* سجل الأخطاء لا يجب أن يوقف النظام أبدًا */ }
  }
  window.__matgarRecordHealthError = record;
  window.addEventListener('error', function(event){
    var target = event && event.target;
    if(target && target !== window && (target.tagName === 'SCRIPT' || target.tagName === 'LINK' || target.tagName === 'IMG')){
      var url = String(target.src || target.href || '');
      record('تحميل مورد', 'تعذر تحميل ' + (url.split('/').pop() || target.tagName).split('?')[0]);
      return;
    }
    var message = (event && event.message) || (event && event.error && event.error.message) || 'خطأ JavaScript غير معروف';
    record('خطأ في الواجهة', message);
  }, true);
  window.addEventListener('unhandledrejection', function(event){
    var reason = event && event.reason;
    var message = (reason && (reason.message || reason.code)) || String(reason || 'رفض وعد غير معالج');
    record('عملية غير مكتملة', message);
  });
})();
// تطبيق السمة المحفوظة قبل أول رسم؛ أي قيمة قديمة تهاجر للأخضر الفاتح.
(function applySavedTheme(){
  var choices = ['light-mint','light-sky','light-lavender','emerald','navy','graphite'];
  var metaColors = {'light-mint':'#d9efe3','light-sky':'#d8e9f6','light-lavender':'#e3d8f2',emerald:'#0f1f1a',navy:'#0e1728',graphite:'#1b1a17'};
  var saved = null;
  try{ saved = localStorage.getItem('matgar-theme-v1'); }catch(_e){}
  var theme = choices.indexOf(saved) >= 0 ? saved : 'light-mint';
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.themeMode = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if(meta) meta.setAttribute('content', metaColors[theme]);
})();
