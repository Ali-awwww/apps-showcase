import { ArrowLeft, Download, Play, RefreshCw } from 'lucide-react';
import {
  AppDefinition,
  RepoReadmeState,
  RepoReleaseState,
} from '../types/app';
import { getAppRouteSlug, getWebButtonLabel } from '../data/apps';
import { AppGeometricIcon } from './AppGeometricIcon';
import { ShareButton } from './ShareButton';
import { buildAppShareUrl, buildShareText } from '../lib/share';
import { buildOpenAppIntentUrl, isAndroid } from '../lib/openApp';
import { formatFileSize } from '../services/github';

interface AppCardProps {
  app: AppDefinition;
  releaseState: RepoReleaseState;
  readmeState: RepoReadmeState;
  onOpenDetails: (repo: string) => void;
}

export function AppCard({
  app,
  releaseState,
  readmeState,
  onOpenDetails,
}: AppCardProps) {
  const { status, release } = releaseState;
  const hasRelease = status === 'ready' && release !== null;
  const hasApk = hasRelease && Boolean(release.apkUrl);
  const isNew = hasRelease && release.isNew;

  // "Open the app" button: only on Android, only for apps shipped as Android
  // apps with a downloadable APK. Uses the app's custom URL scheme (which
  // the app must declare); falls back to the APK download when the app is
  // not installed or its installed version predates the scheme.
  const showOpenApp =
    isAndroid() && hasApk && Boolean(app.androidPackage) && Boolean(app.androidScheme);
  // Five-button rows (Android + APK + web button + "open" button: Sibaq
  // only today) wrap to 3 lines at 360 with Share alone on row 3
  // (RESEARCH-4 C3). Below 434px viewport the download button takes its
  // own full-width row, leaving two balanced rows (web + open,
  // details + share). Scoped this tightly on purpose: a blanket
  // below-sm rule would REGRESS the 4-button cards (phone-agent,
  // sadiq, market: 2 balanced rows today → 3 rows with Share orphaned)
  // and the 5-button card itself just above the crossover, where the
  // pre-fix layout is already 2 clean rows ([download, web] +
  // [open, details, share]: at inner width ≥360px row 2 fits its
  // 3rd button, 120 + 110 + 110 + 2×10 gaps = 360). Worse, the rule
  // itself would CREATE an orphan at viewport 444–481: with download
  // alone, the remaining 4 reflow as [web, open, details] + [share
  // alone] whenever inner ≥370px (120 + 120 + 110 + 2×10 gaps).
  // Inner width = viewport − 74 (32 main px-4 + 40 card p-5 + 2 card
  // border, 1px each side — the border was missing from the old
  // arithmetic), so the true crossover is viewport 434px (inner
  // 360px) and the rule applies only below 434px.
  const primaryFullRow =
    showOpenApp && app.webUrl ? ' max-[434px]:basis-full' : '';
  const openAppUrl = showOpenApp
    ? buildOpenAppIntentUrl(
        app.androidScheme as string,
        app.androidPackage as string,
        release?.apkUrl as string,
      )
    : null;

  const handleCardClick = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('a, button')) {
      return;
    }
    onOpenDetails(app.repo);
  };

  // Keyboard access: the whole card opens the details on click, so it
  // must also open them from the keyboard (Enter/Space). Same guard as
  // the click handler — a keypress on an inner link/button belongs to
  // that control, not to the card. Space needs preventDefault so the
  // page does not scroll when the card is activated.
  const handleCardKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== 'Enter' && e.key !== ' ') {
      return;
    }
    const target = e.target as HTMLElement;
    if (target.closest('a, button')) {
      return;
    }
    e.preventDefault();
    onOpenDetails(app.repo);
  };

  const renderReleaseMeta = () => {
    if (status === 'loading') {
      return <span className="text-sky-300/80">جاري جلب الإصدار...</span>;
    }
    if (status === 'error') {
      return <span className="text-amber-300">تعذر جلب الإصدار</span>;
    }
    if (status === 'not_found' || !release) {
      // A web version with no GitHub release yet (no APK to download).
      if (app.webUrl) {
        return <span className="text-sky-300 font-semibold">نسخة ويب</span>;
      }
      return <span className="text-sky-300 font-semibold">قريباً</span>;
    }

    return (
      <>
        <span className="font-mono-tabular text-sky-300 font-semibold" dir="ltr">
          {release.tagName}
        </span>
        {release.formattedDate && (
          <>
            <span aria-hidden="true">·</span>
            {/* nowrap: the Arabic date used to wrap mid-date onto two lines
                (Muslim Assistant card). It now moves to the next line whole. */}
            <span className="whitespace-nowrap">{release.formattedDate}</span>
          </>
        )}
        {release.apkSizeBytes ? (
          <>
            <span aria-hidden="true">·</span>
            <span
              className="font-mono-tabular text-slate-300 whitespace-nowrap"
              dir="ltr"
            >
              {formatFileSize(release.apkSizeBytes)}
            </span>
          </>
        ) : null}
      </>
    );
  };

  const renderCardDescription = () => {
    if (readmeState.status === 'loading') {
      return (
        <p className="text-sm text-slate-400">
          جاري جلب الوصف من ملف README...
        </p>
      );
    }

    if (readmeState.status === 'error') {
      return (
        <p className="text-sm text-amber-200/90">
          تعذر جلب ملف README من GitHub.
        </p>
      );
    }

    if (!readmeState.exists || readmeState.status === 'not_found' || !readmeState.readme) {
      return (
        <p className="text-sm sm:text-[15px] text-sky-300 font-semibold">
          قريباً
        </p>
      );
    }

    const summary =
      readmeState.readme.shortDescription || readmeState.readme.description;

    if (!summary) {
      return (
        <p className="text-sm text-slate-400">
          غير مذكور في README
        </p>
      );
    }

    return (
      <p
        dir="auto"
        className="text-sm sm:text-[15px] text-slate-300 leading-relaxed"
      >
        {summary}
      </p>
    );
  };

  return (
    <article
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
      tabIndex={0}
      role="link"
      aria-label={`عرض تفاصيل ${app.name}`}
      className="cyber-card rounded-xl p-5 sm:p-6 flex flex-col justify-between gap-5 cursor-pointer relative overflow-hidden focus-visible:outline-2 focus-visible:outline-sky-400 focus-visible:outline-offset-2"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3.5 min-w-0">
            <AppGeometricIcon iconId={app.iconId} size="md" />
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="font-display text-lg sm:text-xl font-bold text-white leading-snug">
                  <a
                    href={`#/app/${encodeURIComponent(getAppRouteSlug(app.repo))}`}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpenDetails(app.repo);
                    }}
                    className="hover:text-sky-300 transition-colors"
                  >
                    {app.name}
                  </a>
                </h2>
                {isNew && (
                  <span className="px-2 py-0.5 text-[11px] font-bold bg-[#00b4ff] text-[#030712] rounded-sm whitespace-nowrap shrink-0">
                    جديد
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs sm:text-[13px] text-slate-400">
                <span className="text-slate-300 font-medium">{app.category}</span>
                <span aria-hidden="true">·</span>
                {renderReleaseMeta()}
              </div>
            </div>
          </div>
        </div>

        {renderCardDescription()}
      </div>

      {/* Button row: flex-wrap + flexible buttons. Four buttons (download,
          web, details, share — five on Android with "افتح التطبيق") used to
          sit in one nowrap row and overflow the card, clipping the
          "التفاصيل" button at the left edge on market + Sibaq cards. The
          row now wraps onto two lines instead of overflowing. Share is
          the one button WITHOUT flex-1 (see its className below): it is
          the button that wraps alone, and growing would stretch it to
          a lone full-width orphan on 3-button cards. */}
      <div className="pt-4 border-t border-sky-400/15 space-y-2">
        <div className="flex flex-wrap items-stretch gap-2.5">
        {hasApk && release?.apkUrl ? (
          <a
            href={release.apkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={`cyber-btn-primary flex-1 min-w-[150px] min-h-[48px] px-4 py-2.5 rounded-lg font-bold text-sm flex items-center justify-center gap-2 whitespace-nowrap${primaryFullRow}`}
          >
            {showOpenApp ? (
              <RefreshCw className="w-4 h-4 shrink-0" aria-hidden="true" />
            ) : (
              <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
            )}
            <span>{showOpenApp ? 'تحديث' : 'تحميل APK'}</span>
          </a>
        ) : app.webUrl ? (
          <a
            href={app.webUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="cyber-btn-primary flex-1 min-w-[150px] min-h-[48px] px-4 py-2.5 rounded-lg font-bold text-sm flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{getWebButtonLabel(app)}</span>
          </a>
        ) : (
          <button
            type="button"
            disabled
            aria-disabled="true"
            className="flex-1 min-w-[150px] min-h-[48px] px-4 py-2.5 rounded-lg font-semibold text-sm bg-slate-900/90 text-slate-400 border border-slate-700/80 cursor-not-allowed flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <span>{status === 'loading' ? 'جاري التحقق...' : 'قريباً'}</span>
          </button>
        )}

        {/* An app with BOTH an APK and a live web version gets both
            buttons: the download above and this play button. (The old
            code showed the web button only when there was no APK, so
            Sibaq — which has both — showed no play button at all.) */}
        {hasApk && app.webUrl && (
          <a
            href={app.webUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-1 min-w-[120px] min-h-[48px] px-3 py-2.5 rounded-lg font-semibold text-sm text-sky-200 bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{getWebButtonLabel(app)}</span>
          </a>
        )}

        {showOpenApp && openAppUrl && (
          <a
            href={openAppUrl}
            className="flex-1 min-w-[120px] min-h-[48px] px-3 py-2.5 rounded-lg font-semibold text-sm text-emerald-200 bg-emerald-950/60 border border-emerald-400/40 hover:border-emerald-300 hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>افتح التطبيق</span>
          </a>
        )}

        <button
          type="button"
          onClick={() => onOpenDetails(app.repo)}
          className="flex-1 min-w-[110px] min-h-[48px] px-3 py-2.5 rounded-lg font-semibold text-sm text-sky-200 bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <span>التفاصيل</span>
          <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
        </button>

        <ShareButton
          title={`${app.name} — منصة أبو معاذ`}
          text={buildShareText(app.name)}
          url={buildAppShareUrl(getAppRouteSlug(app.repo))}
          // D1 fix (cycle 3 fix round): NO flex-1 here. The other buttons
          // expand across their line, but Share is the button that wraps
          // alone onto row 2 on 3-button cards (150+110+10=270, +110=390
          // > 341.3 px inner width) and on Sibaq/Android row 3 — with
          // flex-1 it stretched to the full 341 px as a lone orphan.
          // Without flex-1 it keeps its natural width (min-w 110 px),
          // fully visible and tappable, and the row looks like a normal
          // wrapped button, not a stretched banner.
          className="min-w-[110px]"
        />
        </div>

        {/* "افتح التطبيق" is Android-only, so on desktop the button never
            appears — which kept generating false defect reports. State
            that explicitly where the button would be, instead of
            pretending it exists on desktop. Only for apps that declare
            a custom scheme (phone-agent, sadiq, sibaq). */}
        {hasApk &&
          app.androidPackage &&
          app.androidScheme &&
          !isAndroid() && (
            <p className="text-[11px] leading-relaxed text-slate-500">
              زر «افتح التطبيق» يظهر على هواتف أندرويد فقط.
            </p>
          )}
      </div>
    </article>
  );
}
