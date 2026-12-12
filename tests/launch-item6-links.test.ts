// LAUNCH-ITEM6 — الروابط والتوقيع + ثبات الروابط عند تحديث الكتالوج.
// (1) كل رابط تحميل رسمي: يطابق نمط إصدار GitHub لذلك المستودع والوسم،
//     وأي رابط آخر لا يُعرض أبداً (بطاقة، تفاصيل، صفوف سابقة، QR، نسخ).
// (2) تحقق قبل زر التحميل: رابط رسمي + بصمة 64-hex ← verified؛ رابط
//     رسمي بلا بصمة ← unverified (الزر يظهر مع تنبيه)؛ رابط غير رسمي ←
//     invalid (لا زر إطلاقاً).
// (3) ثبات الروابط: تغيير اسم/تصنيف التطبيق لا يكسر رابطه؛ إعادة توجيه
//     من معرف قديم عبر المسار الحقيقي؛ مرآة الخادم والكتالوج متطابقتان.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  isOfficialApkUrl,
  isOfficialDeltaUrl,
  isOfficialReleasePageUrl,
  isOfficialWebUrl,
  verifyDownload,
} from '../src/lib/downloadVerify';
import {
  APPS_CATALOG,
  getAppRouteSlug,
  RETIRED_SLUGS,
} from '../src/data/apps';
import {
  APPS as SERVER_APPS,
  attachApkHashes,
  buildSnapshot,
  isOfficialApkUrl as serverIsOfficialApkUrl,
  parseReleaseRaw,
  type LatestReleaseItem,
} from '../functions/api/_lib/latest';
import { buildReleasesFromServer } from '../src/services/latest';
import type { ServerLatestResponse } from '../src/services/latest';
import { parseReleasePayload } from '../src/services/github';
import {
  findAppBySlug,
  findAppInCatalog,
  normaliseAppPath,
  parseHashRoute,
} from '../src/App';
import { AppDetailPage } from '../src/pages/AppDetailPage';
import { AppCard } from '../src/components/AppCard';
import { buildAppShareUrl } from '../src/lib/share';
import type {
  AppDefinition,
  ParsedRelease,
  ReadmesMap,
  ReleasesMap,
  RepoReadmeState,
  RepoReleaseState,
} from '../src/types/app';

// isAndroid() reads navigator.userAgent; ShareButton reads
// window.location.origin. Stub both minimally; restored in afterAll.
const realNavigator = globalThis.navigator;
const realWindow = (globalThis as unknown as { window?: unknown }).window;
Object.defineProperty(globalThis, 'navigator', {
  value: {
    userAgent:
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  },
  configurable: true,
});
Object.defineProperty(globalThis, 'window', {
  value: {
    location: { origin: 'https://apps-showcase.pages.dev', pathname: '/' },
  },
  configurable: true,
});

afterAll(() => {
  Object.defineProperty(globalThis, 'navigator', {
    value: realNavigator,
    configurable: true,
  });
  if (realWindow === undefined) {
    delete (globalThis as unknown as { window?: unknown }).window;
  } else {
    Object.defineProperty(globalThis, 'window', {
      value: realWindow,
      configurable: true,
    });
  }
});

const OFFICIAL_APK =
  'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release.apk';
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
    apkUrl: OFFICIAL_APK,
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
    downloadVerified: false,
    ...overrides,
  };
}

function makeRelease(overrides: Partial<ParsedRelease>): ParsedRelease {
  return {
    tagName: 'v1.0.36',
    publishedAt: '2026-12-09T10:00:00Z',
    formattedDate: '9 ديسمبر 2026',
    body: '## ما الجديد\n- إصلاح',
    htmlUrl: 'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.36',
    apkUrl: OFFICIAL_APK,
    apkName: 'app-release.apk',
    apkSizeBytes: 1234,
    apkDownloadCount: 3,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    isNew: true,
    apkSha256: KNOWN_SHA256_OF_ABC,
    downloadVerified: true,
    ...overrides,
  };
}

