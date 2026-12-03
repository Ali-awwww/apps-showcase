// Shared "latest releases" helper — the single source of truth for both
// GET /api/latest (used by the "ما الجديد" page) and the chat function
// (functions/api/chat.ts). The server fetches, sorts and formats everything
// here, so the model never has to sort dates or convert timezones itself,
// and the page and the assistant can never disagree.
//
// GitHub fetch is authenticated when the GITHUB_TOKEN secret is set
// (read-only token, public repos only); without it, it falls back to the
// unauthenticated API (60 requests/hour) and to the KV cache.
// Results are cached in the VISITS_KV namespace for 5 minutes.

export const GITHUB_OWNER = 'Ali-awwww';

export const APPS: Array<{
  repo: string;
  name: string;
  category: string;
  // Live web version / Android deep-link scheme, when the app has one.
  // Server-side mirror of src/data/apps.ts (the Functions bundle cannot
  // import src/ — keep the two in sync). Used for the assistant's context
  // tables (cycle 6, backlog 290) and to normalise old KV cache entries.
  webUrl?: string;
  androidScheme?: string;
}> = [
  { repo: 'muslim-assistant', name: 'مساعد المسلم', category: 'إسلامي' },
  {
    repo: 'phone-agent',
    name: 'وكيل الهاتف',
    category: 'أدوات',
    androidScheme: 'phoneagent',
  },
  {
    repo: 'abu-jrin-market',
    name: 'سوق قرية أبو جرين',
    category: 'تسوق',
    webUrl: 'https://ali-awwww.github.io/abu-jrin-market/',
  },
  { repo: '-Vibe-coding', name: 'فيب كودينغ', category: 'تطوير' },
  { repo: '-AW', name: 'AW', category: 'أدوات' },
  { repo: 'adhan-reminder', name: 'مذكر الأذان', category: 'إسلامي' },
  {
    repo: 'sadiq-al-muslim',
    name: 'صديق المسلم',
    category: 'إسلامي',
    androidScheme: 'sadiqalmuslim',
  },
  {
    repo: 'sibaq-al-maalumat',
    name: 'سباق المعلومات',
    category: 'إسلامي',
    webUrl: 'https://ali-awwww.github.io/sibaq-al-maalumat/',
    androidScheme: 'sibaqalmaalumat',
  },
  // Present in the live deployed /api/latest but missing from this checkout —
  // restored here so a rebuild from this tree cannot silently drop it.
  { repo: 'crash-diagnoser', name: 'مشخّص الكراش', category: 'أدوات' },
];

export interface LatestReleaseItem {
  repo: string;
  name: string;
  category: string;
  hasRelease: boolean;
  tag: string | null;
  publishedAt: string | null; // ISO 8601 from GitHub
  damascus: string | null; // e.g. "25 نوفمبر 2026، 1:22 م" (date + time, Asia/Damascus)
  damascusDate: string | null; // e.g. "25 نوفمبر 2026"
  relative: string | null; // e.g. "منذ ساعتين"
  apkUrl: string | null;
  apkName: string | null;
  apkSizeBytes: number | null;
  // Differential-update file (xdelta), when the release attaches one
  // (e.g. qabas-1.3.9+324-from-1.3.8+323.delta for مساعد المسلم).
  // Null when the release has no `.delta` asset — callers must treat
  // the absence as "no delta file", never as a broken link. Old KV
  // cache entries (key v1) predate these fields and arrive without
  // them; the client conversion tolerates that with `?? null`.
  deltaUrl: string | null;
  deltaName: string | null;
  deltaSizeBytes: number | null;
  // Live web version / Android deep-link scheme, when the app has one
  // (mirrored from src/data/apps.ts — see APPS above). Null when absent;
  // never undefined (buildSnapshot normalises old KV cache entries).
  webUrl: string | null;
  androidScheme: string | null;
  htmlUrl: string | null;
  body: string | null;
  isNew: boolean;
}

