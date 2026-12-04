// Previous releases (GET /api/releases?repo=) — the collapsed
// «إصدارات سابقة» section on the detail page (cycle 7, backlog 258).
// On the static GitHub Pages copy there is no Functions endpoint, so
// any failure returns null and the caller shows a retry instead of an
// empty section. The latest release is excluded: it already has its
// own section above, and this list is the OLDER versions.
//
// Cycle 9, (ح5) 398: real pagination — `page` is 1-based (default 1)
// and is passed to GitHub as `page=` alongside `per_page=limit`. The
// cycle-8 client re-fetched limit 30 and REPLACED the list, so the
// «عرض المزيد» button looped forever for repos with > 30 releases;
// callers now APPEND each new page (see AppDetailPage).

import type { ServerLatestApp } from './latest';

export interface PreviousReleasesResponse {
  releases: ServerLatestApp[];
  fetchError: boolean;
  // Cycle 8, (ح4) 329: true when the server returned a full page
  // (releases.length >= limit) — older releases may exist beyond it.
  // Cycle 10, R6: the server now derives it from the exact total
  // when known, so a full last page (total an exact multiple of the
  // limit) no longer claims more pages exist; the heuristic survives
  // only when the total is null.
  hasMore: boolean;
  limit: number;
  // Cycle 9, (ح5) 398/408: the page just fetched (echoed by the
  // server), and the repo's exact total release count when GitHub's
  // Link header supplied it — null when it could not be determined.
  page: number;
  totalReleases: number | null;
  // Cycle 10, 454: true when any fetched page actually contained the
  // current (latest) tag — the server's total counts it, but this
  // list excludes it, so the display total is totalReleases − 1
  // when set. False when the latest was never in a fetched page (two
  // caches racing at publish time), so the total is shown as-is.
  excludedCurrentTag: boolean;
}

// Arabic plural for a release count: 1 «إصدار واحد», 2 «إصداران»,
// 3–10 «N إصدارات», 11+ «N إصداراً». Used for the «عُرض N» / total
// line above «إصدارات سابقة» (cycle 9, (ح5) 408).
export function formatReleaseCount(count: number): string {
  if (count <= 0) {
    return 'لا توجد إصدارات';
  }
  if (count === 1) {
    return 'إصدار واحد';
  }
  if (count === 2) {
    return 'إصداران';
  }
  if (count <= 10) {
    return `${count} إصدارات`;
  }
  return `${count} إصداراً`;
}

export async function fetchPreviousReleases(
  repo: string,
  currentTag: string | null,
  limit = 10,
  page = 1,
  signal?: AbortSignal
): Promise<PreviousReleasesResponse | null> {
  try {
    const response = await fetch(
      `/api/releases?repo=${encodeURIComponent(repo)}&limit=${encodeURIComponent(String(limit))}&page=${encodeURIComponent(String(page))}`,
      {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal,
      }
    );
    if (!response.ok) {
      return null;
    }
    const data = (await response.json()) as {
      ok?: unknown;
      fetchError?: unknown;
      hasMore?: unknown;
      limit?: unknown;
      page?: unknown;
      totalReleases?: unknown;
      releases?: unknown;
    };
    if (!data || data.ok !== true || !Array.isArray(data.releases)) {
      return null;
    }
    const releases = (data.releases as ServerLatestApp[]).filter(
      (r) => r && typeof r === 'object' && r.tag !== currentTag
    );
    return {
      releases,
      fetchError: data.fetchError === true,
      hasMore: data.hasMore === true,
      // Cycle 10, 454: the server total counts the latest release,
      // this list does not — say so when the latest was actually in
      // a fetched page, so the display can show total − 1.
      excludedCurrentTag:
        currentTag !== null &&
        Array.isArray(data.releases) &&
        (data.releases as ServerLatestApp[]).some(
          (r) => r && typeof r === 'object' && r.tag === currentTag
        ),
      limit:
        typeof data.limit === 'number' && Number.isFinite(data.limit)
          ? data.limit
          : limit,
      page:
        typeof data.page === 'number' && Number.isFinite(data.page)
          ? data.page
          : page,
      totalReleases:
        typeof data.totalReleases === 'number' &&
        Number.isFinite(data.totalReleases)
          ? data.totalReleases
          : null,
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    return null;
  }
}
