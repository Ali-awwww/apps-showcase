// Cycle 25 — backlog item 264: the APK download button lies on Android.
// On Android the card and the detail page labelled the APK download
// «تحديث» (with a RefreshCw icon) whenever the app had an
// androidPackage + androidScheme — which is only the phone agent —
// although the web cannot know whether the app is installed
// (showOpenApp checks navigator.userAgent only) and the button is an
// <a href={apkUrl}> that downloads the full APK in all cases. A visitor
// who never installed the phone agent was told to "update" it.
//
// These tests render the real components to static markup under an
// Android userAgent (no DOM needed: renderToStaticMarkup skips effects,
// and the only render-time browser globals — navigator.userAgent and
// window.location.origin — are stubbed here) and pin the button label.
//
// Fix contract: the download button reads «تحميل APK» with the Download
// icon ALWAYS (card + detail, all systems, all apps); the green
// «افتح التطبيق» button is untouched.
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { AppCard } from '../src/components/AppCard';
import { AppDetailPage } from '../src/pages/AppDetailPage';
import { APPS_CATALOG } from '../src/data/apps';
import type {
  ParsedRelease,
  RepoReadmeState,
  RepoReleaseState,
} from '../src/types/app';

const ANDROID_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36';

// isAndroid() reads navigator.userAgent at render time; buildAppShareUrl
// reads window.location.origin at render time. Stub both minimally.
const realNavigator = globalThis.navigator;
const realWindow = (globalThis as unknown as { window?: unknown }).window;
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: ANDROID_UA },
  configurable: true,
});
Object.defineProperty(globalThis, 'window', {
  value: { location: { origin: 'https://apps-showcase.pages.dev' } },
  configurable: true,
});

// Cycle 26, F2: the globals are restored in afterAll, not in a last
// test — a last-test cleanup leaves the stubs in place if an earlier
// test fails first (or the tests are reordered).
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

const APK_URL =
  'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.28/app.apk';

const phoneAgent = APPS_CATALOG.find((a) => a.repo === 'phone-agent')!;
const aw = APPS_CATALOG.find((a) => a.repo === '-AW')!;

const release: ParsedRelease = {
  tagName: 'v1.0.28',
  publishedAt: '2026-12-04T08:33:00Z',
  formattedDate: '4 ديسمبر 2026',
  body: 'نقطة اختبار',
  htmlUrl: 'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.28',
  apkUrl: APK_URL,
  apkName: 'app.apk',
  apkSizeBytes: 17600000,
  apkDownloadCount: 5,
  deltaUrl: null,
  deltaName: null,
  deltaSizeBytes: null,
  isNew: true,
};
const releaseState: RepoReleaseState = {
  status: 'ready',
  release,
  errorReason: null,
  errorMessage: null,
};

// Cycle 26, F3: the AW pin used to reuse the phone-agent releaseState
// above (tag v1.0.28, phone-agent APK URL) — it pinned the label for a
// card that never carried AW's own release. AW gets its own release
// here: tag v1.0.17, its own APK URL, count 0 (live). The byte size is
// incidental to this pin (label only) — v1.0.14's measured size, as the
// phone-agent release above also rounds its size.
const AW_APK_URL =
  'https://github.com/Ali-awwww/-AW/releases/download/v1.0.17/app-release.apk';
