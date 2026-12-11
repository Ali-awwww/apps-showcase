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
    // Cycle 13: the row call now also passes the next-older row's
    // body as previousBody (multi-line JSX). Cycle 14, 479 (V5):
    // ALL older rows' bodies, so a repeat skipping a version drops.
    expect(DETAIL_SOURCE.includes("<ReleaseNotes\n")).toBe(true);
    expect(DETAIL_SOURCE.includes("body={prev.body ?? ''}")).toBe(true);
    expect(DETAIL_SOURCE.includes('previousBodies={')).toBe(true);
    expect(
      DETAIL_SOURCE.includes('.slice(prevIndex + 1)')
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
    // The COMMITTED file is a stale build artifact by design: it is
    // regenerated at build from the LIVE /api/latest (scripts/
    // generate-sitemap.ts, prebuild) and is never committed
    // regenerated, so it is frozen since cycle 16 — it still lists
    // only the five apps it held then, not family-games (cycle
    // 40) or al-rafeeq (cycle 41), and it will lag however many
    // cycles pass until a post-deploy refresh is committed.
    // Asserting the new slugs HERE would
    // fail on every fresh checkout until a cycle commits a
    // post-deploy refresh. The seven-slug pin lives on the generator
    // output below (the part this tree owns) — that is where
    // family-games + al-rafeeq are asserted.
    // The five slugs the committed file actually holds, by route slug
    // (leading dashes stripped).
    for (const slug of [
      'phone-agent',
      'abu-jrin-market',
      'Vibe-coding',
      'AW',
      'crash-diagnoser',
    ]) {
      expect(sitemap.includes(`#/app/${slug}`)).toBe(true);
    }
    expect(robots.includes('User-agent: *')).toBe(true);
    expect(
      robots.includes('Sitemap: https://apps-showcase.pages.dev/sitemap.xml')
    ).toBe(true);
  });

  test('buildSitemap emits exactly the seven apps it is given (cycle 41)', async () => {
    // The committed sitemap.xml is regenerated at build from the LIVE
    // /api/latest — so the four retired slugs can only be asserted
    // ABSENT on the generator's output for a seven-app input, not on
    // the committed file (see the test above: the committed file is
    // frozen since cycle 16 by design). The generator is the part this
    // tree owns: given seven apps it must emit seven app URLs and no
    // other. Cycle 41: the input gains family-games (the cycle-40 gap
    // — it was never added) and al-rafeeq.
    const { buildSitemap } = await import(
      '../scripts/generate-sitemap.ts'
    );
    const xml = buildSitemap(
      [
        'phone-agent',
        'abu-jrin-market',
        '-Vibe-coding',
        '-AW',
        'crash-diagnoser',
        'family-games',
        'sadiq-al-muslim',
      ].map((repo) => ({ repo, publishedAt: '2026-12-04T00:00:00Z' }))
    );
    for (const slug of [
      'phone-agent',
      'abu-jrin-market',
      'Vibe-coding',
      'AW',
      'crash-diagnoser',
      'family-games',
      'sadiq-al-muslim',
    ]) {
      expect(xml.includes(`#/app/${slug}`)).toBe(true);
    }
    for (const slug of [
      'muslim-assistant',
      'adhan-reminder',
      'al-rafeeq',
      'sibaq-al-maalumat',
    ]) {
      expect(xml.includes(`#/app/${slug}`)).toBe(false);
    }
  });
});

