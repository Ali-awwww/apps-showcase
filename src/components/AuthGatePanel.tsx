import {
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  LogIn,
  ShieldCheck,
  Trash2,
  User,
  UserPlus,
} from 'lucide-react';
import { FormEvent, useState } from 'react';
import {
  AuthOperationError,
  deleteIncompleteAccount,
  DISPLAY_NAME_CONSTRAINTS,
  isOrphanSession,
  loginWithGoogle,
  loginWithUsername,
  PASSWORD_CONSTRAINTS,
  registerAccount,
  SESSION_EXPELLED_MESSAGE,
  USERNAME_CONSTRAINTS,
  validateUsernameInput,
  type AuthSessionState,
  type UserProfileRecord,
} from '../services/auth';

interface AuthGatePanelProps {
  title?: string;
  subtitle?: string;
  initialMode?: 'login' | 'register';
  authSession?: AuthSessionState;
  onSuccess?: (profile: UserProfileRecord) => void;
}

export function AuthGatePanel({
  title = 'تسجيل الدخول أو إنشاء حساب',
  subtitle = 'أدخل المعرف وكلمة السر للوصول إلى غرفك وبياناتك المحفوظة.',
  initialMode = 'login',
  authSession,
  onSuccess,
}: AuthGatePanelProps) {
  const [mode, setMode] = useState<'login' | 'register'>(initialMode);
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [isDeletingIncomplete, setIsDeletingIncomplete] = useState(false);
  const [isRetryingProfile, setIsRetryingProfile] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorDetail, setErrorDetail] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);
  const [providerDisabled, setProviderDisabled] = useState(false);
  const [incompleteAccount, setIncompleteAccount] = useState(false);

  // The code + probe-detail lines clear exactly like the plain message.
  const clearErrorState = () => {
    setErrorMsg(null);
    setErrorCode(null);
    setErrorDetail(null);
  };

  const activeOrphanSession = isOrphanSession(authSession);
  // SPEC-SCR §3.5: while a registration is in flight the account is being
  // created, not incomplete — the orphan alert never shows in that window.
  const showCreatingAccountNotice =
    authSession?.isCreatingAccount === true;
  const showIncompleteAccountAlert =
    (incompleteAccount || activeOrphanSession) && !showCreatingAccountNotice;
  // SPEC-CHATAPI-1.0.0 §9 F6: the profile read failed (network/quota/
  // database) — honest message + retry button ONLY. Never the
  // incomplete message, never a delete or re-register button.
  const showProfileLoadFailedAlert =
    authSession?.isProfileLoadFailed === true &&
    Boolean(authSession?.user) &&
    !showCreatingAccountNotice;
  const handleRetryProfileLoad = () => {
    if (isRetryingProfile) return;
    setIsRetryingProfile(true);
    try {
      authSession?.retryProfileLoad?.();
    } finally {
      // The session callback replaces the alert on success; on a
      // repeated failure the alert stays and the button re-enables.
      window.setTimeout(() => setIsRetryingProfile(false), 1500);
    }
  };
  // SPEC-SCR §1: this session was signed out because the same account
  // signed in on another device/browser.
  const showExpelledNotice = authSession?.isSessionExpelled === true;
  const incompleteAccountMessage =
    (incompleteAccount && errorMsg) ||
    authSession?.profileError ||
    'بيانات هذا الحساب غير مكتملة؛ يوجد حساب مصادقة دون ملف شخصي أو حجز معرف في قاعدة البيانات.';

  const switchMode = (nextMode: 'login' | 'register') => {
    setMode(nextMode);
    clearErrorState();
    setNoticeMsg(null);
    setProviderDisabled(false);
    setIncompleteAccount(false);
  };

  const handleDeleteIncompleteAccount = async () => {
    if (isBusy || isDeletingIncomplete) return;
    setIsDeletingIncomplete(true);
    clearErrorState();
    setNoticeMsg(null);

    try {
      await deleteIncompleteAccount({
        username: username.trim() || undefined,
        password: password || undefined,
      });
      setIncompleteAccount(false);
      setProviderDisabled(false);
      setMode('register');
      setNoticeMsg(
        'تم حذف الحساب غير المكتمل بنجاح. أدخل المعرف واسم العرض وكلمة السر ثم اضغط «إنشاء الحساب» لإعادة التسجيل.'
      );
    } catch (err) {
      if (err instanceof AuthOperationError) {
        setErrorMsg(err.message);
        setErrorCode(err.code ?? null);
        setErrorDetail(err.detail ?? null);
        setProviderDisabled(err.isProviderDisabled);
        setIncompleteAccount(err.isIncompleteAccount);
      } else if (err instanceof Error && err.message) {
        setErrorMsg(err.message);
        setErrorCode(null);
        setErrorDetail(null);
      } else {
        setErrorMsg('تعذر حذف الحساب غير المكتمل حالياً. يرجى المحاولة مرة أخرى.');
        setErrorCode(null);
        setErrorDetail(null);
      }
    } finally {
      setIsDeletingIncomplete(false);
    }
  };

  const handleGoogle = async () => {
    if (isBusy) return;
    setIsBusy(true);
    clearErrorState();
    try {
      // Redirect flow: page navigates to Google and back; completion
      // is handled on return by handleGoogleRedirectResult (App).
      await loginWithGoogle();
      setNoticeMsg('جاري تحويلك إلى Google لإتمام تسجيل الدخول...');
    } catch (err) {
      setErrorMsg(err instanceof Error && err.message ? err.message : 'تعذر تسجيل الدخول بـGoogle حالياً.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isBusy || isDeletingIncomplete) return;

    const validated = validateUsernameInput(username);
    if (!validated.valid) {
      setErrorMsg(validated.error ?? 'المعرف غير صالح.');
      setErrorCode(null);
      setErrorDetail(null);
      setIncompleteAccount(false);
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
        setErrorCode(null);
        setErrorDetail(null);
        setIncompleteAccount(false);
        return;
      }
      if (
        password.length < PASSWORD_CONSTRAINTS.minLength ||
        password.length > PASSWORD_CONSTRAINTS.maxLength
      ) {
        setErrorMsg(
          `كلمة السر يجب أن تكون ${PASSWORD_CONSTRAINTS.minLength} أحرف على الأقل.`
        );
        setErrorCode(null);
        setErrorDetail(null);
        setIncompleteAccount(false);
        return;
      }
    } else if (!password) {
      setErrorMsg('يرجى إدخال كلمة السر.');
      setErrorCode(null);
      setErrorDetail(null);
      setIncompleteAccount(false);
      return;
    }

    setIsBusy(true);
    clearErrorState();
    setNoticeMsg(null);
    setProviderDisabled(false);
    setIncompleteAccount(false);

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
        setErrorCode(err.code ?? null);
        setErrorDetail(err.detail ?? null);
        setProviderDisabled(err.isProviderDisabled);
        setIncompleteAccount(
          err.isIncompleteAccount ||
            err.message.includes('بيانات هذا الحساب غير مكتملة')
        );
      } else if (err instanceof Error && err.message) {
        setErrorMsg(err.message);
        setErrorCode(null);
        setErrorDetail(null);
        setIncompleteAccount(
          err.message.includes('بيانات هذا الحساب غير مكتملة')
        );
      } else {
        setErrorMsg('تعذر إتمام العملية حالياً. يرجى المحاولة مرة أخرى.');
        setErrorCode(null);
        setErrorDetail(null);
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

      {showCreatingAccountNotice && (
        <div
          role="status"
          data-creating-account="true"
          className="rounded-xl p-3.5 bg-sky-950/50 border border-sky-400/45 text-sky-100 text-sm flex items-start gap-2.5"
        >
          <ShieldCheck
            className="w-4 h-4 text-sky-300 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <div className="space-y-1">
            <p className="font-display font-bold">جاري إنشاء الحساب...</p>
            <p className="text-xs text-sky-200/90 leading-relaxed">
              يتم الآن إنشاء ملف حسابك، يرجى الانتظار قليلاً.
            </p>
          </div>
        </div>
      )}

      {showExpelledNotice && (
        <div
          role="alert"
          data-session-expelled="true"
          className="rounded-xl p-3.5 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm flex items-start gap-2.5"
        >
          <AlertTriangle
            className="w-4 h-4 text-rose-300 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p>
            {authSession?.profileError || SESSION_EXPELLED_MESSAGE}
          </p>
        </div>
      )}

      {showProfileLoadFailedAlert && (
        <div
          role="alert"
          data-profile-load-failed-alert="true"
          className="rounded-2xl p-4 sm:p-5 bg-sky-950/60 border-2 border-sky-400/60 text-sky-50 space-y-3"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 text-sky-300 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-1.5 flex-1">
              <p className="font-display text-sm sm:text-base font-extrabold text-sky-200">
                تعذّر تحميل بيانات حسابك حالياً
              </p>
              <p className="text-xs sm:text-sm text-sky-100/95 leading-relaxed">
                {authSession?.profileError ||
                  'تعذّر تحميل بيانات حسابك حالياً. تحقق من الاتصال ثم أعد المحاولة.'}
              </p>
            </div>
          </div>

          <div className="pt-1 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={handleRetryProfileLoad}
              disabled={isRetryingProfile}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-sky-300/70 bg-sky-800/70 hover:bg-sky-700 text-white font-display font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
            >
              <span>
                {isRetryingProfile ? 'جاري إعادة المحاولة...' : 'إعادة المحاولة'}
              </span>
            </button>
          </div>
        </div>
      )}

      {showIncompleteAccountAlert && (
        <div
          role="alert"
          data-incomplete-account-alert="true"
          className="rounded-2xl p-4 sm:p-5 bg-gradient-to-br from-amber-950/75 via-rose-950/55 to-[#071127] border-2 border-amber-400/80 text-amber-50 space-y-3 shadow-[0_0_24px_rgba(245,158,11,0.18)]"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle
              className="w-5 h-5 text-amber-300 shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <div className="space-y-1.5 flex-1">
              <p className="font-display text-sm sm:text-base font-extrabold text-amber-200">
                بيانات هذا الحساب غير مكتملة
              </p>
              <p className="text-xs sm:text-sm text-amber-100/95 leading-relaxed">
                {incompleteAccountMessage}
              </p>
            </div>
          </div>

          <div className="pt-1 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => void handleDeleteIncompleteAccount()}
              disabled={isDeletingIncomplete || isBusy}
              className="min-h-[42px] px-4 py-2 rounded-xl border border-rose-300/70 bg-rose-900/70 hover:bg-rose-800 text-white font-display font-bold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
            >
              <Trash2 className="w-4 h-4" aria-hidden="true" />
              <span>
                {isDeletingIncomplete
                  ? 'جاري حذف الحساب غير المكتمل...'
                  : 'احذف حسابي غير المكتمل وأعد التسجيل'}
              </span>
            </button>
          </div>
        </div>
      )}

      {noticeMsg && (
        <div
          role="status"
          className="rounded-xl p-3.5 bg-emerald-950/50 border border-emerald-400/45 text-emerald-100 text-sm flex items-start gap-2.5"
        >
          <CheckCircle2
            className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5"
            aria-hidden="true"
          />
          <p>{noticeMsg}</p>
        </div>
      )}

      <div className="max-w-md space-y-2">
        <button
          type="button"
          onClick={() => void handleGoogle()}
          disabled={isBusy}
          className="cyber-btn-primary w-full min-h-[48px] px-6 py-2.5 rounded-xl font-display font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 disabled:opacity-60"
        >
          <span>الدخول بحساب Google (للإنسان)</span>
        </button>
        <p className="text-xs text-slate-400 leading-relaxed">
          الإنسان يدخل بـGoogle ويرسل من المتصفح. حساب المعرف لوكلاء AI: يتصفح ويقرأ، وإرساله عبر API فقط.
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
                if (errorMsg) clearErrorState();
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
                if (errorMsg) clearErrorState();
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
                if (errorMsg) clearErrorState();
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

        {errorMsg && !showIncompleteAccountAlert && (
          <div
            role="alert"
            className="rounded-xl p-3.5 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm space-y-1.5"
          >
            <p>{errorMsg}</p>
            {errorCode && (
              <p
                dir="ltr"
                className="text-xs text-rose-200/90 leading-relaxed text-left"
              >
                رمز الخطأ: {errorCode}
              </p>
            )}
            {errorDetail && (
              <p className="text-xs text-rose-200/90 leading-relaxed">
                {errorDetail}
              </p>
            )}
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
          disabled={isBusy || isDeletingIncomplete}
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

      {/* SPEC-LAUNCH-ITEM3 §4: the legal pages from the sign-in screen. */}
      <p className="text-xs text-slate-400 text-center max-w-md leading-relaxed">
        بإنشائك حساباً أو تسجيل دخولك أنت توافق على{' '}
        <a
          href="#/terms"
          className="text-sky-300 hover:text-white underline"
        >
          شروط الاستخدام
        </a>{' '}
        وعلى{' '}
        <a
          href="#/privacy"
          className="text-sky-300 hover:text-white underline"
        >
          سياسة الخصوصية
        </a>
        .
      </p>
    </section>
  );
}
