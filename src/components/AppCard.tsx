import { ArrowLeft, Download, Play, RefreshCw } from 'lucide-react';
import {
  AppDefinition,
  RepoReadmeState,
  RepoReleaseState,
} from '../types/app';
import { getWebButtonLabel } from '../data/apps';
import { AppGeometricIcon } from './AppGeometricIcon';
import { ShareButton } from './ShareButton';
import { buildAppShareUrl, buildShareText } from '../lib/share';
import { buildOpenAppIntentUrl, isAndroid } from '../lib/openApp';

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
            <span>{release.formattedDate}</span>
          </>
        )}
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
      className="cyber-card rounded-xl p-5 sm:p-6 flex flex-col justify-between gap-5 cursor-pointer relative overflow-hidden"
    >
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3.5 min-w-0">
            <AppGeometricIcon iconId={app.iconId} size="md" />
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2.5 flex-wrap">
                <h2 className="font-display text-lg sm:text-xl font-bold text-white leading-snug">
                  <a
                    href={`#/app/${encodeURIComponent(app.repo)}`}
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

      <div className="pt-4 border-t border-sky-400/15 flex flex-col sm:flex-row items-stretch gap-2.5">
        {hasApk && release?.apkUrl ? (
          <a
            href={release.apkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="cyber-btn-primary flex-1 min-h-[48px] px-4 py-2.5 rounded-lg font-bold text-sm flex items-center justify-center gap-2 whitespace-nowrap"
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
            className="cyber-btn-primary flex-1 min-h-[48px] px-4 py-2.5 rounded-lg font-bold text-sm flex items-center justify-center gap-2 whitespace-nowrap"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{getWebButtonLabel(app)}</span>
          </a>
        ) : (
          <button
            type="button"
            disabled
            aria-disabled="true"
            className="flex-1 min-h-[48px] px-4 py-2.5 rounded-lg font-semibold text-sm bg-slate-900/90 text-slate-400 border border-slate-700/80 cursor-not-allowed flex items-center justify-center gap-2 whitespace-nowrap"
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
            className="min-h-[48px] px-4 py-2.5 rounded-lg font-semibold text-sm text-sky-200 bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>{getWebButtonLabel(app)}</span>
          </a>
        )}

        {showOpenApp && openAppUrl && (
          <a
            href={openAppUrl}
            className="min-h-[48px] px-4 py-2.5 rounded-lg font-semibold text-sm text-emerald-200 bg-emerald-950/60 border border-emerald-400/40 hover:border-emerald-300 hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
          >
            <Play className="w-4 h-4 shrink-0" aria-hidden="true" />
            <span>افتح التطبيق</span>
          </a>
        )}

        <button
          type="button"
          onClick={() => onOpenDetails(app.repo)}
          className="min-h-[48px] px-4 py-2.5 rounded-lg font-semibold text-sm text-sky-200 bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] hover:text-white transition-colors flex items-center justify-center gap-2 whitespace-nowrap shrink-0"
        >
          <span>التفاصيل</span>
          <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
        </button>

        <ShareButton
          title={`${app.name} — منصة أبو معاذ`}
          text={buildShareText(app.name)}
          url={buildAppShareUrl(app.repo)}
        />
      </div>
    </article>
  );
}
