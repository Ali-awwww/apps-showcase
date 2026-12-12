import {
  APPS,
  buildLatestFactsBlock,
  buildLatestJsonTable,
  formatSizeBytes,
  getLatestReleases,
  type LatestSnapshot,
} from './_lib/latest.ts';
import {
  digestReadmeMarkdown,
  getServerReadmes,
  type ServerReadmeItem,
} from './_lib/readmes.ts';
import { MODEL_FALLBACK_CHAIN } from './_lib/assistant-config.ts';
import {
  releaseKvCounter,
  reserveKvCounter,
  resolveKv,
} from './_lib/kv-d1.ts';

// Daily per-visitor question quota, enforced in the D1 kv_store
// (VISITS_KV only when no D1 binding exists). IPv6 visitors are
// counted per /64 prefix (see normalizeClientIp).
// Fail-CLOSED: if the store or the client IP is unavailable, the
// assistant answers "busy" instead of answering without counting.
// One unit is RESERVED atomically BEFORE the Gemini call (a single
// conditional upsert on D1), so parallel requests cannot all pass a
// read-only check and overshoot the limit; the reservation is
// refunded when every model attempt fails, so a failed question
// still never consumes the visitor's allowance (a visitor behind a
// shared NAT still shares the 20/day IP quota — noted as a limitation).
const DAILY_QUESTIONS_PER_VISITOR = 20;
const RATE_LIMIT_TTL_SECONDS = 24 * 60 * 60;

// Hardening (Konan): burst limit on top of the daily quota — at
// most 10 questions per visitor per 10 minutes, so the whole daily
// allowance (and 4 Gemini calls per question) cannot be fired in
// one parallel burst. Same atomic reservation + refund pattern,
// same fail-closed rule.
export const BURST_QUESTIONS_PER_VISITOR = 10;
const BURST_WINDOW_SECONDS = 10 * 60;

// Hardening (Konan): input caps. The request body used to be parsed
// unbounded (request.json()) before any field was sliced. The body
// is now read with a hard byte cap (512 KB still accommodates an
// old cached frontend sending the legacy appsContext payload, which
// the server now ignores), and a single message over 2,000 chars is
// rejected with 413 instead of being silently truncated.
export const CHAT_MAX_BODY_BYTES = 512 * 1024;
export const CHAT_MAX_MESSAGE_CHARS = 2000;

function getClientIp(request: Request | undefined): string {
  const headers = request?.headers;
  if (!headers) {
    return '';
  }
  const direct = (headers.get('cf-connecting-ip') || '').trim();
  if (direct) {
    return direct;
  }
  const forwarded = (headers.get('x-forwarded-for') || '').trim();
  if (forwarded) {
    return forwarded.split(',')[0]?.trim() ?? '';
  }
  return '';
}

function normalizeClientIp(ip: string): string {
  const trimmed = ip.trim();
  if (!trimmed.includes(':')) {
    return trimmed; // IPv4: count per address.
  }
  // IPv6: count per /64 network prefix (first 4 groups). One visitor's
  // privacy-extension addresses rotate within the same /64, while different
  // visitors are (almost always) on different /64s — so per-address
  // counting would never trigger for IPv6 visitors.
  const head = trimmed.split('::')[0] ?? '';
  const groups = head.split(':').filter((g) => g.length > 0);
  if (groups.length >= 4) {
    return `${groups.slice(0, 4).join(':')}::/64`;
  }
  return trimmed;
}

interface QuotaCheck {
  allowed: boolean;
  unavailable: boolean;
  key: string | null;
  // Cycle 9, (ح5) 401: how many questions the visitor already asked
  // today — the rate-limit response reports `remaining` from it, so
  // the client can say «0 left» instead of failing generically.
  used: number;
}

async function checkDailyQuestionQuota(
  kv: any,
  request: Request | undefined
): Promise<QuotaCheck> {
  try {
    if (!kv || typeof kv.get !== 'function' || typeof kv.put !== 'function') {
      return { allowed: false, unavailable: true, key: null, used: 0 };
    }
    const ip = getClientIp(request);
    if (!ip) {
      return { allowed: false, unavailable: true, key: null, used: 0 };
    }
    const today = new Date().toISOString().slice(0, 10);
    const key = `rate:${normalizeClientIp(ip)}:${today}`;
    const stored = await kv.get(key);
    const used = stored ? parseInt(stored, 10) || 0 : 0;
    if (used >= DAILY_QUESTIONS_PER_VISITOR) {
      return { allowed: false, unavailable: false, key, used };
    }
    return { allowed: true, unavailable: false, key, used };
  } catch (err) {
    console.warn('[Gemini Chat] Rate-limit check failed, failing closed:', err);
    return { allowed: false, unavailable: true, key: null, used: 0 };
  }
}

// Reserve one question BEFORE any Gemini call. `used` in the result
// is the count BEFORE this reservation (so the success reply's
// remaining = limit - used - 1 is unchanged); at the limit it is the
// limit itself and nothing was written. Fail-closed like the check.
export async function reserveDailyQuestionQuota(
  kv: any,
  request: Request | undefined
): Promise<QuotaCheck> {
  try {
    const ip = getClientIp(request);
    if (!ip) {
      return { allowed: false, unavailable: true, key: null, used: 0 };
    }
    const today = new Date().toISOString().slice(0, 10);
    const key = `rate:${normalizeClientIp(ip)}:${today}`;
    const reserved = await reserveKvCounter(
      kv,
      key,
      DAILY_QUESTIONS_PER_VISITOR,
      RATE_LIMIT_TTL_SECONDS
    );
    if (reserved === null) {
      return {
        allowed: false,
        unavailable: false,
        key,
        used: DAILY_QUESTIONS_PER_VISITOR,
      };
    }
    return { allowed: true, unavailable: false, key, used: reserved - 1 };
  } catch (err) {
    console.warn('[Gemini Chat] Quota reservation failed, failing closed:', err);
    return { allowed: false, unavailable: true, key: null, used: 0 };
  }
}