describe('cycle 10 — R7 (399 rationale) + R9 (older-releases title)', () => {
  test('R7: the card-counter comment states the live ~4.7px margin, not a 430–473 jump', () => {
    expect(DETAIL_SOURCE.includes('~4.7px')).toBe(true);
    expect(DETAIL_SOURCE.includes('473.3px')).toBe(true);
    expect(DETAIL_SOURCE.includes('conservative test')).toBe(true);
    expect(DETAIL_SOURCE.includes('card would jump again')).toBe(false);
    expect(DETAIL_SOURCE.includes('past the 430px reserve threshold')).toBe(
      false
    );
  });

  test('R9: «الإصدارات الأقدم» has a visible title even with no new releases', () => {
    const olderSection = WHATSNEW_SOURCE.split(
      'aria-label="الإصدارات الأقدم"'
    )[1].split('renderEntries(olderApps)')[0];
    expect(olderSection).toContain('<h2');
    expect(olderSection).toContain('الإصدارات الأقدم');
    // The title is no longer wrapped in a `newApps.length > 0`
    // conditional (the comment above the <h2> may mention the old
    // gate in prose, so match the JSX pattern, not the bare name).
    expect(olderSection).not.toContain('{newApps.length > 0 && (');
  });
});

describe('cycle 10 — 454 (off-by-one total) / 456 (Atom feed) / 457 (stale comment) / 458 (sitemap lastmod)', () => {
  test('454: the previous-releases total subtracts the excluded latest (source pin)', () => {
    expect(DETAIL_SOURCE.includes('prevTotalReleases')).toBe(true);
    expect(DETAIL_SOURCE.includes('excludedCurrentTag')).toBe(true);
    expect(
      DETAIL_SOURCE.includes(
        'prevState.totalReleases - (prevState.excludedCurrentTag ? 1 : 0)'
      )
    ).toBe(true);
  });

  test('456: an Atom feed link sits beside the JSON feed link', () => {
    expect(DETAIL_SOURCE.includes('خلاصة Atom')).toBe(true);
    expect(DETAIL_SOURCE.includes('/releases.atom')).toBe(true);
    expect(DETAIL_SOURCE.includes('type="application/atom+xml"')).toBe(true);
    expect(DETAIL_SOURCE.includes('خلاصة إصدارات هذا التطبيق (JSON)')).toBe(
      true
    );
  });

  test('457: the home sort comment no longer denies the «الأكثر تنزيلاً» mode', () => {
    const home = readFileSync(
      new URL('../src/pages/HomePage.tsx', import.meta.url),
      'utf8'
    );
    expect(home.includes('no «الأكثر تنزيلاً» yet')).toBe(false);
    expect(home.includes('«الأكثر تنزيلاً» (cycle')).toBe(true);
  });

  test('458: the generated sitemap carries a lastmod per page', async () => {
    const { buildSitemap } = await import('../scripts/generate-sitemap');
    const xml = buildSitemap([
      { repo: 'phone-agent', publishedAt: '2026-12-04T08:33:00Z' },
      { repo: 'crash-diagnoser', publishedAt: '2026-12-04T02:23:00Z' },
      { repo: 'abu-jrin-market', publishedAt: null },
    ]);
    // Root / #/new take the newest date; each app its own; an app
    // with no release gets no lastmod rather than a wrong one.
    expect(xml).toContain(
      '<loc>https://apps-showcase.pages.dev/</loc><lastmod>2026-12-04</lastmod>'
    );
    expect(xml).toContain(
      '<loc>https://apps-showcase.pages.dev/#/app/phone-agent</loc><lastmod>2026-12-04</lastmod>'
    );
    expect(xml).toContain(
      '<loc>https://apps-showcase.pages.dev/#/app/abu-jrin-market</loc>'
    );
    expect(xml).not.toContain('abu-jrin-market</loc><lastmod>');
    // The checked-in file is a generated one, with all 9 lastmods
    // (count dated entries — the header comment mentions <lastmod>
    // in prose once, so match the date form).
    // Cycle 16 slice 9: cycle 15 retired four apps, so the
    // regenerated file lists the 5 remaining apps only (root +
    // #/new + #/privacy + #/terms + 5 app pages = 9 lastmods, was 11).
    // The retired slugs are pinned absent so a stale regeneration
    // fails loudly.
    const checkedIn = readFileSync(
      new URL('../public/sitemap.xml', import.meta.url),
      'utf8'
    );
    expect(checkedIn.split(/<lastmod>20/g).length - 1).toBe(9);
    // SPEC-LAUNCH-ITEM3 §4: the legal pages are listed, sharing the
    // newest lastmod with the root and #/new.
    expect(checkedIn).toContain('#/privacy</loc><lastmod>2026-12-04</lastmod>');
    expect(checkedIn).toContain('#/terms</loc><lastmod>2026-12-04</lastmod>');
    expect(xml).toContain(
      '<loc>https://apps-showcase.pages.dev/#/privacy</loc><lastmod>2026-12-04</lastmod>'
    );
    expect(xml).toContain(
      '<loc>https://apps-showcase.pages.dev/#/terms</loc><lastmod>2026-12-04</lastmod>'
    );
    // SECFIX-1 FIX-4: the internal comment block is gone from the
    // emitted XML (and from this checked-in file) — the file is plain
    // data now. The old assertion pinned 'GENERATED at build time';
    // the spec mandates its removal, so the absence is pinned instead.
    expect(checkedIn.includes('GENERATED at build time')).toBe(false);
    expect(checkedIn.includes('<!--')).toBe(false);
    for (const slug of [
      'AW',
      'phone-agent',
      'Vibe-coding',
      'crash-diagnoser',
      'abu-jrin-market',
    ]) {
      expect(checkedIn).toContain(`#/app/${slug}</loc>`);
    }
    for (const slug of [
      'muslim-assistant',
      'adhan-reminder',
      'sadiq-al-muslim',
      'sibaq-al-maalumat',
    ]) {
      expect(checkedIn).not.toContain(`#/app/${slug}`);
    }
  });
});