export interface LatestSnapshot {
  items: LatestReleaseItem[]; // sorted newest first; apps without a release last
  latest: LatestReleaseItem | null;
  fetchedAt: string; // ISO 8601
  ageSeconds: number;
  ageText: string; // e.g. "البيانات محدثة قبل دقيقتين"
  source: 'live' | 'cache' | 'stale-cache' | 'empty';
  githubAuthenticated: boolean;
  partialFailure: boolean; // true if at least one repo could not be fetched
}

const LATEST_CACHE_KEY = 'latest:releases:v1';
const LATEST_CACHE_TTL_SECONDS = 5 * 60;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

const damascusDateFmt = new Intl.DateTimeFormat('ar-u-nu-latn', {
  timeZone: 'Asia/Damascus',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});

const damascusTimeFmt = new Intl.DateTimeFormat('ar-u-nu-latn', {
  timeZone: 'Asia/Damascus',
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
});

function formatDamascus(iso: string): { damascus: string; damascusDate: string } {
  const date = new Date(iso);
  const damascusDate = damascusDateFmt.format(date);
  const damascus = `${damascusDate}، ${damascusTimeFmt.format(date)}`;
  return { damascus, damascusDate };
}

function pluralForm(
  n: number,
  one: string,
  two: string,
  few: string,
  many: string
): string {
  if (n === 1) return one;
  if (n === 2) return two;
  if (n >= 3 && n <= 10) return `${n} ${few}`;
  return `${n} ${many}`;
}

// Human-readable file size, mirroring formatFileSize in
// src/services/github.ts (the server bundle cannot import src/ — keep the
// two in sync). Used by the assistant's context tables (cycle 6, 289).
export function formatSizeBytes(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) {
    return null;
  }
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) {
    return `${gb.toFixed(1)} GB`;
  }
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) {
    return `${mb.toFixed(1)} MB`;
  }
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

// Arabic "ago" text, e.g. "منذ ساعتين" / "قبل دقيقتين".
export function formatAgo(ms: number, prefix: 'منذ' | 'قبل'): string {
  if (ms < 45 * 1000) {
    return prefix === 'منذ' ? 'الآن' : 'الآن';
  }
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) {
    return `${prefix} ${pluralForm(minutes, 'دقيقة', 'دقيقتين', 'دقائق', 'دقيقة')}`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return `${prefix} ${pluralForm(hours, 'ساعة', 'ساعتين', 'ساعات', 'ساعة')}`;
  }
  const days = Math.floor(hours / 24);
  if (days < 7) {
    return `${prefix} ${pluralForm(days, 'يوم', 'يومين', 'أيام', 'يوماً')}`;
  }
  const weeks = Math.floor(days / 7);
  return `${prefix} ${pluralForm(weeks, 'أسبوع', 'أسبوعين', 'أسابيع', 'أسبوعاً')}`;
}

function isWithinLastSevenDays(iso: string): boolean {
  const publishedMs = new Date(iso).getTime();
  if (Number.isNaN(publishedMs)) return false;
  const diff = Date.now() - publishedMs;
  return diff >= -86_400_000 && diff <= SEVEN_DAYS_MS;
}

interface GitHubReleaseRaw {
  tag_name?: string;
  published_at?: string;
  body?: string | null;
  html_url?: string;
  assets?: Array<{
    name?: string;
    browser_download_url?: string;
    size?: number;
  }>;
}

