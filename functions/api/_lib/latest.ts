import { resolveKv } from './kv-d1.ts';
// Shared "latest releases" helper — the single source of truth for both
// GET /api/latest (used by the "ما الجديد" page) and the chat function
// (functions/api/chat.ts). The server fetches, sorts and formats everything
// here, so the model never has to sort dates or convert timezones itself,
// and the page and the assistant can never disagree.
//
// GitHub fetch is authenticated when the GITHUB_TOKEN secret is set
// (read-only token, public repos only); without it, it falls back to the
// unauthenticated API (60 requests/hour) and to the KV cache.
// Results are cached in the VISITS_KV namespace: fresh for 10 minutes,
// stored for 7 days so a transient GitHub failure can always fall back
// to the last known-good snapshot instead of erasing it (2026-12-12).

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
  // Restored 2026-12-09 by Ali's order (reverses the cycle-15
  // retirement). Latest release v1.4.17 (2026-12-04). The manifest
  // declares the sadiqalmuslim deep-link scheme.
  { repo: 'sadiq-al-muslim', name: 'صديق المسلم', category: 'أدوات', androidScheme: 'sadiqalmuslim' },
  // Restored 2026-12-09 by Ali's order (reverses the cycle-15
  // retirement). Latest release v1.5.23 (2026-12-09). Web version
  // verified 200, 2026-12-09; the manifest declares the
  // sibaqalmaalumat deep-link scheme.
  { repo: 'sibaq-al-maalumat', name: 'سباق المعلومات', category: 'ألعاب', webUrl: 'https://ali-awwww.github.io/sibaq-al-maalumat/', androidScheme: 'sibaqalmaalumat' },
];

// The six repos, as a set — the single source of truth for which repos
// the assistant may talk about (cycle 7, backlog 262). The Functions
// endpoint (functions/api/chat.ts) and the local dev server (server.ts)
// both import this instead of carrying their own copies (server.ts used
// to list only 6, silently dropping three apps from its context filter).
export const ALLOWED_REPOS: ReadonlySet<string> = new Set(
  APPS.map((a) => a.repo)
);

// Cycle 18, 535: normalise a `?repo=` query value the way the router
// does, and map it to the raw repo name — or null when it names no
// showcase app. Accepts the raw repo name ('-AW'), the clean route
// slug ('AW', the form `getAppRouteSlug` in src/data/apps.ts produces
// by stripping leading dashes), and ANY casing of either ('-aw',
// 'VIBE-CODING', 'Phone-Agent'). The fold is re-implemented here
// because the Functions bundle cannot import src/ — keep the two in
// sync. This does NOT widen ALLOWED_REPOS: it still holds exactly
// the six raw repo names, and the caller still rejects with 400
// when this returns null — retired/unknown repos never resolve.
// Shared by /api/releases and /api/readmes (both already import
// this module) so the two endpoints cannot drift apart again.
export function resolveRepoParam(param: string): string | null {
  const folded = param.trim().toLowerCase();
  if (!folded) {
    return null;
  }
  for (const app of APPS) {
    if (
      app.repo.toLowerCase() === folded ||
      app.repo.replace(/^-+/, '').toLowerCase() === folded
    ) {
      return app.repo;
    }
  }
  return null;
}

// LAUNCH-ITEM6 — official download-URL allowlist (server mirror of
// src/lib/downloadVerify.ts — the Functions bundle cannot import src/,
// so the two copies must stay in sync; the launch-item6 test pins
// them against each other). A release asset URL is official only when
// it is exactly
// https://github.com/Ali-awwww/<repo>/releases/download/<tag>/<file>
// for this repo+tag — any other host, owner, repo, tag, or a query
// string fails. parseReleaseRaw drops non-official URLs to null, so a
// tampered GitHub payload can never smuggle a download link through.
const OFFICIAL_OWNER_FOLDED = 'ali-awwww';

function officialPathSegments(url: string | null | undefined): string[] | null {
  if (typeof url !== 'string' || url.length === 0) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.hostname !== 'github.com') {
    return null;
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    return null;
  }
  return parsed.pathname
    .split('/')
    .filter((s) => s.length > 0)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
}

function isOfficialReleaseAsset(
  repo: string,
  tag: string,
  url: string | null | undefined,
  fileSuffix: string
): boolean {
  const segments = officialPathSegments(url);
  if (segments === null || segments.length !== 6) {
    return false;
  }
  const [owner, urlRepo, releases, download, urlTag, file] = segments;
  return (
    owner.toLowerCase() === OFFICIAL_OWNER_FOLDED &&
    urlRepo === repo &&
    releases === 'releases' &&
    download === 'download' &&
    urlTag === tag &&
    file.length > fileSuffix.length &&
    file.toLowerCase().endsWith(fileSuffix)
  );
}

export function isOfficialApkUrl(
  repo: string,
  tag: string,
  url: string | null | undefined
): boolean {
  return isOfficialReleaseAsset(repo, tag, url, '.apk');
}

export function isOfficialDeltaUrl(
  repo: string,
  tag: string,
  url: string | null | undefined
): boolean {
  return isOfficialReleaseAsset(repo, tag, url, '.delta');
}

export function isOfficialReleasePageUrl(
  repo: string,
  tag: string,
  url: string | null | undefined
): boolean {
  const segments = officialPathSegments(url);
  if (segments === null || segments.length !== 5) {
    return false;
  }
  const [owner, urlRepo, releases, tagWord, urlTag] = segments;
  return (
    owner.toLowerCase() === OFFICIAL_OWNER_FOLDED &&
    urlRepo === repo &&
    releases === 'releases' &&
    tagWord === 'tag' &&
    urlTag === tag
  );
}

// LAUNCH-ITEM6 — a release is download-verified only when its APK URL
// is official for this repo+tag AND a 64-hex SHA-256 is present (the
// hash is computed server-side from the file at that URL, so the two
// are bound together). A missing hash is unverified, never verified.
export function computeDownloadVerified(item: {
  repo: string;
  tag: string | null;
  apkUrl: string | null;
  apkSha256: string | null | undefined;
}): boolean {
  return (
    item.tag !== null &&
    isOfficialApkUrl(item.repo, item.tag, item.apkUrl) &&
    typeof item.apkSha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(item.apkSha256)
  );
}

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
  // Cycle 8, (ح4) 335: GitHub's per-asset download_count for the APK —
  // the popularity signal F-Droid users keep asking for, with zero
  // visitor tracking (a server-side counter GitHub reports for free).
  // Null when the release has no APK or the asset carries no count
  // (old KV cache entries predate the field — buildSnapshot normalises
  // them to null below). Enables a «الأكثر تنزيلاً» sort later.
  apkDownloadCount: number | null;
  // SECFIX-1 FIX-5: real SHA-256 of the picked APK asset (64 lowercase
  // hex), computed server-side once per (repo, tag) and cached in KV —
  // never on every request (see attachApkHashes). Null when the release
  // has no APK, the APK is over the size cap, or hashing failed
  // (fail-open: a missing hash never breaks /api/latest). Optional, like
  // apkDownloadCount: old KV cache entries predate the field — the
  // buildSnapshot normalisation below turns undefined into null.
  apkSha256?: string | null;
  // LAUNCH-ITEM6: true only when the APK URL is official for this
  // repo+tag AND apkSha256 is a 64-hex hash of the file at that URL
  // (see computeDownloadVerified). Optional like apkSha256: old KV
  // cache entries predate the field — buildSnapshot derives it below.
  downloadVerified?: boolean | null;
  // Differential-update file (xdelta), when the release attaches one
  // (e.g. <new-tag>-from-<old-tag>.delta — the shape of a delta
  // filename; no remaining app has shipped one yet, so no live
  // example exists to cite here).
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
  // Cycle 7 (backlog 259): distinguishes a real fetch FAILURE from a
  // legitimate ABSENCE. false = GitHub answered 404 (the app genuinely
  // has no release yet) or the item came from a healthy fetch; true =
  // the fetch itself failed (rate limit, 5xx, network error, malformed
  // payload). Only true counts towards `partialFailure` — the old code
  // counted every hasRelease:false, so an app with no release yet made
  // the assistant claim "تعذّر جلب بيانات بعض الإصدارات".
  fetchError: boolean;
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


