// Cycle 31 — backlog item 548: the detail page printed the absence
// notice as the app's description whenever a README existed without
// a description paragraph (`description: string | null` in
// src/services/readme.ts — null when no meaningful paragraph is
// found). Like AppCard (item 298), which returns null with no
// summary, the detail page must hide the description instead.
// The two other occurrences (features + install fallbacks) are
// provably unreachable behind the showFeaturesSection /
// showInstallSection guards, so they stay untouched — pinned here.
import { readFileSync } from 'node:fs';

const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);

describe('cycle 31 — 548 (detail description never prints the absence notice)', () => {
  test('the live fallback is gone: no `{readme.description || ...}`', () => {
    expect(
      DETAIL_SOURCE.includes("{readme.description || 'غير مذكور في README'}")
    ).toBe(false);
  });

  test('the description paragraph renders only when a description exists', () => {
    // The paragraph's own gate — not a fallback string.
    expect(
      DETAIL_SOURCE.includes('{hasReadme && readme.description && (')
    ).toBe(true);
    expect(DETAIL_SOURCE.includes('{readme.description}')).toBe(true);
  });

  test('the whole «الوصف» block hides when ready with no description (no dangling heading)', () => {
    // Mirrors showFeaturesSection / showInstallSection: the block
    // renders while loading / on error / when there is no README
    // (those branches keep their own messages) or when the README
    // actually has a description — never as an empty heading.
    expect(DETAIL_SOURCE.includes('const showDescriptionSection =')).toBe(
      true
    );
    expect(
      DETAIL_SOURCE.includes(
        "readmeState.status !== 'ready' || Boolean(readme?.description)"
      )
    ).toBe(true);
    expect(DETAIL_SOURCE.includes('{showDescriptionSection && (')).toBe(true);
  });

  test('loading / error / not_found description messages are untouched', () => {
    expect(
      DETAIL_SOURCE.includes('جاري جلب الوصف من ملف README.md...')
    ).toBe(true);
    expect(
      DETAIL_SOURCE.includes(
        'تعذر جلب وصف التطبيق من ملف README على GitHub.'
      )
    ).toBe(true);
    expect(
      DETAIL_SOURCE.includes(
        'قريباً — لا يوجد ملف README منشور في المستودع بعد.'
      )
    ).toBe(true);
  });

  test('the two dead fallbacks (features + install) are untouched behind their guards', () => {
    // The phrase now occurs exactly 3 times in the file: once in
    // the pre-existing :191 comment about hiding empty sections,
    // and twice in the unreachable features/install fallbacks.
    // (At base it was 4 — the live description fallback is gone.)
    expect(DETAIL_SOURCE.split('غير مذكور في README').length - 1).toBe(3);
    // The guards that make those two unreachable are unchanged.
    expect(
      DETAIL_SOURCE.includes(
        "readmeState.status !== 'ready' || (readme?.features.length ?? 0) > 0"
      )
    ).toBe(true);
    expect(
      DETAIL_SOURCE.includes(
        "readmeState.status !== 'ready' || Boolean(readme?.installUsageMarkdown)"
      )
    ).toBe(true);
    // And the fallbacks themselves still sit inside their ternaries.
    expect(DETAIL_SOURCE.includes('readme.features.length > 0 ? (')).toBe(
      true
    );
    expect(DETAIL_SOURCE.includes('readme.installUsageMarkdown ? (')).toBe(
      true
    );
  });
});