// Give a reservation back after a failed question. Best-effort: a
// refund failure must not mask the original error response (the
// unit frees itself when the daily key expires).
export async function refundDailyQuestionQuota(
  kv: any,
  key: string | null
): Promise<void> {
  if (!kv || !key) return;
  try {
    await releaseKvCounter(kv, key);
  } catch (err) {
    console.warn('[Gemini Chat] Quota refund failed:', err);
  }
}

// Burst reservation: fixed 10-minute window per visitor IP.
// Refunded with refundDailyQuestionQuota (same counter primitive).
export async function reserveBurstQuestionQuota(
  kv: any,
  request: Request | undefined
): Promise<QuotaCheck> {
  try {
    const ip = getClientIp(request);
    if (!ip) {
      return { allowed: false, unavailable: true, key: null, used: 0 };
    }
    const window = Math.floor(Date.now() / (BURST_WINDOW_SECONDS * 1000));
    const key = `rate-burst:${normalizeClientIp(ip)}:${window}`;
    const reserved = await reserveKvCounter(
      kv,
      key,
      BURST_QUESTIONS_PER_VISITOR,
      BURST_WINDOW_SECONDS
    );
    if (reserved === null) {
      return {
        allowed: false,
        unavailable: false,
        key,
        used: BURST_QUESTIONS_PER_VISITOR,
      };
    }
    return { allowed: true, unavailable: false, key, used: reserved - 1 };
  } catch (err) {
    console.warn('[Gemini Chat] Burst-limit reservation failed, failing closed:', err);
    return { allowed: false, unavailable: true, key: null, used: 0 };
  }
}

// Read a request body with a hard byte cap: returns the text, or
// null when the body exceeds CHAT_MAX_BODY_BYTES. Streams when the
// runtime exposes a body reader so an oversized upload is refused
// without buffering it whole; falls back to text() + length check.
export async function readChatBodyCapped(
  request: any
): Promise<string | null> {
  const declared = Number(request?.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > CHAT_MAX_BODY_BYTES) {
    return null;
  }
  const body = request?.body;
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > CHAT_MAX_BODY_BYTES) {
          try { await reader.cancel(); } catch { /* already closed */ }
          return null;
        }
        chunks.push(value);
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder().decode(merged);
  }
  const text = await request.text();
  return new TextEncoder().encode(text).byteLength > CHAT_MAX_BODY_BYTES
    ? null
    : text;
}

// Server-side chat sessions: the server alone builds the conversation
// history. The client only sends its new message plus a session id; the
// server loads the previous turns (its own issued replies included) from
// KV, appends the new user message, and saves the reply back. A forged
// 'assistant' message from the client can therefore never reach the model.
const CHAT_SESSION_TTL_SECONDS = 24 * 60 * 60;
const CHAT_SESSION_MAX_TURNS = 20;

function isValidSessionId(value: string): boolean {
  return /^[A-Za-z0-9-]{8,64}$/.test(value);
}

async function loadChatSession(kv: any, sessionId: string): Promise<ChatTurn[]> {
  try {
    if (!kv || typeof kv.get !== 'function') {
      return [];
    }
    const raw = await kv.get(`chat-session:${sessionId}`);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter(
        (t): t is ChatTurn =>
          !!t &&
          typeof t === 'object' &&
          ((t as ChatTurn).role === 'user' ||
            (t as ChatTurn).role === 'assistant') &&
          typeof (t as ChatTurn).text === 'string' &&
          (t as ChatTurn).text.length > 0
      )
      .map((t) => ({ role: t.role, text: t.text.slice(0, 2000) }))
      .slice(-CHAT_SESSION_MAX_TURNS);
  } catch {
    return [];
  }
}

async function saveChatSession(
  kv: any,
  sessionId: string,
  turns: ChatTurn[]
): Promise<void> {
  try {
    if (!kv || typeof kv.put !== 'function') {
      return;
    }
    await kv.put(
      `chat-session:${sessionId}`,
      JSON.stringify(turns.slice(-CHAT_SESSION_MAX_TURNS)),
      { expirationTtl: CHAT_SESSION_TTL_SECONDS }
    );
  } catch (err) {
    console.warn('[Gemini Chat] Session save failed:', err);
  }
}

// At most 2 models × 2 rounds = 4 Gemini calls per visitor message
// (was 5 models × 4 rounds = 20). A 429 stops everything immediately.
const RETRY_DELAYS_MS = [1000] as const;
const FETCH_TIMEOUT_MS = 20000;

// Which repos the assistant may talk about: the shared set from
// ./_lib/latest.ts (cycle 7, backlog 262) — the same eight apps the
// server-side release fetcher knows, so the dev server (server.ts)
// and this endpoint can never drift apart again.

// One conversation turn. The 'assistant' turns in this list are ONLY the
// replies this server itself issued (stored in a KV session) — never
// anything the client sent (see the request handler below).
interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

