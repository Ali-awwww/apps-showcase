import {
  ArrowRight,
  Check,
  Clock,
  History,
  Plus,
  PlusCircle,
  UserCheck,
  UserMinus,
  UserPlus,
  Users,
  X,
} from 'lucide-react';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { AuthGatePanel } from '../components/AuthGatePanel';
import { MemberAvatar } from '../components/MemberAvatar';
import { SuspendedAccountNotice } from '../components/SuspendedAccountNotice';
import {
  isAuthenticatedSession,
  isSuspendedSession,
  type AuthSessionState,
  type UserRoomRecord,
} from '../services/auth';
import {
  addMemberByCreator,
  approveJoinRequest,
  getCreatorRoomsFromStorage,
  getRoomPublicInfo,
  mergeCreatorSessions,
  MESSAGE_CONSTRAINTS,
  rejectJoinRequest,
  removeMember,
  subscribeCreatorRoomState,
  updateMemberRank,
  type JoinRequestWithDecision,
  type MemberHistoryRecord,
  type RoomMemberRecord,
} from '../services/rooms';

function formatTime(date: Date | null): string {
  if (!date) return 'الآن';
  try {
    return new Intl.DateTimeFormat('ar-SA', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

interface JoinRequestsPageProps {
  authSession: AuthSessionState;
  userRooms: UserRoomRecord[];
  initialRoomId?: string | null;
  onBackRooms: () => void;
  onCreateRoom: () => void;
  onOpenRoomAsCreator: (roomId: string) => void;
}

export function JoinRequestsPage({
  authSession,
  userRooms,
  initialRoomId,
  onBackRooms,
  onCreateRoom,
  onOpenRoomAsCreator,
}: JoinRequestsPageProps) {
  const creatorRooms = useMemo(
    () => mergeCreatorSessions(userRooms, getCreatorRoomsFromStorage()),
    [userRooms]
  );

  const [selectedRoomId, setSelectedRoomId] = useState<string>(() => {
    if (initialRoomId && creatorRooms.some((r) => r.roomId === initialRoomId)) {
      return initialRoomId;
    }
    return creatorRooms[0]?.roomId ?? '';
  });

  useEffect(() => {
    if (
      initialRoomId &&
      creatorRooms.some((r) => r.roomId === initialRoomId)
    ) {
      setSelectedRoomId(initialRoomId);
      return;
    }
    if (!selectedRoomId && creatorRooms.length > 0) {
      setSelectedRoomId(creatorRooms[0].roomId);
    } else if (
      selectedRoomId &&
      creatorRooms.length > 0 &&
      !creatorRooms.some((r) => r.roomId === selectedRoomId)
    ) {
      setSelectedRoomId(creatorRooms[0].roomId);
    } else if (creatorRooms.length === 0 && selectedRoomId) {
      setSelectedRoomId('');
    }
  }, [creatorRooms, initialRoomId, selectedRoomId]);

  const selectedRoom = useMemo(
    () => creatorRooms.find((r) => r.roomId === selectedRoomId) ?? null,
    [creatorRooms, selectedRoomId]
  );

  const [ranks, setRanks] = useState<string[]>(() => selectedRoom?.ranks ?? []);
  const [requests, setRequests] = useState<JoinRequestWithDecision[]>([]);
  const [members, setMembers] = useState<RoomMemberRecord[]>([]);
  const [history, setHistory] = useState<MemberHistoryRecord[]>([]);
  const [isLoading, setIsLoading] = useState(Boolean(selectedRoom));
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const [approvalRanks, setApprovalRanks] = useState<Record<string, string>>({});
  const [newMemberName, setNewMemberName] = useState('');
  const [newMemberRank, setNewMemberRank] = useState('');

  useEffect(() => {
    if (!selectedRoom) {
      setIsLoading(false);
      return;
    }

    setRanks(selectedRoom.ranks);
    setNewMemberRank(
      selectedRoom.ranks[selectedRoom.ranks.length - 1] ?? ''
    );
    setIsLoading(true);
    setActionError(null);

    let active = true;
    void getRoomPublicInfo(selectedRoom.roomId)
      .then((info) => {
        if (active && info && info.ranks.length > 0) {
          setRanks(info.ranks);
          setNewMemberRank((prev) =>
            info.ranks.includes(prev) ? prev : info.ranks[info.ranks.length - 1]
          );
        }
      })
      .catch(() => {
        // Fallback to cached ranks in session.
      });

    const unsub = subscribeCreatorRoomState(
      selectedRoom.roomId,
      selectedRoom.code,
      (state) => {
        if (!active) return;
        setRequests(state.requests);
        setMembers(state.members);
        setHistory(state.history);
        setIsLoading(false);
      },
      () => {
        if (!active) return;
        setIsLoading(false);
        setActionError('تعذر تحميل طلبات الدخول حالياً.');
      }
    );

    return () => {
      active = false;
      unsub();
    };
  }, [selectedRoom]);

  const pendingRequests = useMemo(
    () => requests.filter((item) => item.decision === null),
    [requests]
  );

  const resolvedRequests = useMemo(
    () => requests.filter((item) => item.decision !== null),
    [requests]
  );

  const activeMembers = useMemo(
    () => members.filter((m) => m.status === 'approved'),
    [members]
  );

  const removedMembers = useMemo(
    () => members.filter((m) => m.status === 'removed'),
    [members]
  );

  const handleApprove = async (item: JoinRequestWithDecision) => {
    if (!selectedRoom || busyKey) return;
    setBusyKey(`req:${item.request.id}`);
    setActionError(null);
    try {
      const chosenRank =
        approvalRanks[item.request.id] ?? item.request.requestedRank;
      await approveJoinRequest(
        selectedRoom.roomId,
        selectedRoom.code,
        selectedRoom.creatorToken,
        item.request,
        chosenRank
      );
    } catch {
      setActionError('تعذر تنفيذ الموافقة على الطلب.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleReject = async (item: JoinRequestWithDecision) => {
    if (!selectedRoom || busyKey) return;
    setBusyKey(`req:${item.request.id}`);
    setActionError(null);
    try {
      await rejectJoinRequest(
        selectedRoom.roomId,
        selectedRoom.code,
        selectedRoom.creatorToken,
        item.request
      );
    } catch {
      setActionError('تعذر تنفيذ رفض الطلب.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleChangeMemberRank = async (
    member: RoomMemberRecord,
    nextRank: string
  ) => {
    if (!selectedRoom || busyKey || nextRank === member.rank) return;
    setBusyKey(`member:${member.id}`);
    setActionError(null);
    try {
      await updateMemberRank(
        selectedRoom.roomId,
        selectedRoom.code,
        selectedRoom.creatorToken,
        member,
        nextRank
      );
    } catch {
      setActionError('تعذر تحديث رتبة العضو.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRemoveMember = async (member: RoomMemberRecord) => {
    if (!selectedRoom || busyKey) return;
    setBusyKey(`member:${member.id}`);
    setActionError(null);
    try {
      await removeMember(
        selectedRoom.roomId,
        selectedRoom.code,
        selectedRoom.creatorToken,
        member
      );
    } catch {
      setActionError('تعذر إخراج العضو من الغرفة.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddMember = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedRoom || busyKey) return;
    const trimmed = newMemberName.trim();
    if (!trimmed) {
      setActionError('يرجى إدخال اسم العضو.');
      return;
    }
    setBusyKey('add_member');
    setActionError(null);
    try {
      const rank = ranks.includes(newMemberRank)
        ? newMemberRank
        : ranks[ranks.length - 1] ?? 'عضو';
      await addMemberByCreator(
        selectedRoom.roomId,
        selectedRoom.code,
        selectedRoom.creatorToken,
        trimmed,
        rank
      );
      setNewMemberName('');
    } catch {
      setActionError('تعذر إضافة العضو.');
    } finally {
      setBusyKey(null);
    }
  };

  if (!authSession.authReady) {
    return (
      <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="cyber-card rounded-2xl p-8 text-center text-slate-300">
          جاري التحقق من الحساب...
        </div>
      </main>
    );
  }

  if (!isAuthenticatedSession(authSession)) {
    return (
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-6">
        <div>
          <button
            type="button"
            onClick={onBackRooms}
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>العودة إلى غرف الدردشة</span>
          </button>
        </div>

        <AuthGatePanel
          authSession={authSession}
          title="تسجيل الدخول لإدارة طلبات الدخول"
          subtitle="سجّل دخولك لعرض الغرف التي أنشأتها والموافقة على طلبات الانضمام وإدارة الأعضاء."
        />
      </main>
    );
  }

  if (isSuspendedSession(authSession)) {
    return (
      <main className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-6">
        <div>
          <button
            type="button"
            onClick={onBackRooms}
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>العودة إلى غرف الدردشة</span>
          </button>
        </div>

        <SuspendedAccountNotice username={authSession.profile?.username} />
      </main>
    );
  }

  return (
    <main className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBackRooms}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
          <span>العودة إلى غرف الدردشة</span>
        </button>

        {selectedRoom && (
          <button
            type="button"
            onClick={() => onOpenRoomAsCreator(selectedRoom.roomId)}
            className="cyber-btn-primary min-h-[44px] px-4 py-2 rounded-xl font-display font-bold text-sm inline-flex items-center gap-2"
          >
            <span>الدخول إلى الغرفة</span>
          </button>
        )}
      </div>

      <section className="cyber-card rounded-2xl p-6 sm:p-8 relative overflow-hidden space-y-5">
        <div
          className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
          aria-hidden="true"
        />

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div className="space-y-1.5">
            <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
              طلبات الدخول
            </h1>
            <p className="text-sm sm:text-base text-slate-300">
              راجع طلبات الانضمام لغرفك ووافق عليها أو ارفضها، وأدر الأعضاء
              ورتبهم مع حفظ السجل الكامل.
            </p>
          </div>

          {creatorRooms.length > 0 && (
            <div className="min-w-[220px]">
              <label
                htmlFor="creator-room-select"
                className="block text-xs text-slate-400 mb-1"
              >
                الغرفة
              </label>
              <select
                id="creator-room-select"
                value={selectedRoomId}
                onChange={(e) => setSelectedRoomId(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-xl bg-[#050d20] border border-sky-400/35 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
              >
                {creatorRooms.map((room) => (
                  <option key={room.roomId} value={room.roomId}>
                    {room.roomName}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </section>

      {!selectedRoom ? (
        <section className="cyber-card rounded-2xl p-8 text-center space-y-4">
          <p className="text-slate-200 font-semibold text-base">
            لم تنشئ أي غرفة بحسابك بعد
          </p>
          <p className="text-sm text-slate-400">
            عند إنشاء غرفة جديدة ستظهر طلبات الدخول وقائمة الأعضاء هنا تلقائياً
            في كل أجهزتك.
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
      ) : (
        <>
          {actionError && (
            <div
              role="alert"
              className="rounded-xl p-3.5 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
            >
              {actionError}
            </div>
          )}

          {/* Pending Join Requests */}
          <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-sky-400/15">
              <div className="flex items-center gap-2 font-display font-bold text-lg text-white">
                <Clock className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
                <h2>الطلبات المعلّقة</h2>
              </div>
              <span className="text-xs text-slate-400 font-mono-tabular">
                {pendingRequests.length} طلب بانتظار القرار
              </span>
            </div>

            {isLoading ? (
              <p className="text-sm text-slate-300 py-4 text-center">
                جاري تحميل الطلبات...
              </p>
            ) : pendingRequests.length === 0 ? (
              <p className="text-sm text-slate-400 py-4 text-center">
                لا توجد طلبات دخول معلّقة حالياً.
              </p>
            ) : (
              <ul className="space-y-3">
                {pendingRequests.map((item) => {
                  const chosenRank =
                    approvalRanks[item.request.id] ?? item.request.requestedRank;
                  const isBusy = busyKey === `req:${item.request.id}`;
                  return (
                    <li
                      key={item.request.id}
                      className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4"
                    >
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <MemberAvatar
                            name={item.request.name}
                            avatarType={item.request.avatarType}
                            avatarIcon={item.request.avatarIcon}
                            avatarUrl={item.request.avatarUrl}
                            size="sm"
                          />
                          <span className="font-display font-bold text-base text-white">
                            {item.request.name}
                          </span>
                          <span className="text-slate-500" aria-hidden="true">·</span>
                          <span className="text-xs text-sky-300 font-semibold">
                            الرتبة المطلوبة: {item.request.requestedRank}
                          </span>
                        </div>
                        <p className="text-xs text-slate-400 font-mono-tabular">
                          {formatTime(item.request.createdAt)}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label={`رتبة الموافقة لـ ${item.request.name}`}
                          value={chosenRank}
                          onChange={(e) =>
                            setApprovalRanks((prev) => ({
                              ...prev,
                              [item.request.id]: e.target.value,
                            }))
                          }
                          disabled={isBusy}
                          className="min-h-[42px] px-3 py-1.5 rounded-xl bg-[#071127] border border-sky-400/30 text-white text-xs sm:text-sm focus:border-[#00b4ff] focus:outline-none"
                        >
                          {ranks.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>

                        <button
                          type="button"
                          onClick={() => void handleApprove(item)}
                          disabled={isBusy}
                          className="cyber-btn-primary min-h-[42px] px-4 py-2 rounded-xl font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 disabled:opacity-60"
                        >
                          <Check className="w-4 h-4" aria-hidden="true" />
                          <span>موافقة</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => void handleReject(item)}
                          disabled={isBusy}
                          className="min-h-[42px] px-4 py-2 rounded-xl border border-rose-400/40 bg-rose-950/40 hover:bg-rose-900/60 text-rose-100 font-bold text-xs sm:text-sm inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                        >
                          <X className="w-4 h-4" aria-hidden="true" />
                          <span>رفض</span>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {/* Active Members & Ranks */}
          <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-sky-400/15">
              <div className="flex items-center gap-2 font-display font-bold text-lg text-white">
                <Users className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
                <h2>قائمة الأعضاء ورتبهم</h2>
              </div>
              <span className="text-xs text-slate-400 font-mono-tabular">
                {activeMembers.length} عضو نشط
              </span>
            </div>

            <form
              onSubmit={handleAddMember}
              className="grid grid-cols-1 sm:grid-cols-5 gap-2.5"
            >
              <label htmlFor="add-member-name" className="sr-only">
                إضافة عضو جديد
              </label>
              <input
                id="add-member-name"
                type="text"
                value={newMemberName}
                onChange={(e) => setNewMemberName(e.target.value)}
                maxLength={MESSAGE_CONSTRAINTS.senderNameMaxLength}
                placeholder="أضف عضواً مسموحاً بالاسم..."
                className="sm:col-span-2 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none"
              />
              <label htmlFor="add-member-rank" className="sr-only">
                رتبة العضو الجديد
              </label>
              <select
                id="add-member-rank"
                value={ranks.includes(newMemberRank) ? newMemberRank : ranks[ranks.length - 1] ?? ''}
                onChange={(e) => setNewMemberRank(e.target.value)}
                className="sm:col-span-2 min-h-[44px] px-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
              >
                {ranks.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={busyKey === 'add_member'}
                className="sm:col-span-1 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-100 hover:text-white font-semibold text-sm inline-flex items-center justify-center gap-1.5 disabled:opacity-60"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>إضافة</span>
              </button>
            </form>

            {activeMembers.length === 0 ? (
              <p className="text-sm text-slate-400 text-center py-3">
                لا يوجد أعضاء نشطون حالياً.
              </p>
            ) : (
              <ul className="space-y-2.5">
                {activeMembers.map((member) => {
                  const isBusy = busyKey === `member:${member.id}`;
                  return (
                    <li
                      key={member.id}
                      className="rounded-xl bg-[#050d20]/85 border border-sky-400/20 p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div className="flex flex-wrap items-center gap-2.5 text-sm">
                        <MemberAvatar
                          name={member.name}
                          avatarType={member.avatarType}
                          avatarIcon={member.avatarIcon}
                          avatarUrl={member.avatarUrl}
                          size="sm"
                        />
                        <span className="font-display font-bold text-white text-base">
                          {member.name}
                        </span>
                        <span className="text-slate-500" aria-hidden="true">·</span>
                        <span className="text-sky-300 font-semibold">
                          {member.rank}
                        </span>
                        {member.isCreator && (
                          <>
                            <span className="text-slate-500" aria-hidden="true">·</span>
                            <span className="text-xs text-emerald-300">
                              منشئ الغرفة
                            </span>
                          </>
                        )}
                      </div>

                      {!member.isCreator && (
                        <div className="flex flex-wrap items-center gap-2">
                          <select
                            aria-label={`تغيير رتبة ${member.name}`}
                            value={member.rank}
                            onChange={(e) =>
                              void handleChangeMemberRank(member, e.target.value)
                            }
                            disabled={isBusy}
                            className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#071127] border border-sky-400/30 text-white text-xs sm:text-sm focus:border-[#00b4ff] focus:outline-none"
                          >
                            {ranks.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>

                          <button
                            type="button"
                            onClick={() => void handleRemoveMember(member)}
                            disabled={isBusy}
                            className="min-h-[40px] px-3.5 py-1.5 rounded-xl border border-rose-400/40 bg-rose-950/40 hover:bg-rose-900/60 text-rose-100 font-semibold text-xs sm:text-sm inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                          >
                            <UserMinus className="w-4 h-4" aria-hidden="true" />
                            <span>إخراج</span>
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}

            {removedMembers.length > 0 && (
              <div className="pt-3 border-t border-sky-400/10 space-y-2">
                <h3 className="text-xs font-semibold text-slate-400">
                  أعضاء أُخرجوا سابقاً (سجل محفوظ)
                </h3>
                <ul className="space-y-1.5">
                  {removedMembers.map((m) => (
                    <li
                      key={m.id}
                      className="text-xs text-slate-400 flex flex-wrap items-center gap-2 px-3 py-2 rounded-lg bg-[#050d20]/50"
                    >
                      <span className="font-semibold text-slate-300">{m.name}</span>
                      <span aria-hidden="true">·</span>
                      <span>آخر رتبة: {m.rank}</span>
                      <span aria-hidden="true">·</span>
                      <span className="text-rose-300">تم إخراجه</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>

          {/* Full Decisions & Member History */}
          {(resolvedRequests.length > 0 || history.length > 0) && (
            <section className="cyber-card rounded-2xl p-5 sm:p-7 space-y-5">
              <div className="flex items-center gap-2 font-display font-bold text-lg text-white pb-3 border-b border-sky-400/15">
                <History className="w-5 h-5 text-[#00b4ff]" aria-hidden="true" />
                <h2>السجل الكامل للطلبات والرتب والأعضاء</h2>
              </div>

              {resolvedRequests.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                    <UserCheck className="w-4 h-4 text-sky-400" aria-hidden="true" />
                    <span>سجل قرارات الدخول</span>
                  </h3>
                  <ul className="space-y-1.5">
                    {resolvedRequests.map((item) => (
                      <li
                        key={item.request.id}
                        className="text-xs sm:text-sm px-3.5 py-2.5 rounded-xl bg-[#050d20]/70 border border-sky-400/15 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <MemberAvatar
                            name={item.request.name}
                            avatarType={item.request.avatarType}
                            avatarIcon={item.request.avatarIcon}
                            avatarUrl={item.request.avatarUrl}
                            size="xs"
                          />
                          <span className="font-semibold text-slate-100">
                            {item.request.name}
                          </span>
                          <span className="text-slate-500" aria-hidden="true">·</span>
                          <span className="text-slate-300">
                            الرتبة: {item.decision?.rank ?? item.request.requestedRank}
                          </span>
                        </div>
                        <span
                          className={
                            item.decision?.status === 'approved'
                              ? 'text-emerald-300 font-semibold'
                              : 'text-rose-300 font-semibold'
                          }
                        >
                          {item.decision?.status === 'approved'
                            ? 'تمت الموافقة'
                            : 'رُفض'}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {history.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                    <UserPlus className="w-4 h-4 text-sky-400" aria-hidden="true" />
                    <span>سجل الأعضاء والرتب</span>
                  </h3>
                  <ul className="space-y-1.5">
                    {history.map((ev) => (
                      <li
                        key={ev.id}
                        className="text-xs px-3.5 py-2 rounded-xl bg-[#050d20]/70 border border-sky-400/15 flex flex-wrap items-center justify-between gap-2 text-slate-300"
                      >
                        <span>
                          <strong className="text-white">{ev.memberName}</strong>
                          {' · '}
                          {ev.eventType === 'joined'
                            ? `انضم برتبة ${ev.rank}`
                            : ev.eventType === 'rank_changed'
                              ? `تغيّرت الرتبة من ${ev.previousRank ?? ''} إلى ${ev.rank}`
                              : `أُخرج من الغرفة (رتبة ${ev.rank})`}
                        </span>
                        <time className="text-slate-400 font-mono-tabular">
                          {formatTime(ev.ts)}
                        </time>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