async function fetchOneRelease(
  repo: string,
  token: string
): Promise<LatestReleaseItem> {
  const meta: {
    repo: string;
    name: string;
    category: string;
    webUrl?: string;
    androidScheme?: string;
  } = APPS.find((a) => a.repo === repo) ?? {
    repo,
    name: repo,
    category: '',
  };
  const empty: LatestReleaseItem = {
    repo,
    name: meta.name,
    category: meta.category,
    hasRelease: false,
    tag: null,
    publishedAt: null,
    damascus: null,
    damascusDate: null,
    relative: null,
    apkUrl: null,
    apkName: null,
    apkSizeBytes: null,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    webUrl: meta.webUrl ?? null,
    androidScheme: meta.androidScheme ?? null,
    htmlUrl: null,
    body: null,
    isNew: false,
  };

  try {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'apps-showcase',
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(
      `https://api.github.com/repos/${GITHUB_OWNER}/${encodeURIComponent(repo)}/releases/latest`,
      { headers, signal: AbortSignal.timeout(15000) }
    );
    if (!response.ok) {
      // 404 = no release published yet; 403/429 = rate limit; anything else
      // is treated the same way: no release data for this repo right now.
      return empty;
    }
    const raw = (await response.json()) as GitHubReleaseRaw;
    const publishedAt =
      typeof raw.published_at === 'string' ? raw.published_at : '';
    if (!raw.tag_name || !publishedAt) {
      return empty;
    }
    const assets = Array.isArray(raw.assets) ? raw.assets : [];
    const apk =
      assets.find(
        (a) =>
          typeof a.name === 'string' &&
          a.name.toLowerCase().endsWith('.apk') &&
          typeof a.browser_download_url === 'string'
      ) ?? null;
    // Same pattern as the APK pick above: the first asset whose name
    // ends in `.delta`. The xdelta3 binaries shipped alongside
    // (e.g. `xdelta3-arm64`) carry no `.delta` suffix, so they are
    // never mistaken for the patch file.
    const delta =
      assets.find(
        (a) =>
          typeof a.name === 'string' &&
          a.name.toLowerCase().endsWith('.delta') &&
          typeof a.browser_download_url === 'string'
      ) ?? null;
    const { damascus, damascusDate } = formatDamascus(publishedAt);
    return {
      ...empty,
      hasRelease: true,
      tag: raw.tag_name,
      publishedAt,
      damascus,
      damascusDate,
      relative: formatAgo(Date.now() - new Date(publishedAt).getTime(), 'منذ'),
      apkUrl: apk?.browser_download_url ?? null,
      apkName: apk?.name ?? null,
      apkSizeBytes: typeof apk?.size === 'number' ? apk.size : null,
      deltaUrl: delta?.browser_download_url ?? null,
      deltaName: delta?.name ?? null,
      deltaSizeBytes: typeof delta?.size === 'number' ? delta.size : null,
      htmlUrl: typeof raw.html_url === 'string' ? raw.html_url : null,
      // Full release body, never truncated: the old `.slice(0, 1500)`
      // cap cut changelogs mid-sentence in the served data itself
      // (Mushaf v1.4.16: 1,828 chars on GitHub, exactly 1,500 here).
      body: typeof raw.body === 'string' ? raw.body.trim() : null,
      isNew: isWithinLastSevenDays(publishedAt),
    };
  } catch {
    return empty;
  }
}

function sortItems(items: LatestReleaseItem[]): LatestReleaseItem[] {
  return [...items].sort((a, b) => {
    const ta = a.publishedAt ? new Date(a.publishedAt).getTime() : 0;
    const tb = b.publishedAt ? new Date(b.publishedAt).getTime() : 0;
    return tb - ta;
  });
}

// Exported for tests (cycle 6). Normalises every item so the absent
// value is exactly ONE thing — null — everywhere downstream (cycle 6,
// QA-5 §6): old KV cache entries (key v1) predate the delta fields and
// arrive with deltaUrl/deltaName/deltaSizeBytes undefined, and they also
// predate webUrl/androidScheme; without this, the same "no delta" state
// is null for live items but undefined for cached ones. The web/scheme
// values are filled from the APPS mirror when the entry lacks them.
export function buildSnapshot(
  items: LatestReleaseItem[],
  fetchedAtMs: number,
  source: LatestSnapshot['source'],
  githubAuthenticated: boolean,
  partialFailure: boolean
): LatestSnapshot {
  const metaByRepo = new Map(APPS.map((a) => [a.repo, a]));
  const normalised = items.map((item) => {
    const meta = metaByRepo.get(item.repo);
    return {
      ...item,
      deltaUrl: item.deltaUrl ?? null,
      deltaName: item.deltaName ?? null,
      deltaSizeBytes: item.deltaSizeBytes ?? null,
      webUrl: item.webUrl ?? meta?.webUrl ?? null,
      androidScheme: item.androidScheme ?? meta?.androidScheme ?? null,
    };
  });
  const sorted = sortItems(normalised);
  const ageSeconds = Math.max(0, Math.floor((Date.now() - fetchedAtMs) / 1000));
  const ageText =
    ageSeconds < 45
      ? 'البيانات محدثة الآن'
      : `البيانات محدثة ${formatAgo(ageSeconds * 1000, 'قبل')}`;
  return {
    items: sorted,
    latest: sorted.find((i) => i.hasRelease) ?? null,
    fetchedAt: new Date(fetchedAtMs).toISOString(),
    ageSeconds,
    ageText,
    source,
    githubAuthenticated,
    partialFailure,
  };
}

