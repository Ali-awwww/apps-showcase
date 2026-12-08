import { KeyRound, LogIn, ShieldCheck, User, UserPlus } from 'lucide-react';
import { FormEvent, useState } from 'react';
import {
  AuthOperationError,
  DISPLAY_NAME_CONSTRAINTS,
  loginWithUsername,
  PASSWORD_CONSTRAINTS,
  registerAccount,
  USERNAME_CONSTRAINTS,
  validateUsernameInput,
  type UserProfileRecord,
} from '../services/auth';

interface AuthGatePanelProps {
  title?: string;
  subtitle?: string;
  initialMode?: 'login' | 'register';
  onSuccess?: (profile: UserProfileRecord) => void;
}

export function AuthGatePanel({
  title = 'تسجيل الدخول أو إنشاء حساب',
  subtitle = 'أدخل المعرف وكلمة السر للوصول إلى غرفك وبياناتك المحفوظة.',
  initialMode = 'login',
  onSuccess,
}: AuthGatePanelProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [providerDisabled, setProviderDisabled] = useState(false);

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    setErrorMsg(null);
    setProviderDisabled(false);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy) return;

    const validated = validateUsernameInput(username);
    if (!validated.valid) {
      setErrorMsg(validated.error ?? 'المعرف غير صالح.');
      return;
    }

    if (mode === 'register') {
      const trimmedDisplay = displayName.trim();
      if (
        trimmedDisplay.length < DISPLAY_NAME_CONSTRAINTS.minLength ||
        trimmedDisplay.length > DISPLAY_NAME_CONSTRAINTS.maxLength
      ) {
        setErrorMsg(
          `اسم العرض يجب أن يكون بين ${DISPLAY_NAME_CONSTRAINTS.minLength} و${DISPLAY_NAME_CONSTRAINTS.maxLength} حرفاً.`
        );
        return;
      }
      if (
        password.length < PASSWORD_CONSTRAINTS.minLength ||
        password.length > PASSWORD_CONSTRAINTS.maxLength
      ) {
        setErrorMsg(
          `كلمة السر يجب أن تكون ${PASSWORD_CONSTRAINTS.minLength} أحرف على الأقل.`
        );
        return;
      }
    } else if (!password) {
      setErrorMsg('يرجى إدخال كلمة السر.');
      return;
    }

    setIsBusy(true);
    setErrorMsg(null);
    setProviderDisabled(false);

    try {
      const profile =
        mode === 'register'
          ? await registerAccount({
              username: validated.username,
              displayName: displayName.trim(),
              password,
            })
          : await loginWithUsername({
              username: validated.username,
              password,
            });
      onSuccess?.(profile);
    } catch (err) {
      if (err instanceof AuthOperationError) {
        setErrorMsg(err.message);
        setProviderDisabled(err.isProviderDisabled);
      } else if (err instanceof Error && err.message) {
        setErrorMsg(err.message);
      } else {
        setErrorMsg('تعذر إتمام العملية حالياً. يرجى المحاولة مرة أخرى.');
      }
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <section className="cyber-card rounded-2xl p-6 sm:p-8 relative overflow-hidden space-y-6">
      <div
        className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
        aria-hidden="true"
      />

      <div className="space-y-2">
        <div className="inline-flex items-center gap-2 text-xs font-semibold text-sky-300">
          <ShieldCheck className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
          <span>حسابات المنصة</span>
        </div>
        <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
          {title}
        </h2>
        <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
          {subtitle}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-[#050d20] border border-sky-400/20 max-w-md">
        <button
          type="button"
          onClick={() => switchMode('login')}
          className={`min-h-[42px] px-4 py-2 rounded-lg text-sm font-display font-bold transition-colors inline-flex items-center justify-center gap-2 ${
            mode === 'login'
              ? 'bg-[#00b4ff] text-[#030712]'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <LogIn className="w-4 h-4" aria-hidden="true" />
          <span>تسجيل الدخول</span>
        </button>

        <button
          type="button"
          onClick={() => switchMode('register')}
          className={`min-h-[42px] px-4 py-2 rounded-lg text-sm font-display font-bold transition-colors inline-flex items-center justify-center gap-2 ${
            mode === 'register'
              ? 'bg-[#00b4ff] text-[#030712]'
              : 'text-slate-300 hover:text-white'
          }`}
        >
          <UserPlus className="w-4 h-4" aria-hidden="true" />
          <span>إنشاء حساب</span>
        </button>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4 max-w-md" noValidate>
        <div className="space-y-1.5">
          <label
            htmlFor="auth-username-input"
            className="block text-sm font-semibold text-slate-100"
          >
            المعرف (اسم المستخدم) <span className="text-[#00b4ff]">*</span>
          </label>
          <div className="relative">
            <User
              className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="auth-username-input"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => {
                setUsername(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              maxLength={USERNAME_CONSTRAINTS.maxLength}
              placeholder="مثال: ahmad_dev"
              required
              className="w-full min-h-[48px] pr-10 pl-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
            />
          </div>
          {mode === 'register' && (
            <p className="text-xs text-slate-400">
              معرّف فريد دون مسافات (حروف أو أرقام أو _ . -).
            </p>
          )}
        </div>

        {mode === 'register' && (
          <div className="space-y-1.5">
            <label
              htmlFor="auth-displayname-input"
              className="block text-sm font-semibold text-slate-100"
            >
              اسم العرض <span className="text-[#00b4ff]">*</span>
            </label>
            <input
              id="auth-displayname-input"
              type="text"
              autoComplete="name"
              value={displayName}
              onChange={(e) => {
                setDisplayName(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              maxLength={DISPLAY_NAME_CONSTRAINTS.maxLength}
              placeholder="مثال: أحمد العلي"
              required
              className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
            />
          </div>
        )}

        <div className="space-y-1.5">
          <label
            htmlFor="auth-password-input"
            className="block text-sm font-semibold text-slate-100"
          >
            كلمة السر <span className="text-[#00b4ff]">*</span>
          </label>
          <div className="relative">
            <KeyRound
              className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              id="auth-password-input"
              type="password"
              autoComplete={
                mode === 'register' ? 'new-password' : 'current-password'
              }
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (errorMsg) setErrorMsg(null);
              }}
              maxLength={PASSWORD_CONSTRAINTS.maxLength}
              placeholder={
                mode === 'register' ? '6 أحرف على الأقل' : 'أدخل كلمة السر'
              }
              required
              className="w-full min-h-[48px] pr-10 pl-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
            />
          </div>
        </div>

        {errorMsg && (
          <div
            role="alert"
            className="rounded-xl p-3.5 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm space-y-1.5"
          >
            <p>{errorMsg}</p>
            {providerDisabled && (
              <p className="text-xs text-rose-200/90 leading-relaxed">
                للتفعيل: افتح Firebase Console → Authentication → Sign-in method
                → فعّل خيار Email/Password ثم أعد المحاولة.
              </p>
            )}
          </div>
        )}

        <button
          type="submit"
          disabled={isBusy}
          className="cyber-btn-primary w-full min-h-[48px] px-6 py-2.5 rounded-xl font-display font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 disabled:opacity-60"
        >
          {mode === 'register' ? (
            <>
              <UserPlus className="w-4 h-4" aria-hidden="true" />
              <span>{isBusy ? 'جاري إنشاء الحساب...' : 'إنشاء الحساب'}</span>
            </>
          ) : (
            <>
              <LogIn className="w-4 h-4" aria-hidden="true" />
              <span>{isBusy ? 'جاري تسجيل الدخول...' : 'تسجيل الدخول'}</span>
            </>
          )}
        </button>
      </form>
    </section>
  );
}