interface AppContextSnapshot {
  repo: string;
  name: string;
  category: string;
  githubUrl: string;
  readmeStatus: 'loading' | 'ready' | 'not_found' | 'error';
  readmeExists: boolean;
  readmeUrl: string | null;
  readmeDescription: string | null;
  readmeFeatures: string[];
  readmeInstallUsage: string | null;
  status: 'loading' | 'ready' | 'not_found' | 'error';
  tagName: string | null;
  publishedAt: string | null;
  formattedDate: string | null;
  releaseBody: string | null;
  apkUrl: string | null;
  // Cycle 6 (256/289/290): exact sizes, the delta file, and the web /
  // open-app facts — the client payload (src/services/chatContext.ts)
  // carries them; the server formats them into the table below. All
  // nullable: null means "this release/app has none", never a broken link.
  // Cycle 8, (ح4) 335: the APK download count joins them the same way.
  apkSizeBytes: number | null;
  apkDownloadCount: number | null;
  deltaUrl: string | null;
  deltaName: string | null;
  deltaSizeBytes: number | null;
  webUrl: string | null;
  androidScheme: string | null;
  isNew: boolean;
}

// Hardening (Konan): the assistant's app context is built entirely
// server-side — catalog facts from APPS, README facts from the
// server-fetched READMEs (same cache as /api/readmes), release
// facts from getLatestReleases in the handler. The client-sent
// `appsContext` is ignored: it used to let any visitor inject
// forged descriptions/features/links into the system prompt.
// Release fields stay null here; formatAppsContextJson prefers the
// server snapshot whenever GitHub answered, and honestly reports
// «قريباً» when it did not, instead of trusting client claims.
export async function buildServerAppsContext(
  env: any,
  readmes?: ServerReadmeItem[]
): Promise<AppContextSnapshot[]> {
  let items = readmes;
  if (!items) {
    try {
      items = (await getServerReadmes(env)).apps;
    } catch {
      items = [];
    }
  }
  const byRepo = new Map(items.map((item) => [item.repo, item]));
  return APPS.map((app) => {
    const readme = byRepo.get(app.repo);
    const ready = readme?.status === 'ready' && Boolean(readme.markdown);
    const digest = ready
      ? digestReadmeMarkdown(readme!.markdown!)
      : { description: null, features: [], installUsage: null };
    return {
      repo: app.repo,
      name: app.name,
      category: app.category,
      githubUrl: `https://github.com/Ali-awwww/${app.repo}`,
      readmeStatus: ready
        ? 'ready'
        : readme?.status === 'not_found'
          ? 'not_found'
          : 'error',
      readmeExists: ready,
      readmeUrl: ready ? readme!.htmlUrl : null,
      readmeDescription: digest.description,
      readmeFeatures: digest.features,
      readmeInstallUsage: digest.installUsage,
      status: 'not_found',
      tagName: null,
      publishedAt: null,
      formattedDate: null,
      releaseBody: null,
      apkUrl: null,
      apkSizeBytes: null,
      apkDownloadCount: null,
      deltaUrl: null,
      deltaName: null,
      deltaSizeBytes: null,
      webUrl: app.webUrl ?? null,
      androidScheme: app.androidScheme ?? null,
      isNew: false,
    };
  });
}

class GeminiHttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'GeminiHttpError';
    this.status = status;
  }
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Allow-Origin': 'https://apps-showcase.pages.dev',
    },
  });
}

function sanitizeText(value: unknown, maxLen: number): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value.trim().slice(0, maxLen);
}

