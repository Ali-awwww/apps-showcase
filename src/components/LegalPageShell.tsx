// SPEC-LAUNCH-ITEM3 §4 — shared shell for the legal pages (privacy +
// terms), so the two pages share one layout instead of duplicating it.
import { ArrowRight } from 'lucide-react';
import type { ReactNode } from 'react';

interface LegalPageShellProps {
  title: string;
  updated: string;
  intro: string;
  children: ReactNode;
  onBackHome: () => void;
}

export function LegalPageShell({
  title,
  updated,
  intro,
  children,
  onBackHome,
}: LegalPageShellProps) {
  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackHome}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
          <span>العودة إلى الرئيسية</span>
        </button>
      </div>

      <article className="cyber-card rounded-2xl p-6 sm:p-8 relative overflow-hidden">
        <div
          className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
          aria-hidden="true"
        />
        <header className="space-y-2 pb-5 border-b border-sky-400/15">
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
            {title}
          </h1>
          <p className="text-xs text-slate-400">آخر تحديث: {updated}</p>
          <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
            {intro}
          </p>
        </header>
        <div className="pt-2 space-y-7">{children}</div>
      </article>
    </main>
  );
}

export function LegalSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-2.5">
      <h2 className="font-display text-lg sm:text-xl font-bold text-white">
        {title}
      </h2>
      <div className="text-sm sm:text-base text-slate-300 leading-relaxed space-y-2.5">
        {children}
      </div>
    </section>
  );
}

export function LegalList({ items }: { items: string[] }) {
  return (
    <ul className="list-disc pr-5 space-y-1.5">
      {items.map((item) => (
        <li key={item}>{item}</li>
      ))}
    </ul>
  );
}
