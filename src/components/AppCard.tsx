import { ArrowLeft, Download, Play } from 'lucide-react';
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
import { verifyDownload } from '../lib/downloadVerify';
import { formatFileSize } from '../services/github';

interface AppCardProps {
  app: AppDefinition;
  releaseState: RepoReleaseState;
  readmeState: RepoReadmeState;
  onOpenDetails: (repo: string) => void;
}

// Cycle 8, (ح4) 334 (backlog 315): the release-meta line jumps one line
// when the release arrives — the loading placeholder is 1 line while the
// loaded meta wraps to 2 lines at narrow card widths. A fixed min-height
// is wrong in BOTH directions (2 lines always leaves a dead line where
// the meta fits on 1; 1 line always jumps where it wraps to 2), so the
// reserve is width-aware via a Tailwind v4 container query: the card is
// a `@container` and the meta line reserves calc(2lh + 4px)
// (36px — a real wrapped 2-line meta, see below) only while the card's
// CONTENT box is narrower than META_LINE_NARROW_CARD_MAX_PX.
//
// Container queries measure the CONTENT box, not the border box
// (fix round, R1): the card's padding (p-5 = 20px each side below sm,
// p-6 = 24px at sm+) sits outside the measured box, so `@max-[430px]`
// fires while the border-box card is narrower than 470px below sm and
// 478px at sm+. The threshold constant is still 430px of content box;
// META_LINE_NARROW_CARD_MAX_PX and metaReservedLines model it in
// border-box terms (card < 430) for the sweep, which is the
// CONSERVATIVE side — the runtime reserve is a superset of the model,
// so the sweep's coverage proof holds a fortiori. The only cost is
// wider dead bands than the border-box model claimed (see below).
//
// Threshold derivation (HarfBuzz, repo fonts, live /api/latest snapshot
// 2026-12-03, script /tmp/sweep315.py): the meta line is 7 atomic items
// (category · tag · date · size) with 8px gaps; the longest loaded meta
// (وكيل الهاتف — cycle 15, 482, re-derived by qa/probe15-metaline.ts
// after the four retired apps left; مساعد المسلم's 308.0/288.0 left
// with it) totals 278.2px @13px and 260.5px @12px. Text column =
// card − 2×card-padding − 48px icon − 14px gap = card − 110 (sm+, p-6)
// or card − 102 (below sm, p-5). So 1 line needs card ≥ 388.2px at sm+
// and ≥ 362.5px below sm; the sweep confirms the flip at viewport 395
// (card 363, 1 line — by 0.5px), 849 (card 388.5, 1 line — by 0.3px)
// and, at lg, 1277 (card 388.3, 1 line — by 0.1px). The
// 430px threshold keeps a ~42px safety margin over the binding 388.2px
// boundary, so a slightly longer tag/date in a future release still
// lands inside the reserved region instead of jumping. Cost, stated
// honestly (corrected in the fix round — the cycle-8 report's
// 423–461 / 909–931 bands used the border-box model, and REVIEW-8's
// R1 «466–525» sub-band is wrong: below 640px the main padding is
// 16px, so the card reaches the 470px content-box boundary at viewport
// 502, not 526): in the narrow bands just above each flip (viewports
// 395–501 below sm, 849–1023 at md, 1277–1920 at lg) the card reserves
// 2 lines for a 1-line meta — one dead line, no jump. At lg the widest
// card is 389px, whose 279px text column fits the 278.2px meta in 1
// line from viewport 1277, so the reserve is dead there too — the old
// «never dead at lg» line died with مساعد المسلم's 308.0px meta. The
// runtime-model sweep in tests/meta-line.test.ts replays these exact
// bands. Exported for tests.
//
// Reserve height (fix round, R2): the old 2lh reserve was 32px, but
// a real wrapped 2-line meta is 16 + 4 + 16 = 36px — the two 16px
// lines plus the 4px `gap-y-1` between them — so loading (32px) →
// loaded 2-line (36px) still jumped 4px at narrow widths (was 20px
// before cycle 8). The reserve is now `calc(2lh + 4px)` = 36px, so a
// 2-line meta lands exactly; a 1-line meta in a reserved card leaves
// one dead line plus 4px. Dropping `gap-y-1` instead would also make
// 2 lines exactly 32px, but it would change the LOADED spacing; the
// calc keeps the loaded rendering untouched and only grows the
// loading placeholder. Note `calc()` needs spaces around `+`, written
// as underscores in the Tailwind arbitrary value.
//
// Cycle 26, item 399 (the «N تنزيل» count on the card): the count
// segment pushed the longest meta to 343.1px @13px / 321.6px @12px
// (فيب كودينغ — measured with the same HarfBuzz setup,
// review/qa26/measure26-399.py; AW's tag is corrected 46.8 → 54.6,
// live v1.0.17 is 7 chars). The binding boundary moved to a 453.1px
// card at sm+ (423.6px below sm); the 430px content-box threshold
// still covers it (cards to 478px at sm+ / 470px below sm), with the
// margin down from ~42px to ~25px at sm+ (~46px below sm) — so the
// 430 threshold is UNCHANGED. But the meta now needs THREE lines
// while the content box is below 266px: viewports 320–324, and
// 1024–1053 — the 3-column breakpoint, where cards shrink to ~304px
// while the meta grew ~65px. A second reserve tier (below) reserves
// 3 lines there: calc(3lh + 8px) = 56px, three 16px lines plus two
// 4px gaps. The top boundary is razor-thin (viewport 1053, content
// box 265.67px, needs 3; viewport 1054, content box exactly 266.0px,
// needs 2), and the tier is EXCLUSIVE like the container query it
// models (`@max-[266px]` compiles to `not (width >= 266px)`, i.e.
// width < 266px — verified in the built CSS): 1054 reserves 2, which
// is exactly what its 2-line meta needs. The old border-box-only
// model (card < 430 → 2) under-covered once the boundary passed 430
// (cards 430–453, viewports 932–978) and had no third tier, so
// metaReservedLines now takes the viewport and models the runtime
// content-box reserve exactly (see below) — the model IS the reserve
// now, not a conservative approximation. Dead bands are re-derived
// by the sweep in tests/meta-line.test.ts: 325–337 (3-line tier,
// needed 2), 456–501 and 979–1023 (2-line tier, needed 1); the old
// lg dead band 1277–1920 is GONE — at lg the meta never fits on 1
// line anymore (widest card 389px, text column 279px < 343.1px), so
// the 2-line reserve is always needed there.
export const META_LINE_NARROW_CARD_MAX_PX = 430;