// Release-cache store (2026-12-12): D1 first, KV only as backfill
// fallback. The snapshot used to live in VISITS_KV alone; when the KV
// free-tier quotas exhausted, the cache could neither be read nor
// stored, so EVERY /api/latest request re-fetched GitHub
// unauthenticated from shared edge egress, hit the rate limit, and
// served empty — and the backoff could not be stored either, so the
// hammering never stopped. D1 has no such daily quota at this scale.
// Same keys, same JSON payloads; a missing table (pre-migration) or
// missing binding falls back to KV, and no store at all returns null
// (callers then fetch live, exactly as before).
interface ReleaseCacheStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: any): Promise<void>;
}

// Hardening (Konan): cache keys are partly user-controlled
// (?limit/?page/?excludeTag on /api/releases), so the number of
// distinct keys — and therefore D1 rows — must be bounded even if a
// future caller forgets to clamp its parameters. Every D1 put prunes
// rows older than the 7-day storage TTL and evicts the
// least-recently-updated `releases:*` rows past this cap (the legit
// working set is 8 repos × a few limits/pages, far below it).
export const RELEASE_CACHE_MAX_ENTRIES = 512;
const RELEASE_CACHE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
function makeReleaseCache(env: any): ReleaseCacheStore | undefined {
  const kv = resolveKv(env) as ReleaseCacheStore | undefined;
  const db = env?.CHAT_DB as
    | { prepare(sql: string): any }
    | undefined;
  const hasDb = Boolean(db && typeof db.prepare === 'function');
  const hasKv = Boolean(kv && typeof kv.get === 'function');
  if (!hasDb && !hasKv) return undefined;
  return {
    async get(key: string): Promise<string | null> {
      if (hasDb) {
        try {
          const row = await db!
            .prepare('SELECT payload FROM release_cache WHERE cache_key = ?')
            .bind(key)
            .first();
          if (row && typeof row.payload === 'string') return row.payload;
        } catch {
          // Table missing / D1 error: fall through to KV backfill.
        }
      }
      if (hasKv) return kv!.get(key);
      return null;
    },
    async put(key: string, value: string, opts?: any): Promise<void> {
      if (hasDb) {
        try {
          await db!
            .prepare(
              'INSERT INTO release_cache (cache_key, payload, updated_at) VALUES (?, ?, ?) ' +
                'ON CONFLICT(cache_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at'
            )
            .bind(key, value, Date.now())
            .run();
          // Bound the table (see RELEASE_CACHE_MAX_ENTRIES): drop
          // expired rows and evict least-recently-updated releases
          // rows past the cap. Best-effort — a prune failure must
          // not turn a stored snapshot into a KV duplicate write.
          try {
            await db!
              .prepare(
                'DELETE FROM release_cache WHERE updated_at < ?'
              )
              .bind(Date.now() - RELEASE_CACHE_MAX_AGE_MS)
              .run();
            await db!
              .prepare(
                "DELETE FROM release_cache WHERE cache_key LIKE 'releases:%' " +
                  'AND cache_key NOT IN (SELECT cache_key FROM release_cache ' +
                  "WHERE cache_key LIKE 'releases:%' " +
                  'ORDER BY updated_at DESC LIMIT ?)'
              )
              .bind(RELEASE_CACHE_MAX_ENTRIES)
              .run();
          } catch {
            // Prune is housekeeping only; the put above succeeded.
          }
          return;
        } catch {
          // Fall through to KV so the snapshot is stored somewhere.
        }
      }
      if (hasKv && typeof kv!.put === 'function') {
        await kv!.put(key, value, opts);
      }
    },
  };
}

const LATEST_CACHE_KEY = 'latest:releases:v3';
// Freshness window: inside it the cached snapshot is served as-is.
// 10 minutes keeps unauthenticated GitHub use at 48 requests/hour
// (8 apps), under the 60/hour unauthenticated limit, while a new
// release still appears within ~10 minutes.
const LATEST_CACHE_TTL_SECONDS = 10 * 60;
// Storage TTL: how long KV keeps the snapshot at all. This must far
// exceed the freshness window — when both were 5 minutes, the stale
// fallback copy expired exactly when GitHub started failing, and a
// partial snapshot overwrote the last good one (2026-12-12 outage:
// 6 of 8 apps served fetchError/null, download buttons gone).
const LATEST_CACHE_STORAGE_TTL_SECONDS = 7 * 24 * 60 * 60;
// Small spacing between sequential GitHub calls (parallel bursts risk
// GitHub secondary rate limits from shared Cloudflare egress IPs).
const GITHUB_FETCH_SPACING_MS = 75;
// Default backoff when GitHub rate-limits without usable headers.
const RATE_LIMIT_DEFAULT_BACKOFF_MS = 5 * 60 * 1000;
// Hard cap on any rate-limit backoff, whatever the headers say. An
// unbounded x-ratelimit-reset froze /api/latest on stale-cache for
// hours (2026-12-12): stale-merge kept old data visible while new
// releases never appeared. After the cap we retry; if GitHub still
// refuses, stale-merge protects the data and a fresh capped backoff
// is stored. Worst case a release is ~15 minutes late, never hours.
const RATE_LIMIT_MAX_BACKOFF_MS = 15 * 60 * 1000;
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
    // Cycle 8, (ح4) 335: GitHub reports this per asset, free.
    download_count?: number;
  }>;
}

// Parse one GitHub release payload into a LatestReleaseItem, or null
// when the payload is malformed (no tag / no publish date). Shared by
// the latest-release fetch below and the releases list (cycle 7, 258):
// the same asset picking (arm64-v8a `.apk`, else exactly
// `app-release.apk`, else the first `.apk`; first `.delta`) applies
// to every release, not just the latest.
// Exported for tests (cycle 41): the arm64 rule is unit-proven in
// tests/arm64-apk-pick.test.ts.
export function parseReleaseRaw(
  raw: GitHubReleaseRaw,
  meta: {
    repo: string;
    name: string;
    category: string;
    webUrl?: string;
    androidScheme?: string;
  }
): LatestReleaseItem | null {
  const publishedAt =
    typeof raw.published_at === 'string' ? raw.published_at : '';
  if (!raw.tag_name || !publishedAt) {
    return null;
  }
  // An unparseable date is a malformed entry, not a fatal one: drop it
  // like any other malformed entry. Without this guard formatDamascus
  // throws RangeError inside the list .map and the outer catch treats
  // it as a total fetch failure, losing the whole list over one entry
  // (cycle 7 fix round, QA-7 F2).
  if (Number.isNaN(new Date(publishedAt).getTime())) {
    return null;
  }
  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  // Cycle 41 + this cycle: 3-tier APK preference — (1) an asset whose
  // name contains `arm64-v8a` and ends `.apk`, (2) an asset whose name
  // is exactly `app-release.apk` (case-insensitive), (3) the first
  // `.apk`. GitHub's asset order is upload order, not a contract, so
  // "first .apk" alone could pick armeabi-v7a: phone-agent v1.0.36
  // ships no arm64 asset and lists app-release-armeabi-v7a.apk
  // FIRST, while its release notes say app-release.apk is the right
  // file for an arm64 phone — tier 2 is what picks it. Single-APK
  // releases are unaffected, and the client fallback
  // (src/services/github.ts parseReleasePayload) applies the same
  // 3-tier rule, so the two sites can never disagree.
  const apk =
    assets.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.toLowerCase().includes('arm64-v8a') &&
        a.name.toLowerCase().endsWith('.apk') &&
        typeof a.browser_download_url === 'string'
    ) ??
    assets.find(
      (a) =>
        typeof a.name === 'string' &&
        a.name.toLowerCase() === 'app-release.apk' &&
        typeof a.browser_download_url === 'string'
    ) ??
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
  // LAUNCH-ITEM6: a picked asset URL that is not the official release
  // asset of this repo+tag is dropped to null — it never reaches a
  // download button. GitHub only ever returns the official form, so a
  // mismatch means a tampered payload, never a legitimate asset.
  const apkUrl =
    apk?.browser_download_url &&
    isOfficialApkUrl(meta.repo, raw.tag_name, apk.browser_download_url)
      ? apk.browser_download_url
      : null;
  const deltaUrl =
    delta?.browser_download_url &&
    isOfficialDeltaUrl(meta.repo, raw.tag_name, delta.browser_download_url)
      ? delta.browser_download_url
      : null;
  const htmlUrl =
    typeof raw.html_url === 'string' &&
    isOfficialReleasePageUrl(meta.repo, raw.tag_name, raw.html_url)
      ? raw.html_url
      : null;
  return {
    repo: meta.repo,
    name: meta.name,
    category: meta.category,
    hasRelease: true,
    tag: raw.tag_name,
    publishedAt,
    damascus,
    damascusDate,
    relative: formatAgo(Date.now() - new Date(publishedAt).getTime(), 'منذ'),
    apkUrl,
    apkName: apkUrl ? apk?.name ?? null : null,
    apkSizeBytes: apkUrl && typeof apk?.size === 'number' ? apk.size : null,
    apkDownloadCount:
      apkUrl && typeof apk?.download_count === 'number'
        ? apk.download_count
        : null,
    // FIX-5: hashing happens later, in attachApkHashes — parsing alone
    // never downloads the APK.
    apkSha256: null,
    // LAUNCH-ITEM6: no hash yet at parse time, so never verified yet.
    downloadVerified: false,
    deltaUrl,
    deltaName: deltaUrl ? delta?.name ?? null : null,
    deltaSizeBytes:
      deltaUrl && typeof delta?.size === 'number' ? delta.size : null,
    webUrl: meta.webUrl ?? null,
    androidScheme: meta.androidScheme ?? null,
    htmlUrl,
    // Full release body, never truncated: the old `.slice(0, 1500)`
    // cap cut changelogs mid-sentence in the served data itself
    // (Mushaf v1.4.16: 1,828 chars on GitHub, exactly 1,500 here).
    body: typeof raw.body === 'string' ? raw.body.trim() : null,
    isNew: isWithinLastSevenDays(publishedAt),
    fetchError: false,
  };
}

