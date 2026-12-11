// SPEC-LAUNCH-ITEM3 §6 — privacy + terms routes and links (TDD RED first).
//
// The app is hash-routed: src/App.tsx parseHashRoute() resolves the
// route from the hash (or the pathname when the hash is empty). These
// tests call the exported parseHashRoute with a minimal window.location
// shim — no DOM, no render — mirroring tests/pathname-routing.test.ts.
// The renderPage() wiring and the links are pinned at source level
// (the same pin style pathname-routing uses for the not-found card).
import { readFileSync } from 'node:fs';
import { parseHashRoute } from '../src/App';

function setLocation(hash: string, pathname: string): void {
  (globalThis as unknown as { window: unknown }).window = {
    location: { hash, pathname },
  };
}

function read(rel: string): string {
  return readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8');
}

describe('LAUNCH-ITEM3 — /privacy + /terms routes (parseHashRoute)', () => {
  test('hash #/privacy → /privacy; #/terms → /terms', () => {
    setLocation('#/privacy', '/');
    expect(parseHashRoute()).toBe('/privacy');
    setLocation('#/terms', '/');
    expect(parseHashRoute()).toBe('/terms');
  });

  test('hash trailing slash, casing and query/fragment are normalised', () => {
    setLocation('#/privacy/', '/');
    expect(parseHashRoute()).toBe('/privacy');
    setLocation('#/PRIVACY', '/');
    expect(parseHashRoute()).toBe('/privacy');
    setLocation('#/Terms', '/');
    expect(parseHashRoute()).toBe('/terms');
    setLocation('#/privacy?utm_source=x', '/');
    expect(parseHashRoute()).toBe('/privacy');
    setLocation('#/terms#top', '/');
    expect(parseHashRoute()).toBe('/terms');
  });

  test('clean pathname deep-links: /privacy and /terms → their routes', () => {
    setLocation('', '/privacy');
    expect(parseHashRoute()).toBe('/privacy');
    setLocation('', '/terms');
    expect(parseHashRoute()).toBe('/terms');
    setLocation('', '/PRIVACY/');
    expect(parseHashRoute()).toBe('/privacy');
  });

  test('renderPage() renders the legal pages on those routes', () => {
    const app = read('src/App.tsx');
    expect(app.includes("route === '/privacy'")).toBe(true);
    expect(app.includes("route === '/terms'")).toBe(true);
    expect(app.includes('<PrivacyPage')).toBe(true);
    expect(app.includes('<TermsPage')).toBe(true);
  });

  test('the pages exist and carry their headings', () => {
    const privacy = read('src/pages/PrivacyPage.tsx');
    expect(privacy.includes('سياسة الخصوصية')).toBe(true);
    expect(privacy.includes('ما الذي نجمعه')).toBe(true);
    expect(privacy.includes('حذف الحساب')).toBe(true);
    const terms = read('src/pages/TermsPage.tsx');
    expect(terms.includes('شروط الاستخدام')).toBe(true);
    expect(terms.includes('حذف الحساب')).toBe(true);
  });
});

describe('LAUNCH-ITEM3 — links to the legal pages', () => {
  test('footer links to both pages', () => {
    const footer = read('src/components/Footer.tsx');
    expect(footer.includes('#/privacy')).toBe(true);
    expect(footer.includes('#/terms')).toBe(true);
    expect(footer.includes('سياسة الخصوصية')).toBe(true);
    expect(footer.includes('شروط الاستخدام')).toBe(true);
  });

  test('account page links to both pages and shows the delete section', () => {
    const account = read('src/pages/AccountPage.tsx');
    expect(account.includes('#/privacy')).toBe(true);
    expect(account.includes('#/terms')).toBe(true);
    expect(account.includes('DeleteAccountSection')).toBe(true);
    expect(account.includes('الخصوصية وحذف الحساب')).toBe(true);
  });

  test('login/register screen links to both pages', () => {
    const gate = read('src/components/AuthGatePanel.tsx');
    expect(gate.includes('#/privacy')).toBe(true);
    expect(gate.includes('#/terms')).toBe(true);
  });

  test('sitemap lists both pages', () => {
    const script = read('scripts/generate-sitemap.ts');
    expect(script.includes('/#/privacy')).toBe(true);
    expect(script.includes('/#/terms')).toBe(true);
    const sitemap = read('public/sitemap.xml');
    expect(sitemap.includes('/#/privacy')).toBe(true);
    expect(sitemap.includes('/#/terms')).toBe(true);
  });
});