// Content-box width below which the meta line reserves 3 lines
// (cycle 26, item 399 — see the note above). Exclusive, matching the
// compiled container query (`not (width >= 266px)`).
export const META_LINE_THREE_LINE_MAX_PX = 266;

// Width of the text column next to the 48px app icon (px).
export function metaTextColumnWidth(
  cardWidthPx: number,
  viewportWidthPx: number
): number {
  // Phone (<640, 2-col compact cards): header stacks, meta spans the
  // full content box (p-3). sm+: icon beside the text column as before.
  if (viewportWidthPx < 640) return cardWidthPx - 2 * 12;
  return cardWidthPx - 2 * 24 - 48 - 14;
}

// Lines the meta line must reserve at a card width (px).
//
// Cycle 26, item 399: this used to be a border-box-only model
// (card < 430 → 2), the CONSERVATIVE side of the runtime content-box
// reserve. The count segment moved the binding boundary to 453.1px
// (sm+) — past 430 — so the border-box model under-covered at card
// 430–453 (viewports 932–978) and had no third tier for the 3-line
// bands (viewports 320–324, 1024–1053). It now takes the viewport
// and computes the content box exactly as the container query does
// (card − 2×padding: p-5 below sm, p-6 at sm+); the model IS the
// runtime reserve, so the sweep in tests/meta-line.test.ts proves the
// real reserve, not an approximation.
export function metaReservedLines(
  cardWidthPx: number,
  viewportWidthPx: number
): number {
  // Phone: meta shows tag + size only. It fits 1 line once the card
  // content box reaches 121px (viewport 334); below that it wraps to
  // 2. Reserve exactly that (.meta-reserve in index.css) — no dead
  // line on normal phones (Ali, 2026-12-12: blank gaps in cards).
  if (viewportWidthPx < 640) return cardWidthPx - 2 * 12 < 121 ? 2 : 1;
  const contentBox = cardWidthPx - 2 * 24;
  if (contentBox < META_LINE_THREE_LINE_MAX_PX) return 3;
  if (contentBox < META_LINE_NARROW_CARD_MAX_PX) return 2;
  return 1;
}

