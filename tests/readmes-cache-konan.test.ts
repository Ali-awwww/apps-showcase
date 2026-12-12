// Konan defect 2026-12-12: the README cache stored a fetch result
// for 5 minutes even when every app was status='error', and the
// fresh-cache check did not exclude errors — a transient GitHub
// outage pinned 'error' for the whole window and the expired good
// entry was discarded instead of served stale (unlike /api/latest).
// Fix: never store a result containing errors, never serve an
// error-containing entry as fresh, keep the entry stored 7 days
// (fresh 5m) and merge per-app from the stale snapshot on failure.
import { getServerReadmes } from '../functions/api/_lib/readmes';

const REPOS = [
  'phone-agent',
  'abu-jrin-market',
  '-Vibe-coding',
  '-AW',
  'sadiq-al-muslim',
  'sibaq-al-maalumat',
];

function fakeKv() {
  const store = new Map<string, string>();
  const puts: { key: string; opts?: any }[] = [];
  return {
    store,
    puts,
    kv: {
      get: async (key: string) => store.get(key) ?? null,
      put: async (key: string, value: string, opts?: any) => {
        puts.push({ key, opts });
        store.set(key, value);
      },
    },
  };
}

function readyApps(markdown: string) {
  return REPOS.map((repo) => ({
    repo,
    status: 'ready' as const,
    markdown,
    htmlUrl: null,
  }));
}

const okFetch = (async () => ({
  ok: true,
  status: 200,
  text: async () => '# Fresh README',
})) as any;

const failingFetch = (async () => ({
  ok: false,
  status: 503,
  text: async () => '',
})) as any;

describe('README cache error handling (Konan 2026-12-12)', () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  test('an all-error live result is NOT stored', async () => {
    globalThis.fetch = failingFetch;
    const { kv, store, puts } = fakeKv();
    const { apps } = await getServerReadmes({ VISITS_KV: kv });
    expect(apps.every((a) => a.status === 'error')).toBe(true);
    expect(puts.length).toBe(0);
    expect(store.size).toBe(0);
  });

  test('a stale good entry is served per-app when GitHub fails, and left untouched', async () => {
    globalThis.fetch = failingFetch;
    const { kv, store, puts } = fakeKv();
    const staleEntry = JSON.stringify({
      fetchedAt: Date.now() - 10 * 60 * 1000,
      apps: readyApps('# Stale README'),
    });
    store.set('readmes:v5', staleEntry);
    const { apps } = await getServerReadmes({ VISITS_KV: kv });
    expect(apps.map((a) => a.repo)).toEqual(REPOS);
    for (const app of apps) {
      expect(app.status).toBe('ready');
      expect(app.markdown).toBe('# Stale README');
    }
    expect(puts.length).toBe(0);
    expect(store.get('readmes:v5')).toBe(staleEntry);
  });

  test('a fresh entry containing errors is not served; live retry wins and stores clean for 7 days', async () => {
    globalThis.fetch = okFetch;
    const { kv, store, puts } = fakeKv();
    store.set(
      'readmes:v5',
      JSON.stringify({
        fetchedAt: Date.now(),
        apps: REPOS.map((repo) => ({
          repo,
          status: 'error',
          markdown: null,
          htmlUrl: null,
        })),
      })
    );
    const { source, apps } = await getServerReadmes({ VISITS_KV: kv });
    expect(source).toBe('live');
    for (const app of apps) {
      expect(app.status).toBe('ready');
      expect(app.markdown).toBe('# Fresh README');
    }
    expect(puts.length).toBe(1);
    expect(puts[0].opts?.expirationTtl).toBe(7 * 24 * 60 * 60);
    const stored = JSON.parse(store.get('readmes:v5')!);
    expect(stored.apps.every((a: any) => a.status === 'ready')).toBe(true);
  });

  test('one repo failing live keeps its stale README while the rest refresh', async () => {
    globalThis.fetch = (async (url: any) => {
      if (String(url).includes('/phone-agent/')) {
        return { ok: false, status: 503, text: async () => '' };
      }
      return { ok: true, status: 200, text: async () => '# Fresh README' };
    }) as any;
    const { kv } = fakeKv();
    kv.put(
      'readmes:v5',
      JSON.stringify({
        fetchedAt: Date.now() - 10 * 60 * 1000,
        apps: readyApps('# Stale README'),
      })
    );
    const { apps } = await getServerReadmes({ VISITS_KV: kv });
    const phone = apps.find((a) => a.repo === 'phone-agent')!;
    expect(phone.status).toBe('ready');
    expect(phone.markdown).toBe('# Stale README');
    for (const app of apps.filter((a) => a.repo !== 'phone-agent')) {
      expect(app.markdown).toBe('# Fresh README');
    }
  });

  test('a fresh clean entry is served from cache without fetching', async () => {
    globalThis.fetch = (async () => {
      throw new Error('must not fetch on a fresh clean cache hit');
    }) as any;
    const { kv, store } = fakeKv();
    store.set(
      'readmes:v5',
      JSON.stringify({ fetchedAt: Date.now(), apps: readyApps('# Cached') })
    );
    const { source, apps } = await getServerReadmes({ VISITS_KV: kv });
    expect(source).toBe('cache');
    expect(apps[0].markdown).toBe('# Cached');
  });
});