interface FetchOneOutcome {
  item: LatestReleaseItem;
  // HTTP status when GitHub answered; null on network/parse failure.
  status: number | null;
  // True when GitHub says we are rate-limited (429, or 403 with
  // x-ratelimit-remaining: 0 / a Retry-After header). Remaining apps
  // would fail too, so the round stops and backs off.
  rateLimited: boolean;
  // Epoch ms before which GitHub should not be called again.
  retryAfterUntil: number | null;
}

// Shared GitHub rate-limit reading (2026-12-12): 429, or 403 with
// x-ratelimit-remaining: 0 / a Retry-After header, is a rate limit.
// retryAfterUntil honours Retry-After, then x-ratelimit-reset, then a
// 5-minute default — always capped at RATE_LIMIT_MAX_BACKOFF_MS so a
// far-future reset can never freeze a snapshot for hours. Used by
// both the latest fetch and the per-repo releases list, so the two
// endpoints cannot drift apart again.
function rateLimitInfo(response: {
  status: number;
  headers?: { get?: (name: string) => string | null };
}): { rateLimited: boolean; retryAfterUntil: number | null } {
  const retryAfter = response.headers?.get?.('retry-after');
  const remaining = response.headers?.get?.('x-ratelimit-remaining');
  const rateLimited =
    response.status === 429 ||
    (response.status === 403 && (remaining === '0' || retryAfter != null));
  if (!rateLimited) {
    return { rateLimited: false, retryAfterUntil: null };
  }
  const reset = Number(response.headers?.get?.('x-ratelimit-reset'));
  let retryAfterUntil: number;
  if (retryAfter != null && Number.isFinite(Number(retryAfter))) {
    retryAfterUntil = Date.now() + Number(retryAfter) * 1000;
  } else if (Number.isFinite(reset) && reset > 0) {
    retryAfterUntil = reset * 1000;
  } else {
    retryAfterUntil = Date.now() + RATE_LIMIT_DEFAULT_BACKOFF_MS;
  }
  return {
    rateLimited: true,
    retryAfterUntil: Math.min(
      retryAfterUntil,
      Date.now() + RATE_LIMIT_MAX_BACKOFF_MS
    ),
  };
}

function emptyItemFor(repo: string): LatestReleaseItem {
  const meta = APPS.find((a) => a.repo === repo) ?? {
    repo,
    name: repo,
    category: '',
  };
  return {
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
    apkDownloadCount: null,
    apkSha256: null,
    downloadVerified: false,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    webUrl: meta.webUrl ?? null,
    androidScheme: meta.androidScheme ?? null,
    htmlUrl: null,
    body: null,
    isNew: false,
    fetchError: false,
  };
}

