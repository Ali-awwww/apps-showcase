// Home-page sort (cycle 8, (ح4) 333 — backlog 320): the grid used to
// sort newest-first only, hard-coded in HomePage with no user control
// (F-Droid 2.0 sorts by last update or alphabetically — the same two
// natural choices, plus size as a third). The sort runs on the already
// filtered list, so it never changes what matches — only the order.
//
// Modes: 'newest' (default — the old behaviour, including the cached
// release dates that keep the loading order stable), 'name' (Arabic
// alphabetical), 'size' (largest APK first), 'downloads' (cycle 9,
// (ح5) 400 — most-downloaded first, from ServerLatestApp.
// apkDownloadCount). Noise caveat, documented honestly: live counts
// are 2–14 downloads, so the gap between 2 and 14 is noise until the
// counts grow — the mode ranks what GitHub reports, nothing more.
// Cycle 12, 462 (RESEARCH-11 B3): the count is the LATEST release's
// APK only, so the mode is AGE-BIASED by construction — a fresh
// release resets its app's count near zero, and the ranking favours
// apps whose latest release has had time to accumulate downloads,
// not the most-downloaded apps overall. There is no honest total
// without fetching every release's history, so the mode stays as a
// latest-release ranking and the label on the detail page now says
// so («تنزيل لهذا الإصدار»); this comment is the honest limit,
// kept beside the comparator it qualifies.
import type { AppDefinition } from '../types/app';

export type HomeSortMode = 'newest' | 'name' | 'size' | 'downloads';

export const HOME_SORT_MODES: Array<{
  value: HomeSortMode;
  label: string;
}> = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'name', label: 'الاسم (أبجدي)' },
  { value: 'size', label: 'الحجم (الأكبر أولاً)' },
  { value: 'downloads', label: 'الأكثر تنزيلاً' },
];

export interface SortableApp {
  app: AppDefinition;
  /** Epoch ms of the latest release, or null when unknown yet. */
  publishedMs: number | null;
  /** APK size in bytes, or null when the release has no APK. */
  apkSizeBytes: number | null;
  /** GitHub download count of the latest APK, or null when unknown. */
  apkDownloadCount?: number | null;
}

// Pure sort of the home grid. Stable by construction: ties keep the
// input (catalog/filtered) order, because Array.sort is stable and the
// comparators return 0 on ties. Exported for tests.
//
// Cycle 9, D3/D4 (defensive — no live caller passes these today:
// HomePage builds every field with `?? null`): a non-array input
// returns [] instead of throwing; `undefined` fields (not just `null`)
// sink to the end instead of producing a NaN comparator that silently
// keeps input order; a `null` app name sorts as '' instead of
// crashing localeCompare. All comparisons use `!= null` (loose) for
// exactly that reason.
export function sortHomeApps<T extends SortableApp>(
  apps: T[],
  mode: HomeSortMode
): T[] {
  if (!Array.isArray(apps)) {
    return [];
  }
  const out = [...apps];
  if (mode === 'name') {
    out.sort((a, b) =>
      (a.app?.name ?? '').localeCompare(b.app?.name ?? '', 'ar')
    );
    return out;
  }
  if (mode === 'size') {
    out.sort((a, b) => {
      if (a.apkSizeBytes != null && b.apkSizeBytes != null) {
        return b.apkSizeBytes - a.apkSizeBytes;
      }
      if (a.apkSizeBytes != null) {
        return -1;
      }
      if (b.apkSizeBytes != null) {
        return 1;
      }
      return 0;
    });
    return out;
  }
  if (mode === 'downloads') {
    // Cycle 12, 462: ranks the LATEST release's download count only
    // (see the header comment) — age-biased by construction, not a
    // lifetime-popularity ranking. Kept, documented, not silently
    // presented as popularity.
    out.sort((a, b) => {
      if (a.apkDownloadCount != null && b.apkDownloadCount != null) {
        return b.apkDownloadCount - a.apkDownloadCount;
      }
      if (a.apkDownloadCount != null) {
        return -1;
      }
      if (b.apkDownloadCount != null) {
        return 1;
      }
      return 0;
    });
    return out;
  }
  out.sort((a, b) => {
    if (a.publishedMs != null && b.publishedMs != null) {
      return b.publishedMs - a.publishedMs;
    }
    if (a.publishedMs != null) {
      return -1;
    }
    if (b.publishedMs != null) {
      return 1;
    }
    return 0;
  });
  return out;
}
