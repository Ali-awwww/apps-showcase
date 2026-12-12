// Release cache in D1 (2026-12-12): KV quota exhaustion emptied
// /api/latest. D1 is the store; KV is backfill only; a dead KV must
// not matter when D1 holds the snapshot.
import { APPS, getLatestReleases, type LatestReleaseItem } from '../functions/api/_lib/latest';

function item(repo: string, name: string, tag: string): LatestReleaseItem {
  return { repo, name, category: '', hasRelease: true, tag,
    publishedAt: '2026-12-12T08:00:00Z', damascus: null, damascusDate: null,
    relative: null, apkUrl: null, apkName: null, apkSizeBytes: null,
    apkDownloadCount: null, apkSha256: null, downloadVerified: false,
    deltaUrl: null, deltaName: null, deltaSizeBytes: null, webUrl: null,
    androidScheme: null, htmlUrl: null, body: null, isNew: true,
    fetchError: false } as LatestReleaseItem;
}
function d1With(store: Map<string, string>) {
  return { prepare: (sql: string) => ({ bind: (...args: any[]) => ({
    first: async () => { const v = store.get(args[0]); return v ? { payload: v } : null; },
    run: async () => { store.set(args[0], args[1]); return { success: true }; },
  }) }) };
}
const deadKv = { get: async () => { throw new Error('KV quota 10048'); },
                 put: async () => { throw new Error('KV quota 10048'); } };
const snapshot = (fetchedAt: number, tag: string, extra: object = {}) => JSON.stringify({
  fetchedAt, items: APPS.map((a) => item(a.repo, a.name, tag)),
  githubAuthenticated: false, partialFailure: false, retryAfterUntil: null, ...extra });

describe('latest release cache in D1', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  test('fresh D1 snapshot served with dead KV, no GitHub call', async () => {
    const store = new Map([['latest:releases:v2', snapshot(Date.now(), 'v1.2.3')]]);
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error('no'); }) as any;
    const snap = await getLatestReleases({ CHAT_DB: d1With(store), VISITS_KV: deadKv });
    expect(snap.source).toBe('cache');
    expect(snap.items.every((i) => i.tag === 'v1.2.3')).toBe(true);
    expect(calls).toBe(0);
  });

  test('stale D1 snapshot + GitHub rate limit: stale served, backoff stored in D1', async () => {
    const store = new Map([['latest:releases:v2', snapshot(Date.now() - 3600_000, 'v1.2.3')]]);
    globalThis.fetch = (async () => ({ ok: false, status: 403,
      headers: { get: (h: string) => h === 'x-ratelimit-remaining' ? '0' : null },
      json: async () => ({}) })) as any;
    const snap = await getLatestReleases({ CHAT_DB: d1With(store), VISITS_KV: deadKv });
    expect(snap.source).toBe('stale-cache');
    expect(snap.items[0].tag).toBe('v1.2.3');
    const stored = JSON.parse(store.get('latest:releases:v2')!);
    expect(stored.retryAfterUntil).toBeGreaterThan(Date.now());
    expect(stored.backoffStoredAt).toBeGreaterThan(Date.now() - 60_000);
    // Next call honours the stored backoff without calling GitHub,
    // even though fetchedAt is an hour old (cap anchors at storing).
    let calls = 0;
    globalThis.fetch = (async () => { calls++; throw new Error('no'); }) as any;
    const snap2 = await getLatestReleases({ CHAT_DB: d1With(store), VISITS_KV: deadKv });
    expect(snap2.source).toBe('stale-cache');
    expect(calls).toBe(0);
  });

  test('live fetch result is stored in D1, not KV', async () => {
    const store = new Map<string, string>();
    globalThis.fetch = (async () => ({ ok: true, status: 200,
      headers: { get: () => null },
      json: async () => ({ tag_name: 'v9.9.9', published_at: '2026-12-12T10:00:00Z', body: 'x', assets: [] }) })) as any;
    const snap = await getLatestReleases({ CHAT_DB: d1With(store), VISITS_KV: deadKv });
    expect(snap.source).toBe('live');
    expect(JSON.parse(store.get('latest:releases:v2')!).items[0].tag).toBe('v9.9.9');
  });
});
