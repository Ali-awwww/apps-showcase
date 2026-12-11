// Launch item 8 — «الشروحات» (SPEC-LAUNCH-ITEM8.md).
// One short tutorial per app: what it does and how to start, step by
// step — derived at runtime from the app's real README (see
// src/lib/tutorials.ts), never invented. When a README has no start
// steps — or no README exists at all — the page says so plainly
// instead of filling the gap with made-up steps.
import { AlertTriangle, ArrowLeft, ArrowRight, RotateCw } from 'lucide-react';
import { useMemo } from 'react';
import { AppGeometricIcon } from '../components/AppGeometricIcon';
import { MarkdownContent } from '../components/MarkdownContent';
import { APPS_CATALOG, getAppRouteSlug } from '../data/apps';
import { buildTutorialSections } from '../lib/tutorials';
import { ReadmesMap } from '../types/app';

interface TutorialsPageProps {
  readmes: ReadmesMap;
  isAnyLoading: boolean;
  hasAnyError: boolean;
  errorBannerMessage: string | null;
  onRetry: () => void;
  onOpenDetails: (repo: string) => void;
  onBackHome: () => void;
}

export function TutorialsPage({
  readmes,
  isAnyLoading,
  hasAnyError,
  errorBannerMessage,
  onRetry,
  onOpenDetails,
  onBackHome,
}: TutorialsPageProps) {
  const sections = useMemo(
    () => buildTutorialSections(APPS_CATALOG, readmes),
    [readmes]
  );

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-6 sm:pt-10 pb-8 space-y-8">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-2">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
            الشروحات
          </h1>
          <p className="text-sm sm:text-base text-slate-300">
            شرح قصير لكل تطبيق: ما يفعله وكيف تبدأ به خطوة خطوة — من ملف
            README الخاص بكل تطبيق على GitHub.
          </p>
        </div>

        <button
          type="button"
          onClick={onBackHome}
          className="min-h-[44px] px-4 py-2 rounded-lg bg-[#071127] border border-sky-400/25 hover:border-[#00b4ff] text-sky-200 hover:text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors self-start sm:self-auto shrink-0"
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
          <span>كل التطبيقات</span>
        </button>
      </div>

      {isAnyLoading && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center gap-3 px-4 py-3 rounded-xl bg-[#07132c] border border-sky-400/25 text-sm text-sky-200"
        >
          <RotateCw
            className="w-4 h-4 text-[#00b4ff] animate-spin shrink-0"
            aria-hidden="true"
          />
          <span>جاري جلب الشروحات من GitHub...</span>
        </div>
      )}

      {hasAnyError && (
        <div
          role="alert"
          className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 px-5 py-4 rounded-xl bg-amber-950/40 border border-amber-400/40 text-amber-100"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 text-amber-300 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <p className="text-sm">
              {errorBannerMessage ||
                'تعذر جلب بعض الشروحات من GitHub بسبب خطأ في الشبكة أو حد الطلبات.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onRetry}
            className="min-h-[44px] px-5 py-2.5 rounded-lg bg-amber-400 text-slate-950 font-bold text-sm hover:bg-amber-300 inline-flex items-center justify-center gap-2 shrink-0"
          >
            <RotateCw className="w-4 h-4" aria-hidden="true" />
            <span>إعادة المحاولة</span>
          </button>
        </div>
      )}

      {!isAnyLoading && (
        <div className="space-y-6">
          {sections.map((section) => (
            <article
              key={section.app.repo}
              className="cyber-card rounded-2xl p-6 space-y-5"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-4">
                  <AppGeometricIcon iconId={section.app.iconId} size="md" />
                  <div className="space-y-1">
                    <h2 className="font-display text-xl font-bold text-white">
                      <a
                        href={`#/app/${encodeURIComponent(getAppRouteSlug(section.app.repo))}`}
                        onClick={(e) => {
                          e.preventDefault();
                          onOpenDetails(section.app.repo);
                        }}
                        className="hover:text-sky-300 transition-colors"
                      >
                        {section.app.name}
                      </a>
                    </h2>
                    <p className="text-xs sm:text-sm text-slate-400">
                      {section.app.category}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => onOpenDetails(section.app.repo)}
                  className="min-h-[48px] px-4 py-2.5 rounded-xl font-semibold text-sm text-sky-200 bg-[#081530] border border-sky-400/30 hover:border-[#00b4ff] hover:text-white transition-colors inline-flex items-center justify-center gap-2 whitespace-nowrap self-start sm:self-auto shrink-0"
                >
                  <span>التفاصيل</span>
                  <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
                </button>
              </div>

              {section.description && (
                <div className="pt-4 border-t border-sky-400/15 space-y-2">
                  <h3 className="font-display text-sm font-bold text-sky-200">
                    ما يفعله
                  </h3>
                  <p className="text-sm sm:text-[15px] text-slate-300 leading-relaxed">
                    {section.description}
                  </p>
                </div>
              )}

              {section.features.length > 0 && (
                <div className="space-y-2">
                  <h3 className="font-display text-sm font-bold text-sky-200">
                    أبرز ما يقدمه
                  </h3>
                  <ul className="space-y-1.5 pr-5 list-disc text-slate-300 text-sm sm:text-[15px] leading-relaxed">
                    {section.features.map((feature, idx) => (
                      <li key={idx} className="break-words">
                        {feature}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {section.stepsMarkdown ? (
                <div className="space-y-2">
                  <h3 className="font-display text-sm font-bold text-sky-200">
                    كيف تبدأ
                  </h3>
                  <MarkdownContent content={section.stepsMarkdown} />
                </div>
              ) : (
                <div className="rounded-xl bg-[#051026] border border-sky-400/20 px-4 py-3 text-sm text-slate-300 leading-relaxed">
                  {section.gap === 'no-readme'
                    ? 'لا يوجد ملف README لهذا التطبيق بعد، فلا شرح موثق له هنا.'
                    : 'لا توجد خطوات بداية موثقة في README هذا التطبيق بعد — هذا كل ما هو مؤكد عنه.'}
                </div>
              )}
            </article>
          ))}
        </div>
      )}
    </main>
  );
}
