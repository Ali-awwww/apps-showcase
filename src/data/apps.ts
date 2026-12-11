import { AppDefinition, FilterCategory } from '../types/app';

export const GITHUB_OWNER = 'Ali-awwww';
export const GITHUB_PROFILE_URL = `https://github.com/${GITHUB_OWNER}`;

export const FILTER_CATEGORIES: FilterCategory[] = [
  'الكل',
  'أدوات',
  'تسوق',
  'تطوير',
  'ألعاب',
];

export const APPS_CATALOG: AppDefinition[] = [
  {
    repo: 'phone-agent',
    name: 'وكيل الهاتف',
    category: 'أدوات',
    iconId: 'phone-agent',
    // Launch item 8: curated keywords for what the app does (never
    // the category or part of the name — those already match).
    tags: ['أوامر صوتية', 'أتمتة', 'تنظيم التطبيقات', 'منبه', 'تذكير', 'مساعد ذكي'],
    androidPackage: 'com.aistudio.phoneagent.wakeel',
    androidScheme: 'phoneagent',
    // Launch item 4 — source: app/src/main/AndroidManifest.xml on main
    // (2026-12-11) + the README's own six-permission list + the
    // accessibility config (screen reading + gestures + screenshots).
    // Plumbing excluded per SPEC §3: FOREGROUND_SERVICE*,
    // WAKE_LOCK, VIBRATE, ACCESS_NETWORK_STATE.
    permissions: [
      {
        id: 'accessibility-service',
        title: 'خدمة إمكانية الوصول',
        why: 'يقرأ عناصر الشاشة (النصوص والأزرار) ليتحقق من كل خطوة قبل تنفيذها، ويضغط ويمرّر بموافقتك، وقد يلتقط صورة للشاشة للتحقق فقط.',
      },
      {
        id: 'android.permission.RECORD_AUDIO',
        title: 'الميكروفون',
        why: 'يسمع أوامرك الصوتية بالعربية وينفذها.',
      },
      {
        id: 'android.permission.QUERY_ALL_PACKAGES',
        title: 'قائمة التطبيقات المثبّتة',
        why: 'يعرض تطبيقاتك ويرتّبها ويبحث فيها ويفتحها لك.',
      },
      {
        id: 'android.permission.PACKAGE_USAGE_STATS',
        title: 'إحصائيات استخدام التطبيقات',
        why: 'يعرف أي التطبيقات لم تستخدمها منذ مدة ليقترح إخفاءها.',
      },
      {
        id: 'android.permission.POST_NOTIFICATIONS',
        title: 'الإشعارات',
        why: 'يُظهر تنبيهات التذكيرات والمنبهات التي ضبطتها.',
      },
      {
        id: 'android.permission.SCHEDULE_EXACT_ALARM',
        title: 'المنبهات الدقيقة',
        why: 'يضبط منبهاتك وتذكيراتك في وقتها المحدد بالضبط.',
      },
      {
        id: 'com.android.alarm.permission.SET_ALARM',
        title: 'ضبط المنبه',
        why: 'يضيف منبهاً إلى تطبيق الساعة في هاتفك.',
      },
      {
        id: 'android.permission.MANAGE_EXTERNAL_STORAGE',
        title: 'الوصول إلى كل الملفات',
        why: 'يصل إلى ملفات جهازك عندما تطلب منه مهمة تتعلق بملف.',
      },
      {
        id: 'android.permission.SYSTEM_ALERT_WINDOW',
        title: 'العرض فوق التطبيقات الأخرى',
        why: 'يُظهر نافذة الوكيل فوق أي تطبيق تستخدمه لتتحدث معه دون مغادرة تطبيقك.',
      },
      {
        id: 'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
        title: 'العمل دون قيود البطارية',
        why: 'حتى لا يوقف النظام خدمة الاستماع والمنبهات لتوفير البطارية.',
      },
      {
        id: 'android.permission.RECEIVE_BOOT_COMPLETED',
        title: 'البدء عند تشغيل الهاتف',
        why: 'يعيد تشغيل خدمة الوكيل والتذكيرات بعد إعادة تشغيل الهاتف.',
      },
      {
        id: 'android.permission.USE_BIOMETRIC',
        title: 'البصمة',
        why: 'يسمح للتطبيق بطلب التحقق ببصمتك عند الحاجة.',
      },
      {
        id: 'android.permission.USE_FINGERPRINT',
        title: 'بصمة الإصبع (الاسم القديم)',
        why: 'الاسم القديم لإذن البصمة في إصدارات أندرويد السابقة.',
      },
      {
        id: 'android.permission.WRITE_SETTINGS',
        title: 'تغيير إعدادات النظام',
        why: 'يغيّر إعدادات مثل الصوت أو السطوع عندما تطلب منه ذلك.',
      },
      {
        id: 'android.permission.MODIFY_AUDIO_SETTINGS',
        title: 'إعدادات الصوت',
        why: 'يضبط الصوت أثناء تنفيذ أوامرك الصوتية.',
      },
      {
        id: 'android.permission.INTERNET',
        title: 'الاتصال بالإنترنت',
        why: 'يرسل طلباتك إلى الذكاء الاصطناعي (Gemini) ويعيد إجاباته.',
      },
    ],
  },
  {
    repo: 'abu-jrin-market',
    name: 'سوق قرية أبو جرين',
    category: 'تسوق',
    iconId: 'abu-jrin-market',
    // Live web version (verified 200, 2026-12-03): the repo deploys it via
    // the "نشر الموقع على GitHub Pages" workflow (deploy-pages.yml).
    webUrl: 'https://ali-awwww.github.io/abu-jrin-market/',
    // Not a game: the button reads "افتح نسخة الويب", not "العب على الويب".
    webLabel: 'افتح نسخة الويب',
    // Launch item 8 tags: what the app does (buyer price comparison
    // across the village shops, WhatsApp booking, village map).
    tags: ['دكاكين', 'مقارنة الأسعار', 'خريطة', 'واتساب'],
    androidPackage: 'com.abujrin.market',
    // No androidScheme: the repo ships no AndroidManifest and its
    // capacitor.config.ts only sets server.androidScheme "https" (the
    // WebView serving scheme, not a deep link). No deep-link scheme is
    // declared anywhere, so there is no "Open the app" button for it.
    // Launch item 4 — no committed manifest: INTERNET is the Capacitor
    // default, RECORD_AUDIO comes from the @capacitor-community/
    // speech-recognition dependency (its own manifest declares it).
    permissions: [
      {
        id: 'android.permission.INTERNET',
        title: 'الاتصال بالإنترنت',
        why: 'لعرض منتجات السوق وصورها.',
      },
      {
        id: 'android.permission.RECORD_AUDIO',
        title: 'الميكروفون',
        why: 'للبحث الصوتي عن المنتجات فقط عندما تضغط زر الميكروفون.',
      },
    ],
  },
  {
    repo: '-Vibe-coding',
    name: 'فيب كودينغ',
    category: 'تطوير',
    iconId: '-Vibe-coding',
    // Launch item 8 tags: the one app whose real job is programming —
    // «برمجة» matches here and nowhere else (crash-diagnoser's README
    // says «دون أن تكون مطوّراً»; phone-agent is a personal assistant).
    tags: ['برمجة', 'تحليل الأعطال', 'ذكاء اصطناعي', 'مطورين'],
    androidPackage: 'com.aistudio.crashintelligence.vyfrip',
    // No androidScheme: the app declares no `vibecoding` scheme. Its only
    // custom scheme is its own package id, bound to host `auth` and the
    // fixed paths /recovery and /email-confirmation (OAuth callback) — a
    // generic open intent could never match it. No "Open the app" button.
    // Launch item 4 — source: app/src/main/AndroidManifest.xml on main
    // + MyAppsDiagnosisAccessibilityService.kt (reads the current screen
    // to detect crash/ANR dialogs; never reads passwords).
    permissions: [
      {
        id: 'accessibility-service',
        title: 'خدمة إمكانية الوصول',
        why: 'يقرأ الشاشة الحالية لاكتشاف حوار انهيار أو تجمّد التطبيق وتشخيص سببه، ولا يقرأ كلمات المرور أبداً.',
      },
      {
        id: 'android.permission.POST_NOTIFICATIONS',
        title: 'الإشعارات',
        why: 'يُعلمك عند اكتشاف عطل أو انتهاء التشخيص.',
      },
      {
        id: 'android.permission.INTERNET',
        title: 'الاتصال بالإنترنت',
        why: 'لجلب المحتوى من الإنترنت عند الحاجة.',
      },
    ],
  },
  {
    repo: '-AW',
    name: 'AW',
    category: 'أدوات',
    iconId: '-AW',
    // Launch item 8 tags.
    tags: ['مشغل وسائط', 'فيديو', 'موسيقى', 'صوتيات', 'قوائم تشغيل', 'دون اتصال'],
    androidPackage: 'com.aistudio.awplayer.kxmpzq',
    // No androidScheme: the manifest declares no custom URL scheme at
    // all (launcher + media session only). No "Open the app" button.
    // Launch item 4 — source: app/src/main/AndroidManifest.xml on main.
    // FOREGROUND_SERVICE_MEDIA_PLAYBACK is the one foreground-service
    // type shown: it is why playback keeps going in the background.
    permissions: [
      {
        id: 'android.permission.INTERNET',
        title: 'الاتصال بالإنترنت',
        why: 'لبثّ الوسائط وتحميل بياناتها.',
      },
      {
        id: 'android.permission.READ_MEDIA_AUDIO',
        title: 'ملفات الصوت',
        why: 'يجد ملفات الصوت في جهازك ويشغّلها.',
      },
      {
        id: 'android.permission.READ_MEDIA_VIDEO',
        title: 'ملفات الفيديو',
        why: 'يجد ملفات الفيديو في جهازك ويشغّلها.',
      },
      {
        id: 'android.permission.READ_EXTERNAL_STORAGE',
        title: 'قراءة الملفات (الاسم القديم)',
        why: 'الاسم القديم لإذن قراءة ملفات الوسائط في إصدارات أندرويد السابقة.',
      },
      {
        id: 'android.permission.WRITE_EXTERNAL_STORAGE',
        title: 'حفظ الملفات (الاسم القديم)',
        why: 'الاسم القديم لإذن حفظ ملفات الوسائط في إصدارات أندرويد السابقة.',
      },
      {
        id: 'android.permission.MODIFY_AUDIO_SETTINGS',
        title: 'إعدادات الصوت',
        why: 'يضبط صوت التشغيل ومسارات الصوت.',
      },
      {
        id: 'android.permission.POST_NOTIFICATIONS',
        title: 'الإشعارات',
        why: 'يُظهر شريط التحكم بالتشغيل في الإشعارات.',
      },
      {
        id: 'android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS',
        title: 'العمل دون قيود البطارية',
        why: 'حتى لا يوقف النظام التشغيل في الخلفية لتوفير البطارية.',
      },
      {
        id: 'android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK',
        title: 'التشغيل في الخلفية',
        why: 'يواصل تشغيل الصوت والفيديو وأنت تستخدم تطبيقاً آخر.',
      },
    ],
  },
  {
    // Present in the live deployed bundle but missing from this checkout —
    // restored here so a rebuild from this tree cannot silently drop it.
    // No custom URL scheme: the app declares none, so there is no
    // "Open the app" button for it (same as any app without androidScheme).
    repo: 'crash-diagnoser',
    name: 'مشخّص الكراش',
    category: 'أدوات',
    iconId: 'crash-diagnoser',
    // Launch item 8 tags.
    tags: ['تشخيص الأعطال', 'كراش', 'سجل الأعطال', 'شيزوكو'],
    androidPackage: 'com.aistudio.crashdiagnoser',
    // Launch item 4 — source: app/src/main/AndroidManifest.xml on main.
    permissions: [
      {
        id: 'android.permission.QUERY_ALL_PACKAGES',
        title: 'قائمة التطبيقات المثبّتة',
        why: 'يعرف أي تطبيق تعطّل ليشخّص سببه.',
      },
      {
        id: 'android.permission.POST_NOTIFICATIONS',
        title: 'الإشعارات',
        why: 'يُعلمك عند اكتشاف عطل أو انتهاء التشخيص.',
      },
      {
        id: 'android.permission.INTERNET',
        title: 'الاتصال بالإنترنت',
        why: 'لجلب المحتوى من الإنترنت عند الحاجة.',
      },
    ],
  },
  {
    // Cycle 40, backlog 564: the family 4-player mini-games app.
    // No androidScheme: the manifest at tag v1.0.0 declares no custom
    // URL scheme (launcher intent-filter only), so there is no
    // "Open the app" button for it. No webUrl: no web version exists.
    // No README.md at the tag either, so the card/detail description
    // sections stay hidden until the repo gains one.
    repo: 'family-games',
    name: 'تحدي العائلة',
    category: 'ألعاب',
    iconId: 'family-games',
    // Launch item 8 tags.
    tags: ['عائلة', 'لاعبين', 'بطولة', 'روبوت', 'دون اتصال'],
    androidPackage: 'com.aistudio.familygames',
    // Launch item 4 — source: app/src/main/AndroidManifest.xml on main:
    // zero uses-permission — fully offline by design (the manifest's own
    // comment: no ads can load, no data can leave the device).
    permissions: [],
  },
  {
    // صديق المسلم — Mushaf app, restored to the showcase by Ali's
    // order 2026-12-09 (reverses the cycle-15 retirement). Lands in
    // «أدوات» — no new religious category, same reasoning as cycle 41.
    // No webUrl: no verified web version exists.
    repo: 'sadiq-al-muslim',
    name: 'صديق المسلم',
    category: 'أدوات',
    iconId: 'sadiq-al-muslim',
    // Launch item 8 tags.
    tags: ['قرآن', 'مصحف', 'تلاوة', 'تفسير', 'ختمة', 'قراء'],
    androidPackage: 'com.sadiqalmuslim.app',
    androidScheme: 'sadiqalmuslim',
    // Launch item 4 — source: android/app/src/main/AndroidManifest.xml
    // on main (the Flutter manifest; namespace/applicationId
    // com.sadiqalmuslim.app in android/app/build.gradle.kts). The stale
    // app/src/main/AndroidManifest.xml (old native shell) is ignored.
    permissions: [
      {
        id: 'android.permission.POST_NOTIFICATIONS',
        title: 'الإشعارات',
        why: 'ليُنبّهك في أوقات الصلاة والتذكيرات التي ضبطتها.',
      },
      {
        id: 'android.permission.SCHEDULE_EXACT_ALARM',
        title: 'المنبهات الدقيقة',
        why: 'ليُنبّهك في وقت الصلاة المحدد بالضبط.',
      },
      {
        id: 'android.permission.RECEIVE_BOOT_COMPLETED',
        title: 'البدء عند تشغيل الهاتف',
        why: 'يعيد ضبط منبهات الصلاة بعد إعادة تشغيل الهاتف.',
      },
      {
        id: 'android.permission.INTERNET',
        title: 'الاتصال بالإنترنت',
        why: 'لجلب المحتوى من الإنترنت عند الحاجة.',
      },
    ],
  },
  {
    // سباق المعلومات — quiz game, restored to the showcase by Ali's
    // order 2026-12-09 (reverses the cycle-15 retirement). Lands in
    // «ألعاب» — the old «إسلامي» category no longer exists
    // (AppCategory is أدوات/تسوق/تطوير/ألعاب). Web version verified
    // 200, 2026-12-09; the manifest declares the sibaqalmaalumat
    // deep-link scheme.
    repo: 'sibaq-al-maalumat',
    name: 'سباق المعلومات',
    category: 'ألعاب',
    iconId: 'sibaq-al-maalumat',
    // Launch item 8 tags.
    tags: ['أسئلة', 'معلومات إسلامية', 'سباق', 'تحدي يومي', 'بطولة', 'فقه', 'حديث', 'سيرة'],
    webUrl: 'https://ali-awwww.github.io/sibaq-al-maalumat/',
    androidPackage: 'com.sibaqalmaalumat.app',
    androidScheme: 'sibaqalmaalumat',
    // Launch item 4 — source: android/app/src/main/AndroidManifest.xml
    // on main: INTERNET only.
    permissions: [
      {
        id: 'android.permission.INTERNET',
        title: 'الاتصال بالإنترنت',
        why: 'للاتصال بالإنترنت للعب الجماعي وتحميل الأسئلة.',
      },
    ],
  },
];

