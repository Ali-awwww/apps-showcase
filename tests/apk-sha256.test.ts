// SECFIX-1 FIX-5 — a real SHA-256 for EVERY APK (F14, consistency work).
// RED-first: /api/latest items with an APK carry a 64-hex apkSha256;
// items without an APK carry null; the detail page shows the hash for
// every app, not only phone-agent. The hash is computed server-side once
// per (repo, tag) and cached in KV — never on every request.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  APK_SHA256_CACHE_TTL_SECONDS,
  APK_SHA256_MAX_BYTES,
  attachApkHashes,
  buildSnapshot,
  computeApkSha256,
  parseReleaseRaw,
  type LatestReleaseItem,
} from '../functions/api/_lib/latest';
import { buildReleasesFromServer } from '../src/services/latest';
import type { ServerLatestResponse } from '../src/services/latest';
import { AppDetailPage } from '../src/pages/AppDetailPage';
import type {
  ParsedRelease,
  ReadmesMap,
  ReleasesMap,
} from '../src/types/app';

(globalThis as unknown as { window: unknown }).window = {
  location: { origin: 'https://apps-showcase.pages.dev', pathname: '/' },
};

const KNOWN_SHA256_OF_ABC =
  'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';

function makeItem(overrides: Partial<LatestReleaseItem>): LatestReleaseItem {
  return {
    repo: 'phone-agent',
    name: 'وكيل الهاتف',
    category: 'أدوات',
    hasRelease: true,
    tag: 'v1.0.36',
    publishedAt: '2026-12-09T10:00:00Z',
    damascus: '9 ديسمبر 2026، 1:00 م',
    damascusDate: '9 ديسمبر 2026',
    relative: 'منذ ساعة',
    apkUrl: 'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release.apk',
    apkName: 'app-release.apk',
    apkSizeBytes: 49232979,
    apkDownloadCount: 3,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    webUrl: null,
    androidScheme: 'phoneagent',
    htmlUrl: 'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.36',
    body: '## ما الجديد\n- إصلاح',
    isNew: true,
    fetchError: false,
    apkSha256: null,
    ...overrides,
  };
}

function makeKv(store = new Map<string, string>()) {
  return {
    store,
    get: async (key: string): Promise<string | null> =>
      store.get(key) ?? null,
    put: async (key: string, value: string): Promise<void> => {
      store.set(key, value);
    },
    delete: async (key: string): Promise<void> => {
      store.delete(key);
    },
  };
}