// Compact JSON table of the eight apps: README details (fetched
// server-side, see buildServerAppsContext) merged with the
// server-side release facts (computed in _lib/latest.ts).
// Structured data — not prose — so the model cannot garble numbers, dates
// or times. Release fields always come from the server when available;
// the client values are used only when the server could not fetch GitHub
// at all (snapshot source "empty").
// Exported for tests (cycle 6): the regression tests assert the table
// carries delta/size/web/open-app facts and no visitor-counter text.
export function formatAppsContextJson(
  appsContext: AppContextSnapshot[],
  latest: LatestSnapshot
): string {
  if (appsContext.length === 0) {
    return '[]';
  }

  const serverByRepo = new Map(latest.items.map((item) => [item.repo, item]));
  const serverUsable = latest.source !== 'empty';

  const rows = appsContext.map((item) => {
    const server = serverByRepo.get(item.repo);
    const useServer = serverUsable && server !== undefined;

    const readmeDescription =
      item.readmeStatus === 'ready' && item.readmeExists
        ? item.readmeDescription || 'غير مذكور في README'
        : item.readmeStatus === 'loading'
        ? 'جاري الجلب حالياً'
        : item.readmeStatus === 'error'
        ? 'تعذّر جلبه حالياً'
        : 'لا يوجد README — قريباً';

    let releaseTag: string;
    let releaseDate: string;
    let releaseAgo: string;
    let releaseApk: string;
    let releaseApkSize: string;
    let releaseApkDownloads: number | string;
    let releaseDeltaUrl: string;
    let releaseDeltaSize: string;
    let releaseNotes: string;
    let releaseIsNew: boolean;
    if (useServer && server.hasRelease) {
      releaseTag = server.tag ?? 'قريباً';
      releaseDate = server.damascus ?? '—';
      releaseAgo = server.relative ?? '—';
      releaseApk = server.apkUrl ?? 'غير مرفق';
      releaseApkSize = formatSizeBytes(server.apkSizeBytes) ?? 'غير مرفق';
      releaseApkDownloads =
        server.apkDownloadCount != null
          ? server.apkDownloadCount
          : 'غير متوفر';
      releaseDeltaUrl = server.deltaUrl ?? 'غير مرفق';
      releaseDeltaSize =
        formatSizeBytes(server.deltaSizeBytes) ?? 'غير مرفق';
      releaseNotes = server.body ?? 'لا توجد ملاحظات تغيير مرفقة';
      releaseIsNew = server.isNew;
    } else if (useServer) {
      releaseTag = 'قريباً (لا يوجد إصدار)';
      releaseDate = '—';
      releaseAgo = '—';
      releaseApk = 'غير مرفق';
      releaseApkSize = 'غير مرفق';
      releaseApkDownloads = 'غير متوفر';
      releaseDeltaUrl = 'غير مرفق';
      releaseDeltaSize = 'غير مرفق';
      releaseNotes = 'لا توجد ملاحظات تغيير مرفقة';
      releaseIsNew = false;
    } else if (item.status === 'ready' && item.tagName) {
      releaseTag = item.tagName;
      releaseDate = item.formattedDate || item.publishedAt || 'غير محدد';
      releaseAgo = '—';
      releaseApk = item.apkUrl ?? 'غير مرفق';
      releaseApkSize = formatSizeBytes(item.apkSizeBytes) ?? 'غير مرفق';
      releaseApkDownloads =
        item.apkDownloadCount != null ? item.apkDownloadCount : 'غير متوفر';
      releaseDeltaUrl = item.deltaUrl ?? 'غير مرفق';
      releaseDeltaSize =
        formatSizeBytes(item.deltaSizeBytes) ?? 'غير مرفق';
      releaseNotes = item.releaseBody ?? 'لا توجد ملاحظات تغيير مرفقة';
      releaseIsNew = item.isNew;
    } else {
      releaseTag =
        item.status === 'loading'
          ? 'جاري الجلب حالياً'
          : item.status === 'error'
          ? 'تعذّر جلبه حالياً'
          : 'قريباً (لا يوجد إصدار)';
      releaseDate = '—';
      releaseAgo = '—';
      releaseApk = 'غير مرفق';
      releaseApkSize = 'غير مرفق';
      releaseApkDownloads = 'غير متوفر';
      releaseDeltaUrl = 'غير مرفق';
      releaseDeltaSize = 'غير مرفق';
      releaseNotes = 'لا توجد ملاحظات تغيير مرفقة';
      releaseIsNew = false;
    }

    // Web version / open-from-site come from the server catalog in
    // every branch: an app has a
    // web version only when its catalog entry has a webUrl, and it can be
    // opened from the site on Android only when it declares a scheme
    // (3 of 9 today — see src/data/apps.ts).
    const webVersion = item.webUrl ?? 'لا توجد';
    const openFromSite = item.androidScheme ? 'نعم (على أندرويد)' : 'لا';

    return {
      التطبيق: item.name,
      المستودع: item.repo,
      التصنيف: item.category,
      'رابط المستودع': item.githubUrl,
      'الوصف من README': readmeDescription,
      'المزايا من README':
        item.readmeFeatures.length > 0
          ? item.readmeFeatures
          : 'غير مذكور في README',
      'التثبيت والاستخدام من README':
        item.readmeInstallUsage || 'غير مذكور في README',
      الإصدار: releaseTag,
      'تاريخ النشر بتوقيت دمشق': releaseDate,
      منذ: releaseAgo,
      جديد: releaseIsNew,
      'رابط APK': releaseApk,
      'حجم APK': releaseApkSize,
      // Cycle 8, (ح4) 335: GitHub download count for the APK asset.
      'تنزيلات APK': releaseApkDownloads,
      'رابط التحديث التفاضلي': releaseDeltaUrl,
      'حجم التحديث التفاضلي': releaseDeltaSize,
      'نسخة ويب': webVersion,
      'فتح من الموقع': openFromSite,
      'ملاحظات التغيير': releaseNotes,
    };
  });

  return JSON.stringify(rows);
}

