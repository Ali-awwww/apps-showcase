// Cycle 7 — /api/releases (backlog 258): the previous-versions list,
// same GitHub-fetch + KV-cache pattern as /api/latest.
import { readFileSync } from 'node:fs';
import { getRepoReleases } from '../functions/api/_lib/latest';
import { onRequestGet } from '../functions/api/releases';
import { onRequestGet as readmesOnRequestGet } from '../functions/api/readmes';
import { fetchPreviousReleases } from '../src/services/releases';

const MA_RELEASE = {
  tag_name: 'v1.5.10',
  published_at: '2026-12-03T11:56:00Z',
  body: 'إصلاحات',
  html_url: 'https://github.com/Ali-awwww/abu-jrin-market/releases/tag/v1.5.10',
  assets: [
    {
      name: 'app-release.apk',
      // LAUNCH-ITEM6: fixtures must be official GitHub release URLs —
      // parseReleaseRaw drops any other host to null.
      browser_download_url:
        'https://github.com/Ali-awwww/abu-jrin-market/releases/download/v1.5.10/app-release.apk',
      size: 3525057,
      // Cycle 8, (ح4) 335: GitHub's per-asset download count.
      download_count: 1234,
    },
  ],
};

const MA_RELEASE_OLD = {
  tag_name: 'v1.5.9',
  published_at: '2026-11-20T10:00:00Z',
  body: 'الإصدار السابق',
  html_url: 'https://github.com/Ali-awwww/abu-jrin-market/releases/tag/v1.5.9',
  assets: [
    {
      name: 'app-release.apk',
      // LAUNCH-ITEM6: official GitHub release URL (see MA_RELEASE).
      browser_download_url:
        'https://github.com/Ali-awwww/abu-jrin-market/releases/download/v1.5.9/app-release.apk',
      size: 3400000,
    },
  ],
};

function fakeKv() {
  const store = new Map<string, string>();
  return {
    store,
    kv: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string) => {
        store.set(key, value);
      },
    },
  };
}

describe('getRepoReleases', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('parses the list newest-first with APK facts', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => [MA_RELEASE, MA_RELEASE_OLD],
    })) as any;
    const result = await getRepoReleases({}, 'abu-jrin-market', 10);
    expect(result.source).toBe('live');
    expect(result.fetchError).toBe(false);
    expect(result.items.map((i) => i.tag)).toEqual(['v1.5.10', 'v1.5.9']);
    expect(result.items[0].apkUrl).toBe(
      'https://github.com/Ali-awwww/abu-jrin-market/releases/download/v1.5.10/app-release.apk'
    );
    expect(result.items[0].apkSizeBytes).toBe(3525057);
    expect(result.items[0].hasRelease).toBe(true);
    // Cycle 8, (ح4) 335: the APK asset's download_count is kept.
    expect(result.items[0].apkDownloadCount).toBe(1234);
    // …and an asset without one yields null, not undefined or NaN.
    expect(result.items[1].apkDownloadCount).toBeNull();
  });

  test('a 404 is an absence, not a failure (empty list, fetchError false)', async () => {
    globalThis.fetch = (async () => ({
      ok: false,
      status: 404,
      json: async () => ({ message: 'Not Found' }),
    })) as any;
    const result = await getRepoReleases({}, 'abu-jrin-market', 10);
    expect(result.source).toBe('live');
    expect(result.items).toEqual([]);
    expect(result.fetchError).toBe(false);
  });

  test('a 500 is a failure (empty list, fetchError true)', async () => {
    globalThis.fetch = (async () => ({
      ok: false,
      status: 500,
      json: async () => ({}),
    })) as any;
    const result = await getRepoReleases({}, 'abu-jrin-market', 10);
    expect(result.items).toEqual([]);
    expect(result.fetchError).toBe(true);
  });

  test('the second call within 5 minutes reads KV, not GitHub', async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => [MA_RELEASE, MA_RELEASE_OLD],
      };
    }) as any;
    const { kv, store } = fakeKv();
    const env = { VISITS_KV: kv };
    const first = await getRepoReleases(env, 'abu-jrin-market', 10);
    expect(first.source).toBe('live');
    expect(fetchCalls).toBe(1);
    expect(store.has('releases:abu-jrin-market:v1:limit-10:page-1')).toBe(
      true
    );
    const second = await getRepoReleases(env, 'abu-jrin-market', 10);
    expect(second.source).toBe('cache');
    expect(fetchCalls).toBe(1);
    expect(second.items.map((i) => i.tag)).toEqual(['v1.5.10', 'v1.5.9']);
  });

  test('a malformed release entry is dropped, not fatal', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => [{ tag_name: '', published_at: '' }, MA_RELEASE_OLD],
    })) as any;
    const result = await getRepoReleases({}, 'abu-jrin-market', 10);
    expect(result.items.map((i) => i.tag)).toEqual(['v1.5.9']);
    expect(result.fetchError).toBe(false);
  });

  // QA-7 F2: an entry with an unparseable date is a malformed entry —
  // dropped like the others, never fatal to the whole list.
  test('an entry with a garbage date is dropped, not fatal', async () => {
    const garbage = {
      tag_name: 'v9.9.9',
      published_at: 'garbage-date',
      body: 'x',
      assets: [],
    };
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => [garbage, MA_RELEASE_OLD],
    })) as any;
    const result = await getRepoReleases({}, 'abu-jrin-market', 10);
    expect(result.items.map((i) => i.tag)).toEqual(['v1.5.9']);
    expect(result.fetchError).toBe(false);

    // Even alone, the garbage entry yields an empty list, not a failure.
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => [garbage],
    })) as any;
    const alone = await getRepoReleases({}, 'abu-jrin-market', 10);
    expect(alone.items).toEqual([]);
    expect(alone.fetchError).toBe(false);
    expect(alone.source).toBe('live');
  });
});

describe('fetchPreviousReleases (client)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('excludes the current (latest) tag from the list', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        fetchError: false,
        releases: [
          { tag: 'v1.5.10', publishedAt: '2026-12-03T11:56:00Z' },
          { tag: 'v1.5.9', publishedAt: '2026-11-20T10:00:00Z' },
        ],
      }),
    })) as any;
    const result = await fetchPreviousReleases('abu-jrin-market', 'v1.5.10');
    expect(result?.releases.map((r) => r.tag)).toEqual(['v1.5.9']);
    expect(result?.fetchError).toBe(false);
  });

  test('a failed endpoint returns null (caller shows a retry)', async () => {
    globalThis.fetch = (async () => ({ ok: false, json: async () => ({}) })) as any;
    expect(
      await fetchPreviousReleases('abu-jrin-market', 'v1.5.10')
    ).toBeNull();
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as any;
    expect(
      await fetchPreviousReleases('abu-jrin-market', 'v1.5.10')
    ).toBeNull();
  });
});

