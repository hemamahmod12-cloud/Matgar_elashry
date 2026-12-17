# ترحيل storeData إلى Collections

> **الحالة: الترحيل تم وانتهى، والبيانات تعيش في Collections منذ
> 2026-12-14. لا تشغّل `scripts/migrate-store-data.cjs` ولا دالة
> `migrateLegacyStoreData` على هذا المتجر — إعادة التشغيل على بيانات
> حية قد تكرر أو تفسد السجلات. هذا الملف والأداة محفوظان كمرجع تاريخي
> فقط، ووثيقة الخطة في `docs/COLLECTIONS-VALIDATION-PLAN.md`.**

أضيفت أداة `scripts/migrate-store-data.cjs` لترحيل البيانات القديمة من `storeData/{key}` إلى `stores/main/{collection}/{id}` دون حذف المصدر القديم.

## المتطلبات

ثبت Firebase Admin SDK خارج بيئة المتصفح:

```bash
npm install firebase-admin
```

ثم جهز حساب خدمة بصلاحية Firestore مناسبة، ولا تضع ملفه في Git:

```bash
export GOOGLE_APPLICATION_CREDENTIALS="/secure/path/service-account.json"
export FIREBASE_PROJECT_ID="story-market-35565"
export FIREBASE_STORE_ID="main"
```

## الوضع الافتراضي الآمن

الأمر التالي يقرأ البيانات ويتحقق منها ويكتب ملخصًا ونسخة محلية في `migration-artifacts/`، لكنه لا يكتب أي Collection جديدة:

```bash
node scripts/migrate-store-data.cjs
```

راجع الملفات التالية قبل التطبيق:

```text
migration-artifacts/migration-summary.json
migration-artifacts/legacy-snapshot.json
```

## التطبيق الفعلي

لا يبدأ التطبيق إلا بوجود العلامتين معًا:

```bash
ALLOW_PRODUCTION_MIGRATION=YES \
node scripts/migrate-store-data.cjs --apply
```

الأداة قابلة لإعادة التشغيل، وتمنع إعادة تطبيق نفس النسخة بعد وجود marker مكتمل في:

```text
stores/main/_migrations/legacy-store-data-v1
```

لا تحذف `storeData` بعد الترحيل. يجب تعديل التطبيق واختبار القراءة والبيع والاسترجاع والتزامن قبل تعطيل المصدر القديم.

## حالة التنفيذ (محدَّثة 2026-12-14 — النسخة المحلية فقط، لم تُنشر بعد)

حزمة الترحيل الكاملة جاهزة في النسخة المحلية عند جاميكا، ولسع ما اتنشرتش:

- **القواعد الجديدة مفعّلة في الملف نفسه:** `firestore.rules` بقت هي قواعد Collections الجديدة (دور-based تحت `stores/{storeId}`)، والمسودة `firestore.rules.next` اتحذفت، والقواعد القديمة المفتوحة محفوظة في `firestore.rules.legacy` للرجوع.
- **المفتاح اتقلب:** `COLLECTIONS_BACKEND_ENABLED = true` في `index.html`، والتطبيق اتنقل للنموذج الجديد (قراءة حسب الدور، سجل التدقيق والنسخ الاحتياطية تحت `stores/main`).
- **دالة الترحيل الجديدة:** `migrateLegacyStoreData` في `functions/src/index.js` (callable، مدير فقط، قابلة لإعادة التشغيل) — بتعيد ترحيل كل بيانات `storeData` مرة واحدة، وبتظبط عدّاد الفواتير على 1064.
- **فحص البيانات الحية (2026-12-14):** النموذج الجديد لقطة قديمة من 4 أكتوبر 2026 (آخر فاتورة 1041)، والمتجر لسع عايش في `storeData` (فواتير لحد 1063، وآخر كتابة 4 ديسمبر 2026) — عشان كده القواعد لوحدها كانت هتوقف المتجر، والترحيل لازم ييجي قبل تفعيل القواعد.
- **الاختبارات:** 7 من 7 ناجحة محليًا (اختبار محاكي القواعد بيحتاج Java وبيشتغل في CI).

## ترتيب النشر (مهم — لا تعكس الترتيب)

1. ارفع التعديلات على GitHub.
2. انشر الدوال والقواعد: `firebase deploy --only functions,firestore`.
3. شغّل `migrateLegacyStoreData` مرة واحدة كمدير، وتأكد من الأرقام قبل ما المتجر يشتغل على الجديد: منتجات ~733، مبيعات 47 + 22، عدّاد الفواتير 1064.
4. لا تنشر القواعد قبل ما الترحيل يخلص.

الأداة القديمة `scripts/migrate-store-data.cjs` (لو موجودة) اتبدلت بدالة `migrateLegacyStoreData` السحابية — استخدم الدالة، مش السكربت.

## خدمة البيع والاسترجاع الموثوقة

تمت إضافة `functions/src/index.js` وفيه `processSaleRequest` و`processReturnRequest`. كل عملية تتحقق من المستخدم، وتعيد قراءة المنتج والمخزون والسعر من Firestore، ثم تنفذ إنشاء الفاتورة وتحديث المخزون والعداد وحركة المخزون وسجل المراجعة داخل Transaction واحدة.

أضيف `src/collections-repository.js` وجرى ربطه بالواجهة. مسار البيع الجديد كان موجودًا خلف `COLLECTIONS_BACKEND_ENABLED = false` في `index.html`، لكن المفتاح اتقلب لـ `true` في 2026-12-14 ضمن حزمة الترحيل الكاملة (لسع ما اتنشرتش) — فلا ترجّعه لـ `false` من غير مراجعة الحزمة كاملة.

لا يجوز تحويل المفتاح إلى `true` إلا بعد إنشاء Collections الجديدة، ترحيل البيانات والتحقق منها، نشر Cloud Functions، تعديل مزامنة المنتجات والمستخدمين إلى المسارات الجديدة، واختبار البيع والاسترجاع على Emulator.

## بوابة تفعيل الإنتاج

أضيفت `scripts/activate-collections-production.cjs`، وهي لا تفعل `COLLECTIONS_BACKEND_ENABLED` إلا بعد وجود marker ترحيل مكتمل ووجود مستندات في Collections الأساسية (`products`, `sales`, `users`, `stockMoves`). عند فشل أي شرط تبقى الواجهة على المسار القديم.

أضيف `.github/workflows/deploy-functions.yml` للنشر اليدوي فقط. يجب إنشاء GitHub Actions secret باسم `FIREBASE_SERVICE_ACCOUNT` يحتوي JSON لحساب خدمة Firebase، ثم تشغيل Workflow يدويًا من تبويب Actions. لم يتم وضع المفتاح في المستودع.
