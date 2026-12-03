// Cycle 8 — detail + What's New wiring pins (items 332, 329, 336):
// tag links, show-more for previous versions, and expandable old rows
// are component wiring, so these tests pin the source the way
// tests/chatbot-minimise.test.ts pins the chatbot geometry.
import { readFileSync } from 'node:fs';

const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);
const WHATSNEW_SOURCE = readFileSync(
  new URL('../src/pages/WhatsNewPage.tsx', import.meta.url),
  'utf8'
);

describe('release tag links to GitHub (item 332)', () => {
  test('«ما الجديد» wraps the tag in a link to its release page', () => {
    const links = WHATSNEW_SOURCE.split('href={release.htmlUrl}');
    expect(links.length - 1).toBe(1);
    expect(WHATSNEW_SOURCE.includes('title="عرض هذا الإصدار على GitHub"')).toBe(
      true
    );
  });

  test('the detail page links the tag in the header AND the notes section', () => {
    // Two spots: the header metadata line and the «ملاحظات الإصدار
    // الأخير» section header. (Previous-release rows already had their
    // own «عرض على GitHub» link since cycle 7.)
    const links = DETAIL_SOURCE.split('href={release.htmlUrl}');
    expect(links.length - 1).toBe(2);
  });
});

describe('previous versions show-more (item 329)', () => {
  test('a «عرض المزيد» control reloads with limit 30', () => {
    expect(DETAIL_SOURCE.includes('loadMorePreviousReleases')).toBe(true);
    expect(DETAIL_SOURCE.includes('عرض المزيد')).toBe(true);
    expect(
      DETAIL_SOURCE.includes(
        'fetchPreviousReleases(app.repo, release?.tagName ?? null, 30)'
      )
    ).toBe(true);
  });

  test('the rollback warning and the full-history GitHub link are shown', () => {
    expect(
      DETAIL_SOURCE.includes('قد يتطلب إزالة النسخة الحالية')
    ).toBe(true);
    expect(DETAIL_SOURCE.includes('عرض كل الإصدارات على GitHub')).toBe(true);
    expect(DETAIL_SOURCE.includes('`${githubRepoUrl}/releases`')).toBe(true);
  });
});

describe('expandable old-release rows (item 336)', () => {
  test('each row with notes has a toggle rendering its ReleaseNotes', () => {
    expect(DETAIL_SOURCE.includes('ملاحظات الإصدار')).toBe(true);
    expect(DETAIL_SOURCE.includes('aria-expanded={isExpanded}')).toBe(true);
    expect(
      DETAIL_SOURCE.includes('<ReleaseNotes body={prev.body ?? \'\'} />')
    ).toBe(true);
  });
});