describe('getRepoReleases limit + hasMore (cycle 8, (ح4) 329)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function manyReleases(n: number) {
    return Array.from({ length: n }, (_, i) => ({
      tag_name: `v1.0.${n - i}`,
      published_at: '2026-12-03T11:56:00Z',
      body: 'x',
      html_url: 'https://example.invalid/r',
      assets: [],
    }));
  }

  test('limit is passed to GitHub as per_page and clamped to 1–30', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: any) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => [MA_RELEASE_OLD],
      };
    }) as any;
    await getRepoReleases({}, 'abu-jrin-market', 30);
    expect(urls[0]).toContain('per_page=30');
    await getRepoReleases({}, 'abu-jrin-market', 99);
    expect(urls[1]).toContain('per_page=30');
    await getRepoReleases({}, 'abu-jrin-market', 0);
    expect(urls[2]).toContain('per_page=10');
  });

  test('the KV cache key carries the limit', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => [MA_RELEASE_OLD],
    })) as any;
    const { store } = fakeKv();
    const env = { VISITS_KV: fakeKv().kv };
    // Same store for both calls so the key difference is visible.
    const kv = fakeKv();
    await getRepoReleases({ VISITS_KV: kv.kv }, 'abu-jrin-market', 30);
    expect(kv.store.has('releases:abu-jrin-market:v1:limit-30:page-1')).toBe(
      true
    );
    expect(kv.store.has('releases:abu-jrin-market:v1:limit-10:page-1')).toBe(
      false
    );
    void env;
    void store;
  });

  // Cycle 10, R6: the cycle-8 test below asserted the old heuristic
  // (`hasMore` true on ANY full page). The endpoint now derives it
  // from the exact total when known — a full LAST page (total an exact
  // multiple of the limit) has no more pages, so the visitor is spared
  // the extra empty «عرض المزيد» click. The heuristic survives only
  // when the total could not be determined (null).
  test('endpoint: hasMore is false on a full last page, true otherwise', async () => {
    // No Link header: a single page of 2 is the whole history, so the
    // total is 2 and a full page of limit 2 has nothing beyond it.
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => manyReleases(2),
    })) as any;
    const full = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&limit=2'
      ),
      env: {},
    });
    const fullJson = (await full.json()) as Record<string, unknown>;
    expect(full.status).toBe(200);
    expect(fullJson.limit).toBe(2);
    expect(fullJson.totalReleases).toBe(2);
    expect(fullJson.hasMore).toBe(false);
    expect((fullJson.releases as unknown[]).length).toBe(2);

    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => manyReleases(1),
    })) as any;
    const partial = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&limit=2'
      ),
      env: {},
    });
    const partialJson = (await partial.json()) as Record<string, unknown>;
    expect(partialJson.hasMore).toBe(false);
  });

  test('endpoint (R6): exact multiple of the limit — full page 2 of 20 has no more', async () => {
    // Page 2 is the last page (no rel="next"): total = 10 + 10 = 20.
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => manyReleases(10),
    })) as any;
    const res = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&limit=10&page=2'
      ),
      env: {},
    });
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.totalReleases).toBe(20);
    expect(json.hasMore).toBe(false);
  });

  test('endpoint (R6): full middle page still has more (total 25, page 2 of 10)', async () => {
    const link =
      '<https://api.github.com/repos/Ali-awwww/abu-jrin-market/releases?per_page=10&page=3>; rel="last", ' +
      '<https://api.github.com/repos/Ali-awwww/abu-jrin-market/releases?per_page=10&page=3>; rel="next"';
    globalThis.fetch = (async (url: any) => {
      const u = String(url);
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name === 'link' ? link : null) },
        json: async () =>
          u.includes('page=3') ? manyReleases(5) : manyReleases(10),
      };
    }) as any;
    const res = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&limit=10&page=2'
      ),
      env: {},
    });
    const json = (await res.json()) as Record<string, unknown>;
    // (3 − 1) × 10 + 5 last-page items = 25.
    expect(json.totalReleases).toBe(25);
    expect(json.hasMore).toBe(true);
  });

  test('endpoint (R6): total unknown (last-page fetch fails) falls back to the full-page heuristic', async () => {
    const link =
      '<https://api.github.com/repos/Ali-awwww/abu-jrin-market/releases?per_page=10&page=2>; rel="last", ' +
      '<https://api.github.com/repos/Ali-awwww/abu-jrin-market/releases?per_page=10&page=2>; rel="next"';
    globalThis.fetch = (async (url: any) => {
      const u = String(url);
      if (u.includes('page=2')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name === 'link' ? link : null) },
        json: async () => manyReleases(10),
      };
    }) as any;
    const res = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&limit=10&page=1'
      ),
      env: {},
    });
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.totalReleases).toBeNull();
    expect(json.hasMore).toBe(true);
  });

  test('endpoint: unknown repo is 400, missing limit defaults to 10', async () => {
    const bad = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=nope'
      ),
      env: {},
    });
    expect(bad.status).toBe(400);
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => [MA_RELEASE_OLD],
    })) as any;
    const def = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market'
      ),
      env: {},
    });
    const defJson = (await def.json()) as Record<string, unknown>;
    expect(defJson.limit).toBe(10);
  });
});