function renderDetail(release: ParsedRelease): string {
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

function renderCard(release: ParsedRelease): string {
  const app = APPS_CATALOG.find((a) => a.repo === 'phone-agent')!;
  const releaseState: RepoReleaseState = {
    status: 'ready',
    release,
    errorReason: null,
    errorMessage: null,
  };
  const readmeState: RepoReadmeState = {
    status: 'not_found',
    exists: false,
    readme: null,
    errorReason: null,
    errorMessage: null,
  };
  return renderToStaticMarkup(
    createElement(AppCard, {
      app,
      releaseState,
      readmeState,
      onOpenDetails: () => {},
    })
  );
}

describe('ITEM6 — official download URL allowlist (client)', () => {
  test('the official GitHub release URL passes', () => {
    expect(isOfficialApkUrl('phone-agent', 'v1.0.36', OFFICIAL_APK)).toBe(true);
  });

  test('a repo with a leading dash keeps its raw name in the URL', () => {
    expect(
      isOfficialApkUrl(
        '-AW',
        'v1.0.7',
        'https://github.com/Ali-awwww/-AW/releases/download/v1.0.7/app-release.apk'
      )
    ).toBe(true);
  });

  test('an external host fails', () => {
    expect(
      isOfficialApkUrl(
        'phone-agent',
        'v1.0.36',
        'https://evil.example.com/phone-agent/releases/download/v1.0.36/app-release.apk'
      )
    ).toBe(false);
  });

  test('a lookalike host fails (github.io is not github.com)', () => {
    expect(
      isOfficialApkUrl(
        'phone-agent',
        'v1.0.36',
        'https://ali-awwww.github.io/phone-agent/releases/download/v1.0.36/app-release.apk'
      )
    ).toBe(false);
  });

  test('a different owner fails', () => {
    expect(
      isOfficialApkUrl(
        'phone-agent',
        'v1.0.36',
        'https://github.com/SomeoneElse/phone-agent/releases/download/v1.0.36/app-release.apk'
      )
    ).toBe(false);
  });

  test('a different repo fails', () => {
    expect(
      isOfficialApkUrl(
        'phone-agent',
        'v1.0.36',
        'https://github.com/Ali-awwww/family-games/releases/download/v1.0.36/app-release.apk'
      )
    ).toBe(false);
  });

  test('a different tag fails', () => {
    expect(
      isOfficialApkUrl(
        'phone-agent',
        'v1.0.36',
        'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.35/app-release.apk'
      )
    ).toBe(false);
  });

  test('a non-APK file fails', () => {
    expect(
      isOfficialApkUrl(
        'phone-agent',
        'v1.0.36',
        'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release.zip'
      )
    ).toBe(false);
  });

  test('plain http fails', () => {
    expect(
      isOfficialApkUrl(
        'phone-agent',
        'v1.0.36',
        'http://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/app-release.apk'
      )
    ).toBe(false);
  });

  test('a URL with a query string fails', () => {
    expect(
      isOfficialApkUrl('phone-agent', 'v1.0.36', `${OFFICIAL_APK}?x=1`)
    ).toBe(false);
  });

  test('null / garbage fails', () => {
    expect(isOfficialApkUrl('phone-agent', 'v1.0.36', null)).toBe(false);
    expect(isOfficialApkUrl('phone-agent', 'v1.0.36', 'not a url')).toBe(false);
  });

  test('server and client allowlists agree on the same cases', () => {
    const cases: Array<[string, string, string, boolean]> = [
      ['phone-agent', 'v1.0.36', OFFICIAL_APK, true],
      [
        'phone-agent',
        'v1.0.36',
        'https://evil.example.com/x.apk',
        false,
      ],
      [
        'phone-agent',
        'v1.0.36',
        'https://github.com/Ali-awwww/family-games/releases/download/v1.0.36/app-release.apk',
        false,
      ],
    ];
    for (const [repo, tag, url, expected] of cases) {
      expect(isOfficialApkUrl(repo, tag, url)).toBe(expected);
      expect(serverIsOfficialApkUrl(repo, tag, url)).toBe(expected);
    }
  });

  test('delta URLs: official .delta passes, an .apk does not', () => {
    const delta =
      'https://github.com/Ali-awwww/phone-agent/releases/download/v1.0.36/v1.0.36-from-v1.0.35.delta';
    expect(isOfficialDeltaUrl('phone-agent', 'v1.0.36', delta)).toBe(true);
    expect(isOfficialDeltaUrl('phone-agent', 'v1.0.36', OFFICIAL_APK)).toBe(false);
  });

  test('release page URLs: official tag page passes, another repo fails', () => {
    expect(
      isOfficialReleasePageUrl(
        'phone-agent',
        'v1.0.36',
        'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.36'
      )
    ).toBe(true);
    expect(
      isOfficialReleasePageUrl(
        'phone-agent',
        'v1.0.36',
        'https://github.com/Ali-awwww/phone-agent/releases'
      )
    ).toBe(false);
  });

  test('web URLs: only the official Pages URL for that repo passes', () => {
    expect(
      isOfficialWebUrl(
        'sibaq-al-maalumat',
        'https://ali-awwww.github.io/sibaq-al-maalumat/'
      )
    ).toBe(true);
    expect(
      isOfficialWebUrl(
        'sibaq-al-maalumat',
        'https://ali-awwww.github.io/abu-jrin-market/'
      )
    ).toBe(false);
    expect(
      isOfficialWebUrl('sibaq-al-maalumat', 'https://example.com/sibaq/')
    ).toBe(false);
  });
});

describe('ITEM6 — verifyDownload status before the button', () => {
  test('official URL + 64-hex hash → verified', () => {
    expect(
      verifyDownload({
        repo: 'phone-agent',
        tag: 'v1.0.36',
        apkUrl: OFFICIAL_APK,
        apkSha256: KNOWN_SHA256_OF_ABC,
      }).status
    ).toBe('verified');
  });

  test('official URL + missing hash → unverified (fail-open, never invalid)', () => {
    expect(
      verifyDownload({
        repo: 'phone-agent',
        tag: 'v1.0.36',
        apkUrl: OFFICIAL_APK,
        apkSha256: null,
      }).status
    ).toBe('unverified');
  });

  test('official URL + malformed hash → unverified', () => {
    expect(
      verifyDownload({
        repo: 'phone-agent',
        tag: 'v1.0.36',
        apkUrl: OFFICIAL_APK,
        apkSha256: 'xyz',
      }).status
    ).toBe('unverified');
  });

  test('external URL + valid hash → invalid (a hash never legitimises a bad host)', () => {
    expect(
      verifyDownload({
        repo: 'phone-agent',
        tag: 'v1.0.36',
        apkUrl: 'https://evil.example.com/app-release.apk',
        apkSha256: KNOWN_SHA256_OF_ABC,
      }).status
    ).toBe('invalid');
  });

  test('no URL → invalid', () => {
    expect(
      verifyDownload({
        repo: 'phone-agent',
        tag: 'v1.0.36',
        apkUrl: null,
        apkSha256: KNOWN_SHA256_OF_ABC,
      }).status
    ).toBe('invalid');
  });
});

describe('ITEM6 — server drops non-official URLs at parse time', () => {
  function rawWithAsset(url: string, name = 'app-release.apk') {
    return {
      tag_name: 'v1.0.36',
      published_at: '2026-12-09T10:00:00Z',
      body: 'notes',
      html_url: 'https://example.invalid/tag',
      assets: [
        {
          name,
          browser_download_url: url,
          size: 1234,
          download_count: 1,
        },
      ],
    };
  }

  test('an official APK URL survives parsing', () => {
    const item = parseReleaseRaw(rawWithAsset(OFFICIAL_APK), {
      repo: 'phone-agent',
      name: 'وكيل الهاتف',
      category: 'أدوات',
    });
    expect(item?.apkUrl).toBe(OFFICIAL_APK);
  });

  test('an external APK URL is dropped to null (never served as a link)', () => {
    const item = parseReleaseRaw(
      rawWithAsset('https://evil.example.com/app-release.apk'),
      { repo: 'phone-agent', name: 'وكيل الهاتف', category: 'أدوات' }
    );
    expect(item?.apkUrl).toBeNull();
    expect(item?.apkName).toBeNull();
  });

  test('an external delta URL is dropped to null', () => {
    const raw = {
      tag_name: 'v1.0.36',
      published_at: '2026-12-09T10:00:00Z',
      body: 'notes',
      html_url:
        'https://github.com/Ali-awwww/phone-agent/releases/tag/v1.0.36',
      assets: [
        {
          name: 'app-release.apk',
          browser_download_url: OFFICIAL_APK,
          size: 1234,
          download_count: 1,
        },
        {
          name: 'v1.0.36-from-v1.0.35.delta',
          browser_download_url: 'https://evil.example.com/x.delta',
          size: 10,
          download_count: 0,
        },
      ],
    };
    const item = parseReleaseRaw(raw, {
      repo: 'phone-agent',
      name: 'وكيل الهاتف',
      category: 'أدوات',
    });
    expect(item?.apkUrl).toBe(OFFICIAL_APK);
    expect(item?.deltaUrl).toBeNull();
  });

  test('a non-official release page URL is dropped to null', () => {
    const item = parseReleaseRaw(rawWithAsset(OFFICIAL_APK), {
      repo: 'phone-agent',
      name: 'وكيل الهاتف',
      category: 'أدوات',
    });
    expect(item?.htmlUrl).toBeNull();
  });
});

describe('ITEM6 — downloadVerified plumbing (server → client)', () => {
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

  test('attachApkHashes marks verified when the hash lands on an official URL', async () => {
    const kv = makeKv();
    const fetchStub = async () => new Response('abc', { status: 200 });
    const items = await attachApkHashes([makeItem({ apkSizeBytes: 3 })], kv, {
      fetchImpl: fetchStub as unknown as typeof fetch,
    });
    expect(items[0]?.apkSha256).toBe(KNOWN_SHA256_OF_ABC);
    expect(items[0]?.downloadVerified).toBe(true);
  });

  test('attachApkHashes leaves unverified when hashing fails', async () => {
    const kv = makeKv();
    const fetchStub = async () => {
      throw new Error('network down');
    };
    const items = await attachApkHashes([makeItem({})], kv, {
      fetchImpl: fetchStub as unknown as typeof fetch,
    });
    expect(items[0]?.apkSha256).toBeNull();
    expect(items[0]?.downloadVerified).toBe(false);
  });

  test('buildSnapshot derives verified for old KV entries (flag absent, hash + official URL present)', () => {
    const snapshot = buildSnapshot(
      [
        {
          ...makeItem({ apkSha256: KNOWN_SHA256_OF_ABC }),
          downloadVerified: undefined as unknown as boolean,
        },
      ],
      Date.now(),
      'live',
      false,
      false
    );
    expect(snapshot.items[0]?.downloadVerified).toBe(true);
  });

  test('buildSnapshot derives unverified when the hash is absent', () => {
    const snapshot = buildSnapshot(
      [
        {
          ...makeItem({ apkSha256: null }),
          downloadVerified: undefined as unknown as boolean,
        },
      ],
      Date.now(),
      'live',
      false,
      false
    );
    expect(snapshot.items[0]?.downloadVerified).toBe(false);
  });

  test('buildReleasesFromServer carries downloadVerified to the detail release', () => {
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
          apkUrl: OFFICIAL_APK,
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
          apkSha256: KNOWN_SHA256_OF_ABC,
          downloadVerified: true,
        },
      ],
    };
    const map = buildReleasesFromServer(server);
    expect(map['phone-agent']?.release?.downloadVerified).toBe(true);
  });

  test('the client-side GitHub fallback never claims verified (it has no hash)', () => {
    const release = parseReleasePayload({
      tag_name: 'v1.0.36',
      published_at: '2026-12-09T10:00:00Z',
      body: 'notes',
      html_url: 'https://example.invalid/tag',
      assets: [
        {
          name: 'app-release.apk',
          browser_download_url: OFFICIAL_APK,
          size: 1234,
          download_count: 1,
        },
      ],
    });
    expect(release.apkUrl).toBe(OFFICIAL_APK);
    expect(release.downloadVerified).toBe(false);
  });
});

