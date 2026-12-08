// Generate dist/sitemap.xml with <lastmod> per page (cycle 10, 458).
//
// The cycle-9 sitemap (404) listed every page but no lastmod, while the
// platform publishes near-daily — crawlers could not tell what renewed.
// This script fetches the LIVE /api/latest (the same source the «ما
// الجديد» page and the assistant read), takes each app's latest release
// date as its <lastmod>, and the newest date across apps for the root
// and #/new. It runs as `prebuild` (see package.json), so every build
// refreshes dist/sitemap.xml without modifying the tracked public/sitemap.xml.
//
// Fail-open ON PURPOSE: if the live endpoint cannot be reached (no
// network in CI, production down), the script warns and exits 0,
// leaving public/sitemap.xml untouched so Vite falls back to it. A
// sitemap must never fail a release build.
import { mkdirSync, writeFileSync } from 'node:fs';
import { getAppRouteSlug } from '../src/data/apps';

const LATEST_URL = 'https://apps-showcase.pages.dev/api/latest';
const SITE = 'https://apps-showcase.pages.dev';

interface LatestApp {
  repo: string;
  hasRelease?: boolean;
  publishedAt?: string | null;
}

function dateOf(publishedAt: string | null | undefined): string | null {
  if (!publishedAt) return null;
  const d = new Date(publishedAt);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function urlEntry(loc: string, lastmod: string | null): string {
  return lastmod
    ? `  <url><loc>${loc}</loc><lastmod>${lastmod}</lastmod></url>`
    : `  <url><loc>${loc}</loc></url>`;
}

export function buildSitemap(apps: LatestApp[]): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!-- Cycle 9, (ح5) 404 (backlog 276): the site had no sitemap. Note:',
    '     the app is a hash-routed SPA, so the crawlable URL is the root and',
    '     the per-page URLs below are the shareable hash routes (#/new,',
    '     #/app/<slug>) — crawlers treat a fragment as the root page, but',
    '     the file still declares every page the site has.',
    '     Cycle 10, 458: GENERATED at build time by scripts/generate-sitemap.ts',
    '     from live /api/latest — <lastmod> is each app\'s latest release',
    '     date (root / #/new: the newest across apps). Do not edit by hand. -->',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
  ];
  const dated = apps
    .map((a) => ({ repo: a.repo, lastmod: dateOf(a.publishedAt) }))
    .filter((a) => a.lastmod !== null);
  const newest = dated
    .map((a) => a.lastmod as string)
    .sort()
    .at(-1) ?? null;
  lines.push(urlEntry(`${SITE}/`, newest));
  lines.push(urlEntry(`${SITE}/#/new`, newest));
  for (const app of apps) {
    const slug = getAppRouteSlug(app.repo);
    lines.push(
      urlEntry(`${SITE}/#/app/${slug}`, dateOf(app.publishedAt))
    );
  }
  lines.push('</urlset>');
  return lines.join('\n') + '\n';
}

async function main(): Promise<void> {
  let apps: LatestApp[];
  try {
    const response = await fetch(LATEST_URL, {
      signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const data = (await response.json()) as { apps?: unknown };
    if (!data || !Array.isArray(data.apps)) {
      throw new Error('unexpected /api/latest shape');
    }
    apps = data.apps as LatestApp[];
  } catch (err) {
    console.warn(
      '[sitemap] live /api/latest unreachable — leaving public/sitemap.xml untouched:',
      err instanceof Error ? err.message : err
    );
    return;
  }
  const xml = buildSitemap(apps);
  const distDir = new URL('../dist/', import.meta.url);
  mkdirSync(distDir, { recursive: true });
  writeFileSync(new URL('sitemap.xml', distDir), xml);
  console.info(
    `[sitemap] wrote dist/sitemap.xml (${apps.length} apps, newest ${datedNewest(apps) ?? 'unknown'})`
  );
}

function datedNewest(apps: LatestApp[]): string | null {
  const dates = apps
    .map((a) => dateOf(a.publishedAt))
    .filter((d): d is string => d !== null)
    .sort();
  return dates.at(-1) ?? null;
}

if (process.argv[1]?.endsWith('generate-sitemap.ts')) {
  void main();
}