describe('535 — /api/releases ?repo= accepts clean slugs + any casing (cycle 18)', () => {
  // CONTRACT CHANGE (SPEC-18 §3): cycle-17 QA O1 pinned ?repo=AW →
  // 400 as "specified contract". That pin is revised: the router has
  // accepted every slug casing since 498, so the API must match it.
  // No test ever asserted the old 400 for a canonical slug (the only
  // ?repo= 400 pins are nope / not-a-repo / retired repos — all still
  // 400 after this change), so these are new tests, not rewrites.
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const okListFetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => [MA_RELEASE_OLD],
  })) as any;

  test('?repo=<clean slug / any casing> → 200 with the raw repo', async () => {
    for (const [param, rawRepo] of [
      ['AW', '-AW'],
      ['Vibe-coding', '-Vibe-coding'],
      ['-aw', '-AW'],
      ['-AW', '-AW'],
      ['Phone-Agent', 'phone-agent'],
      ['PHONE-AGENT', 'phone-agent'],
      ['vibe-coding', '-Vibe-coding'],
    ] as const) {
      globalThis.fetch = okListFetch;
      const res = await onRequestGet({
        request: new Request(
          `https://example.invalid/api/releases?repo=${encodeURIComponent(param)}`
        ),
        env: {},
      });
      expect(res.status).toBe(200);
      const json = (await res.json()) as Record<string, unknown>;
      expect(json.ok).toBe(true);
      expect(json.repo).toBe(rawRepo);
    }
  });

  test('?repo=<retired> / ?repo=<unknown> still 400 without touching GitHub', async () => {
    const throwingFetch = (async () => {
      throw new Error('must not fetch for a rejected repo');
    }) as any;
    globalThis.fetch = throwingFetch;
    for (const param of ['muslim-assistant', 'not-a-repo']) {
      const res = await onRequestGet({
        request: new Request(
          `https://example.invalid/api/releases?repo=${param}`
        ),
        env: {},
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok).toBe(false);
      expect(body.error).toBe('يرجى تحديد تطبيق صحيح من تطبيقات المنصة.');
    }
  });
});

describe('535 — resolveRepoParam (cycle 18)', () => {
  // The shared normaliser behind both ?repo= handlers (see
  // functions/api/_lib/latest.ts): raw repo, clean slug, or any
  // casing of either → the raw repo name; anything else → null.
  // ALLOWED_REPOS itself is NOT widened — it still holds exactly
  // the seven raw repo names.
  test('maps clean slugs and any casing to the raw repo; rejects the rest', async () => {
    const { resolveRepoParam } = await import(
      '../functions/api/_lib/latest'
    );
    expect(resolveRepoParam('phone-agent')).toBe('phone-agent');
    expect(resolveRepoParam('Phone-Agent')).toBe('phone-agent');
    expect(resolveRepoParam('PHONE-AGENT')).toBe('phone-agent');
    expect(resolveRepoParam('AW')).toBe('-AW');
    expect(resolveRepoParam('aw')).toBe('-AW');
    expect(resolveRepoParam('-aw')).toBe('-AW');
    expect(resolveRepoParam('-AW')).toBe('-AW');
    expect(resolveRepoParam('Vibe-coding')).toBe('-Vibe-coding');
    expect(resolveRepoParam('VIBE-CODING')).toBe('-Vibe-coding');
    expect(resolveRepoParam('-Vibe-coding')).toBe('-Vibe-coding');
    expect(resolveRepoParam('crash-diagnoser')).toBe('crash-diagnoser');
    expect(resolveRepoParam('Crash-Diagnoser')).toBe('crash-diagnoser');
    expect(resolveRepoParam('sadiq-al-muslim')).toBe('sadiq-al-muslim');
    expect(resolveRepoParam('SADIQ-AL-MUSLIM')).toBe('sadiq-al-muslim');
    expect(resolveRepoParam('Sadiq-Al-Muslim')).toBe('sadiq-al-muslim');
    expect(resolveRepoParam('abu-jrin-market')).toBe('abu-jrin-market');
    expect(resolveRepoParam('  AW  ')).toBe('-AW');
    expect(resolveRepoParam('muslim-assistant')).toBeNull();
    expect(resolveRepoParam('Muslim-Assistant')).toBeNull();
    expect(resolveRepoParam('al-rafeeq')).toBeNull();
    expect(resolveRepoParam('not-a-repo')).toBeNull();
    expect(resolveRepoParam('')).toBeNull();
    expect(resolveRepoParam('   ')).toBeNull();
  });
});

describe('fetchPreviousReleases limit passthrough (cycle 8, (ح4) 329)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('requests ?limit= and returns hasMore/limit', async () => {
    let seenUrl = '';
    globalThis.fetch = (async (url: any) => {
      seenUrl = String(url);
      return {
        ok: true,
        json: async () => ({
          ok: true,
          fetchError: false,
          hasMore: true,
          limit: 30,
          releases: [{ tag: 'v1.5.9', publishedAt: '2026-11-20T10:00:00Z' }],
        }),
      };
    }) as any;
    const result = await fetchPreviousReleases(
      'abu-jrin-market',
      'v1.5.10',
      30
    );
    expect(seenUrl).toContain('limit=30');
    expect(result?.hasMore).toBe(true);
    expect(result?.limit).toBe(30);
  });

  test('a payload without hasMore defaults to false', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        fetchError: false,
        releases: [{ tag: 'v1.5.9', publishedAt: '2026-11-20T10:00:00Z' }],
      }),
    })) as any;
    const result = await fetchPreviousReleases('abu-jrin-market', 'v1.5.10');
    expect(result?.hasMore).toBe(false);
    expect(result?.limit).toBe(10);
  });
});

