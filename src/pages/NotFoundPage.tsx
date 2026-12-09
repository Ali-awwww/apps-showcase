// SECFIX-1 FIX-7 — dedicated 404 page for unknown non-app paths.
// Reuses the «التطبيق غير موجود» card pattern from AppDetailPage
// (same shell, same back-home button) — a different heading and text,
// no new visual language.
import { ArrowRight } from 'lucide-react';

export function NotFoundPage({ onBackHome }: { onBackHome: () => void }) {
  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
      <div className="rounded-2xl border border-sky-400/25 bg-[#071127] p-8 sm:p-10 text-center space-y-5">
        <h1 className="font-display text-2xl font-bold text-white">
          الصفحة غير موجودة
        </h1>
        <p className="text-sm sm:text-base text-slate-300">
          تعذر العثور على الصفحة المطلوبة.
        </p>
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
