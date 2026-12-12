import { AlertTriangle, RotateCw, Search, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AppCard } from '../components/AppCard';
import { ShareButton } from '../components/ShareButton';
import { buildPlatformShareUrl, buildShareText } from '../lib/share';
import { APPS_CATALOG, FILTER_CATEGORIES } from '../data/apps';
import {
  formatSearchResultCount,
  matchesAppSearch,
  rankAppSearch,
} from '../lib/appSearch';
import {
  HOME_SORT_MODES,
  sortHomeApps,
  type HomeSortMode,
  type SortableApp,
} from '../lib/appSort';
import { FilterCategory, ReadmesMap, ReleasesMap } from '../types/app';

// Last-known release dates, cached in localStorage after each successful
// load. The grid is sorted by release date, but the dates are unknown
// while loading — so the loading grid used to render in catalog order and
// then jump to date order, in a different arrangement on every reload.
// Sorting the loading grid by the cached dates makes its order match the
// final order whenever nothing was re-released since the last visit
// (the common case, including every QA reload). First visit ever (no
// cache) still renders in catalog order while loading.
const ORDER_CACHE_KEY = 'muadh-app-order-v1';

function readCachedOrder(): Record<string, number> {
  try {
    const raw = localStorage.getItem(ORDER_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, number> = {};
    for (const [repo, ms] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof ms === 'number' && Number.isFinite(ms)) out[repo] = ms;
    }
    return out;
  } catch {
    return {};
  }
}

interface HomePageProps {
  releases: ReleasesMap;
  readmes: ReadmesMap;
  isAnyLoading: boolean;
  hasAnyError: boolean;
  errorBannerMessage: string | null;
  onRetry: () => void;
  onOpenDetails: (repo: string) => void;
}