describe('real pagination (cycle 9, (ح5) 398/408)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function manyReleases(n: number, startTag = 100) {
    return Array.from({ length: n }, (_, i) => ({
      tag_name: `v1.0.${startTag - i}`,
      published_at: '2026-12-03T11:56:00Z',
      body: 'x',
      html_url: 'https://example.invalid/r',
      assets: [],
    }));
  }

  test('page is passed to GitHub as page= and clamped to >= 1', async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (url: any) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => [MA_RELEASE_OLD],
      };
    }) as any;
    await getRepoReleases({}, 'abu-jrin-market', 10, 2);
    expect(urls[0]).toContain('per_page=10');
    expect(urls[0]).toContain('page=2');
    await getRepoReleases({}, 'abu-jrin-market', 10, 0);
    expect(urls[1]).toContain('page=1');
    await getRepoReleases({}, 'abu-jrin-market', 10, -5);
    expect(urls[2]).toContain('page=1');
  });

  test('the KV cache key carries the page (page 2 never reads page 1)', async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        json: async () => [MA_RELEASE_OLD],
      };
    }) as any;
    const kv = fakeKv();
    const env = { VISITS_KV: kv.kv };
    await getRepoReleases(env, 'abu-jrin-market', 10, 1);
    await getRepoReleases(env, 'abu-jrin-market', 10, 2);
    expect(calls).toBe(2);
    expect(
      kv.store.has('releases:abu-jrin-market:v1:limit-10:page-1')
    ).toBe(true);
    expect(
      kv.store.has('releases:abu-jrin-market:v1:limit-10:page-2')
    ).toBe(true);
    // A repeat page-1 call reads the cache, not GitHub.
    await getRepoReleases(env, 'abu-jrin-market', 10, 1);
    expect(calls).toBe(2);
  });

  test('totalReleases comes from the Link header (last page fetched once)', async () => {
    const link =
      '<https://api.github.com/repos/Ali-awwww/abu-jrin-market/releases?per_page=10&page=4>; rel="last", ' +
      '<https://api.github.com/repos/Ali-awwww/abu-jrin-market/releases?per_page=10&page=2>; rel="next"';
    globalThis.fetch = (async (url: any) => {
      const u = String(url);
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name === 'link' ? link : null) },
        json: async () =>
          u.includes('page=4') ? manyReleases(3) : manyReleases(10),
      };
    }) as any;
    const result = await getRepoReleases({}, 'abu-jrin-market', 10, 1);
    expect(result.items.length).toBe(10);
    // (4 − 1) × 10 + 3 last-page items = 33.
    expect(result.totalReleases).toBe(33);
  });

  test('totalReleases is the page size when this is the last page (no next link)', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: async () => manyReleases(2),
    })) as any;
    const result = await getRepoReleases({}, 'abu-jrin-market', 10, 1);
    expect(result.totalReleases).toBe(2);
  });

  test('a response without headers still works (total = this page, not a failure)', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => [MA_RELEASE_OLD],
    })) as any;
    const result = await getRepoReleases({}, 'abu-jrin-market', 10, 1);
    expect(result.fetchError).toBe(false);
    expect(result.items.length).toBe(1);
    // No Link header at all means GitHub sent a single page: the
    // whole history fits here, so the total is this page's size.
    expect(result.totalReleases).toBe(1);
  });

  test('endpoint: ?page= parses and clamps like ?limit=', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      json: async () => [MA_RELEASE_OLD],
    })) as any;
    const second = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&limit=10&page=2'
      ),
      env: {},
    });
    const secondJson = (await second.json()) as Record<string, unknown>;
    expect(secondJson.page).toBe(2);

    const missing = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market'
      ),
      env: {},
    });
    expect(((await missing.json()) as Record<string, unknown>).page).toBe(1);

    const zero = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&page=0'
      ),
      env: {},
    });
    expect(((await zero.json()) as Record<string, unknown>).page).toBe(1);

    const garbage = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&page=abc'
      ),
      env: {},
    });
    expect(((await garbage.json()) as Record<string, unknown>).page).toBe(1);
  });

  test('fetchPreviousReleases requests ?page= and returns page/totalReleases', async () => {
    let seenUrl = '';
    globalThis.fetch = (async (url: any) => {
      seenUrl = String(url);
      return {
        ok: true,
        json: async () => ({
          ok: true,
          fetchError: false,
          hasMore: true,
          limit: 10,
          page: 2,
          totalReleases: 33,
          releases: [{ tag: 'v1.5.8', publishedAt: '2026-11-01T10:00:00Z' }],
        }),
      };
    }) as any;
    const result = await fetchPreviousReleases(
      'abu-jrin-market',
      'v1.5.10',
      10,
      2
    );
    expect(seenUrl).toContain('page=2');
    expect(result?.page).toBe(2);
    expect(result?.totalReleases).toBe(33);
    expect(result?.releases.length).toBe(1);
  });

  test('a payload without totalReleases defaults to null', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        fetchError: false,
        hasMore: false,
        limit: 10,
        page: 1,
        releases: [{ tag: 'v1.5.9', publishedAt: '2026-11-20T10:00:00Z' }],
      }),
    })) as any;
    const result = await fetchPreviousReleases('abu-jrin-market', 'v1.5.10');
    expect(result?.page).toBe(1);
    expect(result?.totalReleases).toBeNull();
  });
});

