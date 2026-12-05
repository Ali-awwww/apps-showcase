// Cycle 33 — backlog item 552 (row half): the download count belongs
// in the «ما الجديد» row meta line too — the third surface after the
// card (399, shipped) and the detail header (462, shipped). The row
// already shows a direct APK download button, so the visitor decides
// from this page with no popularity signal. The payload already
// carries it (src/services/latest.ts:32,92), so this is a render-only
// change.
//
// Fix contract (mirrors 399 exactly — same show/hide rule, same short
// form, same formatting):
// - a row whose release has apkDownloadCount > 0 shows «N تنزيل» in the
//   meta line, after the date, separated by ·, numbers formatted with
//   toLocaleString('en-US') like the card;
// - the count is HIDDEN when it is 0 or null (a bare «0 تنزيل» on every
//   row is noise, not signal — the 399 rule);
// - the segment is whitespace-nowrap, so «5 تنزيل» never breaks
//   mid-phrase (text-wrap-guard).
//
// These tests render the real WhatsNewPage to static markup (no DOM
// needed: renderToStaticMarkup skips effects, and neither
// WhatsNewPage nor its children read browser globals at render time)
// and pin the row meta line.
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { WhatsNewPage } from '../src/pages/WhatsNewPage';
import { APPS_CATALOG } from '../src/data/apps';
import type { ParsedRelease, ReleasesMap } from '../src/types/app';

const phoneAgent = APPS_CATALOG.find((a) => a.repo === 'phone-agent')!;

function makeRelease(overrides: Partial<ParsedRelease>): ParsedRelease {
  return {
    tagName: 'v1.0.28',
    publishedAt: '2026-12-04T12:41:13Z',
    formattedDate: '4 ديسمبر 2026',
    body: 'نقطة اختبار',
    htmlUrl:
      'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.28',
    apkUrl:
      'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.28/app-release.apk',
    apkName: 'app-release.apk',
    apkSizeBytes: 17585939,
    apkDownloadCount: 5,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    isNew: true,
    ...overrides,
  };
}

function renderPage(release: ParsedRelease): string {
  const releases: ReleasesMap = {
    [phoneAgent.repo]: {
      status: 'ready',
      release,
      errorReason: null,
      errorMessage: null,
    },
  };
  return renderToStaticMarkup(
    React.createElement(WhatsNewPage, {
      releases,
      latestAgeText: null,
      isAnyLoading: false,
      hasAnyError: false,
      errorBannerMessage: null,
      onRetry: () => {},
      onOpenDetails: () => {},
      onBackHome: () => {},
    })
  );
}

/** Inner text of the row meta-line <div> (category · tag · date · count). */
function metaLineText(html: string): string {
  const marker = 'flex flex-wrap items-center gap-x-2 gap-y-1';
  const markerAt = html.indexOf(marker);
  expect(markerAt).toBeGreaterThan(-1);
  const openAt = html.lastIndexOf('<div', markerAt);
  const closeAt = html.indexOf('</div>', markerAt);
  expect(openAt).toBeGreaterThan(-1);
  expect(closeAt).toBeGreaterThan(-1);
  // The «·» separators are their own spans with no surrounding spaces
  // in the markup — re-space them so the text reads as displayed.
  return html
    .slice(openAt, closeAt)
    .replace(/<[^>]+>/g, '')
    .replace(/·/g, ' · ')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('item 552 (row half) — the «ما الجديد» row meta line shows «N تنزيل»', () => {
  test('row: a release with 5 downloads shows «5 تنزيل» in the meta line', () => {
    const meta = metaLineText(renderPage(makeRelease({})));
    expect(meta).toContain('5 تنزيل');
  });

  test('row: the count comes after the date, in category + tag + date + count order', () => {
    const meta = metaLineText(renderPage(makeRelease({})));
    const categoryAt = meta.indexOf('أدوات');
    const tagAt = meta.indexOf('v1.0.28');
    const dateAt = meta.indexOf('4 ديسمبر 2026');
    const countAt = meta.indexOf('5 تنزيل');
    expect(categoryAt).toBeGreaterThan(-1);
    expect(tagAt).toBeGreaterThan(categoryAt);
    expect(dateAt).toBeGreaterThan(tagAt);
    expect(countAt).toBeGreaterThan(dateAt);
    expect(meta).toBe('أدوات · v1.0.28 · 4 ديسمبر 2026 · 5 تنزيل');
  });

  test('row: a two-digit count formats with toLocaleString, like the card', () => {
    const meta = metaLineText(
      renderPage(makeRelease({ apkDownloadCount: 1234 }))
    );
    expect(meta).toContain('1,234 تنزيل');
  });

  test('row: a zero count is hidden, not shown as «0 تنزيل»', () => {
    const html = renderPage(makeRelease({ apkDownloadCount: 0 }));
    expect(html).not.toContain('تنزيل');
    expect(metaLineText(html)).toBe('أدوات · v1.0.28 · 4 ديسمبر 2026');
  });

  test('row: an unknown count (null) is hidden', () => {
    const html = renderPage(makeRelease({ apkDownloadCount: null }));
    expect(html).not.toContain('تنزيل');
    expect(metaLineText(html)).toBe('أدوات · v1.0.28 · 4 ديسمبر 2026');
  });

  test('row: the count segment does not wrap mid-phrase (whitespace-nowrap)', () => {
    const html = renderPage(makeRelease({}));
    const countAt = html.indexOf('5 تنزيل');
    expect(countAt).toBeGreaterThan(-1);
    const openAt = html.lastIndexOf('<span', countAt);
    expect(openAt).toBeGreaterThan(-1);
    const spanTag = html.slice(openAt, html.indexOf('>', openAt));
    expect(spanTag).toContain('whitespace-nowrap');
  });
});
