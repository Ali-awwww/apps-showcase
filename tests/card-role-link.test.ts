// Cycle 28 — backlog item 266 (MEDIUM): the app card carried
// `role="link"` on its <article> while wrapping links and buttons
// inside it (title link, APK download link, web link, open-app link,
// Details button, Share button, description toggle) — two Tab stops
// for the same destination and an ARIA violation. The axe rule
// `nested-interactive` (impact serious, WCAG 4.1.2): a control inside
// another control means screen readers announce only one of them and
// keyboard activation becomes unpredictable; ARIA in HTML gives
// role="link" the same content rules as a native link — no interactive
// descendants. The documented passing shape is a bare tabindex="0"
// container, not a role-based host.
//
// Fix contract (chosen option — drop `role="link"`):
// - the card <article> carries NO role="link" (rendered or in source);
// - the card stays keyboard-operable: tabIndex={0} + Enter/Space via
//   handleCardKeyDown still open the details (same guard as the click
//   handler — a keypress on an inner link/button belongs to it);
// - the inner title link is KEPT: it is the only real href to the
//   details route (#/app/<slug>) — middle-click, copy-link, context
//   menu and AT link navigation, which a click handler on the article
//   cannot provide. Removing it would NOT fix the violation either:
//   the download/web/open links and the Details/Share buttons would
//   still be nested inside role="link";
// - no behaviour or visual change: download link, Details button and
//   aria-label are all unchanged. No UI text is added or changed, so
//   text-wrap-guard has nothing to apply.
//
// These tests render the real AppCard to static markup (no DOM needed:
// renderToStaticMarkup skips effects, and the only render-time browser
// globals — navigator.userAgent and window.location.origin — are stubbed
// here) and pin the card's semantics. Event handlers never render in
// static markup, so the keyboard path is pinned in source (cycle 27,
// F1 follow-up: a source pin for onKeyDown, not a vacuous
// `html.includes('onKeyDown')` check). Globals are restored in
// afterAll, not in a last test (cycle 25, F2).
import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { AppCard } from '../src/components/AppCard';
import { APPS_CATALOG } from '../src/data/apps';
import type {
  ParsedRelease,
  RepoReadmeState,
  RepoReleaseState,
} from '../src/types/app';

const SOURCE = readFileSync(
  new URL('../src/components/AppCard.tsx', import.meta.url),
  'utf8'
);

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

function makeRelease(overrides: Partial<ParsedRelease> = {}): ParsedRelease {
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

function renderCard(): string {
  const releaseState: RepoReleaseState = {
    status: 'ready',
    release: makeRelease(),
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

/** The card's <article> opening tag in the rendered markup. */
function articleTag(html: string): string {
  const openAt = html.indexOf('<article');
  expect(openAt).toBeGreaterThan(-1);
  return html.slice(openAt, html.indexOf('>', openAt) + 1);
}

describe('item 266 — the card is not a role="link" wrapping links/buttons', () => {
  test('rendered: no role="link" anywhere in the card', () => {
    expect(renderCard().includes('role="link"')).toBe(false);
  });

  test('rendered: the card article is still a Tab stop (tabindex="0")', () => {
    expect(articleTag(renderCard())).toContain('tabindex="0"');
  });

  test('rendered: the card keeps its accessible name', () => {
    expect(articleTag(renderCard())).toContain(
      'aria-label="عرض تفاصيل وكيل الهاتف"'
    );
  });

  test('rendered: the inner title link is kept, with its real href', () => {
    const html = renderCard();
    expect(html).toContain('href="#/app/phone-agent"');
    expect(html).toContain('>وكيل الهاتف</a>');
  });

  test('rendered: the download link and Details button are unchanged', () => {
    const html = renderCard();
    expect(html).toContain(
      'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.28/app-release.apk'
    );
    expect(html).toContain('>التفاصيل<');
    expect(html).toContain('تحميل APK');
  });

  test('rendered: the card has exactly one article Tab stop, not two nested ones', () => {
    // The article itself is the card's Tab stop; the title link and the
    // Details button are separate native controls with their own stops.
    // What must NOT happen is a second focusable wrapper claiming the
    // same destination — i.e. no element with role="link" at all.
    const html = renderCard();
    expect(html.split('tabindex="0"').length - 1).toBe(1);
  });
});

describe('item 266 — source pins (item 266)', () => {
  test('source: no role="link" attribute left in AppCard.tsx', () => {
    // Line-anchored: the cycle-28 comment above the article mentions
    // the role name in prose, so a whole-file includes() would false-
    // positive. The violation is the JSX attribute, which lives on
    // its own line.
    const attrLines = SOURCE.split('\n').filter((l) =>
      /^\s*role="link"/.test(l)
    );
    expect(attrLines).toEqual([]);
  });

  test('source: the card still opens details from the keyboard (Enter/Space)', () => {
    // Static markup never renders event handlers, so the keyboard path
    // is pinned here: the article wires onKeyDown, and the handler
    // accepts Enter and Space, guards inner links/buttons, and calls
    // onOpenDetails — the same guard as the click handler.
    expect(SOURCE.includes('onKeyDown={handleCardKeyDown}')).toBe(true);
    expect(SOURCE.includes("e.key !== 'Enter' && e.key !== ' '")).toBe(true);
    expect(SOURCE.includes('onOpenDetails(app.repo)')).toBe(true);
    expect(SOURCE.includes("target.closest('a, button')")).toBe(true);
    expect(SOURCE.includes('tabIndex={0}')).toBe(true);
  });

  test('source: the title link keeps its href to the details route', () => {
    expect(
      SOURCE.includes(
        'href={`#/app/${encodeURIComponent(getAppRouteSlug(app.repo))}`}'
      )
    ).toBe(true);
  });
});
