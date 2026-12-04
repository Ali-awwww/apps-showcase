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
import { parseHashRoute } from '../src/App';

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
    setLocation('', '/tutorials');
    expect(parseHashRoute()).toBe('/');
    setLocation('', '/something-else');
    expect(parseHashRoute()).toBe('/');
  });

  test('hash still wins when both are present', () => {
    setLocation('#/app/-AW', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/app/-AW');
    setLocation('#/new', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/new');
  });

  test('hash-only behaviour is unchanged', () => {
    setLocation('#/app/phone-agent', '/');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/whats-new', '/');
    expect(parseHashRoute()).toBe('/new');
    setLocation('#', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
    setLocation('#/', '/app/phone-agent');
    expect(parseHashRoute()).toBe('/app/phone-agent');
  });

  test('first load canonicalises a pathname route to the hash form', () => {
    // Pinned at source level (same style as the 481 tests): the mount
    // effect writes window.location.hash from the derived route when
    // the hash is empty, so refresh/bookmark/share use canonical links.
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    expect(
      appSource.includes("window.location.hash = `#${derivedRoute}`")
    ).toBe(true);
  });
});
