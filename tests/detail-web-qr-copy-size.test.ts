// Cycle 30 — backlog item 280 (LOW): web QR + «نسخ رابط APK» + >50 MB
// Wi-Fi size warning on the detail page.
//
// Before this cycle the detail page had exactly ONE QrCodeBox (the APK
// URL, AppDetailPage.tsx:690), NO «نسخ رابط APK» button, and NO size
// warning at all — grep for «نسخ» found only «نسخة ويب» / «والنسخ
// القديمة», and grep for Wi-Fi/MB/ميغابايت/«حجم الملف» found nothing.
//
// Fix contract:
//  (1) An app with a webUrl (today: only سوق قرية أبو جرين) gets a
//      SECOND QrCodeBox encoding the WEB url (kind="web"), with its own
//      caption — never the APK url, never the APK caption. Apps without
//      a webUrl keep exactly one QR box. The web QR also renders in the
//      web-only branch (release without an APK).
//  (2) A «نسخ رابط APK» button copies release.apkUrl via the existing
//      copyText() helper (clipboard API + textarea fallback) and flips
//      to «تم النسخ» once copied.
//  (3) An APK strictly above 50 MiB shows a Wi-Fi warning carrying the
//      real size label. The largest LIVE APK (Vibe, 24,983,406 B ≈
//      23.8 MB) can never trigger it, so the live leg is unit-test-proven
//      only: the warning is pinned with synthetic sizes here (87.69 MB
//      triggers, 50 MiB exactly does not, real sizes do not).
//
// These tests render the real component to static markup (no DOM needed:
// renderToStaticMarkup skips effects, so the QR <img> never appears —
// the box captions and the placeholder ARE static, and they pin which
// URL each box stands for via kind/caption). navigator.userAgent and
// window.location.origin are stubbed like download-button-label.test.ts.
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { AppDetailPage } from '../src/pages/AppDetailPage';
import { APPS_CATALOG } from '../src/data/apps';
import { copyText } from '../src/lib/share';
import {
  isLargeApkDownload,
  LARGE_APK_WARNING_BYTES,
} from '../src/services/github';
import type {
  ParsedRelease,
  RepoReadmeState,
  RepoReleaseState,
} from '../src/types/app';

const DETAIL_SOURCE = readFileSync(
  new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
  'utf8'
);
const QR_SOURCE = readFileSync(
  new URL('../src/components/QrCodeBox.tsx', import.meta.url),
  'utf8'
);