describe('server-side exclusion (cycle 11, 454 residual) + R12 parsed last-page count', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  // A tiny fake GitHub: `total` releases v1.0.100, v1.0.99, … newest
  // first, paginated by per_page/page exactly like the real API, with
  // a correct Link header (rel="next" + rel="last"). The mock answers
  // EVERY GitHub call the code makes — the page fetch, the last-page
  // fetch for the total, the per_page=1 newest check and the per_page=1
  // top-up — so the pagination arithmetic is exercised end to end.
  function fakeGitHubUniverse(total: number, malformedOnLastPage = 0) {
    const all = Array.from({ length: total }, (_, i) => ({
      tag_name: `v1.0.${100 - i}`,
      published_at: '2026-12-03T11:56:00Z',
      body: 'x',
      html_url: 'https://example.invalid/r',
      assets: [],
    }));
    return (async (url: any) => {
      const u = new URL(String(url));
      const perPage = Number(u.searchParams.get('per_page') ?? '10');
      const pageNo = Number(u.searchParams.get('page') ?? '1');
      const lastPage = Math.max(1, Math.ceil(total / perPage));
      let slice: any[] = all.slice((pageNo - 1) * perPage, pageNo * perPage);
      if (malformedOnLastPage > 0 && pageNo === lastPage) {
        // Malformed entries (no tag_name): parseReleaseRaw drops them.
        slice = [
          ...slice,
          ...Array.from({ length: malformedOnLastPage }, () => ({
            published_at: '2026-12-03T11:56:00Z',
            body: 'x',
            html_url: 'https://example.invalid/r',
            assets: [],
          })),
        ];
      }
      const links: string[] = [];
      if (pageNo < lastPage) {
        links.push(
          `<https://api.github.com/x?per_page=${perPage}&page=${pageNo + 1}>; rel="next"`
        );
      }
      if (lastPage > 1) {
        links.push(
          `<https://api.github.com/x?per_page=${perPage}&page=${lastPage}>; rel="last"`
        );
      }
      return {
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name === 'link' ? links.join(', ') : null,
        },
        json: async () => slice,
      };
    }) as any;
  }

  test('page 1 with excludeTag returns 10 PREVIOUS releases (top-up from page 2)', async () => {
    globalThis.fetch = fakeGitHubUniverse(28);
    const result = await getRepoReleases(
      {},
      'abu-jrin-market',
      10,
      1,
      'v1.0.100'
    );
    // GitHub page 1 minus the latest (v1.0.100) is 9 — the 10th row
    // is the top-up, the first item of GitHub page 2 (v1.0.90).
    expect(result.items.map((i) => i.tag)).toEqual([
      'v1.0.99',
      'v1.0.98',
      'v1.0.97',
      'v1.0.96',
      'v1.0.95',
      'v1.0.94',
      'v1.0.93',
      'v1.0.92',
      'v1.0.91',
      'v1.0.90',
    ]);
    expect(result.excludedCurrentTag).toBe(true);
    // The raw total still counts all 28 releases (2×10 + 8).
    expect(result.totalReleases).toBe(28);
  });

  test('page 2 with excludeTag is shifted, not repeated: no dup, no gap', async () => {
    globalThis.fetch = fakeGitHubUniverse(28);
    const result = await getRepoReleases(
      {},
      'abu-jrin-market',
      10,
      2,
      'v1.0.100'
    );
    // Page 1 already showed …v1.0.90 as its 10th row, so page 2 must
    // start at v1.0.89 (GitHub page 2 minus its first item, topped up
    // with the first item of GitHub page 3, v1.0.80).
    expect(result.items.map((i) => i.tag)).toEqual([
      'v1.0.89',
      'v1.0.88',
      'v1.0.87',
      'v1.0.86',
      'v1.0.85',
      'v1.0.84',
      'v1.0.83',
      'v1.0.82',
      'v1.0.81',
      'v1.0.80',
    ]);
    expect(result.excludedCurrentTag).toBe(true);
    expect(result.totalReleases).toBe(28);
  });

  test('last page with excludeTag ends exactly at 27 shown, hasMore false at the endpoint', async () => {
    globalThis.fetch = fakeGitHubUniverse(28);
    const result = await getRepoReleases(
      {},
      'abu-jrin-market',
      10,
      3,
      'v1.0.100'
    );
    // Filtered total 27 = 2×10 + 7: the tail is v1.0.79…v1.0.73.
    expect(result.items.map((i) => i.tag)).toEqual([
      'v1.0.79',
      'v1.0.78',
      'v1.0.77',
      'v1.0.76',
      'v1.0.75',
      'v1.0.74',
      'v1.0.73',
    ]);
    expect(result.excludedCurrentTag).toBe(true);
    expect(result.totalReleases).toBe(28);

    const res = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&limit=10&page=3&excludeTag=v1.0.100'
      ),
      env: {},
    });
    const json = (await res.json()) as Record<string, unknown>;
    expect(json.totalReleases).toBe(28);
    expect(json.excludedCurrentTag).toBe(true);
    // (3−1)×10 + 7 = 27 < 28−1 = 27 is false — no phantom release.
    expect(json.hasMore).toBe(false);
    expect((json.releases as unknown[]).length).toBe(7);
  });

  test('endpoint page 1 with excludeTag: 10 rows, hasMore true, total raw', async () => {
    globalThis.fetch = fakeGitHubUniverse(28);
    const res = await onRequestGet({
      request: new Request(
        'https://example.invalid/api/releases?repo=abu-jrin-market&limit=10&page=1&excludeTag=v1.0.100'
      ),
      env: {},
    });
    const json = (await res.json()) as Record<string, unknown>;
    expect((json.releases as unknown[]).length).toBe(10);
    expect(json.totalReleases).toBe(28);
    expect(json.excludedCurrentTag).toBe(true);
    expect(json.hasMore).toBe(true);
  });

  test('excludeTag absent from the list: nothing excluded, total as-is (two caches racing)', async () => {
    globalThis.fetch = fakeGitHubUniverse(28);
    const result = await getRepoReleases(
      {},
      'abu-jrin-market',
      10,
      1,
      'v9.9.9'
    );
    expect(result.items.map((i) => i.tag)[0]).toBe('v1.0.100');
    expect(result.items.length).toBe(10);
    expect(result.excludedCurrentTag).toBe(false);
    expect(result.totalReleases).toBe(28);
  });

  test('R12: a malformed last-page entry does not inflate the total', async () => {
    // 27 valid releases: the last GitHub page (page 3) carries 7 valid
    // entries + 1 malformed entry without tag_name. The total must be
    // 20 + 7 = 27 — counting the raw page (8 entries) would say 28.
    globalThis.fetch = fakeGitHubUniverse(27, 1);
    const result = await getRepoReleases({}, 'abu-jrin-market', 10, 1);
    expect(result.items.length).toBe(10);
    expect(result.totalReleases).toBe(27);
  });

  test('the KV cache key separates excluded from unfiltered pages', async () => {
    let calls = 0;
    globalThis.fetch = ((async (...args: any[]) => {
      calls += 1;
      return fakeGitHubUniverse(28)(...args);
    }) as any);
    const kv = fakeKv();
    const env = { VISITS_KV: kv.kv };
    await getRepoReleases(env, 'abu-jrin-market', 10, 1, 'v1.0.100');
    await getRepoReleases(env, 'abu-jrin-market', 10, 1, 'v1.0.100');
    // One excluded page-1 fetch = 3 GitHub calls (page + last page for
    // the total + per_page=1 top-up); the second identical call reads
    // the cache and makes none.
    expect(calls).toBe(3);
    expect(
      kv.store.has(
        'releases:abu-jrin-market:v1:limit-10:page-1:exclude-v1.0.100'
      )
    ).toBe(true);
    // …but the same page WITHOUT the exclusion is a different key and
    // fetches live again (it must not serve the filtered page):
    // page + last page = 2 more calls.
    await getRepoReleases(env, 'abu-jrin-market', 10, 1);
    expect(calls).toBe(5);
    expect(
      kv.store.has('releases:abu-jrin-market:v1:limit-10:page-1')
    ).toBe(true);
  });

  test('a failed top-up returns the short page but does NOT cache it (live-walk finding)', async () => {
    // The live walk's limit=30 page 1 came back with 29 of 30 rows
    // when its top-up hit a transient GitHub failure — and that short
    // page would then have served one missing release for 5 minutes.
    // A degraded page is served (not failed) but never stored.
    let topUpCalls = 0;
    const universe = fakeGitHubUniverse(28);
    globalThis.fetch = (async (url: any) => {
      const u = String(url);
      if (u.includes('per_page=1') && u.includes('page=11')) {
        topUpCalls += 1;
        if (topUpCalls === 1) {
          return { ok: false, status: 500, json: async () => ({}) };
        }
      }
      return universe(url);
    }) as any;
    const kv = fakeKv();
    const env = { VISITS_KV: kv.kv };
    const first = await getRepoReleases(
      env,
      'abu-jrin-market',
      10,
      1,
      'v1.0.100'
    );
    expect(first.items.length).toBe(9);
    expect(first.excludedCurrentTag).toBe(true);
    expect(first.totalReleases).toBe(28);
    expect(
      kv.store.has(
        'releases:abu-jrin-market:v1:limit-10:page-1:exclude-v1.0.100'
      )
    ).toBe(false);
    // The second call re-fetches live (no cache hit) and the top-up
    // works this time: the full 10 rows, nothing lost.
    const second = await getRepoReleases(
      env,
      'abu-jrin-market',
      10,
      1,
      'v1.0.100'
    );
    expect(second.items.length).toBe(10);
    expect(second.items.map((i) => i.tag)[9]).toBe('v1.0.90');
    expect(topUpCalls).toBe(2);
  });

  test('cycle 12: page 2 shift check reads the newest tag from cached page 1, not a live GitHub call', async () => {
    // BUILD-11 non-blocking 2: the shift check used to cost one live
    // GitHub call (per_page=1&page=1) per page > 1. Page 1 now records
    // its newest tag in its cache payload, and page 2 reads it from
    // KV. Proof: fail the live newest check outright — page 2 must
    // still shift correctly (start at v1.0.89, not v1.0.90).
    const kv = fakeKv();
    const env = { VISITS_KV: kv.kv };
    globalThis.fetch = fakeGitHubUniverse(28);
    const first = await getRepoReleases(
      env,
      'abu-jrin-market',
      10,
      1,
      'v1.0.100'
    );
    expect(first.excludedCurrentTag).toBe(true);
    const page1Raw = kv.store.get(
      'releases:abu-jrin-market:v1:limit-10:page-1:exclude-v1.0.100'
    );
    expect(typeof page1Raw).toBe('string');
    expect(JSON.parse(page1Raw as string).newestTag).toBe('v1.0.100');
    // Now break ONLY the live newest check (per_page=1&page=1): the
    // page fetch, the last-page fetch and the top-up keep working.
    const universe = fakeGitHubUniverse(28);
    let newestCheckCalls = 0;
    globalThis.fetch = (async (url: any) => {
      const u = new URL(String(url));
      if (
        u.searchParams.get('per_page') === '1' &&
        u.searchParams.get('page') === '1'
      ) {
        newestCheckCalls += 1;
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return universe(url);
    }) as any;
    const second = await getRepoReleases(
      env,
      'abu-jrin-market',
      10,
      2,
      'v1.0.100'
    );
    expect(newestCheckCalls).toBe(0);
    expect(second.excludedCurrentTag).toBe(true);
    expect(second.items.map((i) => i.tag)[0]).toBe('v1.0.89');
    expect(second.items.map((i) => i.tag)[9]).toBe('v1.0.80');
  });

  test('fetchPreviousReleases sends ?excludeTag= (encoded +) and trusts the server flag', async () => {
    let seenUrl = '';
    globalThis.fetch = (async (url: any) => {
      seenUrl = String(url);
      return {
        ok: true,
        json: async () => ({
          ok: true,
          fetchError: false,
          hasMore: true,
          limit: 10,
          page: 1,
          totalReleases: 228,
          excludedCurrentTag: true,
          // Already filtered server-side: the latest is absent.
          releases: [
            { tag: 'v1.4.1+326', publishedAt: '2026-12-04T08:33:00Z' },
          ],
        }),
      };
    }) as any;
    const result = await fetchPreviousReleases(
      'muslim-assistant',
      'v1.4.2+327'
    );
    expect(seenUrl).toContain('excludeTag=v1.4.2%2B327');
    expect(result?.releases.map((r) => r.tag)).toEqual(['v1.4.1+326']);
    expect(result?.excludedCurrentTag).toBe(true);
    expect(result?.totalReleases).toBe(228);
  });
});
describe('dev server mounts (cycle 10, O4/R13 + 451)', () => {
  test('/api/latest and GET /api/chat are mounted in server.ts', () => {
    const server = readFileSync(
      new URL('../server.ts', import.meta.url),
      'utf8'
    );
    expect(server.includes("app.get('/api/latest'")).toBe(true);
    expect(server.includes('latestOnRequestGet')).toBe(true);
    expect(server.includes("app.get('/api/chat'")).toBe(true);
    expect(server.includes('chatQuotaOnRequestGet')).toBe(true);
    // Mounted BEFORE the Vite middleware / SPA fallback, like
    // /api/releases — otherwise they answer with index.html.
    expect(
      server.indexOf("app.get('/api/latest'") <
        server.indexOf('vite.middlewares')
    ).toBe(true);
    // Cycle 10, 451: the quota is per-IP, so GET /api/chat forwards
    // the client-IP headers into the Functions request — a bare
    // `new Request(url)` carries none and the handler fails closed.
    expect(server.includes("'cf-connecting-ip'")).toBe(true);
    expect(server.includes("'x-forwarded-for'")).toBe(true);
  });
});