export function getRepoGithubUrl(repo: string): string {
  return `${GITHUB_PROFILE_URL}/${repo}`;
}

// SECFIX-1 FIX-6 — catalog pinning: stable slugs + retired/renamed
// redirect map.
//
// NOTE (addendum R2): F2-as-reported was REFUTED — detail links already
// resolve from the static catalog and old links keep working. This map
// is DIRECTED HARDENING, not a bug fix: it pins the behaviour for the
// next rename/retirement instead of leaving it to the generic card.
// The slug IS the pin — it never changes when a repo is renamed — and
// this map records what an old slug means now:
//   { redirectTo: '<current repo>' } — a renamed app: old links
//     redirect to the current slug (consulted by normaliseAppPath in
//     src/App.tsx).
//   { retired: true } — a retired app: old links land on the dedicated
//     retired notice in AppDetailPage, not the generic card.
// The map starts with the two cycle-15 retirements (Ali's order
// 2026-12-04). No rename has happened yet, so there is no redirect
// entry — the mechanism is proven by the unit test with a custom map.
export type RetiredSlugEntry =
  | { redirectTo: string }
  | { retired: true };

export const RETIRED_SLUGS: Record<string, RetiredSlugEntry> = {
  'muslim-assistant': { retired: true },
  'adhan-reminder': { retired: true },
};

