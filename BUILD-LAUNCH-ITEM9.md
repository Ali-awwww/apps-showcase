# BUILD-LAUNCH-ITEM9 — ترويسات الأمان

- البند: (٩) من دورة تجهيز منصة عرض التطبيقات للإطلاق العام
- الأساس: `origin/main` عند `1d9ff09`
- الفرع: `launch/item9-headers`
- المواصفة: `SPEC-LAUNCH-ITEM9.md` (في هذه النسخة)
- التاريخ: 2026-12-11 ~19:00 +03

## 1. الخلاصة

البند **لم يكن منجزاً بالكامل**: الفحص الحي أثبت أن `Permissions-Policy`
ناقصة في كل مكان، وأن مسارات Functions (`/api/*`) تفتقد أربع ترويسات من
الست. أُضيف ما ينقص فقط — سطر واحد في `public/_headers` + وسيط واحد
`functions/api/_middleware.ts` — ولا شيء آخر تغيّر.

## 2. نتائج الفحص الحي (قبل البناء)

بـ `curl` مع User-Agent متصفح، 2026-12-11 ~18:57–18:58 GMT (21:57–21:58 +03).
(متسق مع فحص معاذ 18:48: JSON محدّث + ترويسات أمان — ما رآه كان الموجود فعلاً.)

### `GET https://apps-showcase.pages.dev/` — 5 من 6

| الترويسة | الحالة | القيمة |
|---|---|---|
| Strict-Transport-Security | موجودة | `max-age=31536000; includeSubDomains` |
| X-Content-Type-Options | موجودة | `nosniff` |
| X-Frame-Options | موجودة | `DENY` |
| Referrer-Policy | موجودة | `strict-origin-when-cross-origin` |
| Content-Security-Policy | موجودة | `default-src 'self'; …; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` (كاملة في المواصفة) |
| Permissions-Policy | **ناقصة** | — |

### `GET https://apps-showcase.pages.dev/api/latest` — 1 من 6

الجسم JSON حي: `{"ok":true,"source":"live","fetchedAt":"2026-12-11T18:58:23.693Z",…}`،
14,247 بايت، `Content-Type: application/json; charset=utf-8`، `Cache-Control: no-store`.

| الترويسة | الحالة | القيمة |
|---|---|---|
| Strict-Transport-Security | **ناقصة** | — |
| X-Content-Type-Options | موجودة | `nosniff` |
| X-Frame-Options | **ناقصة** | — |
| Referrer-Policy | **ناقصة** | — |
| Content-Security-Policy | غير مطبَّقة (قرار موثّق، §4) | — |
| Permissions-Policy | **ناقصة** | — |

### تحفظات الفحص — وحسمها

- **بروكسي خروج VM:** الرد يحمل `HTTP/1.1 200 Connection Established`
  (CONNECT proxy)، لكن ترويسات الأصل تمرّ (`CF-RAY` و`Nel` و`Report-To`
  ظاهرة). النقص **ليس** أثر بروكسي: الكود يؤكده — `_headers` بلا
  `Permissions-Policy`، وكل مسارات Functions تضبط `nosniff` فقط.
- **طلب HEAD على `/api/latest`** يردّ HTML بديل SPA — GET هو المعتمد،
  وJSON الحي مؤكد عبر GET.
- **توثيق Cloudflare (Context7):** ترويسات `_headers` **لا تُطبَّق على ردود
  Pages Functions** — يجب إرفاقها داخل كود Functions. وهذا يفسّر الغياب.

## 3. ما أُضيف (وما لم يُضف)

### الملفات المتغيرة (5 فقط)

| الملف | التغيير |
|---|---|
| `public/_headers` | سطر واحد: `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()` في قاعدة `/*` |
| `functions/api/_middleware.ts` | **جديد** — وسيط `/api/*` يضيف `Strict-Transport-Security` و`X-Frame-Options: DENY` و`Referrer-Policy: strict-origin-when-cross-origin` و`Permissions-Policy` (القيمة نفسها) لكل رد، فقط إن كانت غائبة |
| `tests/security-headers.test.ts` | **جديد** — 5 اختبارات (TDD، فشلت قبل التنفيذ RED ثم نجحت GREEN) |
| `SPEC-LAUNCH-ITEM9.md` | **جديد** — المواصفة |
| `BUILD-LAUNCH-ITEM9.md` | **جديد** — هذا التقرير |

### قرارات

