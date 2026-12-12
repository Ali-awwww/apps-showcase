import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CyberBackground } from './components/CyberBackground';
import { Footer } from './components/Footer';
import { GeminiChatbot } from './components/GeminiChatbot';
import { Navbar } from './components/Navbar';
import {
  applyLayoutModeClass,
  frameClassForMode,
  readStoredLayoutMode,
  storeLayoutMode,
  type LayoutMode,
} from './lib/layoutMode';
import { APPS_CATALOG, getAppRouteSlug, resolveSlugRedirect, RETIRED_SLUGS, type RetiredSlugEntry } from './data/apps';
import { AccountPage } from './pages/AccountPage';
import { AppDetailPage } from './pages/AppDetailPage';
import { NotFoundPage } from './pages/NotFoundPage';
import {
  CreateRoomPage,
  type CreatedRoomPayload,
} from './pages/CreateRoomPage';
import { DeveloperPage } from './pages/DeveloperPage';
import { HomePage } from './pages/HomePage';
import { JoinRequestsPage } from './pages/JoinRequestsPage';
import { PrivacyPage } from './pages/PrivacyPage';
import { RoomPage } from './pages/RoomPage';
import { RoomSettingsPage } from './pages/RoomSettingsPage';
import { RoomsPage } from './pages/RoomsPage';
import { TermsPage } from './pages/TermsPage';
import { TutorialsPage } from './pages/TutorialsPage';
import { WhatsNewPage } from './pages/WhatsNewPage';
import {
  handleGoogleRedirectResult,
  isDeveloperSession,
  isSuspendedSession,
  logoutAccount,
  subscribeAuthSession,
  subscribeUserRooms,
  type AuthSessionState,
  type UserRoomRecord,
} from './services/auth';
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
import { refreshPushSubscription, installPushSubscriptionChangeListener } from './services/pushNotifications';
import { AppDefinition, ReadmesMap, ReleasesMap } from './types/app';

// Cycle 17, 498 (HIGH — the 496 lowercasing regression): the slug
// match is case-insensitive — the single source of truth for
// renderPage() AND the end-to-end routing tests. Lowercasing only
// the INPUT (the first 496 fix) broke the two capitalised clean
// slugs: '/app/AW' lowercased to 'aw' matches nothing, while the
// verbatim 'AW' matched at HEAD. Folding BOTH sides here means any
// casing of a real slug resolves — '/app/aw', '/app/AW', '/app/-aw'
// all find '-AW' — so no caller can break the match by casing alone.
// Exported so the routing tests compose the REAL matcher with the
// REAL parseHashRoute (the same composition the app performs),
// instead of a simulation copy of this logic.
// LAUNCH-ITEM10: the catalog-parameterised matcher — findAppBySlug
// below is this over the live catalog. A catalog update (rename,
// re-category) is proven not to break a link by running this over a
// COPY of the catalog with the app's data changed: the slug still
// resolves to the same app, because the slug comes from the repo,
// never from the name or category.
export function findAppInCatalog(
  catalog: AppDefinition[],
  decodedRepo: string
): AppDefinition | undefined {
  const folded = decodedRepo.toLowerCase();
  return catalog.find(
    (item) =>
      item.repo.toLowerCase() === folded ||
      getAppRouteSlug(item.repo).toLowerCase() === folded
  );
}

export function findAppBySlug(decodedRepo: string): AppDefinition | undefined {
  return findAppInCatalog(APPS_CATALOG, decodedRepo);
}

