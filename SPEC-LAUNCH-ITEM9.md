# SPEC-LAUNCH-ITEM9 — ترويسات الأمان (Security Headers)

- البند: (٩) من دورة تجهيز منصة عرض التطبيقات للإطلاق العام
- الأساس: `origin/main` عند `1d9ff09` (feat(notifications): web push …، 2026-12-11 21:40 +03)
- الفرع: `launch/item9-headers`
- القاعدة: تحقّق حياً أولاً قبل أي بناء، وأضف ما ينقص فقط إن نقص شيء فعلاً.

## 1. الهدف

إكمال ترويسات الأمان الست على كل مسارات المنصة الحيّة (الصفحات الثابتة
ومسارات Functions)، دون تغيير أي سلوك آخر: لا منطق غرف، لا تحميل، لا إشعارات.

الترويسات الست في قائمة الفحص:

| الترويسة | الغرض |
|---|---|
| `Strict-Transport-Security` | فرض HTTPS |
| `X-Content-Type-Options: nosniff` | منع تخمين نوع المحتوى |
| `X-Frame-Options: DENY` (أو `frame-ancestors` في CSP) | منع التضمين في إطار |
| `Referrer-Policy` | تقييد معلومات المُحيل |
| `Content-Security-Policy` | تقييد مصادر المحتوى (للمستندات) |
| `Permissions-Policy` | تعطيل الميزات الحساسة غير المستخدمة |

## 2. نتائج الفحص الحي (قبل البناء)

أُجري الفحص بـ `curl` مع User-Agent متصفح، 2026-12-11 ~18:57–18:58 GMT
(21:57–21:58 +03)، على `https://apps-showcase.pages.dev/` وعلى
`https://apps-showcase.pages.dev/api/latest` (GET — الطلب الفعلي؛ طلب HEAD
على `/api/latest` يردّ HTML بديل SPA، فهو غير معتمد).

### الصفحة الثابتة `GET /` — 5 من 6 موجودة

| الترويسة | الحالة | القيمة الحية |
|---|---|---|
| Strict-Transport-Security | موجودة | `max-age=31536000; includeSubDomains` |
| X-Content-Type-Options | موجودة | `nosniff` |
| X-Frame-Options | موجودة | `DENY` |
| Referrer-Policy | موجودة | `strict-origin-when-cross-origin` |
| Content-Security-Policy | موجودة | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://api.github.com https://raw.githubusercontent.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://firestore.googleapis.com https://rfielbpyvgcpqqebmtgd.supabase.co; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` |
| Permissions-Policy | **ناقصة** | — |

### مسار Functions `GET /api/latest` — 1 من 6 موجودة

الجسم JSON حي فعلاً: `{"ok":true,"source":"live","fetchedAt":"2026-12-11T18:58:23.693Z",…}`،
14,247 بايت، `Content-Type: application/json; charset=utf-8`، `Cache-Control: no-store`.

| الترويسة | الحالة | القيمة الحية |
|---|---|---|
| Strict-Transport-Security | **ناقصة** | — |
| X-Content-Type-Options | موجودة | `nosniff` |
| X-Frame-Options | **ناقصة** | — |
| Referrer-Policy | **ناقصة** | — |
| Content-Security-Policy | **غير مطبَّقة** (انظر §4) | — |
| Permissions-Policy | **ناقصة** | — |

### تحفظات الفحص (وكيف حُسمت)

- **بروكسي خروج VM:** الرد يحمل سطر `HTTP/1.1 200 Connection Established`
  (CONNECT proxy)، لكن ترويسات الأصل تمرّ كما هي (`CF-RAY` و`Nel` و`Report-To`
  ظاهرة). النقص ليس أثر بروكسي: الكود يؤكده — ملف `_headers` لا يحمل
  `Permissions-Policy` أصلاً، وكل مسارات Functions تضبط `nosniff` فقط.
- **توثيق Cloudflare (Context7، developers.cloudflare.com/pages):**
  ترويسات `_headers` المخصصة **لا تُطبَّق على ردود Pages Functions** حتى لو
  طابق المسار قاعدة في `_headers`؛ يجب إرفاق الترويسات داخل كود Functions.
  وهذا يفسّر غياب HSTS وReferrer-Policy وX-Frame-Options عن `/api/latest`
  رغم وجودها في `_headers`.
- فحص معاذ الحي 2026-12-11 18:48 (JSON محدّث + ترويسات أمان) متسق مع هذا
  الفحص: ما رآه كان الترويسات الموجودة فعلاً؛ النقص الحالي في ترويسة واحدة
  على الثابت، وأربع على Functions.

## 3. التغييرات (ما ينقص فقط)

### 3.1 `public/_headers` — سطر واحد

إضافة `Permissions-Policy` إلى قاعدة `/*` الموجودة، بالقيمة نفسها المستخدمة
في Functions (انظر 3.3) — لتتساوى الصفحات الثابتة مع مسارات API.

### 3.2 `functions/api/_middleware.ts` — ملف جديد

