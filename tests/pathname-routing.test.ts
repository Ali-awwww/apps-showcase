// Cycle 16, item 489 — clean /app/<slug> deep-links.
//
// The app is hash-routed: src/App.tsx parseHashRoute() used to read
// only window.location.hash, so opening /app/phone-agent (empty hash)
// loaded the app but showed HOME. Now, when the hash is empty, the
// route is derived from window.location.pathname instead — and the
// URL is canonicalised to the hash form on first load (mirroring the
// existing #/whats-new → #/new canonicalisation).
//
// These tests call the exported parseHashRoute with a minimal
// window.location shim ({ hash, pathname }) — no DOM, no render.
// The not-found card for unknown/retired slugs is the existing
// renderPage() /app/ handling (AppDetailPage «التطبيق غير موجود»),
// reused, not duplicated: pinned at source level below.
import { readFileSync } from 'node:fs';
import { canonicalAppHash, canonicalNewHash, findAppBySlug, parseHashRoute } from '../src/App';

function setLocation(hash: string, pathname: string): void {
  (globalThis as unknown as { window: unknown }).window = {
    location: { hash, pathname },
  };
}

describe('489 — clean pathname deep-links (parseHashRoute)', () => {
  test('pathname /app/phone-agent → the detail route', () => {
    setLocation('', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('pathname /app/muslim-assistant → the detail route (unknown slug; renderPage shows the not-found card)', () => {
    setLocation('', '/app/muslim-assistant');
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
    // The not-found card itself is the existing renderPage() /app/
    // handling, not new code: an unmatched slug renders AppDetailPage
    // with the decoded slug, which shows «التطبيق غير موجود».
    const detail = readFileSync(
      new URL('../src/pages/AppDetailPage.tsx', import.meta.url),
      'utf8'
    );
    expect(detail.includes('التطبيق غير موجود')).toBe(true);
  });

  test('pathname /new → /new; pathname /whats-new → /new (same alias as the hash form)', () => {
    setLocation('', '/new');
    expect(parseHashRoute()).toBe('/new');
    setLocation('', '/whats-new');
    expect(parseHashRoute()).toBe('/new');
  });

  test('pathname /app/ (empty slug), / and anything else → home', () => {
    setLocation('', '/app/');
    expect(parseHashRoute()).toBe('/');
    setLocation('', '/');
    expect(parseHashRoute()).toBe('/');
    setLocation('', '/something-else');
    expect(parseHashRoute()).toBe('/');
  });

  // Launch item 8: '/tutorials' is a real page again (one tutorial per
  // app, from its README) — the cycle-2 removal no longer applies.
  test('pathname /tutorials (and /tutorials/, /TUTORIALS) → /tutorials', () => {
    setLocation('', '/tutorials');
    expect(parseHashRoute()).toBe('/tutorials');
    setLocation('', '/tutorials/');
    expect(parseHashRoute()).toBe('/tutorials');
    setLocation('', '/TUTORIALS');
    expect(parseHashRoute()).toBe('/tutorials');
    setLocation('#/tutorials', '/');
    expect(parseHashRoute()).toBe('/tutorials');
    setLocation('#/tutorials/', '/');
    expect(parseHashRoute()).toBe('/tutorials');
    // Extra segment is not a tutorials route (like /new/extra).
    setLocation('#/tutorials/extra', '/');
    expect(parseHashRoute()).toBe('/tutorials/extra');
  });

  test('hash still wins when both are present', () => {
    // Cycle 17, 497: a hash app slug is now normalised to its
    // canonical clean slug, like a pathname slug — '#/app/-AW' gives
    // the route '/app/AW' (same detail page; the clean slug is the
    // app's canonical link form).
    setLocation('#/app/-AW', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/app/AW');
    setLocation('#/new', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/new');
  });

  // Cycle 23, 545 (fix B — RESEARCH-23 §3, coordinator decision):
  // '#/' means HOME explicitly. The 489 pin's fourth assertion used
  // to pin the 489 repurposing of '#/' as "no hash" (derive from the
  // pathname) — but that repurposing was accidental: before 489 there
  // was no pathname branch, so '#/' could not have resolved to a
  // detail page. Fix B restores the pre-489 meaning, so exactly ONE
  // assertion in this test changes (the fourth: '#/' + deep pathname
  // now expects '/'); the other three are untouched, and the test is
  // renamed to record the new meaning. The pathname derivation now
  // applies to '' and '#' only.
  test("'#/' means home explicitly; '' and '#' still derive from the pathname (545 fix B)", () => {
    setLocation('#/app/phone-agent', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/whats-new', '/');
    expect(parseHashRoute()).toBe('/new');
    setLocation('#', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/');
  });

  test('first load canonicalises a pathname route to the canonical URL (547 approach (b))', () => {
    // PIN CHANGED BY DESIGN in cycle 24 (RESEARCH-24 §3.2): the mount
    // effect no longer assigns window.location.hash — it replaceStates
    // the whole URL to pathname '/' + the canonical hash in one step
    // (approach (b)), then calls setRoute explicitly (replaceState
    // fires no hashchange). The behaviour this pin protects — first
    // load produces the canonical URL — becomes true in full for the
    // first time (the old pin's wording promised the canonical form
    // while only the hash was canonicalised); the pin text is updated
    // to the new mechanism, not kept. The derived-route decision
    // itself is unchanged (still `targetHash = `#${derivedRoute}``).
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    expect(
      appSource.includes("window.location.hash = `#${derivedRoute}`")
    ).toBe(false);
    expect(
      appSource.includes(
        "window.history.replaceState(null, '', canonicalUrl)"
      )
    ).toBe(true);
    expect(appSource.includes('setRoute(parseHashRoute())')).toBe(true);
  });
});

describe('496 — pathname normalisation (parseHashRoute)', () => {
  test('trailing slash: /app/phone-agent/ → the detail route', () => {
    setLocation('', '/app/phone-agent/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('double slash: /app//phone-agent → the detail route', () => {
    setLocation('', '/app//phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('case: /app/Phone-Agent → the detail route (lowercased)', () => {
    setLocation('', '/app/Phone-Agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('extra segment: /app/phone-agent/extra → the detail route', () => {
    setLocation('', '/app/phone-agent/extra');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('combined: /app//Phone-Agent/extra/ → the detail route', () => {
    setLocation('', '/app//Phone-Agent/extra/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('mixed-case clean slugs still resolve (no blind-lowercase regression)', () => {
    // /app/AW, /app/-AW and /app/Vibe-coding resolve at HEAD
    // (verbatim slug matches the repo / clean slug in renderPage).
    // A blind toLowerCase() of the returned slug would break them
    // ('aw' / 'vibe-coding' match nothing) — so the case fold is
    // for matching only, and a match returns the canonical slug.
    setLocation('', '/app/AW');
    expect(parseHashRoute()).toBe('/app/AW');
    setLocation('', '/app/aw');
    expect(parseHashRoute()).toBe('/app/AW');
    setLocation('', '/app/-AW');
    expect(parseHashRoute()).toBe('/app/AW');
    setLocation('', '/app/-aw');
    expect(parseHashRoute()).toBe('/app/AW');
    setLocation('', '/app/Vibe-coding');
    expect(parseHashRoute()).toBe('/app/Vibe-coding');
    setLocation('', '/app/vibe-coding');
    expect(parseHashRoute()).toBe('/app/Vibe-coding');
    setLocation('', '/app/VIBE-CODING');
    expect(parseHashRoute()).toBe('/app/Vibe-coding');
    setLocation('', '/app/-Vibe-coding');
    expect(parseHashRoute()).toBe('/app/Vibe-coding');
  });

  test('unknown slug is still normalised, so the not-found card renders for it', () => {
    // Normalisation happens before matching; an unknown/retired slug
    // is returned (lowercased, first segment) and renderPage() shows
    // the «التطبيق غير موجود» card for it — reuse, do not duplicate.
    setLocation('', '/app/Muslim-Assistant/');
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
    setLocation('', '/app/muslim-assistant/extra');
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
  });

  test('empty-slug shapes still → home (even with extra slashes)', () => {
    setLocation('', '/app//');
    expect(parseHashRoute()).toBe('/');
    setLocation('', '/app///');
    expect(parseHashRoute()).toBe('/');
  });
});

describe('497 — hash-branch normalisation (parseHashRoute)', () => {
  // The hash is the app's CANONICAL route form (clean pathnames are
  // canonicalised TO it on first load), so a trailing slash / case /
  // extra segment in a shared #/app/ link must not hit the not-found
  // card. Same normalisation as the pathname branch (496): strip the
  // trailing slash, collapse double slashes, case-fold at match time,
  // drop extra segments — and '/new/' means '/new' in both branches.
  // (The 12 cases mirror the researcher's qa17-routing-hash.ts probe,
  // with the FIXED expectations — that probe encodes the HEAD buggy
  // behaviour, so it reads 3/12 after this fix, by design.)
  test('hash trailing slash / case / extra segment / double slash → the detail route', () => {
    setLocation('#/app/phone-agent/', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/app/Phone-Agent', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/app/phone-agent/extra', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/app//phone-agent', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('hash raw repo + trailing slash → the canonical clean slug', () => {
    setLocation('#/app/-AW/', '/');
    expect(parseHashRoute()).toBe('/app/AW');
    setLocation('#/app/-Vibe-coding/extra', '/');
    expect(parseHashRoute()).toBe('/app/Vibe-coding');
  });

  test("hash '/new/' and '/whats-new/' → /new", () => {
    setLocation('#/new/', '/');
    expect(parseHashRoute()).toBe('/new');
    setLocation('#/whats-new/', '/');
    expect(parseHashRoute()).toBe('/new');
  });

  test("pathname '/new/' and '/whats-new/' → /new", () => {
    setLocation('', '/new/');
    expect(parseHashRoute()).toBe('/new');
    setLocation('', '/whats-new/');
    expect(parseHashRoute()).toBe('/new');
  });

  test('other hash paths are still returned verbatim (e.g. /tutorials, /new/extra)', () => {
    setLocation('#/tutorials', '/');
    expect(parseHashRoute()).toBe('/tutorials');
    setLocation('#/new/extra', '/');
    expect(parseHashRoute()).toBe('/new/extra');
  });

  test('unknown hash slug is normalised, so the not-found card renders for it', () => {
    setLocation('#/app/Muslim-Assistant/', '/');
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
  });
});

describe('498 — end-to-end routing: URL → parseHashRoute → renderPage matcher', () => {
  // The 496 regression escaped because the tests asserted
  // parseHashRoute() return values ONLY, never the end-to-end match,
  // and covered no capitalised slug. These tests compose the REAL
  // parseHashRoute() with the REAL renderPage() matcher
  // (findAppBySlug, exported from src/App.tsx) — the same
  // composition the app performs — and assert the PAGE decision, not
  // just the route string. No DOM, no render: a full App render
  // needs browser test infra this suite does not have (no
  // jsdom/testing-library in deps); the live-browser check after
  // publish stays the parent's job, as in prior cycles.
  function resolvePage(route: string): string {
    if (route === '/new') return 'page:/new';
    // Launch item 8: '/tutorials' is the tutorials page again, not home.
    if (route === '/tutorials') {
      return 'page:tutorials';
    }
    if (route.startsWith('/app/')) {
      const encodedRepo = route.slice('/app/'.length);
      let decodedRepo = encodedRepo;
      try {
        decodedRepo = decodeURIComponent(encodedRepo);
      } catch {
        decodedRepo = encodedRepo;
      }
      const matched = findAppBySlug(decodedRepo);
      return matched ? `detail:${matched.repo}` : 'not-found-card';
    }
    return 'page:home';
  }

  function expectPage(
    hash: string,
    pathname: string,
    route: string,
    page: string
  ): void {
    setLocation(hash, pathname);
    const gotRoute = parseHashRoute();
    expect(gotRoute).toBe(route);
    expect(resolvePage(gotRoute)).toBe(page);
  }

  test('498 regression: the four capitalised-slug routes reach their detail pages', () => {
    // RESEARCH-17 §6 probe cases (qa17-496-regression.ts, 4/10 on
    // the first 496 fix): all four resolved at HEAD and must keep
    // resolving after normalisation.
    expectPage('', '/app/AW', '/app/AW', 'detail:-AW');
    expectPage('', '/app/-AW', '/app/AW', 'detail:-AW');
    expectPage('', '/app/Vibe-coding', '/app/Vibe-coding', 'detail:-Vibe-coding');
    expectPage('', '/app/-Vibe-coding', '/app/Vibe-coding', 'detail:-Vibe-coding');
    expectPage('', '/app/AW/', '/app/AW', 'detail:-AW');
    expectPage('', '/app/Vibe-coding/', '/app/Vibe-coding', 'detail:-Vibe-coding');
  });

  test('498 regression: lowercase slugs still work, and the 496 case fix holds end-to-end', () => {
    expectPage('', '/app/phone-agent', '/app/phone-agent', 'detail:phone-agent');
    expectPage('', '/app/Phone-Agent', '/app/phone-agent', 'detail:phone-agent');
    expectPage('', '/app/crash-diagnoser', '/app/crash-diagnoser', 'detail:crash-diagnoser');
    expectPage('', '/app/abu-jrin-market', '/app/abu-jrin-market', 'detail:abu-jrin-market');
  });

  test('498: findAppBySlug itself is case-insensitive (both sides folded)', () => {
    // Direct matcher pins: the defence-in-depth half of the fix —
    // even a route that reaches renderPage() unnormalised resolves.
    expect(findAppBySlug('aw')?.repo).toBe('-AW');
    expect(findAppBySlug('AW')?.repo).toBe('-AW');
    expect(findAppBySlug('-aw')?.repo).toBe('-AW');
    expect(findAppBySlug('-AW')?.repo).toBe('-AW');
    expect(findAppBySlug('vibe-coding')?.repo).toBe('-Vibe-coding');
    expect(findAppBySlug('VIBE-CODING')?.repo).toBe('-Vibe-coding');
    expect(findAppBySlug('-Vibe-coding')?.repo).toBe('-Vibe-coding');
    expect(findAppBySlug('Phone-Agent')?.repo).toBe('phone-agent');
    expect(findAppBySlug('phone-agent')?.repo).toBe('phone-agent');
    expect(findAppBySlug('muslim-assistant')).toBe(undefined);
    expect(findAppBySlug('')).toBe(undefined);
  });

  test('497 end-to-end: the 12 hash-probe cases land on the right page', () => {
    // qa17-routing-hash.ts cases, FIXED expectations.
    expectPage('#/app/phone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/AW', '/', '/app/AW', 'detail:-AW');
    expectPage('#/new', '/', '/new', 'page:/new');
    // Launch item 8: the tutorials page, on both branches.
    expectPage('#/tutorials', '/', '/tutorials', 'page:tutorials');
    expectPage('#/tutorials/', '/', '/tutorials', 'page:tutorials');
    expectPage('', '/tutorials', '/tutorials', 'page:tutorials');
    expectPage('', '/tutorials/', '/tutorials', 'page:tutorials');
    expectPage('#/app/phone-agent/', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/Phone-Agent', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/phone-agent/extra', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app//phone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/-AW/', '/', '/app/AW', 'detail:-AW');
    expectPage('#/new/', '/', '/new', 'page:/new');
    expectPage('#/whats-new/', '/', '/new', 'page:/new');
    expectPage('', '/new/', '/new', 'page:/new');
    expectPage('', '/whats-new/', '/new', 'page:/new');
  });

  test('unknown/retired slugs still reach the not-found card end-to-end', () => {
    expectPage('', '/app/muslim-assistant', '/app/muslim-assistant', 'not-found-card');
    expectPage('#/app/Muslim-Assistant/', '/', '/app/muslim-assistant', 'not-found-card');
    expectPage('#/app/not-a-real-app', '/', '/app/not-a-real-app', 'not-found-card');
  });

  test('532 + 534 end-to-end (cycle 18): empty slug → home; capitalised prefix → the detail page', () => {
    // 532: the empty slug lands on HOME on both branches now (the
    // hash branch used to show the not-found card).
    expectPage('#/app/', '/', '/', 'page:home');
    expectPage('#/APP/', '/', '/', 'page:home');
    expectPage('', '/app/', '/', 'page:home');
    // 534: the capitalised PREFIX reaches the detail page on both
    // branches, with the canonical clean slug.
    expectPage('#/APP/phone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/App/phone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('', '/APP/phone-agent', '/app/phone-agent', 'detail:phone-agent');
    expectPage('', '/App/phone-agent', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/APP/AW', '/', '/app/AW', 'detail:-AW');
    expectPage('', '/APP/AW', '/app/AW', 'detail:-AW');
    // …while an unknown slug under a capitalised prefix still gets
    // the not-found card, not home.
    expectPage('#/APP/muslim-assistant', '/', '/app/muslim-assistant', 'not-found-card');
    expectPage('', '/APP/muslim-assistant', '/app/muslim-assistant', 'not-found-card');
  });

  test('renderPage() itself uses the case-insensitive matcher (source pin)', () => {
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    expect(appSource.includes('const matchedApp = findAppBySlug(decodedRepo);')).toBe(true);
  });
});

describe('532 + 534 — cycle 18: empty slug and prefix casing (parseHashRoute)', () => {
  // 532 (coordinator decision: the pathname behaviour wins — /app/
  // is the app-list root, empty slug means "no app selected", so the
  // hash branch returns home like the pathname branch does). 534:
  // the /app/ PREFIX is folded case-insensitively when parsing, in
  // BOTH branches — the slug casing was already fixed by 498, this
  // is the prefix only.
  test('532: hash #/app/ (empty slug) → home, like pathname /app/', () => {
    setLocation('#/app/', '/');
    expect(parseHashRoute()).toBe('/');
    setLocation('#/app//', '/');
    expect(parseHashRoute()).toBe('/');
    setLocation('#/APP/', '/');
    expect(parseHashRoute()).toBe('/');
    setLocation('#/App/', '/');
    expect(parseHashRoute()).toBe('/');
    // The pathname side was already pinned (489, line 51-52) and
    // must stay home too.
    setLocation('', '/app/');
    expect(parseHashRoute()).toBe('/');
    setLocation('', '/APP/');
    expect(parseHashRoute()).toBe('/');
  });

  test('534: all-caps / mixed-case /app/ prefix routes like /app/ (hash branch)', () => {
    setLocation('#/APP/phone-agent', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/App/phone-agent', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/APP/AW', '/');
    expect(parseHashRoute()).toBe('/app/AW');
    setLocation('#/aPp/Vibe-coding', '/');
    expect(parseHashRoute()).toBe('/app/Vibe-coding');
    setLocation('#/APP/phone-agent/', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/APP//phone-agent/extra', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('534: all-caps / mixed-case /app/ prefix routes like /app/ (pathname branch)', () => {
    setLocation('', '/APP/phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('', '/App/phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('', '/APP/AW');
    expect(parseHashRoute()).toBe('/app/AW');
    setLocation('', '/aPp/Vibe-coding');
    expect(parseHashRoute()).toBe('/app/Vibe-coding');
    setLocation('', '/APP/phone-agent/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('', '/APP//phone-agent/extra');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('534: unknown/retired slug with a capitalised prefix still reaches the not-found route, not home', () => {
    setLocation('#/APP/muslim-assistant', '/');
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
    setLocation('', '/APP/muslim-assistant');
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
    setLocation('', '/App/not-a-real-app');
    expect(parseHashRoute()).toBe('/app/not-a-real-app');
  });
});

describe('cycle 19 — O2 /new/ prefix casing + O3 encoded slash in a slug', () => {
  // O2 (QA-18 O2, excluded by SPEC-18 §5): the /new/ PREFIX is
  // folded case-insensitively, like the /app/ prefix was in cycle 18
  // (534). O3 (QA-18 O3, pre-existing at cycle-18 HEAD): an encoded
  // slash in a slug is a slash — SPEC-19 §3 decides it is a defect
  // and fixes it by decoding the path once inside normaliseAppPath.
  // Page decisions use the same resolvePage composition as the 498
  // describe (REAL parseHashRoute + REAL findAppBySlug, the same
  // composition the app performs).
  function resolvePage(route: string): string {
    if (route === '/new') return 'page:/new';
    // Launch item 8: '/tutorials' is the tutorials page again, not home.
    if (route === '/tutorials') {
      return 'page:tutorials';
    }
    if (route.startsWith('/app/')) {
      const encodedRepo = route.slice('/app/'.length);
      let decodedRepo = encodedRepo;
      try {
        decodedRepo = decodeURIComponent(encodedRepo);
      } catch {
        decodedRepo = encodedRepo;
      }
      const matched = findAppBySlug(decodedRepo);
      return matched ? `detail:${matched.repo}` : 'not-found-card';
    }
    return 'page:home';
  }

  function expectPage(
    hash: string,
    pathname: string,
    route: string,
    page: string
  ): void {
    setLocation(hash, pathname);
    const gotRoute = parseHashRoute();
    expect(gotRoute).toBe(route);
    expect(resolvePage(gotRoute)).toBe(page);
  }

  test('O2: /NEW/ (any casing) lands on the What\'s New page, hash + pathname', () => {
    expectPage('#/NEW', '/', '/new', 'page:/new');
    expectPage('#/NEW/', '/', '/new', 'page:/new');
    expectPage('#/New', '/', '/new', 'page:/new');
    expectPage('#/nEw', '/', '/new', 'page:/new');
    expectPage('#/WHATS-NEW', '/', '/new', 'page:/new');
    expectPage('#/Whats-New/', '/', '/new', 'page:/new');
    expectPage('', '/NEW', '/new', 'page:/new');
    expectPage('', '/NEW/', '/new', 'page:/new');
    expectPage('', '/WHATS-NEW', '/new', 'page:/new');
    expectPage('', '/Whats-New/', '/new', 'page:/new');
  });

  test('O2: extra segment after a capitalised /new/ still → home, like /new/extra', () => {
    // Pinned in 497: '#/new/extra' → home. The capitalised form
    // must behave identically — the segments.length === 1 guard is
    // untouched, only the case fold is new.
    expectPage('#/NEW/extra', '/', '/NEW/extra', 'page:home');
    expectPage('', '/NEW/extra', '/', 'page:home');
    expectPage('#/NEW/phone-agent', '/', '/NEW/phone-agent', 'page:home');
  });

  test('O2: lowercase /new/ behaviour is unchanged', () => {
    expectPage('#/new', '/', '/new', 'page:/new');
    expectPage('#/new/', '/', '/new', 'page:/new');
    expectPage('#/whats-new/', '/', '/new', 'page:/new');
    expectPage('', '/new/', '/new', 'page:/new');
    expectPage('#/new/extra', '/', '/new/extra', 'page:home');
  });

  test('O3: encoded slash in a slug is a slash — the detail page, not not-found', () => {
    // The QA-18 O3 case: '#/app/phone-agent%2Fextra' used to show
    // the not-found card. Decoded it is /app/phone-agent/extra,
    // which by the 496/497 extra-segment rule lands on detail.
    expectPage('#/app/phone-agent%2Fextra', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/phone-agent%2fextra', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('', '/app/phone-agent%2Fextra', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/%2Fphone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/phone-agent%2Fmuslim-assistant', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/phone-agent%2F', '/', '/app/phone-agent', 'detail:phone-agent');
  });

  test('O3: %2D canonicalises at parse time now; single decode only', () => {
    // '#/app/phone%2Dagent' already reached the detail page via
    // renderPage's decode; the route string is now canonical too.
    expectPage('#/app/phone%2Dagent', '/', '/app/phone-agent', 'detail:phone-agent');
    // Double-encoded: one decode leaves the literal '%2D', which
    // matches nothing — the QA-18 break-it pin is preserved. (The
    // route string carries the RAW '%252d': an unmatched slug is
    // returned raw, and renderPage's single decode turns it into
    // '%2D' — never into 'phone-agent'.)
    expectPage('#/app/phone%252Dagent', '/', '/app/phone%252dagent', 'not-found-card');
  });

  test('O3: %20, malformed escapes and unknown encoded slugs stay not-found', () => {
    // Same raw-return rule: the route string carries the raw '%20';
    // renderPage decodes it once to a trailing space, which matches
    // nothing.
    expectPage('#/app/phone-agent%20', '/', '/app/phone-agent%20', 'not-found-card');
    expectPage('#/app/phone-agent%2', '/', '/app/phone-agent%2', 'not-found-card');
    expectPage('#/app/%', '/', '/app/%', 'not-found-card');
    expectPage('#/app/muslim%2Dassistant', '/', '/app/muslim%2dassistant', 'not-found-card');
  });

  test('O3: an encoded slash as the whole slug is the empty slug → home', () => {
    // Decoded, '#/app/%2F' is '/app/' — the 532 empty-slug rule
    // (home) applies, on both branches.
    expectPage('#/app/%2F', '/', '/', 'page:home');
    expectPage('', '/app/%2F', '/', 'page:home');
  });
});

describe('539 — query string / second fragment inside the hash (cycle 20)', () => {
  // QA-19 §5 probe (qa19-539.ts): 2/8 pass on the cycle-19 code.
  // A '?' or a second '#' inside the hash is not part of the route —
  // shared links with tracking params ('?utm_source=whatsapp') must
  // land on the page, not on not-found/home. The same expectPage
  // composition as the 498 block (real parseHashRoute + real
  // renderPage matcher).
  function expectPage(
    hash: string,
    pathname: string,
    route: string,
    page: string
  ): void {
    setLocation(hash, pathname);
    const gotRoute = parseHashRoute();
    expect(gotRoute).toBe(route);
    // Page decision, mirroring the 498 resolvePage: /new → the
    // «ما الجديد» page; /app/<slug> → detail or not-found card;
    // anything else → home.
    let gotPage: string;
    if (gotRoute === '/new') {
      gotPage = 'page:/new';
    } else if (gotRoute.startsWith('/app/')) {
      let decodedRepo = gotRoute.slice('/app/'.length);
      try {
        decodedRepo = decodeURIComponent(decodedRepo);
      } catch {
        decodedRepo = gotRoute.slice('/app/'.length);
      }
      const matched = findAppBySlug(decodedRepo);
      gotPage = matched ? `detail:${matched.repo}` : 'not-found-card';
    } else {
      gotPage = 'page:home';
    }
    expect(gotPage).toBe(page);
  }

  test('539: query string on an app hash still reaches the detail page', () => {
    expectPage('#/app/phone-agent?utm_source=whatsapp', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/phone-agent?x=1', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/AW?utm_source=x', '/', '/app/AW', 'detail:-AW');
  });

  test('539: query string on the /new hash still reaches the «ما الجديد» page', () => {
    expectPage('#/new?utm_source=x', '/', '/new', 'page:/new');
    expectPage('#/whats-new?utm_source=x', '/', '/new', 'page:/new');
  });

  test('539: a second fragment inside the hash is not part of the route', () => {
    expectPage('#/app/phone-agent#section', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/app/crash-diagnoser#top', '/', '/app/crash-diagnoser', 'detail:crash-diagnoser');
    expectPage('#/new#top', '/', '/new', 'page:/new');
  });

  test('539: query on the empty slug is still home; bare hash query is home', () => {
    expectPage('#/app/?utm=x', '/', '/', 'page:home');
    expectPage('#?x', '/', '/', 'page:home');
  });

  test('539: an ENCODED ? (%3F) is not stripped — it belongs to the decode domain', () => {
    expectPage('#/app/phone-agent%3Fx', '/', '/app/phone-agent%3fx', 'not-found-card');
  });
});

describe('NB2 — encoded / literal leading slash before /app/ (cycle 20)', () => {
  // QA-19 NB2: '#/%2Fapp%2Fphone-agent' decodes to '//app/phone-agent'
  // and landed home, identically to literal '#//app/phone-agent'.
  // Decision (SPEC-20 §2): defect, not intended — a leading '//' or
  // '%2F' is a redundant separator, not a different route. Collapse
  // leading slashes before the '/app/' prefix check.
  function expectPage(
    hash: string,
    pathname: string,
    route: string,
    page: string
  ): void {
    setLocation(hash, pathname);
    const gotRoute = parseHashRoute();
    expect(gotRoute).toBe(route);
    let gotPage: string;
    if (gotRoute === '/new') {
      gotPage = 'page:/new';
    } else if (gotRoute.startsWith('/app/')) {
      let decodedRepo = gotRoute.slice('/app/'.length);
      try {
        decodedRepo = decodeURIComponent(decodedRepo);
      } catch {
        decodedRepo = gotRoute.slice('/app/'.length);
      }
      const matched = findAppBySlug(decodedRepo);
      gotPage = matched ? `detail:${matched.repo}` : 'not-found-card';
    } else {
      gotPage = 'page:home';
    }
    expect(gotPage).toBe(page);
  }

  test('NB2: encoded slash before /app/ reaches the detail page', () => {
    expectPage('#/%2Fapp%2Fphone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#/%2fapp%2fphone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
  });

  test('NB2: literal double / triple leading slash before /app/ reaches the detail page', () => {
    expectPage('#//app/phone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
    expectPage('#///app/phone-agent', '/', '/app/phone-agent', 'detail:phone-agent');
  });

  test('NB2: the pathname branch collapses leading slashes too', () => {
    expectPage('', '//app/phone-agent', '/app/phone-agent', 'detail:phone-agent');
  });

  test('NB2: encoded / literal leading slash on the empty slug is still home', () => {
    expectPage('#/%2Fapp%2F', '/', '/', 'page:home');
    expectPage('#//app/', '/', '/', 'page:home');
  });

  test('NB2: a retired slug stays not-found under the collapse', () => {
    expectPage('#/%2Fapp%2Fmuslim-assistant', '/', '/app/muslim-assistant', 'not-found-card');
    expectPage('#//app/muslim-assistant', '/', '/app/muslim-assistant', 'not-found-card');
  });

  test('NB2: the double-decode pin holds under the collapse', () => {
    // One decode leaves the literal '%2D', which matches nothing —
    // the route string must carry the re-encoded '%252d', so
    // renderPage's single decode restores '%2D', never 'phone-agent'.
    expectPage('#/%2Fapp%2Fphone%252Dagent', '/', '/app/phone%252dagent', 'not-found-card');
  });
});

describe('542 — encoded / literal leading slash before /new/ (cycle 21)', () => {
  // Backlog 542 (QA-20 §4): '#/%2Fnew' landed home while its literal
  // twin '#//new' reached «ما الجديد» — the NB2 collapse (cycle 20)
  // was applied to the /app/ prefix path but not the /new/ route.
  // Decision (SPEC-21 §2): defect, not intended — a leading '//' or
  // '%2F' is a redundant separator, not a different route. Collapse
  // leading slashes on the decoded path in normaliseNewPath, mirroring
  // NB2. Same expectPage composition as the NB2 block (real
  // parseHashRoute + real renderPage matcher).
  function expectPage(
    hash: string,
    pathname: string,
    route: string,
    page: string
  ): void {
    setLocation(hash, pathname);
    const gotRoute = parseHashRoute();
    expect(gotRoute).toBe(route);
    let gotPage: string;
    if (gotRoute === '/new') {
      gotPage = 'page:/new';
    } else if (gotRoute.startsWith('/app/')) {
      let decodedRepo = gotRoute.slice('/app/'.length);
      try {
        decodedRepo = decodeURIComponent(decodedRepo);
      } catch {
        decodedRepo = gotRoute.slice('/app/'.length);
      }
      const matched = findAppBySlug(decodedRepo);
      gotPage = matched ? `detail:${matched.repo}` : 'not-found-card';
    } else {
      gotPage = 'page:home';
    }
    expect(gotPage).toBe(page);
  }

  test('542: encoded slash before /new/ reaches the «ما الجديد» page', () => {
    expectPage('#/%2Fnew', '/', '/new', 'page:/new');
    expectPage('#/%2fnew', '/', '/new', 'page:/new');
    expectPage('#/%2Fwhats-new', '/', '/new', 'page:/new');
    expectPage('#/%2FNEW', '/', '/new', 'page:/new');
    expectPage('#/%2FWhats-New', '/', '/new', 'page:/new');
  });

  test('542: literal double / triple leading slash before /new/ still reaches the page (re-pin)', () => {
    expectPage('#//new', '/', '/new', 'page:/new');
    expectPage('#///new', '/', '/new', 'page:/new');
    expectPage('#//whats-new', '/', '/new', 'page:/new');
  });

  test('542: the pathname branch collapses the encoded / literal leading slash too', () => {
    expectPage('', '/%2Fnew', '/new', 'page:/new');
    expectPage('', '//new', '/new', 'page:/new');
    expectPage('', '/%2Fwhats-new', '/new', 'page:/new');
  });

  test('542: an extra segment after an encoded /new/ still → home', () => {
    expectPage('#/%2Fnew/extra', '/', '/%2Fnew/extra', 'page:home');
    expectPage('#/new%2Fextra', '/', '/new%2Fextra', 'page:home');
    expectPage('', '/%2Fnew/extra', '/', 'page:home');
  });

  test('542: a double-encoded slash before /new/ stays home (one decode only)', () => {
    // One decode leaves the literal '%2Fnew', which matches neither
    // 'new' nor 'whats-new' — the one-decode-total invariant, same
    // pin class as the '%252D' pin in cycles 19/20.
    expectPage('#/%252Fnew', '/', '/%252Fnew', 'page:home');
  });

  test('542: query / second fragment on the encoded /new/ form still reaches the page', () => {
    expectPage('#/%2Fnew?utm=x', '/', '/new', 'page:/new');
    expectPage('#/%2Fnew#top', '/', '/new', 'page:/new');
  });

  test('542: an encoded slash as the trailing slash of /new/ still reaches the page', () => {
    // Decoded, '#/new%2F' is '/new/' — one segment — like literal '#/new/'.
    expectPage('#/new%2F', '/', '/new', 'page:/new');
  });
});

describe('543 — canonical /new rewrite helper (cycle 22)', () => {
  // Backlog 543 (N1 from cycle 20): the first-load effect and the
  // hashchange handler rewrote the address bar to '#/new' ONLY for
  // the exact hashes '#/whats-new' / '#whats-new'. Routing already
  // resolved every form below to /new (539 strips ?/# suffixes, 542
  // decodes + collapses the encoded leading slash), so the page was
  // right — only the address bar kept the non-canonical form.
  // Decision (SPEC-22 §2): gate the rewrite on the RESOLVED route —
  // rewrite whenever the hash resolves to /new and is not already
  // exactly '#/new'. The decision is the pure exported helper
  // canonicalNewHash (hash string → '#/new' or null), so it is
  // unit-testable with no DOM: this closes the N1 note's "no test
  // covers the canonicalisation effects" gap for the DECISION; the
  // two one-line call sites are pinned at source level below, the
  // same style as the 489 first-load pin.
  test('543: every /new-resolving form rewrites to #/new', () => {
    // The alias itself (was already rewritten at HEAD).
    expect(canonicalNewHash('#/whats-new')).toBe('#/new');
    expect(canonicalNewHash('#whats-new')).toBe('#/new');
    // Alias + query / second fragment (539 cut, then alias).
    expect(canonicalNewHash('#/whats-new?utm=x')).toBe('#/new');
    expect(canonicalNewHash('#/whats-new#top')).toBe('#/new');
    // Encoded alias (542 decode+collapse, then alias).
    expect(canonicalNewHash('#/%2Fwhats-new')).toBe('#/new');
    expect(canonicalNewHash('#/%2Fwhats-new?utm=x')).toBe('#/new');
    // Encoded /new/ (542 decode+collapse).
    expect(canonicalNewHash('#/%2Fnew')).toBe('#/new');
    expect(canonicalNewHash('#/%2Fnew?utm=x')).toBe('#/new');
    expect(canonicalNewHash('#/%2Fnew#top')).toBe('#/new');
    // /new/ itself + query / second fragment (539 cut).
    expect(canonicalNewHash('#/new?utm=x')).toBe('#/new');
    expect(canonicalNewHash('#/new#top')).toBe('#/new');
    // Rule consequences (SPEC-22 §7): trailing slash, case fold,
    // and the no-slash form all resolve to /new, so they rewrite.
    expect(canonicalNewHash('#/new/')).toBe('#/new');
    expect(canonicalNewHash('#/whats-new/')).toBe('#/new');
    expect(canonicalNewHash('#/NEW?utm=x')).toBe('#/new');
    expect(canonicalNewHash('#new')).toBe('#/new');
  });

  test('543: guards — no rewrite when the hash does not resolve to /new, or is already canonical', () => {
    // Already canonical: the loop guard — setting the hash to '#/new'
    // re-fires hashchange, and the helper must return null on the
    // second pass, or the rewrite would loop forever.
    expect(canonicalNewHash('#/new')).toBe(null);
    // Double-encoded slash stays home (one-decode-total invariant,
    // the 542 pin): one decode leaves the literal '%2Fnew'.
    expect(canonicalNewHash('#/%252Fnew')).toBe(null);
    // Extra segment stays home (segments.length === 1 guard).
    expect(canonicalNewHash('#/new/extra')).toBe(null);
    expect(canonicalNewHash('#/whats-new/extra')).toBe(null);
    expect(canonicalNewHash('#/new%2Fextra')).toBe(null);
    // Not a /new route at all.
    expect(canonicalNewHash('#/app/phone-agent')).toBe(null);
    expect(canonicalNewHash('#/tutorials')).toBe(null);
    // No hash route to canonicalise (the first-load effect's
    // pathname → hash branch still handles these).
    expect(canonicalNewHash('')).toBe(null);
    expect(canonicalNewHash('#')).toBe(null);
    expect(canonicalNewHash('#/')).toBe(null);
  });

  test('543: the helper agrees with the page the user actually sees (expectPage composition)', () => {
    // For every firing form, the route really is /new; for every
    // guard, the route really is NOT /new. The helper must never
    // disagree with parseHashRoute — the rewrite decision IS the
    // resolved route.
    const firing: Array<[string, string]> = [
      ['#/whats-new', '/new'],
      ['#whats-new', '/new'],
      ['#/whats-new?utm=x', '/new'],
      ['#/whats-new#top', '/new'],
      ['#/%2Fwhats-new', '/new'],
      ['#/%2Fwhats-new?utm=x', '/new'],
      ['#/%2Fnew', '/new'],
      ['#/%2Fnew?utm=x', '/new'],
      ['#/%2Fnew#top', '/new'],
      ['#/new?utm=x', '/new'],
      ['#/new#top', '/new'],
      ['#/new/', '/new'],
      ['#/whats-new/', '/new'],
      ['#/NEW?utm=x', '/new'],
      ['#new', '/new'],
    ];
    for (const [hash, route] of firing) {
      setLocation(hash, '/');
      expect(parseHashRoute()).toBe(route);
      expect(canonicalNewHash(hash)).toBe('#/new');
    }
    const guards: Array<[string, string]> = [
      ['#/%252Fnew', '/%252Fnew'],
      ['#/new/extra', '/new/extra'],
      ['#/whats-new/extra', '/whats-new/extra'],
      ['#/new%2Fextra', '/new%2Fextra'],
      ['#/app/phone-agent', '/app/phone-agent'],
      ['#/tutorials', '/tutorials'],
    ];
    for (const [hash, route] of guards) {
      setLocation(hash, '/');
      expect(parseHashRoute()).toBe(route);
      expect(canonicalNewHash(hash)).toBe(null);
    }
  });

  test('543: BOTH useEffect sites call the helper, and the old exact-match conditions are gone', () => {
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    // Two call sites: the first-load effect and the hashchange
    // handler — no other place decides the rewrite.
    const calls = appSource.split('canonicalNewHash(window.location.hash)');
    expect(calls.length - 1).toBe(2);
    // The old conditions matched only the two exact alias strings
    // and missed every suffixed form in the fires table above.
    expect(
      appSource.includes("window.location.hash === '#/whats-new'")
    ).toBe(false);
    expect(
      appSource.includes("window.location.hash === '#whats-new'")
    ).toBe(false);
    // The helper is exported and pure: it takes the hash string and
    // returns the canonical hash or null (no window access inside).
    const helperStart = appSource.indexOf(
      'export function canonicalNewHash(hash: string)'
    );
    expect(helperStart).toBeGreaterThan(-1);
    const helperEnd = appSource.indexOf('\n}\n', helperStart);
    const helperBody = appSource.slice(helperStart, helperEnd);
    expect(helperBody.includes('window.')).toBe(false);
  });
});

describe('544 — canonical /app/ rewrite helper (cycle 23)', () => {
  // Backlog 544 (the 543 family, on the /app/ path): after the 543
  // fix (cycle 22) there is no rewrite logic for app routes —
  // '#/app/phone-agent/', '#/APP/phone-agent', '#/app//phone-agent'
  // and '#/app/phone-agent?utm=x' all display the detail page
  // correctly (routing normalises them) but the address bar keeps the
  // non-canonical form. Decision (SPEC-23 §2): a second PURE exported
  // helper on the 543 pattern, canonicalAppHash (hash string →
  // '#/app/<canonical-slug>' or null), gating on the RESOLVED route
  // via cleanHashPath + normaliseAppPath, with a HARD guard that it
  // NEVER rewrites unknown/retired slugs (gated on findAppBySlug,
  // because normaliseAppPath returns an unknown slug lowercased and
  // raw — indistinguishable from a known lowercase slug by its return
  // value alone). Routing behaviour is unchanged: this only decides
  // the address-bar rewrite.
  test('544: every non-canonical /app/ form rewrites to the canonical hash', () => {
    // Trailing slash.
    expect(canonicalAppHash('#/app/phone-agent/')).toBe('#/app/phone-agent');
    expect(canonicalAppHash('#/app/AW/')).toBe('#/app/AW');
    // Capitalised prefix / slug casing (534 + 498).
    expect(canonicalAppHash('#/APP/phone-agent')).toBe('#/app/phone-agent');
    expect(canonicalAppHash('#/App/Phone-Agent')).toBe('#/app/phone-agent');
    expect(canonicalAppHash('#/APP/AW')).toBe('#/app/AW');
    // Double slash.
    expect(canonicalAppHash('#/app//phone-agent')).toBe('#/app/phone-agent');
    // Query string / second fragment (539 cut).
    expect(canonicalAppHash('#/app/phone-agent?utm=x')).toBe('#/app/phone-agent');
    expect(canonicalAppHash('#/app/phone-agent#top')).toBe('#/app/phone-agent');
    expect(canonicalAppHash('#/APP/AW?utm=x')).toBe('#/app/AW');
    // Raw repo name → clean slug.
    expect(canonicalAppHash('#/app/-AW')).toBe('#/app/AW');
    expect(canonicalAppHash('#/app/-AW/')).toBe('#/app/AW');
    expect(canonicalAppHash('#/app/-Vibe-coding/extra')).toBe('#/app/Vibe-coding');
    // Rule consequence (SPEC-23 §7): the extra-segment rule already
    // resolves to the detail page, so the address bar canonicalises.
    expect(canonicalAppHash('#/app/phone-agent/extra')).toBe('#/app/phone-agent');
    // Encoded forms (O3 decode, NB2 collapse).
    expect(canonicalAppHash('#/app/phone%2Dagent')).toBe('#/app/phone-agent');
    expect(canonicalAppHash('#/%2Fapp%2Fphone-agent')).toBe('#/app/phone-agent');
    expect(canonicalAppHash('#/%2Fapp%2Fphone-agent?utm=x')).toBe('#/app/phone-agent');
  });

  test('544: guards — no rewrite when the hash is already canonical or the slug is unknown/retired', () => {
    // Already canonical: the loop guard — setting the hash to the
    // canonical form re-fires hashchange, and the helper must return
    // null on the second pass, or the rewrite would loop forever.
    expect(canonicalAppHash('#/app/phone-agent')).toBe(null);
    expect(canonicalAppHash('#/app/AW')).toBe(null);
    expect(canonicalAppHash('#/app/Vibe-coding')).toBe(null);
    // Unknown/retired slugs are NEVER rewritten — the not-found card
    // shows the slug as written.
    expect(canonicalAppHash('#/app/muslim-assistant')).toBe(null);
    expect(canonicalAppHash('#/APP/muslim-assistant')).toBe(null);
    expect(canonicalAppHash('#/app/Muslim-Assistant/')).toBe(null);
    expect(canonicalAppHash('#/app/not-a-real-app')).toBe(null);
    expect(canonicalAppHash('#/app/not-a-real-app?utm=x')).toBe(null);
    // Double-encoded slug stays not-found (one-decode-total
    // invariant): findAppBySlug finds nothing, so no rewrite.
    expect(canonicalAppHash('#/app/phone%252Dagent')).toBe(null);
    // Empty slug → home, not an app route.
    expect(canonicalAppHash('#/app/')).toBe(null);
    expect(canonicalAppHash('#/app/?utm=x')).toBe(null);
    expect(canonicalAppHash('#/APP/')).toBe(null);
    // Not an /app/ route at all (the 543 helper owns /new).
    expect(canonicalAppHash('#/new')).toBe(null);
    expect(canonicalAppHash('#/whats-new')).toBe(null);
    expect(canonicalAppHash('#/tutorials')).toBe(null);
    // No hash route to canonicalise (the first-load effect's
    // pathname → hash branch still handles these).
    expect(canonicalAppHash('')).toBe(null);
    expect(canonicalAppHash('#')).toBe(null);
    expect(canonicalAppHash('#/')).toBe(null);
  });

  test('544: the helper agrees with the page the user actually sees (expectPage composition)', () => {
    // For every firing form, the route really is that app route; for
    // every guard, the route really is NOT that app route. The helper
    // must never disagree with parseHashRoute — the rewrite decision
    // IS the resolved route.
    const firing: Array<[string, string]> = [
      ['#/app/phone-agent/', '/app/phone-agent'],
      ['#/APP/phone-agent', '/app/phone-agent'],
      ['#/App/Phone-Agent', '/app/phone-agent'],
      ['#/APP/AW', '/app/AW'],
      ['#/app//phone-agent', '/app/phone-agent'],
      ['#/app/phone-agent?utm=x', '/app/phone-agent'],
      ['#/app/phone-agent#top', '/app/phone-agent'],
      ['#/APP/AW?utm=x', '/app/AW'],
      ['#/app/-AW', '/app/AW'],
      ['#/app/-AW/', '/app/AW'],
      ['#/app/-Vibe-coding/extra', '/app/Vibe-coding'],
      ['#/app/phone-agent/extra', '/app/phone-agent'],
      ['#/app/phone%2Dagent', '/app/phone-agent'],
      ['#/%2Fapp%2Fphone-agent', '/app/phone-agent'],
      ['#/%2Fapp%2Fphone-agent?utm=x', '/app/phone-agent'],
    ];
    for (const [hash, route] of firing) {
      setLocation(hash, '/');
      expect(parseHashRoute()).toBe(route);
      expect(canonicalAppHash(hash)).toBe(`#${route}`);
    }
    const guards: Array<[string, string]> = [
      ['#/app/muslim-assistant', '/app/muslim-assistant'],
      ['#/APP/muslim-assistant', '/app/muslim-assistant'],
      ['#/app/Muslim-Assistant/', '/app/muslim-assistant'],
      ['#/app/not-a-real-app', '/app/not-a-real-app'],
      ['#/app/not-a-real-app?utm=x', '/app/not-a-real-app'],
      ['#/app/phone%252Dagent', '/app/phone%252dagent'],
      ['#/app/', '/'],
      ['#/app/?utm=x', '/'],
      ['#/new', '/new'],
      ['#/whats-new', '/new'],
      ['#/tutorials', '/tutorials'],
    ];
    for (const [hash, route] of guards) {
      setLocation(hash, '/');
      expect(parseHashRoute()).toBe(route);
      expect(canonicalAppHash(hash)).toBe(null);
    }
  });

  test('544: BOTH useEffect sites call the helper, and the helper is pure', () => {
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    // Two call sites: the first-load effect and the hashchange
    // handler — no other place decides the rewrite.
    const calls = appSource.split('canonicalAppHash(window.location.hash)');
    expect(calls.length - 1).toBe(2);
    // The helper is exported and pure: it takes the hash string and
    // returns the canonical hash or null (no window access inside).
    const helperStart = appSource.indexOf(
      'export function canonicalAppHash(hash: string)'
    );
    expect(helperStart).toBeGreaterThan(-1);
    const helperEnd = appSource.indexOf('\n}\n', helperStart);
    const helperBody = appSource.slice(helperStart, helperEnd);
    expect(helperBody.includes('window.')).toBe(false);
    // The unknown-slug guard is in the helper: it gates on the
    // catalog matcher, not on the normaliser's return value alone.
    expect(helperBody.includes('findAppBySlug')).toBe(true);
  });
});

describe('545 — #/ means home explicitly (cycle 23, fix B)', () => {
  // Backlog 545 (HIGH): navigate('/') sets hash '#/', but
  // parseHashRoute() treated '#/' as "no hash" and fell through to the
  // pathname branch, so after a clean-pathname entry the Home buttons
  // never left the detail page (scenarios B/C/D/F stuck, A/E ok —
  // RED probe review/qa23-545-red.ts). Decision (RESEARCH-23 §3,
  // coordinator decision): fix B — '#/' means HOME explicitly,
  // restoring its pre-489 meaning. The guard becomes "no hash" =
  // '' / '#' only; exactly ONE 489 pin assertion changed (the fourth
  // in the test above, now renamed). The first-load effect's '#/'
  // entry stays as written — its inner `derivedRoute !== '/'` guard
  // makes it a no-op for '#/' (parseHashRoute() now returns '/'), so
  // a bookmarked or refreshed '#/' home URL is NOT re-canonicalised
  // to the detail hash; that guard is pinned at source level below.
  test("545: '#/' means home whatever the pathname is", () => {
    setLocation('#/', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/');
    setLocation('#/', '/new');
    expect(parseHashRoute()).toBe('/');
    setLocation('#/', '/');
    expect(parseHashRoute()).toBe('/');
    setLocation('#/', '/app/AW');
    expect(parseHashRoute()).toBe('/');
    // After the 539 cut, a tracking suffix on a home link is still
    // home (RESEARCH-23 §3 guard note).
    setLocation('#/?utm=x', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/');
    setLocation('#/#top', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/');
  });

  test("545: '' and '#' still derive the route from the pathname (489 behaviour preserved)", () => {
    setLocation('#', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#', '/new');
    expect(parseHashRoute()).toBe('/new');
    setLocation('', '/new');
    expect(parseHashRoute()).toBe('/new');
    setLocation('#', '/');
    expect(parseHashRoute()).toBe('/');
    setLocation('', '/');
    expect(parseHashRoute()).toBe('/');
  });

  test('545: the Home click now reaches home from every entry (navigate + hashchange composition)', () => {
    // Exact transcription of navigate('/') + the hashchange handler's
    // setRoute(parseHashRoute()), composed with the REAL
    // parseHashRoute — the same simulation as review/qa23-545-red.ts.
    function navigateHome(): string {
      const loc = (
        globalThis as unknown as {
          window: { location: { hash: string; pathname: string } };
        }
      ).window.location;
      const targetHash = '#/';
      if (loc.hash !== targetHash) {
        loc.hash = targetHash;
      }
      return parseHashRoute();
    }
    function expectHome(hash: string, pathname: string): void {
      setLocation(hash, pathname);
      expect(navigateHome()).toBe('/');
    }
    // A: hash entry, pathname '/'. B: clean entry post-canonicalisation.
    // C: clean entry pre-canonicalisation. D: clean /new post-canon.
    // E: control. F: clean /new pre-canonicalisation.
    expectHome('#/app/phone-agent', '/');
    expectHome('#/app/phone-agent', '/app/phone-agent');
    expectHome('', '/app/phone-agent');
    expectHome('#/new', '/new');
    expectHome('#/app/AW', '/');
    expectHome('', '/new');
  });

  test('545: a bookmarked / refreshed #/ home URL stays home through the first-load effect', () => {
    // Scenario G: the user clicked Home (URL …/app/phone-agent#/), then
    // refreshed (or bookmarked the URL). The mount effect must NOT
    // re-canonicalise the deep pathname back to the detail hash: its
    // inner `derivedRoute !== '/'` guard makes the '#/' entry a no-op
    // for the hash, because parseHashRoute() now returns '/' for '#/'.
    // TRANSCRIPTION CHANGED BY DESIGN in cycle 24 (RESEARCH-24 §3.2):
    // the mount effect is now approach (b) — one replaceState to the
    // canonical URL (pathname '/' + canonical hash) plus an explicit
    // setRoute — so the URL after mount is '/#/', not the entry's
    // '/app/phone-agent#/'. (This transcription omits the
    // search-preservation: search is '' in every case here; the 547
    // block's full-fidelity harness pins search separately.)
    // Exact transcription of the first-load effect, composed with the
    // REAL helpers.
    function mountEffect(): string {
      const loc = (
        globalThis as unknown as {
          window: { location: { hash: string; pathname: string } };
        }
      ).window.location;
      const hash = loc.hash;
      const newHash = canonicalNewHash(hash);
      const appHash = canonicalAppHash(hash);
      let targetHash: string | null = null;
      if (newHash) {
        targetHash = newHash;
      } else if (appHash) {
        targetHash = appHash;
      } else if (!hash || hash === '#' || hash === '#/') {
        const derivedRoute = parseHashRoute();
        if (derivedRoute !== '/') {
          targetHash = `#${derivedRoute}`;
        }
      }
      const canonicalHash = targetHash ?? hash;
      const canonicalUrl = `/${canonicalHash}`;
      const currentUrl = `${loc.pathname}${hash}`;
      if (canonicalUrl !== currentUrl) {
        // replaceState: pathname '/' + canonical hash, no event;
        // then setRoute(parseHashRoute()) explicitly.
        setLocation(canonicalHash, '/');
      }
      return parseHashRoute();
    }
    function getLoc(): { hash: string; pathname: string } {
      return (
        globalThis as unknown as {
          window: { location: { hash: string; pathname: string } };
        }
      ).window.location;
    }
    setLocation('#/', '/app/phone-agent');
    expect(mountEffect()).toBe('/');
    expect(getLoc().pathname).toBe('/');
    expect(getLoc().hash).toBe('#/');
    setLocation('#/', '/new');
    expect(mountEffect()).toBe('/');
    expect(getLoc().pathname).toBe('/');
    expect(getLoc().hash).toBe('#/');
    // Controls: a hash-less clean deep link still canonicalises to
    // the detail hash on mount (489 behaviour, unchanged) — and now
    // to the canonical URL, not just the canonical hash.
    setLocation('', '/app/phone-agent');
    expect(mountEffect()).toBe('/app/phone-agent');
    expect(getLoc().pathname).toBe('/');
    expect(getLoc().hash).toBe('#/app/phone-agent');
    setLocation('#', '/app/phone-agent');
    expect(mountEffect()).toBe('/app/phone-agent');
    expect(getLoc().pathname).toBe('/');
    expect(getLoc().hash).toBe('#/app/phone-agent');
  });

  test('545: the mount effect keeps its derivedRoute guard (source pin)', () => {
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    // The inner guard is what makes the effect's '#/' entry a no-op
    // under fix B — without it, a refreshed '#/' home URL would be
    // re-canonicalised to the detail hash.
    expect(appSource.includes("if (derivedRoute !== '/')")).toBe(true);
  });
});

describe('547 — stale entry pathname reset to the root (cycle 24)', () => {
  // Backlog 547 (HIGH, remainder of 545, found by the cycle-23 N6
  // live-browser check): hash-only routing never touched
  // window.location.pathname, so after a clean-pathname entry the bar
  // kept the deep pathname — '/app/phone-agent#/app/phone-agent'
  // after the first-load canonicalisation, '/app/phone-agent#/'
  // after a Home click. The page was right (545 fix B); the URL was
  // wrong. The defect generalises beyond Home (RESEARCH-24 §1.5):
  // '/new' and detail navigation after a clean entry also left hybrid
  // URLs ('/app/phone-agent#/new'). Decision (SPEC-24 §3, as aligned
  // to RESEARCH-24 approach (b) generalised): on first load, ONE
  // history.replaceState to the canonical URL — pathname '/' +
  // canonical hash — in the mount effect only, plus an explicit
  // setRoute (replaceState fires no hashchange); the navigate()
  // reset is kept as belt-and-braces only (unreachable once mount
  // runs, harmless if kept — RESEARCH-24 §2.4). replaceState (not
  // pushState): no new entry, no event, Back behaviour unchanged.
  //
  // Same technique as the 545 block: a fake browser (history entries
  // + a replaceState that edits the current entry in place, fires no
  // event, creates no entry) with exact transcriptions of navigate()
  // and the mount effect, composed with the REAL parseHashRoute /
  // canonicalNewHash / canonicalAppHash. The same simulation as
  // review/qa24-547-red.ts (RED on HEAD: 9 scenarios wrong).
  type Entry = { pathname: string; hash: string; search: string };
  let entries: Entry[] = [{ pathname: '/', hash: '', search: '' }];
  let entryIndex = 0;
  let route = '/';
  let replaceStateCalls = 0;

  function cur(): Entry {
    return entries[entryIndex];
  }
  function syncWindow(): void {
    setLocation(cur().hash, cur().pathname);
  }
  function setHash(hash: string): void {
    if (cur().hash === hash) return;
    entries = entries.slice(0, entryIndex + 1);
    entries.push({ pathname: cur().pathname, hash, search: cur().search });
    entryIndex++;
    syncWindow();
    handleHashChange();
  }
  function replaceState(url: string): void {
    replaceStateCalls++;
    const hashAt = url.indexOf('#');
    const withoutHash = hashAt === -1 ? url : url.slice(0, hashAt);
    const hash = hashAt === -1 ? '' : url.slice(hashAt);
    const searchAt = withoutHash.indexOf('?');
    const pathname =
      searchAt === -1 ? withoutHash : withoutHash.slice(0, searchAt);
    const search = searchAt === -1 ? '' : withoutHash.slice(searchAt);
    entries[entryIndex] = { pathname, hash, search };
    syncWindow();
  }
  function handleHashChange(): void {
    const newHash = canonicalNewHash(cur().hash);
    if (newHash) {
      setHash(newHash);
      return;
    }
    const appHash = canonicalAppHash(cur().hash);
    if (appHash) {
      setHash(appHash);
      return;
    }
    route = parseHashRoute();
  }
  function mountEffect(): void {
    const hash = cur().hash;
    const newHash = canonicalNewHash(hash);
    const appHash = canonicalAppHash(hash);
    let targetHash: string | null = null;
    if (newHash) {
      targetHash = newHash;
    } else if (appHash) {
      targetHash = appHash;
    } else if (!hash || hash === '#' || hash === '#/') {
      const derivedRoute = parseHashRoute();
      if (derivedRoute !== '/') {
        targetHash = `#${derivedRoute}`;
      }
    }
    const canonicalHash = targetHash ?? hash;
    const canonicalUrl = `/${cur().search}${canonicalHash}`;
    const currentUrl = `${cur().pathname}${cur().search}${hash}`;
    if (canonicalUrl !== currentUrl) {
      replaceState(canonicalUrl);
      route = parseHashRoute();
    }
  }
  function navigate(path: string): void {
    const targetHash = `#${path.startsWith('/') ? path : `/${path}`}`;
    if (cur().hash !== targetHash) {
      setHash(targetHash);
    } else {
      route = parseHashRoute();
    }
    if (cur().pathname !== '/') {
      replaceState(`/${cur().search}${cur().hash}`);
    }
  }
  function load(hash: string, pathname: string, search = ''): void {
    entries = [{ pathname, hash, search }];
    entryIndex = 0;
    replaceStateCalls = 0;
    syncWindow();
    route = parseHashRoute();
    mountEffect();
  }
  function back(): void {
    if (entryIndex > 0) {
      entryIndex--;
      syncWindow();
      route = parseHashRoute();
    }
  }
  function url(): string {
    return `${cur().pathname}${cur().search}${cur().hash}`;
  }
  function resolvePage(r: string): string {
    if (r === '/new') return 'page:/new';
    if (r.startsWith('/app/')) {
      let decodedRepo = r.slice('/app/'.length);
      try {
        decodedRepo = decodeURIComponent(decodedRepo);
      } catch {
        decodedRepo = r.slice('/app/'.length);
      }
      const matched = findAppBySlug(decodedRepo);
      return matched ? `detail:${matched.repo}` : 'not-found-card';
    }
    return 'page:home';
  }
  function expectUrlAndPage(wantUrl: string, wantPage: string): void {
    expect(url()).toBe(wantUrl);
    expect(resolvePage(route)).toBe(wantPage);
  }

  test('547: a clean deep-link entry canonicalises the bar to /#/app/<slug>', () => {
    load('', '/app/phone-agent');
    expectUrlAndPage('/#/app/phone-agent', 'detail:phone-agent');
    load('', '/app/AW');
    expectUrlAndPage('/#/app/AW', 'detail:-AW');
    load('', '/new');
    expectUrlAndPage('/#/new', 'page:/new');
  });

  test('547: an unknown slug keeps its hash exactly as written — only the pathname is reset', () => {
    // The not-found card shows the slug as written, so the reset must
    // never touch the hash (the 544 guard, in its pathname form).
    load('', '/app/muslim-assistant');
    expectUrlAndPage('/#/app/muslim-assistant', 'not-found-card');
    load('', '/app/Muslim-Assistant/');
    expectUrlAndPage('/#/app/muslim-assistant', 'not-found-card');
    load('#/app/not-a-real-app', '/app/phone-agent');
    expectUrlAndPage('/#/app/not-a-real-app', 'not-found-card');
  });

  test('547: a bookmarked home URL with a deep pathname resets to /#/', () => {
    // The first-load chain no-ops here (derivedRoute is '/', the
    // inner guard blocks) — the reset alone fixes the bar.
    load('#/', '/app/phone-agent');
    expectUrlAndPage('/#/', 'page:home');
    load('#/', '/new');
    expectUrlAndPage('/#/', 'page:home');
  });

  test('547: location.search is preserved by the canonicalisation (RESEARCH-24 §2.1)', () => {
    // Nothing in the app reads search, but dropping user-visible
    // params (e.g. utm) would be a behaviour change — a recorded
    // decision: the canonical URL keeps the search, before the hash.
    load('', '/app/phone-agent', '?utm_source=whatsapp');
    expectUrlAndPage('/?utm_source=whatsapp#/app/phone-agent', 'detail:phone-agent');
    // ...and the canonicalised URL is stable: a refresh there is a
    // no-op (no rewrite, no loop).
    load(cur().hash, cur().pathname, cur().search);
    expectUrlAndPage('/?utm_source=whatsapp#/app/phone-agent', 'detail:phone-agent');
    expect(replaceStateCalls).toBe(0);
    // No search at all stays no search (no '?' is ever added).
    load('', '/new');
    expectUrlAndPage('/#/new', 'page:/new');
  });

  test('547: the Home click leaves the canonical home URL, and a refresh keeps it', () => {
    // The N6 case, end to end: entry → mount → logo click → refresh.
    load('', '/app/phone-agent');
    navigate('/');
    expectUrlAndPage('/#/', 'page:home');
    // Refresh: re-run the mount on the post-click URL.
    load(cur().hash, cur().pathname);
    expectUrlAndPage('/#/', 'page:home');
    // Same from a clean /new entry.
    load('', '/new');
    navigate('/');
    expectUrlAndPage('/#/', 'page:home');
  });

  test('547: /new and app clicks from a clean-pathname entry canonicalise the bar too', () => {
    load('', '/app/phone-agent');
    navigate('/new');
    expectUrlAndPage('/#/new', 'page:/new');
    load('', '/app/phone-agent');
    navigate('/app/AW');
    expectUrlAndPage('/#/app/AW', 'detail:-AW');
    load('', '/app/muslim-assistant');
    navigate('/app/phone-agent');
    expectUrlAndPage('/#/app/phone-agent', 'detail:phone-agent');
  });

  test('547: controls — no reset when the pathname is already /', () => {
    load('', '/');
    expectUrlAndPage('/', 'page:home');
    expect(replaceStateCalls).toBe(0);
    load('#/app/phone-agent', '/');
    expectUrlAndPage('/#/app/phone-agent', 'detail:phone-agent');
    expect(replaceStateCalls).toBe(0);
    load('#/', '/');
    expectUrlAndPage('/#/', 'page:home');
    expect(replaceStateCalls).toBe(0);
  });

  test('547: Back after a Home click still returns to the detail page (replaceState adds no entry)', () => {
    load('', '/app/phone-agent');
    const afterMountEntries = entries.length;
    navigate('/');
    expect(entries.length).toBe(afterMountEntries + 1);
    expectUrlAndPage('/#/', 'page:home');
    back();
    expectUrlAndPage('/#/app/phone-agent', 'detail:phone-agent');
  });

  test('547: mount canonicalises via replaceState + explicit setRoute; navigate reset is belt-and-braces (source pins)', () => {
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    // Exactly two replaceState sites: the mount effect (the fix) and
    // navigate() (belt-and-braces, RESEARCH-24 §2.4).
    const resets = appSource.split('window.history.replaceState');
    expect(resets.length - 1).toBe(2);
    // No pushState call anywhere: a rewrite must not add a history
    // entry. (The word appears in the navigate comment below; the
    // pin forbids the call, 'pushState(', not the word.)
    expect(appSource.includes('pushState(')).toBe(false);
    // The mount effect rewrites to the canonical URL in one
    // replaceState and updates the route explicitly afterwards
    // (replaceState fires no hashchange, so no handler runs).
    const mountStart = appSource.indexOf(
      '// Cycle 24, 547 (RESEARCH-24 approach (b)'
    );
    expect(mountStart).toBeGreaterThan(-1);
    const mountEnd = appSource.indexOf('}, []);', mountStart);
    const mountEffectSrc = appSource.slice(mountStart, mountEnd);
    const replaceIdx = mountEffectSrc.indexOf(
      "window.history.replaceState(null, '', canonicalUrl)"
    );
    expect(replaceIdx).toBeGreaterThan(-1);
    const setRouteIdx = mountEffectSrc.indexOf('setRoute(parseHashRoute())');
    expect(setRouteIdx).toBeGreaterThan(replaceIdx);
    // The mount effect never assigns window.location.hash any more
    // (the 489 pin change by design — RESEARCH-24 §3.2). The pin
    // needs the trailing space: 'window.location.hash =' alone also
    // matches the '===' comparisons in the effect's else-if.
    expect(mountEffectSrc.includes('window.location.hash = ')).toBe(false);
    // The navigate reset comes AFTER the hash assignment that still
    // fires hashchange and creates the history entry (Back preserved
    // — not the §2.2.4 replaceState-instead-of-assignment variant).
    const navigateIdx = appSource.indexOf('const navigate = useCallback');
    const hashSetIdx = appSource.indexOf('window.location.hash = targetHash');
    const lastResetIdx = appSource.lastIndexOf('window.history.replaceState');
    expect(navigateIdx).toBeGreaterThan(-1);
    expect(hashSetIdx).toBeGreaterThan(navigateIdx);
    expect(lastResetIdx).toBeGreaterThan(hashSetIdx);
  });
});
