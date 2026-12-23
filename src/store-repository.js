/* طبقة وصول صغيرة تفصل Firestore عن منطق التطبيق، مع الحفاظ على نموذج storeData القديم. */
(function (global) {
  'use strict';

  // ت-10: updatedAt قديم قد يكون نصيًا رقميًا أو غائبًا؛ المقارنة
  // رقمية. مستند موجود بلا نسخة صالحة = 0 (قابل للكتابة بشرط 0،
  // لا مقفلًا)، وnull محفوظة لغياب المستند نفسه فقط.
  function versionOf(data) {
    if (!data) return null;
    const n = Number(data.updatedAt);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }
  function valueOf(snapshot) {
    const data = snapshot.exists ? snapshot.data() : null;
    return data && Object.prototype.hasOwnProperty.call(data, 'value') ? data.value : null;
  }

  function createStoreRepository(db) {
    if (!db) throw new Error('firestore-unavailable');
    const collection = db.collection('storeData');

    return Object.freeze({
      async get(key) {
        return valueOf(await collection.doc(key).get());
      },
      // قيمة + نسخة، لمن سيكتب بشرط النسخة التي قرأها.
      async getMeta(key) {
        const snapshot = await collection.doc(key).get();
        return {
          exists: !!snapshot.exists,
          value: valueOf(snapshot),
          updatedAt: snapshot.exists ? versionOf(snapshot.data()) : null
        };
      },
      // كتابة كاملة. بلا خيارات: كما كانت دائمًا. مع
      // expectedUpdatedAt (رقم النسخة المقروءة، أو null لغياب
      // المستند وقت القراءة): كتابة مشروطة داخل معاملة — إن تقدّمت
      // النسخة على الخادم (جهاز آخر كتب) تُرفض بـ false ولا تدهس
      // الأحدث. النجاح يعيد updatedAt الجديد.
      async set(key, value, options) {
        const ref = collection.doc(key);
        const write = async (readCurrent, applyWrite) => {
          if (options && Object.prototype.hasOwnProperty.call(options, 'expectedUpdatedAt')) {
            const snapshot = await readCurrent();
            const current = snapshot.exists ? versionOf(snapshot.data()) : null;
            const expected = options.expectedUpdatedAt == null
              ? null : Number(options.expectedUpdatedAt);
            // مستند ظهر بعد قراءة «غائب» (expected null لكنه موجود
            // الآن ولو بلا updatedAt legacy) = نسخة أحدث لا تُدهس.
            if (snapshot.exists && expected === null) return false;
            if (current !== null && (expected === null || current > expected)) return false;
            if (current !== null && expected !== null && current !== expected) return false;
          }
          const updatedAt = Date.now();
          await applyWrite({ value, updatedAt });
          return updatedAt;
        };
        if (typeof db.runTransaction === 'function') {
          return db.runTransaction(tx => write(
            () => tx.get(ref),
            data => tx.set(ref, data)
          ));
        }
        // بيئة بلا معاملات (اختبار/قديم): قراءة ثم كتابة — الشرط
        // يبقى حارسًا وإن لم يكن ذريًا.
        return write(() => ref.get(), data => ref.set(data));
      },
      subscribe(key, onValue, onError) {
        return collection.doc(key).onSnapshot(snapshot => {
          if (!snapshot.exists) return onValue(null, snapshot);
          onValue(valueOf(snapshot), snapshot);
        }, onError);
      }
    });
  }

  global.MatgarStore = Object.freeze({ createStoreRepository });
}(window));