async function fetchOneRelease(
  repo: string,
  token: string | null
): Promise<FetchOneOutcome> {
  const empty = emptyItemFor(repo);
  const meta = APPS.find((a) => a.repo === repo) ?? {
    repo,
    name: repo,
    category: '',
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
      // 404 = no release published yet: a legitimate absence, NOT a
      // fetch failure (cycle 7, backlog 259). 403/429 = rate limit and
      // anything else is a real failure, so it counts towards
      // partialFailure.
      const { rateLimited, retryAfterUntil } = rateLimitInfo(response);
      return {
        item:
          response.status === 404 ? empty : { ...empty, fetchError: true },
        status: response.status,
        rateLimited,
        retryAfterUntil,
      };
    }
    const raw = (await response.json()) as GitHubReleaseRaw;
    // A 200 without a usable release payload is a failure, not an
    // absence: GitHub answered, but with nothing we can use.
    const parsed = parseReleaseRaw(raw, meta);
    return {
      item: parsed ?? { ...empty, fetchError: true },
      status: response.status,
      rateLimited: false,
      retryAfterUntil: null,
    };
  } catch {
    return {
      item: { ...empty, fetchError: true },
      status: null,
      rateLimited: false,
      retryAfterUntil: null,
    };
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
      // Old KV cache entries predate the cycle-8 download count.
      apkDownloadCount: item.apkDownloadCount ?? null,
      // SECFIX-1 FIX-5: old KV cache entries predate the hash field.
      apkSha256: item.apkSha256 ?? null,
      // LAUNCH-ITEM6: old KV cache entries predate the flag — derive
      // it from the URL + hash when absent, so a cached verified
      // release stays verified and an unverified one stays unverified.
      downloadVerified:
        item.downloadVerified ??
        computeDownloadVerified({
          repo: item.repo,
          tag: item.tag,
          apkUrl: item.apkUrl,
          apkSha256: item.apkSha256 ?? null,
        }),
      webUrl: item.webUrl ?? meta?.webUrl ?? null,
      androidScheme: item.androidScheme ?? meta?.androidScheme ?? null,
      // Old KV cache entries predate the cycle-7 fetchError flag: an
      // entry without it was stored before failures were distinguished,
      // so it must not count as a failure.
      fetchError: item.fetchError ?? false,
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

// SECFIX-1 FIX-5 — real APK SHA-256, computed once per (repo, tag).
//
// Measured cost (2026-12-09, this VM, phone-agent v1.0.36 picked asset
// app-release.apk, 49,232,979 bytes): download ~12.9 s wall, SHA-256
// digest of the 49 MB buffer 107 ms CPU. A Cloudflare Workers free
// invocation allows 10 ms CPU — the digest alone exceeds that ~10x —
// so hashing on EVERY /api/latest refresh is out of the question.
// Instead the hash is computed lazily, once per release, and stored in
// KV for 30 days (the spec's publish-time/KV fallback shape, applied
// lazily inside the Function because no publish-time pipeline exists
// in this repo — releases are published by each app repo's own CI).
// The 5-minute latest-cache then serves the stored hash with zero
// re-downloads. Hashing is strictly SEQUENTIAL (one 49 MB buffer at a
// time — 8 parallel buffers would blow the Workers 128 MB limit) and
// bounded by an overall budget; items not reached in budget stay null
// this round and are hashed on a later refresh. Any failure (download,
// digest, KV) leaves null — fail-open, never breaks /api/latest.
// APKs over the cap are never downloaded for hashing.
export const APK_SHA256_MAX_BYTES = 100 * 1024 * 1024;
export const APK_SHA256_CACHE_TTL_SECONDS = 30 * 24 * 60 * 60;
const APK_SHA256_FETCH_TIMEOUT_MS = 30_000;
const APK_SHA256_BUDGET_MS = 25_000;

// The key binds the ASSET identity (name + size + URL), not just
// repo+tag: replacing the APK under the same tag (re-upload) must
// not serve the old file's hash. The binding is hashed so the key
// stays bounded whatever the asset name/URL length.
export async function apkSha256CacheKey(
  repo: string,
  tag: string,
  apkName: string | null,
  apkSizeBytes: number | null,
  apkUrl: string | null
): Promise<string> {
  const binding = await computeApkSha256(
    new TextEncoder().encode(
      `${apkName ?? ''}\n${apkSizeBytes ?? ''}\n${apkUrl ?? ''}`
    ).buffer as ArrayBuffer
  );
  return `apk-sha256:v2:${repo.slice(0, 64)}:${tag.slice(0, 100)}:${binding.slice(0, 32)}`;
}

export async function computeApkSha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hashApkUrl(
  apkUrl: string,
  apkSizeBytes: number | null,
  fetchImpl: typeof fetch
): Promise<string | null> {
  if (
    apkSizeBytes !== null &&
    (apkSizeBytes <= 0 || apkSizeBytes > APK_SHA256_MAX_BYTES)
  ) {
    return null;
  }
  try {
    const response = await fetchImpl(apkUrl, {
      signal: AbortSignal.timeout(APK_SHA256_FETCH_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const contentLength = response.headers.get('content-length');
    if (
      contentLength !== null &&
      Number(contentLength) > APK_SHA256_MAX_BYTES
    ) {
      return null;
    }
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength > APK_SHA256_MAX_BYTES) {
      return null;
    }
    // The served hash must be of the asset GitHub described: a size
    // mismatch means the file changed under us — refuse, rehash later.
    if (apkSizeBytes !== null && bytes.byteLength !== apkSizeBytes) {
      return null;
    }
    return await computeApkSha256(bytes);
  } catch {
    return null;
  }
}

interface AttachApkHashesKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, opts?: unknown): Promise<void>;
}

export async function attachApkHashes(
  items: LatestReleaseItem[],
  kv: AttachApkHashesKv,
  opts: {
    fetchImpl?: typeof fetch;
    nowMs?: number;
    budgetMs?: number;
  } = {}
): Promise<LatestReleaseItem[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const startedAt = opts.nowMs ?? Date.now();
  const budgetMs = opts.budgetMs ?? APK_SHA256_BUDGET_MS;
  const out: LatestReleaseItem[] = [];
  for (const item of items) {
    if (!item.hasRelease || !item.apkUrl || !item.tag) {
      out.push({ ...item, apkSha256: null, downloadVerified: false });
      continue;
    }
    const key = await apkSha256CacheKey(
      item.repo,
      item.tag,
      item.apkName,
      item.apkSizeBytes,
      item.apkUrl
    );
    try {
      const cached = await kv.get(key);
      if (cached && /^[0-9a-f]{64}$/.test(cached)) {
        out.push({
          ...item,
          apkSha256: cached,
          downloadVerified: computeDownloadVerified({
            ...item,
            apkSha256: cached,
          }),
        });
        continue;
      }
    } catch {
      // KV read failure: fall through and try hashing (fail-open).
    }
    if (Date.now() - startedAt >= budgetMs) {
      // Budget spent — leave the rest null this round; a later refresh
      // hashes them (KV persists the ones already done).
      out.push({ ...item, apkSha256: null, downloadVerified: false });
      continue;
    }
    const hash = await hashApkUrl(item.apkUrl, item.apkSizeBytes, fetchImpl);
    if (hash) {
      try {
        await kv.put(key, hash, {
          expirationTtl: APK_SHA256_CACHE_TTL_SECONDS,
        });
      } catch {
        // KV write failure: the hash is still served this round.
      }
    }
    out.push({
      ...item,
      apkSha256: hash,
      downloadVerified: computeDownloadVerified({ ...item, apkSha256: hash }),
    });
  }
  return out;
}

// Fetch (or read from the KV cache: fresh 10 minutes, stored 7 days)
// the latest release of each app.
// Never throws: on total failure it returns an "empty" snapshot whose items
// all report hasRelease:false, so callers can fall back gracefully.
export async function getLatestReleases(env: any): Promise<LatestSnapshot> {
  const kv = makeReleaseCache(env);
  const token =
    typeof env?.GITHUB_TOKEN === 'string' && env.GITHUB_TOKEN
      ? env.GITHUB_TOKEN
      : null;
  const githubAuthenticated = Boolean(token);

  interface CachedLatest {
    fetchedAt: number;
    items: LatestReleaseItem[];
    githubAuthenticated: boolean;
    partialFailure: boolean;
    retryAfterUntil?: number | null;
    // When the backoff was stored; the 15-minute cap anchors here, not
    // at fetchedAt (same fix as the releases list): a stale snapshot
    // fetched hours ago that just hit a rate limit must still back
    // off, otherwise every request re-hammers GitHub. Legacy entries
    // without the field anchor at fetchedAt.
    backoffStoredAt?: number;
  }

  // 1) Previous snapshot, fresh or stale. A fresh one is served as-is;
  // a stale one is kept for per-app merge so a transient GitHub
  // failure can never erase known data (2026-12-12).
  let previous: CachedLatest | null = null;
  if (kv && typeof kv.get === 'function') {
    try {
      const cachedRaw = await kv.get(LATEST_CACHE_KEY);
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as CachedLatest;
        if (
          cached &&
          Array.isArray(cached.items) &&
          typeof cached.fetchedAt === 'number'
        ) {
          previous = cached;
          if (Date.now() - cached.fetchedAt < LATEST_CACHE_TTL_SECONDS * 1000) {
            return buildSnapshot(
              cached.items,
              cached.fetchedAt,
              'cache',
              cached.githubAuthenticated,
              cached.partialFailure
            );
          }
        }
      }
    } catch {
      // Ignore cache read errors and fetch live.
    }
  }

  // Rate-limit backoff: GitHub told us when to come back. Serve the
  // last known snapshot without calling GitHub until then — but cap
  // the stored value at fetchedAt + max backoff, so a far-future
  // reset stored before this cap existed cannot keep the snapshot
  // frozen after deploy.
  if (
    previous &&
    typeof previous.retryAfterUntil === 'number' &&
    Date.now() <
      Math.min(
        previous.retryAfterUntil,
        (previous.backoffStoredAt ?? previous.fetchedAt) +
          RATE_LIMIT_MAX_BACKOFF_MS
      )
  ) {
    return buildSnapshot(
      previous.items,
      previous.fetchedAt,
      previous.items.some((i) => i.hasRelease) ? 'stale-cache' : 'empty',
      previous.githubAuthenticated,
      true
    );
  }

  // 2) Live fetch from GitHub, sequentially with small spacing
  // (parallel bursts risk secondary rate limits). Authenticated when
  // GITHUB_TOKEN is set; a rejected token (401) falls back to
  // unauthenticated for the rest of the round instead of failing
  // every app.
  const fetchedAtMs = Date.now();
  const liveItems: LatestReleaseItem[] = [];
  let tokenDead = false;
  let retryAfterUntil: number | null = null;
  for (let idx = 0; idx < APPS.length; idx++) {
    if (idx > 0) {
      await new Promise((r) => setTimeout(r, GITHUB_FETCH_SPACING_MS));
    }
    let outcome = await fetchOneRelease(
      APPS[idx].repo,
      tokenDead ? null : token
    );
    if (outcome.status === 401 && token && !tokenDead) {
      tokenDead = true;
      outcome = await fetchOneRelease(APPS[idx].repo, null);
    }
    liveItems.push(outcome.item);
    if (outcome.rateLimited) {
      retryAfterUntil = outcome.retryAfterUntil;
      // Remaining apps would fail the same way; mark them failed so
      // the merge below fills them from the previous snapshot.
      for (let rest = idx + 1; rest < APPS.length; rest++) {
        liveItems.push({ ...emptyItemFor(APPS[rest].repo), fetchError: true });
      }
      break;
    }
  }
  let items = liveItems;
  // SECFIX-1 FIX-5: enrich with APK hashes on the live path only, and
  // only when KV exists to cache them — without a cache every refresh
  // would re-download every APK. The enrichment is sequential and
  // budget-bounded (see attachApkHashes); it never throws.
  if (kv && typeof kv.get === 'function') {
    items = await attachApkHashes(items, kv);
  }

  // Cycle 7 (backlog 259): only a real fetch failure counts towards
  // partialFailure. An app that legitimately has no release (404) is
  // an absence, not a failure.
  const partialFailure = items.some((i) => i.fetchError);
  const liveAnswered = items.some((i) => !i.fetchError);

  // 3) Merge per-app with the previous snapshot: a failed live item
  // keeps its last known-good entry; a legit 404 still replaces it.
  // A same-tag entry also keeps its known APK hash when this round
  // could not hash (budget spent).
  const previousByRepo = new Map(
    (previous?.items ?? []).map((i) => [i.repo, i])
  );
  const merged = items.map((item) => {
    const prev = previousByRepo.get(item.repo);
    if (item.fetchError && prev && !prev.fetchError) return prev;
    if (
      !item.fetchError &&
      item.hasRelease &&
      !item.apkSha256 &&
      prev &&
      prev.tag === item.tag &&
      prev.apkSha256
    ) {
      return {
        ...item,
        apkSha256: prev.apkSha256,
        downloadVerified: prev.downloadVerified ?? item.downloadVerified,
      };
    }
    return item;
  });
  const anyRelease = merged.some((i) => i.hasRelease);

  async function storeSnapshot(
    storeItems: LatestReleaseItem[],
    storeFetchedAt: number,
    storePartialFailure: boolean
  ): Promise<void> {
    if (!kv || typeof kv.put !== 'function') return;
    try {
      await kv.put(
        LATEST_CACHE_KEY,
        JSON.stringify({
          fetchedAt: storeFetchedAt,
          items: storeItems,
          githubAuthenticated: githubAuthenticated && !tokenDead,
          partialFailure: storePartialFailure,
          retryAfterUntil,
          backoffStoredAt: retryAfterUntil ? Date.now() : undefined,
        }),
        { expirationTtl: LATEST_CACHE_STORAGE_TTL_SECONDS }
      );
    } catch {
      // Ignore KV write errors.
    }
  }

  if (liveAnswered) {
    // GitHub answered for at least one app: the merged snapshot is
    // the new truth and replaces the cache whole — merged, so failed
    // apps keep their known entries instead of being erased.
    // (All-404 lands here too: merged == fresh absences, source
    // 'empty' when nothing has a release, partialFailure false.)
    await storeSnapshot(merged, fetchedAtMs, partialFailure);
    return buildSnapshot(
      merged,
      fetchedAtMs,
      anyRelease ? 'live' : 'empty',
      githubAuthenticated && !tokenDead,
      partialFailure
    );
  }

  // 4) Total failure (nothing answered): serve the previous snapshot
  // as stale-cache with its real fetchedAt, and store the backoff so
  // the next calls do not re-hammer GitHub. Without a previous
  // snapshot there is nothing known to serve: empty + backoff stored
  // so a rate limit is still honoured.
  if (partialFailure) {
    if (!retryAfterUntil) {
      retryAfterUntil = Date.now() + RATE_LIMIT_DEFAULT_BACKOFF_MS;
    }
    if (previous) {
      await storeSnapshot(previous.items, previous.fetchedAt, true);
      return buildSnapshot(
        previous.items,
        previous.fetchedAt,
        previous.items.some((i) => i.hasRelease) ? 'stale-cache' : 'empty',
        previous.githubAuthenticated,
        true
      );
    }
    await storeSnapshot(merged, fetchedAtMs, true);
  }

  return buildSnapshot(
    merged,
    fetchedAtMs,
    'empty',
    githubAuthenticated && !tokenDead,
    partialFailure
  );
}