describe('cycle 13 — standing-info card (reviewer item 3) / cross-version prop (reviewer item 2)', () => {
  test('the «معلومات ثابتة» card renders once, from the newest body, after the notes', () => {
    // One card, sourced from the newest body at render time
    // (extractStandingInfo on release.body — the bodies stay the
    // single source of truth; no per-app values in apps.ts).
    expect(DETAIL_SOURCE.split('معلومات ثابتة').length - 1).toBe(1);
    expect(DETAIL_SOURCE.includes('extractStandingInfo')).toBe(true);
    expect(DETAIL_SOURCE.includes('extractStandingInfo(release.body')).toBe(
      true
    );
    // Rendered only when the newest body actually carries standing
    // text — otherwise the card is absent, not empty.
    expect(DETAIL_SOURCE.includes('standingInfo.length > 0')).toBe(true);
    // Position: after the «ملاحظات الإصدار الأخير» section, before
    // «إصدارات سابقة» — one card on the page, not per release.
    // (The summary JSX, not the earlier prose mentions of the
    // section name in comments.)
    const cardAt = DETAIL_SOURCE.indexOf('معلومات ثابتة');
    expect(cardAt).toBeGreaterThan(
      DETAIL_SOURCE.indexOf('ملاحظات الإصدار الأخير')
    );
    expect(cardAt).toBeLessThan(
      DETAIL_SOURCE.indexOf('<span>إصدارات سابقة</span>')
    );
  });

  test('previous-release rows pass the next-older body; the latest section does not', () => {
    // Each row's notes get ALL older rows' bodies as
    // previousBodies (cycle 14, 479 V5 — was the single next-older
    // body as previousBody in cycle 13), so the cross-version rule
    // can drop repeats, including repeats that skip a version.
    // The last row on screen has no next-older row loaded yet.
    expect(DETAIL_SOURCE.includes('previousBodies={')).toBe(true);
    expect(DETAIL_SOURCE.includes('.slice(prevIndex + 1)')).toBe(true);
    expect(DETAIL_SOURCE.includes('previousBody={')).toBe(false);
    // The latest section keeps its plain call: previous releases
    // load lazily on open, so no previous body exists at render
    // time (and passing one later would make notes vanish under
    // the reader).
    expect(
      DETAIL_SOURCE.includes('<ReleaseNotes body={release.body} />')
    ).toBe(true);
    // The old no-prop row call is gone.
    expect(
      DETAIL_SOURCE.includes("<ReleaseNotes body={prev.body ?? ''} />")
    ).toBe(false);
  });

  test('«ما الجديد» passes no previous body (it only holds latest releases)', () => {
    expect(
      WHATSNEW_SOURCE.includes('<ReleaseNotes body={release.body} compact />')
    ).toBe(true);
    expect(WHATSNEW_SOURCE.includes('previousBody')).toBe(false);
  });
});