// Fetch (or read from the 5-minute KV cache) the latest release of each app.
// Never throws: on total failure it returns an "empty" snapshot whose items
// all report hasRelease:false, so callers can fall back gracefully.
export async function getLatestReleases(env: any): Promise<LatestSnapshot> {
  const kv = env?.VISITS_KV as
    | {
        get(key: string): Promise<string | null>;
        put(key: string, value: string, opts?: any): Promise<void>;
      }
    | undefined;
  const token =
    typeof env?.GITHUB_TOKEN === 'string' ? env.GITHUB_TOKEN.trim() : '';
  const githubAuthenticated = Boolean(token);

  // 1) Fresh KV cache (5 minutes).
  if (kv && typeof kv.get === 'function') {
    try {
      const cachedRaw = await kv.get(LATEST_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as {
          fetchedAt: number;
          items: LatestReleaseItem[];
          githubAuthenticated: boolean;
          partialFailure: boolean;
        };
        if (
          cached &&
          Array.isArray(cached.items) &&
          typeof cached.fetchedAt === 'number' &&
          Date.now() - cached.fetchedAt < LATEST_CACHE_TTL_SECONDS * 1000
        ) {
          return buildSnapshot(
            cached.items,
            cached.fetchedAt,
            'cache',
            cached.githubAuthenticated,
            cached.partialFailure
          );
        }
      }
    } catch {
      // Ignore cache read errors and fetch live.
    }
  }

  // 2) Live fetch from GitHub (authenticated when GITHUB_TOKEN is set).
  const fetchedAtMs = Date.now();
  const settled = await Promise.allSettled(
    APPS.map((app) => fetchOneRelease(app.repo, token))
  );
  const items = settled.map((r, idx) =>
    r.status === 'fulfilled'
      ? r.value
      : {
          repo: APPS[idx].repo,
          name: APPS[idx].name,
          category: APPS[idx].category,
          hasRelease: false,
          tag: null,
          publishedAt: null,
          damascus: null,
          damascusDate: null,
          relative: null,
          apkUrl: null,
          apkName: null,
          apkSizeBytes: null,
          deltaUrl: null,
          deltaName: null,
          deltaSizeBytes: null,
          webUrl: APPS[idx].webUrl ?? null,
          androidScheme: APPS[idx].androidScheme ?? null,
          htmlUrl: null,
          body: null,
          isNew: false,
        }
  );
  // A repo that reports no release may genuinely have none (404) or the
  // fetch may have failed; treat "no release data at all" as a failure
  // only when the live fetch produced nothing for every app.
  const anyRelease = items.some((i) => i.hasRelease);
  const partialFailure = items.some((i) => !i.hasRelease);

  if (anyRelease) {
    // 3) Store in KV for the next 5 minutes (fail-open on KV errors).
    if (kv && typeof kv.put === 'function') {
      try {
        await kv.put(
          LATEST_CACHE_KEY,
          JSON.stringify({
            fetchedAt: fetchedAtMs,
            items,
            githubAuthenticated,
            partialFailure,
          }),
          { expirationTtl: LATEST_CACHE_TTL_SECONDS }
        );
      } catch {
        // Ignore KV write errors.
      }
    }
    return buildSnapshot(items, fetchedAtMs, 'live', githubAuthenticated, partialFailure);
  }

  // 4) Total failure: fall back to any stale cache, however old.
  if (kv && typeof kv.get === 'function') {
    try {
      const cachedRaw = await kv.get(LATEST_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as {
          fetchedAt: number;
          items: LatestReleaseItem[];
          githubAuthenticated: boolean;
          partialFailure: boolean;
        };
        if (cached && Array.isArray(cached.items)) {
          return buildSnapshot(
            cached.items,
            cached.fetchedAt,
            'stale-cache',
            cached.githubAuthenticated,
            true
          );
        }
      }
    } catch {
      // Ignore cache read errors.
    }
  }

  return buildSnapshot(items, fetchedAtMs, 'empty', githubAuthenticated, true);
}