// Fetch (or read from the KV cache: fresh 5 minutes, stored 7 days)
// the release LIST of one app (cycle 7, backlog 258) — the
// «إصدارات سابقة» section. Same GitHub-fetch + KV-cache pattern and
// the same quota behaviour as getLatestReleases above, including its
// resilience (2026-12-12): a rejected token retries unauthenticated,
// a rate limit is stored as a capped backoff, and a transient
// failure serves the last known list as stale-cache. Never throws:
// on total failure with nothing cached it returns an "empty" result
// with fetchError:true, so the caller can show a retry instead of
// pretending there are no releases.
// A 404 (or an empty list) is an absence, not a failure — fetchError
// stays false, exactly as in the latest-release fetch (backlog 259).
export interface RepoReleasesResult {
  repo: string;
  items: LatestReleaseItem[]; // newest first, as GitHub returns them
  source: 'live' | 'cache' | 'stale-cache' | 'empty';
  fetchedAt: string; // ISO 8601
  ageSeconds: number;
  ageText: string;
  fetchError: boolean;
  // Cycle 9, (ح5) 408: exact total release count for the repo, from
  // GitHub's Link header (see below). null when it could not be
  // determined — the caller then shows the loaded count instead.
  // The total counts ALL releases, INCLUDING the excluded current tag
  // (cycle 11, 454): the display total is totalReleases − 1 when
  // excludedCurrentTag is set (see the detail page).
  totalReleases: number | null;
  // Cycle 11, 454: true when this page's items exclude the current
  // (latest) tag — either it was removed from this page, or it sat on
  // GitHub page 1 and shifted this page's window by one. The client
  // ORs it across pages (cycle-10 semantics kept): false when the
  // latest was never in the server's list (two caches racing).
  excludedCurrentTag: boolean;
}

const RELEASES_CACHE_TTL_SECONDS = 5 * 60;
// Storage TTL far exceeds the 5-minute freshness window (same lesson
// as /api/latest, 2026-12-12): with both at 5 minutes the stale
// fallback copy expired exactly when GitHub started failing, so a
// transient failure served an empty section instead of the last
// known list.
const RELEASES_CACHE_STORAGE_TTL_SECONDS = 7 * 24 * 60 * 60;

// Hardening (Konan): every component of the releases cache key is
// bounded. `page` used to be clamped only from below, and
// `excludeTag` was interpolated verbatim — an unauthenticated caller
// could mint unlimited distinct cache keys (page=1..N,
// excludeTag=<random>), each costing a GitHub fetch plus a D1/KV row
// kept for 7 days. Now: page ≤ RELEASES_MAX_PAGE (100 pages × 30 =
// 3,000 releases, far past any showcase repo), limit already 1–30,
// repo must be allowlisted (checked in getRepoReleases), and
// excludeTag must look like a real git tag (≤100 chars, tag charset,
// no `..`/`//`) or it is dropped here and rejected with 400 at the
// endpoint. A cache key is therefore at most ~170 chars, and the
// distinct-key space is finite (plus the D1 eviction cap above).
export const RELEASES_MAX_PAGE = 100;
export const RELEASES_MAX_EXCLUDE_TAG_LENGTH = 100;

