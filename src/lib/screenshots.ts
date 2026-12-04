// Screenshot ordering (cycle 11, backlog 405): when screenshots
// arrive (backlog 257), they render usefulness-first — setup, then
// action, then result — with a short Arabic caption each. The order
// lives in the data (AppScreenshot.order), not in the catalog's
// insertion order, so an app can list its shots in any order and the
// page still shows the most useful three first (Play/ASO evidence:
// the first three screenshots are what ~90% of visitors ever see).
// Pure function, unit-tested with fixtures in tests/screenshots.test.ts.

import type { AppScreenshot } from '../types/app';

// Stable ascending sort by `order`: equal orders keep their catalog
// order (Array.prototype.sort is stable), and the input array is
// never mutated — the detail page passes app.screenshots straight in.
export function sortScreenshots(
  screenshots: AppScreenshot[]
): AppScreenshot[] {
  return [...screenshots].sort((a, b) => a.order - b.order);
}
