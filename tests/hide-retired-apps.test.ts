// Cycle 15, item 482 (HIGH) — the retired Rafeeq-source apps are
// hidden from the showcase entirely (Ali's direct order, 2026-12-04
// ~20:17): muslim-assistant, adhan-reminder (sibaq-al-maalumat was
// the third, but Ali restored it 2026-12-09 — «سباق المعلومات اعد
// اظهاره» — so it is back in the catalog and out of RETIRED_REPOS,
// like sadiq-al-muslim before it, restored 2026-12-09).
// The GitHub repos themselves are NOT touched — only the showcase
// stops listing them. These tests pin the removal:
// catalog + server mirror + unions + chat prompt + suggestions +
// icon cases + cache keys + the behaviour of old links and old API
// calls. Written RED-first: every assertion below fails on the
// cycle-14 base (9 apps) and passes only after the removal lands.
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { APPS_CATALOG, FILTER_CATEGORIES } from '../src/data/apps';
import { ALLOWED_REPOS } from '../functions/api/_lib/latest';
import { onRequestGet } from '../functions/api/releases';
import { buildSystemInstruction } from '../functions/api/chat';
import type { LatestSnapshot } from '../functions/api/_lib/latest';
import { AppDetailPage } from '../src/pages/AppDetailPage';
import type { ReleasesMap, ReadmesMap } from '../src/types/app';

// Minimal window shim — AppDetailPage is a browser component; the
// standing-info-dom test installs the same shim (origin + pathname
// only). No shipped code is changed, no other browser global is
// faked, and useEffect never runs under SSR (no fetch fires).
(globalThis as unknown as { window: unknown }).window = {
  location: { origin: 'https://apps-showcase.pages.dev', pathname: '/' },
};

const RETIRED_REPOS = ['muslim-assistant', 'adhan-reminder'] as const;

const KEPT_REPOS = [
  'phone-agent',
  'abu-jrin-market',
  '-Vibe-coding',
  '-AW',
  'crash-diagnoser',
  'family-games',
  'sadiq-al-muslim',
  'sibaq-al-maalumat',
] as const;

const CHAT_SOURCE = readFileSync(
  new URL('../functions/api/chat.ts', import.meta.url),
  'utf8'
);
const CHATBOT_SOURCE = readFileSync(
  new URL('../src/components/GeminiChatbot.tsx', import.meta.url),
  'utf8'
);
const ICON_SOURCE = readFileSync(
  new URL('../src/components/AppGeometricIcon.tsx', import.meta.url),
  'utf8'
);
const TYPES_SOURCE = readFileSync(
  new URL('../src/types/app.ts', import.meta.url),
  'utf8'
);
const LATEST_LIB_SOURCE = readFileSync(
  new URL('../functions/api/_lib/latest.ts', import.meta.url),
  'utf8'
);
// Hardening cycle: README fetching (and its cache key) moved to the
// shared _lib/readmes.ts so the chat assistant reuses it server-side.
const READMES_SOURCE = readFileSync(
  new URL('../functions/api/_lib/readmes.ts', import.meta.url),
  'utf8'
);

const EMPTY_SNAPSHOT: LatestSnapshot = {
  items: [],
  latest: null,
  fetchedAt: '2026-12-04T00:00:00.000Z',
  ageSeconds: 0,
  ageText: '',
  source: 'empty',
  githubAuthenticated: false,
  partialFailure: false,
};

describe('482 — the two retired apps are gone from the catalog', () => {
  test('APPS_CATALOG has exactly the eight remaining apps', () => {
    expect(APPS_CATALOG.length).toBe(8);
    expect(APPS_CATALOG.map((a) => a.repo).sort()).toEqual(
      [...KEPT_REPOS].sort()
    );
    for (const repo of RETIRED_REPOS) {
      expect(APPS_CATALOG.some((a) => a.repo === repo)).toBe(false);
    }
  });

  test('the «إسلامي» filter category is gone (no app uses it)', () => {
    expect(FILTER_CATEGORIES).toEqual([
      'الكل',
      'أدوات',
      'تسوق',
      'تطوير',
      'ألعاب',
    ]);
    // (cast: 'إسلامي' is no longer a member of AppCategory, so the
    // plain comparison is a type error — the point is that no app
    // carries it anymore.)
    expect(
      APPS_CATALOG.some((a) => (a.category as string) === 'إسلامي')
    ).toBe(false);
  });
});