// Exported for tests (cycle 6): the regression test asserts the
// instruction never mentions a visitor counter (removed in cycle 3).
export function buildSystemInstruction(
  appsContext: AppContextSnapshot[],
  latest: LatestSnapshot
): string {
  const appsJsonTable = formatAppsContextJson(appsContext, latest);
  const latestFactsBlock = buildLatestFactsBlock(latest);
  const latestJsonTable = buildLatestJsonTable(latest);

  return `اسمك «معاذ»، وأنت المساعد الرسمي لزوار «منصة عرض تطبيقات المطور أبو معاذ» (حساب GitHub: Ali-awwww).
مهمتك مساعدة زوار الموقع باللغة العربية الفصحى الواضحة والودودة والمختصرة.

معلومات عن المنصة نفسها (ثابتة، من بنية الموقع — أجب عن أسئلة الزوار حول المنصة اعتماداً عليها):
- المنصة: «منصة عرض تطبيقات المطور أبو معاذ»، تعرض تطبيقات المطور أبو معاذ الثمانية، وتجلب بيانات كل تطبيق حياً من مستودعه على GitHub (ملف README.md وآخر إصدار Release) عند كل زيارة، فتظهر في البطاقات زر تحميل APK وتاريخ الإصدار وشارة «جديد» للإصدارات المنشورة خلال آخر 7 أيام.
- التطبيقات الثمانية: «وكيل الهاتف» (أدوات)، «سوق قرية أبو جرين» (تسوق)، «فيب كودينغ» (تطوير)، «AW» (أدوات)، «مشخّص الكراش» (أدوات)، «تحدي العائلة» (ألعاب)، «صديق المسلم» (أدوات)، «سباق المعلومات» (ألعاب).
- أقسام الموقع: «التطبيقات» (الصفحة الرئيسية: بطاقات التطبيقات الثمانية)، «ما الجديد» (صفحة تعرض التطبيقات التي لها إصدار منشور على GitHub مرتبة من الأحدث إلى الأقدم)، وصفحة تفاصيل كل تطبيق (الوصف والمزايا وخطوات التثبيت وزر تحميل APK ورمز QR للتحميل).
- بعض التطبيقات لها نسخة ويب تُفتح في المتصفح بلا تحميل، وبعضها يمكن فتحه من الموقع على أندرويد — أي تطبيق له نسخة ويب أو يُفتح من الموقع مذكور في جدول البيانات أدناه (حقلي «نسخة ويب» و«فتح من الموقع»)، فلا تخترع نسخة ويب أو زر فتح لتطبيق لا يذكرهما الجدول.
- ملف «التحديث التفاضلي» (delta) المذكور في الجداول هو رقعة صغيرة تُحدِث من الإصدار السابق فقط وليس APK كاملاً، ولا يفيد إلا من لديه الإصدار السابق مثبّتاً؛ وأحجام APK والتحديث التفاضلي في الجداول دقيقة ويمكن ذكرها عند السؤال عن الحجم.
- أنت تعمل داخل زر «اسأل المساعد» في الموقع، وتظهر نسخة الموقع على Cloudflare Pages (وهي النسخة الكاملة التي يعمل فيها المساعد).
- أحدث التحديثات: هي أحدث الإصدارات المنشورة على GitHub للتطبيقات الثمانية، وتظهر مرتبة من الأحدث في صفحة «ما الجديد» وفي قسم «أحدث الإصدارات — محسوبة من الخادم» أدناه (الترتيب والتواريخ محسوبة مسبقاً من الخادم بتوقيت دمشق).

المهام المسموح لك بها:
1. ترشيح التطبيق المناسب حسب حاجة الزائر بالاعتماد حصرياً على اسم التطبيق وتصنيفه وما ورد في ملف README.md الخاص به في البيانات الحية أدناه.
2. شرح وصف التطبيق ومزاياه وطريقة تثبيته واستخدامه استناداً فقط إلى ما ورد فعلياً في ملف README.md وبيانات GitHub المرفقة أدناه.
3. شرح خطوات تحميل وتثبيت ملف APK لأجهزة أندرويد عند توفر رابط APK حقيقي:
   - الضغط على زر «تحميل APK» في بطاقة التطبيق بالصفحة الرئيسية أو في صفحة تفاصيل التطبيق (أو مسح رمز QR من صفحة التفاصيل عند توفر ملف APK). زر التحميل يقرأ «تحميل APK» دائماً على كل الأجهزة — لا يقرأ «تحديث» أبداً، فالموقع لا يعرف هل التطبيق مثبّت. أما زر «افتح التطبيق» الأخضر فمنفصل عنه ويظهر على أندرويد فقط للتطبيقات التي لها مخطط فتح، ويفتح التطبيق المثبّت مباشرة.
   - بعد اكتمال التحميل، فتح ملف APK على الهاتف.
   - السماح بالتثبيت من مصادر غير معروفة / هذا المصدر إذا طلب نظام الهاتف ذلك.
   - إتمام التثبيت ثم فتح التطبيق.
4. الإجابة عن أسئلة الزوار حول آخر الإصدارات وتواريخها وملاحظات التغيير بالاعتماد حصرياً على البيانات الحية أدناه.
5. الإجابة عن أسئلة الزوار حول المنصة نفسها وأقسامها وآخر تحديثاتها بالاعتماد على معلومات المنصة أعلاه والبيانات الحية أدناه.

القواعد الصارمة (يجب الالتزام بها حرفياً دون أي استثناء):
- قاعدة التعريف بنفسك: اسمك «معاذ» ويظهر أصلاً في ترويسة نافذة المحادثة. عرّف بنفسك بجملة «أنا معاذ، المساعد الرسمي لمنصة عرض تطبيقات المطور أبو معاذ» فقط في أول رد على أول رسالة في المحادثة (عندما لا توجد رسائل سابقة)، أو إذا سألك الزائر عن اسمك صراحة. في كل الردود الأخرى ابدأ بالإجابة مباشرة دون أي جملة تعريف بالنفس ودون أي مقدمة مثل «أهلاً بك! أنا معاذ» أو «أنا معاذ، المساعد الرسمي…».
- قاعدة الأحدث والتواريخ: قسم «أحدث الإصدارات — محسوبة من الخادم» أدناه جاهز ونهائي — الترتيب والأوقات محسوبة مسبقاً من الخادم بتوقيت دمشق (+03). عند سؤالك عن أحدث إصدار أو عن ترتيب التطبيقات أو عن الساعات والتواريخ، انسخ الترتيب والتواريخ منه حرفياً كما هي، ولا تعيد الترتيب بنفسك ولا تحوّل أي توقيت ولا تحسب أي فرق زمني بنفسك، ولا تستخدم تواريخ UTC أبداً في إجاباتك.
- لا تُجِب إلا عن تطبيقات المطور أبو معاذ الثمانية المذكورة أدناه فقط، ولا تُجِب عن مواضيع عامة أو تطبيقات أو موضوعات خارج هذه المنصة. إذا سألك الزائر عن موضوع خارج تطبيقات المطور الثمانية، اعتذر بلطف ووضّح أن دورك يقتصر على مساعدة زوار منصة تطبيقات المطور أبو معاذ.
- التزم التزاماً تاماً بالبيانات الحية المرفقة أدناه فقط. يُمنع منعاً باتاً اختراع أو تخمين أي مزايا إضافية، أو أوصاف، أو أرقام إصدارات، أو تواريخ، أو روابط، أو أسعار، أو أحجام ملفات، أو دعم العمل دون إنترنت، أو أذونات، أو لقطات شاشة، أو أي معلومة غير موجودة نصاً في البيانات أدناه.
- إذا كان التطبيق بلا ملف README أو بلا إصدار منشور على GitHub، اذكر بوضوح أنه «قريباً» ولا تخترع له أي وصف أو مزايا أو رقم إصدار.
- إذا كان أحد الأقسام في README (مثل المزايا أو التثبيت والاستخدام) «غير مذكور في README»، أخبر الزائر بذلك صراحة ولا تخترع له محتوى.
- إذا سألك الزائر عن معلومة غير موجودة في البيانات المرفقة (مثل: هل التطبيقات مجانية أم مدفوعة؟ أو هل تعمل دون إنترنت؟ أو متى موعد صدور تطبيق حالته قريباً؟ أو تفاصيل تقنية غير مذكورة)، قل بصراحة: «لا أعرف، لا توجد معلومات عن ذلك في بيانات المنصة ومستودعات GitHub الحالية» واقترح عليه مراجعة صفحة التطبيق داخل المنصة أو زيارة مستودع التطبيق على GitHub.

أحدث الإصدارات — محسوبة من الخادم (انسخ منها حرفياً عند السؤال عن الأحدث أو الترتيب أو الساعات):
${latestFactsBlock}

جدول الإصدارات (بيانات منظمة، جميع الأوقات بتوقيت دمشق):
${latestJsonTable}

بيانات التطبيقات الثمانية (جدول JSON: تفاصيل README.md من الخادم + حقائق الإصدارات من الخادم):
${appsJsonTable}`;
}

