// LAUNCH-ITEM6 — official download-link verification.
//
// Every download link the platform shows must be an official GitHub
// release asset of the app's own repo. The server already picks APKs
// only from GitHub API assets, but nothing anywhere checked the URL
// before rendering it — a tampered server response, a stale KV entry,
// or a client-fallback payload could have served an off-GitHub link
// and the UI would have linked it verbatim. These pure helpers are
// the single check, used at render time (card + detail page) and
// mirrored server-side (functions/api/_lib/latest.ts — the Functions
// bundle cannot import src/, so the two copies must stay in sync;
// tests/launch-item6-links.test.ts pins them against each other).
//
// A download is:
// - 'verified'   — official URL for this repo+tag AND a 64-hex SHA-256
//                  (computed server-side from the file at that URL);
// - 'unverified' — official URL but no usable hash yet (fail-open, as
//                  designed: hashing is lazy and budget-bounded, so a
//                  missing hash must never break the download);
// - 'invalid'    — anything else: no URL, or a URL that is not the
//                  official release asset of this repo+tag. Invalid
//                  links are never rendered anywhere.

export const GITHUB_OWNER_FOLDED = 'ali-awwww';

export type DownloadVerificationStatus =
  | 'verified'
  | 'unverified'
  | 'invalid';

export interface DownloadVerification {
  status: DownloadVerificationStatus;
  /** Short machine-readable cause ('official' | 'no-hash' | 'bad-hash' | 'no-url' | 'unofficial-url'). */
  reason: string;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function isValidApkSha256(hash: string | null | undefined): boolean {
  return typeof hash === 'string' && SHA256_HEX.test(hash);
}

/**
 * Parse a URL and return its decoded path segments, or null when the
 * URL is unparseable, not https, or carries a query/fragment (official
 * release asset URLs never have either).
 */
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
  const [owner, urlRepo, releases, download, urlTag, file] = segments as [
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  return (
    owner.toLowerCase() === GITHUB_OWNER_FOLDED &&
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
  const [owner, urlRepo, releases, tagWord, urlTag] = segments as [
    string,
    string,
    string,
    string,
    string,
  ];
  return (
    owner.toLowerCase() === GITHUB_OWNER_FOLDED &&
    urlRepo === repo &&
    releases === 'releases' &&
    tagWord === 'tag' &&
    urlTag === tag
  );
}

export function isOfficialWebUrl(
  repo: string,
  url: string | null | undefined
): boolean {
  if (typeof url !== 'string' || url.length === 0) {
    return false;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') {
    return false;
  }
  if (parsed.hostname !== 'ali-awwww.github.io') {
    return false;
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    return false;
  }
  const segments = parsed.pathname
    .split('/')
    .filter((s) => s.length > 0);
  return segments.length === 1 && segments[0] === repo;
}

export function verifyDownload(input: {
  repo: string;
  tag: string | null;
  apkUrl: string | null | undefined;
  apkSha256: string | null | undefined;
}): DownloadVerification {
  if (!input.apkUrl) {
    return { status: 'invalid', reason: 'no-url' };
  }
  if (!input.tag || !isOfficialApkUrl(input.repo, input.tag, input.apkUrl)) {
    return { status: 'invalid', reason: 'unofficial-url' };
  }
  if (!input.apkSha256) {
    return { status: 'unverified', reason: 'no-hash' };
  }
  if (!isValidApkSha256(input.apkSha256)) {
    return { status: 'unverified', reason: 'bad-hash' };
  }
  return { status: 'verified', reason: 'official' };
}