describe('dev server mounts (cycle 16, 488 — /api/readmes)', () => {
  test('/api/readmes is mounted in server.ts (same pattern as /api/releases)', () => {
    const server = readFileSync(
      new URL('../server.ts', import.meta.url),
      'utf8'
    );
    expect(server.includes("app.get('/api/readmes'")).toBe(true);
    expect(server.includes('readmesOnRequestGet')).toBe(true);
    // The mount passes the dev KV + GITHUB_TOKEN as env, like
    // /api/releases — without the env the handler has no cache.
    expect(server.includes('VISITS_KV: devKv')).toBe(true);
    // Mounted BEFORE the Vite middleware / SPA fallback, like
    // /api/releases — otherwise it answers with index.html.
    expect(
      server.indexOf("app.get('/api/readmes'") <
        server.indexOf('vite.middlewares')
    ).toBe(true);
    // The top-of-file mount list (cycle-8 comment block) names
    // readmes too, so the comment stays true.
    const head = server.slice(0, server.indexOf("import { onRequestGet"));
    expect(head.includes('/api/readmes')).toBe(true);
  });

  test('the mounted handler answers JSON for the eight apps (not the SPA page)', async () => {
    // Direct handler invocation with a stubbed GitHub fetch — the
    // same proof the mount gives in dev: a JSON body with all eight
    // readmes, never index.html. (No live server is spawned in this
    // suite; the mount itself is pinned by the source test above.)
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => ({
        ok: true,
        status: 200,
        text: async () => '# Test README',
      })) as any;
      const { kv } = fakeKv();
      const res = await readmesOnRequestGet({
        request: new Request('http://localhost:3000/api/readmes'),
        env: { VISITS_KV: kv, GITHUB_TOKEN: '' },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toContain('application/json');
      const body = (await res.json()) as {
        ok: boolean;
        apps: { repo: string; status: string; markdown: string | null }[];
      };
      expect(body.ok).toBe(true);
      expect(body.apps.map((a) => a.repo)).toEqual([
        'phone-agent',
        'abu-jrin-market',
        '-Vibe-coding',
        '-AW',
        'crash-diagnoser',
        'family-games',
        'sadiq-al-muslim',
        'sibaq-al-maalumat',
      ]);
      for (const app of body.apps) {
        expect(app.status).toBe('ready');
        expect(app.markdown).toBe('# Test README');
      }
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('/api/readmes ?repo= filtering (cycle 17, 494)', () => {
  // Direct handler invocation with a stubbed GitHub fetch (same style
  // as the mount test above). The no-param contract is unchanged: the
  // client calls /api/readmes with no param and must keep getting all
  // eight READMEs. With ?repo=, one README — and 400 for an unknown
  // repo, mirroring /api/releases.
  const callReadmes = async (url: string, fetchStub: any) => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = fetchStub;
      const { kv } = fakeKv();
      return await readmesOnRequestGet({
        request: new Request(url),
        env: { VISITS_KV: kv, GITHUB_TOKEN: '' },
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  };
  const okFetch = (async () => ({
    ok: true,
    status: 200,
    text: async () => '# Test README',
  })) as any;

  test('no ?repo= → 200 with all 8 READMEs (contract unchanged)', async () => {
    const res = await callReadmes(
      'http://localhost:3000/api/readmes',
      okFetch
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      apps: { repo: string; status: string }[];
    };
    expect(body.ok).toBe(true);
    expect(body.apps.map((a) => a.repo)).toEqual([
      'phone-agent',
      'abu-jrin-market',
      '-Vibe-coding',
      '-AW',
      'crash-diagnoser',
      'family-games',
      'sadiq-al-muslim',
      'sibaq-al-maalumat',
    ]);
  });

  test('?repo=phone-agent → 200 with that one README only', async () => {
    const res = await callReadmes(
      'http://localhost:3000/api/readmes?repo=phone-agent',
      okFetch
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      apps: { repo: string; status: string; markdown: string | null }[];
    };
    expect(body.ok).toBe(true);
    expect(body.apps.map((a) => a.repo)).toEqual(['phone-agent']);
    expect(body.apps[0].status).toBe('ready');
    expect(body.apps[0].markdown).toBe('# Test README');
  });

  test('?repo=not-a-repo → 400 without touching GitHub', async () => {
    // A throwing fetch proves the unknown repo is rejected before
    // any fetch: validation happens first, mirroring /api/releases.
    const throwingFetch = (async () => {
      throw new Error('must not fetch for an unknown repo');
    }) as any;
    const res = await callReadmes(
      'http://localhost:3000/api/readmes?repo=not-a-repo',
      throwingFetch
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(typeof body.error).toBe('string');
    expect(body.error.length).toBeGreaterThan(0);
  });

  test('535 (cycle 18): ?repo=<clean slug / any casing> → 200 with that one README (CONTRACT CHANGE, SPEC-18 §3)', async () => {
    // Cycle-17 QA O1 pinned ?repo=AW → 400; revised in cycle 18 —
    // the router accepts every slug casing since 498, so the API
    // must match it. The response still carries the RAW repo name.
    for (const [param, rawRepo] of [
      ['AW', '-AW'],
      ['Vibe-coding', '-Vibe-coding'],
      ['-aw', '-AW'],
      ['Phone-Agent', 'phone-agent'],
    ] as const) {
      const res = await callReadmes(
        `http://localhost:3000/api/readmes?repo=${encodeURIComponent(param)}`,
        okFetch
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        ok: boolean;
        apps: { repo: string; status: string; markdown: string | null }[];
      };
      expect(body.ok).toBe(true);
      expect(body.apps.map((a) => a.repo)).toEqual([rawRepo]);
      expect(body.apps[0].status).toBe('ready');
      expect(body.apps[0].markdown).toBe('# Test README');
    }
  });

  test('535 (cycle 18): ?repo=<retired> still 400 without touching GitHub', async () => {
    const throwingFetch = (async () => {
      throw new Error('must not fetch for a retired repo');
    }) as any;
    for (const param of ['muslim-assistant', 'adhan-reminder']) {
      const res = await callReadmes(
        `http://localhost:3000/api/readmes?repo=${param}`,
        throwingFetch
      );
      expect(res.status).toBe(400);
      const body = (await res.json()) as { ok: boolean; error: string };
      expect(body.ok).toBe(false);
      expect(body.error).toBe('يرجى تحديد تطبيق صحيح من تطبيقات المنصة.');
    }
  });

  test('?repo= (empty) behaves like no param → 200 with all 8', async () => {
    const res = await callReadmes(
      'http://localhost:3000/api/readmes?repo=',
      okFetch
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      apps: { repo: string }[];
    };
    expect(body.ok).toBe(true);
    expect(body.apps).toHaveLength(8);
  });
});

describe('fetchPreviousReleases (cycle 10, 454 — the latest is excluded, the total is not)', () => {
  test('excludedCurrentTag is true when the fetched page held the latest tag', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        fetchError: false,
        hasMore: true,
        limit: 10,
        page: 1,
        totalReleases: 227,
        releases: [
          { tag: 'v1.4.1+326', publishedAt: '2026-12-04T08:33:00Z' },
          { tag: 'v1.4.0+325', publishedAt: '2026-12-03T10:00:00Z' },
        ],
      }),
    })) as any;
    const result = await fetchPreviousReleases(
      'muslim-assistant',
      'v1.4.1+326'
    );
    // The latest is filtered out of the list, but the flag says so —
    // the detail page shows 227 − 1 = 226, not 227.
    expect(result?.releases.map((r) => r.tag)).toEqual(['v1.4.0+325']);
    expect(result?.excludedCurrentTag).toBe(true);
    expect(result?.totalReleases).toBe(227);
  });

  test('excludedCurrentTag is false when no fetched page held the latest tag', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        fetchError: false,
        hasMore: false,
        limit: 10,
        page: 2,
        totalReleases: 227,
        releases: [
          { tag: 'v1.4.0+325', publishedAt: '2026-12-03T10:00:00Z' },
        ],
      }),
    })) as any;
    const result = await fetchPreviousReleases(
      'muslim-assistant',
      'v1.4.1+326',
      10,
      2
    );
    expect(result?.excludedCurrentTag).toBe(false);
  });
});