// Greedy wrap count of atomic items (each item unbreakable, gapPx
// between consecutive items on a line) in a column of the given width
// — the same model as the measurement sweep.
export function metaLinesForItems(
  itemWidthsPx: number[],
  textColumnWidthPx: number,
  gapPx = 8
): number {
  let lines = 1;
  let cur = 0;
  for (const w of itemWidthsPx) {
    const add = cur === 0 ? w : gapPx + w;
    if (cur + add <= textColumnWidthPx) {
      cur += add;
    } else {
      lines += 1;
      cur = w;
    }
  }
  return lines;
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
  // LAUNCH-ITEM6 — same gate as the detail page: a non-official APK
  // URL is never rendered as a download link (no button, no open-app
  // fallback). An official URL without a hash stays downloadable
  // (unverified), exactly like the detail page.
  const hasDownloadableApk =
    hasApk &&
    release !== null &&
    verifyDownload({
      repo: app.repo,
      tag: release.tagName,
      apkUrl: release.apkUrl,
      apkSha256: release.apkSha256 ?? null,
    }).status !== 'invalid';
  const isNew = hasRelease && release.isNew;

  // "Open the app" button: only on Android, only for apps shipped as Android
  // apps with a downloadable APK. Uses the app's custom URL scheme (which
  // the app must declare); falls back to the APK download when the app is
  // not installed or its installed version predates the scheme.
  // Schemes today (src/data/apps.ts): phone-agent (1/5). Web URLs:
  // abu-jrin-market (1/5). No app has both — cycle 15, item 482
  // (Sibaq, the only app that had both, is retired).
  const showOpenApp =
    isAndroid() && hasDownloadableApk && Boolean(app.androidPackage) && Boolean(app.androidScheme);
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
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            {/* nowrap: the Arabic date used to wrap mid-date onto two lines
                (Muslim Assistant card). It now moves to the next line whole. */}
            <span className="hidden sm:inline whitespace-nowrap">{release.formattedDate}</span>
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
        {release.apkDownloadCount != null &&
        release.apkDownloadCount > 0 ? (
          <>
            <span aria-hidden="true" className="hidden sm:inline">·</span>
            {/* Cycle 26, item 399: the download count on the CARD, where
                the download decision is made — the detail header already
                shows it (long form «N تنزيل لهذا الإصدار»); the card uses
                the short form. Hidden when 0 or null: a bare «0 تنزيل»
                on every card is noise, not signal (AW is live at 0).
                nowrap: the count is one phrase — it moves to the next
                line whole, never «5 / تنزيل». */}
            <span
              className="hidden sm:inline font-mono-tabular text-slate-300 whitespace-nowrap"
              dir="ltr"
            >
              {release.apkDownloadCount.toLocaleString('en-US')} تنزيل
            </span>
          </>
        ) : null}
      </>
    );
  };

  // Description min-height (cycle 6, backlog 294): the loading
  // placeholder is 1 line while the real descriptions are 2–5 lines
  // (measured with the real font against the live READMEs —
  // market/phone-agent 4–5; Sibaq's 5–6 lines left with it in cycle
  // 15, 482), so every card grew vertically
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
        <p className="hidden sm:block text-sm text-slate-400 leading-relaxed min-h-[3lh]">
          جاري جلب الوصف من ملف README...
        </p>
      );
    }

    if (readmeState.status === 'error') {
      return (
        <p className="hidden sm:block text-sm text-amber-200/90 leading-relaxed min-h-[3lh]">
          تعذر جلب ملف README من GitHub.
        </p>
      );
    }

    if (!readmeState.exists || readmeState.status === 'not_found' || !readmeState.readme) {
      return (
        <p className="hidden sm:block text-sm sm:text-[15px] text-sky-300 font-semibold leading-relaxed min-h-[3lh]">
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
      // description line once on load (family-games is the first app in
      // this state — it has a release but no README.md yet, cycle 40).
      return null;
    }

    return (
      <div className="hidden sm:block">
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

  // Cycle 28, backlog 266: NO role="link" on this article — the card
  // wraps links and buttons (title link, download/web/open links,
  // Details/Share buttons, description toggle), and role="link" may
  // not contain interactive content (axe nested-interactive, serious,
  // WCAG 4.1.2 — screen readers announce only one of the nested
  // controls). A bare tabindex="0" container is the documented
  // passing shape. The card stays keyboard-operable via tabIndex +
  // handleCardKeyDown (Enter/Space) below, and the title link keeps
  // its real href to the details route.
  return (
    <article
      onClick={handleCardClick}
      onKeyDown={handleCardKeyDown}
      tabIndex={0}
      aria-label={`عرض تفاصيل ${app.name}`}
      className="@container cyber-card rounded-xl p-3 sm:p-6 flex flex-col justify-start sm:justify-between gap-2 sm:gap-5 cursor-pointer relative overflow-hidden focus-visible:outline-2 focus-visible:outline-sky-400 focus-visible:outline-offset-2"
    >
      <div className="sm:space-y-4">
        <div className="flex items-start justify-center sm:justify-between gap-3">
          <div className="flex flex-col sm:flex-row items-center sm:items-start text-center sm:text-start gap-1.5 sm:gap-3.5 min-w-0 w-full sm:w-auto">
            <AppGeometricIcon iconId={app.iconId} size="md" />
            <div className="min-w-0 space-y-1">
              <div className="flex items-center justify-center sm:justify-start gap-2.5 flex-wrap">
                <h2 className="font-display text-[15px] sm:text-xl font-bold text-white leading-snug">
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

              {/* Cycle 8, (ح4) 334: width-aware meta-line reserve — the
                  card is a @container (see the article class), so below
                  a 430px CONTENT box (card < 470px below sm, < 478px
                  at sm+ — container queries measure the content box,
                  fix round R1) this line reserves 2 lines
                  (calc(2lh + 4px) = 36px, a real wrapped
                  2-line meta: 16+4+16 with gap-y-1, fix round R2)
                  and the loaded meta never pushes the card taller than
                  its loading placeholder; at 430px content-box and up
                  it fits on one line and reserves nothing. See
                  metaReservedLines and the threshold derivation above.
                  Cycle 26, item 399: a second tier reserves 3 lines
                  (calc(3lh + 8px) = 56px) while the content box is
                  below 266px — the count segment pushed the meta to 3
                  lines at viewports 320–324 and 1024–1053. When both
                  tiers match, the narrower (3-line) one must win — the
                  built CSS order decides that; tests/meta-line.test.ts
                  pins the class strings and the sweep pins the bands. */}
              <div className="meta-reserve flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1 text-xs sm:text-[13px] text-slate-400">
                <span className="hidden sm:inline text-slate-300 font-medium">{app.category}</span>
                <span aria-hidden="true" className="hidden sm:inline">·</span>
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
      <div className="pt-2 sm:pt-4 border-t border-sky-400/15 space-y-2">
        <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch gap-2 sm:gap-2.5">
        {hasDownloadableApk && release?.apkUrl ? (
          <a
            href={release.apkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="cyber-btn-primary flex-none sm:flex-1 w-full sm:w-auto min-w-0 sm:min-w-[150px] min-h-[44px] sm:min-h-[48px] px-2 sm:px-4 py-2.5 rounded-lg font-bold text-[13px] sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>تحميل APK</span>
          </a>
        ) : app.webUrl ? (
          <a
            href={app.webUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="cyber-btn-primary flex-none sm:flex-1 w-full sm:w-auto min-w-0 sm:min-w-[150px] min-h-[44px] sm:min-h-[48px] px-2 sm:px-4 py-2.5 rounded-lg font-bold text-[13px] sm:text-sm flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{WEB_BUTTON_SHORT_LABEL}</span>
          </a>
        ) : (
          <button
            type="button"
            disabled
            aria-disabled="true"
            className="flex-none sm:flex-1 w-full sm:w-auto min-w-0 sm:min-w-[150px] min-h-[44px] sm:min-h-[48px] px-2 sm:px-4 py-2.5 rounded-lg font-semibold text-[13px] sm:text-sm bg-slate-900/90 text-slate-400 border border-slate-700/80 cursor-not-allowed flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <span>{status === 'loading' ? 'جاري التحقق...' : 'قريباً'}</span>
          </button>
        )}

        {/* An app with BOTH an APK and a live web version gets both
            buttons: the download above and this play button. (The old
            code showed the web button only when there was no APK, so
            Sibaq — which has both — showed no play button at all.) */}
        {hasDownloadableApk && app.webUrl && (
          <a
            href={app.webUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex-none sm:flex-1 w-full sm:w-auto min-w-0 sm:min-w-[120px] min-h-[44px] sm:min-h-[48px] px-2 sm:px-3 py-2.5 rounded-lg font-semibold text-[13px] sm:text-sm text-sky-200 bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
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
            className="flex-none sm:flex-1 w-full sm:w-auto min-w-0 sm:min-w-[120px] min-h-[44px] sm:min-h-[48px] px-2 sm:px-3 py-2.5 rounded-lg font-semibold text-[13px] sm:text-sm text-emerald-200 bg-emerald-950/60 border border-emerald-400/40 hover:border-emerald-300 hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>افتح التطبيق</span>
          </a>
        )}

        <button
          type="button"
          onClick={() => onOpenDetails(app.repo)}
          className="flex-none sm:flex-1 w-full sm:w-auto min-w-0 sm:min-w-[110px] min-h-[44px] sm:min-h-[48px] px-2 sm:px-3 py-2.5 rounded-lg font-semibold text-[13px] sm:text-sm text-sky-200 bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap"
        >
          <span>التفاصيل</span>
          <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
        </button>

        </div>

        {/* "افتح التطبيق" is Android-only, so on desktop the button never
            appears — which kept generating false defect reports. State
            that explicitly where the button would be, instead of
            pretending it exists on desktop. Only for apps that declare
            a custom scheme (phone-agent, sadiq-al-muslim, sibaq-al-maalumat). */}
        {hasDownloadableApk &&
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