export function normalizeExcludeTag(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const tag = raw.trim();
  if (!tag || tag.length > RELEASES_MAX_EXCLUDE_TAG_LENGTH) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._+\-/]*$/.test(tag)) return null;
  if (tag.includes('..') || tag.includes('//') || tag.endsWith('/')) {
    return null;
  }
  return tag;
}

export function releasesCacheKey(
  repo: string,
  limit: number,
  page: number,
  excludeTag?: string | null
): string {
  // Cycle 8, (ح4) 329: the key carries the limit — a cached 10-item
  // list must never answer a 30-item «عرض المزيد» request. Cycle 9,
  // (ح5) 398: it also carries the page — a cached page 1 must never
  // answer a page 2 request. Cycle 11, 454: it also carries the
  // exclusion — a cached UNFILTERED page must never answer a request
  // that excludes the latest tag (and vice versa).
  const base = `releases:${repo}:v1:limit-${limit}:page-${page}`;
  return excludeTag ? `${base}:exclude-${excludeTag}` : base;
}

// One page number out of a GitHub `Link` header
// (`<…?per_page=10&page=4>; rel="last", <…page=2>; rel="next"`), or
// null when that relation is absent.
function parseLinkPage(linkHeader: string | null, rel: string): number | null {
  if (!linkHeader) return null;
  const match = linkHeader.match(
    new RegExp(`<[^>]*[?&]page=(\\d+)[^>]*>;\\s*rel="${rel}"`)
  );
  return match ? parseInt(match[1], 10) : null;
}