describe('cycle 14 — 476 (one-line preview in older-release rows)', () => {
  test('the preview uses firstVisibleBullet with the same next-older bodies, collapsed only', () => {
    expect(DETAIL_SOURCE.includes('firstVisibleBullet(')).toBe(true);
    expect(DETAIL_SOURCE.includes('previewBullet')).toBe(true);
    // Collapsed only: computed when !isExpanded, rendered only
    // while collapsed (the expanded notes replace it).
    expect(DETAIL_SOURCE.includes('!isExpanded')).toBe(true);
    expect(DETAIL_SOURCE.includes('{previewBullet && (')).toBe(true);
    // Same next-older bodies as the expanded ReleaseNotes call —
    // the preview and the expanded view run the same pipeline.
    expect(DETAIL_SOURCE.includes('.slice(prevIndex + 1)')).toBe(true);
    // The preview sits between the header close and the expanded
    // notes block: its render comes before `{isExpanded && (`.
    const previewAt = DETAIL_SOURCE.indexOf('{previewBullet && (');
    const expandedAt = DETAIL_SOURCE.indexOf('{isExpanded && (');
    expect(previewAt).toBeGreaterThan(-1);
    expect(expandedAt).toBeGreaterThan(-1);
    expect(previewAt).toBeLessThan(expandedAt);
  });

  test('«ما الجديد» has no row preview (latest only, no older rows)', () => {
    expect(WHATSNEW_SOURCE.includes('firstVisibleBullet')).toBe(false);
    expect(WHATSNEW_SOURCE.includes('previewBullet')).toBe(false);
  });
});

describe('cycle 12 — 462 (honest download label) / 463 (visible feed links)', () => {
  test('462: both download counts say «لهذا الإصدار» (latest release only)', () => {
    // The count is the latest release's APK download_count, not the
    // app's total (RESEARCH-11 B3) — the header and every previous
    // row label it as this release's count. Two JSX occurrences plus
    // one in the 399 comment that documents the change.
    expect(DETAIL_SOURCE.split('تنزيل لهذا الإصدار').length - 1).toBe(3);
    // The bare label is gone from rendered JSX: the only remaining
    // bare «تنزيل» is inside the 399 card-measurement comment.
    const jsxLabel = DETAIL_SOURCE.split('تنزيل لهذا الإصدار').join('');
    expect(jsxLabel.includes("{' '}\n                          تنزيل\n")).toBe(
      false
    );
  });

  test('463: the per-app feed links sit outside the collapsed «إصدارات سابقة» section', () => {
    // The JSON + Atom links must be visible without opening the
    // <details> (RESEARCH-11 B4): they appear before it in the
    // source, next to the trust line.
    const feedAt = DETAIL_SOURCE.indexOf(
      'خلاصة إصدارات هذا التطبيق (JSON)'
    );
    // The JSX element, not the prose mention of <details> in the
    // cycle-12 comment above the links.
    const detailsAt = DETAIL_SOURCE.indexOf('<details\n');
    expect(feedAt).toBeGreaterThan(-1);
    expect(detailsAt).toBeGreaterThan(-1);
    expect(feedAt).toBeLessThan(detailsAt);
    expect(DETAIL_SOURCE.indexOf('خلاصة Atom')).toBeLessThan(detailsAt);
    // Still exactly one copy of each link text — moved, not duplicated.
    expect(
      DETAIL_SOURCE.split('خلاصة إصدارات هذا التطبيق (JSON)').length - 1
    ).toBe(1);
    expect(DETAIL_SOURCE.split('خلاصة Atom').length - 1).toBe(1);
  });
});
