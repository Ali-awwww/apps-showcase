// SECFIX-1 FIX-4 — strip internal comments from public files (F8).
// RED-first: robots.txt carries no internal comment; the generated
// sitemap carries no internal comment block; the sitemap URLs and
// lastmod values are otherwise identical to the old file.
import { readFileSync } from 'node:fs';
import { buildSitemap } from '../scripts/generate-sitemap';

// The old file's URL set, pinned literally — the regeneration must keep
// every URL and lastmod identical; only the comment block goes.
// SPEC-LAUNCH-ITEM3 §4: the legal pages share the newest lastmod with
// the root and #/new (buildSitemap's convention for static pages).
const EXPECTED_URL_ENTRIES = [
  '<url><loc>https://apps-showcase.pages.dev/</loc><lastmod>2026-12-04</lastmod></url>',
  '<url><loc>https://apps-showcase.pages.dev/#/new</loc><lastmod>2026-12-04</lastmod></url>',
  '<url><loc>https://apps-showcase.pages.dev/#/privacy</loc><lastmod>2026-12-04</lastmod></url>',
  '<url><loc>https://apps-showcase.pages.dev/#/terms</loc><lastmod>2026-12-04</lastmod></url>',
  '<url><loc>https://apps-showcase.pages.dev/#/app/AW</loc><lastmod>2026-12-04</lastmod></url>',
  '<url><loc>https://apps-showcase.pages.dev/#/app/phone-agent</loc><lastmod>2026-12-04</lastmod></url>',
  '<url><loc>https://apps-showcase.pages.dev/#/app/Vibe-coding</loc><lastmod>2026-12-04</lastmod></url>',
  '<url><loc>https://apps-showcase.pages.dev/#/app/crash-diagnoser</loc><lastmod>2026-12-03</lastmod></url>',
  '<url><loc>https://apps-showcase.pages.dev/#/app/abu-jrin-market</loc><lastmod>2026-12-03</lastmod></url>',
];

function urlEntries(xml: string): string[] {
  return xml
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.startsWith('<url>'));
}

describe('SECFIX-1 FIX-4 — public files carry no internal comments', () => {
  test('public/robots.txt has no internal comment line', () => {
    const robots = readFileSync(
      new URL('../public/robots.txt', import.meta.url),
      'utf8'
    );
    expect(robots.includes('#')).toBe(false);
    expect(robots.includes('Cycle')).toBe(false);
    // The directives themselves are unchanged.
    expect(robots).toContain('User-agent: *');
    expect(robots).toContain('Allow: /');
    expect(robots).toContain(
      'Sitemap: https://apps-showcase.pages.dev/sitemap.xml'
    );
  });

  test('the generated sitemap emits no comment block', () => {
    const xml = buildSitemap([
      { repo: 'phone-agent', publishedAt: '2026-12-04T10:00:00Z' },
    ]);
    expect(xml.includes('<!--')).toBe(false);
    expect(xml.includes('Cycle')).toBe(false);
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
  });

  test('public/sitemap.xml has no comment and its URLs/lastmod match the old file', () => {
    const current = readFileSync(
      new URL('../public/sitemap.xml', import.meta.url),
      'utf8'
    );
    expect(current.includes('<!--')).toBe(false);
    expect(current.includes('Cycle')).toBe(false);
    expect(urlEntries(current)).toEqual(EXPECTED_URL_ENTRIES);
  });

  test('buildSitemap reproduces the old URL set from the old data (round-trip pin)', () => {
    // Rebuild from the pinned old entries: same URLs, same lastmods.
    const entries = EXPECTED_URL_ENTRIES.map((line) => {
      const loc = line.match(/<loc>([^<]+)<\/loc>/)?.[1] ?? '';
      const lastmod = line.match(/<lastmod>([^<]+)<\/lastmod>/)?.[1] ?? null;
      return { loc, lastmod };
    });
    const appEntries = entries.filter((e) => e.loc.includes('/#/app/'));
    const apps = appEntries.map((e) => {
      const slug = e.loc.split('/#/app/')[1] ?? '';
      // Reverse getAppRouteSlug: only '-AW' has a leading dash in the repo.
      const repo = slug === 'AW' ? '-AW' : slug;
      return {
        repo,
        publishedAt: e.lastmod ? `${e.lastmod}T00:00:00Z` : null,
      };
    });
    const rebuilt = buildSitemap(apps);
    expect(urlEntries(rebuilt)).toEqual(EXPECTED_URL_ENTRIES);
  });
});