// Cycle 19, O3: decode a path once (single decodeURIComponent).
// Malformed escapes fall back to the raw path — exactly as
// renderPage()'s own decode does. Used by normaliseAppPath (so an
// encoded slash is a slash) and by parseHashRoute()'s empty-slug
// check below (so '#/app/%2F' is the empty slug, like '/app/').
function decodePath(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

// Cycle 17, 496 + 497: normalise a '/app/<slug>' path — shared by
// the hash and pathname branches of parseHashRoute below. Collapse
// repeated slashes, strip trailing slashes, drop extra segments
// after the slug, and resolve the slug against the catalog
// case-insensitively, returning the canonical clean slug ('/app/AW',
// '/app/Vibe-coding'). An unknown/retired slug is returned
// lowercased, so renderPage() still shows the «التطبيق غير موجود»
// card for it. Returns null when there is no slug ('/app/', '/app//').
// Cycle 18, 534: the '/app/' PREFIX itself is folded
// case-insensitively here, so '/APP/phone-agent' and
// '/App/phone-agent' normalise exactly like '/app/phone-agent'.
// (The slug casing was already fixed by 498 — this is the prefix
// only.) The fold is for matching only: the returned route is always
// the canonical lowercase-prefix form, so renderPage()'s
// startsWith('/app/') check needs no change.
// Cycle 19, O3: the path is decoded ONCE before splitting, so an
// encoded slash is a slash — '#/app/phone-agent%2Fextra' decodes
// to '/app/phone-agent/extra' and lands on the phone-agent detail
// page by the existing extra-segment rule, instead of the
// «التطبيق غير موجود» card. A single decode only: '%252D' decodes
// to the literal '%2D' and still matches nothing.
// Cycle 20, NB2: leading slashes are collapsed on the decoded path
// before the prefix check, so '//app/phone-agent' (literal, or from
// an encoded '%2F' before '/app/') normalises like '/app/phone-agent'
// instead of landing home. A redundant separator is not a different
// route; findAppBySlug still gates the match, so no retired/unknown
// slug is promoted by the collapse.
// LAUNCH-ITEM10: exported + takes an optional redirect map (default
// the live RETIRED_SLUGS) so a rename redirect can be proven
// end-to-end through this real router path with a custom map, instead
// of only through resolveSlugRedirect in isolation.
export function normaliseAppPath(
  path: string,
  map: Record<string, RetiredSlugEntry> = RETIRED_SLUGS
): string | null {
  const decoded = decodePath(path).replace(/^\/+/, '/');
  if (decoded.slice(0, 5).toLowerCase() !== '/app/') {
    return null;
  }
  const segments = decoded
    .slice('/app/'.length)
    .split('/')
    .filter((s) => s.length > 0);
  if (segments.length === 0) {
    return null;
  }
  const matched = findAppBySlug(segments[0]);
  if (matched) {
    return `/app/${getAppRouteSlug(matched.repo)}`;
  }
  // SECFIX-1 FIX-6: a renamed slug redirects to its current slug —
  // the redirect target must itself be a live catalog app, or the slug
  // falls through to the unmatched handling below (never a redirect
  // to nowhere). A retired slug has no redirect: it falls through too,
  // and renderPage shows the retired notice for it.
  const redirect = resolveSlugRedirect(segments[0], map);
  if (redirect && 'redirectTo' in redirect) {
    const target = findAppBySlug(redirect.redirectTo);
    if (target) {
      return `/app/${getAppRouteSlug(target.repo)}`;
    }
  }
  // Cycle 19, O3: an UNMATCHED slug is returned RAW (lowercased),
  // not decoded — the decode above is only for the MATCH decision.
  // renderPage() decodes the route's slug once itself, so returning
  // the decoded slug here would decode it TWICE in total and break
  // the double-encoding pin: '#/app/phone%252Dagent' must stay
  // not-found ('%252D' → '%2D' in renderPage, which matches
  // nothing), not reach the phone-agent detail page.
  // Cycle 20, NB2: the raw slice is taken from the raw path with
  // literal leading slashes collapsed too, so '//app/unknown' and
  // '///app/unknown' slice correctly. When the raw path has NO
  // literal '/app/' prefix (the encoded-prefix case, e.g.
  // '/%2Fapp%2Funknown'), the raw slice would be misaligned, so the
  // fallback re-encodes the decoded slug: renderPage()'s single
  // decode then restores exactly the decoded form, never a second
  // decode ('phone%252Dagent' → '%2D' → not-found, pin holds).
  const rawCollapsed = path.replace(/^\/+/, '/');
  let rawSlug: string;
  if (rawCollapsed.slice(0, 5).toLowerCase() === '/app/') {
    const rawSegments = rawCollapsed
      .slice('/app/'.length)
      .split('/')
      .filter((s) => s.length > 0);
    rawSlug = rawSegments[0] ?? segments[0];
  } else {
    rawSlug = encodeURIComponent(segments[0]);
  }
  return `/app/${rawSlug.toLowerCase()}`;
}

// Launch item 8: the '/tutorials' route, on the normaliseNewPath
// pattern — one segment, case-insensitive, decoded once, leading
// slashes collapsed. '#/tutorials', '#/tutorials/', '#/TUTORIALS' all
// mean '/tutorials'; '/tutorials/extra' is not a tutorials route
// (hash: verbatim → NotFoundPage; pathname: home).
function normaliseTutorialsPath(path: string): string | null {
  const segments = decodePath(path)
    .replace(/^\/+/, '/')
    .split('/')
    .filter((s) => s.length > 0);
  if (segments.length === 1 && segments[0].toLowerCase() === 'tutorials') {
    return '/tutorials';
  }
  return null;
}

// Cycle 17, 497: '/new' and '/whats-new', each with an optional
// trailing slash ('/new/', '/whats-new/'), all mean the «ما الجديد»
// page. Anything else (including '/new/extra') is not a /new route.
// Cycle 19, O2: the prefix is folded case-insensitively, like the
// '/app/' prefix was in cycle 18 (534) — '/NEW/', '/WHATS-NEW' and
// mixed case all mean '/new'. The segments.length === 1 guard is
// untouched, so '/NEW/extra' still is not a /new route (home, like
// '/new/extra').
// Cycle 21, 542: the path is decoded ONCE and leading slashes are
// collapsed before the segment check, mirroring the NB2 collapse in
// normaliseAppPath — '#/%2Fnew' (decoded '//new') means '/new' like
// its literal twin '#//new', instead of landing home. The decode is
// safe here: this function returns only the literal '/new' or null,
// never user data, so there is no raw-return / double-decode surface
// (unlike normaliseAppPath). '#/%252Fnew' stays home (one decode
// leaves the literal '%2Fnew'), and '#/%2Fnew/extra' stays home
// (two segments after the collapse).
function normaliseNewPath(path: string): string | null {
  const segments = decodePath(path)
    .replace(/^\/+/, '/')
    .split('/')
    .filter((s) => s.length > 0);
  if (segments.length === 1) {
    const first = segments[0].toLowerCase();
    if (first === 'new' || first === 'whats-new') {
      return '/new';
    }
  }
  return null;
}

// Cycle 22, 543: the hash → clean-path step of parseHashRoute's hash
// branch, shared so the 539 cut has exactly one source of truth:
// strip the leading '#', force a leading '/', then cut at the first
// literal '?' or second '#'.
// Cycle 20, 539: a query string or a second fragment inside the hash
// is not part of the route — '#/app/phone-agent?utm_source=whatsapp',
// '#/new#top' — so cut at the first literal '?' or '#' before
// routing. Shared links with tracking params land on the page instead
// of not-found/home. An ENCODED '?' (%3F) is NOT stripped: it only
// becomes '?' after the O3 single decode, inside a slug, and belongs
// to the decode domain. (A pathname can never contain '?' or '#', so
// the pathname branch below needs no equivalent strip.)
// Cycle 21, N2: there is no `|| '/'` fallback here — path[0] is
// always '/' (the leading slash is forced), so cutAt can never be 0
// and a fallback could never fire.
function cleanHashPath(hash: string): string {
  const normalized = hash.startsWith('#') ? hash.slice(1) : hash;
  const path = normalized.startsWith('/') ? normalized : `/${normalized}`;
  const cutAt = path.search(/[?#]/);
  return cutAt === -1 ? path : path.slice(0, cutAt);
}

// Cycle 22, 543: the canonical /new rewrite decision, extracted as a
// PURE exported helper so it is unit-testable (the old useEffect-only
// logic had zero test coverage — the N1 note). Returns '#/new' when
// the hash resolves (per the hash branch of parseHashRoute) to '/new'
// and the hash is not already exactly '#/new'; null otherwise.
// Gating on the RESOLVED route covers the alias, alias+query/
// fragment, encoded alias, encoded alias+query/fragment and
// '#/new?utm=x' / '#/new#top' in one rule, and inherently cannot
// misfire on '#/%252Fnew' (resolves home — one-decode invariant) or
// '#/new/extra' (resolves home). Routing behaviour is unchanged:
// this only decides the address-bar rewrite.
export function canonicalNewHash(hash: string): string | null {
  if (hash === '#/new') {
    return null;
  }
  return normaliseNewPath(cleanHashPath(hash)) ? '#/new' : null;
}

// SPEC-FULLSCREEN-1.0.0 §3.1: the shell-hide rule, extracted as a PURE
// exported helper on the canonicalNewHash pattern, so it is
// unit-testable. True only for a bare /room/<id> route — the route
// state parseHashRoute() produces for a room (trailing slashes
// stripped, /settings normalised to its own route). False for /rooms,
// /room/ (empty id), /room/<id>/settings, / and every other route:
// those keep the normal shell (Navbar / Footer / GeminiChatbot).
export function isFullscreenChatRoute(route: string): boolean {
  return /^\/room\/[^/]+$/.test(route);
}

// Cycle 23, 544: the canonical /app/ rewrite decision, extracted as a
// PURE exported helper on the 543 pattern, so it is unit-testable.
// Returns '#/app/<canonical-slug>' when the hash resolves (per the
// hash branch of parseHashRoute) to a KNOWN app route and the hash is
// not already exactly that canonical hash; null otherwise. Gating on
// the RESOLVED route covers the trailing slash, the capitalised
// prefix/slug, the double slash, the query/fragment cut, the raw repo
// name, the extra-segment rule and the encoded forms in one rule.
// HARD GUARD: unknown/retired slugs NEVER rewrite —
// normaliseAppPath returns an unmatched slug lowercased and raw,
// which is indistinguishable from a known lowercase slug by its
// return value alone, so the helper gates on findAppBySlug (the
// catalog matcher): the «التطبيق غير موجود» card shows the slug as
// written, so its hash must stay as written too. Routing behaviour is
// unchanged: this only decides the address-bar rewrite.
export function canonicalAppHash(hash: string): string | null {
  const appRoute = normaliseAppPath(cleanHashPath(hash));
  if (!appRoute) {
    return null;
  }
  const canonicalHash = `#${appRoute}`;
  if (hash === canonicalHash) {
    return null;
  }
  const slug = appRoute.slice('/app/'.length);
  if (!findAppBySlug(slug)) {
    return null;
  }
  return canonicalHash;
}

export function parseHashRoute(): string {
  const raw = window.location.hash;
  // Cycle 23, 545 (fix B — RESEARCH-23 §3, coordinator decision):
  // '#/' means HOME explicitly. "No hash" is '' / '#' only — the old
  // `raw !== '#/'` repurposed '#/' (since 489) as "derive from the
  // pathname", which made navigate('/') a no-op after a clean-pathname
  // entry: navigate('/') sets hash '#/', and the pathname branch then
  // re-resolved the deep pathname to the detail page. Restoring the
  // pre-489 meaning: '#/' enters the hash branch and falls through
  // the normalisers to '/' (cleanHashPath('#/') is '/'). '#' keeps
  // falling through to the pathname branch (the genuine 489 deep-link
  // behaviour), and '#/?utm=x' / '#/#top' are home too (the 539 cut).
  if (raw && raw !== '#') {
    const cleanPath = cleanHashPath(raw);
    // Cycle 17, 497: the hash branch is normalised the same way as
    // the pathname branch (496 covered pathnames only, and the hash
    // is the app's CANONICAL route form). '#/app/phone-agent/',
    // '#/app/Phone-Agent', '#/app/phone-agent/extra' and
    // '#/app//phone-agent' all used to land on the not-found card.
    // The '#/whats-new' alias (and its trailing-slash form) renders
    // the "ما الجديد" page (#/new); the hash itself is rewritten to
    // #/new by the hashchange handler below so bookmarks and shared
    // links land on the canonical route.
    const newRoute = normaliseNewPath(cleanPath);
    if (newRoute) {
      return newRoute;
    }
    const tutorialsRoute = normaliseTutorialsPath(cleanPath);
    if (tutorialsRoute) {
      return tutorialsRoute;
    }
    const appRoute = normaliseAppPath(cleanPath);
    if (appRoute) {
      return appRoute;
    }
    // Cycle 18, 532: '#/app/' (empty slug, any prefix casing, any
    // number of trailing slashes) means home — the same as the
    // pathname branch, which returns '/' whenever normaliseAppPath
    // is null. Before this fix the hash branch fell through to
    // `return path`, so '#/app/' reached renderPage() as '/app/'
    // and showed the «التطبيق غير موجود» card while '/app/' showed
    // home. Any other hash path is still returned verbatim.
    // Cycle 19, O3: the check runs on the decoded path, so
    // '#/app/%2F' (decoded '/app/') is the empty slug too.
    // Cycle 20, NB2: leading slashes are collapsed before the
    // check, so '#/%2Fapp%2F' and '#//app/' are the empty slug too.
    if (/^\/app\/+$/i.test(decodePath(cleanPath).replace(/^\/+/, '/'))) {
      return '/';
    }
    const normalizedHashRoute = cleanPath.replace(/^\/+/, '/').replace(/\/+$/, '');
    if (normalizedHashRoute.toLowerCase() === '/account') {
      return '/account';
    }
    // SPEC-LAUNCH-ITEM3 §4: the legal pages, same normalisation as
    // /account above (case-insensitive, trailing slash stripped,
    // query/fragment already cut by cleanHashPath).
    if (normalizedHashRoute.toLowerCase() === '/privacy') {
      return '/privacy';
    }
    if (normalizedHashRoute.toLowerCase() === '/terms') {
      return '/terms';
    }
    if (normalizedHashRoute.toLowerCase() === '/developer') {
      return '/developer';
    }
    if (normalizedHashRoute.toLowerCase() === '/rooms') {
      return '/rooms';
    }
    if (normalizedHashRoute.toLowerCase() === '/create-room') {
      return '/create-room';
    }
    if (normalizedHashRoute.toLowerCase() === '/join-requests') {
      return '/join-requests';
    }
    if (normalizedHashRoute.toLowerCase().startsWith('/join-requests/')) {
      const targetRoomId = normalizedHashRoute
        .slice('/join-requests/'.length)
        .split('/')[0];
      return targetRoomId ? `/join-requests/${targetRoomId}` : '/join-requests';
    }
    if (normalizedHashRoute.toLowerCase().startsWith('/room/')) {
      const segments = normalizedHashRoute
        .slice('/room/'.length)
        .split('/')
        .filter((s) => s.length > 0);
      const roomId = segments[0];
      if (roomId) {
        if (segments[1]?.toLowerCase() === 'settings') {
          return `/room/${roomId}/settings`;
        }
        return `/room/${roomId}`;
      }
    }
    // Unchanged: any other hash path is returned verbatim —
    // renderPage() sends it to the 404 page, as before.
    return cleanPath;
  }
  // Cycle 16, 489: the hash is empty, so derive the route from the
  // pathname — a clean deep link (/app/<slug>, /new, /whats-new) must
  // land on its page instead of home. Hash wins when both are present
  // (the branch above). /app/<slug> reuses the existing renderPage()
  // /app/ handling, including the «التطبيق غير موجود» card for
  // unknown/retired slugs — nothing is duplicated here.
  // Cycle 17, 497: '/new/' and '/whats-new/' (trailing slash) mean
  // '/new' here too — they used to show home.
  const pathname = window.location.pathname;
  const newRoute = normaliseNewPath(pathname);
  if (newRoute) {
    return newRoute;
  }
  const tutorialsRoute = normaliseTutorialsPath(pathname);
  if (tutorialsRoute) {
    return tutorialsRoute;
  }
  const appRoute = normaliseAppPath(pathname);
  if (appRoute) {
    return appRoute;
  }
  const cleanPathname = pathname.replace(/^\/+/, '/').replace(/\/+$/, '');
  if (cleanPathname.toLowerCase() === '/account') {
    return '/account';
  }
  // SPEC-LAUNCH-ITEM3 §4: the legal pages (pathname branch — clean
  // deep links /privacy and /terms land on their pages, like /account).
  if (cleanPathname.toLowerCase() === '/privacy') {
    return '/privacy';
  }
  if (cleanPathname.toLowerCase() === '/terms') {
    return '/terms';
  }
  if (cleanPathname.toLowerCase() === '/developer') {
    return '/developer';
  }
  if (cleanPathname.toLowerCase() === '/rooms') {
    return '/rooms';
  }
  if (cleanPathname.toLowerCase() === '/create-room') {
    return '/create-room';
  }
  if (cleanPathname.toLowerCase() === '/join-requests') {
    return '/join-requests';
  }
  if (cleanPathname.toLowerCase().startsWith('/join-requests/')) {
    const targetRoomId = cleanPathname
      .slice('/join-requests/'.length)
      .split('/')[0];
    return targetRoomId ? `/join-requests/${targetRoomId}` : '/join-requests';
  }
  if (cleanPathname.toLowerCase().startsWith('/room/')) {
    const segments = cleanPathname
      .slice('/room/'.length)
      .split('/')
      .filter((s) => s.length > 0);
    const roomId = segments[0];
    if (roomId) {
      if (segments[1]?.toLowerCase() === 'settings') {
        return `/room/${roomId}/settings`;
      }
      return `/room/${roomId}`;
    }
  }
  return '/';
}

export default function App() {
  const [route, setRoute] = useState<string>(parseHashRoute);
  const [authSession, setAuthSession] = useState<AuthSessionState>({
    authReady: false,
    user: null,
    profile: null,
  });
  const [userRooms, setUserRooms] = useState<UserRoomRecord[]>([]);
  const [googleRedirectNotice, setGoogleRedirectNotice] = useState<{
    status: 'success' | 'error' | 'cancelled';
    message: string;
  } | null>(null);
  const [createdRoom, setCreatedRoom] = useState<CreatedRoomPayload | null>(null);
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
  // Responsive preview mode: auto follows the real screen; a forced
  // mode frames the app at that device width (see lib/layoutMode).
  const [layoutMode, setLayoutMode] = useState<LayoutMode>(() =>
    readStoredLayoutMode(window.localStorage)
  );
  useEffect(() => {
    applyLayoutModeClass(layoutMode);
    storeLayoutMode(window.localStorage, layoutMode);
  }, [layoutMode]);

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
    return subscribeAuthSession(setAuthSession);
  }, []);

  // Google redirect return (sign-in / account link): complete the
  // stored intent once on load and show the Arabic outcome.
  useEffect(() => {
    let cancelled = false;
    void handleGoogleRedirectResult()
      .then((outcome) => {
        if (!cancelled && outcome) {
          setGoogleRedirectNotice({
            status: outcome.status,
            message: outcome.message,
          });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  // SPEC-NOTIF-1.1.0 §9 F3 — when the service worker reports a rotated
  // push subscription, re-save it from the page (which holds the token).
  useEffect(() => {
    installPushSubscriptionChangeListener();
  }, []);

  useEffect(() => {
    const uid = authSession.user?.uid;
    if (
      !uid ||
      !authSession.profile ||
      authSession.isOrphanAccount ||
      isSuspendedSession(authSession)
    ) {
      setUserRooms([]);
      setCreatedRoom(null);
      return;
    }
    return subscribeUserRooms(uid, setUserRooms);
  }, [authSession]);

  // SPEC-NOTIF-1.1.0 §9 F1 — renewal: on every sign-in, re-save the
  // current push subscription so last_seen_at moves (and a changed
  // endpoint replaces the old row). Best effort, never blocks the app.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!authSession.user?.uid || authSession.isOrphanAccount || isSuspendedSession(authSession)) {
      return;
    }
    void refreshPushSubscription();
  }, [authSession.user?.uid]);

  useEffect(() => {
    // Cycle 24, 547 (RESEARCH-24 approach (b), generalised): on first
    // load, replace the entry URL with the canonical form of the
    // resolved route — pathname '/' + the canonical hash — in a single
    // history.replaceState. The hash decision itself is unchanged
    // (543/544 below + the 489 pathname branch): only the mechanism
    // changed, from a hash assignment (which canonicalised the hash
    // only and left the entry pathname in the bar, e.g.
    // '/app/phone-agent#/app/phone-agent') to one rewrite of the
    // whole URL. One site, mount-only: the pathname is fixed at mount
    // for the whole session (nothing else ever writes it), so this
    // fixes every downstream flow at once — Home clicks, '/new' and
    // detail navigation, refresh, bookmark, copy/share of the bar.
    // Cycle 22, 543: the canonical hash for any hash that resolves
    // to /new (alias, alias+query/fragment, encoded alias,
    // /new+query/fragment) is '#/new'.
    // Cycle 23, 544: the canonical hash for any hash that resolves
    // to a known app route (trailing slash, capitalised prefix/slug,
    // double slash, query/fragment, raw repo name, extra segment,
    // encoded forms) is '#/app/<slug>'. Unknown/retired slugs are
    // never rewritten (the helper returns null for them), so the
    // not-found card keeps the slug as typed.
    const newHash = canonicalNewHash(window.location.hash);
    const appHash = canonicalAppHash(window.location.hash);
    let targetHash: string | null = null;
    if (newHash) {
      targetHash = newHash;
    } else if (appHash) {
      targetHash = appHash;
    } else if (
      !window.location.hash ||
      window.location.hash === '#' ||
      window.location.hash === '#/'
    ) {
      // Cycle 16, 489: the first load came in on a clean pathname
      // deep link — the canonical hash is the derived route, so
      // refresh/bookmark/share all use the app's canonical links.
      // The derivedRoute !== '/' guard stays: a '#/' home URL is not
      // re-canonicalised to a detail hash (545 fix B).
      const derivedRoute = parseHashRoute();
      if (derivedRoute !== '/') {
        targetHash = `#${derivedRoute}`;
      }
    }
    // No canonical hash was decided: keep the hash exactly as written
    // (an unknown slug, '#/tutorials', ... — never rewritten, only
    // its pathname resets; '' stays '' so a plain '/' entry keeps its
    // clean URL and is never rewritten to '/#/').
    const canonicalHash = targetHash ?? window.location.hash;
    // location.search is preserved, not dropped: nothing in the app
    // reads it, but dropping user-visible params (e.g. utm) would be
    // a behaviour change — a recorded decision, not an accident
    // (RESEARCH-24 §2.1).
    const canonicalUrl = `/${window.location.search}${canonicalHash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (canonicalUrl !== currentUrl) {
      // replaceState is a rewrite, not a navigation: it overwrites
      // the current entry in place (no new entry, so no Back trap)
      // and fires neither hashchange nor popstate — so the route is
      // updated explicitly here. At mount this is idempotent (the
      // useState(parseHashRoute) initialiser already computed the
      // same route — canonicalisation preserves the route by
      // construction), but it must be explicit, not assumed. No
      // scrollTo is needed at mount (the page loads at the top).
      window.history.replaceState(null, '', canonicalUrl);
      setRoute(parseHashRoute());
    }
  }, []);

  useEffect(() => {
    const handleHashChange = () => {
      const newHash = canonicalNewHash(window.location.hash);
      if (newHash) {
        // Redirect to the canonical route; the hashchange this
        // triggers re-renders with route '/new'. The helper returns
        // null for '#/new' itself, so the re-fired handler does not
        // rewrite again (no loop).
        window.location.hash = newHash;
        return;
      }
      const appHash = canonicalAppHash(window.location.hash);
      if (appHash) {
        // Cycle 23, 544: redirect to the canonical app hash; the
        // hashchange this triggers re-renders with the same app route.
        // The helper returns null for the canonical hash itself, so
        // the re-fired handler does not rewrite again (no loop).
        window.location.hash = appHash;
        return;
      }
      const nextRoute = parseHashRoute();
      if (!nextRoute.startsWith('/room/')) {
        setCreatedRoom(null);
      }
      setRoute(nextRoute);
      window.scrollTo({ top: 0, behavior: 'auto' });
    };

    window.addEventListener('hashchange', handleHashChange);
    return () => window.removeEventListener('hashchange', handleHashChange);
  }, []);

  const navigate = useCallback((path: string) => {
    const normalizedTarget = path.startsWith('/') ? path : `/${path}`;
    if (!normalizedTarget.startsWith('/room/')) {
      setCreatedRoom(null);
    }
    const targetHash = `#${normalizedTarget}`;
    if (window.location.hash !== targetHash) {
      window.location.hash = targetHash;
    } else {
      setRoute(parseHashRoute());
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
    // Cycle 24, 547: belt-and-braces pathname reset — NOT the fix
    // (the fix is the mount effect above, RESEARCH-24 approach (b):
    // once it runs, the pathname is '/' for the whole session, so
    // this guard is unreachable in practice). Kept deliberately as
    // defence-in-depth against any future code path that writes a
    // deep pathname mid-session (RESEARCH-24 §2.4: harmless if kept).
    // It runs AFTER the hash assignment, so the assignment still
    // fires hashchange and still creates the history entry — Back
    // behaviour is unchanged (this is not the §2.2.4 variant where
    // replaceState replaces the assignment and Back skips the detail
    // page). location.search is preserved, as in the mount effect.
    // Never pushState.
    if (window.location.pathname !== '/') {
      window.history.replaceState(
        null,
        '',
        `/${window.location.search}${window.location.hash}`
      );
    }
  }, []);

  useEffect(() => {
    if (
      authSession.authReady &&
      route === '/developer' &&
      !isDeveloperSession(authSession)
    ) {
      navigate('/');
    }
  }, [authSession, route, navigate]);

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
    if (route === '/developer') {
      if (isDeveloperSession(authSession)) {
        return (
          <DeveloperPage
            authSession={authSession}
            onBackRooms={() => navigate('/rooms')}
            onBackHome={() => navigate('/')}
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
    }

    if (route === '/account') {
      return (
        <AccountPage
          authSession={authSession}
          userRooms={userRooms}
          onBackRooms={() => navigate('/rooms')}
          onCreateRoom={() => navigate('/create-room')}
          onOpenJoinRequests={() => navigate('/join-requests')}
          onOpenRoom={(roomId) => navigate(`/room/${encodeURIComponent(roomId)}`)}
          onOpenDeveloper={
            isDeveloperSession(authSession)
              ? () => navigate('/developer')
              : undefined
          }
          onAccountDeleted={() => navigate('/')}
        />
      );
    }

    // SPEC-LAUNCH-ITEM3 §4: the legal pages — static content, no data.
    if (route === '/privacy') {
      return <PrivacyPage onBackHome={() => navigate('/')} />;
    }

    if (route === '/terms') {
      return <TermsPage onBackHome={() => navigate('/')} />;
    }

    if (route === '/rooms') {
      return (
        <RoomsPage
          authSession={authSession}
          userRooms={userRooms}
          onCreateRoom={() => navigate('/create-room')}
          onOpenRoom={(roomId) => navigate(`/room/${encodeURIComponent(roomId)}`)}
          onOpenJoinRequests={() => navigate('/join-requests')}
          onOpenAccount={() => navigate('/account')}
          onLogout={logoutAccount}
        />
      );
    }

    if (route === '/create-room') {
      return (
        <CreateRoomPage
          authSession={authSession}
          onBackHome={() => navigate('/')}
          onBackRooms={() => navigate('/rooms')}
          onRoomCreated={(room) => {
            setCreatedRoom(room);
            navigate(`/room/${encodeURIComponent(room.roomId)}`);
          }}
        />
      );
    }

    if (
      route === '/join-requests' ||
      route.startsWith('/join-requests/')
    ) {
      const encodedTarget = route.startsWith('/join-requests/')
        ? route.slice('/join-requests/'.length).split('/')[0] ?? ''
        : '';
      let decodedTarget: string | null = null;
      if (encodedTarget) {
        try {
          decodedTarget = decodeURIComponent(encodedTarget);
        } catch {
          decodedTarget = encodedTarget;
        }
      }
      return (
        <JoinRequestsPage
          key={decodedTarget ?? 'all'}
          authSession={authSession}
          userRooms={userRooms}
          initialRoomId={decodedTarget}
          onBackRooms={() => navigate('/rooms')}
          onCreateRoom={() => navigate('/create-room')}
          onOpenRoom={(targetRoomId) =>
            navigate(`/room/${encodeURIComponent(targetRoomId)}`)
          }
        />
      );
    }

    if (route.startsWith('/room/')) {
      const routeSegments = route
        .slice('/room/'.length)
        .split('/')
        .filter((s) => s.length > 0);
      const encodedRoomId = routeSegments[0] ?? '';
      let decodedRoomId = encodedRoomId;
      try {
        decodedRoomId = decodeURIComponent(encodedRoomId);
      } catch {
        decodedRoomId = encodedRoomId;
      }

      if (routeSegments[1]?.toLowerCase() === 'settings') {
        return (
          <RoomSettingsPage
            key={`settings:${decodedRoomId}`}
            roomId={decodedRoomId}
            authSession={authSession}
            userRooms={userRooms}
            onBackRoom={(targetRoomId) => {
              navigate(`/room/${encodeURIComponent(targetRoomId)}`);
            }}
            onBackRooms={() => navigate('/rooms')}
            onSaved={(targetRoomId) => {
              setCreatedRoom(null);
              navigate(`/room/${encodeURIComponent(targetRoomId)}`);
            }}
          />
        );
      }

      return (
        <RoomPage
          key={decodedRoomId}
          roomId={decodedRoomId}
          authSession={authSession}
          userRooms={userRooms}
          initialRoom={
            createdRoom?.roomId === decodedRoomId ? createdRoom : null
          }
          onBackHome={() => navigate('/')}
          onBackRooms={() => navigate('/rooms')}
          onCreateAnother={() => navigate('/create-room')}
          onOpenJoinRequests={(targetRoomId) =>
            navigate(`/join-requests/${encodeURIComponent(targetRoomId)}`)
          }
          onOpenSettings={(targetRoomId) =>
            navigate(`/room/${encodeURIComponent(targetRoomId)}/settings`)
          }
        />
      );
    }

    if (route === '/new') {
      return (
        <WhatsNewPage
          releases={releases}
          latestAgeText={latestAgeText}
          isAnyLoading={statusSummary.isReleasesLoading}
          hasAnyError={statusSummary.hasReleaseError}
          errorBannerMessage={statusSummary.releaseErrorMessage}
          authSession={authSession}
          onRetry={loadAllData}
          onOpenDetails={openDetails}
          onBackHome={() => navigate('/')}
        />
      );
    }

    if (route === '/tutorials') {
      // Launch item 8: the tutorials page is back — one short
      // tutorial per app, derived from each app's real README (see
      // src/pages/TutorialsPage.tsx). The cycle-2 removal (an
      // irrelevant third-party VPN tutorial) no longer applies: this
      // page has real content for the showcase apps.
      return (
        <TutorialsPage
          readmes={readmes}
          isAnyLoading={statusSummary.isAnyLoading}
          hasAnyError={statusSummary.hasAnyError}
          errorBannerMessage={statusSummary.errorBannerMessage}
          onRetry={loadAllData}
          onOpenDetails={openDetails}
          onBackHome={() => navigate('/')}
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
      // Cycle 17, 498: the match itself is case-insensitive
      // (findAppBySlug folds both sides), so no caller can break it
      // by casing alone.
      const matchedApp = findAppBySlug(decodedRepo);

      return (
        <AppDetailPage
          key={matchedApp ? matchedApp.repo : decodedRepo}
          repo={matchedApp ? matchedApp.repo : decodedRepo}
          releases={releases}
          readmes={readmes}
          authSession={authSession}
          onBackHome={() => navigate('/')}
          onRetry={loadAllData}
        />
      );
    }

    // SECFIX-1 FIX-7: unknown non-app paths render the dedicated 404
    // page instead of silently rendering home. '/' still renders home
    // (it reaches this fallback too). '/app/<unknown-slug>' never
    // reaches here — the /app/ branch above renders the detail page's
    // «التطبيق غير موجود» card for it, unchanged.
    if (route === '/') {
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
    return <NotFoundPage onBackHome={() => navigate('/')} />;
  };

  // SPEC-FULLSCREEN-1.0.0 §3.1: a bare /room/<id> route renders the
  // chat full-screen — no Navbar, no Footer, no floating assistant,
  // and the root owns the viewport height (h-dvh, no page scroll) so
  // the room column below can fill it. Every other route keeps the
  // normal shell exactly as before.
  const isFullscreenChat = isFullscreenChatRoute(route);
  return (
    <div className={layoutMode === 'desktop' ? 'overflow-x-auto' : ''}>
    <div
      className={`${
        isFullscreenChat
          ? 'h-dvh overflow-hidden flex flex-col relative text-slate-100'
          : 'min-h-screen flex flex-col relative text-slate-100 pb-14 sm:pb-0'
      } ${frameClassForMode(layoutMode)}`}
    >
      <CyberBackground />
      {!isFullscreenChat && (
        <Navbar
          currentPath={route}
          authSession={authSession}
          onNavigate={navigate}
          layoutMode={layoutMode}
          onLayoutModeChange={setLayoutMode}
        />
      )}
      {googleRedirectNotice && (
        <div
          role="alert"
          className={`mx-auto mt-4 w-[calc(100%-2rem)] max-w-3xl rounded-xl border p-3.5 text-sm flex items-start justify-between gap-3 ${
            googleRedirectNotice.status === 'success'
              ? 'bg-emerald-950/60 border-emerald-400/45 text-emerald-100'
              : 'bg-rose-950/60 border-rose-400/45 text-rose-100'
          }`}
        >
          <p>{googleRedirectNotice.message}</p>
          <button
            type="button"
            onClick={() => setGoogleRedirectNotice(null)}
            className="shrink-0 min-h-[32px] px-2 rounded-lg border border-current/30 text-xs font-bold"
          >
            إغلاق
          </button>
        </div>
      )}
      <div
        className={
          isFullscreenChat ? 'flex-1 min-h-0 flex flex-col' : 'flex-1'
        }
      >
        {renderPage()}
      </div>
      {!isFullscreenChat && (
        <Footer />
      )}
      {!isFullscreenChat && (
        <GeminiChatbot releases={releases} readmes={readmes} route={route} />
      )}
    </div>
    </div>
  );
}
