import { useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Play,
  RotateCw,
} from 'lucide-react';
import { AppGeometricIcon } from '../components/AppGeometricIcon';
import {
  AppPermissions,
  ReportIssueButton,
  SideloadWarning,
} from '../components/AppPermissions';
import { MarkdownContent, renderInlineMarkdown } from '../components/MarkdownContent';
import { QrCodeBox } from '../components/QrCodeBox';
import { ReleaseNotes, extractStandingInfo, firstVisibleBullet } from '../components/ReleaseNotes';
import { ShareButton } from '../components/ShareButton';
import { buildAppShareUrl, buildShareText, copyText } from '../lib/share';
import { APPS_CATALOG, getAppRouteSlug, getRepoGithubUrl, getWebButtonLabel, isRetiredSlug } from '../data/apps';
import { isOfficialApkUrl, isOfficialDeltaUrl, verifyDownload } from '../lib/downloadVerify';
import { buildOpenAppIntentUrl, isAndroid } from '../lib/openApp';
import { sortScreenshots } from '../lib/screenshots';
import { formatFileSize, isLargeApkDownload } from '../services/github';
import { isDeveloperSession, type AuthSessionState } from '../services/auth';
import {
  fetchPreviousReleases,
  formatReleaseCount,
  type PreviousReleasesResponse,
} from '../services/releases';
import type { ServerLatestApp } from '../services/latest';
import { ReadmesMap, ReleasesMap } from '../types/app';

interface AppDetailPageProps {
  repo: string;
  releases: ReleasesMap;
  readmes: ReadmesMap;
  authSession?: AuthSessionState;
  onBackHome: () => void;
  onRetry: () => void;
}