export function HomePage({
  releases,
  readmes,
  isAnyLoading,
  hasAnyError,
  errorBannerMessage,
  onRetry,
  onOpenDetails,
}: HomePageProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedCategory, setSelectedCategory] =
    useState<FilterCategory>('الكل');
  // Cycle 8, (ح4) 333: user-chosen sort, newest-first by default (the
  // old hard-coded order). See src/lib/appSort.ts.
  const [sortMode, setSortMode] = useState<HomeSortMode>('newest');
  const cachedOrderRef = useRef<Record<string, number> | null>(null);
  if (cachedOrderRef.current === null) {
    cachedOrderRef.current = readCachedOrder();
  }

  // Remember the fresh release dates after every load, so the next
  // visit's loading grid can already sort in final order (see above).
  useEffect(() => {
    if (isAnyLoading) return;
    try {
      const map: Record<string, number> = {};
      for (const app of APPS_CATALOG) {
        const state = releases[app.repo];
        if (state?.status === 'ready') {
          const ms = Date.parse(state.release?.publishedAt ?? '');
          if (Number.isFinite(ms)) map[app.repo] = ms;
        }
      }
      if (Object.keys(map).length > 0) {
        localStorage.setItem(ORDER_CACHE_KEY, JSON.stringify(map));
        cachedOrderRef.current = map;
      }
    } catch {
      // LocalStorage unavailable (private mode, etc.) — the grid just
      // falls back to catalog order while loading. Nothing breaks.
    }
  }, [isAnyLoading, releases]);

  const filteredApps = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();

    const filtered = APPS_CATALOG.filter((app) => {
      const matchesCategory =
        selectedCategory === 'الكل' || app.category === selectedCategory;

      if (!matchesCategory) {
        return false;
      }

      if (!query) {
        return true;
      }

      // Cycle 7 (backlog 261): also matches the release tag and the
      // changelog body, so «1.5.10» or a word from the notes finds the
      // app. See src/lib/appSearch.ts.
      return matchesAppSearch(
        app,
        readmes[app.repo]?.readme ?? null,
        releases[app.repo]?.release ?? null,
        query
      );
    });

    // Sort by latest release first. The sort runs during loading too,
    // using the cached dates from the last visit when the live dates
    // have not arrived yet — so the loading order matches the final
    // order instead of jumping after load. Apps with a published
    // release come first (newest first); apps with no release yet
    // («قريباً») or a failed fetch keep their catalog order at the end,
    // so nothing disappears or breaks the page. The «جديد» badge logic
    // is untouched. Cycle 8, (ح4) 333: the mode is user-chosen now
    // (newest / name / size) — see src/lib/appSort.ts. The newest
    // comparator below is the old hard-coded order, kept as the
    // default; name/size compare through the same helper.
    const publishedMs = (repo: string): number | null => {
      const state = releases[repo];
      if (state?.status === 'ready') {
        const ms = Date.parse(state.release?.publishedAt ?? '');
        if (Number.isFinite(ms)) return ms;
      }
      // Loading (or failed) — fall back to the last-known date so the
      // card stays where it will land once the data arrives.
      return cachedOrderRef.current?.[repo] ?? null;
    };
    const sortable: SortableApp[] = filtered.map((app) => ({
      app,
      publishedMs: publishedMs(app.repo),
      apkSizeBytes:
        releases[app.repo]?.status === 'ready'
          ? (releases[app.repo]?.release?.apkSizeBytes ?? null)
          : null,
      // Cycle 9, (ح5) 400: «الأكثر تنزيلاً» — the count rides the
      // same release payload as the size (ServerLatestApp.
      // apkDownloadCount); unknown while loading, like the size.
      apkDownloadCount:
        releases[app.repo]?.status === 'ready'
          ? (releases[app.repo]?.release?.apkDownloadCount ?? null)
          : null,
    }));
    const sorted = sortHomeApps(sortable, sortMode).map((entry) => entry.app);
    // Cycle 9, (ح5) 406: when searching, relevance outranks the sort
    // mode — a name match first, then tag/body, then description
    // (rankAppSearch). Stable within each rank, so the chosen sort
    // mode still orders apps of equal relevance.
    if (query) {
      sorted.sort(
        (a, b) =>
          rankAppSearch(
            a,
            readmes[a.repo]?.readme ?? null,
            releases[a.repo]?.release ?? null,
            query
          ) -
          rankAppSearch(
            b,
            readmes[b.repo]?.readme ?? null,
            releases[b.repo]?.release ?? null,
            query
          )
      );
    }
    return sorted;
  }, [searchQuery, selectedCategory, sortMode, readmes, releases, isAnyLoading]);

  const releasedCount = useMemo(() => {
    return APPS_CATALOG.filter(
      (app) => releases[app.repo]?.status === 'ready'
    ).length;
  }, [releases]);

  const resetFilters = () => {
    setSearchQuery('');
    setSelectedCategory('الكل');
    setSortMode('newest');
  };

  return (
    <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4 sm:pt-12 pb-8 space-y-5 sm:space-y-8">
      <section className="relative rounded-2xl border border-sky-400/25 bg-[#060f24]/90 p-4 sm:p-10 overflow-hidden">
        <div
          className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
          aria-hidden="true"
        />

        <div className="max-w-3xl space-y-3 sm:space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-sky-300 font-medium">
            <span>المطور: أبو معاذ</span>
            <span aria-hidden="true">·</span>
            {/* Plain body font, NOT font-mono-tabular: JetBrains Mono has
                no Arabic glyphs, so the Arabic words rendered as empty
                boxes (tofu). The count + word are one template string so
                the space after the number cannot be lost ("9تطبيقات"). */}
            <span>{`${APPS_CATALOG.length} تطبيقات`}</span>
            {/* The count element is always rendered: while loading it
                shows a same-width placeholder ("… إصدار متاح") instead
                of being hidden, so the line never jumps when the data
                arrives (layout shift). The aria-live region is a STABLE
                wrapper around both states (cycle 5, REVIEW-4 N1): it
                used to sit on the placeholder span itself, which is
                replaced when the data arrives — so the final count was
                never announced and the placeholder itself could be
                announced as noise. Now the placeholder is aria-hidden
                and only the real count is announced.
                Cycle 6 (R17 header-stats jump): the placeholder is NOT
                exactly the same width as the final text — measured with
                the real font (IBM Plex Sans Arabic 500, HarfBuzz-shaped):
                "… إصدار متاح" is 62.4px vs "9 إصدار متاح" 59.4px at
                12px, and 72.8px vs 69.3px at 14px — so the row narrowed
                by ~3px when the data arrived. The min-width below pins
                the span to the wider (placeholder) width in both states,
                so the row is byte-identical in width before and after
                load. The row itself fits on one line in both states at
                360 (223.9px vs 280px of content, same in the Noto Naskh
                fallback font), so this pin — not a wrap change — is the
                whole fix. */}
            <span aria-hidden="true">·</span>
            <span
              aria-live="polite"
              className="inline-block min-w-[63px] sm:min-w-[73px]"
            >
              {isAnyLoading ? (
                <span aria-hidden="true">… إصدار متاح</span>
              ) : (
                `${releasedCount} إصدار متاح`
              )}
            </span>
          </div>

          <h1 className="font-display text-xl sm:text-4xl lg:text-[42px] font-extrabold text-white leading-tight [text-wrap:balance]">
            منصة عرض تطبيقات المطور أبو معاذ
          </h1>

          <p className="text-[13px] sm:text-base text-slate-300 leading-relaxed max-w-2xl">
            المستودع المباشر لتحميل أحدث إصدارات APK لتطبيقات المطور أبو معاذ،
            مع تحديث فوري لرقم الإصدار وتاريخ النشر وملاحظات التغيير وتفاصيل
            ملفات README مباشرة من GitHub.
          </p>

          <div className="pt-1 flex flex-wrap items-center gap-2.5">
            <ShareButton
              title="منصة أبو معاذ"
              text={buildShareText()}
              url={buildPlatformShareUrl()}
              label="شارك المنصة"
            />
            {/* Launch item 8: plain hash link — the hashchange handler
                routes '#/tutorials' to the tutorials page, so no new
                prop is needed here. */}
            <a
              href="#/tutorials"
              className="min-h-[44px] px-4 py-2 rounded-lg bg-[#081530] border border-sky-400/35 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              شروحات التطبيقات
            </a>
          </div>
        </div>
      </section>

      <section aria-label="البحث والتصفية" className="space-y-3 sm:space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center gap-4">
          <div className="relative flex-1">
            <label htmlFor="app-search" className="sr-only">
              ابحث عن تطبيق بالاسم أو الوصف
            </label>
            <Search
              className="w-5 h-5 text-sky-300/80 absolute right-4 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="app-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث عن تطبيق بالاسم أو الوصف أو المزايا..."
              className="w-full min-h-[48px] pr-12 pl-12 py-3 rounded-xl bg-[#071127] border border-sky-400/25 text-white placeholder:text-slate-400 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none transition-colors"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="مسح البحث"
                className="absolute left-2 top-1/2 -translate-y-1/2 min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-300 hover:text-white rounded-lg"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          {/* Cycle 27, backlog 265: these are TOGGLE BUTTONS, not
              tabs — deliberately. The old markup carried tab roles
              (tab + tablist, with a selected state) with no
              arrow-key navigation and no tabpanel anywhere: the
              WAI-ARIA tabs pattern (APG) REQUIRES a tabpanel per
              tab plus Left/Right/Home/End and roving tabindex.
              This control filters the app grid in the next section
              — it switches no panel — so tab semantics were
              dishonest. Toggle buttons with a pressed state are
              the honest pattern: natively keyboard-operable (Tab
              + Space/Enter), no JS key handling, and no RTL
              arrow-direction problem (the page is Arabic RTL). Do
              NOT restore tab roles here unless a real tabpanel is
              added with them. */}
          <div
            role="group"
            aria-label="تصفية حسب التصنيف"
            className="flex items-center gap-1.5 p-1.5 bg-[#071127] border border-sky-400/20 rounded-xl overflow-x-auto"
          >
            {FILTER_CATEGORIES.map((category) => {
              const isActive = selectedCategory === category;
              return (
                <button
                  key={category}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setSelectedCategory(category)}
                  className={`min-h-[44px] px-3 sm:px-4 py-2 rounded-lg text-sm font-semibold transition-colors whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-[#00b4ff] text-[#030712] shadow-[0_0_16px_-4px_rgba(0,180,255,0.65)]'
                      : 'text-slate-300 hover:text-white hover:bg-[#0d1c3d]'
                  }`}
                >
                  {category}
                </button>
              );
            })}
          </div>

          {/* Cycle 8, (ح4) 333: sort control (F-Droid-style). Newest
              first is the default — the old hard-coded order. Name and
              size sort the same filtered list; «الأكثر تنزيلاً» (cycle
              9, (ح5) 400) sorts by the download counts (ح4) 335
              collects — still noisy while counts are 2–20, see the
              note in appSort.ts. */}
          <div className="flex items-center gap-2 shrink-0">
            <label
              htmlFor="home-sort"
              className="text-sm text-slate-300 font-semibold whitespace-nowrap"
            >
              ترتيب:
            </label>
            <select
              id="home-sort"
              value={sortMode}
              onChange={(e) =>
                setSortMode(e.target.value as HomeSortMode)
              }
              aria-label="ترتيب التطبيقات"
              className="min-h-[44px] px-3 py-2 rounded-xl bg-[#071127] border border-sky-400/20 text-sm font-semibold text-sky-200 focus:border-[#00b4ff] focus:outline-none transition-colors"
            >
              {HOME_SORT_MODES.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {mode.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Reserved row (cycle 7, QA M4a follow-up c): the loading banner
            used to unmount when the data arrived and the grid jumped up
            ~64px once per visit. This wrapper is always rendered with a
            min-height equal to the banner's own height, so the grid
            never moves: 66px while the banner wraps to two lines and
            46px once it fits on one line.
            Cycle 11, geometry re-derived honestly (the 455px breakpoint
            was wrong): the banner text «جاري جلب أحدث الإصدارات وملفات
            README مباشرة من GitHub...» (text-sm, 14px) measures
            362.5px in IBM Plex Sans Arabic 400 — the site's primary
            webfont, re-measured in this cycle with HarfBuzz-shaped
            PIL/raqm (Arabic runs in the arabic subset + Latin runs in
            the latin subset: 191.1 + 55.0 + 61.1 + 55.3 = 362.5px
            exactly) — but 385.1px in Noto Sans Arabic, the Android
            system fallback while the webfont loads (361.0px in Noto
            Naskh Arabic). Non-text width is 92px: main px-4 (32) +
            banner px-4 (32) + icon w-4 (16) + gap-3 (12). So at the
            old 455px breakpoint the inner width was 455 − 92 = 363px:
            a 0.5px margin in the webfont — and MINUS 22.1px in the
            fallback font, i.e. the banner ALREADY wrapped at 455px
            whenever the webfont had not loaded, while min-height had
            already switched to 46px: a 66→46px drop on load. The
            switch now sits at 500px: inner width 408px, margin
            45.5px in the webfont and 22.9px in the fallback — ≥20px
            in every font the page actually renders in. Below 500px
            the 66px reservation covers the wrapped two-line banner
            (24 py + 2 borders + 2×20px lines); at 500px+ the banner
            is one line (46px) in both fonts, and the error banner
            (44px button) and the count line (20px) still fit the
            46px budget. No visual check at 360/390/455px exists
            locally (no rendering browser) — the parent verifies the
            row visually after publishing.
            Cycle 10, backlog 459: the «N نتيجة» line (cycle 7,
            backlog 261) now renders in EVERY loaded state — including
            no search and category «الكل» — so the row is never blank
            after loading. Before 459 it rendered only with a search
            or a filter active, leaving 66px of pure blank (+ the
            main's space-y-8) on a 360px phone. The min-height
            reservation stays: the grid still never jumps.
            Cycle 8, (ح4) 330: the ERROR banner lives in this row too
            now (it used to render below it and shove the grid down
            whenever a fetch failed). It is a COMPACT single line —
            icon + truncated message + retry button, 44px tall, so it
            fits the same 46px budget (66px below 500px) and the row
            never changes height between loading / error / results /
            empty. The full message survives in the title attribute;
            the retry button is the same action as before. */}
        <div className="min-h-[66px] min-[500px]:min-h-[46px] flex items-center">
          {isAnyLoading ? (
            <div
              role="status"
              aria-live="polite"
              className="w-full flex items-center gap-3 px-4 py-3 rounded-xl bg-[#07132c] border border-sky-400/25 text-sm text-sky-200"
            >
              <RotateCw
                className="w-4 h-4 text-[#00b4ff] animate-spin shrink-0"
                aria-hidden="true"
              />
              <span>جاري جلب أحدث الإصدارات وملفات README مباشرة من GitHub...</span>
            </div>
          ) : hasAnyError ? (
            <div
              role="alert"
              className="w-full flex items-center gap-3 px-4 rounded-xl bg-amber-950/40 border border-amber-400/40 text-amber-100"
            >
              <AlertTriangle
                className="w-4 h-4 text-amber-300 shrink-0"
                aria-hidden="true"
              />
              <p
                className="text-sm truncate min-w-0 flex-1"
                title={
                  errorBannerMessage ??
                  'تعذّر جلب بعض البيانات من GitHub.'
                }
              >
                {errorBannerMessage ||
                  'تعذّر جلب بعض البيانات من GitHub.'}
              </p>
              <button
                type="button"
                onClick={onRetry}
                className="min-h-[44px] px-4 py-2 rounded-lg bg-amber-400 text-slate-950 font-bold text-sm hover:bg-amber-300 transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
              >
                <RotateCw className="w-4 h-4" aria-hidden="true" />
                <span>إعادة المحاولة</span>
              </button>
            </div>
          ) : (
            // Cycle 10, backlog 459: the count line renders in EVERY
            // loaded state — including no search and category «الكل» —
            // so this row is never blank after loading (it was 66px of
            // pure blank on a 360px phone, plus the main's space-y-8).
            // The min-height reservation above stays: the grid still
            // never jumps when the loading banner unmounts.
            <p
              role="status"
              aria-live="polite"
              className="text-sm text-slate-400"
            >
              {formatSearchResultCount(filteredApps.length)}
              {selectedCategory !== 'الكل' ? ` في تصنيف «${selectedCategory}»` : ''}
            </p>
          )}
        </div>
      </section>

      <section aria-label="قائمة التطبيقات">
        {filteredApps.length > 0 ? (
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-6">
            {filteredApps.map((app) => (
              <AppCard
                key={app.repo}
                app={app}
                releaseState={
                  releases[app.repo] ?? {
                    status: 'loading',
                    release: null,
                    errorReason: null,
                    errorMessage: null,
                  }
                }
                readmeState={
                  readmes[app.repo] ?? {
                    status: 'loading',
                    exists: false,
                    readme: null,
                    errorReason: null,
                    errorMessage: null,
                  }
                }
                onOpenDetails={onOpenDetails}
              />
            ))}
          </div>
        ) : (
          <div className="rounded-2xl border border-sky-400/20 bg-[#071127]/90 p-10 text-center space-y-4">
            <p className="font-display text-lg font-bold text-white">
              لا توجد تطبيقات مطابقة لبحثك
            </p>
            <p className="text-sm text-slate-400">
              جرّب تغيير كلمات البحث أو اختيار تصنيف آخر.
            </p>
            <button
              type="button"
              onClick={resetFilters}
              className="min-h-[44px] px-5 py-2.5 rounded-lg bg-[#081530] border border-sky-400/40 text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-semibold transition-colors"
            >
              عرض جميع التطبيقات
            </button>
          </div>
        )}
      </section>
    </main>
  );
}