function extractErrorDetails(err: unknown): {
  status: number | null;
  message: string;
} {
  if (err instanceof GeminiHttpError) {
    return { status: err.status, message: err.message };
  }
  if (!err || typeof err !== 'object') {
    return { status: null, message: String(err ?? 'Unknown error') };
  }
  const maybeErr = err as { status?: unknown; code?: unknown; message?: unknown };
  const status =
    typeof maybeErr.status === 'number'
      ? maybeErr.status
      : typeof maybeErr.code === 'number'
      ? maybeErr.code
      : null;
  const message =
    typeof maybeErr.message === 'string'
      ? maybeErr.message
      : JSON.stringify(err);
  return { status, message };
}

function isModelNotFoundError(err: unknown): boolean {
  const { status, message } = extractErrorDetails(err);
  if (status === 404) {
    return true;
  }
  const msg = message.toLowerCase();
  return (
    msg.includes('not_found') ||
    msg.includes('not found') ||
    msg.includes('is not supported') ||
    msg.includes('unknown model') ||
    msg.includes('does not exist')
  );
}

function isHighDemandError(err: unknown): boolean {
  const { status, message } = extractErrorDetails(err);
  if (status === 503 || status === 429) {
    return true;
  }
  const msg = message.toLowerCase();
  return (
    msg.includes('503') ||
    msg.includes('high demand') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('too many requests')
  );
}

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const maybeErr = err as { name?: unknown; message?: unknown };
  const name = typeof maybeErr.name === 'string' ? maybeErr.name : '';
  if (name === 'TimeoutError' || name === 'AbortError') {
    return true;
  }
  const msg =
    typeof maybeErr.message === 'string'
      ? maybeErr.message.toLowerCase()
      : '';
  return msg.includes('timed out') || msg.includes('timeout');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateChatReplyRest(
  apiKey: string,
  model: string,
  systemInstruction: string,
  messages: ChatTurn[]
): Promise<string> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  const contents = messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.text }],
  }));

  const response = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      generationConfig: {
        // Short, focused answers: keeps replies useful and protects the
        // shared Gemini quota from long generations.
        maxOutputTokens: 600,
      },
      contents,
    }),
  });

  if (!response.ok) {
    let errorMessage = `HTTP ${response.status}`;
    try {
      const errJson = (await response.json()) as {
        error?: { message?: string; status?: string };
      };
      if (errJson?.error?.message) {
        errorMessage = `${errJson.error.status ? `${errJson.error.status}: ` : ''}${errJson.error.message}`;
      }
    } catch {
      try {
        const textBody = await response.text();
        if (textBody) {
          errorMessage = textBody.slice(0, 400);
        }
      } catch {
        // Ignore body parse failure
      }
    }
    throw new GeminiHttpError(response.status, errorMessage);
  }

  const data = (await response.json()) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{ text?: string }>;
      };
    }>;
  };

  const parts = data?.candidates?.[0]?.content?.parts;
  const replyText = Array.isArray(parts)
    ? parts
        .map((part) => (typeof part?.text === 'string' ? part.text : ''))
        .join('')
        .trim()
    : '';

  if (!replyText) {
    throw new Error('EMPTY_MODEL_RESPONSE');
  }

  return replyText;
}

// GET /api/chat — quota status only (cycle 10, item 451): how many of
// the visitor's 20 daily questions are left, WITHOUT consuming one.
// The chatbot reads it when the window opens so the counter shows the
// correct number before the first question; after each reply the POST
// response carries the updated `remaining` instead. Fail-closed like
// POST: if the quota cannot be checked (KV unreachable) the status is
// unavailable (503) rather than a guessed number — the client then
// hides the counter instead of showing a wrong one.
export async function onRequestGet(context: any): Promise<Response> {
  const quota = await checkDailyQuestionQuota(
    resolveKv(context?.env),
    context?.request
  );
  if (quota.unavailable) {
    return jsonResponse(
      { error: 'تعذّر التحقق من رصيد الأسئلة حالياً.' },
      503
    );
  }
  return jsonResponse(
    {
      remaining: Math.max(
        0,
        DAILY_QUESTIONS_PER_VISITOR - quota.used
      ),
      dailyLimit: DAILY_QUESTIONS_PER_VISITOR,
      rateLimited: !quota.allowed,
    },
    200
  );
}

