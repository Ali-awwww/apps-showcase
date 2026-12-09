// Cycle 27 — backlog item 265 (MEDIUM): the category filter carried
// `role="tab"` (with a `role="tablist"` wrapper and `aria-selected`)
// but had NO keyboard arrow-key navigation — and no tabpanel at all.
// The WAI-ARIA tabs pattern (APG, verified via Context7
// /w3c/aria-practices) REQUIRES a tabpanel per tab plus Left/Right
// arrows, Home/End and roving tabindex. This control is not a tab
// interface: it filters the app grid in a separate section, it
// switches no panel. The honest fix is the backlog's second option —
// drop `role="tab"` in favour of plain toggle buttons with
// `aria-pressed`, grouped under `role="group"` with the same label.
// Toggle buttons are natively keyboard-operable (Tab + Space/Enter),
// need no JS key handling, and dodge the RTL arrow-direction problem
// (the page is Arabic RTL — Left/Right arrow meaning flips).
//
// These tests render the REAL HomePage to static markup (no DOM
// needed: renderToStaticMarkup skips effects; the only render-time
// browser globals — navigator.userAgent, window.location.origin —
// are stubbed here, and readCachedOrder's localStorage read is
// try/catch-guarded in the component). Globals are restored in
// afterAll, not in a last test (cycle 25, F2).
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { HomePage } from '../src/pages/HomePage';
import { APPS_CATALOG, FILTER_CATEGORIES } from '../src/data/apps';

const SOURCE = readFileSync(
  new URL('../src/pages/HomePage.tsx', import.meta.url),
  'utf8'
);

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
  value: {
    location: {
      origin: 'https://apps-showcase.pages.dev',
      pathname: '/',
    },
  },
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

function renderHome(): string {
  return renderToStaticMarkup(
    createElement(HomePage, {
      releases: {},
      readmes: {},
      isAnyLoading: false,
      hasAnyError: false,
      errorBannerMessage: null,
      onRetry: () => {},
      onOpenDetails: () => {},
    })
  );
}

// The filter group is the div labelled «تصفية حسب التصنيف» — slice
// the rendered HTML to it so the assertions cannot be satisfied by
// some other role="group" (or polluted by one) elsewhere on the page.
function filterGroupHtml(html: string): string {
  const labelAt = html.indexOf('تصفية حسب التصنيف');
  expect(labelAt).toBeGreaterThan(-1);
  const openAt = html.lastIndexOf('<div', labelAt);
  const closeAt = html.indexOf('</div>', labelAt);
  expect(openAt).toBeGreaterThan(-1);
  expect(closeAt).toBeGreaterThan(openAt);
  return html.slice(openAt, closeAt);
}

describe('category filter is toggle buttons, not tabs (item 265)', () => {
  test('no tab semantics anywhere in the rendered page', () => {
    const html = renderHome();
    expect(html.includes('role="tab"')).toBe(false);
    expect(html.includes('role="tablist"')).toBe(false);
    expect(html.includes('role="tabpanel"')).toBe(false);
    expect(html.includes('aria-selected')).toBe(false);
  });

  test('the filter group is role="group" with the same label', () => {
    const group = filterGroupHtml(renderHome());
    expect(group.includes('role="group"')).toBe(true);
    expect(group.includes('aria-label="تصفية حسب التصنيف"')).toBe(true);
  });

  test('one aria-pressed toggle button per category, exactly one pressed', () => {
    const group = filterGroupHtml(renderHome());
    // Five categories: الكل / أدوات / تسوق / تطوير / ألعاب.
    expect(FILTER_CATEGORIES).toHaveLength(5);
    for (const category of FILTER_CATEGORIES) {
      expect(group.includes(`>${category}<`)).toBe(true);
    }
    const pressed = group.split('aria-pressed="true"');
    expect(pressed.length - 1).toBe(1);
    const unpressed = group.split('aria-pressed="false"');
    expect(unpressed.length - 1).toBe(4);
    // Default selection is «الكل»: the pressed button is the first one.
    const allAt = group.indexOf('>الكل<');
    const pressedAt = group.indexOf('aria-pressed="true"');
    expect(allAt).toBeGreaterThan(-1);
    expect(pressedAt).toBeGreaterThan(-1);
    expect(pressedAt).toBeLessThan(allAt);
  });

  test('no roving tabindex: every filter button stays natively focusable', () => {
    // The tabs pattern would park inactive tabs at tabindex="-1"
    // and move focus with arrow keys. Toggle buttons need none of
    // that — Tab reaches each one, Space/Enter activates it.
    const group = filterGroupHtml(renderHome());
    expect(group.includes('tabindex')).toBe(false);
    expect(group.includes('onKeyDown')).toBe(false);
  });

  test('clicking still selects the category (wiring unchanged)', () => {
    expect(
      SOURCE.includes('onClick={() => setSelectedCategory(category)}')
    ).toBe(true);
  });

  test('text-wrap-guard: filter labels never break mid-word', () => {
    // The buttons keep whitespace-nowrap + shrink-0 inside the
    // horizontally scrollable group — a long category label scrolls
    // instead of wrapping mid-word at 360px.
    const group = filterGroupHtml(renderHome());
    expect(group.includes('whitespace-nowrap')).toBe(true);
    expect(group.includes('overflow-x-auto')).toBe(true);
  });
});

