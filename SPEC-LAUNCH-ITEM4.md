# SPEC-LAUNCH-ITEM4 — صلاحيات التطبيقات (بند ٤ من تجهيز الإطلاق)

- الأساس: `origin/main` عند `1d9ff09` — فرع العمل: `launch/item4-permissions`
- الدورة من جهتي: MAP ← SPEC ← BUILD فقط (الدفع والنشر للمنسق).
- مهارة integrated-agent مطبّقة: Graphify code-only (2859 عقدة / 7890 حافة)،
  Context7 (resolve لـ React — لا API جديد مستخدم، فلا حاجة لاستعلام وثائق)،
  TDD، مراجعة ذاتية خمسة محاور، مراجعة أمنية يدوية بدل Strix، بلا 21st.

## ١. الهدف

قبل أن يضغط الزائر «تحميل APK» يعرف بالعربية البسيطة: ماذا يطلب التطبيق
من صلاحيات ولماذا، وأن الملف من خارج Google Play، وكيف يبلّغ عن مشكلة.

## ٢. الوضع القائم (مُتحقَّق منه، لا من الذاكرة)

- لا يوجد قسم صلاحيات ولا تحذير تثبيت خارج المتجر ولا زر إبلاغ في أي صفحة
  تفاصيل (`src/pages/AppDetailPage.tsx` — قُرئ كاملاً).
- لا يوجد مسار إبلاغ في الموقع (بحث `إبلاغ|issues/new` في `src` و`functions`:
  لا شيء). القناة الموجودة هي GitHub Issues لكل مستودع — تحقّق:
  `has_issues=true` لـ phone-agent وabu-jrin-market وcrash-diagnoser
  وsibaq-al-maalumat؛ الأربعة الباقية لم تُتحقَّق لحدّ طلبات GitHub غير
  المصرّح بها (IP مشترك)، ولم يظهر أي `has_issues=false`. لا نظام جديد.
- مصدر الصلاحيات: `AndroidManifest.xml` الحقيقي لكل مستودع على فرعه
  الافتراضي (main) بتاريخ 2026-12-11، + README وكيل الهاتف (يسرد ست
  صلاحيات رئيسية بشرح عربي) + إعداد خدمة إمكانية الوصول.
  - `phone-agent`: `app/src/main/AndroidManifest.xml` (13٬306 بايت) +
    `accessibility_service_config.xml` (قراءة الشاشة + إيماءات + لقطة شاشة).
  - `family-games`: بلا أي `uses-permission` — تعليق الملف نفسه يقول إنه
    دون إنترنت عمداً حتى لا تُحمَّل إعلانات ولا تغادر بيانات.
  - `sadiq-al-muslim`: ملفان؛ المعتمد `android/app/src/main/AndroidManifest.xml`
    (Flutter — `namespace`/`applicationId` = `com.sadiqalmuslim.app` في
    `android/app/build.gradle.kts`)، والآخر `app/src/main/...` بقايا نسخة
    أصلية قديمة ويُتجاهل.
  - `sibaq-al-maalumat`: `android/app/src/main/AndroidManifest.xml` —
    INTERNET فقط.
  - `abu-jrin-market`: لا ملف Manifest ملتزَم به أصلاً (تطبيق Capacitor،
    `capacitor.config.ts` بلا إضافات أندرويد). المصدر: إعداد Capacitor
    الافتراضي (INTERNET) + إضافة `@capacitor-community/speech-recognition`
    في `package.json` التي يصرّح ملف Manifest الخاص بها بـ RECORD_AUDIO
    (مُتحقَّق من jsDelivr).
  - `-Vibe-coding`: خدمة إمكانية الوصول `MyAppsDiagnosisAccessibilityService`
    تقرأ الشاشة الحالية لاكتشاف حوارات الانهيار/التجمّد ولا تقرأ كلمات
    مرور أبداً (تعليق المصدر نفسه).
  - `-AW` و`crash-diagnoser`: ملفات Manifest كاملة مقروءة.

## ٣. قاعدة اختيار الصلاحيات المعروضة (حتى لا نخترع ولا نُغرق)

تُعرض كل صلاحية يصرّح بها الـ Manifest **وتؤثر في المستخدم أو بياناته**
(وصول لبيانات، لقدرة في الجهاز، أو تتطلب منحاً يدوياً). تُستثنى plumbing
الصرفة غير الظاهرة للمستخدم: `FOREGROUND_SERVICE*`، `WAKE_LOCK`،
`VIBRATE`، `ACCESS_NETWORK_STATE` — وتُوثَّق القاعدة هنا لا في الواجهة.
الاستثناء الوحيد: `FOREGROUND_SERVICE_MEDIA_PLAYBACK` في AW، لأنه هو
سبب استمرار التشغيل في الخلفية الذي يلاحظه المستخدم.
خدمة إمكانية الوصول ليست `uses-permission` لكنها أخطر صلاحية، فتُدرج
بمعرّف `accessibility-service` مع شرحها الصادق.