describe('ITEM6 — the detail page gates the download button', () => {
  test('verified: button + verified badge, hash shown', () => {
    const html = renderDetail(makeRelease({}));
    expect(html.includes('تحميل APK')).toBe(true);
    expect(html.includes('تم التحقق من الرابط والبصمة')).toBe(true);
    expect(html.includes(KNOWN_SHA256_OF_ABC)).toBe(true);
  });

  test('unverified (no hash): button stays, with an explicit missing-fingerprint note', () => {
    const html = renderDetail(
      makeRelease({ apkSha256: null, downloadVerified: false })
    );
    expect(html.includes('تحميل APK')).toBe(true);
    expect(html.includes('البصمة غير متوفرة بعد')).toBe(true);
  });

  test('invalid (external URL): no download button, no QR, warning instead', () => {
    const html = renderDetail(
      makeRelease({
        apkUrl: 'https://evil.example.com/app-release.apk',
        apkSha256: KNOWN_SHA256_OF_ABC,
        downloadVerified: false,
      })
    );
    expect(html.includes('تحميل APK')).toBe(false);
    expect(html.includes('رابط التحميل غير رسمي')).toBe(true);
    expect(html.includes('evil.example.com')).toBe(false);
  });
});

describe('ITEM6 — the card gates the download button the same way', () => {
  test('verified: the card download button renders', () => {
    expect(renderCard(makeRelease({})).includes('تحميل APK')).toBe(true);
  });

  test('invalid (external URL): the card shows no download button and no evil host', () => {
    const html = renderCard(
      makeRelease({
        apkUrl: 'https://evil.example.com/app-release.apk',
        apkSha256: KNOWN_SHA256_OF_ABC,
        downloadVerified: false,
      })
    );
    expect(html.includes('تحميل APK')).toBe(false);
    expect(html.includes('evil.example.com')).toBe(false);
  });
});