// 2026-12-12 — same resilience pattern as /api/latest (stale-merge +
// backoff-cap fixes): a rejected GITHUB_TOKEN must not fail the list,
// a rate limit must be remembered (capped at 15 minutes) instead of
// re-hammering GitHub on every request, and a transient failure must
// serve the last known list instead of an empty section.
describe('getRepoReleases resilience (401 fallback + backoff + stale)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const headersOf = (map: Record<string, string>) => ({
    get: (name: string) => map[name.toLowerCase()] ?? null,
  });

  test('a 401 with a token retries unauthenticated and succeeds', async () => {
    const seenAuth: Array<string | undefined> = [];
    globalThis.fetch = (async (_url: string, opts: any) => {
      seenAuth.push(opts?.headers?.Authorization);
      if (opts?.headers?.Authorization) {
        return { ok: false, status: 401, headers: headersOf({}), json: async () => ({}) };
      }
      return {
        ok: true,
        status: 200,
        headers: headersOf({}),
        json: async () => [MA_RELEASE, MA_RELEASE_OLD],
      };
    }) as any;
    const result = await getRepoReleases(
      { GITHUB_TOKEN: 'bad-token' },
      'abu-jrin-market',
      10
    );
    expect(result.source).toBe('live');
    expect(result.fetchError).toBe(false);
    expect(result.items.map((i) => i.tag)).toEqual(['v1.5.10', 'v1.5.9']);
    expect(seenAuth).toEqual(['Bearer bad-token', undefined]);
  });

  test('a rate limit is stored capped at 15 minutes and the next call skips GitHub', async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return {
        ok: false,
        status: 403,
        headers: headersOf({
          'x-ratelimit-remaining': '0',
          'retry-after': '3600',
        }),
        json: async () => ({}),
      };
    }) as any;
    const { kv, store } = fakeKv();
    const env = { VISITS_KV: kv };
    const first = await getRepoReleases(env, 'abu-jrin-market', 10);
    expect(first.fetchError).toBe(true);
    expect(first.items).toEqual([]);
    const stored = JSON.parse(
      store.get('releases:abu-jrin-market:v1:limit-10:page-1') ?? '{}'
    );
    expect(typeof stored.retryAfterUntil).toBe('number');
    // Retry-After said 1 hour; the stored backoff is capped at 15 min.
    expect(stored.retryAfterUntil - stored.fetchedAt).toBeLessThanOrEqual(
      15 * 60 * 1000
    );
    const second = await getRepoReleases(env, 'abu-jrin-market', 10);
    expect(fetchCalls).toBe(1);
    expect(second.fetchError).toBe(true);
    expect(second.items).toEqual([]);
  });

  test('a transient failure serves the stale cached list, then backs off', async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return {
        ok: false,
        status: 429,
        headers: headersOf({ 'retry-after': '600' }),
        json: async () => ({}),
      };
    }) as any;
    const { kv, store } = fakeKv();
    const oldFetchedAt = Date.now() - 60 * 60 * 1000;
    store.set(
      'releases:abu-jrin-market:v1:limit-10:page-1',
      JSON.stringify({
        fetchedAt: oldFetchedAt,
        items: [{ tag: 'v1.5.10', fetchError: false }],
        fetchError: false,
        totalReleases: 2,
        excludedCurrentTag: false,
      })
    );
    const env = { VISITS_KV: kv };
    const result = await getRepoReleases(env, 'abu-jrin-market', 10);
    expect(result.source).toBe('stale-cache');
    expect(result.fetchError).toBe(true);
    expect(result.items.map((i) => i.tag)).toEqual(['v1.5.10']);
    expect(result.totalReleases).toBe(2);
    expect(new Date(result.fetchedAt).getTime()).toBe(oldFetchedAt);
    const again = await getRepoReleases(env, 'abu-jrin-market', 10);
    expect(fetchCalls).toBe(1);
    expect(again.source).toBe('stale-cache');
    expect(again.items.map((i) => i.tag)).toEqual(['v1.5.10']);
  });

  test('a far-future stored backoff cannot freeze the list past fetchedAt + 15 min', async () => {
    let fetchCalls = 0;
    globalThis.fetch = (async () => {
      fetchCalls += 1;
      return {
        ok: true,
        status: 200,
        headers: headersOf({}),
        json: async () => [MA_RELEASE],
      };
    }) as any;
    const { kv, store } = fakeKv();
    store.set(
      'releases:abu-jrin-market:v1:limit-10:page-1',
      JSON.stringify({
        fetchedAt: Date.now() - 20 * 60 * 1000,
        items: [{ tag: 'v1.5.9', fetchError: false }],
        fetchError: false,
        totalReleases: 1,
        excludedCurrentTag: false,
        retryAfterUntil: Date.now() + 2 * 60 * 60 * 1000,
      })
    );
    const result = await getRepoReleases(
      { VISITS_KV: kv },
      'abu-jrin-market',
      10
    );
    expect(fetchCalls).toBe(1);
    expect(result.source).toBe('live');
    expect(result.items.map((i) => i.tag)).toEqual(['v1.5.10']);
  });

  test('the cached list is stored for 7 days so stale fallback survives', async () => {
    globalThis.fetch = (async () => ({
      ok: true,
      status: 200,
      headers: headersOf({}),
      json: async () => [MA_RELEASE],
    })) as any;
    const puts: Array<{ key: string; opts: any }> = [];
    const kv = {
      get: async () => null,
      put: async (key: string, _value: string, opts?: any) => {
        puts.push({ key, opts });
      },
    };
    await getRepoReleases({ VISITS_KV: kv }, 'abu-jrin-market', 10);
    expect(puts.length).toBe(1);
    expect(puts[0].opts?.expirationTtl).toBe(7 * 24 * 60 * 60);
  });
});