describe('SECFIX-1 FIX-5 — apkSha256 in the latest pipeline', () => {
  test('computeApkSha256 hashes bytes (known vector: "abc")', async () => {
    const bytes = new TextEncoder().encode('abc').buffer;
    expect(await computeApkSha256(bytes)).toBe(KNOWN_SHA256_OF_ABC);
  });

  test('parseReleaseRaw starts with apkSha256 null (hashing is a later step)', () => {
    const item = parseReleaseRaw(
      {
        tag_name: 'v1.0.36',
        published_at: '2026-12-09T10:00:00Z',
        body: 'notes',
        // LAUNCH-ITEM6: official GitHub release URLs — parseReleaseRaw
        // drops any other host to null.
        html_url:
          'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.36',
        assets: [
          {
            name: 'app-release.apk',
            browser_download_url:
              'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release.apk',
            size: 1234,
            download_count: 1,
          },
        ],
      },
      { repo: 'phone-agent', name: 'وكيل الهاتف', category: 'أدوات' }
    );
    expect(item?.apkSha256).toBeNull();
  });

  test('buildSnapshot normalises a missing apkSha256 to null (old KV entries)', () => {
    const snapshot = buildSnapshot(
      [{ ...makeItem({}), apkSha256: undefined as unknown as null }],
      Date.now(),
      'live',
      false,
      false
    );
    expect(snapshot.items[0]?.apkSha256).toBeNull();
  });

  test('attachApkHashes: an APK item gets a 64-hex hash; a no-APK item gets null', async () => {
    const kv = makeKv();
    const fetchStub = async () =>
      new Response('abc', { status: 200 });
    const items = await attachApkHashes(
      [makeItem({ apkSizeBytes: 3 }), makeItem({ repo: 'family-games', apkUrl: null, apkName: null, apkSizeBytes: null })],
      kv,
      { fetchImpl: fetchStub as unknown as typeof fetch }
    );
    expect(items[0]?.apkSha256).toBe(KNOWN_SHA256_OF_ABC);
    expect(items[0]?.apkSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(items[1]?.apkSha256).toBeNull();
  });

  test('attachApkHashes caches per asset identity: the second call downloads nothing', async () => {
    const kv = makeKv();
    let fetchCount = 0;
    const fetchStub = async () => {
      fetchCount += 1;
      return new Response('abc', { status: 200 });
    };
    const fetchImpl = fetchStub as unknown as typeof fetch;
    await attachApkHashes([makeItem({ apkSizeBytes: 3 })], kv, { fetchImpl });
    expect(fetchCount).toBe(1);
    expect(kv.store.size).toBe(1);
    const again = await attachApkHashes([makeItem({ apkSizeBytes: 3 })], kv, { fetchImpl });
    expect(fetchCount).toBe(1);
    expect(again[0]?.apkSha256).toBe(KNOWN_SHA256_OF_ABC);
  });

  test('replaced asset under same tag (name/size/URL change) rehashes, never serves stale', async () => {
    const kv = makeKv();
    let body = 'abc';
    let fetchCount = 0;
    const fetchStub = async () => {
      fetchCount += 1;
      return new Response(body, { status: 200 });
    };
    const fetchImpl = fetchStub as unknown as typeof fetch;
    const first = await attachApkHashes([makeItem({ apkSizeBytes: 3 })], kv, { fetchImpl });
    expect(first[0]?.apkSha256).toBe(KNOWN_SHA256_OF_ABC);
    // Same repo+tag, asset replaced: new name, size and URL.
    body = 'abcd';
    const replaced = await attachApkHashes(
      [makeItem({
        apkName: 'app-release-v2.apk',
        apkSizeBytes: 4,
        apkUrl: 'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release-v2.apk',
      })],
      kv, { fetchImpl }
    );
    expect(fetchCount).toBe(2);
    expect(replaced[0]?.apkSha256).not.toBe(KNOWN_SHA256_OF_ABC);
    expect(replaced[0]?.apkSha256).toMatch(/^[0-9a-f]{64}$/);
    // Size mismatch with GitHub's description: refuse to hash.
    body = 'abc';
    const mismatched = await attachApkHashes(
      [makeItem({ apkName: 'other.apk', apkSizeBytes: 99 })], kv, { fetchImpl }
    );
    expect(mismatched[0]?.apkSha256).toBeNull();
  });

  test('attachApkHashes fails OPEN: a download error leaves null, never throws', async () => {
    const kv = makeKv();
    const fetchStub = async () => {
      throw new Error('network down');
    };
    const items = await attachApkHashes([makeItem({})], kv, {
      fetchImpl: fetchStub as unknown as typeof fetch,
    });
    expect(items[0]?.apkSha256).toBeNull();
  });

  test('attachApkHashes skips APKs over the size cap', async () => {
    const kv = makeKv();
    let fetchCount = 0;
    const fetchStub = async () => {
      fetchCount += 1;
      return new Response('abc', { status: 200 });
    };
    const items = await attachApkHashes(
      [makeItem({ apkSizeBytes: APK_SHA256_MAX_BYTES + 1 })],
      kv,
      { fetchImpl: fetchStub as unknown as typeof fetch }
    );
    expect(items[0]?.apkSha256).toBeNull();
    expect(fetchCount).toBe(0);
  });

  test('the hash cache TTL is 30 days', () => {
    expect(APK_SHA256_CACHE_TTL_SECONDS).toBe(30 * 24 * 60 * 60);
  });

  test('buildReleasesFromServer carries apkSha256 through to the detail release', () => {
    const server: ServerLatestResponse = {
      ok: true,
      source: 'live',
      fetchedAt: '2026-12-09T10:00:00Z',
      ageText: 'البيانات محدثة الآن',
      partialFailure: false,
      latest: null,
      apps: [
        {
          repo: 'phone-agent',
          name: 'وكيل الهاتف',
          category: 'أدوات',
          hasRelease: true,
          tag: 'v1.0.36',
          publishedAt: '2026-12-09T10:00:00Z',
          damascus: '9 ديسمبر 2026، 1:00 م',
          damascusDate: '9 ديسمبر 2026',
          relative: 'منذ ساعة',
          apkUrl:
            'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release.apk',
          apkName: 'app-release.apk',
          apkSizeBytes: 1234,
          apkDownloadCount: 3,
          deltaUrl: null,
          deltaName: null,
          deltaSizeBytes: null,
          htmlUrl:
            'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.36',
          body: 'notes',
          isNew: true,
          apkSha256: 'a'.repeat(64),
        },
      ],
    };
    const map = buildReleasesFromServer(server);
    expect(map['phone-agent']?.release?.apkSha256).toBe('a'.repeat(64));
  });
});

describe('SECFIX-1 FIX-5 — the detail page shows the hash', () => {
  function renderDetail(apkSha256: string | null): string {
    const release: ParsedRelease = {
      tagName: 'v1.0.36',
      publishedAt: '2026-12-09T10:00:00Z',
      formattedDate: '9 ديسمبر 2026',
      body: '## ما الجديد\n- إصلاح',
      htmlUrl:
        'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.36',
      apkUrl:
        'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release.apk',
      apkName: 'app-release.apk',
      apkSizeBytes: 1234,
      apkDownloadCount: 3,
      deltaUrl: null,
      deltaName: null,
      deltaSizeBytes: null,
      isNew: true,
      apkSha256,
    };
    const releases: ReleasesMap = {
      'phone-agent': {
        status: 'ready',
        release,
        errorReason: null,
        errorMessage: null,
      },
    };
    const readmes: ReadmesMap = {};
    return renderToStaticMarkup(
      createElement(AppDetailPage, {
        repo: 'phone-agent',
        releases,
        readmes,
        onBackHome: () => {},
        onRetry: () => {},
      })
    );
  }

  test('a release with apkSha256 shows the hash on its detail page', () => {
    const html = renderDetail('b'.repeat(64));
    expect(html.includes('SHA-256')).toBe(true);
    expect(html.includes('b'.repeat(64))).toBe(true);
  });

  test('a release without a hash shows no fingerprint line', () => {
    const html = renderDetail(null);
    expect(html.includes('بصمة SHA-256')).toBe(false);
  });
});