describe('ITEM10 — a catalog update never breaks an app link', () => {
  test('the route slug depends on the repo only, never on the name or category', () => {
    for (const app of APPS_CATALOG) {
      const renamed: AppDefinition = {
        ...app,
        name: 'اسم جديد تماماً',
        category: app.category === 'ألعاب' ? 'أدوات' : 'ألعاب',
      };
      expect(getAppRouteSlug(renamed.repo)).toBe(getAppRouteSlug(app.repo));
      expect(buildAppShareUrl(getAppRouteSlug(renamed.repo))).toBe(
        buildAppShareUrl(getAppRouteSlug(app.repo))
      );
    }
  });

  test('rename simulation: the old slug still resolves to the renamed app', () => {
    const renamedCatalog: AppDefinition[] = APPS_CATALOG.map((app) =>
      app.repo === 'phone-agent'
        ? { ...app, name: 'اسم جديد تماماً', category: 'ألعاب' as const }
        : app
    );
    const found = findAppInCatalog(renamedCatalog, 'phone-agent');
    expect(found?.repo).toBe('phone-agent');
    expect(found?.name).toBe('اسم جديد تماماً');
    // And the live catalog still resolves the same slug.
    expect(findAppBySlug('phone-agent')?.repo).toBe('phone-agent');
  });

  test('every catalog slug resolves to its own app (round-trip)', () => {
    for (const app of APPS_CATALOG) {
      expect(findAppBySlug(getAppRouteSlug(app.repo))?.repo).toBe(app.repo);
    }
  });

  test('a rename redirects end-to-end through the real router path', () => {
    const map = {
      ...RETIRED_SLUGS,
      'old-name': { redirectTo: 'phone-agent' },
    };
    expect(normaliseAppPath('/app/old-name', map)).toBe('/app/phone-agent');
  });

  test('a redirect to a non-catalog repo falls through to not-found (never a redirect to nowhere)', () => {
    const map = {
      ...RETIRED_SLUGS,
      'old-name': { redirectTo: 'no-such-app' },
    };
    expect(normaliseAppPath('/app/old-name', map)).toBe('/app/old-name');
  });

  test('the default map still routes a retired slug to its notice route', () => {
    expect(normaliseAppPath('/app/muslim-assistant')).toBe(
      '/app/muslim-assistant'
    );
    // The live hash route resolves the same retired slug to the same
    // detail route (the page shows the retired notice for it).
    Object.defineProperty(globalThis, 'window', {
      value: {
        location: {
          origin: 'https://apps-showcase.pages.dev',
          pathname: '/',
          hash: '#/app/muslim-assistant',
        },
      },
      configurable: true,
    });
    expect(parseHashRoute()).toBe('/app/muslim-assistant');
    Object.defineProperty(globalThis, 'window', {
      value: {
        location: { origin: 'https://apps-showcase.pages.dev', pathname: '/' },
      },
      configurable: true,
    });
  });

  test('server mirror and client catalog list the same eight repos', () => {
    const clientRepos = APPS_CATALOG.map((a) => a.repo).sort();
    const serverRepos = SERVER_APPS.map((a) => a.repo).sort();
    expect(serverRepos).toEqual(clientRepos);
  });

  test('server mirror carries the same webUrl / androidScheme per repo', () => {
    for (const app of APPS_CATALOG) {
      const mirror = SERVER_APPS.find((a) => a.repo === app.repo);
      expect(mirror).toBeDefined();
      expect(mirror?.webUrl ?? null).toBe(app.webUrl ?? null);
      expect(mirror?.androidScheme ?? null).toBe(app.androidScheme ?? null);
    }
  });
});
