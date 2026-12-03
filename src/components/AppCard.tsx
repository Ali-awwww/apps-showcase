import { ArrowLeft, Download, Play, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  AppDefinition,
  RepoReadmeState,
  RepoReleaseState,
} from '../types/app';
import { getAppRouteSlug, WEB_BUTTON_SHORT_LABEL } from '../data/apps';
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
  // Schemes today (src/data/apps.ts): phone-agent, sadiq-al-muslim,
  // sibaq-al-maalumat (3/9). Web URLs: abu-jrin-market, sibaq-al-maalumat
  // (2/9). Only Sibaq has both — cycle 6, item 6.
  const showOpenApp =
    isAndroid() && hasApk && Boolean(app.androidPackage) && Boolean(app.androidScheme);
  // No full-width-download rule anymore (cycle 6): the old 434px rule
  // existed ONLY to keep Share from orphaning alone on row 3 of the
  // 5-button Android row (cycle 5, RESEARCH-4 C3). Share has now left
  // the button row entirely (ghost row below it, backlog 292), so the
  // rule's premise is gone — and keeping it would make things worse:
  // at 360 the Android Sibaq row would become 3 rows ([download]
  // [web, open] [details]) instead of the 2 balanced rows it is now
  // ([download, web] [open, details]). The row model without it
  // (inner width = viewport − 74 below sm, − 98 at sm+; all buttons
  // flex-1 with min-widths 150/120/110 + 10px gaps; web label shortened
  // to WEB_BUTTON_SHORT_LABEL so its natural width, 79.7px, fits every
  // grant): 2-button rows fit one line from 360 up; 3-button rows fit
  // one line at inner ≥ 400 and split [download, web] + [details
  // full-width] below that; 4-button Android rows split [download, web]
  // + [open, details] at inner < 410, [download, web, open] + [details
  // full-width] at inner 410–529, and one line at inner ≥ 530. A lone
  // full-width Details button is the standard flex-wrap outcome there
  // (like the old full-width Download) — not a broken-looking orphan.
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

  // Description min-height (cycle 6, backlog 294): the loading
  // placeholder is 1 line while the real descriptions are 2–6 lines
  // (measured with the real font against the live READMEs — Sibaq 5–6,
  // market/phone-agent/مساعد المسلم 4–5), so every card grew vertically
  // when its README arrived and the grid rows reflowed on every visit.
  // The block now reserves 3 lines (lh = the paragraph's own
  // leading-relaxed line-height, so it tracks the 14px/15px sizes):
  // cards with ≤ 3-line descriptions no longer move at all, longer ones
  // move by 1–3 lines instead of 2–5. Residual: a 2-line description
  // (Vibe at viewport ~480–639) sits in a 3-line box with one dead line.
  //
  // Cycle 7 (QA M4a follow-up b): descriptions longer than 3 lines are
  // now clamped to 3 lines with an «عرض المزيد» toggle — the card
  // settles at exactly the reserved height instead of growing by 1–3
  // lines, and the full text is one tap away (or on the detail page,
  // where it was never clamped). Whether the text actually overflows is
  // measured on the real element (scrollHeight vs clientHeight, after
  // fonts load and on resize), so the toggle only appears when there is
  // genuinely more to show; expanding is a deliberate tap, never a
  // surprise shift. The toggle appears together with the loaded text
  // during the same load settle — the card's height after load is then
  // stable across visits at a given width.
  const [descExpanded, setDescExpanded] = useState(false);
  const [descOverflows, setDescOverflows] = useState(false);
  const descRef = useRef<HTMLParagraphElement | null>(null);

  const summaryForMeasure =
    readmeState.status === 'ready' &&
    readmeState.exists &&
    readmeState.readme
      ? readmeState.readme.shortDescription || readmeState.readme.description
      : null;

  useEffect(() => {
    setDescExpanded(false);
    setDescOverflows(false);
  }, [summaryForMeasure]);

  useEffect(() => {
    if (!summaryForMeasure || descExpanded) {
      return;
    }
    const measure = () => {
      const el = descRef.current;
      if (!el) {
        return;
      }
      setDescOverflows(el.scrollHeight > el.clientHeight + 1);
    };
    measure();
    window.addEventListener('resize', measure);
    // Fonts change the wrap: re-measure once they arrive, or the toggle
    // would be decided on fallback-font metrics.
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    let cancelled = false;
    fonts
      ?.ready.then(() => {
        if (!cancelled) {
          measure();
        }
      })
      .catch(() => {
        // Ignore: the first measurement already ran.
      });
    return () => {
      cancelled = true;
      window.removeEventListener('resize', measure);
    };
  }, [summaryForMeasure, descExpanded]);

  const renderCardDescription = () => {
    if (readmeState.status === 'loading') {
      return (
        <p className="text-sm text-slate-400 leading-relaxed min-h-[3lh]">
          جاري جلب الوصف من ملف README...
        </p>
      );
    }

    if (readmeState.status === 'error') {
      return (
        <p className="text-sm text-amber-200/90 leading-relaxed min-h-[3lh]">
          تعذر جلب ملف README من GitHub.
        </p>
      );
    }

    if (!readmeState.exists || readmeState.status === 'not_found' || !readmeState.readme) {
      return (
        <p className="text-sm sm:text-[15px] text-sky-300 font-semibold leading-relaxed min-h-[3lh]">
          قريباً
        </p>
      );
    }

    const summary = summaryForMeasure;

    if (!summary) {
      // Cycle 7 (backlog 298): no description line at all when there is
      // no summary — printing «غير مذكور في README» as description text
      // contradicted the hide-empty-sections rule the detail page
      // follows. Cost, stated honestly: for a description-less app the
      // card settles from the 3-line loading placeholder to no
      // description line once on load (none of the nine apps is in
      // this state today).
      return null;
    }

    return (
      <div>
        <p
          ref={descRef}
          dir="auto"
          className={`text-sm sm:text-[15px] text-slate-300 leading-relaxed min-h-[3lh] ${
            descExpanded ? '' : 'line-clamp-3'
          }`}
        >
          {summary}
        </p>
        {descOverflows && (
          <button
            type="button"
            onClick={() => setDescExpanded((v) => !v)}
            aria-expanded={descExpanded}
            className="mt-1 min-h-[32px] px-2 py-1 rounded-lg text-sky-300 hover:text-white hover:bg-sky-400/10 text-xs font-semibold transition-colors"
          >
            {descExpanded ? 'عرض أقل' : 'عرض المزيد'}
          </button>
        )}
      </div>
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

      {/* Button row: flex-wrap + flexible buttons. Three buttons
          (download, web, details — four on Android with "افتح التطبيق")
          used to sit in one nowrap row and overflow the card, clipping
          the "التفاصيل" button at the left edge on market + Sibaq cards.
          The row now wraps onto two lines instead of overflowing. Share
          is NOT in this row anymore (cycle 6, backlog 292): as the one
          button without flex-1 it kept wrapping alone onto its own row
          — on 3-button cards at 360, on 4-button cards at viewport
          474–593, and on Sibaq/Android at 604–723 — and no width
          trick fixes it (icon-only still needs 52px against 16px of
          free space at 360; the min-widths are already at their natural
          widths). It lives in its own full-width ghost row below, so it
          can never orphan. See the model in the showOpenApp comment
          above for the new wrap states. */}
      <div className="pt-4 border-t border-sky-400/15 space-y-2">
        <div className="flex flex-wrap items-stretch gap-2.5">
        {hasApk && release?.apkUrl ? (
          <a
            href={release.apkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="cyber-btn-primary flex-1 min-w-[150px] min-h-[48px] px-4 py-2.5 rounded-lg font-bold text-sm flex items-center justify-center gap-2 whitespace-nowrap"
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
            <span>{WEB_BUTTON_SHORT_LABEL}</span>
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
            {/* Short label (see WEB_BUTTON_SHORT_LABEL): the full labels
                overflowed this button's granted width at 360 and at
                viewport 484–537 on Android (cycle 6, backlog 293). */}
            <span>{WEB_BUTTON_SHORT_LABEL}</span>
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

        {/* Share lives here now, not in the button row above (cycle 6,
            backlog 292 — see the row comment). A full-width ghost row:
            it can never wrap alone, and its height is fixed, so it
            never moves the layout. Same share sheet/menu as before. */}
        <ShareButton
          title={`${app.name} — منصة أبو معاذ`}
          text={buildShareText(app.name)}
          url={buildAppShareUrl(getAppRouteSlug(app.repo))}
          variant="ghost"
          className="w-full"
        />
      </div>
    </article>
  );
}