const awRelease: ParsedRelease = {
  tagName: 'v1.0.17',
  publishedAt: '2026-12-04T08:33:00Z',
  formattedDate: '4 ديسمبر 2026',
  body: 'نقطة اختبار',
  htmlUrl: 'https://github.com/Ali-awwww/-AW/releases/tag/v1.0.17',
  apkUrl: AW_APK_URL,
  apkName: 'app-release.apk',
  apkSizeBytes: 16786347,
  apkDownloadCount: 0,
  deltaUrl: null,
  deltaName: null,
  deltaSizeBytes: null,
  isNew: true,
};
const awReleaseState: RepoReleaseState = {
  status: 'ready',
  release: awRelease,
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

/** Inner text of the <a href={href}> in the rendered markup. */
function anchorText(html: string, href: string): string {
  const hrefAt = html.indexOf(`href="${href}"`);
  expect(hrefAt).toBeGreaterThan(-1);
  const openAt = html.lastIndexOf('<a ', hrefAt);
  const closeAt = html.indexOf('</a>', hrefAt);
  expect(openAt).toBeGreaterThan(-1);
  expect(closeAt).toBeGreaterThan(-1);
  return html
    .slice(openAt, closeAt)
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Inner text of the <p> that contains `needle` in the rendered markup. */
function paragraphContaining(html: string, needle: string): string {
  const needleAt = html.indexOf(needle);
  expect(needleAt).toBeGreaterThan(-1);
  const openAt = html.lastIndexOf('<p', needleAt);
  const closeAt = html.indexOf('</p>', needleAt);
  expect(openAt).toBeGreaterThan(-1);
  expect(closeAt).toBeGreaterThan(-1);
  return html
    .slice(openAt, closeAt)
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function renderCard(app: typeof phoneAgent, state: RepoReleaseState = releaseState) {
  return renderToStaticMarkup(
    React.createElement(AppCard, {
      app,
      releaseState: state,
      readmeState,
      onOpenDetails: () => {},
    })
  );
}

function renderDetail() {
  return renderToStaticMarkup(
    React.createElement(AppDetailPage, {
      repo: 'phone-agent',
      releases: { 'phone-agent': releaseState },
      readmes: { 'phone-agent': readmeState },
      onBackHome: () => {},
      onRetry: () => {},
    })
  );
}

describe('item 264 — the APK download button always reads «تحميل APK»', () => {
  test('card: phone agent on Android reads «تحميل APK», never «تحديث»', () => {
    const html = renderCard(phoneAgent);
    expect(anchorText(html, APK_URL)).toBe('تحميل APK');
  });

  test('detail page: phone agent on Android reads «تحميل APK», never «تحديث»', () => {
    const html = renderDetail();
    expect(anchorText(html, APK_URL)).toBe('تحميل APK');
  });

  test('detail page: the explanatory paragraph names «تحميل APK», not «تحديث»', () => {
    const paragraph = paragraphContaining(renderDetail(), 'ينزّل أحدث نسخة');
    expect(paragraph).toContain('«تحميل APK»');
    expect(paragraph).not.toContain('«تحديث»');
  });

  test('pin: «افتح التطبيق» is unchanged (card + detail, Android)', () => {
    expect(renderCard(phoneAgent)).toContain('افتح التطبيق');
    expect(renderDetail()).toContain('افتح التطبيق');
  });

  test('pin: a non-phone-agent app already read «تحميل APK» and still does (AW, Android)', () => {
    // AW has an androidPackage but no androidScheme, so it never had
    // an «افتح التطبيق» button and its download label was already
    // «تحميل APK» — the fix must not change it either way. Cycle 26,
    // F3: this now renders AW's OWN release (v1.0.17, its own APK
    // URL), not the phone-agent release — and the 0 count stays hidden
    // on the AW card (item 399, hide-when-0).
    const html = renderCard(aw, awReleaseState);
    expect(anchorText(html, AW_APK_URL)).toBe('تحميل APK');
    expect(html).not.toContain('افتح التطبيق');
    expect(html).toContain('v1.0.17');
    expect(html).not.toContain('تنزيل');
  });

  test('pin: the chatbot instruction no longer calls the button «تحديث»', () => {
    const chatSource = readFileSync(
      new URL('../functions/api/chat.ts', import.meta.url),
      'utf8'
    );
    // The old false premise: "if the app is installed the button
    // itself reads 'تحديث'".
    expect(chatSource.includes('يقرأ الزر نفسه «تحديث»')).toBe(false);
    // The new instruction: the download button always reads
    // «تحميل APK», and «افتح التطبيق» is a separate Android-only
    // button.
    expect(
      chatSource.includes('زر التحميل يقرأ «تحميل APK» دائماً')
    ).toBe(true);
    expect(chatSource.includes('«افتح التطبيق»')).toBe(true);
  });

  test('pin: the detail-page comment no longer names retired schemes', () => {
    const detailSource = readFileSync(
      new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
      'utf8'
    );
    expect(detailSource.includes('phone-agent, sadiq, sibaq')).toBe(false);
    // Restored 2026-12-09: sadiq-al-muslim is live again with its own
    // scheme, and sibaq-al-maalumat is live again too, so the comment
    // names three live apps; no retired name inside it.
    expect(
      detailSource.includes(
        'phone-agent, sadiq-al-muslim, sibaq-al-maalumat — the only live apps'
      )
    ).toBe(true);
  });
});
