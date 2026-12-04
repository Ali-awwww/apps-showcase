import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CyberBackground } from './components/CyberBackground';
import { Footer } from './components/Footer';
import { GeminiChatbot } from './components/GeminiChatbot';
import { Navbar } from './components/Navbar';
import { APPS_CATALOG, getAppRouteSlug } from './data/apps';
import { AppDetailPage } from './pages/AppDetailPage';
import { HomePage } from './pages/HomePage';
import { WhatsNewPage } from './pages/WhatsNewPage';
import {
  createInitialLoadingState,
  fetchAllRepoReleases,
} from './services/github';
import {
  buildReleasesFromServer,
  fetchServerLatest,
} from './services/latest';
import {
  buildReadmesFromServer,
  createInitialReadmeLoadingState,
  fetchAllRepoReadmes,
  fetchServerReadmes,
} from './services/readme';
import { ReadmesMap, ReleasesMap } from './types/app';

export function parseHashRoute(): string {
  const raw = window.location.hash;
  if (raw && raw !== '#' && raw !== '#/') {
    const normalized = raw.startsWith('#') ? raw.slice(1) : raw;
    const path = normalized.startsWith('/') ? normalized : `/${normalized}`;
    // Alias: #/whats-new is not a real route of its own — it renders the
    // "ما الجديد" page (#/new). The hash itself is rewritten to #/new by
    // the hashchange handler below so bookmarks and shared links land on
    // the canonical route.
    if (path === '/whats-new') {
      return '/new';
    }
    return path;
  }
  // Cycle 16, 489: the hash is empty, so derive the route from the
  // pathname — a clean deep link (/app/<slug>, /new, /whats-new) must
  // land on its page instead of home. Hash wins when both are present
  // (the branch above). /app/<slug> reuses the existing renderPage()
  // /app/ handling, including the «التطبيق غير موجود» card for
  // unknown/retired slugs — nothing is duplicated here.
  const pathname = window.location.pathname;
  if (pathname === '/new' || pathname === '/whats-new') {
    return '/new';
  }
  if (pathname.startsWith('/app/')) {
    const slug = pathname.slice('/app/'.length);
    if (slug) {
      return `/app/${slug}`;
    }
  }
  return '/';
}