وسيط Pages Functions على نطاق `/api/*` (النمط الموثّق في Cloudflare:
`onRequest` يستدعي `context.next()` ثم يضبط الترويسات على الرد):

- `Strict-Transport-Security: max-age=31536000; includeSubDomains`
- `X-Frame-Options: DENY`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `Permissions-Policy: <القيمة في 3.3>`

يُضبط `nosniff` أصلاً في كل مسار على حدة، فلا يمسّه الوسيط. لا تعديل
على أي ملف مسار منفرد (~40 ملفاً) — الوسيط الواحد يغطيها كلها، بما فيها
المسارات المتداخلة (`/api/rooms/[id]/…`).

### 3.3 قيمة `Permissions-Policy`

```
camera=(), microphone=(), geolocation=(), payment=(), usb=(), magnetometer=(), gyroscope=(), accelerometer=()
```

مبرَّر: بحث في `src/` و`functions/` أكّد عدم استخدام أي من هذه الميزات
(لا `geolocation` ولا `getUserMedia` ولا حساسات ولا `PaymentRequest` ولا USB).
ما لم يُذكر يبقى على افتراضي المتصفح (مسموح) — لذلك **لا** تُذكر
`clipboard-read`/`clipboard-write`: التطبيق يستخدم `navigator.clipboard`
في نسخ رموز الغرف والتوكنات (`src/lib/share.ts` ولوحات التوكنات)، فيبقى مسموحاً.

## 4. قرارات صريحة (ما لن يُبنى)

- **لا CSP على ردود JSON:** CSP تُفرَض على المستندات؛ ردّ JSON من `fetch`
  لا سياق مستند له، فإضافة CSP الطويلة لكل رد API تضيف بايتات بلا حماية.
  CSP تبقى على الصفحات الثابتة (المستندات) حيث تنفع. هذا ليس نقصاً.
- **لا `X-Frame-Options` بديلة في Functions:** القيمة `DENY` مطابقة
  للثابت، ودفاع إضافي رخيص على الردود غير HTML.
- **لا تغيير في `_headers` غير سطر `Permissions-Policy`.**
- **لا تعديل على أي مسار Functions منفرد.**
- **لا مساس بمنطق الغرف أو التحميل أو الإشعارات أو أي سلوك آخر.**

## 5. استراتيجية الاختبار (TDD)

ملف اختبار جديد `tests/security-headers.test.ts`:

1. **RED أولاً:** اختبار يستورد الوسيط `functions/api/_middleware.ts`
   وينادي `onRequest` بسياق وهمي (`next()` يردّ `Response` JSON بلا ترويسات)،
   ويثبت أن الرد الخارج يحمل الترويسات الأربع الناقصة + بقاء `nosniff`
   والجسم كما هو. واختبار يقرأ `public/_headers` ويثبت سطر
   `Permissions-Policy` بقيمته الكاملة.
2. **GREEN:** الوسيط + سطر `_headers`.
3. **عدم الانحدار:** الوسيط لا يغيّر الجسم ولا الحالة ولا `Content-Type`
   ولا `Cache-Control`؛ وترويسات موجودة مسبقاً (`nosniff`) لا تُمحى.

أوامر التحقق في النسخة: `bun run lint` (tsc) ثم `bun test tests/` ثم
`bun run build`. متغيرات Supabase غير متوفرة — يجب أن ينجح البناء بدونها.

## 6. معايير النجاح

1. `public/_headers` يحمل `Permissions-Policy` بالقيمة في §3.3.
2. كل رد من `/api/*` يحمل `Strict-Transport-Security` و`X-Frame-Options`
   و`Referrer-Policy` و`Permissions-Policy` (يثبتها الاختبار على مخرجات الوسيط).
3. `bun run lint` نظيف، و`bun test tests/` كلها خضراء، و`bun run build` ناجح.
4. لا ملف آخر تغيّر غير: `SPEC-LAUNCH-ITEM9.md`، `BUILD-LAUNCH-ITEM9.md`،
   `tests/security-headers.test.ts`، `functions/api/_middleware.ts`،
   `public/_headers`.
5. لا أسرار في أي ملف؛ لا `.env`؛ لا كتابة في أي غرفة حية.

## 7. خارج النطاق

- مراجعة/‏QA مستقلان، تحقق بايتات، تحقق حي بعد النشر — ملغاة بأمر علي؛
  هو يختبر بنفسه. الدفع والنشر يتولاهما المنسق.
- أي ترويسة أخرى (مثل `Cross-Origin-Opener-Policy`) — لم تُطلب، لا تُضاف.
- 21st وStrix غير مطلوبين (أمر دائم). المراجعة الأمنية يدوية بدل Strix.

## 8. افتراضات

- وسيط `functions/api/_middleware.ts` يُطبَّق على كل مسارات `/api/*`
  المتداخلة (موثّق في Cloudflare؛ ويثبتها الاختبار على مستوى الوحدة،
  والتحقق الحي بعد النشر يتولاه المنسق/علي).
- ترويسات Cloudflare الافتراضية (`Server: cloudflare`، `Report-To`، `Nel`)
  ليست في النطاق.
