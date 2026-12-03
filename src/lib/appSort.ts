// Home-page sort (cycle 8, (ح4) 333 — backlog 320): the grid used to
// sort newest-first only, hard-coded in HomePage with no user control
// (F-Droid 2.0 sorts by last update or alphabetically — the same two
// natural choices, plus size as a third). The sort runs on the already
// filtered list, so it never changes what matches — only the order.
//
// Modes: 'newest' (default — the old behaviour, including the cached
// release dates that keep the loading order stable), 'name' (Arabic
// alphabetical), 'size' (largest APK first). Apps with no release yet
// (no date / no size) keep their relative catalog order at the end in
// every mode — nothing disappears or breaks. «الأكثر تنزيلاً» is NOT
// a mode yet: it needs per-release download counts, which (ح4) 335
// starts collecting this cycle — the mode can be added once every
// release carries a count.
import type { AppDefinition } from '../types/app';

export type HomeSortMode = 'newest' | 'name' | 'size';

export const HOME_SORT_MODES: Array<{
  value: HomeSortMode;
  label: string;
}> = [
  { value: 'newest', label: 'الأحدث أولاً' },
  { value: 'name', label: 'الاسم (أبجدي)' },
  { value: 'size', label: 'الحجم (الأكبر أولاً)' },
];

export interface SortableApp {
  app: AppDefinition;
  /** Epoch ms of the latest release, or null when unknown yet. */
  publishedMs: number | null;
  /** APK size in bytes, or null when the release has no APK. */
  apkSizeBytes: number | null;
}

// Pure sort of the home grid. Stable by construction: ties keep the
// input (catalog/filtered) order, because Array.sort is stable and the
// comparators return 0 on ties. Exported for tests.
export function sortHomeApps<T extends SortableApp>(
  apps: T[],
  mode: HomeSortMode
): T[] {
  const out = [...apps];
  if (mode === 'name') {
    out.sort((a, b) => a.app.name.localeCompare(b.app.name, 'ar'));
    return out;
  }
  if (mode === 'size') {
    out.sort((a, b) => {
      if (a.apkSizeBytes !== null && b.apkSizeBytes !== null) {
        return b.apkSizeBytes - a.apkSizeBytes;
      }
      if (a.apkSizeBytes !== null) {
        return -1;
      }
      if (b.apkSizeBytes !== null) {
        return 1;
      }
      return 0;
    });
    return out;
  }
  out.sort((a, b) => {
    if (a.publishedMs !== null && b.publishedMs !== null) {
      return b.publishedMs - a.publishedMs;
    }
    if (a.publishedMs !== null) {
      return -1;
    }
    if (b.publishedMs !== null) {
      return 1;
    }
    return 0;
  });
  return out;
}
