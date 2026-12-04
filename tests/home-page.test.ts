// Cycle 8 — HomePage wiring pins (items 330 + 333): the error banner
// and the sort control are component wiring, not pure functions, so
// these tests pin the source the way tests/chatbot-minimise.test.ts
// pins the chatbot geometry — if the wiring regresses, the pin fails.
// Cycle 10, item 459: the same treatment for the reserved row's
// count line (never blank after loading).
import { readFileSync } from 'node:fs';
import { formatSearchResultCount } from '../src/lib/appSearch';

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

describe('reserved row never blank after loading (item 459)', () => {
  test('the count line renders with no search and no filter (not gated)', () => {
    // Before 459 the loaded branch was gated on
    // `searchQuery.trim() || selectedCategory !== 'الكل'`, so with no
    // search and category «الكل» the row rendered null — 66px of pure
    // blank on a 360px phone (Ali, 2026-12-04 screenshot). The gate
    // must be gone: the loaded branch is unconditional now.
    expect(
      SOURCE.includes(
        "searchQuery.trim() || selectedCategory !== 'الكل' ? ("
      )
    ).toBe(false);
    expect(SOURCE.includes(') : null}')).toBe(false);
    // The count line still renders from the filtered list, with the
    // category suffix only when a filter is active.
    expect(
      SOURCE.includes('formatSearchResultCount(filteredApps.length)')
    ).toBe(true);
    expect(
      SOURCE.includes("` في تصنيف «${selectedCategory}»`")
    ).toBe(true);
  });

  test('branch order inside the reserved wrapper: loading, error, count', () => {
    const wrapperAt = SOURCE.indexOf('min-h-[66px]');
    expect(wrapperAt).toBeGreaterThan(-1);
    const loadingAt = SOURCE.indexOf('isAnyLoading ? (', wrapperAt);
    const errorAt = SOURCE.indexOf('hasAnyError ? (', wrapperAt);
    const countAt = SOURCE.indexOf(
      'formatSearchResultCount(filteredApps.length)',
      wrapperAt
    );
    expect(loadingAt).toBeGreaterThan(wrapperAt);
    expect(errorAt).toBeGreaterThan(loadingAt);
    expect(countAt).toBeGreaterThan(errorAt);
    // The count branch is the final else of the reserved row — no
    // fourth branch before the section closes (the grid's own ternary
    // lives in the next section, after </section>).
    const sectionClose = SOURCE.indexOf('</section>', countAt);
    const rowTail = SOURCE.slice(countAt, sectionClose);
    expect(rowTail.includes('? (')).toBe(false);
    expect(rowTail.includes(') : null}')).toBe(false);
  });

  test('loading state still shows the banner (not the count line)', () => {
    expect(
      SOURCE.includes('جاري جلب أحدث الإصدارات وملفات README مباشرة من GitHub...')
    ).toBe(true);
    const wrapperAt = SOURCE.indexOf('min-h-[66px]');
    const bannerAt = SOURCE.indexOf('جاري جلب أحدث الإصدارات', wrapperAt);
    const countAt = SOURCE.indexOf(
      'formatSearchResultCount(filteredApps.length)',
      wrapperAt
    );
    expect(bannerAt).toBeGreaterThan(wrapperAt);
    expect(bannerAt).toBeLessThan(countAt);
  });

  test('empty state reads «لا توجد نتائج مطابقة» from the same count line', () => {
    // formatSearchResultCount(0) is what the row shows when the filter
    // matches nothing — the grid below shows its own empty card, and
    // the row keeps its height instead of collapsing to blank.
    expect(formatSearchResultCount(0)).toBe('لا توجد نتائج مطابقة');
    expect(formatSearchResultCount(9)).toBe('9 نتائج');
  });

  test('the min-height reservation is preserved (grid never jumps)', () => {
    // Deleting the reservation would bring back the ~64px jump once
    // per visit (cycle 7, QA M4a follow-up c) — the fix fills the row,
    // it does not remove it.
    const matches = SOURCE.split(
      'min-h-[66px] min-[500px]:min-h-[46px]'
    );
    expect(matches.length - 1).toBe(1);
    expect(SOURCE.includes('flex items-center')).toBe(true);
  });

  test('cycle 11: the min-height switch sits at 500px, with ≥20px of banner-text margin in every font', () => {
    // The old 455px breakpoint left a 0.5px margin in the webfont
    // (362.5px text in 363px of inner width) and MINUS 22.1px in the
    // Noto Sans Arabic fallback (385.1px) — the banner wrapped at
    // 455px whenever the webfont had not loaded, while min-height
    // had already dropped to 46px. Non-text width is 92px (main
    // px-4 32 + banner px-4 32 + icon 16 + gap-3 12), so the text
    // available at breakpoint B is B − 92. At 500px: 408px of text
    // room — 45.5px of margin in IBM Plex Sans Arabic (362.5px) and
    // 22.9px in the Noto Sans Arabic fallback (385.1px), i.e. ≥20px
    // in every font the page actually renders in. The breakpoint is
    // read from the source (not hard-coded here) so a silent move
    // breaks this test.
    const m = SOURCE.match(/min-\[(\d+)px\]:min-h-\[46px\]/);
    expect(m).not.toBeNull();
    const breakpoint = Number(m![1]);
    expect(breakpoint).toBe(500);
    const innerWidth = breakpoint - 92;
    expect(innerWidth - 362.5).toBeGreaterThanOrEqual(20);
    expect(innerWidth - 385.1).toBeGreaterThanOrEqual(20);
    // The old breakpoint must be gone from the live class (it may
    // still be mentioned in the comment as history). NOTE: the string
    // is built by concatenation, not written as one literal — Tailwind
    // scans test files (comments included) too, and a literal old
    // breakpoint class here would keep generating its dead rule in
    // the bundle.
    const oldBreakpoint = 'min-[' + '455px]:min-h-[46px]';
    expect(SOURCE.includes(oldBreakpoint)).toBe(false);
  });
});
