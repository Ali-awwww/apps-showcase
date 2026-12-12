// Cycle 26 — backlog item 399 (card half): the download count belongs
// where the download decision is made — the app CARD — not only in the
// detail header (AppDetailPage.tsx:391-396, shipped) and the «previous
// releases» rows (335). The payload already carries it
// (src/services/latest.ts:32,92), so this is a render-only change.
//
// Fix contract (RESEARCH-26 §2.4):
// - a card whose release has apkDownloadCount > 0 shows «N تنزيل» in the
//   meta line, after the size, separated by ·, numbers formatted with
//   toLocaleString('en-US') like the detail header;
// - the count is HIDDEN when it is 0 or null (AW is live at 0 today; a
//   bare «0 تنزيل» on every card is noise, not signal — the detail
//   header's «0 تنزيل لهذا الإصدار» is out of this item's scope);
// - the segment is whitespace-nowrap, so «5 تنزيل» never breaks
//   mid-phrase (text-wrap-guard).
//
// These tests render the real AppCard to static markup (no DOM needed:
// renderToStaticMarkup skips effects, and the only render-time browser
// globals — navigator.userAgent and window.location.origin — are stubbed
// here) and pin the meta line. Globals are restored in afterAll, not in
// a last test (cycle 25, F2: a last-test cleanup leaves the stubs in
// place if an earlier test fails first).
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { AppCard } from '../src/components/AppCard';
import { APPS_CATALOG } from '../src/data/apps';
import type {
  ParsedRelease,
  RepoReadmeState,
  RepoReleaseState,
} from '../src/types/app';

// isAndroid() reads navigator.userAgent at render time; buildAppShareUrl
// reads window.location.origin at render time. Stub both minimally.
const realNavigator = globalThis.navigator;
const realWindow = (globalThis as unknown as { window?: unknown }).window;
Object.defineProperty(globalThis, 'navigator', {
  value: {
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  },
  configurable: true,
});
Object.defineProperty(globalThis, 'window', {
  value: { location: { origin: 'https://apps-showcase.pages.dev' } },
  configurable: true,
});

afterAll(() => {
  Object.defineProperty(globalThis, 'navigator', {
    value: realNavigator,
    configurable: true,
  });
  if (realWindow === undefined) {
    delete (globalThis as unknown as { window?: unknown }).window;
  } else {
    Object.defineProperty(globalThis, 'window', {
      value: realWindow,
      configurable: true,
    });
  }
});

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

function renderCard(release: ParsedRelease): string {
  const releaseState: RepoReleaseState = {
    status: 'ready',
    release,
    errorReason: null,
    errorMessage: null,
  };
  const readmeState: RepoReadmeState = {
    status: 'ready',
    exists: true,
    readme: {
      exists: true,
      rawMarkdown: '',
      description: 'وكيل الهاتف',
      shortDescription: 'وكيل الهاتف',
      features: [],
      installUsageMarkdown: null,
      htmlUrl: 'https://github.com/Ali-awwww/phone-agent#readme',
    },
    errorReason: null,
    errorMessage: null,
  };
  return renderToStaticMarkup(
    React.createElement(AppCard, {
      app: phoneAgent,
      releaseState,
      readmeState,
      onOpenDetails: () => {},
    })
  );
}

/** Inner text of the meta-line <div> (the flex-wrap row under the app name). */
function metaLineText(html: string): string {
  const marker = 'flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1';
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

describe('item 399 (card half) — the card meta line shows «N تنزيل»', () => {
  test('card: a release with 5 downloads shows «5 تنزيل» in the meta line', () => {
    const meta = metaLineText(renderCard(makeRelease({})));
    expect(meta).toContain('5 تنزيل');
  });

  test('card: the count comes after the size, in tag + date + size + count order', () => {
    const meta = metaLineText(renderCard(makeRelease({})));
    const tagAt = meta.indexOf('v1.0.28');
    const dateAt = meta.indexOf('4 ديسمبر 2026');
    const sizeAt = meta.indexOf('16.8');
    const countAt = meta.indexOf('5 تنزيل');
    expect(tagAt).toBeGreaterThan(-1);
    expect(dateAt).toBeGreaterThan(tagAt);
    expect(sizeAt).toBeGreaterThan(dateAt);
    expect(countAt).toBeGreaterThan(sizeAt);
    expect(meta).toBe('أدوات · v1.0.28 · 4 ديسمبر 2026 · 16.8 MB · 5 تنزيل');
  });

  test('card: a two-digit count formats with toLocaleString, like the header', () => {
    const meta = metaLineText(
      renderCard(makeRelease({ apkDownloadCount: 1234 }))
    );
    expect(meta).toContain('1,234 تنزيل');
  });

  test('card: a zero count is hidden, not shown as «0 تنزيل»', () => {
    const html = renderCard(makeRelease({ apkDownloadCount: 0 }));
    expect(html).not.toContain('تنزيل');
    expect(metaLineText(html)).toBe(
      'أدوات · v1.0.28 · 4 ديسمبر 2026 · 16.8 MB'
    );
  });

  test('card: an unknown count (null) is hidden', () => {
    const html = renderCard(makeRelease({ apkDownloadCount: null }));
    expect(html).not.toContain('تنزيل');
    expect(metaLineText(html)).toBe(
      'أدوات · v1.0.28 · 4 ديسمبر 2026 · 16.8 MB'
    );
  });

  test('card: the count segment does not wrap mid-phrase (whitespace-nowrap)', () => {
    const html = renderCard(makeRelease({}));
    const countAt = html.indexOf('5 تنزيل');
    expect(countAt).toBeGreaterThan(-1);
    const openAt = html.lastIndexOf('<span', countAt);
    expect(openAt).toBeGreaterThan(-1);
    const spanTag = html.slice(openAt, html.indexOf('>', openAt));
    expect(spanTag).toContain('whitespace-nowrap');
  });
});
