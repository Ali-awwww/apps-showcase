// Cycle 8 — HomePage wiring pins (items 330 + 333): the error banner
// and the sort control are component wiring, not pure functions, so
// these tests pin the source the way tests/chatbot-minimise.test.ts
// pins the chatbot geometry — if the wiring regresses, the pin fails.
import { readFileSync } from 'node:fs';

const SOURCE = readFileSync(
  new URL('../src/pages/HomePage.tsx', import.meta.url),
  'utf8'
);

describe('error banner in the reserved row (item 330)', () => {
  test('exactly one alert, and it is the compact one inside the reserved row', () => {
    // The old standalone banner (flex-col, px-5 py-4, two-line text
    // block) must be gone: it rendered below the reserved row and
    // shoved the grid down on any fetch failure.
    expect(
      SOURCE.includes(
        'flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-4'
      )
    ).toBe(false);
    const alerts = SOURCE.split('role="alert"');
    expect(alerts.length - 1).toBe(1);
    // The compact banner: single line, truncated message, retry button.
    expect(SOURCE.includes('hasAnyError ? (')).toBe(true);
    expect(SOURCE.includes('truncate min-w-0 flex-1')).toBe(true);
    expect(SOURCE.includes('إعادة المحاولة')).toBe(true);
  });

  test('the error branch sits after the loading branch inside the reserved wrapper', () => {
    const wrapperAt = SOURCE.indexOf('min-h-[66px]');
    // Search from the wrapper onward: the header stats above also use
    // `isAnyLoading ? (` for the count placeholder.
    const loadingAt = SOURCE.indexOf('isAnyLoading ? (', wrapperAt);
    const errorAt = SOURCE.indexOf('hasAnyError ? (', wrapperAt);
    expect(wrapperAt).toBeGreaterThan(-1);
    expect(loadingAt).toBeGreaterThan(wrapperAt);
    expect(errorAt).toBeGreaterThan(loadingAt);
  });
});

describe('sort control (item 333)', () => {
  test('a labelled select with the four modes, newest first by default', () => {
    expect(SOURCE.includes('id="home-sort"')).toBe(true);
    expect(SOURCE.includes('aria-label="ترتيب التطبيقات"')).toBe(true);
    expect(SOURCE.includes("useState<HomeSortMode>('newest')")).toBe(true);
    // The option labels live in src/lib/appSort.ts (HOME_SORT_MODES);
    // the page renders them via {HOME_SORT_MODES.map(...)}.
    const sortSource = readFileSync(
      new URL('../src/lib/appSort.ts', import.meta.url),
      'utf8'
    );
    expect(sortSource.includes("label: 'الأحدث أولاً'")).toBe(true);
    expect(sortSource.includes("label: 'الاسم (أبجدي)'")).toBe(true);
    expect(sortSource.includes("label: 'الحجم (الأكبر أولاً)'")).toBe(true);
    // Cycle 9, (ح5) 400: «الأكثر تنزيلاً» is the fourth mode now.
    expect(sortSource.includes("label: 'الأكثر تنزيلاً'")).toBe(true);
    expect(sortSource.includes("value: 'downloads'")).toBe(true);
    expect(SOURCE.includes('HOME_SORT_MODES.map')).toBe(true);
    // The sort feeds the same filtered list the grid renders.
    expect(SOURCE.includes('sortHomeApps(sortable, sortMode)')).toBe(true);
    // …and the download count feeds the sortable entry (400).
    expect(SOURCE.includes('apkDownloadCount:')).toBe(true);
  });

  test('search relevance outranks the sort mode (item 406)', () => {
    expect(SOURCE.includes('rankAppSearch(')).toBe(true);
  });

  test('resetting the filters also resets the sort to newest', () => {
    expect(SOURCE.includes("setSortMode('newest')")).toBe(true);
  });
});
