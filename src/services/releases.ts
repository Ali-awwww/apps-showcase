// Previous releases (GET /api/releases?repo=) — the collapsed
// «إصدارات سابقة» section on the detail page (cycle 7, backlog 258).
// On the static GitHub Pages copy there is no Functions endpoint, so
// any failure returns null and the caller shows a retry instead of an
// empty section. The latest release is excluded: it already has its
// own section above, and this list is the OLDER versions.

import type { ServerLatestApp } from './latest';

export interface PreviousReleasesResponse {
  releases: ServerLatestApp[];
  fetchError: boolean;
}

export async function fetchPreviousReleases(
  repo: string,
  currentTag: string | null,
  signal?: AbortSignal
): Promise<PreviousReleasesResponse | null> {
  try {
    const response = await fetch(
      `/api/releases?repo=${encodeURIComponent(repo)}`,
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
    };
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw error;
    }
    return null;
  }
}
