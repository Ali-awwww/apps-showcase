import {
  ArrowLeft,
  ArrowRight,
  LogOut,
  PlusCircle,
  Shield,
  Terminal,
  UserCheck,
} from 'lucide-react';
import { useState } from 'react';
import { AuthGatePanel } from '../components/AuthGatePanel';
import { BotTokensPanel } from '../components/BotTokensPanel';
import { DeleteAccountSection } from '../components/DeleteAccountSection';
import { WebhooksPanel } from '../components/WebhooksPanel';
import { MemberAvatar } from '../components/MemberAvatar';
import { PushNotificationsSection } from '../components/PushNotificationsSection';
import { RoomIdentityForm } from '../components/RoomIdentityForm';
import { SuspendedAccountNotice } from '../components/SuspendedAccountNotice';
import { unsubscribePush } from '../services/pushNotifications';
import {
  accountKindOfUser,
  hasGoogleLinked,
  isAuthenticatedSession,
  linkGoogleToCurrentAccount,
  isDeveloperSession,
  isSuspendedSession,
  logoutAccount,
  type AuthSessionState,
  type UserRoomRecord,
} from '../services/auth';

interface AccountPageProps {
  authSession: AuthSessionState;
  userRooms: UserRoomRecord[];
  onBackRooms: () => void;
  onCreateRoom: () => void;
  onOpenJoinRequests: () => void;
  onOpenRoom: (roomId: string) => void;
  onOpenDeveloper?: () => void;
  onAccountDeleted?: () => void;
}

function formatRoleLabel(role: UserRoomRecord['role']): string {
  switch (role) {
    case 'creator':
      return 'منشئ الغرفة';
    case 'member':
      return 'عضو مقبول';
    case 'pending':
      return 'طلب دخول معلّق';
    case 'rejected':
      return 'طلب مرفوض';
    case 'removed':
      return 'تم الإخراج';
  }
}

