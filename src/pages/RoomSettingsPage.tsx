import {
  ArrowRight,
  KeyRound,
  Lock,
  Plus,
  Save,
  Settings,
  Shield,
  Sparkles,
  Trash2,
  UserPlus,
  Wrench,
} from 'lucide-react';
import { FormEvent, useEffect, useMemo, useState } from 'react';
import { AuthGatePanel } from '../components/AuthGatePanel';
import { SuspendedAccountNotice } from '../components/SuspendedAccountNotice';
import {
  isAuthenticatedSession,
  isSuspendedSession,
  type AuthSessionState,
  type UserRoomRecord,
} from '../services/auth';
import {
  DEFAULT_ROOM_RANKS,
  generateRoomCode,
  getCreatorSessionForRoom,
  getRoomPublicInfo,
  mergeCreatorSessions,
  MESSAGE_CONSTRAINTS,
  normalizeRoomCode,
  repairRoomCodeSync,
  ROOM_CONSTRAINTS,
  updateRoomSettings,
  verifyRoomCodeAndFetchMembers,
} from '../services/rooms';

interface EditableAllowedMember {
  id?: string;
  name: string;
  rank: string;
}

interface RoomSettingsPageProps {
  roomId: string;
  authSession: AuthSessionState;
  userRooms: UserRoomRecord[];
  onBackRoom: (roomId: string) => void;
  onBackRooms: () => void;
  onSaved: (roomId: string) => void;
}

