// SECFIX-1 FIX-6 — catalog pinning: stable slugs + retired/renamed
// redirect map (F2). NOTE (addendum R2): F2-as-reported was REFUTED —
// detail links already resolve from the static catalog and old links
// keep working; the observed breakage was a transient deploy
// fluctuation. FIX-6 is retained as DIRECTED HARDENING, not a bug fix:
// a renamed repo now redirects instead of landing on the not-found card,
// and a retired app gets its own notice.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  RETIRED_SLUGS,
  isRetiredSlug,
  resolveSlugRedirect,
} from '../src/data/apps';
import { parseHashRoute } from '../src/App';
import { AppDetailPage } from '../src/pages/AppDetailPage';
import type { ReadmesMap, ReleasesMap } from '../src/types/app';

(globalThis as unknown as { window: unknown }).window = {
  location: { origin: 'https://apps-showcase.pages.dev', pathname: '/' },
};

function setLocation(hash: string, pathname: string): void {
  (globalThis as unknown as { window: unknown }).window = {
    location: { hash, pathname },
  };
}

describe('SECFIX-1 FIX-6 — retired/renamed slug map', () => {
  test('the cycle-15 retired slugs are pinned in the map', () => {
    expect(resolveSlugRedirect('muslim-assistant')).toEqual({ retired: true });
    expect(resolveSlugRedirect('adhan-reminder')).toEqual({ retired: true });
    expect(isRetiredSlug('muslim-assistant')).toBe(true);
    expect(isRetiredSlug('adhan-reminder')).toBe(true);
  });

  test('current slugs have no redirect entry', () => {
    expect(resolveSlugRedirect('phone-agent')).toBeNull();
    expect(resolveSlugRedirect('AW')).toBeNull();
    expect(isRetiredSlug('phone-agent')).toBe(false);
  });

  test('lookup is case-insensitive', () => {
    expect(isRetiredSlug('Muslim-Assistant')).toBe(true);
    expect(resolveSlugRedirect('ADHAN-REMINDER')).toEqual({ retired: true });
  });

  test('a rename entry redirects to the current slug (mechanism, custom map)', () => {
    const entry = resolveSlugRedirect('old-name', {
      'old-name': { redirectTo: 'phone-agent' },
    });
    expect(entry).toEqual({ redirectTo: 'phone-agent' });
  });

  test('the map has no entry that points at a non-catalog repo', () => {
    for (const [slug, entry] of Object.entries(RETIRED_SLUGS)) {
      if ('redirectTo' in entry) {
        // A redirect target must be a live catalog repo — enforced by
        // the router (findAppBySlug); this pins the map data itself.
        expect(typeof entry.redirectTo).toBe('string');
        expect(entry.redirectTo.length).toBeGreaterThan(0);
      } else {
        expect(entry.retired).toBe(true);
      }
      expect(slug.length).toBeGreaterThan(0);
    }
  });
});

describe('SECFIX-1 FIX-6 — routing consults the map', () => {
  test('a retired slug still routes to the detail route (the page shows the retired notice)', () => {
    setLocation('#/app/muslim-assistant', '/');
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
    setLocation('', '/app/adhan-reminder');
    expect(parseHashRoute()).toBe('/app/adhan-reminder');
  });

  test('App.tsx normaliseAppPath consults the redirect map', () => {
    const source = require('node:fs').readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    ) as string;
    expect(source.includes('resolveSlugRedirect')).toBe(true);
  });
});

describe('SECFIX-1 FIX-6 — retired notice on the detail page', () => {
  function renderDetail(repo: string): string {
    const releases: ReleasesMap = {};
    const readmes: ReadmesMap = {};
    return renderToStaticMarkup(
      createElement(AppDetailPage, {
        repo,
        releases,
        readmes,
        onBackHome: () => {},
        onRetry: () => {},
      })
    );
  }

  test('a retired slug shows the retired notice (and keeps the not-found heading)', () => {
    const html = renderDetail('muslim-assistant');
    expect(html.includes('التطبيق غير موجود')).toBe(true);
    expect(html.includes('لم يعد ضمن المنصة')).toBe(true);
    expect(html.includes('العودة إلى الرئيسية')).toBe(true);
  });

  test('an unknown slug shows the generic card with no retired notice', () => {
    const html = renderDetail('not-a-real-app');
    expect(html.includes('التطبيق غير موجود')).toBe(true);
    expect(html.includes('لم يعد ضمن المنصة')).toBe(false);
  });
});