describe('482 — the server mirror narrows with the catalog', () => {
  test('ALLOWED_REPOS is exactly the same eight repos', () => {
    expect(ALLOWED_REPOS.size).toBe(8);
    for (const repo of KEPT_REPOS) {
      expect(ALLOWED_REPOS.has(repo)).toBe(true);
    }
    for (const repo of RETIRED_REPOS) {
      expect(ALLOWED_REPOS.has(repo)).toBe(false);
    }
  });

  test('/api/releases?repo=<retired> is 400 (the disconnect)', async () => {
    for (const repo of RETIRED_REPOS) {
      const res = await onRequestGet({
        request: new Request(
          `https://example.invalid/api/releases?repo=${repo}`
        ),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok).toBe(false);
      expect(body.error).toBe('يرجى تحديد تطبيق صحيح من تطبيقات المنصة.');
    }
  });

  test('the KV cache keys were bumped (no stale 5-minute window)', () => {
    // A pre-deploy KV entry would serve the two for up to 5 min —
    // buildSnapshot does not filter by APPS — so the keys move.
    expect(LATEST_LIB_SOURCE.includes("'latest:releases:v2'")).toBe(true);
    expect(LATEST_LIB_SOURCE.includes("'latest:releases:v1'")).toBe(false);
    expect(READMES_SOURCE.includes("'readmes:v3'")).toBe(true);
    expect(READMES_SOURCE.includes("'readmes:v2'")).toBe(false);
  });
});

describe('482 — the chat no longer knows the two apps', () => {
  test('the system prompt says «الثمانية» and lists only the eight', () => {
    const prompt = buildSystemInstruction([], EMPTY_SNAPSHOT);
    expect(prompt.includes('الثمانية')).toBe(true);
    expect(prompt.includes('السبعة')).toBe(false);
    expect(prompt.includes('الستة')).toBe(false);
    expect(prompt.includes('الخمسة')).toBe(false);
    expect(prompt.includes('التسعة')).toBe(false);
    for (const name of [
      'وكيل الهاتف',
      'سوق قرية أبو جرين',
      'فيب كودينغ',
      'AW',
      'مشخّص الكراش',
      'تحدي العائلة',
      'صديق المسلم',
      'سباق المعلومات',
    ]) {
      expect(prompt.includes(name)).toBe(true);
    }
    for (const name of ['مساعد المسلم', 'مذكر الأذان', 'الرفيق']) {
      expect(prompt.includes(name)).toBe(false);
    }
  });

  test('the quick suggestions ask about remaining apps only', () => {
    // Cycle 41, F2 (BUILD-41): 'ما أفضل تطبيق للصلاة؟' is LIVE again
    // — a religious app IS listed now (صديق المسلم, restored
    // 2026-12-09), so the dead suggestion was re-added to
    // QUICK_SUGGESTIONS instead of keeping this assertion's old
    // premise. Only the removed-app question stays dead:
    // 'كيف أحمّل مساعد المسلم؟' (removed app).
    expect(CHATBOT_SOURCE.includes('للصلاة')).toBe(true);
    expect(CHATBOT_SOURCE.includes('مساعد المسلم')).toBe(false);
    expect(CHATBOT_SOURCE.includes('وكيل الهاتف')).toBe(true);
  });
});

describe('482 — dead types, icons and comments are gone', () => {
  test('AppCategory / AppIconId carry no retired member', () => {
    expect(TYPES_SOURCE.includes("'إسلامي'")).toBe(false);
    for (const repo of RETIRED_REPOS) {
      expect(TYPES_SOURCE.includes(`'${repo}'`)).toBe(false);
    }
    // The screenshot doc example must name a remaining app too.
    expect(TYPES_SOURCE.includes('muslim-assistant')).toBe(false);
  });

  test('AppGeometricIcon has no dead case for a retired app', () => {
    for (const repo of RETIRED_REPOS) {
      expect(ICON_SOURCE.includes(`case '${repo}'`)).toBe(false);
    }
    expect(ICON_SOURCE.includes("case 'phone-agent'")).toBe(true);
    // Cycle 40, 564: the new game has its own geometric case.
    expect(ICON_SOURCE.includes("case 'family-games'")).toBe(true);
    // Restored 2026-12-09: صديق المسلم has its own geometric case
    // (open book) — a union member without a case renders an empty tile.
    expect(ICON_SOURCE.includes("case 'sadiq-al-muslim'")).toBe(true);
    // Restored 2026-12-09: سباق المعلومات has NO geometric case by
    // decision (SPEC-SIBAQ-RESTORE) — the generic tile renders with
    // no symbol; no new icon design in this cycle.
    expect(ICON_SOURCE.includes("case 'sibaq-al-maalumat'")).toBe(false);
  });

  test('no «nine / التسعة» header comment survives in the API', () => {
    // Cycle 15 found the dev server carries its own copy of the
    // system prompt (server.ts) — it is pinned here too. (The
    // historical server.ts:27 comment about six repos is left as-is;
    // it contains no «التسعة».)
    const serverSource = readFileSync(
      new URL('../server.ts', import.meta.url),
      'utf8'
    );
    for (const source of [
      CHAT_SOURCE,
      LATEST_LIB_SOURCE,
      READMES_SOURCE,
      serverSource,
    ]) {
      expect(source.includes('التسعة')).toBe(false);
    }
    const releasesSource = readFileSync(
      new URL('../functions/api/releases.ts', import.meta.url),
      'utf8'
    );
    expect(releasesSource.includes('nine showcase apps')).toBe(false);
    expect(releasesSource.includes('seven showcase apps')).toBe(false);
    expect(releasesSource.includes('eight showcase apps')).toBe(true);
  });
});

describe('482 — old links land on the «not found» card, not a crash', () => {
  test('a retired detail route renders «التطبيق غير موجود»', () => {
    const releases: ReleasesMap = {};
    const readmes: ReadmesMap = {};
    for (const repo of RETIRED_REPOS) {
      const html = renderToStaticMarkup(
        createElement(AppDetailPage, {
          repo,
          releases,
          readmes,
          onBackHome: () => {},
          onRetry: () => {},
        })
      );
      expect(html.includes('التطبيق غير موجود')).toBe(true);
      expect(html.includes('العودة إلى الرئيسية')).toBe(true);
    }
  });
});
