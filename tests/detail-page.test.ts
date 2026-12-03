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
const FOOTER_SOURCE = readFileSync(
  new URL('../src/components/Footer.tsx', import.meta.url),
  'utf8'
);
const INDEX_SOURCE = readFileSync(
  new URL('../index.html', import.meta.url),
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

describe('previous versions show-more (item 329, real pagination in cycle 9 — item 398)', () => {
  test('a «عرض المزيد» control fetches the NEXT page and APPENDS it (never replaces, never jumps to 30)', () => {
    expect(DETAIL_SOURCE.includes('loadMorePreviousReleases')).toBe(true);
    expect(DETAIL_SOURCE.includes('عرض المزيد')).toBe(true);
    // Next page, same limit — the cycle-8 jump to limit 30 is gone:
    // it re-fetched and REPLACED the list, looping forever past 30.
    expect(DETAIL_SOURCE.includes('const nextPage = prevState.page + 1')).toBe(
      true
    );
    expect(
      DETAIL_SOURCE.includes(
        'fetchPreviousReleases(\n      app.repo,\n      release?.tagName ?? null,\n      prevState.limit,\n      nextPage\n    )'
      )
    ).toBe(true);
    expect(
      DETAIL_SOURCE.includes('releases: [...prev.releases, ...appended]')
    ).toBe(true);
    expect(
      DETAIL_SOURCE.includes(
        'fetchPreviousReleases(app.repo, release?.tagName ?? null, 30)'
      )
    ).toBe(false);
  });

  test('the rollback warning and the full-history GitHub link are shown', () => {
    expect(
      DETAIL_SOURCE.includes('قد يتطلب إزالة النسخة الحالية')
    ).toBe(true);
    expect(DETAIL_SOURCE.includes('عرض كل الإصدارات على GitHub')).toBe(true);
    expect(DETAIL_SOURCE.includes('`${githubRepoUrl}/releases`')).toBe(true);
  });

  test('cycle 9: the total count, the per-app feed link, the trust line and the security note', () => {
    // 408: the total (from GitHub's Link header) in the section
    // summary, with the loaded/total line while pages remain.
    expect(DETAIL_SOURCE.includes('formatReleaseCount(')).toBe(true);
    expect(DETAIL_SOURCE.includes('prevState.totalReleases')).toBe(true);
    expect(DETAIL_SOURCE.includes('من أصل')).toBe(true);
    // 407: per-app JSON feed link (always visible, not gated on
    // hasMore).
    expect(DETAIL_SOURCE.includes('خلاصة إصدارات هذا التطبيق (JSON)')).toBe(
      true
    );
    expect(
      DETAIL_SOURCE.includes(
        '`/api/releases?repo=${encodeURIComponent(app.repo)}`'
      )
    ).toBe(true);
    // 409: trust line + security note beside the rollback warning.
    expect(
      DETAIL_SOURCE.includes('مفتوح المصدر على GitHub — بلا إعلانات وبلا تتبّع.')
    ).toBe(true);
    expect(
      DETAIL_SOURCE.includes('قد تفتقد إصلاحات أمان لاحقة')
    ).toBe(true);
    // 399: the latest release's download count in the detail header.
    expect(DETAIL_SOURCE.includes('apkDownloadCount.toLocaleString')).toBe(
      true
    );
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

describe('cycle 9 — WhatsNew split, feeds, meta tags, sitemap (items 402/403/404/407)', () => {
  test('«ما الجديد» splits isNew first under «جديد هذا الأسبوع» (item 402)', () => {
    expect(WHATSNEW_SOURCE.includes('جديد هذا الأسبوع')).toBe(true);
    expect(WHATSNEW_SOURCE.includes('الإصدارات الأقدم')).toBe(true);
    expect(WHATSNEW_SOURCE.includes('newApps')).toBe(true);
    expect(WHATSNEW_SOURCE.includes('olderApps')).toBe(true);
    // The two groups share one card renderer — no duplicated markup.
    expect(WHATSNEW_SOURCE.includes('renderEntries')).toBe(true);
    // The old single flat list is gone.
    expect(WHATSNEW_SOURCE.includes('{releasedApps.map(')).toBe(false);
  });

  test('the footer links the general releases feed (items 404/407)', () => {
    expect(FOOTER_SOURCE.includes('خلاصة الإصدارات (JSON)')).toBe(true);
    expect(FOOTER_SOURCE.includes('href="/api/latest"')).toBe(true);
  });

  test('the remaining meta tags are present (item 403)', () => {
    expect(INDEX_SOURCE.includes('og:image:alt')).toBe(true);
    expect(INDEX_SOURCE.includes('og:locale')).toBe(true);
    expect(INDEX_SOURCE.includes('content="ar_AR"')).toBe(true);
    expect(INDEX_SOURCE.includes('twitter:title')).toBe(true);
    expect(INDEX_SOURCE.includes('twitter:description')).toBe(true);
  });

  test('sitemap.xml + robots.txt exist in public/ (item 404)', () => {
    const sitemap = readFileSync(
      new URL('../public/sitemap.xml', import.meta.url),
      'utf8'
    );
    const robots = readFileSync(
      new URL('../public/robots.txt', import.meta.url),
      'utf8'
    );
    expect(sitemap.includes('https://apps-showcase.pages.dev/')).toBe(true);
    expect(sitemap.includes('#/new')).toBe(true);
    // All nine apps, by route slug (leading dashes stripped).
    for (const slug of [
      'muslim-assistant',
      'phone-agent',
      'abu-jrin-market',
      'Vibe-coding',
      'AW',
      'adhan-reminder',
      'sadiq-al-muslim',
      'sibaq-al-maalumat',
      'crash-diagnoser',
    ]) {
      expect(sitemap.includes(`#/app/${slug}`)).toBe(true);
    }
    expect(robots.includes('User-agent: *')).toBe(true);
    expect(
      robots.includes('Sitemap: https://apps-showcase.pages.dev/sitemap.xml')
    ).toBe(true);
  });
});