export function resolveSlugRedirect(
  slug: string,
  map: Record<string, RetiredSlugEntry> = RETIRED_SLUGS
): RetiredSlugEntry | null {
  return map[slug.toLowerCase()] ?? null;
}

export function isRetiredSlug(
  slug: string,
  map: Record<string, RetiredSlugEntry> = RETIRED_SLUGS
): boolean {
  const entry = resolveSlugRedirect(slug, map);
  return !!entry && 'retired' in entry && entry.retired === true;
}

// Display/route slug for an app: the repo name without leading dashes.
// Repos such as "-AW" and "-Vibe-coding" start with a dash, which made
// detail links read "#/app/-AW". Links and share URLs use this clean slug;
// the router (App.tsx) still accepts the raw repo name too, so old
// "#/app/-AW" links keep working.
export function getAppRouteSlug(repo: string): string {
  return repo.replace(/^-+/, '');
}

/** Label of the web-version button: «العب على الويب» for games, or the
 * app's own webLabel when its web version is not a game (the market). */
export function getWebButtonLabel(app: AppDefinition): string {
  return app.webLabel ?? 'العب على الويب';
}

/** Short label of the web-version button, used ONLY in the card's button
 * row (AppCard). Measured with the real font (IBM Plex Sans Arabic 600
 * @14px, HarfBuzz-shaped): the full labels are 136.0px («العب على الويب»)
 * and 142.1px («افتح نسخة الويب») as natural button widths, but the row
 * grants the web button only 138px at 360 (two flex-1 buttons in a 286px
 * inner row) and 130px at viewport 484–537 on Android (three flex-1
 * buttons in a 410px inner row) — so the full text overflowed its
 * background by up to ~12px (cycle 6, backlog 293 + the QA-5 "web-button
 * zero margin at 360" note). The short label is 79.7px natural, so it
 * fits every grant with 50px+ of margin. The detail page keeps the full
 * labels — its buttons have room. */
export const WEB_BUTTON_SHORT_LABEL = 'الويب';