const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const realNavigator = globalThis.navigator;
const realWindow = (globalThis as unknown as { window?: unknown }).window;
Object.defineProperty(globalThis, 'navigator', {
  value: { userAgent: DESKTOP_UA },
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

const MARKET_APK_URL =
  'https://github.com/Ali-awwww/abu-jrin-market/releases/download/v1.0.0/app.apk';
const PHONE_APK_URL =
  // LAUNCH-ITEM6: the URL tag must match the fixture's tagName v1.0.0
  // (the old v1.0.28 URL was inconsistent with it — the allowlist now
  // catches that class of mismatch).
  'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.0/app.apk';

// 87.69 MB as the item quotes it (87.69 * 1024 * 1024, rounded).
const BIG_APK_BYTES = 91_951_514;
// The largest LIVE APK (Vibe, RESEARCH-29 §3): must never warn.
const LARGEST_LIVE_BYTES = 24_983_406;
// Exactly 50 MiB — the boundary: «فوق ~50 MB» warns only ABOVE it.
const FIFTY_MIB = 50 * 1024 * 1024;

const market = APPS_CATALOG.find((a) => a.repo === 'abu-jrin-market')!;
const phoneAgent = APPS_CATALOG.find((a) => a.repo === 'phone-agent')!;

function makeRelease(overrides: Partial<ParsedRelease>): ParsedRelease {
  return {
    tagName: 'v1.0.0',
    publishedAt: '2026-12-04T08:33:00Z',
    formattedDate: '4 ديسمبر 2026',
    body: 'نقطة اختبار',
    htmlUrl: 'https://github.com/Ali-awwww/abu-jrin-market/releases/tag/v1.0.0',
    apkUrl: MARKET_APK_URL,
    apkName: 'app.apk',
    apkSizeBytes: 17_600_000,
    apkDownloadCount: 5,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    isNew: true,
    ...overrides,
  };
}

function makeState(release: ParsedRelease | null): RepoReleaseState {
  return {
    status: 'ready',
    release,
    errorReason: null,
    errorMessage: null,
  };
}

const readmeState: RepoReadmeState = {
  status: 'ready',
  exists: true,
  readme: {
    exists: true,
    rawMarkdown: '',
    description: 'سوق قرية أبو جرين',
    shortDescription: 'سوق قرية أبو جرين',
    features: [],
    installUsageMarkdown: null,
    htmlUrl: 'https://github.com/Ali-awwww/abu-jrin-market#readme',
  },
  errorReason: null,
  errorMessage: null,
};

function renderDetail(repo: string, state: RepoReleaseState): string {
  return renderToStaticMarkup(
    React.createElement(AppDetailPage, {
      repo,
      releases: { [repo]: state },
      readmes: { [repo]: readmeState },
      onBackHome: () => {},
      onRetry: () => {},
    })
  );
}

/** How many times `needle` occurs in `html` (0 when absent). */
function countOccurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

const APK_CAPTION = 'امسح الرمز للتحميل مباشرة على الهاتف';
const WEB_CAPTION = 'امسح الرمز لفتح نسخة الويب على الهاتف';
const QR_PLACEHOLDER = 'جاري توليد الرمز...';

describe('item 280 — the >50 MB warning threshold (isLargeApkDownload)', () => {
  test('the threshold constant is exactly 50 MiB', () => {
    expect(LARGE_APK_WARNING_BYTES).toBe(50 * 1024 * 1024);
  });

  test('below / at / above the boundary', () => {
    expect(isLargeApkDownload(null)).toBe(false);
    expect(isLargeApkDownload(0)).toBe(false);
    expect(isLargeApkDownload(FIFTY_MIB - 1)).toBe(false);
    // Exactly 50 MiB is NOT «فوق 50 MB» — no warning.
    expect(isLargeApkDownload(FIFTY_MIB)).toBe(false);
    expect(isLargeApkDownload(FIFTY_MIB + 1)).toBe(true);
  });

  test('the item’s 87.69 MB example triggers; the largest live APK (23.8 MB) does not', () => {
    expect(isLargeApkDownload(BIG_APK_BYTES)).toBe(true);
    expect(isLargeApkDownload(LARGEST_LIVE_BYTES)).toBe(false);
  });
});

describe('item 280 — web QR (kind="web") next to the APK QR', () => {
  test('Market (has webUrl): TWO QR boxes — APK caption once, web caption once', () => {
    const html = renderDetail('abu-jrin-market', makeState(makeRelease({})));
    expect(countOccurrences(html, QR_PLACEHOLDER)).toBe(2);
    expect(countOccurrences(html, APK_CAPTION)).toBe(1);
    expect(countOccurrences(html, WEB_CAPTION)).toBe(1);
  });

  test('phone agent (no webUrl): exactly ONE QR box — the APK one', () => {
    const html = renderDetail(
      'phone-agent',
      makeState(makeRelease({ apkUrl: PHONE_APK_URL }))
    );
    expect(countOccurrences(html, QR_PLACEHOLDER)).toBe(1);
    expect(countOccurrences(html, APK_CAPTION)).toBe(1);
    expect(countOccurrences(html, WEB_CAPTION)).toBe(0);
  });

  test('web-only branch (release without an APK): the web QR still renders, no APK QR', () => {
    const html = renderDetail(
      'abu-jrin-market',
      makeState(makeRelease({ apkUrl: null, apkName: null, apkSizeBytes: null }))
    );
    expect(countOccurrences(html, WEB_CAPTION)).toBe(1);
    expect(countOccurrences(html, APK_CAPTION)).toBe(0);
  });

  test('pin (source): the web box is fed app.webUrl with kind="web", not the APK url', () => {
    expect(DETAIL_SOURCE.includes('<QrCodeBox url={app.webUrl}')).toBe(true);
    expect(DETAIL_SOURCE.includes('kind="web"')).toBe(true);
    // The APK box keeps its own url and no kind (default 'apk').
    expect(DETAIL_SOURCE.includes('<QrCodeBox url={release.apkUrl}')).toBe(
      true
    );
    expect(QR_SOURCE.includes('امسح الرمز لفتح نسخة الويب على الهاتف')).toBe(
      true
    );
    expect(QR_SOURCE.includes('رمز QR لفتح نسخة الويب من تطبيق')).toBe(true);
  });
});

describe('item 280 — «نسخ رابط APK» button', () => {
  test('the button renders next to the download button whenever there is an APK', () => {
    const marketHtml = renderDetail(
      'abu-jrin-market',
      makeState(makeRelease({}))
    );
    expect(marketHtml).toContain('نسخ رابط APK');
    const phoneHtml = renderDetail(
      'phone-agent',
      makeState(makeRelease({ apkUrl: PHONE_APK_URL }))
    );
    expect(phoneHtml).toContain('نسخ رابط APK');
  });

  test('no copy button when the release has no APK (web-only branch)', () => {
    const html = renderDetail(
      'abu-jrin-market',
      makeState(makeRelease({ apkUrl: null, apkName: null, apkSizeBytes: null }))
    );
    expect(html).not.toContain('نسخ رابط APK');
  });

  test('pin (source): the button copies release.apkUrl via copyText and flips to «تم النسخ»', () => {
    expect(DETAIL_SOURCE.includes('copyText(release.apkUrl)')).toBe(true);
    expect(DETAIL_SOURCE.includes('نسخ رابط APK')).toBe(true);
    expect(DETAIL_SOURCE.includes('تم النسخ')).toBe(true);
  });

  test('copyText (the helper the button calls) writes the APK url to the clipboard', async () => {
    let written: string | null = null;
    const stubNavigator = {
      userAgent: DESKTOP_UA,
      clipboard: {
        writeText: async (text: string) => {
          written = text;
        },
      },
    };
    Object.defineProperty(globalThis, 'navigator', {
      value: stubNavigator,
      configurable: true,
    });
    try {
      expect(await copyText(MARKET_APK_URL)).toBe(true);
      expect(written).toBe(MARKET_APK_URL);
    } finally {
      Object.defineProperty(globalThis, 'navigator', {
        value: { userAgent: DESKTOP_UA },
        configurable: true,
      });
    }
  });
});

describe('item 280 — Wi-Fi size warning on the detail page', () => {
  test('an 87.69 MB APK shows the Wi-Fi warning with its real size label', () => {
    const html = renderDetail(
      'abu-jrin-market',
      makeState(makeRelease({ apkSizeBytes: BIG_APK_BYTES }))
    );
    expect(html).toContain('Wi-Fi');
    expect(html).toContain('87.7 MB');
    expect(html).toContain('يُفضَّل');
  });

  test('a real-size APK (17.6 MB) shows no warning', () => {
    const html = renderDetail('abu-jrin-market', makeState(makeRelease({})));
    expect(html).not.toContain('Wi-Fi');
  });

  test('exactly 50 MiB shows no warning (boundary, strictly above only)', () => {
    const html = renderDetail(
      'abu-jrin-market',
      makeState(makeRelease({ apkSizeBytes: FIFTY_MIB }))
    );
    expect(html).not.toContain('Wi-Fi');
  });

  test('pin (source): the warning is gated on isLargeApkDownload(release.apkSizeBytes)', () => {
    expect(
      DETAIL_SOURCE.includes('isLargeApkDownload(release.apkSizeBytes)')
    ).toBe(true);
  });
});
