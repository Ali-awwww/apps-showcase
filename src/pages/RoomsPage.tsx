import {
  ArrowLeft,
  LogIn,
  LogOut,
  PlusCircle,
  RefreshCw,
  Search,
  Shield,
  User,
  UserCheck,
  X,
} from 'lucide-react';
import { FormEvent, useCallback, useEffect, useMemo, useState } from 'react';
import { SuspendedAccountNotice } from '../components/SuspendedAccountNotice';
import {
  isAuthenticatedSession,
  isOrphanSession,
  isSuspendedSession,
  type AuthSessionState,
  type UserRoomRecord,
} from '../services/auth';
import {
  filterRoomsByName,
  searchRooms,
  type RoomSearchResult,
} from '../services/rooms';
import { fetchUnreadMentionCounts } from '../services/mentions';
import {
  readResumeState,
  resolveResumeEntry,
  type ResumeState,
} from '../services/resume';

interface RoomsPageProps {
  authSession: AuthSessionState;
  userRooms: UserRoomRecord[];
  onCreateRoom: () => void;
  onOpenRoom: (roomId: string) => void;
  onOpenJoinRequests: () => void;
  onOpenAccount: () => void;
  onLogout: () => Promise<void>;
}

export function RoomsPage({
  authSession,
  userRooms,
  onCreateRoom,
  onOpenRoom,
  onOpenJoinRequests,
  onOpenAccount,
  onLogout,
}: RoomsPageProps) {
  const [rooms, setRooms] = useState<RoomSearchResult[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  // SPEC-SCR §3: the last room, validated against the synced entries —
  // a pending/removed/gone room never produces a dead link.
  const [resumeEntry, setResumeEntry] = useState<ResumeState | null>(null);
  useEffect(() => {
    const uid = authSession.user?.uid;
    if (!uid) {
      setResumeEntry(null);
      return;
    }
    setResumeEntry(resolveResumeEntry(readResumeState(uid), userRooms));
  }, [authSession.user?.uid, userRooms]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  // SPEC-CHATAPI-1.0.0 §9 F3: unread-mention counts per room («@» badge).
  const [mentionCounts, setMentionCounts] = useState<Map<string, number>>(
    new Map()
  );

  const isAuthed = isAuthenticatedSession(authSession);
  const isOrphan = isOrphanSession(authSession);
  const isSuspended = isSuspendedSession(authSession);

  const loadRooms = useCallback(async () => {
    setIsLoading(true);
    setErrorMsg(null);
    try {
      const list = await searchRooms('');
      setRooms(list);
    } catch {
      setErrorMsg('تعذر تحميل قائمة الغرف حالياً. تحقق من الاتصال وأعد المحاولة.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  // SPEC-CHATAPI-1.0.0 §9 F3: unread mentions per saved room. A failed
  // count never blocks the list — the badge just stays hidden.
  useEffect(() => {
    const uid = authSession.user?.uid;
    if (!uid || userRooms.length === 0) {
      setMentionCounts(new Map());
      return;
    }
    let cancelled = false;
    fetchUnreadMentionCounts(
      uid,
      userRooms.map((r) => ({
        roomId: r.roomId,
        roomCode: r.roomCode,
        lastReadAt: r.lastReadAt ?? null,
      }))
    )
      .then((counts) => {
        if (!cancelled) setMentionCounts(counts);
      })
      .catch(() => {
        if (!cancelled) setMentionCounts(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [authSession.user?.uid, userRooms]);

  // A room already listed under «غرفي» never repeats in the public list.
  const myRoomIds = useMemo(
    () => new Set(isAuthed ? userRooms.map((r) => r.roomId) : []),
    [isAuthed, userRooms]
  );
  const filteredRooms = useMemo(
    () =>
      filterRoomsByName(rooms, searchQuery).filter(
        (room) => !myRoomIds.has(room.id)
      ),
    [rooms, searchQuery, myRoomIds]
  );

  const handleSearchSubmit = (e: FormEvent) => {
    e.preventDefault();
    void loadRooms();
  };

  const handleLogoutClick = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setIsLoggingOut(false);
    }
  };

  if (isSuspended) {
    return (
      <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
        <SuspendedAccountNotice username={authSession.profile?.username} />
      </main>
    );
  }

  return (
    <main className="w-full max-w-5xl mx-auto px-3 sm:px-6 lg:px-8 py-4 sm:py-6 space-y-4">
      <section className="cyber-card rounded-2xl p-4 sm:p-6 relative overflow-hidden">
        <div
          className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
          aria-hidden="true"
        />

        {authSession.authReady && (
          <div className="mb-5 pb-4 border-b border-sky-400/15 flex flex-wrap items-center justify-between gap-3">
            {isAuthed ? (
              <>
                <div className="flex flex-wrap items-center gap-2 text-sm text-slate-200">
                  <User className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                  <span>
                    أهلاً،{' '}
                    <strong className="text-white">
                      {authSession.profile?.displayName || 'مستخدم'}
                    </strong>
                  </span>
                  {authSession.profile?.username && (
                    <span dir="ltr" className="text-xs font-mono-tabular text-sky-300">
                      @{authSession.profile.username}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={onOpenAccount}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-sky-400/35 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white text-xs sm:text-sm font-semibold transition-colors"
                  >
                    حسابي وغرفي
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleLogoutClick()}
                    disabled={isLoggingOut}
                    className="min-h-[38px] px-3.5 py-1.5 rounded-xl border border-rose-400/35 bg-rose-950/35 hover:bg-rose-900/55 text-rose-100 text-xs sm:text-sm font-semibold inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                  >
                    <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>تسجيل الخروج</span>
                  </button>
                </div>
              </>
            ) : isOrphan ? (
              <>
                <p className="text-xs sm:text-sm text-amber-200 font-semibold">
                  بيانات هذا الحساب غير مكتملة؛ يرجى إصلاح الحساب أو حذفه وإعادة التسجيل.
                </p>
                <button
                  type="button"
                  onClick={onOpenAccount}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl border border-amber-400/70 bg-amber-950/55 hover:border-amber-300 text-amber-100 hover:text-white text-xs sm:text-sm font-display font-bold inline-flex items-center gap-2 transition-colors"
                >
                  <span>إدارة الحساب غير المكتمل</span>
                </button>
              </>
            ) : authSession.isProfileLoadFailed === true && authSession.user ? (
              <>
                <p className="text-xs sm:text-sm text-sky-200 font-semibold">
                  تعذّر تحميل بيانات حسابك حالياً. تحقق من الاتصال ثم أعد المحاولة.
                </p>
                <button
                  type="button"
                  onClick={() => authSession.retryProfileLoad?.()}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl border border-sky-400/70 bg-sky-950/55 hover:border-sky-300 text-sky-100 hover:text-white text-xs sm:text-sm font-display font-bold inline-flex items-center gap-2 transition-colors"
                >
                  <span>إعادة المحاولة</span>
                </button>
              </>
            ) : (
              <>
                <p className="text-xs sm:text-sm text-slate-300">
                  البحث عن الغرف متاح للجميع؛ يلزم تسجيل الدخول لإنشاء غرفة أو
                  الانضمام إليها.
                </p>
                <button
                  type="button"
                  onClick={onOpenAccount}
                  className="min-h-[38px] px-4 py-1.5 rounded-xl border border-sky-400/45 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white text-xs sm:text-sm font-display font-bold inline-flex items-center gap-2 transition-colors"
                >
                  <LogIn className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                  <span>تسجيل الدخول / إنشاء حساب</span>
                </button>
              </>
            )}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-5">
          <div className="space-y-2 max-w-2xl">
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
              غرف الدردشة
            </h1>
            <p className="text-sm sm:text-base text-slate-300 leading-relaxed">
              ابحث عن غرفة بالاسم ثم أدخل رمزها للدخول مباشرة، أو أرسل طلب
              انضمام إن لم يكن لديك الرمز — أو أنشئ غرفة جديدة.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={onOpenJoinRequests}
              className="min-h-[48px] px-4 py-2.5 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white font-display font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap"
            >
              <UserCheck className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
              <span>طلبات الدخول</span>
            </button>

            <button
              type="button"
              onClick={onCreateRoom}
              className="cyber-btn-primary min-h-[48px] px-5 py-2.5 rounded-xl font-display font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2 whitespace-nowrap"
            >
              <PlusCircle className="w-5 h-5" aria-hidden="true" />
              <span>إنشاء غرفة</span>
            </button>
          </div>
        </div>

        <form
          onSubmit={handleSearchSubmit}
          className="mt-6 flex flex-col sm:flex-row gap-3"
        >
          <div className="relative flex-1">
            <Search
              className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <label htmlFor="rooms-search-input" className="sr-only">
              ابحث عن غرفة بالاسم
            </label>
            <input
              id="rooms-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="ابحث عن غرفة بالاسم..."
              className="w-full min-h-[48px] pr-10 pl-10 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                aria-label="مسح البحث"
                className="absolute left-2 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg flex items-center justify-center text-slate-400 hover:text-white transition-colors"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            )}
          </div>

          <button
            type="submit"
            disabled={isLoading}
            className="min-h-[48px] px-5 py-2.5 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white font-semibold text-sm inline-flex items-center justify-center gap-2 transition-colors whitespace-nowrap shrink-0 disabled:opacity-60"
          >
            <RefreshCw
              className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>بحث</span>
          </button>
        </form>
      </section>

      {/* SPEC-SCR §3: one card, one room, one action — the last room the
          user was in, with its draft hinted when one waits. */}
      {isAuthed && resumeEntry && (
        <section
          aria-label="متابعة من حيث توقفت"
          className="cyber-card rounded-2xl p-4 sm:p-5 space-y-2"
        >
          <h2 className="font-display text-lg font-bold text-white">
            متابعة من حيث توقفت
          </h2>
          <p className="text-sm text-slate-300">
            آخر غرفة كنت فيها: «{resumeEntry.roomName || 'غرفة'}»
            {resumeEntry.draft ? ' — لديك مسودة لم تُرسل بعد.' : ''}
          </p>
          <button
            type="button"
            onClick={() => onOpenRoom(resumeEntry.roomId)}
            className="cyber-btn-primary min-h-[48px] px-6 py-2.5 rounded-xl font-display font-bold text-sm sm:text-base inline-flex items-center justify-center gap-2"
          >
            <span>متابعة في «{resumeEntry.roomName || 'غرفة'}»</span>
          </button>
        </section>
      )}

      {isAuthed && userRooms.length > 0 && (
        <section
          aria-label="غرفي المحفوظة"
          className="cyber-card rounded-2xl p-4 sm:p-5 space-y-3"
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-sky-400/15">
            <h2 className="font-display text-lg font-bold text-white">غرفي</h2>
            <span className="text-xs text-slate-400 font-mono-tabular">
              {userRooms.length} غرفة مرتبطة بحسابك
            </span>
          </div>

          <div className="grid grid-cols-1 gap-2.5">
            {userRooms.map((item) => {
              const unreadMentions = mentionCounts.get(item.roomId) ?? 0;
              return (
              <button
                key={item.roomId}
                type="button"
                onClick={() => onOpenRoom(item.roomId)}
                className="w-full rounded-xl bg-[#050d20]/85 border border-sky-400/25 hover:border-[#00b4ff] p-4 text-right flex items-center justify-between gap-3 transition-colors group"
              >
                <div className="space-y-1 min-w-0">
                  <p className="font-display font-bold text-sm sm:text-base text-white group-hover:text-sky-300 truncate flex items-center gap-2">
                    <span className="truncate">{item.roomName || item.roomId}</span>
                    {unreadMentions > 0 && (
                      <span
                        className="shrink-0 inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md bg-amber-500/20 border border-amber-400/50 text-amber-200 text-xs font-bold"
                        title="ذُكرت في هذه الغرفة — افتحها للانتقال لأول ذكر"
                      >
                        @ {unreadMentions}
                      </span>
                    )}
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-300">
                    <Shield className="w-3.5 h-3.5 text-[#00b4ff]" aria-hidden="true" />
                    <span>
                      {item.role === 'creator'
                        ? 'منشئ الغرفة'
                        : item.role === 'member'
                          ? 'عضو'
                          : item.role === 'pending'
                            ? 'بانتظار الموافقة'
                            : item.role === 'rejected'
                              ? 'مرفوض'
                              : 'مُخرَج'}
                    </span>
                  </div>
                </div>
                <ArrowLeft
                  className="w-4 h-4 text-sky-400 shrink-0"
                  aria-hidden="true"
                />
              </button>
              );
            })}
          </div>
        </section>
      )}

      {isLoading && rooms.length === 0 ? (
        <section className="cyber-card rounded-2xl p-8 text-center text-slate-300">
          جاري تحميل غرف الدردشة...
        </section>
      ) : errorMsg ? (
        <section className="cyber-card rounded-2xl p-8 text-center space-y-4">
          <p className="text-rose-200 text-sm sm:text-base">{errorMsg}</p>
          <button
            type="button"
            onClick={() => void loadRooms()}
            className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm"
          >
            إعادة المحاولة
          </button>
        </section>
      ) : rooms.length === 0 ? (
        <section className="cyber-card rounded-2xl p-8 text-center space-y-4">
          <p className="text-slate-200 font-semibold text-base">
            لا توجد غرف متاحة حالياً
          </p>
          <p className="text-sm text-slate-400">
            يمكنك إنشاء أول غرفة دردشة الآن ومشاركتها مع الآخرين.
          </p>
          <button
            type="button"
            onClick={onCreateRoom}
            className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm inline-flex items-center gap-2"
          >
            <PlusCircle className="w-4 h-4" aria-hidden="true" />
            <span>إنشاء غرفة</span>
          </button>
        </section>
      ) : filteredRooms.length === 0 && searchQuery.trim() === '' ? null : filteredRooms.length === 0 ? (
        <section className="cyber-card rounded-2xl p-6 text-center space-y-4">
          <p className="text-slate-200 font-semibold text-base">
            لا توجد غرف مطابقة للاسم «{searchQuery.trim()}»
          </p>
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="min-h-[44px] px-5 py-2 rounded-xl border border-sky-400/35 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white font-semibold text-sm transition-colors"
          >
            عرض جميع الغرف
          </button>
        </section>
      ) : (
        <section aria-label="نتائج الغرف" className="space-y-3">
          <h2 className="font-display text-lg font-bold text-white px-1">غرف أخرى</h2>
          <div className="grid grid-cols-1 gap-3">
          {filteredRooms.map((room) => (
            <button
              key={room.id}
              type="button"
              onClick={() => onOpenRoom(room.id)}
              className="cyber-card w-full rounded-2xl p-4 sm:p-5 text-right flex flex-col justify-between gap-3 group cursor-pointer"
            >
              <div className="space-y-2">
                <h2 className="font-display text-lg sm:text-xl font-bold text-white group-hover:text-sky-300 transition-colors">
                  {room.name}
                </h2>
                {room.description && (
                  <p className="text-sm text-slate-300 leading-relaxed line-clamp-3">
                    {room.description}
                  </p>
                )}
              </div>

              <div className="flex items-center justify-end gap-1.5 text-xs sm:text-sm font-semibold text-sky-300 group-hover:text-[#00b4ff] transition-colors pt-2 border-t border-sky-400/10">
                <span>دخول الغرفة</span>
                <ArrowLeft className="w-4 h-4" aria-hidden="true" />
              </div>
            </button>
          ))}
          </div>
        </section>
      )}
    </main>
  );
}