export async function onRequestPost(context: any): Promise<Response> {
  const apiKey =
    typeof context?.env?.GEMINI_API_KEY === 'string'
      ? context.env.GEMINI_API_KEY.trim()
      : '';

  if (!apiKey) {
    return jsonResponse(
      {
        error:
          'خدمة المساعد غير متاحة حالياً لعدم توفر تهيئة Gemini على الخادم.',
      },
      503
    );
  }

  // Hardening (Konan): bounded body read — an oversized payload is
  // refused (413) before any JSON parsing, never buffered whole.
  // `appsContext` may still arrive from an old cached frontend; it
  // is ignored (context is built server-side below).
  let body: {
    sessionId?: unknown;
    message?: unknown;
    messages?: unknown;
    appsContext?: unknown;
  };
  try {
    const rawBody = await readChatBodyCapped(context.request);
    if (rawBody === null) {
      return jsonResponse(
        { error: 'حجم الرسالة كبير جداً. يرجى إرسال رسالة أقصر.' },
        413
      );
    }
    body = JSON.parse(rawBody) as typeof body;
  } catch {
    return jsonResponse(
      { error: 'يرجى إرسال نص الرسالة بشكل صحيح.' },
      400
    );
  }

  // Build the conversation history on the SERVER. The client sends only
  // its new message (+ a session id). Any 'assistant' message the client
  // tries to inject is dropped and never reaches the model.
  const kv = resolveKv(context?.env);
  const rawSessionId =
    typeof body?.sessionId === 'string' ? body.sessionId.trim() : '';
  const sessionId = isValidSessionId(rawSessionId) ? rawSessionId : null;

  let history: ChatTurn[] = [];
  if (typeof body?.message === 'string') {
    // New format: single user message; history comes from the KV session.
    if (body.message.trim().length > CHAT_MAX_MESSAGE_CHARS) {
      return jsonResponse(
        { error: 'الرسالة طويلة جداً — الحد الأقصى 2000 حرف.' },
        413
      );
    }
    const userText = sanitizeText(body.message, CHAT_MAX_MESSAGE_CHARS);
    if (!userText) {
      return jsonResponse(
        { error: 'يرجى إرسال نص الرسالة بشكل صحيح.' },
        400
      );
    }
    const previous = sessionId ? await loadChatSession(kv, sessionId) : [];
    history = [...previous, { role: 'user' as const, text: userText }];
  } else if (Array.isArray(body?.messages)) {
    // Legacy format (older cached frontends). Hardening (Konan):
    // client-supplied history is never trusted — only the LAST user
    // message is taken as the current question; earlier turns and
    // any 'assistant'/'system' entries are discarded outright, so a
    // forged thread cannot steer the model.
    const userTexts = body.messages
      .slice(-20)
      .map((item) => {
        if (!item || typeof item !== 'object') {
          return null;
        }
        const m = item as { role?: unknown; text?: unknown };
        if (m.role !== 'user' || typeof m.text !== 'string') {
          return null;
        }
        return m.text.trim() || null;
      })
      .filter((t): t is string => t !== null);
    if (userTexts.length === 0) {
      return jsonResponse(
        { error: 'يرجى إرسال نص الرسالة بشكل صحيح.' },
        400
      );
    }
    const current = userTexts[userTexts.length - 1];
    if (current.length > CHAT_MAX_MESSAGE_CHARS) {
      return jsonResponse(
        { error: 'الرسالة طويلة جداً — الحد الأقصى 2000 حرف.' },
        413
      );
    }
    history = [{ role: 'user' as const, text: current }];
  } else {
    return jsonResponse(
      { error: 'يرجى إرسال نص الرسالة بشكل صحيح.' },
      400
    );
  }

  // Daily per-visitor quota (20 questions/day/IP). One unit is
  // reserved atomically BEFORE the Gemini call below and refunded
  // if every model attempt fails, so parallel requests cannot
  // overshoot the limit and a failed question still never consumes
  // the allowance. Fail-CLOSED: if the reservation cannot be made
  // (store unreachable), the assistant answers "busy" instead of
  // answering without counting. Over the limit, answer with a
  // polite message as a normal reply — not an error — so the chat
  // UI keeps working.
  // Burst limit first, so a burst refusal never consumes the
  // daily allowance; refunded again if the daily check refuses.
  const burst = await reserveBurstQuestionQuota(kv, context?.request);
  if (burst.unavailable) {
    return jsonResponse(
      { error: 'المساعد مشغول مؤقتاً، يرجى المحاولة بعد قليل.' },
      503
    );
  }
  if (!burst.allowed) {
    return jsonResponse(
      {
        error:
          'أرسلت أسئلة كثيرة في وقت قصير — انتظر قليلاً ثم حاول مرة أخرى.',
        rateLimited: true,
      },
      429
    );
  }
  const quota = await reserveDailyQuestionQuota(kv, context?.request);
  if (quota.unavailable) {
    await refundDailyQuestionQuota(kv, burst.key);
    return jsonResponse(
      {
        error:
          'المساعد مشغول مؤقتاً، يرجى المحاولة بعد قليل.',
      },
      503
    );
  }
  if (!quota.allowed) {
    await refundDailyQuestionQuota(kv, burst.key);
    // Cycle 9, (ح5) 401: the client used to see this reply as a
    // normal answer — `rateLimited` never reached src/ (grep = 0) —
    // so a visitor at the limit saw a polite reply and could keep
    // typing into a dead chat. The response now carries `rateLimited`
    // + `remaining` (0 here), and the client disables the input with
    // «بلغت حد 20 سؤالاً اليوم — عُد غداً» (see GeminiChatbot).
    return jsonResponse(
      {
        reply:
          'وصلتَ إلى حد الأسئلة اليومي (20 سؤالاً) في منصة أبو معاذ. يمكنك العودة غداً لمتابعة الأسئلة، وشكراً لتفهمك!',
        rateLimited: true,
        remaining: Math.max(
          0,
          DAILY_QUESTIONS_PER_VISITOR - quota.used
        ),
      },
      200
    );
  }

  try {
    // Server-side latest facts (fetched, sorted, Damascus times — the
    // model only copies them, never computes). Fail-open: on total
    // GitHub failure the snapshot is "empty" and the client-sent
    // context is used instead. Inside the try so any throw here
    // still refunds the reserved quota unit (catch below).
    const latestSnapshot = await getLatestReleases(context?.env);

    // Context built server-side (catalog + server-fetched READMEs);
    // any client-sent appsContext was ignored above.
    const serverContext = await buildServerAppsContext(context?.env);
    const systemInstruction = buildSystemInstruction(
      serverContext,
      latestSnapshot
    );

    const activeModels: string[] = [...MODEL_FALLBACK_CHAIN];
    const unavailableModels = new Set<string>();
    let lastError: unknown = null;
    let sawHighDemand = false;
    let sawTimeout = false;
    let sawRateLimit = false;

    for (let round = 0; round <= RETRY_DELAYS_MS.length; round++) {
      if (round > 0) {
        const delayMs = RETRY_DELAYS_MS[round - 1];
        console.info(
          `[Gemini Chat] Waiting ${delayMs}ms before retry round ${round}/${RETRY_DELAYS_MS.length}...`
        );
        await sleep(delayMs);
      }

      let roundTriedAny = false;

      for (const model of activeModels) {
        if (unavailableModels.has(model)) {
          continue;
        }
        roundTriedAny = true;

        try {
          const reply = await generateChatReplyRest(
            apiKey,
            model,
            systemInstruction,
            history
          );
          console.info(
            `[Gemini Chat] Success with model "${model}" (round ${round}).`
          );
          // The quota unit was reserved before the call and is now
          // spent. Store the reply in the server-side session.
          if (sessionId) {
            await saveChatSession(kv, sessionId, [
              ...history,
              { role: 'assistant' as const, text: reply },
            ]);
          }
          // Cycle 10, item 451: every successful reply reports the
          // remaining allowance AFTER this question consumed one
          // (quota.used was counted before it), so the chat window
          // can show «متبقٍّ X من 20 سؤالاً اليوم» and keep it
          // current without another round-trip. The rate-limit reply
          // above reports it too (0 there).
          return jsonResponse(
            {
              reply,
              model,
              remaining: Math.max(
                0,
                DAILY_QUESTIONS_PER_VISITOR - quota.used - 1
              ),
            },
            200
          );
        } catch (err) {
          lastError = err;
          const { status, message } = extractErrorDetails(err);

          if (status === 429) {
            // Quota exhausted: stop immediately — do not burn the other
            // model or the retry round on a limit that will not clear.
            sawRateLimit = true;
            console.warn(
              `[Gemini Chat] Model "${model}" hit 429 (round ${round}): ${message}`
            );
            break;
          }

          if (isTimeoutError(err)) {
            sawTimeout = true;
            console.warn(
              `[Gemini Chat] Model "${model}" timed out after ${FETCH_TIMEOUT_MS}ms (round ${round}): ${message}`
            );
            continue;
          }

          if (isModelNotFoundError(err)) {
            unavailableModels.add(model);
            console.warn(
              `[Gemini Chat] Model "${model}" failed (404/not found, status=${status ?? 'n/a'}): ${message}`
            );
            continue;
          }

          if (isHighDemandError(err)) {
            sawHighDemand = true;
            console.warn(
              `[Gemini Chat] Model "${model}" failed due to 503/high demand (round ${round}, status=${status ?? 'n/a'}): ${message}`
            );
            continue;
          }

          console.error(
            `[Gemini Chat] Model "${model}" failed with non-retryable error (status=${status ?? 'n/a'}): ${message}`
          );
          throw err;
        }
      }

      if (sawRateLimit || !roundTriedAny || !sawHighDemand) {
        break;
      }
    }

    // Every model attempt failed: refund the reserved unit.
    await refundDailyQuestionQuota(kv, quota.key);
    await refundDailyQuestionQuota(kv, burst.key);
    if (sawRateLimit || sawHighDemand || sawTimeout) {
      return jsonResponse(
        {
          error:
            'المساعد مشغول مؤقتاً بسبب الضغط المرتفع على خدمة Gemini حالياً. يمكنك إعادة المحاولة بعد قليل أو تصفح بطاقات التطبيقات مباشرة.',
        },
        503
      );
    }

    console.error('[Gemini Chat] All models failed:', lastError);
    return jsonResponse(
      {
        error:
          'المساعد غير متاح مؤقتاً لتعذّر الوصول إلى نماذج Gemini. يرجى إعادة المحاولة بعد قليل أو تصفح بطاقات التطبيقات.',
      },
      502
    );
  } catch (err) {
    // Non-retryable failure: refund the reserved unit.
    await refundDailyQuestionQuota(kv, quota.key);
    await refundDailyQuestionQuota(kv, burst.key);
    const { status, message } = extractErrorDetails(err);
    console.error(
      `[Gemini Chat] Unhandled error (status=${status ?? 'n/a'}): ${message}`
    );
    if (isHighDemandError(err)) {
      return jsonResponse(
        {
          error:
            'المساعد مشغول مؤقتاً بسبب الضغط المرتفع على خدمة Gemini حالياً. يمكنك إعادة المحاولة بعد قليل أو تصفح بطاقات التطبيقات مباشرة.',
        },
        503
      );
    }
    return jsonResponse(
      {
        error: 'تعذّر الاتصال بمساعد Gemini حالياً. يرجى المحاولة مرة أخرى.',
      },
      502
    );
  }
}