## ٤. التغييرات

### ٤.١ النموذج — `src/types/app.ts`

```ts
export interface AppPermission {
  /** Android permission name as declared, or 'accessibility-service'. */
  id: string;
  /** Short plain-Arabic name, e.g. 'الميكروفون'. */
  title: string;
  /** One plain sentence: why the app really needs it. */
  why: string;
}
export interface AppDefinition { /* ... */ permissions?: AppPermission[]; }
```

`permissions` اختياري كـ `screenshots` حتى لا تنكسر fixtures قديمة.
مصفوفة فارغة `[]` تعني صراحةً «لا صلاحيات حساسة» (تحدي العائلة).

### ٤.٢ البيانات — `src/data/apps.ts`

ملء `permissions` للثمانية من المصادر أعلاه، مع تعليق مصدر فوق كل تطبيق
(مسار الـ Manifest). وكيل الهاتف أولاً وبالتفصيل (١٦ بنداً).

### ٤.٣ المكوّن — `src/components/AppPermissions.tsx` (جديد)

- `AppPermissions({ permissions })`: عنوان «الصلاحيات»، قائمة بكل بند
  (الاسم + جملة السبب). `undefined` → لا يرسم شيئاً؛ `[]` → سطر واحد:
  «هذا التطبيق لا يحتاج أي صلاحية حساسة».
- `SideloadWarning()`: صندوق `role="note"`: الملف من خارج Google Play،
  نزّله من هذه المنصة الرسمية فقط، ولا تثبّت نسخة وصلت من أي مكان آخر.
  (لا يذكر بصمة SHA-256 بالنص: تثبيت `apk-sha256.test.ts` يفحص غياب
  عبارة «بصمة SHA-256» عند غياب البصمة، والتحذير يظهر مع كل APK.)
- `ReportIssueButton({ repo })`: رابط `https://github.com/Ali-awwww/<repo>/issues/new`
  بعنوان «إبلاغ عن مشكلة» — يفتح تبويباً جديداً، بلا خادم جديد.

### ٤.٤ الصفحة — `src/pages/AppDetailPage.tsx`

- `<AppPermissions permissions={app.permissions} />` داخل بطاقة الرأس،
  **قبل** كتلة التحميل مباشرة (`pt-5 border-t`).
- `<SideloadWarning />` داخل عمود التحميل، قبل صف أزرار التحميل،
  ويظهر فقط عند وجود APK (`hasApk`).
- `<ReportIssueButton repo={app.repo} />` صفاً كاملاً بعد كتلة التحميل
  داخل بطاقة الرأس، لكل تطبيق.

## ٥. الاختبارات — `tests/launch-item4-permissions.test.ts` (أولاً، TDD)

- بيانات: كل تطبيق لديه `permissions` (مصفوفة)؛ وكيل الهاتف ≥ ١٠ بنود
  وتشمل إمكانية الوصول والميكروفون وقائمة التطبيقات؛ تحدي العائلة `[]`؛
  كل بند له `title` و`why` غير فارغين؛ كل `id` من قائمة الأسماء الحقيقية
  المقروءة من الـ Manifests (لا أسماء مخترعة).
- تثبيت مصدر: الصفحة تستورد المكوّن وترسمه قبل كتلة التحميل، والتحذير
  قبل زر «تحميل APK»، ورابط الإبلاغ ينتهي بـ `/issues/new`.

## ٦. معايير القبول

1. قسم «الصلاحيات» يظهر قبل زر التحميل لكل تطبيق من الثمانية.
2. تحذير «التثبيت خارج المتجر» يظهر قبل التحميل عند وجود APK.
3. زر «إبلاغ عن مشكلة» في كل صفحة تفاصيل ويفتح Issues المستودع الصحيح.
4. `bun run lint` ثم `bun test tests/` ثم `bun run build` كلها خضراء،
   والبناء ينجح بلا متغيرات Supabase.
5. لا أسرار ولا `.env` ولا دفع إلى `main` ولا نشر (المنسق يتولاهما).

## ٧. خارج النطاق

- لا نظام بلاغات داخلي ولا نموذج حفظ بلاغات (Issues هي القناة).
- لا تغيير في منطق التحميل أو الإصدارات أو الـ QR.
- لا لقطات شاشة ولا محتوى مولّد — كل النصوص من المصادر أعلاه.

## ٨. أسئلة مفتوحة لعلي

1. `has_issues` لم تُتحقَّق لـ `-Vibe-coding` و`-AW` و`family-games`
   و`sadiq-al-muslim` (حدّ GitHub غير المصرّح) — إن كان أي مستودع منها
   بلا Issues مفعّلة فالرابط سيعيد 404؛ التأكيد بفحص مصرّح لاحقاً.
2. هل يُكتفى برابط Issues أم تريد لاحقاً نموذج بلاغ داخلي يحفظ في D1؟
