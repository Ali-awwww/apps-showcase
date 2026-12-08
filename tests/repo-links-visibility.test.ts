import { readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import React from 'react';
import { AppCard } from '../src/components/AppCard';
import { Footer } from '../src/components/Footer';
import { Navbar } from '../src/components/Navbar';
import { APPS_CATALOG, GITHUB_PROFILE_URL, getRepoGithubUrl } from '../src/data/apps';
import { AppDetailPage } from '../src/pages/AppDetailPage';
import { HomePage } from '../src/pages/HomePage';
import { WhatsNewPage } from '../src/pages/WhatsNewPage';
import type { AuthSessionState, UserProfileRecord } from '../src/services/auth';
import type {
  ParsedRelease,
  ReadmesMap,
  ReleasesMap,
  RepoReadmeState,
  RepoReleaseState,
} from '../src/types/app';

const realNavigator = globalThis.navigator;
const realWindow = (globalThis as unknown as { window?: unknown }).window;

function setBrowserGlobals(userAgent: string) {
  Object.defineProperty(globalThis, 'navigator', {
    value: { userAgent },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: { location: { origin: 'https://apps-showcase.pages.dev' } },
    configurable: true,
  });
}

setBrowserGlobals(
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
);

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

const phoneAgent = APPS_CATALOG.find((a) => a.repo === 'phone-agent')!;
const phoneAgentRepoUrl = getRepoGithubUrl(phoneAgent.repo);
const phoneAgentReadmeUrl = `${phoneAgentRepoUrl}#readme`;
const phoneAgentReleaseTagUrl = `${phoneAgentRepoUrl}/releases/tag/v1.0.28`;
const phoneAgentApkUrl = `${phoneAgentRepoUrl}/releases/download/v1.0.28/app-release.apk`;
const phoneAgentAtomUrl = `${phoneAgentRepoUrl}/releases.atom`;

function makeRelease(overrides: Partial<ParsedRelease> = {}): ParsedRelease {
  return {
    tagName: 'v1.0.28',
    publishedAt: '2026-12-04T12:41:13Z',
    formattedDate: '4 ديسمبر 2026',
    body: 'تحسينات في الأداء وإصلاحات عامة.',
    htmlUrl: phoneAgentReleaseTagUrl,
    apkUrl: phoneAgentApkUrl,
    apkName: 'app-release.apk',
    apkSizeBytes: 17585939,
    apkDownloadCount: 5,
    deltaUrl: null,
    deltaName: null,
    deltaSizeBytes: null,
    isNew: true,
    ...overrides,
  };
}

function makeReleasesMap(release: ParsedRelease = makeRelease()): ReleasesMap {
  const state: RepoReleaseState = {
    status: 'ready',
    release,
    errorReason: null,
    errorMessage: null,
  };
  return {
    [phoneAgent.repo]: state,
  };
}

function makeReadmesMap(): ReadmesMap {
  const state: RepoReadmeState = {
    status: 'ready',
    exists: true,
    readme: {
      exists: true,
      rawMarkdown: '# وكيل الهاتف',
      description: 'تطبيق ذكي لإدارة الهاتف.',
      shortDescription: 'تطبيق ذكي لإدارة الهاتف.',
      features: ['ميزة أتمتة المهام'],
      installUsageMarkdown: 'قم بتثبيت التطبيق ثم منحه الصلاحيات المطلوبة.',
      htmlUrl: phoneAgentReadmeUrl,
    },
    errorReason: null,
    errorMessage: null,
  };
  return {
    [phoneAgent.repo]: state,
  };
}

function makeProfile(
  overrides: Partial<UserProfileRecord> = {}
): UserProfileRecord {
  return {
    uid: 'user-1',
    username: 'user_one',
    usernameLower: 'user_one',
    displayName: 'مستخدم عادي',
    isDeveloper: false,
    status: 'active',
    createdAt: null,
    updatedAt: null,
    ...overrides,
  };
}

const GUEST_SESSION: AuthSessionState = {
  authReady: true,
  user: null,
  profile: null,
};

const REGULAR_USER_SESSION: AuthSessionState = {
  authReady: true,
  user: { uid: 'user-1' } as NonNullable<AuthSessionState['user']>,
  profile: makeProfile({ uid: 'user-1', isDeveloper: false, status: 'active' }),
};

const SUSPENDED_DEVELOPER_SESSION: AuthSessionState = {
  authReady: true,
  user: { uid: 'dev-suspended' } as NonNullable<AuthSessionState['user']>,
  profile: makeProfile({
    uid: 'dev-suspended',
    username: 'dev_susp',
    usernameLower: 'dev_susp',
    displayName: 'مطور موقوف',
    isDeveloper: true,
    status: 'suspended',
  }),
};

const DEVELOPER_SESSION: AuthSessionState = {
  authReady: true,
  user: { uid: 'dev-1' } as NonNullable<AuthSessionState['user']>,
  profile: makeProfile({
    uid: 'dev-1',
    username: 'abu_muadh',
    usernameLower: 'abu_muadh',
    displayName: 'أبو معاذ',
    isDeveloper: true,
    status: 'active',
  }),
};

function renderDetail(
  authSession?: AuthSessionState,
  releaseOverrides: Partial<ParsedRelease> = {}
): string {
  return renderToStaticMarkup(
    React.createElement(AppDetailPage, {
      repo: phoneAgent.repo,
      releases: makeReleasesMap(makeRelease(releaseOverrides)),
      readmes: makeReadmesMap(),
      authSession,
      onBackHome: () => {},
      onRetry: () => {},
    })
  );
}

function renderWhatsNew(authSession?: AuthSessionState): string {
  return renderToStaticMarkup(
    React.createElement(WhatsNewPage, {
      releases: makeReleasesMap(),
      latestAgeText: null,
      isAnyLoading: false,
      hasAnyError: false,
      errorBannerMessage: null,
      authSession,
      onRetry: () => {},
      onOpenDetails: () => {},
      onBackHome: () => {},
    })
  );
}

function assertNoAppRepoLinks(html: string) {
  expect(html).not.toContain(`href="${phoneAgentRepoUrl}"`);
  expect(html).not.toContain(`href="${phoneAgentReadmeUrl}"`);
  expect(html).not.toContain(`href="${phoneAgentReleaseTagUrl}"`);
  expect(html).not.toContain(`href="${phoneAgentAtomUrl}"`);
  expect(html).not.toContain(`href="${phoneAgentRepoUrl}/releases"`);
  expect(html).not.toContain('عرض المستودع على GitHub');
  expect(html).not.toContain('عرض README كاملاً على GitHub');
  expect(html).not.toContain('خلاصة Atom');
  expect(html).not.toContain('عرض كل الإصدارات على GitHub');
  expect(html).not.toContain('عرض على GitHub');
}

describe('Prompt 12 — hide per-app repository links from public & regular users, show only to developer', () => {
  test('unauthenticated guest sees NO per-app repository links on detail, whats-new, home, or card', () => {
    for (const session of [undefined, GUEST_SESSION]) {
      const detailHtml = renderDetail(session);
      assertNoAppRepoLinks(detailHtml);
      // Tag text and APK download link MUST remain visible
      expect(detailHtml).toContain('v1.0.28');
      expect(detailHtml).toContain(`href="${phoneAgentApkUrl}"`);
      expect(detailHtml).toContain('href="/api/releases?repo=phone-agent"');

      const whatsNewHtml = renderWhatsNew(session);
      assertNoAppRepoLinks(whatsNewHtml);
      expect(whatsNewHtml).toContain('v1.0.28');
      expect(whatsNewHtml).toContain(`href="${phoneAgentApkUrl}"`);
    }

    const cardHtml = renderToStaticMarkup(
      React.createElement(AppCard, {
        app: phoneAgent,
        releaseState: makeReleasesMap()[phoneAgent.repo],
        readmeState: makeReadmesMap()[phoneAgent.repo],
        onOpenDetails: () => {},
      })
    );
    assertNoAppRepoLinks(cardHtml);
    expect(cardHtml).toContain(`href="${phoneAgentApkUrl}"`);
    expect(cardHtml).toContain('href="#/app/phone-agent"');

    const homeHtml = renderToStaticMarkup(
      React.createElement(HomePage, {
        releases: makeReleasesMap(),
        readmes: makeReadmesMap(),
        isAnyLoading: false,
        hasAnyError: false,
        errorBannerMessage: null,
        onRetry: () => {},
        onOpenDetails: () => {},
      })
    );
    assertNoAppRepoLinks(homeHtml);
    expect(homeHtml).toContain(`href="${phoneAgentApkUrl}"`);
  });

  test('regular authenticated user (isDeveloper: false) sees NO per-app repository links', () => {
    const detailHtml = renderDetail(REGULAR_USER_SESSION);
    assertNoAppRepoLinks(detailHtml);
    expect(detailHtml).toContain('v1.0.28');
    expect(detailHtml).toContain(`href="${phoneAgentApkUrl}"`);

    const whatsNewHtml = renderWhatsNew(REGULAR_USER_SESSION);
    assertNoAppRepoLinks(whatsNewHtml);
    expect(whatsNewHtml).toContain('v1.0.28');
    expect(whatsNewHtml).toContain(`href="${phoneAgentApkUrl}"`);
  });

  test('suspended developer account sees NO per-app repository links', () => {
    const detailHtml = renderDetail(SUSPENDED_DEVELOPER_SESSION);
    assertNoAppRepoLinks(detailHtml);

    const whatsNewHtml = renderWhatsNew(SUSPENDED_DEVELOPER_SESSION);
    assertNoAppRepoLinks(whatsNewHtml);
  });

  test('authenticated developer (isDeveloper: true) sees ALL per-app repository links', () => {
    const detailHtml = renderDetail(DEVELOPER_SESSION);
    expect(detailHtml).toContain(`href="${phoneAgentRepoUrl}"`);
    expect(detailHtml).toContain('عرض المستودع على GitHub');
    expect(detailHtml).toContain(`href="${phoneAgentReadmeUrl}"`);
    expect(detailHtml).toContain('عرض README كاملاً على GitHub');
    // Both header tag link and notes header tag link
    expect(detailHtml.split(`href="${phoneAgentReleaseTagUrl}"`).length - 1).toBe(2);
    expect(detailHtml).toContain(`href="${phoneAgentAtomUrl}"`);
    expect(detailHtml).toContain('خلاصة Atom');
    expect(detailHtml).toContain('Obtainium (obtainium.imranr.dev)');
    expect(detailHtml).toContain(`href="${phoneAgentApkUrl}"`);

    const whatsNewHtml = renderWhatsNew(DEVELOPER_SESSION);
    expect(whatsNewHtml).toContain(`href="${phoneAgentReleaseTagUrl}"`);
    expect(whatsNewHtml).toContain('title="عرض هذا الإصدار على GitHub"');
    expect(whatsNewHtml).toContain(`href="${phoneAgentApkUrl}"`);
  });

  test('general GitHub profile link in Navbar and Footer remains visible for everyone', () => {
    for (const session of [undefined, GUEST_SESSION, REGULAR_USER_SESSION, DEVELOPER_SESSION]) {
      const navHtml = renderToStaticMarkup(
        React.createElement(Navbar, {
          currentPath: '/',
          authSession: session,
          onNavigate: () => {},
        })
      );
      expect(navHtml).toContain(`href="${GITHUB_PROFILE_URL}"`);
    }

    const footerHtml = renderToStaticMarkup(React.createElement(Footer));
    expect(footerHtml).toContain(`href="${GITHUB_PROFILE_URL}"`);
  });

  test('Android openAppUrl uses apkUrl fallback when present and never exposes repo releases URL to non-developers when apkUrl is null', () => {
    setBrowserGlobals('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36');
    try {
      const guestWithApk = renderDetail(GUEST_SESSION);
      expect(guestWithApk).toContain(encodeURIComponent(phoneAgentApkUrl));
      expect(guestWithApk).not.toContain(
        `${encodeURIComponent(`${phoneAgentRepoUrl}/releases`)};`
      );

      const guestNoApk = renderDetail(GUEST_SESSION, { apkUrl: null });
      expect(guestNoApk).not.toContain('intent://');
      expect(guestNoApk).not.toContain(`${phoneAgentRepoUrl}/releases`);
      expect(guestNoApk).not.toContain(
        `${encodeURIComponent(`${phoneAgentRepoUrl}/releases`)};`
      );

      const userNoApk = renderDetail(REGULAR_USER_SESSION, { apkUrl: null });
      expect(userNoApk).not.toContain('intent://');
      expect(userNoApk).not.toContain(`${phoneAgentRepoUrl}/releases`);
      expect(userNoApk).not.toContain(
        `${encodeURIComponent(`${phoneAgentRepoUrl}/releases`)};`
      );
    } finally {
      setBrowserGlobals(
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
      );
    }
  });

  test('App.tsx passes authSession to both WhatsNewPage and AppDetailPage', () => {
    const appSource = readFileSync(
      new URL('../src/App.tsx', import.meta.url),
      'utf8'
    );
    const whatsNewIdx = appSource.indexOf('<WhatsNewPage');
    expect(whatsNewIdx).toBeGreaterThan(-1);
    expect(
      appSource.slice(whatsNewIdx, whatsNewIdx + 400).includes('authSession={authSession}')
    ).toBe(true);

    const detailIdx = appSource.indexOf('<AppDetailPage');
    expect(detailIdx).toBeGreaterThan(-1);
    expect(
      appSource.slice(detailIdx, detailIdx + 400).includes('authSession={authSession}')
    ).toBe(true);
  });
});