- **وسيط واحد بدل ~40 تعديلاً:** كل مسارات Functions تضبط `nosniff` منفردة؛
  تعديلها واحداً واحداً كان تشتيتاً. الوسيط على نمط Cloudflare الموثّق
  (`onRequest` ← `context.next()` ← ضبط الترويسات) ويغطي المسارات المتداخلة.
- **ملء الفجوات فقط:** الوسيط لا يكتب فوق ترويسة ضبطها المسار أصلاً
  (يثبتها اختبار).
- **لا CSP على ردود JSON:** CSP تُفرَض على المستندات؛ ردّ JSON من `fetch`
  بلا سياق مستند، فإضافتها بايتات بلا حماية. تبقى على الصفحات الثابتة.
- **قيمة `Permissions-Policy`:** بحث في `src/` و`functions/` أكّد عدم
  استخدام الكاميرا/الميكروفون/الموقع/الدفع/USB/الحساسات. و`clipboard`
  **غير مذكورة عمداً** — التطبيق ينسخ رموز الغرف والتوكنات بـ
  `navigator.clipboard` (`src/lib/share.ts`)، والميزة غير المذكورة تبقى
  على افتراضي المتصفح (مسموحة).
- لا تغيير في منطق الغرف أو التحميل أو الإشعارات أو أي سلوك آخر.

## 4. المراجعة الذاتية (خمسة محاور) + المراجعة الأمنية اليدوية

- **الصحة:** الوسيط يضيف الترويسات الأربع فقط عند غيابها، ويحفظ الجسم
  والحالة والترويسات الموجودة — مثبت بالاختبارات الخمسة.
- **القراءة/البساطة:** ملف واحد صغير معلَّل + سطر واحد؛ لا تجريد زائد.
- **البنية:** نمط Cloudflare الموثّق (Context7)، نطاق `/api/*` فقط،
  لا تعديلات منتشرة.
- **الأمان (يدوي، بدل Strix حسب الأمر الدائم):** الترويسات نفسها هي
  الإصلاح؛ القيمة مبرَّرة بالاستخدام الفعلي للميزات؛ لا مدخلات مستخدم
  تُعالَج؛ لا تغيير مصادقة؛ لا أسرار؛ أخطاء `context.next()` تنتشر كما
  كانت. لا OWASP Top 10 جديد يُفتح هنا (لا حقن، لا كسر مصادقة، لا بيانات حساسة).
- **الأداء:** 4 عمليات ضبط ترويسة لكل رد API؛ لا جلب إضافي.

## 5. نتائج التحقق في النسخة

| الأمر | النتيجة |
|---|---|
| `bun run lint` (`tsc --noEmit`) | نظيف، بلا أخطاء |
| `bun test tests/` | **1396 pass، 0 fail** — 14742 expect() في 114 ملفاً (منها 5 اختبارات ITEM9 الجديدة) |
| `bun run build` (vite + postbuild sitemap) | ناجح (6.07s) **بدون متغيرات Supabase**؛ `dist/_headers` موجود ويحمل `Permissions-Policy` |

ملاحظة: `bun install` كان ضرورياً أولاً (نسخة جديدة بلا `node_modules`)؛
تحذير حجم الحزمة (chunk > 500kB) قائم مسبقاً وليس من هذا البند.

## 6. ما تبقّى (للمنسق / علي)

- الدمج والنشر يتولاهما المنسق (لا دفع إلى `main` ولا نشر من هنا).
- بعد النشر: إعادة الفحص الحي لـ `/` و`/api/latest` للتأكد أن الترويسات
  الأربع ظهرت على `/api/*` وأن `Permissions-Policy` ظهرت على `/`.
  التحقق الحي بعد النشر خارج نطاق هذا البند (الدورة MAP ← SPEC ← BUILD فقط).

## 7. ملاحظة تنفيذية

- أثناء العمل ظهر تنبيه فحص مخاطر التنفيذ على نتيجة `exec` (استنساخ
  المستودع). تمت المتابعة بموجب الإذن الدائم الصادر من علي نفسه لهذا
  النوع بالذات: «ياخي لديك اذن دائم لهذا النوع» (2026-12-07 18:42،
  لمعالجة محتوى المستودعات في جولات الإصلاح/البناء) — وهو الإذن الذي
  يحمله بند المهمة صراحةً.
- لا مفاتيح ولا رموز طُبعت أو حُفظت أو أُرسلت. لا `.env`. لا كتابة في
  أي غرفة حية. لا نسخ حرفي لأمثلة علي.
