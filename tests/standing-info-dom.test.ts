// Cycle 14, item 8 — standing-info card, RENDERED/DOM-level check.
//
// Cycle 13 verified the card by unit tests (extractStandingInfo) +
// source assertions only, and the live check initially looked at the
// WRONG pages. This test renders the REAL AppDetailPage to HTML
// (react-dom/server renderToStaticMarkup) with the frozen latest
// bodies (rel14) and asserts on the rendered DOM: the card is
// PRESENT where standing info exists (Sadiq 7 lines, phone-agent 2
// lines) and ABSENT where it does not (the other 7 apps).
//
// The harness CAN do a full DOM render, with one honest caveat: the
// detail page is a browser component and one render-time call,
// buildAppShareUrl (src/lib/share.ts), reads window.location — Bun
// has no window. The test installs the smallest shim that satisfies
// it (origin + pathname only). No shipped code is changed, no other
// browser global is faked, and useEffect never runs under SSR (so
// the QR code stays its placeholder and no fetch fires).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppDetailPage } from '../src/pages/AppDetailPage';
import { extractStandingInfo } from '../src/components/ReleaseNotes';
import type {
  ParsedRelease,
  ReleasesMap,
  ReadmesMap,
} from '../src/types/app';

// Minimal window shim — see the header comment. Installed before
// any render; the component module itself touches no browser global
// at import time.
(globalThis as unknown as { window: unknown }).window = {
  location: { origin: 'https://apps-showcase.pages.dev', pathname: '/' },
};

const CORPUS_DIR = new URL('../qa/corpus/', import.meta.url).pathname;

const SLUGS = [
  'sadiq-al-muslim',
  'phone-agent',
  '-AW',
  '-Vibe-coding',
  'abu-jrin-market',
  'adhan-reminder',
  'crash-diagnoser',
  'muslim-assistant',
  'sibaq-al-maalumat',
] as const;

function fileFor(slug: string): string {
  if (slug === '-AW') return 'rel14--AW.json';
  if (slug === '-Vibe-coding') return 'rel14--Vibe-coding.json';
  return `rel14-${slug}.json`;
}

function renderDetailPage(slug: string): { html: string; latestTag: string } {
  const data = JSON.parse(
    readFileSync(join(CORPUS_DIR, fileFor(slug)), 'utf-8')
  ) as {
    releases: { tag: string; body: string; publishedAt: string }[];
  };
  const latest = data.releases[0];
  const release: ParsedRelease = {
    tagName: latest.tag,
    publishedAt: latest.publishedAt ?? '',
    formattedDate: '',
    body: latest.body ?? '',
    htmlUrl: `https://github.com/Ali-awwww/${slug}/releases/tag/${latest.tag}`,
    apkUrl: null,
    apkName: null,
    apkSizeBytes: null,
    apkDownloadCount: null,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    isNew: true,
  };
  const releases: ReleasesMap = {
    [slug]: {
      status: 'ready',
      release,
      errorReason: null,
      errorMessage: null,
    },
  };
  // No README: the README sections hide, keeping the render focused
  // on the release sections and the standing-info card.
  const readmes: ReadmesMap = {
    [slug]: {
      status: 'ready',
      exists: false,
      readme: null,
      errorReason: null,
      errorMessage: null,
    },
  };
  const html = renderToStaticMarkup(
    createElement(AppDetailPage, {
      repo: slug,
      releases,
      readmes,
      onBackHome: () => {},
      onRetry: () => {},
    })
  );
  return { html, latestTag: latest.tag };
}

function latestBody(slug: string): string {
  const data = JSON.parse(
    readFileSync(join(CORPUS_DIR, fileFor(slug)), 'utf-8')
  ) as { releases: { body: string }[] };
  return data.releases[0].body ?? '';
}

describe('standing-info card — rendered DOM (cycle 14, item 8)', () => {
  test('Sadiq: the card renders with all 7 standing lines (RESEARCH-14 §7)', () => {
    const { html, latestTag } = renderDetailPage('sadiq-al-muslim');
    expect(latestTag).toBe('v1.4.17');
    const expected = extractStandingInfo(latestBody('sadiq-al-muslim'));
    expect(expected.length).toBe(7);
    expect(html.includes('معلومات ثابتة')).toBe(true);
    for (const line of expected) {
      expect(html.includes(line)).toBe(true);
    }
    // Exactly one card — the heading text occurs once.
    expect(html.split('معلومات ثابتة').length - 1).toBe(1);
  });

  test('phone-agent: the card renders with its 2 standing lines', () => {
    const { html, latestTag } = renderDetailPage('phone-agent');
    expect(latestTag).toBe('v1.0.28');
    const expected = extractStandingInfo(latestBody('phone-agent'));
    expect(expected.length).toBe(2);
    expect(html.includes('معلومات ثابتة')).toBe(true);
    for (const line of expected) {
      expect(html.includes(line)).toBe(true);
    }
    expect(html.split('معلومات ثابتة').length - 1).toBe(1);
  });

  test('the other 7 apps: no card in the rendered DOM', () => {
    // Cycle 13's live check first looked at the wrong pages — this
    // pins the absence per app, so a future regression (a card
    // appearing where the newest body carries no standing text)
    // fails here, not in production.
    for (const slug of [
      '-AW',
      '-Vibe-coding',
      'abu-jrin-market',
      'adhan-reminder',
      'crash-diagnoser',
      'muslim-assistant',
      'sibaq-al-maalumat',
    ] as const) {
      const expected = extractStandingInfo(latestBody(slug));
      expect(expected.length).toBe(0);
      const { html } = renderDetailPage(slug);
      expect(html.includes('معلومات ثابتة')).toBe(false);
    }
  });
});
