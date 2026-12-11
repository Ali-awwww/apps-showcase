import { GITHUB_OWNER } from '../data/apps';
import {
  isOfficialApkUrl,
  isOfficialDeltaUrl,
  isOfficialReleasePageUrl,
} from '../lib/downloadVerify';
import {
  AppDefinition,
  GitHubReleaseRaw,
  ParsedRelease,
  ReleasesMap,
  RepoReleaseState,
} from '../types/app';

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

export function formatArabicDate(isoDate: string): string {
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }

  const datePart = new Intl.DateTimeFormat('ar-u-nu-latn', {
    timeZone: 'Asia/Damascus',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(date);
  const timePart = new Intl.DateTimeFormat('ar-u-nu-latn', {
    timeZone: 'Asia/Damascus',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  return `${datePart}، ${timePart}`;
}

export function isWithinLastSevenDays(isoDate: string): boolean {
  const publishedMs = new Date(isoDate).getTime();
  if (Number.isNaN(publishedMs)) {
    return false;
  }

  const diff = Date.now() - publishedMs;
  return diff >= -86_400_000 && diff <= SEVEN_DAYS_MS;
}

export function formatFileSize(bytes: number | null): string | null {
  if (!bytes || bytes <= 0) {
    return null;
  }
  // D2 fix (cycle 3 fix round): GB branch (was "1024.0 MB" for >= 1 GiB),
  // and sub-KB values round up to "1 KB" (was "0 KB" for 1 byte).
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

// Cycle 30, backlog 280: the Wi-Fi size warning. An APK strictly ABOVE
// 50 MiB warns the visitor to download over Wi-Fi (Play Store reviews:
// users are angry at size misdirection — the item's example is an
// 87.69 MB file). Exactly 50 MiB does NOT warn («فوق ~50 MB»). No LIVE
// APK can trigger this today (largest live: Vibe, 24,983,406 B ≈
// 23.8 MB) — the leg is unit-test-proven only, see
// tests/detail-web-qr-copy-size.test.ts and review/BUILD-30.md.
export const LARGE_APK_WARNING_BYTES = 50 * 1024 * 1024;

export function isLargeApkDownload(bytes: number | null): boolean {
  return typeof bytes === 'number' && bytes > LARGE_APK_WARNING_BYTES;
}

// Cycle 41 + this cycle: 3-tier APK preference — (1) an asset whose
// name contains `arm64-v8a` and ends `.apk`, (2) an asset whose name
// is exactly `app-release.apk` (case-insensitive), (3) the first
// `.apk`. GitHub's asset order is upload order, not a contract, so
// "first .apk" alone could pick armeabi-v7a: phone-agent v1.0.36
// ships no arm64 asset and lists app-release-armeabi-v7a.apk FIRST,
// while its release notes say app-release.apk is the right file for
// an arm64 phone — tier 2 is what picks it. Single-APK releases are
// unaffected, and the server (functions/api/_lib/latest.ts
// parseReleaseRaw) applies the same 3-tier rule, so the two sites
// can never disagree.
// Exported for tests (cycle 41): the arm64 rule is unit-proven in
// tests/arm64-apk-pick.test.ts.
// LAUNCH-ITEM6: when `repo` is given, a picked asset URL that is not
// the official release asset of that repo+tag is dropped to null —
// the same rule the server applies in parseReleaseRaw, so the two
// parse sites can never disagree about which links are servable.
// Without `repo` (legacy unit-test call shape) no validation is
// possible and the payload is returned as before; production callers
// (fetchRepoLatestRelease) always pass the repo.
export function parseReleasePayload(
  raw: GitHubReleaseRaw,
  repo?: string
): ParsedRelease {
  const assets = Array.isArray(raw.assets) ? raw.assets : [];
  const apkAsset =
    assets.find(
      (asset) =>
        typeof asset.name === 'string' &&
        asset.name.toLowerCase().includes('arm64-v8a') &&
        asset.name.toLowerCase().endsWith('.apk') &&
        typeof asset.browser_download_url === 'string'
    ) ??
    assets.find(
      (asset) =>
        typeof asset.name === 'string' &&
        asset.name.toLowerCase() === 'app-release.apk' &&
        typeof asset.browser_download_url === 'string'
    ) ??
    assets.find(
      (asset) =>
        typeof asset.name === 'string' &&
        asset.name.toLowerCase().endsWith('.apk') &&
        typeof asset.browser_download_url === 'string'
    ) ?? null;
  // Client-side fallback, same pattern as the APK pick above: the
  // first asset ending in `.delta` (the xdelta3 binaries shipped
  // alongside carry no `.delta` suffix, so they are never picked).
  const deltaAsset =
    assets.find(
      (asset) =>
        typeof asset.name === 'string' &&
        asset.name.toLowerCase().endsWith('.delta') &&
        typeof asset.browser_download_url === 'string'
    ) ?? null;

  // LAUNCH-ITEM6: validate the picked URLs when the repo is known
  // (see the note on the function signature above).
  const tag = raw.tag_name || '';
  const apkUrl =
    apkAsset && repo && tag
      ? isOfficialApkUrl(repo, tag, apkAsset.browser_download_url)
        ? apkAsset.browser_download_url
        : null
      : apkAsset
        ? apkAsset.browser_download_url
        : null;
  const deltaUrl =
    deltaAsset && repo && tag
      ? isOfficialDeltaUrl(repo, tag, deltaAsset.browser_download_url)
        ? deltaAsset.browser_download_url
        : null
      : deltaAsset
        ? deltaAsset.browser_download_url
        : null;
  const htmlUrl =
    repo && tag && typeof raw.html_url === 'string' && raw.html_url !== ''
      ? isOfficialReleasePageUrl(repo, tag, raw.html_url)
        ? raw.html_url
        : ''
      : raw.html_url || '';

  return {
    tagName: raw.tag_name || '',
    publishedAt: raw.published_at || '',
    formattedDate: raw.published_at ? formatArabicDate(raw.published_at) : '',
    body: typeof raw.body === 'string' ? raw.body.trim() : '',
    htmlUrl,
    apkUrl,
    apkName: apkUrl ? apkAsset?.name ?? null : null,
    apkSizeBytes:
      apkUrl && apkAsset && typeof apkAsset.size === 'number'
        ? apkAsset.size
        : null,
    apkDownloadCount:
      apkUrl && apkAsset && typeof apkAsset.download_count === 'number'
        ? apkAsset.download_count
        : null,
    // SECFIX-1 FIX-5: the client-side GitHub fallback cannot hash the
    // APK — only /api/latest carries apkSha256. Null here, never a
    // placeholder.
    apkSha256: null,
    // LAUNCH-ITEM6: no hash in this path, so never verified.
    downloadVerified: false,
    deltaUrl,
    deltaName: deltaUrl ? deltaAsset?.name ?? null : null,
    deltaSizeBytes:
      deltaUrl && deltaAsset && typeof deltaAsset.size === 'number'
        ? deltaAsset.size
        : null,
    isNew: raw.published_at ? isWithinLastSevenDays(raw.published_at) : false,
  };
}

export async function fetchRepoLatestRelease(
  repo: string,
  signal?: AbortSignal
): Promise<RepoReleaseState> {
  const endpoint = `https://api.github.com/repos/${GITHUB_OWNER}/${encodeURIComponent(
    repo
  )}/releases/latest`;

  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/vnd.github+json',
      },
      signal,
    });

    if (response.status === 404) {
      return {
        status: 'not_found',
        release: null,
        errorReason: null,
        errorMessage: null,
      };
    }

    if (response.status === 403 || response.status === 429) {
      return {
        status: 'error',
        release: null,
        errorReason: 'rate_limit',
        errorMessage:
          'تم تجاوز حد الطلبات المسموح به من GitHub API مؤقتاً. يرجى المحاولة بعد قليل.',
      };
    }

    if (!response.ok) {
      return {
        status: 'error',
        release: null,
        errorReason: 'unknown',
        errorMessage: `تعذر جلب بيانات الإصدار من GitHub (رمز الاستجابة: ${response.status}).`,
      };
    }

    const data = (await response.json()) as GitHubReleaseRaw;
    return {
      status: 'ready',
      release: parseReleasePayload(data, repo),
      errorReason: null,
      errorMessage: null,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }

    return {
      status: 'error',
      release: null,
      errorReason: 'network',
      errorMessage:
        'تعذر الاتصال بـ GitHub. تحقق من اتصال الإنترنت ثم أعد المحاولة.',
    };
  }
}

export function createInitialLoadingState(apps: AppDefinition[]): ReleasesMap {
  const map: ReleasesMap = {};
  for (const app of apps) {
    map[app.repo] = {
      status: 'loading',
      release: null,
      errorReason: null,
      errorMessage: null,
    };
  }
  return map;
}

export async function fetchAllRepoReleases(
  apps: AppDefinition[],
  signal?: AbortSignal
): Promise<ReleasesMap> {
  const entries = await Promise.all(
    apps.map(async (app) => {
      const state = await fetchRepoLatestRelease(app.repo, signal);
      return [app.repo, state] as const;
    })
  );

  return Object.fromEntries(entries);
}
