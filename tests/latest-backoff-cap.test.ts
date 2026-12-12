// Rate-limit backoff must be capped: one far-future GitHub reset
// header froze /api/latest on stale-cache for hours (2026-12-12),
// hiding new releases while stale-merge kept old data visible.
import {
  APPS,
  getLatestReleases,
  type LatestReleaseItem,
} from '../functions/api/_lib/latest';

const CAP_MS = 15 * 60 * 1000;

function item(repo: string, name: string, tag: string): LatestReleaseItem {
  return {
    repo, name, category: '', hasRelease: true, tag,
    publishedAt: '2026-12-12T08:00:00Z', damascus: null, damascusDate: null,
    relative: null, apkUrl: null, apkName: null, apkSizeBytes: null,
    apkDownloadCount: null, apkSha256: null, downloadVerified: false,
    deltaUrl: null, deltaName: null, deltaSizeBytes: null, webUrl: null,
    androidScheme: null, htmlUrl: null, body: null, isNew: true,
    fetchError: false,
  } as LatestReleaseItem;
}

function kvWith(previous: object) {
  const store = new Map<string, string>([
    ['latest:releases:v3', JSON.stringify(previous)],
  ]);
  return {
    store,
    get: async (k: string) => store.get(k) ?? null,
    put: async (k: string, v: string) => { store.set(k, v); },
  };
}

function previousSnapshot(fetchedAt: number, retryAfterUntil: number | null) {
  return {
    fetchedAt,
    items: APPS.map((a) => item(a.repo, a.name, 'v0.0.1')),
    githubAuthenticated: false,
    partialFailure: true,
    retryAfterUntil,
  };
}

const okRelease = {
  tag_name: 'v9.9.9', published_at: '2026-12-12T10:00:00Z',
  body: 'x', html_url: 'https://example.invalid/r', assets: [],
};

describe('latest rate-limit backoff cap', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  test('far-future reset header is capped at 15 minutes when stored', async () => {
    const now = Date.now();
    const kv = kvWith(previousSnapshot(now - 60 * 60 * 1000, null));
    globalThis.fetch = (async () => ({
      ok: false, status: 403,
      headers: { get: (h: string) =>
        h === 'x-ratelimit-remaining' ? '0'
        : h === 'x-ratelimit-reset' ? String(Math.floor(now / 1000) + 6 * 3600)
        : null },
      json: async () => ({}),
    })) as any;
    const snap = await getLatestReleases({ VISITS_KV: kv });
    // Stale data still served during backoff.
    expect(snap.source).toBe('stale-cache');
    expect(snap.items[0].tag).toBe('v0.0.1');
    const stored = JSON.parse(kv.store.get('latest:releases:v3')!);
    expect(stored.retryAfterUntil).toBeLessThanOrEqual(now + CAP_MS + 5000);
    expect(stored.retryAfterUntil).toBeGreaterThan(now);
  });

  test('already-frozen stored backoff unfreezes: fetch resumes after cap', async () => {
    const now = Date.now();
    // Stored an hour ago with a reset 6 hours out — production freeze.
    const kv = kvWith(previousSnapshot(now - 60 * 60 * 1000, now + 5 * 3600 * 1000));
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return { ok: true, status: 200, headers: { get: () => null },
        json: async () => okRelease };
    }) as any;
    const snap = await getLatestReleases({ VISITS_KV: kv });
    expect(calls).toBeGreaterThan(0);
    expect(snap.source).toBe('live');
    expect(snap.items[0].tag).toBe('v9.9.9');
  });

  test('within capped backoff: stale served, GitHub not called', async () => {
    const now = Date.now();
    const kv = kvWith(previousSnapshot(now - 12 * 60 * 1000, now + 3 * 60 * 1000));
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error('no'); }) as any;
    const snap = await getLatestReleases({ VISITS_KV: kv });
    expect(calls).toBe(0);
    expect(snap.source).toBe('stale-cache');
    expect(snap.partialFailure).toBe(true);
  });

  test('token is sent when present; 401 falls back to unauthenticated', async () => {
    const seen: (string | undefined)[] = [];
    globalThis.fetch = (async (_url: any, opts: any) => {
      const auth = opts?.headers?.Authorization;
      seen.push(auth);
      if (auth) return { ok: false, status: 401,
        headers: { get: () => null }, json: async () => ({}) };
      return { ok: true, status: 200, headers: { get: () => null },
        json: async () => okRelease };
    }) as any;
    const snap = await getLatestReleases({ GITHUB_TOKEN: 'test-token' });
    expect(seen[0]).toBe('Bearer test-token');
    expect(seen[1]).toBeUndefined();
    expect(snap.source).toBe('live');
    expect(snap.partialFailure).toBe(false);
  });
});