export function RoomSettingsPage({
  roomId,
  authSession,
  userRooms,
  onBackRoom,
  onBackRooms,
  onSaved,
}: RoomSettingsPageProps) {
  const creatorSession = useMemo(() => {
    const local = getCreatorSessionForRoom(roomId);
    const merged = mergeCreatorSessions(userRooms, local ? [local] : []);
    return merged.find((item) => item.roomId === roomId) ?? null;
  }, [roomId, userRooms]);

  const [isLoading, setIsLoading] = useState(Boolean(creatorSession));
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState(creatorSession?.roomName ?? '');
  const [description, setDescription] = useState('');
  const [code, setCode] = useState(() =>
    creatorSession?.code ? normalizeRoomCode(creatorSession.code) : ''
  );
  const [loadedOldCode, setLoadedOldCode] = useState(() =>
    creatorSession?.code ? normalizeRoomCode(creatorSession.code) : ''
  );
  const [reloadTick, setReloadTick] = useState(0);
  const [ranks, setRanks] = useState<string[]>(
    creatorSession && creatorSession.ranks.length > 0
      ? [...creatorSession.ranks]
      : [...DEFAULT_ROOM_RANKS]
  );
  const [newRankInput, setNewRankInput] = useState('');

  const [allowedMembers, setAllowedMembers] = useState<EditableAllowedMember[]>(
    []
  );
  const [memberNameInput, setMemberNameInput] = useState('');
  const [memberRankInput, setMemberRankInput] = useState<string>(
    creatorSession?.ranks[creatorSession.ranks.length - 1] ??
      DEFAULT_ROOM_RANKS[DEFAULT_ROOM_RANKS.length - 1]
  );

  const [isSaving, setIsSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isRepairing, setIsRepairing] = useState(false);
  const [repairNotice, setRepairNotice] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);

  useEffect(() => {
    if (!creatorSession) {
      setIsLoading(false);
      return;
    }

    let active = true;
    setIsLoading(true);
    setLoadError(null);
    const normalizedCreatorCode = normalizeRoomCode(creatorSession.code);

    Promise.all([
      getRoomPublicInfo(roomId),
      verifyRoomCodeAndFetchMembers(roomId, normalizedCreatorCode),
    ])
      .then(([info, members]) => {
        if (!active) return;
        if (!info) {
          setLoadError('الغرفة غير موجودة.');
          setIsLoading(false);
          return;
        }
        const resolvedRanks =
          info.ranks.length > 0
            ? info.ranks
            : creatorSession.ranks.length > 0
              ? creatorSession.ranks
              : [...DEFAULT_ROOM_RANKS];

        setName(info.name);
        setDescription(info.description ?? '');
        setCode(normalizedCreatorCode);
        setLoadedOldCode(normalizedCreatorCode);
        setRanks(resolvedRanks);
        setMemberRankInput(resolvedRanks[resolvedRanks.length - 1]);

        const activeAllowed = members
          .filter((m) => !m.isCreator && m.preAllowed && m.status === 'approved')
          .map((m) => ({
            id: m.id,
            name: m.name,
            rank: resolvedRanks.includes(m.rank)
              ? m.rank
              : resolvedRanks[resolvedRanks.length - 1],
          }));
        setAllowedMembers(activeAllowed);
        setIsLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setLoadError('تعذر تحميل إعدادات الغرفة الحالية. تحقق من الاتصال وأعد المحاولة.');
        setIsLoading(false);
      });

    return () => {
      active = false;
    };
  }, [roomId, creatorSession, reloadTick]);

  if (!authSession.authReady) {
    return (
      <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <div className="cyber-card rounded-2xl p-8 text-center text-slate-300">
          جاري التحقق من الحساب...
        </div>
      </main>
    );
  }

  if (!isAuthenticatedSession(authSession)) {
    return (
      <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-6">
        <div>
          <button
            type="button"
            onClick={() => onBackRoom(roomId)}
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>العودة إلى الغرفة</span>
          </button>
        </div>

        <AuthGatePanel
          authSession={authSession}
          title="تسجيل الدخول لتعديل إعدادات الغرفة"
          subtitle="صفحة تعديل إعدادات الغرفة مخصصة لحساب منشئ الغرفة فقط."
        />
      </main>
    );
  }

  if (isSuspendedSession(authSession)) {
    return (
      <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-6">
        <div>
          <button
            type="button"
            onClick={() => onBackRoom(roomId)}
            className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
          >
            <ArrowRight className="w-4 h-4" aria-hidden="true" />
            <span>العودة إلى الغرفة</span>
          </button>
        </div>

        <SuspendedAccountNotice username={authSession.profile?.username} />
      </main>
    );
  }

  if (!creatorSession) {
    return (
      <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-12">
        <section
          role="alert"
          className="cyber-card rounded-2xl p-8 text-center space-y-5 border-rose-400/40"
        >
          <Lock className="w-10 h-10 text-rose-400 mx-auto" aria-hidden="true" />
          <h1 className="font-display text-2xl font-bold text-white">
            غير مسموح بالوصول
          </h1>
          <p className="text-sm sm:text-base text-slate-300">
            صفحة تعديل إعدادات الغرفة مخصصة لمنشئ الغرفة فقط.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              onClick={() => onBackRoom(roomId)}
              className="cyber-btn-primary min-h-[44px] px-5 py-2 rounded-xl font-bold text-sm"
            >
              العودة إلى الغرفة
            </button>
            <button
              type="button"
              onClick={onBackRooms}
              className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/30 bg-[#081530] text-sky-200 hover:text-white text-sm font-medium"
            >
              غرف الدردشة
            </button>
          </div>
        </section>
      </main>
    );
  }

  const handleGenerateCode = () => {
    setCode(generateRoomCode(8));
    setErrorMsg(null);
  };

  const handleAddRank = () => {
    const trimmed = newRankInput.trim();
    if (!trimmed) return;
    if (trimmed.length > ROOM_CONSTRAINTS.rankMaxLength) {
      setErrorMsg(
        `اسم الرتبة يجب ألا يتجاوز ${ROOM_CONSTRAINTS.rankMaxLength} حرفاً.`
      );
      return;
    }
    if (ranks.length >= ROOM_CONSTRAINTS.ranksMaxCount) {
      setErrorMsg(
        `الحد الأقصى للرتب هو ${ROOM_CONSTRAINTS.ranksMaxCount} رتبة.`
      );
      return;
    }
    if (ranks.some((r) => r.toLowerCase() === trimmed.toLowerCase())) {
      setErrorMsg('هذه الرتبة مضافة بالفعل.');
      return;
    }
    setRanks((prev) => [...prev, trimmed]);
    setNewRankInput('');
    setErrorMsg(null);
  };

  const handleRemoveRank = (rankToRemove: string) => {
    if (ranks.length <= 1) {
      setErrorMsg('يجب الإبقاء على رتبة واحدة على الأقل.');
      return;
    }
    const nextRanks = ranks.filter((r) => r !== rankToRemove);
    setRanks(nextRanks);
    const fallbackRank = nextRanks[nextRanks.length - 1];
    if (memberRankInput === rankToRemove) {
      setMemberRankInput(fallbackRank);
    }
    setAllowedMembers((prev) =>
      prev.map((m) =>
        m.rank === rankToRemove ? { ...m, rank: fallbackRank } : m
      )
    );
    setErrorMsg(null);
  };

  const handleAddAllowedMember = () => {
    const trimmed = memberNameInput.trim();
    if (!trimmed) return;
    if (trimmed.length > MESSAGE_CONSTRAINTS.senderNameMaxLength) {
      setErrorMsg(
        `اسم العضو يجب ألا يتجاوز ${MESSAGE_CONSTRAINTS.senderNameMaxLength} حرفاً.`
      );
      return;
    }
    if (trimmed.toLowerCase() === creatorSession.creatorName.toLowerCase()) {
      setErrorMsg('منشئ الغرفة مضاف تلقائياً بصفته منشئ الغرفة.');
      return;
    }
    if (
      allowedMembers.some(
        (m) => m.name.toLowerCase() === trimmed.toLowerCase()
      )
    ) {
      setErrorMsg('هذا العضو مضاف بالفعل في القائمة.');
      return;
    }
    const resolvedRank = ranks.includes(memberRankInput)
      ? memberRankInput
      : ranks[ranks.length - 1];
    setAllowedMembers((prev) => [...prev, { name: trimmed, rank: resolvedRank }]);
    setMemberNameInput('');
    setErrorMsg(null);
  };

  const handleUpdateAllowedMemberRank = (memberName: string, nextRank: string) => {
    setAllowedMembers((prev) =>
      prev.map((m) => (m.name === memberName ? { ...m, rank: nextRank } : m))
    );
  };

  const handleRemoveAllowedMember = (memberName: string) => {
    setAllowedMembers((prev) => prev.filter((m) => m.name !== memberName));
  };

  const handleRepairRoomCode = async () => {
    if (!creatorSession || isRepairing || isSaving) return;
    setIsRepairing(true);
    setRepairNotice(null);
    setErrorMsg(null);
    try {
      const result = await repairRoomCodeSync({
        roomId,
        creatorToken: creatorSession.creatorToken,
        fallbackCode: normalizeRoomCode(code || creatorSession.code),
        extraCandidateCodes: [loadedOldCode, creatorSession.code, code],
      });
      setCode(result.code);
      setLoadedOldCode(result.code);
      setLoadError(null);
      setRepairNotice({
        kind: 'success',
        text:
          result.updatedMembersCount > 0 || result.updatedRecordsCount > 0
            ? `تمت إعادة مزامنة الرمز (${result.code}) لـ ${result.updatedMembersCount} عضواً و${result.updatedRecordsCount} سجلاً.`
            : `الرمز (${result.code}) متطابق بالفعل مع جميع الأعضاء (${result.totalMembersCount}).`,
      });
      setReloadTick((n) => n + 1);
    } catch (err) {
      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر إصلاح مزامنة رمز الغرفة حالياً.';
      setRepairNotice({ kind: 'error', text: msg });
    } finally {
      setIsRepairing(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (isSaving) return;

    const trimmedName = name.trim();
    const trimmedDesc = description.trim();
    const normalizedCode = normalizeRoomCode(code);

    if (!trimmedName) {
      setErrorMsg('يرجى إدخال اسم الغرفة.');
      return;
    }
    if (trimmedName.length > ROOM_CONSTRAINTS.nameMaxLength) {
      setErrorMsg(
        `اسم الغرفة يجب ألا يتجاوز ${ROOM_CONSTRAINTS.nameMaxLength} حرفاً.`
      );
      return;
    }
    if (trimmedDesc.length > ROOM_CONSTRAINTS.descriptionMaxLength) {
      setErrorMsg(
        `الوصف يجب ألا يتجاوز ${ROOM_CONSTRAINTS.descriptionMaxLength} حرفاً.`
      );
      return;
    }
    if (!normalizedCode) {
      setErrorMsg('يرجى إدخال رمز الدخول أو الضغط على «توليد رمز».');
      return;
    }
    if (normalizedCode.length > ROOM_CONSTRAINTS.codeMaxLength) {
      setErrorMsg(
        `رمز الدخول يجب ألا يتجاوز ${ROOM_CONSTRAINTS.codeMaxLength} حرفاً.`
      );
      return;
    }
    if (ranks.length < ROOM_CONSTRAINTS.ranksMinCount) {
      setErrorMsg('يرجى إضافة رتبة واحدة على الأقل للغرفة.');
      return;
    }

    setIsSaving(true);
    setErrorMsg(null);
    setRepairNotice(null);

    try {
      await updateRoomSettings({
        roomId,
        oldCode: loadedOldCode || normalizeRoomCode(creatorSession.code),
        creatorToken: creatorSession.creatorToken,
        name: trimmedName,
        description: trimmedDesc,
        code: normalizedCode,
        ranks,
        allowedMembers,
      });
      onSaved(roomId);
    } catch (err) {
      let msg = 'تعذر حفظ إعدادات الغرفة حالياً. يرجى المحاولة مرة أخرى.';
      if (err instanceof Error && err.message) {
        try {
          const parsed = JSON.parse(err.message) as { error?: string };
          if (parsed?.error) {
            msg = `تعذر حفظ التعديلات: ${parsed.error}`;
          }
        } catch {
          msg = err.message;
        }
      }
      setErrorMsg(msg);
      setIsSaving(false);
    }
  };

  return (
    <main className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12">
      <div className="mb-6">
        <button
          type="button"
          onClick={() => onBackRoom(roomId)}
          className="inline-flex items-center gap-2 min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/25 bg-[#071127] text-sky-200 hover:text-white hover:border-[#00b4ff] text-sm font-medium transition-colors"
        >
          <ArrowRight className="w-4 h-4" aria-hidden="true" />
          <span>العودة إلى الغرفة</span>
        </button>
      </div>

      <section className="cyber-card rounded-2xl p-6 sm:p-8 relative overflow-hidden">
        <div
          className="absolute top-0 inset-x-0 h-[1px] cyber-glow-line"
          aria-hidden="true"
        />

        <div className="space-y-2 mb-6">
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-sky-300">
            <Settings className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
            <span>إعدادات منشئ الغرفة</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white">
            تعديل إعدادات الغرفة
          </h1>
          <p className="text-sm sm:text-base text-slate-300">
            عدّل اسم الغرفة، والوصف، والرمز، وقائمة الرتب، وأسماء الأعضاء المسموح
            لهم؛ تُحدَّث التعديلات فوراً وتنعكس على كل من في الغرفة.
          </p>
        </div>

        {isLoading ? (
          <div className="py-8 text-center text-sm text-slate-300">
            جاري تحميل إعدادات الغرفة...
          </div>
        ) : loadError ? (
          <div
            role="alert"
            className="rounded-xl p-5 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm text-center space-y-4"
          >
            <p>{loadError}</p>
            {repairNotice && (
              <p
                className={
                  repairNotice.kind === 'success'
                    ? 'text-emerald-200'
                    : 'text-rose-200'
                }
              >
                {repairNotice.text}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => void handleRepairRoomCode()}
                disabled={isRepairing}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-amber-400/45 bg-amber-950/50 hover:border-amber-300 text-amber-100 font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-60"
              >
                <Wrench className="w-4 h-4 text-amber-300" aria-hidden="true" />
                <span>
                  {isRepairing ? 'جاري إصلاح المزامنة...' : 'إصلاح رمز الغرفة'}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setReloadTick((n) => n + 1)}
                disabled={isRepairing}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/35 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white font-semibold text-xs sm:text-sm transition-colors"
              >
                إعادة المحاولة
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-6" noValidate>
            <div className="space-y-2">
              <label
                htmlFor="edit-room-name-input"
                className="block text-sm font-semibold text-slate-100"
              >
                اسم الغرفة <span className="text-[#00b4ff]">*</span>
              </label>
              <input
                id="edit-room-name-input"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                maxLength={ROOM_CONSTRAINTS.nameMaxLength}
                required
                className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none"
              />
            </div>

            <div className="space-y-2">
              <label
                htmlFor="edit-room-description-input"
                className="block text-sm font-semibold text-slate-100"
              >
                الوصف{' '}
                <span className="text-xs font-normal text-slate-400">(اختياري)</span>
              </label>
              <textarea
                id="edit-room-description-input"
                value={description}
                onChange={(e) => {
                  setDescription(e.target.value);
                  if (errorMsg) setErrorMsg(null);
                }}
                maxLength={ROOM_CONSTRAINTS.descriptionMaxLength}
                rows={2}
                placeholder="نبذة مختصرة عن موضوع الغرفة..."
                className="w-full px-4 py-3 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm sm:text-base focus:border-[#00b4ff] focus:outline-none resize-y"
              />
              <p className="text-xs text-slate-400">
                {description.trim().length} / {ROOM_CONSTRAINTS.descriptionMaxLength} حرف
              </p>
            </div>

            <div className="space-y-2">
              <label
                htmlFor="edit-room-code-input"
                className="block text-sm font-semibold text-slate-100"
              >
                رمز الدخول <span className="text-[#00b4ff]">*</span>
              </label>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <KeyRound
                    className="w-4 h-4 text-sky-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="edit-room-code-input"
                    type="text"
                    dir="ltr"
                    value={code}
                    onChange={(e) => {
                      setCode(e.target.value);
                      if (errorMsg) setErrorMsg(null);
                    }}
                    maxLength={ROOM_CONSTRAINTS.codeMaxLength}
                    required
                    className="w-full min-h-[48px] pr-10 pl-3 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 font-mono-tabular text-sm text-left focus:border-[#00b4ff] focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleGenerateCode}
                  className="min-h-[48px] px-3.5 py-2.5 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white font-semibold text-xs sm:text-sm inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                >
                  <Sparkles className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                  <span>توليد رمز</span>
                </button>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <p className="text-xs text-slate-400">
                  تُحوَّل الأرقام العربية إلى إنجليزية والحروف إلى كبيرة تلقائياً.
                </p>
                <button
                  type="button"
                  onClick={() => void handleRepairRoomCode()}
                  disabled={isRepairing || isSaving}
                  className="min-h-[38px] px-3 py-1.5 rounded-xl border border-amber-400/40 bg-amber-950/40 hover:border-amber-300 text-amber-100 font-semibold text-xs inline-flex items-center gap-1.5 transition-colors disabled:opacity-60"
                >
                  <Wrench className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
                  <span>
                    {isRepairing ? 'جاري الإصلاح...' : 'إصلاح رمز الغرفة'}
                  </span>
                </button>
              </div>
              {repairNotice && (
                <div
                  role={repairNotice.kind === 'error' ? 'alert' : 'status'}
                  className={`rounded-xl p-3 text-xs sm:text-sm border ${
                    repairNotice.kind === 'success'
                      ? 'bg-emerald-950/45 border-emerald-400/40 text-emerald-100'
                      : 'bg-rose-950/50 border-rose-400/40 text-rose-100'
                  }`}
                >
                  {repairNotice.text}
                </div>
              )}
            </div>

            {/* Ranks List */}
            <div className="pt-4 border-t border-sky-400/15 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <Shield className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                <span>
                  قائمة الرتب <span className="text-[#00b4ff]">*</span>
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {ranks.map((rank, idx) => (
                  <div
                    key={rank}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#050d20] border border-sky-400/30 text-sm text-slate-100"
                  >
                    <span className="text-xs text-sky-400 font-mono-tabular">
                      {idx + 1}.
                    </span>
                    <span>{rank}</span>
                    {ranks.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveRank(rank)}
                        aria-label={`حذف رتبة ${rank}`}
                        className="text-slate-400 hover:text-rose-300 transition-colors p-0.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <label htmlFor="edit-new-rank-input" className="sr-only">
                  إضافة رتبة جديدة
                </label>
                <input
                  id="edit-new-rank-input"
                  type="text"
                  value={newRankInput}
                  onChange={(e) => setNewRankInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddRank();
                    }
                  }}
                  maxLength={ROOM_CONSTRAINTS.rankMaxLength}
                  placeholder="أضف رتبة جديدة..."
                  className="flex-1 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddRank}
                  className="min-h-[44px] px-4 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white font-semibold text-sm inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>إضافة رتبة</span>
                </button>
              </div>
            </div>

            {/* Allowed Members */}
            <div className="pt-4 border-t border-sky-400/15 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                <UserPlus className="w-4 h-4 text-[#00b4ff]" aria-hidden="true" />
                <span>أسماء الأعضاء المسموح لهم</span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-5 gap-2">
                <label htmlFor="edit-allowed-member-name" className="sr-only">
                  اسم العضو المسموح له
                </label>
                <input
                  id="edit-allowed-member-name"
                  type="text"
                  value={memberNameInput}
                  onChange={(e) => setMemberNameInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddAllowedMember();
                    }
                  }}
                  maxLength={MESSAGE_CONSTRAINTS.senderNameMaxLength}
                  placeholder="اسم العضو..."
                  className="sm:col-span-2 min-h-[44px] px-3.5 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white placeholder:text-slate-500 text-sm focus:border-[#00b4ff] focus:outline-none"
                />

                <label htmlFor="edit-allowed-member-rank" className="sr-only">
                  رتبة العضو
                </label>
                <select
                  id="edit-allowed-member-rank"
                  value={
                    ranks.includes(memberRankInput)
                      ? memberRankInput
                      : ranks[ranks.length - 1]
                  }
                  onChange={(e) => setMemberRankInput(e.target.value)}
                  className="sm:col-span-2 min-h-[44px] px-3 py-2 rounded-xl bg-[#050d20] border border-sky-400/30 text-white text-sm focus:border-[#00b4ff] focus:outline-none"
                >
                  {ranks.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={handleAddAllowedMember}
                  className="sm:col-span-1 min-h-[44px] px-3.5 py-2 rounded-xl border border-sky-400/40 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white font-semibold text-sm inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" aria-hidden="true" />
                  <span>إضافة</span>
                </button>
              </div>

              {allowedMembers.length > 0 && (
                <ul className="space-y-2 pt-1">
                  {allowedMembers.map((m) => (
                    <li
                      key={m.name}
                      className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[#050d20] border border-sky-400/20 text-sm"
                    >
                      <span className="font-semibold text-slate-100">
                        {m.name}
                      </span>
                      <div className="flex items-center gap-2">
                        <select
                          aria-label={`رتبة ${m.name}`}
                          value={
                            ranks.includes(m.rank)
                              ? m.rank
                              : ranks[ranks.length - 1]
                          }
                          onChange={(e) =>
                            handleUpdateAllowedMemberRank(m.name, e.target.value)
                          }
                          className="min-h-[38px] px-3 py-1 rounded-xl bg-[#071127] border border-sky-400/30 text-white text-xs sm:text-sm focus:border-[#00b4ff] focus:outline-none"
                        >
                          {ranks.map((r) => (
                            <option key={r} value={r}>
                              {r}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={() => handleRemoveAllowedMember(m.name)}
                          aria-label={`إزالة ${m.name}`}
                          className="text-slate-400 hover:text-rose-300 transition-colors p-1"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {errorMsg && (
              <div
                role="alert"
                className="rounded-xl p-3.5 bg-rose-950/50 border border-rose-400/40 text-rose-100 text-sm"
              >
                {errorMsg}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="submit"
                disabled={isSaving}
                className="cyber-btn-primary flex-1 min-h-[50px] px-6 py-3 rounded-xl font-display font-bold text-base inline-flex items-center justify-center gap-2 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                <Save className="w-5 h-5" aria-hidden="true" />
                <span>
                  {isSaving ? 'جاري حفظ التعديلات...' : 'حفظ التعديلات'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => onBackRoom(roomId)}
                disabled={isSaving}
                className="min-h-[50px] px-5 py-3 rounded-xl border border-sky-400/30 bg-[#081530] hover:border-[#00b4ff] text-sky-200 hover:text-white font-semibold text-sm transition-colors"
              >
                إلغاء
              </button>
            </div>
          </form>
        )}
      </section>
    </main>
  );
}