export async function getRepoReleases(
  env: any,
  repo: string,
  limit = 10,
  page = 1,
  // Cycle 11, 454: the current (latest) tag to exclude server-side, so
  // page 1 returns 10 PREVIOUS releases instead of 9 + the latest.
  // Null/empty = no exclusion (the old behaviour).
  excludeTag?: string | null
): Promise<RepoReleasesResult> {
  const clampedLimit = Math.min(30, Math.max(1, Math.floor(limit) || 10));
  // Cycle 9, (ح5) 398: real pagination — `page` is 1-based, clamped
  // to >= 1 like `limit` (missing/garbage → 1, never 0 or negative).
  // Hardening (Konan): also clamped from above (RELEASES_MAX_PAGE)
  // so `page` cannot mint unbounded cache keys / GitHub fetches.
  const clampedPage = Math.min(
    RELEASES_MAX_PAGE,
    Math.max(1, Math.floor(page) || 1)
  );
  // Hardening (Konan): only a plausible git tag may enter the cache
  // key; anything else is treated as no exclusion here (the
  // endpoint rejects it with 400 before calling).
  const excludedTag = normalizeExcludeTag(excludeTag);
  // Hardening (Konan): defence in depth — the endpoint already
  // allowlists `repo`, but this helper must never fetch or cache
  // for an arbitrary repo name if a future caller forgets.
  if (!ALLOWED_REPOS.has(repo)) {
    const nowMs = Date.now();
    return {
      repo,
      items: [],
      source: 'empty',
      fetchedAt: new Date(nowMs).toISOString(),
      ageSeconds: 0,
      ageText: 'البيانات محدثة الآن',
      fetchError: false,
      totalReleases: 0,
      excludedCurrentTag: false,
    };
  }
  const kv = makeReleaseCache(env);
  const token =
    typeof env?.GITHUB_TOKEN === 'string' ? env.GITHUB_TOKEN.trim() : '';
  // Same resilience pattern as getLatestReleases (2026-12-12): a
  // rejected token (401) disables it and retries unauthenticated
  // instead of failing the list, and a rate limit is remembered in
  // the cache payload (capped) so later calls serve stale instead
  // of re-hammering GitHub. Every GitHub call below — main page,
  // last page, top-up/newest support fetches — goes through this
  // one wrapper.
  let tokenDead = false;
  let retryAfterUntil: number | null = null;
  const githubFetch = async (url: string): Promise<Response> => {
    const attempt = (useToken: boolean) => {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'apps-showcase',
      };
      if (useToken && token) {
        headers.Authorization = `Bearer ${token}`;
      }
      return fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    };
    let response = await attempt(!tokenDead);
    if (response.status === 401 && token && !tokenDead) {
      tokenDead = true;
      response = await attempt(false);
    }
    const info = rateLimitInfo(response);
    if (info.rateLimited && info.retryAfterUntil !== null) {
      retryAfterUntil = info.retryAfterUntil;
    }
    return response;
  };

  // Fetch just the FIRST release of one GitHub page (per_page=1) —
  // the cycle-11 exclusion below needs at most one item from the next
  // page (a top-up) and one newest-release check. `pageNo` is a
  // per_page=1 page number, i.e. the 1-based index into the whole
  // list: the first item of GitHub page p (per_page=L) is per_page=1
  // page (p−1)×L+1. Null on any failure: the caller falls back to a
  // short page rather than failing the list.
  const fetchFirstReleaseItem = async (
    pageNo: number
  ): Promise<LatestReleaseItem | null> => {
    try {
      const res = await githubFetch(
        `https://api.github.com/repos/${GITHUB_OWNER}/${encodeURIComponent(repo)}/releases?per_page=1&page=${pageNo}`
      );
      if (!res.ok) return null;
      const raw = (await res.json()) as unknown;
      if (!Array.isArray(raw) || raw.length === 0) return null;
      return parseReleaseRaw(raw[0] as GitHubReleaseRaw, meta);
    } catch {
      return null;
    }
  };

  const toResult = (
    items: LatestReleaseItem[],
    fetchedAtMs: number,
    source: RepoReleasesResult['source'],
    fetchError: boolean,
    totalReleases: number | null = null,
    excludedCurrentTag = false
  ): RepoReleasesResult => {
    const ageSeconds = Math.max(0, Math.floor((Date.now() - fetchedAtMs) / 1000));
    return {
      repo,
      items: items.map((item) => ({ ...item, fetchError: item.fetchError ?? false })),
      source,
      fetchedAt: new Date(fetchedAtMs).toISOString(),
      ageSeconds,
      ageText:
        ageSeconds < 45
          ? 'البيانات محدثة الآن'
          : `البيانات محدثة ${formatAgo(ageSeconds * 1000, 'قبل')}`,
      fetchError,
      totalReleases,
      excludedCurrentTag,
    };
  };

  // Cycle 12 (BUILD-11 non-blocking 2): the shift check below used
  // to cost one live GitHub call per page > 1 (fetch the newest
  // release, per_page=1) — so an excluded walk cost up to 4 GitHub
  // calls per page. The newest tag is now recorded in the page-1
  // cache payload whenever page 1 is fetched live, and the shift
  // check reads it from that cached entry first (a KV read, not a
  // GitHub call); the live fetch survives as the fallback when page
  // 1 is not cached yet. The recorded tag is exactly as fresh as
  // page 1's cache (same 5-minute TTL), so the walk stays
  // internally consistent with the page-1 snapshot it started from.
  // Freshness guard: a cached entry older than the TTL is ignored,
  // exactly like the fresh-cache read in step 1 above.
  const cachedNewestTag = async (): Promise<string | null> => {
    if (!kv || typeof kv.get !== 'function') return null;
    try {
      const page1Raw = await kv.get(
        releasesCacheKey(repo, clampedLimit, 1, excludedTag)
      );
      if (!page1Raw) return null;
      const page1 = JSON.parse(page1Raw) as {
        fetchedAt: number;
        newestTag?: string | null;
      };
      if (
        page1 &&
        typeof page1.fetchedAt === 'number' &&
        typeof page1.newestTag === 'string' &&
        page1.newestTag !== '' &&
        Date.now() - page1.fetchedAt < RELEASES_CACHE_TTL_SECONDS * 1000
      ) {
        return page1.newestTag;
      }
      return null;
    } catch {
      return null;
    }
  };

  // 1) Previous KV entry, fresh or stale. A fresh healthy one is
  // served as-is; a stale one is kept so a transient GitHub failure
  // serves the last known list instead of an empty section, and a
  // stored rate-limit backoff is honoured without calling GitHub —
  // capped at fetchedAt + RATE_LIMIT_MAX_BACKOFF_MS so a far-future
  // reset stored before the cap cannot freeze the list (the
  // /api/latest pattern, 2026-12-12).
  interface CachedReleases {
    fetchedAt: number;
    items: LatestReleaseItem[];
    fetchError: boolean;
    totalReleases?: number | null;
    excludedCurrentTag?: boolean;
    newestTag?: string | null;
    retryAfterUntil?: number | null;
    // When the backoff was stored. The 15-minute cap anchors here,
    // not at fetchedAt: a stale list fetched an hour ago that just
    // hit a rate limit must still back off for the next minutes,
    // while a far-future stored value can never freeze the list
    // more than 15 minutes past its storing. Legacy entries without
    // the field anchor at fetchedAt.
    backoffStoredAt?: number;
  }
  let previous: CachedReleases | null = null;
  if (kv && typeof kv.get === 'function') {
    try {
      const cachedRaw = await kv.get(
        releasesCacheKey(repo, clampedLimit, clampedPage, excludedTag)
      );
      if (cachedRaw) {
        const cached = JSON.parse(cachedRaw) as CachedReleases;
        if (
          cached &&
          Array.isArray(cached.items) &&
          typeof cached.fetchedAt === 'number'
        ) {
          previous = cached;
          if (
            !cached.fetchError &&
            Date.now() - cached.fetchedAt < RELEASES_CACHE_TTL_SECONDS * 1000
          ) {
            return toResult(
              cached.items,
              cached.fetchedAt,
              'cache',
              false,
              cached.totalReleases ?? null,
              cached.excludedCurrentTag ?? false
            );
          }
        }
      }
    } catch {
      // Ignore cache read errors and fetch live.
    }
  }
  if (
    previous &&
    typeof previous.retryAfterUntil === 'number' &&
    Date.now() <
      Math.min(
        previous.retryAfterUntil,
        (previous.backoffStoredAt ?? previous.fetchedAt) +
          RATE_LIMIT_MAX_BACKOFF_MS
      )
  ) {
    return toResult(
      previous.items,
      previous.fetchedAt,
      previous.items.length > 0 ? 'stale-cache' : 'empty',
      true,
      previous.totalReleases ?? null,
      previous.excludedCurrentTag ?? false
    );
  }

  // 2) Live fetch from GitHub (authenticated when GITHUB_TOKEN is set).
  const fetchedAtMs = Date.now();
  const meta = APPS.find((a) => a.repo === repo) ?? {
    repo,
    name: repo,
    category: '',
  };
  let liveItems: LatestReleaseItem[] | null = null;
  let liveFetchError = false;
  // Cycle 9, (ح5) 408: exact total from the Link header. Rules:
  // - rel="next" present + rel="last" present → fetch the last page
  //   (one extra call per cache miss, only for multi-page repos) and
  //   total = (lastPage − 1) × per_page + last-page items.
  // - no rel="next" → this IS the last page → total =
  //   (page − 1) × per_page + this page's items. (GitHub pages are
  //   full except the last, so this is exact.)
  // - empty page past the end (page > 1, 0 items) → unknown, not
  //   (page − 1) × per_page: that would overstate the total.
  // Any failure of the last-page fetch leaves the total null (the
  // caller falls back to the loaded count) — it never fails the list.
  let liveTotal: number | null = null;
  // Whether GitHub reports a next page after this one (Link
  // rel="next") — hoisted so the exclusion below can tell a genuinely
  // absent top-up (last page) from a failed one.
  let pageHasNext = false;
  try {
    const response = await githubFetch(
      `https://api.github.com/repos/${GITHUB_OWNER}/${encodeURIComponent(repo)}/releases?per_page=${clampedLimit}&page=${clampedPage}`
    );
    if (response.ok) {
      const raw = (await response.json()) as unknown;
      if (Array.isArray(raw)) {
        liveItems = raw
          .map((entry) => parseReleaseRaw(entry as GitHubReleaseRaw, meta))
          .filter((item): item is LatestReleaseItem => item !== null);
        const linkHeader = response.headers?.get?.('link') ?? null;
        const lastPage = parseLinkPage(linkHeader, 'last');
        const hasNext = parseLinkPage(linkHeader, 'next') !== null;
        pageHasNext = hasNext;
        if (hasNext && lastPage !== null && lastPage > clampedPage) {
          try {
            const lastResponse = await githubFetch(
              `https://api.github.com/repos/${GITHUB_OWNER}/${encodeURIComponent(repo)}/releases?per_page=${clampedLimit}&page=${lastPage}`
            );
            if (lastResponse.ok) {
              const lastRaw = (await lastResponse.json()) as unknown;
              if (Array.isArray(lastRaw)) {
                // Cycle 11, R12: count the last page from PARSED
                // entries, not raw ones — a malformed entry (no tag /
                // no date) is dropped by parseReleaseRaw, so counting
                // lastRaw.length would overcount the total by one.
                // (Near-impossible from GitHub, but the count must be
                // exact.) The no-next-link branch below already counts
                // parsed items (liveItems.length).
                const parsedLastCount = lastRaw
                  .map((entry) =>
                    parseReleaseRaw(entry as GitHubReleaseRaw, meta)
                  )
                  .filter(
                    (item): item is LatestReleaseItem => item !== null
                  ).length;
                liveTotal =
                  (lastPage - 1) * clampedLimit + parsedLastCount;
              }
            }
          } catch {
            // Last-page fetch failed — total stays unknown.
          }
        } else if (!hasNext) {
          liveTotal =
            liveItems.length === 0 && clampedPage > 1
              ? null
              : (clampedPage - 1) * clampedLimit + liveItems.length;
        }
      } else {
        liveFetchError = true;
      }
    } else if (response.status === 404) {
      // No releases (or the repo itself is gone): an absence, not a
      // failure — the section simply reports "no previous versions".
      liveItems = [];
      liveTotal = 0;
    } else {
      liveFetchError = true;
    }
  } catch {
    liveFetchError = true;
  }

  // Cycle 12 (BUILD-11 non-blocking 2): the newest tag is the first
  // item of the raw GitHub page-1 fetch, BEFORE exclusion — record
  // it so later pages can answer the shift check from the cached
  // page-1 entry instead of a live GitHub call (see cachedNewestTag
  // above). Only page 1 knows it; other pages record null.
  const liveNewestTag =
    clampedPage === 1 && liveItems !== null && liveItems.length > 0
      ? liveItems[0].tag
      : null;

  // Cycle 11, 454 (residual): exclude the current tag SERVER-side, so
  // page 1 returns `limit` PREVIOUS releases and pagination stays
  // aligned — the client used to fetch 10, drop the latest, and show
  // 9. The excluded tag removes at most ONE entry, so at most ONE
  // top-up item (the first item of the next GitHub page, per_page=1)
  // is ever needed. Two cases, and the flag this page reports:
  // - REMOVAL: the tag is in this page — drop it, top up from the
  //   next page. (Page 1, normally.)
  // - SHIFT: the tag is the NEWEST release, so it sat on GitHub page 1
  //   and every later window is shifted by one — this page's first
  //   item was already shown as page 1's top-up. Detected by fetching
  //   just the newest release (per_page=1, page=1) when page > 1: if
  //   it IS the tag, drop this page's first item and top up.
  // - NEITHER (tag absent, or page 1 without it): the latest is
  //   outside the server's list (two caches racing at publish time)
  //   — nothing is excluded, exactly the cycle-10 semantics.
  // The RAW total (liveTotal) is untouched: it still counts all
  // releases, and the handler subtracts 1 for hasMore/display when
  // this flag is set. A failed top-up/newest fetch falls back to a
  // short page (documented residual: that one item is then skipped
  // until the next page — it needs a GitHub fetch failure mid-walk).
  // Residual: if the client's latest is stale, the tag may sit at
  // GitHub page-1 index 1..9 (not the newest) — the shift check misses
  // it, so a later page repeats one row; the client de-dupes by tag,
  // so no gap appears and the final total stays exact.
  let liveExcludedCurrentTag = false;
  // Cycle 11, 454 (live-walk finding): a page the exclusion left
  // SHORT because a support fetch FAILED must NOT be cached — the
  // short page would serve one missing release for 5 minutes (the
  // walk's page 1 came back with 29 of 30 rows when its top-up hit a
  // transient GitHub failure). A genuinely short page (the tail, or a
  // top-up that truly has nothing after it) caches normally. The
  // distinction: a top-up item exists iff the raw total says so (or,
  // when the total is unknown, the Link header reports a next page);
  // a newest check on a non-empty list must always find one.
  let exclusionDegraded = false;
  const topUpShouldExist =
    liveTotal != null
      ? clampedPage * clampedLimit < liveTotal
      : pageHasNext;
  if (excludedTag && liveItems !== null && liveItems.length > 0) {
    if (liveItems.some((item) => item.tag === excludedTag)) {
      liveExcludedCurrentTag = true;
      const rest = liveItems.filter((item) => item.tag !== excludedTag);
      if (rest.length < clampedLimit) {
        // Top-up: the first item of the NEXT GitHub page, i.e.
        // per_page=1 page clampedPage×limit+1 (NOT page+1 — with
        // per_page=1, page numbers are 1-based item indices).
        const topUp = await fetchFirstReleaseItem(
          clampedPage * clampedLimit + 1
        );
        if (topUp && topUp.tag !== excludedTag) rest.push(topUp);
        else if (topUp === null && topUpShouldExist) {
          exclusionDegraded = true;
        }
      }
      liveItems = rest;
    } else if (clampedPage > 1) {
      // Cycle 12 (BUILD-11 non-blocking 2): answer the shift check
      // from the cached page-1 entry when it carries a fresh
      // newestTag — a KV read, not a GitHub call. The live fetch
      // survives as the fallback when page 1 is not cached yet.
      const cachedTag = await cachedNewestTag();
      const newest =
        cachedTag !== null
          ? { tag: cachedTag }
          : await fetchFirstReleaseItem(1);
      if (newest && newest.tag === excludedTag) {
        liveExcludedCurrentTag = true;
        const rest = liveItems.slice(1);
        if (rest.length < clampedLimit) {
          const topUp = await fetchFirstReleaseItem(
            clampedPage * clampedLimit + 1
          );
          if (topUp && topUp.tag !== excludedTag) rest.push(topUp);
          else if (topUp === null && topUpShouldExist) {
            exclusionDegraded = true;
          }
        }
        liveItems = rest;
      } else if (newest === null) {
        // The newest release must exist (this page is non-empty) —
        // a null here is a failed check, so the shift may have been
        // missed: serve the page, but do not cache it.
        exclusionDegraded = true;
      }
    }
  }

  if (liveItems !== null) {
    // 3) Store in KV: fresh for 5 minutes, kept for 7 days so the
    // stale fallback below survives a GitHub outage (fail-open on
    // KV errors). A degraded page (see above) is NOT stored: the
    // next request re-fetches live instead of serving a known-short
    // page for 5 minutes.
    if (!exclusionDegraded && kv && typeof kv.put === 'function') {
      try {
        await kv.put(
          releasesCacheKey(repo, clampedLimit, clampedPage, excludedTag),
          JSON.stringify({
            fetchedAt: fetchedAtMs,
            items: liveItems,
            fetchError: liveFetchError,
            totalReleases: liveTotal,
            excludedCurrentTag: liveExcludedCurrentTag,
            // Cycle 12 (BUILD-11 non-blocking 2): the newest tag, so
            // a later page's shift check can read it from this
            // cached page-1 entry instead of a live GitHub call.
            // Undefined on other pages (JSON drops the key).
            newestTag: liveNewestTag ?? undefined,
            // A support fetch may have hit the rate limit even when
            // the main page answered; remember it (already capped)
            // so the next refresh backs off instead of hammering.
            retryAfterUntil,
            backoffStoredAt: retryAfterUntil ? fetchedAtMs : undefined,
          }),
          { expirationTtl: RELEASES_CACHE_STORAGE_TTL_SECONDS }
        );
      } catch {
        // Ignore KV write errors.
      }
    }
    return toResult(
      liveItems,
      fetchedAtMs,
      'live',
      liveFetchError,
      liveTotal,
      liveExcludedCurrentTag
    );
  }

  // 4) Total failure: serve the previous list as stale-cache with
  // its real fetchedAt, and store the backoff (rate-limit headers
  // when GitHub sent them, else the 5-minute default — always
  // capped by rateLimitInfo) so the next calls do not re-hammer
  // GitHub. With no previous list, an empty failure entry carrying
  // the backoff is stored for the same reason; it is never served
  // as a fresh healthy cache (step 1 checks fetchError).
  if (!retryAfterUntil) {
    retryAfterUntil = Date.now() + RATE_LIMIT_DEFAULT_BACKOFF_MS;
  }
  // Anchor the cap at fetchedAtMs, not at the (later) moment
  // rateLimitInfo ran: otherwise a fetch crossing a millisecond
  // boundary stores fetchedAt + cap + 1ms and the stored backoff
  // exceeds the documented 15-minute maximum.
  retryAfterUntil = Math.min(
    retryAfterUntil,
    fetchedAtMs + RATE_LIMIT_MAX_BACKOFF_MS
  );
  if (kv && typeof kv.put === 'function') {
    try {
      await kv.put(
        releasesCacheKey(repo, clampedLimit, clampedPage, excludedTag),
        JSON.stringify(
          previous && !previous.fetchError
            ? { ...previous, retryAfterUntil, backoffStoredAt: Date.now() }
            : {
                fetchedAt: fetchedAtMs,
                items: [],
                fetchError: true,
                totalReleases: null,
                excludedCurrentTag: false,
                retryAfterUntil,
                backoffStoredAt: Date.now(),
              }
        ),
        { expirationTtl: RELEASES_CACHE_STORAGE_TTL_SECONDS }
      );
    } catch {
      // Ignore KV write errors.
    }
  }
  if (previous && !previous.fetchError) {
    return toResult(
      previous.items,
      previous.fetchedAt,
      previous.items.length > 0 ? 'stale-cache' : 'empty',
      true,
      previous.totalReleases ?? null,
      previous.excludedCurrentTag ?? false
    );
  }

  return toResult([], fetchedAtMs, 'empty', true);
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

  // Absence only: apps whose fetch FAILED are not "without a release" —
  // GitHub could not be asked about them at all (cycle 7, backlog 259).
  const noRelease = snapshot.items.filter(
    (i) => !i.hasRelease && !i.fetchError
  );
  if (noRelease.length > 0) {
    lines.push(
      `تطبيقات ليس لها إصدار منشور بعد: ${noRelease.map((i) => i.name).join('، ')}.`
    );
  }
  // Only a real fetch failure earns this note — and it names the apps,
  // so the model never blames the apps that simply have no release.
  const failed = snapshot.items.filter((i) => i.fetchError);
  if (snapshot.partialFailure && failed.length > 0) {
    lines.push(
      `ملاحظة: تعذّر جلب بيانات إصدارات ${failed.map((i) => i.name).join('، ')} من GitHub في هذه اللحظة، فاعتمد فقط على ما هو مذكور أعلاه ولا تخمّن ما ينقص.`
    );
  } else if (snapshot.partialFailure) {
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
    // Cycle 8, (ح4) 335: GitHub download count for the APK asset.
    'تنزيلات APK':
      item.apkDownloadCount != null ? item.apkDownloadCount : 'غير متوفر',
    'رابط التحديث التفاضلي': item.deltaUrl ?? 'غير مرفق',
    'حجم التحديث التفاضلي':
      formatSizeBytes(item.deltaSizeBytes) ?? 'غير مرفق',
    'نسخة ويب': item.webUrl ?? 'لا توجد',
    'فتح من الموقع': item.androidScheme ? 'نعم (على أندرويد)' : 'لا',
  }));
  return JSON.stringify(rows);
}