// Ready-made facts block (Arabic, server-computed). The model must copy the
// order and the times from here verbatim — never re-sort or convert.
export function buildLatestFactsBlock(snapshot: LatestSnapshot): string {
  const lines: string[] = [];
  const { latest } = snapshot;

  if (latest) {
    lines.push(
      `أحدث إصدار: ${latest.name} ${latest.tag} — ${latest.damascus} بتوقيت دمشق (${latest.relative}).`
    );
  } else {
    lines.push('أحدث إصدار: لا يوجد إصدار منشور بعد لأي تطبيق.');
  }

  lines.push('ترتيب الإصدارات من الأحدث إلى الأقدم (جميع الأوقات بتوقيت دمشق +03):');
  snapshot.items.forEach((item, idx) => {
    if (item.hasRelease) {
      lines.push(
        `${idx + 1}. ${item.name} — ${item.tag} — ${item.damascus} (${item.relative})${item.isNew ? ' — جديد' : ''}`
      );
    }
  });

  const noRelease = snapshot.items.filter((i) => !i.hasRelease);
  if (noRelease.length > 0) {
    lines.push(
      `تطبيقات ليس لها إصدار منشور بعد: ${noRelease.map((i) => i.name).join('، ')}.`
    );
  }
  if (snapshot.partialFailure) {
    lines.push(
      'ملاحظة: تعذّر جلب بيانات بعض الإصدارات من GitHub في هذه اللحظة، فاعتمد فقط على ما هو مذكور أعلاه ولا تخمّن ما ينقص.'
    );
  }
  lines.push(`${snapshot.ageText}.`);
  return lines.join('\n');
}

// Compact JSON table of the releases (structured data, not prose).
// Cycle 6 (256/289/290): the delta file, both sizes and the web/open-app
// facts — the assistant used to answer "لا أعرف" to "كم حجم التطبيق؟"
// and knew nothing about delta links, web versions or opening an app
// from the site, because this table (and the client context) never
// carried them. A delta is a small patch from the previous version, not
// a full APK (the instruction line in chat.ts says so); «غير مرفق» means
// the release has no such file, never a broken link.
export function buildLatestJsonTable(snapshot: LatestSnapshot): string {
  const rows = snapshot.items.map((item, idx) => ({
    الترتيب: idx + 1,
    التطبيق: item.name,
    المستودع: item.repo,
    التصنيف: item.category,
    الإصدار: item.hasRelease ? item.tag : 'قريباً (لا يوجد إصدار)',
    'تاريخ النشر بتوقيت دمشق': item.damascus ?? '—',
    منذ: item.relative ?? '—',
    جديد: item.isNew,
    'رابط APK': item.apkUrl ?? 'غير مرفق',
    'حجم APK': formatSizeBytes(item.apkSizeBytes) ?? 'غير مرفق',
    'رابط التحديث التفاضلي': item.deltaUrl ?? 'غير مرفق',
    'حجم التحديث التفاضلي':
      formatSizeBytes(item.deltaSizeBytes) ?? 'غير مرفق',
    'نسخة ويب': item.webUrl ?? 'لا توجد',
    'فتح من الموقع': item.androidScheme ? 'نعم (على أندرويد)' : 'لا',
  }));
  return JSON.stringify(rows);
}