describe('category filter source pins (item 265)', () => {
  test('no role="tab" / tablist / aria-selected left in HomePage.tsx', () => {
    expect(SOURCE.includes('role="tab"')).toBe(false);
    expect(SOURCE.includes('role="tablist"')).toBe(false);
    expect(SOURCE.includes('aria-selected')).toBe(false);
  });

  test('the pressed state is wired to the active category', () => {
    expect(SOURCE.includes('aria-pressed={isActive}')).toBe(true);
    expect(SOURCE.includes('role="group"')).toBe(true);
  });
});

describe('«ألعاب» filter isolates the game (cycle 40, 564)', () => {
  // SSR cannot click a toggle button, so this applies the exact
  // matching predicate HomePage.tsx:103-107 uses
  // (selectedCategory === 'الكل' || app.category === selectedCategory)
  // to the real catalog — the rule the component applies.
  const filterBy = (selected: (typeof FILTER_CATEGORIES)[number]) =>
    APPS_CATALOG.filter(
      (app) => selected === 'الكل' || app.category === selected
    );

  test('«ألعاب» shows exactly the two games', () => {
    expect(filterBy('ألعاب').map((a) => a.repo)).toEqual([
      'family-games',
      'sibaq-al-maalumat',
    ]);
  });

  test('«الكل» still shows all eight apps', () => {
    expect(filterBy('الكل').map((a) => a.repo).sort()).toEqual(
      [
        '-AW',
        '-Vibe-coding',
        'abu-jrin-market',
        'sadiq-al-muslim',
        'sibaq-al-maalumat',
        'crash-diagnoser',
        'family-games',
        'phone-agent',
      ].sort()
    );
  });

  test('«أدوات» shows exactly the four tools (restored 2026-12-09: sadiq-al-muslim takes al-rafeeq’s place)', () => {
    // No new «ديني»/«إسلامي» category — صديق المسلم is a daily
    // utility, so it lands in «أدوات» with the other three tools.
    // Mirrors the «ألعاب» isolation test above.
    expect(filterBy('أدوات').map((a) => a.repo).sort()).toEqual(
      ['-AW', 'sadiq-al-muslim', 'crash-diagnoser', 'phone-agent'].sort()
    );
  });

  test('the game carries the «ألعاب» category and its package, no scheme, no web', () => {
    const game = APPS_CATALOG.find((a) => a.repo === 'family-games');
    expect(game !== undefined).toBe(true);
    expect(game!.name).toBe('تحدي العائلة');
    expect(game!.category).toBe('ألعاب');
    expect(game!.iconId).toBe('family-games');
    expect(game!.androidPackage).toBe('com.aistudio.familygames');
    expect(game!.androidScheme).toBe(undefined);
    expect(game!.webUrl).toBe(undefined);
  });
});