export function AppDetailPage({
  repo,
  releases,
  readmes,
  authSession,
  onBackHome,
  onRetry,
}: AppDetailPageProps) {
  const isDeveloper = isDeveloperSession(authSession);
  // Previous releases (cycle 7, backlog 258): fetched lazily, only when
  // the visitor opens the collapsed section — never on page load, so the
  // detail page costs no extra request for visitors who never look.
  // Declared before the !app early return below so the hook order never
  // depends on the route.
  const [prevState, setPrevState] = useState<
    | { status: 'idle' }
    | { status: 'loading' }
    | {
        status: 'ready';
        releases: ServerLatestApp[];
        hasMore: boolean;
        limit: number;
        // Cycle 9, (ح5) 398/408: the last page loaded (1-based) and the
        // repo's exact total release count when known (null otherwise).
        page: number;
        totalReleases: number | null;
        // Cycle 10, 454: the latest tag was in a fetched page, so the
        // server total counts one release this list excludes.
        excludedCurrentTag: boolean;
        loadingMore: boolean;
        moreFailed: boolean;
      }
    | { status: 'error' }
  >({ status: 'idle' });

  // Cycle 8, (ح4) 336: which old-release rows are expanded to show
  // their notes (collapsed by default — the row alone cannot say what
  // changed in that version, and the visitor deciding on a rollback
  // needs the notes before downloading).
  const [expandedPrev, setExpandedPrev] = useState<ReadonlySet<string>>(
    new Set()
  );
  const togglePrevExpanded = (key: string) => {
    setExpandedPrev((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  // Cycle 30, item 280: «نسخ رابط APK» feedback — the label flips to
  // «تم النسخ» for 2s after a successful copy, then flips back. A plain
  // setTimeout, no ref/effect: the page remounts on navigation
  // (key={repo}, item 481 — this file must stay effect-free, see
  // tests/detail-navigation.test.ts), and a late setState on an
  // unmounted component is a harmless no-op in React 18+.
  const [copiedApkLink, setCopiedApkLink] = useState(false);

  const app = APPS_CATALOG.find((item) => item.repo === repo);

  if (!app) {
    // SECFIX-1 FIX-6: a retired app gets its own notice — not the
    // generic card alone. The heading stays «التطبيق غير موجود» (the
    // hide-retired-apps pin) with one added line naming the state.
    const retired = isRetiredSlug(repo);
    return (
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="rounded-2xl border border-sky-400/25 bg-[#071127] p-8 sm:p-10 text-center space-y-5">
          <h1 className="font-display text-2xl font-bold text-white">
            التطبيق غير موجود
          </h1>
          <p className="text-sm sm:text-base text-slate-300">
            تعذر العثور على التطبيق المطلوب في قائمة المنصة.
          </p>
          {retired && (
            <p className="text-sm sm:text-base text-slate-300">
              هذا التطبيق لم يعد ضمن المنصة.
            </p>
          )}
          <button
            type="button"
            onClick={onBackHome}
            className="cyber-btn-primary min-h-[48px] px-6 py-3 rounded-xl font-bold text-sm inline-flex items-center gap-2"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>العودة إلى الرئيسية</span>
          </button>
        </div>
      </main>
    );
  }

  const releaseState = releases[app.repo] ?? {
    status: 'loading',
    release: null,
    errorReason: null,
    errorMessage: null,
  };

  const readmeState = readmes[app.repo] ?? {
    status: 'loading',
    exists: false,
    readme: null,
    errorReason: null,
    errorMessage: null,
  };

  const { status, release, errorMessage } = releaseState;
  const hasRelease = status === 'ready' && release !== null;
  const hasApk = hasRelease && Boolean(release.apkUrl);
  // LAUNCH-ITEM6 — verification before the download button: the link
  // must be the official GitHub release asset of this repo+tag, and
  // the SHA-256 must be present for the 'verified' state. An official
  // link without a hash is 'unverified' (button stays, with a note —
  // hashing is lazy, so a missing hash never breaks the download);
  // a non-official link is 'invalid' and is never rendered anywhere
  // (no button, no QR, no copy, no open-app fallback).
  const downloadCheck =
    hasRelease && release
      ? verifyDownload({
          repo: app.repo,
          tag: release.tagName,
          apkUrl: release.apkUrl,
          apkSha256: release.apkSha256 ?? null,
        })
      : { status: 'invalid' as const, reason: 'no-url' };
  const hasDownloadableApk =
    hasApk && downloadCheck.status !== 'invalid';
  const apkSizeLabel = hasRelease ? formatFileSize(release.apkSizeBytes) : null;
  // Cycle 30, item 280: strictly above 50 MiB (isLargeApkDownload) — no
  // live APK triggers this today (largest live: Vibe, ~23.8 MB), so the
  // warning is unit-test-proven only; see BUILD-30.md.
  const showLargeApkWarning =
    hasRelease && isLargeApkDownload(release.apkSizeBytes);
  const hasDelta = hasRelease && Boolean(release.deltaUrl);
  // LAUNCH-ITEM6: a delta file is a download link too — shown only
  // when it is the official .delta asset of this repo+tag.
  const hasOfficialDelta =
    hasDelta &&
    Boolean(release?.deltaUrl) &&
    Boolean(release?.tagName) &&
    isOfficialDeltaUrl(
      app.repo,
      release?.tagName as string,
      release?.deltaUrl ?? null
    );
  const deltaSizeLabel = hasRelease ? formatFileSize(release.deltaSizeBytes) : null;
  const githubRepoUrl = getRepoGithubUrl(app.repo);

  // "Open the app" button: only on Android, only for apps shipped as Android
  // apps. Uses the app's custom URL scheme (which the app must declare);
  // falls back to the APK download when the app is not installed or its
  // installed version predates the scheme.
  const showOpenApp = isAndroid() && Boolean(app.androidPackage) && Boolean(app.androidScheme);
  const openAppUrl = showOpenApp
    ? buildOpenAppIntentUrl(
        app.androidScheme as string,
        app.androidPackage as string,
        // LAUNCH-ITEM6: the fallback is the APK URL only when it is a
        // downloadable (official) one — never an unverified link.
        hasDownloadableApk && release?.apkUrl
          ? release.apkUrl
          : isDeveloper
            ? `${githubRepoUrl}/releases`
            : buildAppShareUrl(getAppRouteSlug(app.repo)),
      )
    : null;

  // Cycle 30, item 280: «نسخ رابط APK» — copies the APK download link
  // via the shared copyText() helper (clipboard API, textarea fallback).
  const handleCopyApkLink = () => {
    if (!release?.apkUrl) {
      return;
    }
    void copyText(release.apkUrl).then((ok) => {
      if (!ok) {
        return;
      }
      setCopiedApkLink(true);
      window.setTimeout(() => setCopiedApkLink(false), 2000);
    });
  };

  const readme = readmeState.readme;
  const hasReadme = readmeState.status === 'ready' && readmeState.exists && readme !== null;
  // Cycle 13 (reviewer item 3): the standing info — fingerprint,
  // custom scheme, install paragraph, feature list — that the
  // filter drops from every body (466/468) lives here once, sourced
  // from the NEWEST body at render time (extractStandingInfo on
  // release.body; the bodies stay the single source of truth, no
  // per-app values in apps.ts). Empty when the newest body carries
  // no standing text, and then the card is absent, not empty.
  const standingInfo = hasRelease ? extractStandingInfo(release.body) : [];
  // Empty sections are hidden instead of showing "غير مذكور في README":
  // Sibaq's features + install sections were empty, and the empty
  // features card left a big blank space in the right column next to
  // the changelog. A section only renders while loading / on error /
  // when there is no README ("قريباً") or when it actually has content.
  const showFeaturesSection =
    readmeState.status !== 'ready' || (readme?.features.length ?? 0) > 0;
  const showInstallSection =
    readmeState.status !== 'ready' || Boolean(readme?.installUsageMarkdown);
  // Cycle 31, 548: the description block only renders while loading /
  // on error / when there is no README ("قريباً") or when the README
  // actually has a description paragraph — a README with no
  // description hides the block instead of printing the absence
  // notice as the app's description. Mirrors showFeaturesSection /
  // showInstallSection; like AppCard, which returns null with no
  // summary (item 298).
  const showDescriptionSection =
    readmeState.status !== 'ready' || Boolean(readme?.description);
  const hasAnyError =
    releaseState.status === 'error' || readmeState.status === 'error';
  const combinedErrorMessage =
    readmeState.errorMessage || errorMessage || 'تعذر جلب البيانات من GitHub.';

  const loadPreviousReleases = () => {
    if (prevState.status !== 'idle' && prevState.status !== 'error') {
      return;
    }
    setPrevState({ status: 'loading' });
    void fetchPreviousReleases(app.repo, release?.tagName ?? null).then(
      (result: PreviousReleasesResponse | null) => {
        setPrevState(
          result === null
            ? { status: 'error' }
            : {
                status: 'ready',
                releases: result.releases,
                hasMore: result.hasMore,
                limit: result.limit,
                page: result.page,
                totalReleases: result.totalReleases,
                excludedCurrentTag: result.excludedCurrentTag,
                loadingMore: false,
                moreFailed: false,
              }
        );
      }
    );
  };

  // Cycle 9, (ح5) 398 «عرض المزيد» — real pagination: each click
  // fetches the NEXT page (10 at a time) and APPENDS it to the list
  // already on screen, tracking the page number. The cycle-8 version
  // re-fetched limit 30 and REPLACED the list, so for a repo with >
  // 30 releases (Muslim Assistant) the button looped forever with
  // hasMore=true and no older release ever appeared; the old jump to
  // 30 is gone — the list now grows 10 at a time until hasMore is
  // false and the button hides itself.
  const loadMorePreviousReleases = () => {
    if (
      prevState.status !== 'ready' ||
      !prevState.hasMore ||
      prevState.loadingMore
    ) {
      return;
    }
    setPrevState({ ...prevState, loadingMore: true, moreFailed: false });
    const nextPage = prevState.page + 1;
    void fetchPreviousReleases(
      app.repo,
      release?.tagName ?? null,
      prevState.limit,
      nextPage
    ).then((result: PreviousReleasesResponse | null) => {
      setPrevState((prev) => {
        if (prev.status !== 'ready') {
          return prev;
        }
        if (result === null) {
          return { ...prev, loadingMore: false, moreFailed: true };
        }
        // Append, de-duplicated by tag (a re-fetch must never show
        // the same release twice if the server page shifts).
        const seen = new Set(prev.releases.map((r) => r.tag));
        const appended = result.releases.filter((r) => !seen.has(r.tag));
        return {
          status: 'ready',
          releases: [...prev.releases, ...appended],
          hasMore: result.hasMore,
          limit: result.limit,
          page: result.page,
          totalReleases: result.totalReleases,
          // Cycle 10, 454: the exclusion sticks once any page had
          // the latest tag — later pages never contain it.
          excludedCurrentTag:
            prev.excludedCurrentTag || result.excludedCurrentTag,
          loadingMore: false,
          moreFailed: false,
        };
      });
    });
  };

  // Cycle 10, 454: the server total counts the latest release; this
  // list excludes it — show total − 1 when the latest was actually
  // excluded from a fetched page, so a fully-loaded history reads
  // «226 إصداراً» in the header and «عُرض 226 من أصل 226» below it,
  // never «226 من أصل 227» with no button left to fetch the missing
  // one (the latest lives in its own section above).
  const prevTotalReleases =
    prevState.status === 'ready' && prevState.totalReleases != null
      ? prevState.totalReleases - (prevState.excludedCurrentTag ? 1 : 0)
      : null;

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-8 space-y-8">
      <div>
        <button
          type="button"
          onClick={onBackHome}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#071127] border border-sky-400/25 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors"
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
          <span>العودة إلى الرئيسية</span>
        </button>
      </div>

      <section className="rounded-2xl border border-sky-400/25 bg-[#060f24]/95 p-6 sm:p-8 space-y-7 relative overflow-hidden">
        <div
          className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
          aria-hidden="true"
        />

        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
          <div className="flex items-start gap-4 sm:gap-5">
            <AppGeometricIcon iconId={app.iconId} size="lg" />
            <div className="space-y-1.5 min-w-0 flex-1">
              <div className="flex items-center gap-3 flex-wrap min-w-0">
                {/* "جديد" badge lives in the metadata line below, not in
                    this row (cycle 5, QA-4 D1+D2). Measured with real
                    fonts (HarfBuzz, Cairo 800 shaped): the title column
                    is ~199px on desktop (the old 249px estimate forgot
                    the section p-8), so «سوق قرية أبو جرين» @24px
                    (~209px) truncated ~10px, and with the badge (~46px
                    + 12px gap) the badge wrapped to a second line for
                    every app. Moving it frees ~58px (column ~257px):
                    every current title fits on desktop and at 360
                    (174.5px @20px vs 198px column). truncate + title
                    stay as the safety net. */}
                <h1
                  title={app.name}
                  className="font-display text-xl sm:text-2xl font-extrabold text-white truncate min-w-0"
                >
                  {app.name}
                </h1>
              </div>

              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-slate-300">
                <span>التصنيف: {app.category}</span>
                <span aria-hidden="true">·</span>
                {status === 'loading' && (
                  <span className="text-sky-300">جاري جلب الإصدار...</span>
                )}
                {status === 'error' && (
                  <span className="text-amber-300">تعذر جلب الإصدار</span>
                )}
                {status === 'not_found' && (
                  <span className="text-sky-300 font-semibold">
                    {app.webUrl ? 'نسخة ويب' : 'قريباً'}
                  </span>
                )}
                {hasRelease && (
                  <>
                    {isDeveloper && release.htmlUrl ? (
                      <a
                        href={release.htmlUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="عرض هذا الإصدار على GitHub"
                        className="font-mono-tabular text-sky-300 font-semibold hover:text-white hover:underline"
                        dir="ltr"
                      >
                        {release.tagName}
                      </a>
                    ) : (
                      <span
                        className="font-mono-tabular text-sky-300 font-semibold"
                        dir="ltr"
                      >
                        {release.tagName}
                      </span>
                    )}
                    {/* "جديد" badge (moved here from the title row in
                        cycle 5, QA-4 D1+D2): date + "·" + badge are ONE
                        unbreakable unit (single whitespace-nowrap span),
                        so the badge can never wrap alone onto line 2 —
                        QA-5 proved it could (short tag + short date left
                        "· جديد" alone on line 2). The unit as a whole
                        may still wrap to line 2 — together, never alone. */}
                    {(release.formattedDate || release.isNew) && (
                      <span className="inline-flex items-center gap-x-2.5 whitespace-nowrap">
                        {release.formattedDate && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="whitespace-nowrap">
                              {release.formattedDate}
                            </span>
                          </>
                        )}
                        {release.isNew && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="px-2.5 py-0.5 text-xs font-bold bg-[#00b4ff] text-[#030712] rounded-sm">
                              جديد
                            </span>
                          </>
                        )}
                      </span>
                    )}
                    {/* Cycle 9, (ح5) 399: the latest release's GitHub
                        download count, shown honestly as-is (live counts
                        are 2–14 — small, never hidden or beautified).
                        Cycle 12, 462: the label says what it is —
                        «تنزيل لهذا الإصدار» — because the count is
                        this release's APK only, not the app's total.
                        The CARD meta line does NOT carry it: measured
                        with the real fonts, «· 14 تنزيل» grows the
                        longest loaded meta from 308.0px to 363.3px
                        @13px, so the line needs a card ≥ 473.3px for
                        one line — and the live safety margin shrinks
                        to ~4.7px at sm+ (~28px below sm), not a jump
                        returning in 430–473 (the 430px figure is the
                        meta-line TEST's conservative reserve model —
                        the live content-box reserve covers the card
                        up to 478px at sm+ / 470px below sm). The
                        practical constraint is that conservative test
                        model: it would go red if the element were
                        added (REVIEW-9 §4, R7). */}
                    {release.apkDownloadCount != null && (
                      <span className="inline-flex items-center gap-x-2.5 whitespace-nowrap">
                        <span aria-hidden="true">·</span>
                        <span className="whitespace-nowrap" dir="ltr">
                          {release.apkDownloadCount.toLocaleString('en-US')}{' '}
                          تنزيل لهذا الإصدار
                        </span>
                      </span>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Header buttons (cycle 7): «مشاركة» used to sit in this row
              and orphaned alone on line 2 at viewport 566–702 (measured
              with the real font: README 249.0 + repo 226.6 + Share 95.2
              + gaps = 590.8px vs 486–606px of content). It now lives in
              its own full-width ghost row below the header — the same
              treatment cycle 6 gave the card Share (backlog 292) — so
              it can never orphan. The two remaining buttons measure
              485.6px together; below `sm` their padding is one step
              smaller (px-3/px-4 instead of px-4/px-5, −16px total) so
              they still fit at viewport 566 with a 16px margin instead
              of 0.4px. */}
          {isDeveloper && (
            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
              {hasReadme && (
                <a
                  href={readme.htmlUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-h-[48px] px-3 sm:px-4 py-3 rounded-xl bg-[#071530] border border-sky-400/35 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
                >
                  <BookOpen className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>عرض README كاملاً على GitHub</span>
                </a>
              )}

              <a
                href={githubRepoUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="min-h-[48px] px-4 sm:px-5 py-3 rounded-xl bg-[#081530] border border-sky-400/35 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0"
              >
                <span>عرض المستودع على GitHub</span>
                <ExternalLink className="w-4 h-4 shrink-0" aria-hidden="true" />
              </a>
            </div>
          )}
        </div>

        {/* Share: full-width ghost row (cycle 7, see the header comment).
            Same share sheet/menu as before — only the placement changed. */}
        <ShareButton
          title={`${app.name} — منصة أبو معاذ`}
          text={buildShareText(app.name)}
          url={buildAppShareUrl(getAppRouteSlug(app.repo))}
          variant="ghost"
          className="w-full"
        />

        {showDescriptionSection && (
        <div className="space-y-2">
          <h2 className="font-display text-sm font-bold text-sky-300">
            الوصف
          </h2>
          {readmeState.status === 'loading' && (
            <p className="text-sm text-slate-400">
              جاري جلب الوصف من ملف README.md...
            </p>
          )}
          {readmeState.status === 'error' && (
            <p className="text-sm text-amber-200/90">
              تعذر جلب وصف التطبيق من ملف README على GitHub.
            </p>
          )}
          {readmeState.status === 'not_found' && (
            <p className="text-base font-semibold text-sky-300">
              قريباً — لا يوجد ملف README منشور في المستودع بعد.
            </p>
          )}
          {hasReadme && readme.description && (
            <p
              dir="auto"
              className="text-base text-slate-200 leading-relaxed"
            >
              {readme.description}
            </p>
          )}
        </div>
        )}

        {/* Cycle 9, (ح5) 409: trust line — the platform's competitive
            edge users praise elsewhere (no ads, no tracking, open
            source) is stated nowhere on the site today. One line, next
            to the description where the install decision is made. */}
        <p className="text-xs sm:text-[13px] text-slate-400 leading-relaxed">
          مفتوح المصدر على GitHub — بلا إعلانات وبلا تتبّع.
        </p>

        {/* Cycle 12, 463 (RESEARCH-11 B4): the per-app feed links
            used to live inside the collapsed «إصدارات سابقة»
            <details>, so a visitor who never opened that section
            never saw them — although items 407/456 meant them to be
            discoverable. They now sit here, always visible next to
            the trust line. The site-wide feed link stays in the
            footer (item 404). */}
        <p className="text-xs text-slate-400 leading-relaxed">
          <a
            href={`/api/releases?repo=${encodeURIComponent(app.repo)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sky-300 hover:text-white hover:underline font-semibold"
          >
            خلاصة إصدارات هذا التطبيق (JSON)
          </a>
          {isDeveloper && (
            <>
              {' — '}
              <a
                href={`${githubRepoUrl}/releases.atom`}
                target="_blank"
                rel="noopener noreferrer"
                type="application/atom+xml"
                className="text-sky-300 hover:text-white hover:underline font-semibold"
              >
                خلاصة Atom
              </a>
            </>
          )}
        </p>

        {/* Cycle 32, 550 (RESEARCH-25 §4.1): one «تابع التحديثات»
            line beside the feed links — the first complaint against
            sideloading is that nobody tells you about updates, and
            Obtainium watches the releases page and notifies on each
            new release. Text + link only: no push notifications, no
            Firebase, no server code. A plain block paragraph (not
            inside a flex row), so it wraps freely at 360px —
            text-wrap-guard: no truncation, no break-word on the
            Arabic text. */}
        {isDeveloper && (
          <p className="text-xs text-slate-400 leading-relaxed">
            تابع التحديثات: الصق رابط Atom في{' '}
            <a
              href="https://obtainium.imranr.dev"
              target="_blank"
              rel="noopener noreferrer"
              className="text-sky-300 hover:text-white hover:underline font-semibold"
            >
              Obtainium (obtainium.imranr.dev)
            </a>{' '}
            ليُعلمك عند كل إصدار جديد.
          </p>
        )}

        {hasAnyError && (
          <div
            role="alert"
            className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-xl bg-amber-950/40 border border-amber-400/40 text-amber-100"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="w-5 h-5 text-amber-300 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <p className="text-sm">{combinedErrorMessage}</p>
            </div>
            <button
              type="button"
              onClick={onRetry}
              className="min-h-[44px] px-4 py-2 rounded-lg bg-amber-400 text-slate-950 font-bold text-sm hover:bg-amber-300 inline-flex items-center justify-center gap-2 shrink-0"
            >
              <RotateCw className="w-4 h-4" aria-hidden="true" />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        )}

        {/* Launch item 4 (SPEC-LAUNCH-ITEM4): the permissions section
            sits BEFORE the download block — the visitor reads what the
            app asks for before pressing download. */}
        <AppPermissions permissions={app.permissions} />

        <div className="pt-5 border-t border-sky-400/15 flex flex-col md:flex-row items-stretch md:items-center justify-between gap-6">
          <div className="flex-1 space-y-3">
            {hasDownloadableApk && release?.apkUrl ? (
              <>
                {/* Launch item 4: sideload warning BEFORE the download
                    buttons — the file comes from outside Google Play. */}
                <SideloadWarning />
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                  <a
                    href={release.apkUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="cyber-btn-primary w-full sm:w-auto min-h-[54px] px-7 py-3.5 rounded-xl font-bold text-base inline-flex items-center justify-center gap-3"
                  >
                    <Download className="w-5 h-5 shrink-0" aria-hidden="true" />
                    <span>تحميل APK</span>
                  </a>
                  {/* Cycle 30, item 280: «نسخ رابط APK» — copies the
                      download link (copyText: clipboard API + textarea
                      fallback); the label flips to «تم النسخ» for 2s.
                      Same size/shape as its neighbours; the span carries
                      min-w-0 so the label never squeezes its icon. */}
                  <button
                    type="button"
                    onClick={handleCopyApkLink}
                    className="w-full sm:w-auto min-h-[54px] px-7 py-3.5 rounded-xl font-bold text-base text-sky-200 bg-[#081530] border border-sky-400/35 hover:border-[#00b4ff] hover:text-white transition-colors inline-flex items-center justify-center gap-3"
                  >
                    {copiedApkLink ? (
                      <Check className="w-5 h-5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Copy className="w-5 h-5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="min-w-0">
                      {copiedApkLink ? 'تم النسخ' : 'نسخ رابط APK'}
                    </span>
                  </button>
                  {showOpenApp && openAppUrl && (
                    <a
                      href={openAppUrl}
                      className="w-full sm:w-auto min-h-[54px] px-7 py-3.5 rounded-xl font-bold text-base text-emerald-100 bg-emerald-950/60 border border-emerald-400/40 hover:border-emerald-300 hover:text-white transition-colors inline-flex items-center justify-center gap-3"
                    >
                      <Play className="w-5 h-5 shrink-0" aria-hidden="true" />
                      <span>افتح التطبيق</span>
                    </a>
                  )}
                  {/* An app with BOTH an APK and a live web version gets
                      both buttons (see the card: the old code showed the
                      web button only when there was no APK). */}
                  {app.webUrl && (
                    <a
                      href={app.webUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full sm:w-auto min-h-[54px] px-7 py-3.5 rounded-xl font-bold text-base text-sky-200 bg-[#081530] border border-sky-400/35 hover:border-[#00b4ff] hover:text-white transition-colors inline-flex items-center justify-center gap-3"
                    >
                      <Play className="w-5 h-5 shrink-0" aria-hidden="true" />
                      <span>{getWebButtonLabel(app)}</span>
                    </a>
                  )}
                </div>
                {/* SECFIX-1 FIX-5: the real APK SHA-256 from /api/latest,
                    shown for EVERY app with a hash — not only phone-agent.
                    No live fingerprint UI existed before this (the
                    «البصمة:» release-body blocks were placeholders that
                    the notes filter drops — addendum R3); this line sits
                    with the download button, in the page's existing text
                    styles. Hidden when the hash is absent — never a
                    placeholder. */}
                {hasApk && release?.apkSha256 && (
                  <p
                    className="text-xs sm:text-sm text-slate-400 break-all"
                    dir="ltr"
                  >
                    <span className="text-slate-300">
                      بصمة SHA-256 لملف APK:{' '}
                    </span>
                    {release.apkSha256}
                  </p>
                )}
                {/* LAUNCH-ITEM6: verification state, next to the button
                    that it gates. 'verified' = official URL + 64-hex
                    hash of the file at that URL. 'unverified' = official
                    URL but the hash is not available yet (hashing is
                    lazy — the download still works, and the visitor is
                    told to check the URL before installing). */}
                {downloadCheck.status === 'verified' && (
                  <p className="text-xs sm:text-sm text-emerald-300">
                    تم التحقق من الرابط والبصمة
                  </p>
                )}
                {downloadCheck.status === 'unverified' && (
                  <p className="text-xs sm:text-sm text-amber-200/90">
                    البصمة غير متوفرة بعد — تأكد أن الرابط يبدأ بـ
                    github.com/Ali-awwww قبل التثبيت.
                  </p>
                )}
                {/* Cycle 30, item 280: large-file Wi-Fi warning — shown
                    ONLY when the APK is strictly above 50 MiB
                    (isLargeApkDownload). It carries the real size label
                    so the visitor is never misled about the download.
                    No live APK triggers it today (largest live: Vibe,
                    ~23.8 MB) — unit-test-proven only, see BUILD-30.md. */}
                {showLargeApkWarning && (
                  <div
                    role="note"
                    className="flex items-start gap-3 p-3.5 rounded-xl bg-amber-950/40 border border-amber-400/40 text-amber-100"
                  >
                    <AlertTriangle
                      className="w-5 h-5 text-amber-300 shrink-0 mt-0.5"
                      aria-hidden="true"
                    />
                    <p className="text-sm min-w-0">
                      ملف كبير ({apkSizeLabel}) — يُفضَّل تحميله عبر Wi-Fi
                      لتوفير بيانات الهاتف.
                    </p>
                  </div>
                )}
                {/* Differential update (xdelta) — shown ONLY when the
                    release actually attaches a `.delta` file (deltaUrl
                    present). It updates from the previous version only;
                    it never replaces the full APK above. When the field
                    is absent (no delta asset, or an old KV cache entry
                    that predates it) nothing renders here — no dead link. */}
                {hasOfficialDelta && release?.deltaUrl && (
                  <div className="space-y-1">
                    {/* The delta filename is long (36 chars, ~302px in
                        JetBrains Mono @14px) and the link used to be a
                        single nowrap line (~503px total) inside a section
                        with overflow-hidden — so at 360 (278px of
                        content) the tail of the filename, the part that
                        says which version it updates from
                        (from-1.3.8+323), was silently clipped (cycle 6,
                        backlog 291). The link now wraps: label on line 1,
                        filename on line 2 with break-all so no character
                        is ever cut. */}
                    <a
                      href={release.deltaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="min-h-[44px] px-4 py-2 rounded-lg bg-[#071530] border border-sky-400/35 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex flex-wrap max-w-full items-center gap-2 transition-colors"
                    >
                      <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>
                        تحديث تفاضلي
                        {deltaSizeLabel ? ` (${deltaSizeLabel})` : ''}
                      </span>
                      {release.deltaName && (
                        <span className="font-mono-tabular font-normal text-slate-400 break-all min-w-0" dir="ltr">
                          {release.deltaName}
                        </span>
                      )}
                    </a>
                    <p className="text-xs sm:text-sm text-slate-400">
                      ملف تحديث تفاضلي من الإصدار السابق فقط. إن لم يكن الإصدار السابق مثبّتاً لديك، حمّل APK الكامل أعلاه.
                    </p>
                  </div>
                )}
                {showOpenApp && openAppUrl && (
                  <p className="text-xs sm:text-sm text-slate-400">
                    يفتح التطبيق مباشرة إن كان مثبّتاً على هاتفك، وإلا ينقلك إلى تحميله. وزر «تحميل APK» ينزّل أحدث نسخة؛ ثبّتها فوق نسختك الحالية لتحديث التطبيق.
                  </p>
                )}
                {/* "افتح التطبيق" is Android-only: on desktop the button
                    never appears, which kept generating false defect
                    reports. Say so explicitly (apps with a custom scheme
                    only: phone-agent, sadiq-al-muslim, sibaq-al-maalumat — the only live apps with one,
                    cycle 25, item 264). */}
                {!isAndroid() && app.androidPackage && app.androidScheme && (
                  <p className="text-xs sm:text-sm text-slate-400">
                    زر «افتح التطبيق» يظهر على هواتف أندرويد فقط.
                  </p>
                )}
                {app.webUrl && (
                  <p className="text-xs sm:text-sm text-slate-400">
                    نسخة الويب — تُفتح مباشرة في المتصفح، بلا تحميل.
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-400">
                  {release.apkName && (
                    <span className="font-mono-tabular text-slate-300" dir="ltr">
                      {release.apkName}
                    </span>
                  )}
                  {apkSizeLabel && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono-tabular" dir="ltr">
                        {apkSizeLabel}
                      </span>
                    </>
                  )}
                </div>
              </>
            ) : hasApk ? (
              // LAUNCH-ITEM6: the release carries an APK URL that is NOT
              // the official GitHub asset of this repo+tag — no button,
              // no QR, no copy, and the URL itself is never printed.
              // The visitor is told plainly instead of seeing a dead
              // or misleading download.
              <div className="space-y-2">
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  className="w-full sm:w-auto min-h-[54px] px-8 py-3.5 rounded-xl font-bold text-base bg-slate-900 text-slate-400 border border-slate-700 cursor-not-allowed inline-flex items-center justify-center"
                >
                  تحميل غير متاح
                </button>
                <p className="text-xs sm:text-sm text-amber-200/90">
                  رابط التحميل غير رسمي — لن يعرض الموقع هذا الرابط.
                  راجع صفحة الإصدار على GitHub للتأكد.
                </p>
              </div>
            ) : app.webUrl ? (
              <div className="space-y-2">
                <a
                  href={app.webUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="cyber-btn-primary w-full sm:w-auto min-h-[54px] px-8 py-3.5 rounded-xl font-bold text-base inline-flex items-center justify-center gap-3"
                >
                  <Play className="w-5 h-5 shrink-0" aria-hidden="true" />
                  <span>{getWebButtonLabel(app)}</span>
                </a>
                <p className="text-xs sm:text-sm text-slate-400">
                  نسخة ويب — تُفتح مباشرة في المتصفح، بلا تحميل.
                </p>
                {/* Cycle 30, item 280: the web QR also renders when the
                    release has no APK (web-only branch) — the flex
                    wrapper keeps the box shrink-to-fit instead of
                    stretching across the column. */}
                <div className="pt-1 flex">
                  <QrCodeBox url={app.webUrl} appName={app.name} kind="web" />
                </div>
              </div>
            ) : (
              <div className="space-y-2">
                <button
                  type="button"
                  disabled
                  aria-disabled="true"
                  className="w-full sm:w-auto min-h-[54px] px-8 py-3.5 rounded-xl font-bold text-base bg-slate-900 text-slate-400 border border-slate-700 cursor-not-allowed inline-flex items-center justify-center"
                >
                  {status === 'loading' ? 'جاري التحقق...' : 'قريباً'}
                </button>
                <p className="text-xs sm:text-sm text-slate-400">
                  {status === 'loading'
                    ? 'جاري فحص أحدث إصدار من مستودع GitHub...'
                    : hasRelease && !release?.apkUrl
                    ? 'الإصدار منشور بدون ملف APK مرفق حالياً.'
                    : 'لم يُنشر ملف APK لهذا التطبيق حتى الآن.'}
                </p>
              </div>
            )}
          </div>

          {/* Cycle 30, item 280: the APK QR plus, for apps with a live
              web version (today only سوق قرية أبو جرين), a SECOND box
              encoding the WEB url (kind="web", its own caption) — never
              the APK url twice. Stacked vertically so two 176px boxes
              never overflow a 360px viewport side by side. */}
          {hasDownloadableApk && release?.apkUrl && (
            <div className="flex flex-col gap-3 shrink-0">
              <QrCodeBox url={release.apkUrl} appName={app.name} />
              {app.webUrl && (
                <QrCodeBox url={app.webUrl} appName={app.name} kind="web" />
              )}
            </div>
          )}
        </div>

        {/* Launch item 4: report-a-problem opens the app repo's GitHub
            Issues page (the existing channel — no new backend). */}
        <ReportIssueButton repo={app.repo} />
      </section>

      {/* Two-column grid only when both sections exist; with the features
          section hidden (empty), the changelog spans the full width
          instead of leaving a blank column beside it. items-start: the
          grid's default stretch made the shorter of the two cards grow
          to the taller one's height, leaving empty space — each card
          now keeps its own height. */}
      <div
        className={`grid grid-cols-1 items-start gap-6 ${showFeaturesSection ? 'lg:grid-cols-2' : ''}`}
      >
        {showFeaturesSection && (
        <section className="rounded-2xl border border-sky-400/20 bg-[#071127]/90 p-6 space-y-4">
          <h2 className="font-display text-lg sm:text-xl font-bold text-white">
            المزايا
          </h2>
          {readmeState.status === 'loading' && (
            <p className="text-sm text-slate-400">
              جاري جلب المزايا من ملف README...
            </p>
          )}
          {readmeState.status === 'error' && (
            <p className="text-sm text-amber-200/90">
              تعذر عرض المزايا بسبب خطأ في جلب README.
            </p>
          )}
          {readmeState.status === 'not_found' && (
            <p className="text-sm sm:text-[15px] text-sky-300 font-semibold">
              قريباً
            </p>
          )}
          {hasReadme &&
            (readme.features.length > 0 ? (
              <ul className="space-y-3" dir="auto">
                {readme.features.map((feature, index) => (
                  <li
                    key={index}
                    className="flex items-start gap-3 text-sm sm:text-[15px] text-slate-200 leading-relaxed"
                  >
                    <Check
                      className="w-4 h-4 text-[#00b4ff] shrink-0 mt-1"
                      aria-hidden="true"
                    />
                    <span>{feature}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm sm:text-[15px] text-slate-400">
                غير مذكور في README
              </p>
            ))}
        </section>
        )}

        <section className="rounded-2xl border border-sky-400/20 bg-[#071127]/90 p-6 space-y-4">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <h2 className="font-display text-lg sm:text-xl font-bold text-white">
              ملاحظات الإصدار الأخير
            </h2>
            {hasRelease && isDeveloper && release.htmlUrl ? (
              <a
                href={release.htmlUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="عرض هذا الإصدار على GitHub"
                className="font-mono-tabular text-xs sm:text-sm text-sky-300 font-semibold hover:text-white hover:underline"
                dir="ltr"
              >
                {release.tagName}
              </a>
            ) : (
              hasRelease && (
                <span
                  className="font-mono-tabular text-xs sm:text-sm text-sky-300 font-semibold"
                  dir="ltr"
                >
                  {release.tagName}
                </span>
              )
            )}
          </div>

          {status === 'loading' && (
            <p className="text-sm text-slate-400">
              جاري جلب ملاحظات التغيير من GitHub...
            </p>
          )}

          {status === 'not_found' && (
            <p className="text-sm sm:text-[15px] text-slate-300 leading-relaxed">
              {app.webUrl
                ? 'نسخة ويب — تُحدَّث مباشرة على الموقع، بلا إصدارات APK.'
                : 'قريباً — لا يوجد إصدار منشور بعد في مستودع التطبيق على GitHub.'}
            </p>
          )}

          {status === 'error' && (
            <p className="text-sm text-amber-200/90">
              تعذر عرض ملاحظات التغيير بسبب مشكلة في الاتصال بـ GitHub.
            </p>
          )}

          {hasRelease && <ReleaseNotes body={release.body} />}
        </section>
      </div>

      {/* Cycle 13 (reviewer item 3): the standing-info card — the
          fingerprint / scheme / install paragraph / feature list
          dropped from every body by 466/468, shown ONCE here from
          the newest body. Rendered only when the newest body
          carries standing text; otherwise absent, not empty. */}
      {hasRelease && standingInfo.length > 0 && (
        <section className="rounded-2xl border border-sky-400/20 bg-[#071127]/90 p-6 space-y-4">
          <h2 className="font-display text-lg sm:text-xl font-bold text-white">
            معلومات ثابتة
          </h2>
          <ul className="space-y-3" dir="auto">
            {standingInfo.map((line, index) => (
              <li
                key={index}
                className="flex items-start gap-3 text-sm sm:text-[15px] text-slate-200 leading-relaxed"
              >
                <Check
                  className="w-4 h-4 text-[#00b4ff] shrink-0 mt-1"
                  aria-hidden="true"
                />
                <span className="break-words">{line}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Previous releases (cycle 7, backlog 258): the platform used to
          show the latest release only. Collapsed by default and fetched
          lazily on first open (GET /api/releases?repo=, 5-minute KV
          cache server-side), so it costs nothing for visitors who never
          look. The latest release is excluded from the list — it already
          has its own section above. Hidden entirely while there is no
          release at all. */}
      {hasRelease && (
        <section className="rounded-2xl border border-sky-400/20 bg-[#071127]/90 p-6 space-y-4">
          <details
            onToggle={(e) => {
              if ((e.target as HTMLDetailsElement).open) {
                loadPreviousReleases();
              }
            }}
          >
            <summary className="font-display text-lg sm:text-xl font-bold text-white cursor-pointer list-none flex items-center justify-between gap-3">
              <span>إصدارات سابقة</span>
              <span className="flex items-center gap-2 shrink-0">
                {prevState.status === 'ready' && (
                  <span className="text-xs sm:text-sm font-semibold text-sky-300">
                    {prevState.releases.length === 0
                      ? 'لا توجد'
                      : formatReleaseCount(
                          // Cycle 9, (ح5) 408: the TOTAL when GitHub's
                          // Link header supplied it, else the loaded
                          // count (the old behaviour). Cycle 10, 454:
                          // minus the latest release, which this list
                          // excludes (see prevTotalReleases above).
                          prevTotalReleases ??
                            prevState.releases.length
                        )}
                  </span>
                )}
                <ChevronDown
                  className="w-5 h-5 text-sky-300 shrink-0"
                  aria-hidden="true"
                />
              </span>
            </summary>

            <div className="pt-4 space-y-3">
              {prevState.status === 'idle' && (
                <p className="text-sm text-slate-400">
                  افتح هذا القسم لعرض الإصدارات الأقدم لهذا التطبيق.
                </p>
              )}
              {prevState.status === 'loading' && (
                <p className="text-sm text-slate-400">
                  جاري جلب الإصدارات السابقة من GitHub...
                </p>
              )}
              {prevState.status === 'error' && (
                <div className="space-y-3">
                  <p className="text-sm text-amber-200/90">
                    تعذّر جلب الإصدارات السابقة من GitHub.
                  </p>
                  <button
                    type="button"
                    onClick={loadPreviousReleases}
                    className="min-h-[44px] px-4 py-2 rounded-lg bg-[#081530] border border-sky-400/35 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors"
                  >
                    <RotateCw className="w-4 h-4" aria-hidden="true" />
                    <span>إعادة المحاولة</span>
                  </button>
                </div>
              )}
              {prevState.status === 'ready' &&
                (prevState.releases.length === 0 ? (
                  <p className="text-sm sm:text-[15px] text-slate-300 leading-relaxed">
                    لا توجد إصدارات سابقة — هذا هو الإصدار الوحيد المنشور
                    لهذا التطبيق حتى الآن.
                  </p>
                ) : (
                  <div className="space-y-3">
                    {/* Cycle 9, (ح5) 408: how much of the history is
                        actually on screen. When the total is known and
                        more pages remain, say so («عُرض 10 من أصل 34») —
                        the summary count above already shows the total.
                        When the total is unknown, the loaded count in
                        the summary + the «عرض المزيد» button below are
                        the honest state (the cycle-8 fallback). */}
                    {prevTotalReleases != null &&
                      prevState.releases.length <
                        prevTotalReleases && (
                        <p className="text-xs sm:text-[13px] text-slate-400 leading-relaxed">
                          عُرض{' '}
                          {formatReleaseCount(prevState.releases.length)}{' '}
                          من أصل{' '}
                          {formatReleaseCount(prevTotalReleases)}
                        </p>
                      )}
                    {/* Cycle 8, (ح4) 329 (Uptodown pattern): rolling back
                        to an older build can require removing the
                        current install first — warn before the visitor
                        downloads, not after. Cycle 9, (ح5) 409: the
                        security half of the same warning — old builds
                        may miss later security fixes. */}
                    <p className="text-xs sm:text-[13px] text-amber-200/90 leading-relaxed">
                      تنبيه: تثبيت نسخة أقدم قد يتطلب إزالة النسخة الحالية
                      أولاً — احفظ بياناتك قبل الرجوع إلى إصدار سابق.
                      والنسخ القديمة قد تفتقد إصلاحات أمان لاحقة.
                    </p>
                    <ul className="space-y-3">
                      {prevState.releases.map((prev, prevIndex) => {
                        const rowKey =
                          prev.tag ?? prev.publishedAt ?? prev.repo;
                        const isExpanded = expandedPrev.has(rowKey);
                        // LAUNCH-ITEM6: an old release's APK link renders
                        // only when it is the official GitHub asset of
                        // this repo+tag (previous releases carry no hash,
                        // so the URL check is the whole gate here).
                        const prevApkOfficial =
                          Boolean(prev.apkUrl) &&
                          Boolean(prev.tag) &&
                          isOfficialApkUrl(
                            app.repo,
                            prev.tag as string,
                            prev.apkUrl
                          );
                        // Cycle 14, 476: one-line preview — the first
                        // VISIBLE bullet of this row (same pipeline as
                        // the expanded notes, with the same next-older
                        // bodies), shown only while collapsed. Null
                        // for a dev-only row: no preview line at all.
                        const previewBullet = !isExpanded
                          ? firstVisibleBullet(
                              prev.body ?? '',
                              prevState.releases
                                .slice(prevIndex + 1)
                                .map((r) => r.body ?? '')
                            )
                          : null;
                        return (
                          <li
                            key={rowKey}
                            className="rounded-xl border border-sky-400/15 bg-[#060f24]/70 px-4 py-3 space-y-3"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm min-w-0">
                                <span
                                  className="font-mono-tabular text-sky-300 font-semibold"
                                  dir="ltr"
                                >
                                  {prev.tag}
                                </span>
                                {prev.damascusDate && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span className="text-slate-300 whitespace-nowrap">
                                      {prev.damascusDate}
                                    </span>
                                  </>
                                )}
                                {prev.apkSizeBytes ? (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span
                                      className="font-mono-tabular text-slate-300"
                                      dir="ltr"
                                    >
                                      {formatFileSize(prev.apkSizeBytes)}
                                    </span>
                                  </>
                                ) : null}
                                {/* Cycle 8, (ح4) 335: GitHub download
                                    count for the APK asset — the
                                    popularity signal, with no tracking.
                                    Cycle 12, 462: labelled honestly —
                                    this is the LATEST release's APK
                                    only, not the app's total downloads
                                    (an older release's downloads are
                                    not counted here, and a fresh
                                    release resets it near zero). */}
                                {prev.apkDownloadCount != null && (
                                  <>
                                    <span aria-hidden="true">·</span>
                                    <span
                                      className="text-slate-300 whitespace-nowrap"
                                      dir="ltr"
                                    >
                                      {prev.apkDownloadCount.toLocaleString(
                                        'en-US'
                                      )}{' '}
                                      تنزيل لهذا الإصدار
                                    </span>
                                  </>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-2 shrink-0">
                                {prev.body && prev.body.trim() && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      togglePrevExpanded(rowKey)
                                    }
                                    aria-expanded={isExpanded}
                                    className="min-h-[40px] px-3 py-1.5 rounded-lg text-sky-300 hover:text-white text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                                  >
                                    <span>
                                      {isExpanded
                                        ? 'إخفاء الملاحظات'
                                        : 'ملاحظات الإصدار'}
                                    </span>
                                    <ChevronDown
                                      className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                                        isExpanded ? 'rotate-180' : ''
                                      }`}
                                      aria-hidden="true"
                                    />
                                  </button>
                                )}
                                {prevApkOfficial && prev.apkUrl && (
                                  <a
                                    href={prev.apkUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="min-h-[40px] px-3 py-1.5 rounded-lg bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] text-sky-200 hover:text-white text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                                  >
                                    <Download
                                      className="w-3.5 h-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                    <span>تحميل APK</span>
                                  </a>
                                )}
                                {isDeveloper && prev.htmlUrl && (
                                  <a
                                    href={prev.htmlUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="min-h-[40px] px-3 py-1.5 rounded-lg text-sky-300 hover:text-white text-xs sm:text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap"
                                  >
                                    <span>عرض على GitHub</span>
                                    <ExternalLink
                                      className="w-3.5 h-3.5 shrink-0"
                                      aria-hidden="true"
                                    />
                                  </a>
                                )}
                              </div>
                            </div>
                            {/* Cycle 14, 476: one-line preview of the
                                row's notes — the first VISIBLE bullet,
                                shown only while the row is collapsed
                                (hidden on expand, where the full notes
                                replace it). No preview line when the
                                row filters to nothing. */}
                            {previewBullet && (
                              <p className="text-sm text-slate-400 leading-relaxed break-words line-clamp-2" dir="auto">
                                {renderInlineMarkdown(
                                  previewBullet,
                                  `rn-preview-${prevIndex}`
                                )}
                              </p>
                            )}
                            {/* Cycle 8, (ح4) 336: expandable row notes —
                                the notes come from the already-fetched
                                list item (no extra request), filtered
                                like every other ReleaseNotes (331), so
                                a rollback decision can see what changed
                                before downloading. Cycle 13 (reviewer
                                item 2): each row also passes the NEXT-
                                older row's body as previousBody, so the
                                cross-version rule drops repeats — the
                                last row on screen has no next-older row
                                loaded yet, so it passes nothing. Cycle
                                14, 479 (V5): the row passes ALL older
                                rows' bodies, so a repeat that skips a
                                version (a Sibaq «الحفاظ الكامل…»
                                repeat whose previous version lacks it)
                                drops too — first occurrence stays.
                                (Cycle 38, 563: the Sadiq-note example
                                is deleted with the retired app.) */}
                            {isExpanded && (
                              <div className="pt-3 border-t border-sky-400/15">
                                <ReleaseNotes
                                  body={prev.body ?? ''}
                                  previousBodies={prevState.releases
                                    .slice(prevIndex + 1)
                                    .map((r) => r.body ?? '')}
                                />
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    {/* Cycle 8, (ح4) 329: the list used to end silently
                        at 9 older versions. When the server returned a
                        full page, offer more (limit 30) plus the full
                        history on GitHub (APKPure «see all historical
                        versions» pattern). */}
                    {prevState.hasMore && (
                      <div className="pt-1 space-y-2">
                        <button
                          type="button"
                          onClick={loadMorePreviousReleases}
                          disabled={prevState.loadingMore}
                          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#081530] border border-sky-400/35 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50"
                        >
                          <span>
                            {prevState.loadingMore
                              ? 'جاري جلب المزيد...'
                              : 'عرض المزيد'}
                          </span>
                        </button>
                        {prevState.moreFailed && (
                          <p className="text-sm text-amber-200/90">
                            تعذّر جلب المزيد من الإصدارات —{' '}
                            <button
                              type="button"
                              onClick={loadMorePreviousReleases}
                              className="font-bold underline hover:text-white"
                            >
                              إعادة المحاولة
                            </button>
                          </p>
                        )}
                        {isDeveloper && (
                          <p className="text-xs text-slate-400 leading-relaxed">
                            قد توجد إصدارات أقدم من المعروضة —{' '}
                            <a
                              href={`${githubRepoUrl}/releases`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-sky-300 hover:text-white hover:underline font-semibold"
                            >
                              عرض كل الإصدارات على GitHub
                            </a>
                          </p>
                        )}
                      </div>
                    )}
                    {/* Cycle 12, 463: the per-app feed links moved
                        out of this collapsed section to the always-
                        visible trust line above (RESEARCH-11 B4) —
                        they were invisible to any visitor who never
                        opened «إصدارات سابقة». */}
                  </div>
                ))}
            </div>
          </details>
        </section>
      )}

      {showInstallSection && (
      <section className="rounded-2xl border border-sky-400/20 bg-[#071127]/90 p-6 space-y-4">
        <h2 className="font-display text-lg sm:text-xl font-bold text-white">
          التثبيت والاستخدام
        </h2>
        {readmeState.status === 'loading' && (
          <p className="text-sm text-slate-400">
            جاري جلب خطوات التثبيت والاستخدام من README...
          </p>
        )}
        {readmeState.status === 'error' && (
          <p className="text-sm text-amber-200/90">
            تعذر عرض قسم التثبيت والاستخدام بسبب خطأ في جلب README.
          </p>
        )}
        {readmeState.status === 'not_found' && (
          <p className="text-sm sm:text-[15px] text-sky-300 font-semibold">
            قريباً
          </p>
        )}
        {hasReadme &&
          (readme.installUsageMarkdown ? (
            <MarkdownContent content={readme.installUsageMarkdown} />
          ) : (
            <p className="text-sm sm:text-[15px] text-slate-400">
              غير مذكور في README
            </p>
          ))}
      </section>
      )}

      {/* Screenshots (cycle 6, backlog 257): the section renders ONLY
          when the app actually has screenshots (AppDefinition.screenshots
          — site paths under public/screenshots/<repo>/). With zero
          screenshots it stays hidden instead of showing a permanent
          empty box, per the cycle-3 hide-empty-sections rule. No
          screenshots are invented here — the real ones come from Ali's
          phone later, and adding them is then a data-only change.
          Cycle 11, backlog 405: WHEN they arrive they render
          usefulness-first (setup → action → result) via
          sortScreenshots on AppScreenshot.order, each with its own
          short Arabic caption (figcaption) and descriptive alt — the
          mechanism is proven by fixture tests in
          tests/screenshots.test.ts; no real image is shipped here. */}
      {app.screenshots && app.screenshots.length > 0 && (
        <section className="rounded-2xl border border-sky-400/20 bg-[#071127]/90 p-6 space-y-4">
          <h2 className="font-display text-lg sm:text-xl font-bold text-white">
            لقطات الشاشة
          </h2>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            {sortScreenshots(app.screenshots).map((shot) => (
              <figure key={shot.src} className="space-y-2">
                <img
                  src={shot.src}
                  alt={shot.alt}
                  loading="lazy"
                  className="rounded-xl border border-sky-400/20 w-full"
                />
                <figcaption className="text-xs sm:text-[13px] text-slate-400 text-center leading-relaxed">
                  {shot.caption}
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
