// 2026-12-12 — /api/latest must never erase known data on a transient
// GitHub failure: partial snapshots merge with the previous good one,
// a rejected token falls back to unauthenticated, and a rate limit
// backs off instead of re-hammering every cache expiry.
import {
  APPS,
  getLatestReleases,
  type LatestReleaseItem,
} from '../functions/api/_lib/latest';

function goodItem(repo: string, name: string, tag: string): LatestReleaseItem {
  return {
    repo,
    name,
    category: 'أدوات',
    hasRelease: true,
    tag,
    publishedAt: '2026-12-11T02:54:35Z',
    damascus: '11 ديسمبر 2026، 5:54 ص',
    damascusDate: '11 ديسمبر 2026',
    relative: 'منذ يوم',
    apkUrl: `https://example.invalid/${repo}.apk`,
    apkName: `${repo}.apk`,
    apkSizeBytes: 12345,
    apkDownloadCount: 7,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    webUrl: null,
    androidScheme: null,
    htmlUrl: 'https://example.invalid/r',
    body: 'تحديث',
    isNew: false,
    apkSha256: 'a'.repeat(64),
    downloadVerified: true,
    fetchError: false,
  };
}

function makeKv(seedItems: LatestReleaseItem[] | null, seedAgeMs = 30 * 60 * 1000) {
  const store = new Map<string, string>();
  const puts: Array<{ key: string; value: string; opts: any }> = [];
  if (seedItems) {
    store.set(
      'latest:releases:v2',
      JSON.stringify({
        fetchedAt: Date.now() - seedAgeMs,
        items: seedItems,
        githubAuthenticated: false,
        partialFailure: false,
      })
    );
  }
  return {
    store,
    puts,
    get: async (key: string) => store.get(key) ?? null,
    put: async (key: string, value: string, opts?: any) => {
      puts.push({ key, value, opts });
      store.set(key, value);
    },
  };
}

describe('getLatestReleases stale-merge', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const okRelease = (tag: string) => ({
    tag_name: tag,
    published_at: '2026-12-12T02:54:35Z',
    body: 'جديد',
    html_url: 'https://example.invalid/r',
    assets: [],
  });

  function stubFetch(
    handler: (repo: string, headers: any) => { status: number; body?: unknown; headers?: Record<string, string> }
  ) {
    const calls: Array<{ repo: string; headers: any }> = [];
    globalThis.fetch = (async (url: any, init: any) => {
      const repo = String(url).split('/repos/Ali-awwww/')[1]?.split('/')[0] ?? '';
      calls.push({ repo, headers: init?.headers ?? {} });
      const { status, body, headers } = handler(repo, init?.headers ?? {});
      return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (n: string) => headers?.[n.toLowerCase()] ?? null },
        json: async () => body ?? {},
      };
    }) as any;
    return calls;
  }

  test('partial GitHub failure serves last known good per app and caches the merged snapshot', async () => {
    const previous = APPS.map((a) => goodItem(a.repo, a.name, 'v-old'));
    const kv = makeKv(previous);
    stubFetch((repo) =>
      repo === 'crash-diagnoser' || repo === 'family-games'
        ? { status: 200, body: okRelease('v-new') }
        : { status: 403, body: { message: 'rate limited' } }
    );
    const snapshot = await getLatestReleases({ VISITS_KV: kv });
    expect(snapshot.partialFailure).toBe(true);
    // Failed apps keep their known release + download, not null/fetchError.
    const sibaq = snapshot.items.find((i) => i.repo === 'sibaq-al-maalumat');
    expect(sibaq?.hasRelease).toBe(true);
    expect(sibaq?.tag).toBe('v-old');
    expect(sibaq?.apkUrl).toBeTruthy();
    expect(sibaq?.fetchError).toBe(false);
    // Succeeded apps show the new data.
    expect(snapshot.items.find((i) => i.repo === 'crash-diagnoser')?.tag).toBe('v-new');
    // The cache now holds the merged snapshot, not the partial one.
    const cached = JSON.parse(kv.store.get('latest:releases:v2')!);
    const cachedSibaq = cached.items.find((i: any) => i.repo === 'sibaq-al-maalumat');
    expect(cachedSibaq.tag).toBe('v-old');
    expect(cachedSibaq.fetchError).toBe(false);
    // Storage TTL far exceeds the freshness window so the stale copy
    // still exists when GitHub fails.
    const snapshotPut = kv.puts.find((p) => p.key === 'latest:releases:v2');
    expect(snapshotPut?.opts?.expirationTtl).toBeGreaterThan(24 * 60 * 60);
  });

  test('rejected GITHUB_TOKEN falls back to unauthenticated fetch', async () => {
    const kv = makeKv(null);
    const calls = stubFetch((_repo, headers) =>
      headers.Authorization
        ? { status: 401, body: { message: 'Bad credentials' } }
        : { status: 200, body: okRelease('v1.0.0') }
    );
    const snapshot = await getLatestReleases({ VISITS_KV: kv, GITHUB_TOKEN: 'bad-token' });
    expect(snapshot.partialFailure).toBe(false);
    expect(snapshot.items.every((i) => i.hasRelease)).toBe(true);
    // Token tried once, then the round continues unauthenticated.
    expect(calls.filter((c) => c.headers.Authorization).length).toBe(1);
  });

  test('rate limit stops remaining fetches and backs off on the next call', async () => {
    const previous = APPS.map((a) => goodItem(a.repo, a.name, 'v-old'));
    const kv = makeKv(previous);
    const calls = stubFetch(() => ({
      status: 429,
      body: { message: 'rate limited' },
      headers: { 'retry-after': '600' },
    }));
    const first = await getLatestReleases({ VISITS_KV: kv });
    expect(first.partialFailure).toBe(true);
    expect(first.items.every((i) => i.hasRelease && i.tag === 'v-old')).toBe(true);
    // Stopped at the first rate-limited response instead of firing all 8.
    expect(calls.length).toBe(1);
    // Next call inside the backoff window: zero GitHub calls, stale served.
    const second = await getLatestReleases({ VISITS_KV: kv });
    expect(calls.length).toBe(1);
    expect(second.items.every((i) => i.hasRelease)).toBe(true);
    expect(second.partialFailure).toBe(true);
  });
});
