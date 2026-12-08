import { Ban, Home, LogOut } from 'lucide-react';
import { useState } from 'react';
import { logoutAccount } from '../services/auth';

interface SuspendedAccountNoticeProps {
  username?: string;
  onBackHome?: () => void;
}

export function SuspendedAccountNotice({
  username,
  onBackHome,
}: SuspendedAccountNoticeProps) {
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await logoutAccount();
    } finally {
      setIsLoggingOut(false);
    }
  };

  return (
    <section
      role="alert"
      className="cyber-card rounded-2xl p-6 sm:p-8 text-center space-y-5 border-rose-400/40"
    >
      <div className="w-14 h-14 rounded-2xl bg-rose-950/60 border border-rose-400/40 flex items-center justify-center mx-auto">
        <Ban className="w-7 h-7 text-rose-400" aria-hidden="true" />
      </div>
      <div className="space-y-2">
        <h1 className="font-display text-2xl font-extrabold text-white">
          تم إيقاف هذا الحساب
        </h1>
        {username && (
          <p dir="ltr" className="text-sm font-mono-tabular text-rose-200">
            @{username}
          </p>
        )}
        <p className="text-sm sm:text-base text-slate-300 max-w-lg mx-auto leading-relaxed">
          تم إيقاف حسابك من قِبل المطور. لا يمكنك إنشاء غرف أو الانضمام إليها أو
          إرسال الرسائل حتى يعيد المطور تفعيل الحساب.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
        <button
          type="button"
          onClick={() => void handleLogout()}
          disabled={isLoggingOut}
          className="min-h-[44px] px-5 py-2.5 rounded-xl border border-rose-400/45 bg-rose-950/50 hover:bg-rose-900/70 text-rose-100 font-semibold text-sm inline-flex items-center gap-2 transition-colors disabled:opacity-60"
        >
          <LogOut className="w-4 h-4" aria-hidden="true" />
          <span>{isLoggingOut ? 'جاري تسجيل الخروج...' : 'تسجيل الخروج'}</span>
        </button>

        {onBackHome && (
          <button
            type="button"
            onClick={onBackHome}
            className="min-h-[44px] px-4 py-2.5 rounded-xl border border-sky-400/30 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white font-semibold text-sm inline-flex items-center gap-2 transition-colors"
          >
            <Home className="w-4 h-4" aria-hidden="true" />
            <span>العودة للرئيسية</span>
          </button>
        )}
      </div>
    </section>
  );
}