export default function App() {
  const [route, setRoute] = useState<string>(parseHashRoute);
  const [releases, setReleases] = useState<ReleasesMap>(() =>
    createInitialLoadingState(APPS_CATALOG)
  );
  const [readmes, setReadmes] = useState<ReadmesMap>(() =>
    createInitialReadmeLoadingState(APPS_CATALOG)
  );
  // Freshness of the server-side latest data (GET /api/latest), shown on
  // the "ما الجديد" page; null on the static copy (no Functions endpoint).
  const [latestAgeText, setLatestAgeText] = useState<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  const loadAllData = useCallback(async () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }

    const controller = new AbortController();
    abortControllerRef.current = controller;

    setReleases(createInitialLoadingState(APPS_CATALOG));
    setReadmes(createInitialReadmeLoadingState(APPS_CATALOG));

    try {
      // Server data first (GET /api/latest + /api/readmes): one
      // authenticated, KV-cached call each — instead of up to 16+
      // unauthenticated GitHub API calls from the visitor's browser
      // (60/hour limit, shared behind NAT). The direct GitHub fetch is
      // only a fallback when the server endpoint is unavailable (static
      // GitHub Pages copy) or when a repo failed server-side.
      const [serverLatest, serverReadmes] = await Promise.all([
        fetchServerLatest(controller.signal),
        fetchServerReadmes(controller.signal),
      ]);

      if (controller.signal.aborted) {
        return;
      }

      let releases: ReleasesMap;
      if (serverLatest) {
        releases = buildReleasesFromServer(serverLatest);
      } else {
        releases = await fetchAllRepoReleases(
          APPS_CATALOG,
          controller.signal
        );
      }

      let readmes: ReadmesMap;
      if (serverReadmes) {
        readmes = buildReadmesFromServer(serverReadmes);
        const errorRepos = serverReadmes
          .filter((item) => item.status === 'error')
          .map((item) => item.repo);
        if (errorRepos.length > 0 && !controller.signal.aborted) {
          const fallbackApps = APPS_CATALOG.filter((app) =>
            errorRepos.includes(app.repo)
          );
          const fallback = await fetchAllRepoReadmes(
            fallbackApps,
            controller.signal
          );
          for (const [repo, state] of Object.entries(fallback)) {
            if (state.status === 'ready') {
              readmes[repo] = state;
            }
          }
        }
      } else {
        readmes = await fetchAllRepoReadmes(APPS_CATALOG, controller.signal);
      }

      if (!controller.signal.aborted) {
        setReleases(releases);
        setReadmes(readmes);
        setLatestAgeText(serverLatest?.ageText ?? null);
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        return;
      }
    }
  }, []);

  useEffect(() => {
    loadAllData();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadAllData]);

  useEffect(() => {
    // Canonicalise the #/whats-new alias on first load too.
    if (
      window.location.hash === '#/whats-new' ||
      window.location.hash === '#whats-new'
    ) {
      window.location.hash = '#/new';
    } else if (
      !window.location.hash ||
      window.location.hash === '#' ||
      window.location.hash === '#/'
    ) {
      // Cycle 16, 489: the first load came in on a clean pathname
      // deep link — canonicalise the URL to the hash form so
      // refresh/bookmark/share all use the app's canonical links.
      // The hashchange this triggers re-renders with the same route.
      const derivedRoute = parseHashRoute();
      if (derivedRoute !== '/') {
        window.location.hash = `#${derivedRoute}`;
      }
    }
  }, []);

  useEffect(() => {
    const handleHashChange = () => {
      if (
        window.location.hash === '#/whats-new' ||
        window.location.hash === '#whats-new'
      ) {
        // Redirect the alias to the canonical route; the hashchange
        // this triggers re-renders with route '/new'.
        window.location.hash = '#/new';
        return;
      }
      setRoute(parseHashRoute());
      window.scrollTo({ top: 0, behavior: 'auto' });
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigate = useCallback((path: string) => {
    const targetHash = `#${path.startsWith('/') ? path : `/${path}`}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    } else {
      setRoute(parseHashRoute());
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  const openDetails = useCallback(
    (repo: string) => {
      // Links use the clean slug ("AW", not "-AW"); the router accepts
      // both, so old "#/app/-AW" links keep working.
      navigate(`/app/${getAppRouteSlug(repo)}`);
    },
    [navigate]
  );

  const statusSummary = useMemo(() => {
    const releaseStates = Object.values(releases);
    const readmeStates = Object.values(readmes);

    const isAnyLoading =
      releaseStates.some((s) => s.status === 'loading') ||
      readmeStates.some((s) => s.status === 'loading');

    const releaseErrors = releaseStates.filter((s) => s.status === 'error');
    const readmeErrors = readmeStates.filter((s) => s.status === 'error');
    const allErrors = [...releaseErrors, ...readmeErrors];

    const hasAnyError = allErrors.length > 0;
    const rateLimitError = allErrors.find((s) => s.errorReason === 'rate_limit');
    const errorBannerMessage =
      rateLimitError?.errorMessage ?? allErrors[0]?.errorMessage ?? null;

    return {
      isAnyLoading,
      hasAnyError,
      errorBannerMessage,
      isReleasesLoading: releaseStates.some((s) => s.status === 'loading'),
      hasReleaseError: releaseErrors.length > 0,
      releaseErrorMessage:
        releaseErrors.find((s) => s.errorReason === 'rate_limit')
          ?.errorMessage ??
        releaseErrors[0]?.errorMessage ??
        null,
    };
  }, [releases, readmes]);

  const renderPage = () => {
    if (route === '/new') {
      return (
        <WhatsNewPage
          releases={releases}
          latestAgeText={latestAgeText}
          isAnyLoading={statusSummary.isReleasesLoading}
          hasAnyError={statusSummary.hasReleaseError}
          errorBannerMessage={statusSummary.releaseErrorMessage}
          onRetry={loadAllData}
          onOpenDetails={openDetails}
          onBackHome={() => navigate('/')}
        />
      );
    }

    if (route === '/tutorials' || route.startsWith('/tutorials/')) {
      // The tutorials page was removed (cycle 2): its only entry was an
      // irrelevant third-party VPN tutorial, and there is no real tutorial
      // content for the showcase apps. A stale #/tutorials link lands on
      // the home page instead of a dead route.
      return (
        <HomePage
          releases={releases}
          readmes={readmes}
          isAnyLoading={statusSummary.isAnyLoading}
          hasAnyError={statusSummary.hasAnyError}
          errorBannerMessage={statusSummary.errorBannerMessage}
          onRetry={loadAllData}
          onOpenDetails={openDetails}
        />
      );
    }

    if (route.startsWith('/app/')) {
      const encodedRepo = route.slice('/app/'.length);
      let decodedRepo = encodedRepo;
      try {
        decodedRepo = decodeURIComponent(encodedRepo);
      } catch {
        decodedRepo = encodedRepo;
      }

      // Accept both the raw repo name ("-AW") and the clean route slug
      // ("AW") — old links keep working, new links look clean.
      const matchedApp = APPS_CATALOG.find(
        (item) =>
          item.repo === decodedRepo ||
          getAppRouteSlug(item.repo) === decodedRepo
      );

      return (
        <AppDetailPage
          key={matchedApp ? matchedApp.repo : decodedRepo}
          repo={matchedApp ? matchedApp.repo : decodedRepo}
          releases={releases}
          readmes={readmes}
          onBackHome={() => navigate('/')}
          onRetry={loadAllData}
        />
      );
    }

    return (
      <HomePage
        releases={releases}
        readmes={readmes}
        isAnyLoading={statusSummary.isAnyLoading}
        hasAnyError={statusSummary.hasAnyError}
        errorBannerMessage={statusSummary.errorBannerMessage}
        onRetry={loadAllData}
        onOpenDetails={openDetails}
      />
    );
  };

  return (
    <div className="min-h-screen flex flex-col relative text-slate-100 pb-14 sm:pb-0">
      <CyberBackground />
      <Navbar currentPath={route} onNavigate={navigate} />
      <div className="flex-1">{renderPage()}</div>
      <Footer />
      <GeminiChatbot releases={releases} readmes={readmes} route={route} />
    </div>
  );
}
