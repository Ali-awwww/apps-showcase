// Cycle 7 — partialFailure distinguishes absence from failure
// (backlog 259): a 404 «no release» must not make the assistant claim
// that fetching "some versions" failed.
import {
  APPS,
  buildLatestFactsBlock,
  buildSnapshot,
  getLatestReleases,
  type LatestReleaseItem,
  type LatestSnapshot,
} from '../functions/api/_lib/latest';

function item(overrides: Partial<LatestReleaseItem> = {}): LatestReleaseItem {
  return {
    repo: 'muslim-assistant',
    name: 'مساعد المسلم',
    category: 'إسلامي',
    hasRelease: true,
    tag: 'v1.3.9+324',
    publishedAt: '2026-12-03T02:54:35Z',
    damascus: '3 ديسمبر 2026، 5:54 ص',
    damascusDate: '3 ديسمبر 2026',
    relative: 'منذ 11 ساعة',
    apkUrl: 'https://example.invalid/ma.apk',
    apkName: 'app-release.apk',
    apkSizeBytes: 91943909,
    apkDownloadCount: 1234,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    webUrl: null,
    androidScheme: null,
    htmlUrl: 'https://example.invalid/ma',
    body: 'تحديث',
    isNew: true,
    fetchError: false,
    ...overrides,
  };
}

function absentItem(repo: string, name: string): LatestReleaseItem {
  return item({
    repo,
    name,
    hasRelease: false,
    tag: null,
    publishedAt: null,
    damascus: null,
    damascusDate: null,
    relative: null,
    apkUrl: null,
    apkName: null,
    apkSizeBytes: null,
    htmlUrl: null,
    body: null,
    isNew: false,
    fetchError: false,
  });
}

function failedItem(repo: string, name: string): LatestReleaseItem {
  return { ...absentItem(repo, name), fetchError: true };
}

describe('buildLatestFactsBlock', () => {
  test('an app with no release (404) does NOT earn the "تعذّر جلب" note', () => {
    const snapshot = buildSnapshot(
      [item(), absentItem('adhan-reminder', 'مذكر الأذان')],
      Date.now(),
      'live',
      true,
      false
    );
    const block = buildLatestFactsBlock(snapshot);
    expect(block).not.toContain('تعذّر جلب بيانات');
    expect(block).toContain('ليس لها إصدار منشور بعد: مذكر الأذان');
  });

  test('a real fetch failure names the failed app in the note', () => {
    const snapshot = buildSnapshot(
      [item(), failedItem('adhan-reminder', 'مذكر الأذان')],
      Date.now(),
      'live',
      true,
      true
    );
    const block = buildLatestFactsBlock(snapshot);
    expect(block).toContain('تعذّر جلب بيانات إصدارات مذكر الأذان');
    // …and the failed app is NOT listed as "without a release".
    expect(block).not.toContain('ليس لها إصدار منشور بعد');
  });
});

describe('getLatestReleases with stubbed GitHub', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function stubFetch(
    handler: (repo: string) => { status: number; body?: unknown }
  ) {
    globalThis.fetch = (async (url: any) => {
      const repo = String(url).split('/repos/Ali-awwww/')[1]?.split('/')[0] ?? '';
      const { status, body } = handler(repo);
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => body ?? {},
      };
    }) as any;
  }

  const okRelease = {
    tag_name: 'v1.0.0',
    published_at: '2026-12-03T02:54:35Z',
    body: 'تحديث',
    html_url: 'https://example.invalid/r',
    assets: [],
  };

  test('one 404 among healthy releases → partialFailure false', async () => {
    stubFetch((repo) =>
      repo === 'crash-diagnoser'
        ? { status: 404, body: { message: 'Not Found' } }
        : { status: 200, body: okRelease }
    );
    const snapshot: LatestSnapshot = await getLatestReleases({});
    expect(snapshot.partialFailure).toBe(false);
    expect(snapshot.source).toBe('live');
    const crash = snapshot.items.find((i) => i.repo === 'crash-diagnoser');
    expect(crash?.hasRelease).toBe(false);
    expect(crash?.fetchError).toBe(false);
  });

  test('one 500 among healthy releases → partialFailure true', async () => {
    stubFetch((repo) =>
      repo === 'crash-diagnoser'
        ? { status: 500, body: {} }
        : { status: 200, body: okRelease }
    );
    const snapshot: LatestSnapshot = await getLatestReleases({});
    expect(snapshot.partialFailure).toBe(true);
    const crash = snapshot.items.find((i) => i.repo === 'crash-diagnoser');
    expect(crash?.fetchError).toBe(true);
  });

  test('all 404s → source empty, partialFailure false (nothing failed)', async () => {
    stubFetch(() => ({ status: 404, body: { message: 'Not Found' } }));
    const snapshot: LatestSnapshot = await getLatestReleases({});
    expect(snapshot.source).toBe('empty');
    expect(snapshot.partialFailure).toBe(false);
    expect(snapshot.latest).toBeNull();
  });

  // QA-7 F1: a stale KV entry + all-404 live must NOT surface the stale
  // entries as current with a false "تعذّر جلب" note — nothing failed.
  // The same stale entry IS served (as stale-cache, partialFailure true)
  // when the live fetch really fails (all 500).
  test('all 404s + stale cache → empty/false; all 500s + stale cache → stale-cache/true', async () => {
    function staleKv() {
      const store = new Map<string, string>();
      const staleItems = APPS.map((a) =>
        item({ repo: a.repo, name: a.name, fetchError: false })
      );
      store.set(
        // Cycle 15, 482: the cache key bumped v1 → v2 with the
        // removal — the stale entry must be seeded under the key
        // the code actually reads, or the (b) half of this test
        // can never see the stale cache.
        'latest:releases:v2',
        JSON.stringify({
          fetchedAt: Date.now() - 10 * 60 * 1000, // 10 minutes old: stale
          items: staleItems,
          githubAuthenticated: false,
          partialFailure: false,
        })
      );
      return {
        get: async (key: string) => store.get(key) ?? null,
        put: async (key: string, value: string) => {
          store.set(key, value);
        },
      };
    }

    // (a) All 404: GitHub answered "no releases anywhere" — the fresh
    // empty snapshot is the answer, not the stale cache.
    stubFetch(() => ({ status: 404, body: { message: 'Not Found' } }));
    const all404: LatestSnapshot = await getLatestReleases({
      VISITS_KV: staleKv(),
    });
    expect(all404.source).toBe('empty');
    expect(all404.partialFailure).toBe(false);
    expect(all404.latest).toBeNull();
    expect(all404.items.every((i) => !i.hasRelease)).toBe(true);
    const block404 = buildLatestFactsBlock(all404);
    expect(block404).not.toContain('تعذّر جلب بيانات');
    expect(block404).not.toContain('v1.3.9+324'); // no stale tag presented

    // (b) All 500: a real failure — the stale cache is still the fallback.
    stubFetch(() => ({ status: 500, body: {} }));
    const all500: LatestSnapshot = await getLatestReleases({
      VISITS_KV: staleKv(),
    });
    expect(all500.source).toBe('stale-cache');
    expect(all500.partialFailure).toBe(true);
    expect(all500.latest?.tag).toBe('v1.3.9+324');
  });
});