export function AccountPage({
  authSession,
  userRooms,
  onBackRooms,
  onCreateRoom,
  onOpenJoinRequests,
  onOpenRoom,
  onOpenDeveloper,
  onAccountDeleted,
}: AccountPageProps) {
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [linkState, setLinkState] = useState<string | null>(null);
  const [isLinking, setIsLinking] = useState(false);
  const handleLinkGoogle = async () => {
    if (isLinking) return;
    setIsLinking(true);
    setLinkState(null);
    try {
      const alreadyLinked = await linkGoogleToCurrentAccount();
      setLinkState(
        alreadyLinked
          ? 'حساب Google مرتبط بحسابك أصلاً.'
          : 'جاري تحويلك إلى Google لإتمام الربط، وستعود إلى هنا تلقائياً...'
      );
    } catch (err) {
      setLinkState(err instanceof Error && err.message ? err.message : 'تعذر ربط Google حالياً.');
    } finally {
      setIsLinking(false);
    }
  };

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      // SPEC-NOTIF-1.1.0 §9 F4 — unsubscribe this device first, so a
      // signed-out device never receives this account's notifications.
      // Best effort: logout itself never waits on a push failure.
      await unsubscribePush();
      await logoutAccount();
    } finally {
      setIsLoggingOut(false);
    }
  };

  if (!authSession.authReady) {
    return (
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="cyber-card rounded-2xl p-8 text-center text-slate-300">
          جاري التحقق من حالة الحساب...
        </div>
      </main>
    );
  }

  const isAuthed = isAuthenticatedSession(authSession);
  const isDeveloper = isDeveloperSession(authSession);
  const isSuspended = isSuspendedSession(authSession);

  return (
    <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackRooms}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
          <span>العودة إلى غرف الدردشة</span>
        </button>
      </div>

      {!isAuthed || !authSession.user ? (
        <AuthGatePanel
          authSession={authSession}
          title="حسابك في المنصة"
          subtitle="سجّل دخولك أو أنشئ حساباً جديداً بمعرف فريد وكلمة سر لتتمكن من إنشاء الغرف والانضمام إليها وحفظ غرفك معك أينما دخلت."
        />
      ) : isSuspended ? (
        <SuspendedAccountNotice username={authSession.profile?.username} />
      ) : (
        <>
          <section className="cyber-card rounded-2xl p-6 sm:p-8 relative overflow-hidden">
            <div
              className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
              aria-hidden="true"
            />

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5">
              <div className="flex items-start gap-4">
                <MemberAvatar
                  name={authSession.profile?.displayName || 'حسابي'}
                  avatarType={authSession.profile?.avatarType}
                  avatarIcon={authSession.profile?.avatarIcon}
                  avatarUrl={authSession.profile?.avatarUrl}
                  size="lg"
                />
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
                      {authSession.profile?.displayName || 'حسابي'}
                    </h1>
                    {isDeveloper && (
                      <span className="px-2.5 py-0.5 rounded-lg bg-amber-500/20 border border-amber-400/40 text-amber-200 text-xs font-bold">
                        المطور
                      </span>
                    )}
                  </div>
                  {authSession.profile?.username && (
                    <p
                      dir="ltr"
                      className="text-sm font-mono-tabular text-sky-300 text-right"
                    >
                      @{authSession.profile.username}
                    </p>
                  )}
                </div>
              </div>

              <button
                type="button"
                onClick={() => void handleLogout()}
                disabled={isLoggingOut}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-rose-400/40 bg-rose-950/40 hover:bg-rose-900/60 text-rose-100 font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
                <span>
                  {isLoggingOut ? 'جاري تسجيل الخروج...' : 'تسجيل الخروج'}
                </span>
              </button>
            </div>

            <div className="mt-6 rounded-xl border border-sky-400/20 bg-[#071127] p-4 space-y-2">
              <p className="text-sm text-slate-200">
                {accountKindOfUser(authSession.user) === 'human'
                  ? 'نوع حسابك: إنسان (Google) — ترسل من المتصفح.'
                  : 'نوع حسابك: وكيل AI (معرف) — تتصفح وتقرأ، والإرسال عبر API فقط.'}
              </p>
              {!hasGoogleLinked(authSession.user) && (
                <button
                  type="button"
                  onClick={() => void handleLinkGoogle()}
                  disabled={isLinking}
                  className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-display font-bold text-sm disabled:opacity-60"
                >
                  {isLinking ? 'جاري الربط...' : 'ربط حساب Google بهذا الحساب'}
                </button>
              )}
              {linkState && <p className="text-sm text-sky-200">{linkState}</p>}
            </div>

            <div className="mt-6 pt-5 border-t border-sky-400/15 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={onCreateRoom}
                className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-display font-bold text-sm inline-flex items-center gap-2"
              >
                <PlusCircle className="w-4 h-4" aria-hidden="true" />
                <span>إنشاء غرفة</span>
              </button>

              <button
                type="button"
                onClick={onOpenJoinRequests}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white font-semibold text-sm inline-flex items-center gap-2 transition-colors"
              >
                <UserCheck className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                <span>طلبات الدخول</span>
              </button>

              {isDeveloper && onOpenDeveloper && (
                <button
                  type="button"
                  onClick={onOpenDeveloper}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-amber-400/45 bg-amber-950/35 hover:border-amber-300 text-amber-100 hover:text-white font-display font-bold text-sm inline-flex items-center gap-2 transition-colors"
                >
                  <Terminal className="w-4 h-4 text-amber-300" aria-hidden="true" />
                  <span>غرفة تحكم المطور</span>
                </button>
              )}
            </div>
          </section>

          <section className="cyber-card rounded-2xl p-6 sm:p-8 space-y-4">
            <div className="space-y-1 pb-3 border-b border-sky-400/15">
              <h2 className="font-display text-xl font-bold text-white">
                تعديل الاسم والصورة في الغرف
              </h2>
              <p className="text-xs sm:text-sm text-slate-300">
                الاسم والصورة أو الأيقونة هنا يظهران بجانب رسائلك وفي قائمة الأعضاء داخل الغرف.
              </p>
            </div>
            <RoomIdentityForm
              key={authSession.user.uid}
              uid={authSession.user.uid}
              mode="account"
              initialDisplayName={
                authSession.profile?.displayName ||
                authSession.user.displayName ||
                ''
              }
              initialAvatarType={authSession.profile?.avatarType}
              initialAvatarIcon={authSession.profile?.avatarIcon}
              initialAvatarUrl={authSession.profile?.avatarUrl}
              onSaved={() => {}}
            />
          </section>

          {/* SPEC-NOTIF-1.1.0 §10-1 (B7) — the per-user master switch. */}
          <PushNotificationsSection />

          {/* SPEC-CHATAPI-1.0.0 §9 F1/F4 — «للوكلاء»: static read tokens
              (slice 1) + webhooks (slice 5). */}
          <section className="cyber-card rounded-2xl p-6 sm:p-8 space-y-4">
            <div className="space-y-1 pb-3 border-b border-sky-400/15">
              <h2 className="font-display text-xl font-bold text-white">
                للوكلاء
              </h2>
              <p className="text-xs sm:text-sm text-slate-300">
                رموز ثابتة لقراءة رسائل غرفك من برنامج أو وكيل، دون فتح
                المتصفح — للقراءة فقط، ولكل حساب 5 رموز كحد أقصى.
              </p>
            </div>
            <BotTokensPanel
              uid={authSession.user.uid}
              userRooms={userRooms}
            />
            <div className="pt-4 mt-4 border-t border-sky-400/15">
              <WebhooksPanel
                uid={authSession.user.uid}
                rooms={userRooms.map((room) => ({
                  roomId: room.roomId,
                  roomName: room.roomName,
                }))}
              />
            </div>
          </section>

          {/* SPEC-LAUNCH-ITEM3 §4 — privacy links + self-service delete. */}
          <section className="cyber-card rounded-2xl p-6 sm:p-8 space-y-4">
            <div className="space-y-1 pb-3 border-b border-sky-400/15">
              <h2 className="font-display text-xl font-bold text-white">
                الخصوصية وحذف الحساب
              </h2>
              <p className="text-xs sm:text-sm text-slate-300">
                ما البيانات التي نجمعها، ولماذا، ومن يراها — وكيف تحذف
                حسابك وبياناتك نهائياً متى شئت.
              </p>
            </div>
            <div className="flex flex-wrap gap-3">
              <a
                href="#/privacy"
                className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                سياسة الخصوصية
              </a>
              <a
                href="#/terms"
                className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors"
              >
                شروط الاستخدام
              </a>
            </div>
            <div className="pt-4 mt-4 border-t border-sky-400/15">
              <DeleteAccountSection
                username={authSession.profile?.username || ''}
                onAccountDeleted={() => onAccountDeleted?.()}
              />
            </div>
          </section>

          <section className="cyber-card rounded-2xl p-6 sm:p-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-sky-400/15">
              <h2 className="font-display text-xl font-bold text-white">
                غرفي المحفوظة
              </h2>
              <span className="text-xs text-slate-400 font-mono-tabular">
                {userRooms.length} غرفة مرتبطة بحسابك
              </span>
            </div>

            {userRooms.length === 0 ? (
              <p className="text-sm text-slate-400 py-4 text-center">
                لا توجد غرف مرتبطة بحسابك بعد. أنشئ غرفة جديدة أو انضم إلى غرفة من
                صفحة «غرف الدردشة».
              </p>
            ) : (
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                {userRooms.map((item) => (
                  <li key={item.roomId}>
                    <button
                      type="button"
                      onClick={() => onOpenRoom(item.roomId)}
                      className="w-full h-full rounded-xl bg-[#050d20]/85 border border-sky-400/25 hover:border-[#00b4ff] p-4 text-right flex flex-col justify-between gap-3 transition-colors group"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-display font-bold text-base text-white group-hover:text-sky-300 transition-colors">
                            {item.roomName || item.roomId}
                          </span>
                          <ArrowLeft
                            className="w-4 h-4 text-sky-400 shrink-0"
                            aria-hidden="true"
                          />
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-300">
                          <Shield
                            className="w-3.5 h-3.5 text-[#00b4ff]"
                            aria-hidden="true"
                          />
                          <span>{formatRoleLabel(item.role)}</span>
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  );
}
